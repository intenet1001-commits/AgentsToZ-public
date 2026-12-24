/**
 * Files changed per Workroom turn, taken on this Mac by the host (2026-12-01, mission 8).
 *
 * The host already detects a turn's boundaries (src/aiTerminalActivity.ts): the request written to the CLI (an exact
 * «working») and its end («turn-finished», «exited»). At those two moments — no timer, no polling, no AI call — this
 * records a cheap, read-only picture of the session folder's git working tree and keeps their difference:
 * how many files changed, lines added / deleted, and a short list of project-relative paths.
 *
 * Bounds, all enforced here:
 * - Never in the way of a send: `observe` returns at once and the git work runs afterwards, one snapshot at a time.
 * - Read-only: `--no-optional-locks`, no hook, no fsmonitor, no external diff or textconv, no system/global config, nothing
 *   fetched. A repository that configures a content filter is not compared (a comparison could run it).
 *   The one thing taken from the person's global git setup is the *path* of their global ignore file (`core.excludesFile`,
 *   or the default `~/.config/git/ignore`), handed to `ls-files` alone — so a globally ignored `.DS_Store` or `.venv/` is not
 *   a «new file», as in `git status`. It is read by a separate `git config --global` run from `/`; no other setting applies.
 * - Time: each git command and each snapshot has a deadline; a late one is killed and the turn says «timeout».
 * - Size: a very large index, or more changed/untracked files than WORKROOM_TURN_CHANGE_COMPARE_LIMIT, is not compared.
 *   At most WORKROOM_TURN_CHANGE_LIST_LIMIT paths are kept per turn, WORKROOM_TURN_CHANGE_TURNS turns per session.
 * - A folder that is not a git working tree costs one `rev-parse` per turn and records «not-git».
 * - Memory only: paths never go to disk, to a session summary or to a phone. The window keeps the counts (not the paths)
 *   in its turn log (src/workroomTurnLog.ts).
 *
 * What the numbers mean — and do not:
 * - A file that was clean when the turn started is exact: its lines are `git diff` against the turn's start commit.
 * - A file that was already modified before the turn and changed again is listed as «carried» with no line count: the
 *   turn's own lines cannot be told apart without storing contents, which this does not do.
 * - The start picture is taken as the request is written, not before it; a file the CLI changed within that instant is
 *   read as already modified. A person editing in the same folder during a turn is counted with the turn — the folder is
 *   compared, not the AI's own writes.
 */
import {spawn} from 'node:child_process';
import {closeSync, existsSync, lstatSync, openSync, readSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {WORKROOM_TURN_REOPEN_MS} from './workroomTurnModel';
import {WORKROOM_TURN_CHANGE_LIST_LIMIT, WORKROOM_TURN_CHANGE_TURNS, type WorkroomTurnChangeSkip, type WorkroomTurnChangeSummary, type WorkroomTurnChangedFile} from './workroomTurnChangesProtocol';

export const WORKROOM_TURN_CHANGE_COMMAND_MS = 1_500;
export const WORKROOM_TURN_CHANGE_SNAPSHOT_MS = 3_000;
/** More changed or untracked files than this at either boundary: not compared («too-many»). */
export const WORKROOM_TURN_CHANGE_COMPARE_LIMIT = 500;
/** An index file larger than this (roughly 300k+ tracked files) is not compared («huge»). */
export const WORKROOM_TURN_CHANGE_INDEX_BYTES = 32 * 1024 * 1024;
export const WORKROOM_TURN_CHANGE_OUTPUT_BYTES = 512 * 1024;
/** New untracked files get a line count only for the first few, and only when small. */
export const WORKROOM_TURN_CHANGE_NEW_FILE_COUNTED = 20;
export const WORKROOM_TURN_CHANGE_NEW_FILE_BYTES = 256 * 1024;
export const WORKROOM_TURN_CHANGE_SESSIONS = 64;
/** A read waits at most this long for a comparison still running. */
export const WORKROOM_TURN_CHANGE_READ_WAIT_MS = 4_000;

export interface WorkroomTurnGitRun {code: number | null; stdout: string; timedOut?: boolean; overflow?: boolean; failed?: boolean}
export type WorkroomTurnGitRunner = (cwd: string, args: readonly string[], timeoutMs: number) => Promise<WorkroomTurnGitRun>;

// The real binaries first: macOS's /usr/bin/git is a stub that opens the developer-tools installer when they are absent
// (src/macDeveloperToolsStub.ts), so it is never run here.
const GIT_CANDIDATES = process.platform === 'darwin'
  ? ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git']
  : process.platform === 'win32' ? ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\bin\\git.exe']
    : ['/usr/bin/git', '/usr/local/bin/git'];
export const workroomTurnGitExecutable = (): string | null => GIT_CANDIDATES.find(path => existsSync(path)) ?? null;

const GIT_GLOBAL = ['--no-optional-locks', '--literal-pathspecs', '--no-pager',
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never',
  '-c', 'color.ui=never', '-c', 'core.quotePath=false', '-c', 'diff.external='];

const WINDOWS_ENV = (): Record<string, string> => process.platform === 'win32' && process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot, PATH: process.env.PATH ?? ''} : {};

function spawnGit(git: string, argv: readonly string[], cwd: string, env: Record<string, string>, timeoutMs: number, maxBytes = WORKROOM_TURN_CHANGE_OUTPUT_BYTES): Promise<WorkroomTurnGitRun> {
  return new Promise(resolve => {
    let child: ReturnType<typeof spawn>;
    try { child = spawn(git, [...argv], {cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true}); }
    catch { return resolve({code: null, stdout: '', failed: true}); }
    const chunks: Buffer[] = [];
    let total = 0, overflow = false, timedOut = false, failed = false;
    const stop = () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; stop(); }, Math.max(1, timeoutMs));
    child.stdout?.on('data', (bytes: Buffer) => { total += bytes.length; if (total > maxBytes) { overflow = true; stop(); return; } chunks.push(bytes); });
    child.once('error', () => { failed = true; clearTimeout(timer); resolve({code: null, stdout: '', failed: true}); });
    child.once('close', code => {
      clearTimeout(timer);
      if (failed) return;
      resolve({code, stdout: Buffer.concat(chunks).toString('utf8'), ...(timedOut ? {timedOut} : {}), ...(overflow ? {overflow} : {})});
    });
  });
}

/** `maxBytes`: output beyond it stops the command and reads as `overflow` (the diff review asks for more than a count). */
export function createWorkroomTurnGitRunner(executable: () => string | null = workroomTurnGitExecutable, maxBytes = WORKROOM_TURN_CHANGE_OUTPUT_BYTES): WorkroomTurnGitRunner {
  return (cwd, args, timeoutMs) => {
    const git = executable();
    if (!git) return Promise.resolve({code: null, stdout: '', failed: true});
    const env: Record<string, string> = {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', HOME: '/nonexistent', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_PAGER: 'cat', PAGER: 'cat', GIT_LITERAL_PATHSPECS: '1', ...WINDOWS_ENV()};
    return spawnGit(git, [...GIT_GLOBAL, ...args], cwd, env, timeoutMs, maxBytes);
  };
}

/** The person's global ignore file as an absolute path, or null. Asked once per snapshot; never throws. */
export type WorkroomTurnGlobalExcludes = (timeoutMs: number) => Promise<string | null>;
const usablePath = (path: string | undefined | null): string | null =>
  path && path.length < 4096 && isAbsolute(path) && !/[\u0000-\u001f]/.test(path) ? path : null;
/**
 * Where git itself would look: `core.excludesFile` of the global config (read with the person's home, from a neutral
 * folder, by a command that only prints one value), else `$XDG_CONFIG_HOME/git/ignore`, else `~/.config/git/ignore`.
 * Only this path leaves the person's configuration — the comparison still runs with the global config disabled.
 */
export function createWorkroomTurnGlobalExcludes(options: {executable?: () => string | null; home?: string | null; xdgConfigHome?: string | null} = {}): WorkroomTurnGlobalExcludes {
  return async timeoutMs => {
    try {
      const home = usablePath(options.home === undefined ? homedir() : options.home);
      const xdg = usablePath(options.xdgConfigHome === undefined ? process.env.XDG_CONFIG_HOME : options.xdgConfigHome);
      if (!home) return null;
      const fallback = xdg ? join(xdg, 'git', 'ignore') : join(home, '.config', 'git', 'ignore');
      const git = (options.executable ?? workroomTurnGitExecutable)();
      if (!git) return fallback;
      const env: Record<string, string> = {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C', HOME: home, ...(xdg ? {XDG_CONFIG_HOME: xdg} : {}),
        GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', PAGER: 'cat',
        ...WINDOWS_ENV(), ...(process.platform === 'win32' ? {USERPROFILE: home} : {})};
      const read = await spawnGit(git, ['--no-pager', 'config', '--global', '--includes', '--path', '--get', 'core.excludesFile'], process.platform === 'win32' ? home : '/', env, timeoutMs);
      if (read.failed || read.timedOut || read.overflow || read.code !== 0) return fallback;
      const configured = read.stdout.replace(/\r?\n$/, '');
      // Set but empty: the person turned the global ignore file off.
      return configured ? usablePath(configured) : null;
    } catch { return null; }
  };
}

interface Dirty {added: number | null; deleted: number | null; sig: string}
interface Picture {head: string; dirty: Map<string, Dirty>; untracked: Map<string, string>}
type Taken = {ok: true; picture: Picture} | {ok: false; skipped: WorkroomTurnChangeSkip};

export interface WorkroomTurnChangeFiles {
  /** Size and modification time of a path, as one string; 'gone' when it is not there. */
  signature(path: string): string;
  size(path: string): number | null;
  /** Lines of a small text file, or null (too large, binary, unreadable). */
  lines(path: string): number | null;
}
const realFiles: WorkroomTurnChangeFiles = {
  signature(path) { try { const s = lstatSync(path); return `${s.size}:${Math.floor(s.mtimeMs)}`; } catch { return 'gone'; } },
  size(path) { try { return statSync(path).size; } catch { return null; } },
  lines(path) {
    let fd: number | null = null;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > WORKROOM_TURN_CHANGE_NEW_FILE_BYTES) return null;
      if (!stat.size) return 0;
      const bytes = Buffer.alloc(stat.size);
      fd = openSync(path, 'r');
      const read = readSync(fd, bytes, 0, stat.size, 0);
      let lines = 0;
      for (let i = 0; i < read; i++) { if (bytes[i] === 0) return null; if (bytes[i] === 10) lines++; }
      return read && bytes[read - 1] !== 10 ? lines + 1 : lines;
    } catch { return null; }
    finally { if (fd !== null) try { closeSync(fd); } catch { /* nothing to release */ } }
  },
};

/** `added\tdeleted\tpath\0` records of `git diff --numstat -z --no-renames`. */
export function parseWorkroomTurnNumstat(stdout: string): {path: string; added: number | null; deleted: number | null}[] {
  const out: {path: string; added: number | null; deleted: number | null}[] = [];
  for (const record of stdout.split('\0')) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(record);
    if (!match) continue;
    out.push({path: match[3]!, added: match[1] === '-' ? null : Number(match[1]), deleted: match[2] === '-' ? null : Number(match[2])});
  }
  return out;
}

/** A project-relative path fit to show, or null: nothing absolute, nothing climbing out, control characters replaced. */
function shown(path: string): string | null {
  const clean = path.replace(/[\u0000-\u001f\u007f]/g, '?').replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean) || clean.split('/').includes('..')) return null;
  return clean.length > 400 ? `…${clean.slice(-399)}` : clean;
}

async function take(cwd: string, base: string | null, run: WorkroomTurnGitRunner, files: WorkroomTurnChangeFiles, now: () => number, globalExcludes: WorkroomTurnGlobalExcludes | null): Promise<Taken> {
  const deadline = now() + WORKROOM_TURN_CHANGE_SNAPSHOT_MS;
  // Alongside the first commands, so the picture is not taken any later for it.
  const excludes = globalExcludes ? globalExcludes(WORKROOM_TURN_CHANGE_COMMAND_MS).catch(() => null) : Promise.resolve(null);
  const git = async (args: readonly string[]): Promise<WorkroomTurnGitRun | WorkroomTurnChangeSkip> => {
    const left = deadline - now();
    if (left <= 0) return 'timeout';
    const result = await run(cwd, args, Math.min(WORKROOM_TURN_CHANGE_COMMAND_MS, left));
    if (result.failed) return 'unavailable';
    if (result.timedOut) return 'timeout';
    if (result.overflow) return 'too-many';
    return result;
  };
  const where = await git(['rev-parse', '--absolute-git-dir', 'HEAD']);
  if (typeof where === 'string') return {ok: false, skipped: where};
  const [gitDir, head] = where.stdout.split('\n');
  if (!gitDir) return {ok: false, skipped: 'not-git'};
  if (where.code !== 0 || !head || !/^[0-9a-f]{40,64}$/.test(head)) return {ok: false, skipped: 'unavailable'};
  const index = files.size(join(gitDir, 'index'));
  if (index !== null && index > WORKROOM_TURN_CHANGE_INDEX_BYTES) return {ok: false, skipped: 'huge'};
  const filter = await git(['config', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$']);
  if (typeof filter === 'string') return {ok: false, skipped: filter};
  if (filter.stdout.trim()) return {ok: false, skipped: 'filter'};
  if (base && base !== head) {
    const ancestor = await git(['merge-base', '--is-ancestor', base, head]);
    if (typeof ancestor === 'string') return {ok: false, skipped: ancestor};
    if (ancestor.code !== 0) return {ok: false, skipped: 'switched'};
  }
  const diff = await git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--relative', base ?? head, '--']);
  if (typeof diff === 'string') return {ok: false, skipped: diff};
  if (diff.code !== 0) return {ok: false, skipped: 'unavailable'};
  const changed = parseWorkroomTurnNumstat(diff.stdout);
  if (changed.length > WORKROOM_TURN_CHANGE_COMPARE_LIMIT) return {ok: false, skipped: 'too-many'};
  const excludesFile = await excludes;
  const others = await git([...(excludesFile ? ['-c', `core.excludesFile=${excludesFile}`] : []), 'ls-files', '--others', '--exclude-standard', '-z']);
  if (typeof others === 'string') return {ok: false, skipped: others};
  if (others.code !== 0) return {ok: false, skipped: 'unavailable'};
  const untracked = others.stdout.split('\0').filter(Boolean);
  if (untracked.length > WORKROOM_TURN_CHANGE_COMPARE_LIMIT) return {ok: false, skipped: 'too-many'};
  return {ok: true, picture: {head,
    dirty: new Map(changed.map(item => [item.path, {added: item.added, deleted: item.deleted, sig: files.signature(join(cwd, item.path))}])),
    untracked: new Map(untracked.map(path => [path, files.signature(join(cwd, path))]))}};
}

/** What changed between the picture at the turn's start and the one at its end (the end is diffed against the start commit). */
export function compareWorkroomTurnPictures(start: Picture, end: Picture, lines: (path: string) => number | null): Omit<WorkroomTurnChangeSummary, 'startedAt' | 'at'> {
  const changes: WorkroomTurnChangedFile[] = [], seen = new Set<string>();
  const add = (path: string, added: number | null, deleted: number | null, note?: WorkroomTurnChangedFile['note']) => {
    if (seen.has(path)) return;
    seen.add(path);
    const name = shown(path);
    if (name) changes.push({path: name, added, deleted, ...(note ? {note} : {})});
  };
  for (const [path, now] of end.dirty) {
    const before = start.dirty.get(path), wasUntracked = start.untracked.get(path);
    if (before) { if (before.added !== now.added || before.deleted !== now.deleted || before.sig !== now.sig) add(path, null, null, 'carried'); }
    else if (wasUntracked !== undefined) { if (wasUntracked !== now.sig) add(path, null, null, 'carried'); }
    else if (now.added === null || now.deleted === null) add(path, null, null, 'binary');
    else add(path, now.added, now.deleted);
  }
  for (const path of start.dirty.keys()) if (!end.dirty.has(path)) add(path, null, null, 'reverted');
  let counted = 0;
  for (const [path, sig] of end.untracked) {
    if (end.dirty.has(path)) continue;
    const before = start.untracked.get(path);
    if (before !== undefined) { if (before !== sig) add(path, null, null, 'carried'); continue; }
    if (start.dirty.has(path)) continue;
    const count = counted < WORKROOM_TURN_CHANGE_NEW_FILE_COUNTED ? (counted++, lines(path)) : null;
    add(path, count, count === null ? null : 0, 'new');
  }
  for (const path of start.untracked.keys()) if (!end.untracked.has(path) && !end.dirty.has(path)) add(path, null, null, 'removed');
  changes.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  let added = 0, deleted = 0, exactLines = true;
  for (const change of changes) {
    if (change.added === null || change.deleted === null) { exactLines = false; continue; }
    added += change.added; deleted += change.deleted;
  }
  const list = changes.slice(0, WORKROOM_TURN_CHANGE_LIST_LIMIT);
  return {files: changes.length, added, deleted, exactLines, committed: start.head !== end.head, list, ...(list.length < changes.length ? {truncated: true} : {})};
}

/** At most this many listed paths are asked about per read (`git ls-files --ignored`), in chunks of WORKROOM_TURN_CHANGE_IGNORE_CHUNK. */
export const WORKROOM_TURN_CHANGE_IGNORE_PATHS = 600;
export const WORKROOM_TURN_CHANGE_IGNORE_CHUNK = 100;
/**
 * How long one session's ignore answer, and the global ignore file's path behind it, are kept (desk-fix review, 2026-12-07):
 * `read` also answers the phone's 「대화」, its live strip (polled every 1.2 s while output changes) and the M5 history, so an
 * ask on every read started git on every poll, from every viewer. Within this time the answer is used again while the same
 * files are listed, each is still there or still gone, and no ignore file it depends on — a `.gitignore` in the session
 * folder or a folder on a listed path, `.git/info/exclude`, the global one — changed size or time. One above the session
 * folder, or a linked worktree's own exclude file, is noticed when this runs out.
 */
export const WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS = 30_000;

/**
 * Sets apart the listed files git ignores (desk review 3921 ⑥a): only untracked kinds (`new`, `removed`) can be ignored —
 * git never ignores a tracked file. They move to the end of the list, marked, and leave `files`, `added` and `deleted`.
 * `exactLines` is recomputed when the whole list is known; a cut list keeps the host's own (a lower bound either way).
 */
export function markWorkroomTurnIgnored(turn: WorkroomTurnChangeSummary, ignored: ReadonlySet<string>): WorkroomTurnChangeSummary {
  if (turn.skipped || !turn.list?.length || !ignored.size) return turn;
  const hit = turn.list.filter(item => !item.ignored && (item.note === 'new' || item.note === 'removed') && ignored.has(item.path));
  if (!hit.length) return turn;
  const kept = turn.list.filter(item => !hit.includes(item));
  let added = turn.added ?? 0, deleted = turn.deleted ?? 0;
  for (const item of hit) if (item.added !== null && item.deleted !== null) { added -= item.added; deleted -= item.deleted; }
  const exactLines = turn.truncated ? turn.exactLines : kept.every(item => item.ignored || (item.added !== null && item.deleted !== null));
  return {...turn, files: Math.max(0, (turn.files ?? 0) - hit.length), added: Math.max(0, added), deleted: Math.max(0, deleted), ...(exactLines === undefined ? {} : {exactLines}),
    list: [...kept, ...hit.map(item => ({...item, ignored: true as const}))], ignored: (turn.ignored ?? 0) + hit.length};
}

/** What the diff review needs of a counted turn (src/workroomGitReviewHost.ts): the commit it started from, and each listed
 *  file's note and size/time signature at the turn's end (to say when it changed again since). Memory only. */
export interface WorkroomTurnFileBase {cwd: string; head: string; note?: WorkroomTurnChangedFile['note']; endSignature: string | null; currentSignature: string}
interface TurnBase {head: string; files: Map<string, {note?: WorkroomTurnChangedFile['note']; sig: string | null}>}
/** One ignore check: `key` and `excludesFile` are set once the global ignore file's path is known (before git runs). */
interface IgnoreCheck {paths: string; at: number; excludes: Promise<string | null>; excludesFile?: string | null; key?: string; found: Promise<Set<string>>}
interface SessionRecord {cwd: string; open: {startedAt: number; start: Promise<Taken>; endedAt?: number} | null; turns: WorkroomTurnChangeSummary[]; bases: Map<number, TurnBase>; pending: Promise<void>; ignore?: IgnoreCheck}

export interface WorkroomTurnChangeTransition {state: string; since: number; exact: boolean}

/** The host's per-session record. `observe` is called on every activity transition; `read` answers the local operation. */
export class WorkroomTurnChanges {
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #run: WorkroomTurnGitRunner;
  readonly #files: WorkroomTurnChangeFiles;
  readonly #now: () => number;
  /** One end comparison at a time across every session: a burst of finished turns never becomes a burst of git processes. */
  #queue: Promise<unknown> = Promise.resolve();
  readonly #excludes: WorkroomTurnGlobalExcludes | null;
  /** `globalExcludes`: null applies no global ignore file. Default: the person's own — unless `run` is replaced (a test's git). */
  constructor(options: {run?: WorkroomTurnGitRunner; files?: WorkroomTurnChangeFiles; now?: () => number; globalExcludes?: WorkroomTurnGlobalExcludes | null} = {}) {
    this.#run = options.run ?? createWorkroomTurnGitRunner();
    this.#excludes = options.globalExcludes !== undefined ? options.globalExcludes : options.run ? null : createWorkroomTurnGlobalExcludes();
    this.#files = options.files ?? realFiles;
    this.#now = options.now ?? Date.now;
  }
  #queued<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => {});
    return next;
  }
  /** Returns at once; never throws. `cwd` is the session's validated folder. */
  observe(sessionId: string, cwd: string, activity: WorkroomTurnChangeTransition): void {
    try {
      if (activity.state === 'working' && activity.exact) {
        let session = this.#sessions.get(sessionId);
        if (!session) {
          session = {cwd, open: null, turns: [], bases: new Map(), pending: Promise.resolve()};
          this.#sessions.set(sessionId, session);
          while (this.#sessions.size > WORKROOM_TURN_CHANGE_SESSIONS) this.#sessions.delete(this.#sessions.keys().next().value!);
        }
        session.cwd = cwd;
        // The start picture is not queued behind other sessions' comparisons: the sooner it is taken, the less of the
        // CLI's first edits can slip in front of it.
        const start = take(cwd, null, this.#run, this.#files, this.#now, this.#excludes).catch((): Taken => ({ok: false, skipped: 'unavailable'}));
        session.open = {startedAt: activity.since, start};
        session.pending = Promise.all([session.pending, start]).then(() => {});
        return;
      }
      const session = this.#sessions.get(sessionId), open = session?.open;
      if (!session || !open) return;
      // The timeline's own rule (src/workroomTurnModel.ts): an exit or an exact end closes the turn for good; an end that
      // was only a quiet screen may reopen — output resumes, or a question appears, within WORKROOM_TURN_REOPEN_MS of it —
      // and a reopened turn takes whatever end comes next, however long it then runs: that end replaces the count.
      // Anything first seen later than the limit is not this turn's and is not compared.
      const ended = open.endedAt !== undefined;
      if (ended && activity.since - open.endedAt! > WORKROOM_TURN_REOPEN_MS) { session.open = null; return; }
      if (activity.state === 'working' || activity.state === 'needs-answer') { if (ended) delete open.endedAt; return; }
      if (activity.state !== 'turn-finished' && activity.state !== 'exited') return;
      // Leaving after a quiet-screen end does not move that end (the timeline keeps it): what changed since — the person's
      // own edits, say — is not this turn's. Only a turn still running is counted at the exit.
      if (activity.state === 'exited' && ended) { session.open = null; return; }
      open.endedAt = activity.since;
      if (activity.state === 'exited' || activity.exact) session.open = null;
      const work = (async () => {
        const start = await open.start;
        let summary: WorkroomTurnChangeSummary;
        if (!start.ok) summary = {startedAt: open.startedAt, at: this.#now(), skipped: start.skipped};
        else {
          const end = await this.#queued(() => take(session.cwd, start.picture.head, this.#run, this.#files, this.#now, this.#excludes)).catch((): Taken => ({ok: false, skipped: 'unavailable'}));
          summary = end.ok
            ? {startedAt: open.startedAt, at: this.#now(), ...compareWorkroomTurnPictures(start.picture, end.picture, path => this.#files.lines(join(session.cwd, path)))}
            : {startedAt: open.startedAt, at: this.#now(), skipped: end.skipped};
          if (end.ok && summary.list) {
            const files: TurnBase['files'] = new Map();
            for (const item of summary.list) files.set(item.path, {...(item.note ? {note: item.note} : {}),
              sig: end.picture.dirty.get(item.path)?.sig ?? end.picture.untracked.get(item.path) ?? null});
            session.bases.set(open.startedAt, {head: start.picture.head, files});
          } else session.bases.delete(open.startedAt);
        }
        session.turns = [...session.turns.filter(turn => turn.startedAt !== open.startedAt), summary]
          .sort((a, b) => a.startedAt - b.startedAt).slice(-WORKROOM_TURN_CHANGE_TURNS);
        const kept = new Set(session.turns.map(turn => turn.startedAt));
        for (const startedAt of session.bases.keys()) if (!kept.has(startedAt)) session.bases.delete(startedAt);
      })().catch(() => {});
      session.pending = Promise.all([session.pending, work]).then(() => {});
    } catch { /* counting files must never disturb a session */ }
  }
  forget(sessionId: string): void { this.#sessions.delete(sessionId); }
  /**
   * One listed file of one counted turn, for its diff: the folder, the turn's start commit, the file's note and its
   * signature at the turn's end beside the one now. null when the host no longer has that turn or did not list the path.
   */
  turnFile(sessionId: string, startedAt: number, path: string): WorkroomTurnFileBase | null {
    const session = this.#sessions.get(sessionId), base = session?.bases.get(startedAt), file = base?.files.get(path);
    if (!session || !base || !file) return null;
    return {cwd: session.cwd, head: base.head, ...(file.note ? {note: file.note} : {}), endSignature: file.sig, currentSignature: this.#files.signature(join(session.cwd, path))};
  }
  /**
   * The turns counted so far, oldest first. Waits (bounded) for a comparison still running. The listed untracked files git
   * ignores at this moment are set apart (markWorkroomTurnIgnored): a hook's cache can be written before its ignore rule, so
   * this is asked when the window asks, not only at the turn's end — and kept a while (WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS),
   * shared by reads that arrive together. A check that does not answer cleanly marks nothing and is not kept.
   */
  async read(sessionId: string): Promise<WorkroomTurnChangeSummary[]> {
    const session = this.#sessions.get(sessionId);
    if (!session) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([session.pending, new Promise<void>(resolve => { timer = setTimeout(resolve, WORKROOM_TURN_CHANGE_READ_WAIT_MS); (timer as {unref?: () => void}).unref?.(); })]);
    clearTimeout(timer);
    const turns = session.turns.map(turn => ({...turn, ...(turn.list ? {list: turn.list.map(item => ({...item}))} : {})}));
    const ignored = await this.#ignored(session, turns).catch(() => new Set<string>());
    return ignored.size ? turns.map(turn => markWorkroomTurnIgnored(turn, ignored)) : turns;
  }
  #ignored(session: SessionRecord, turns: readonly WorkroomTurnChangeSummary[]): Promise<Set<string>> {
    const paths = [...new Set(turns.flatMap(turn => (turn.list ?? []).filter(item => !item.ignored && (item.note === 'new' || item.note === 'removed') && !item.path.startsWith('…')).map(item => item.path)))]
      .slice(0, WORKROOM_TURN_CHANGE_IGNORE_PATHS);
    if (!paths.length) return Promise.resolve(new Set());
    const cwd = session.cwd, listed = `${cwd}\0${paths.join('\0')}`, now = this.#now(), kept = session.ignore;
    const recent = kept && now >= kept.at && now - kept.at < WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS ? kept : undefined;
    // Still running (shared), or done with nothing it depends on changed since.
    if (recent?.paths === listed && (recent.key === undefined || recent.key === this.#ignoreKey(cwd, paths, recent.excludesFile ?? null))) return recent.found;
    // The global ignore file's path is asked again only when the kept one runs out.
    const check: IgnoreCheck = {paths: listed, at: recent?.at ?? now,
      excludes: recent?.excludes ?? (this.#excludes ? this.#excludes(WORKROOM_TURN_CHANGE_COMMAND_MS).catch(() => null) : Promise.resolve(null)), found: Promise.resolve(new Set())};
    const drop = () => { if (session.ignore === check) delete session.ignore; return new Set<string>(); };
    check.found = (async () => {
      const excludesFile = await check.excludes;
      // Taken before git runs: an ignore file written while it runs is a change the next read sees.
      check.excludesFile = excludesFile; check.key = this.#ignoreKey(cwd, paths, excludesFile);
      return await this.#askIgnored(cwd, paths, excludesFile) ?? drop();
    })().catch(drop);
    session.ignore = check;
    return check.found;
  }
  /** What an ignore answer depends on that this Mac can see cheaply: each listed file there or gone, and the ignore files' size and time. */
  #ignoreKey(cwd: string, paths: readonly string[], excludesFile: string | null): string {
    const folders = new Set<string>(['']);
    for (const path of paths) { const parts = path.split('/'); for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/')); }
    return [...paths.map(path => this.#files.signature(join(cwd, path)) === 'gone' ? '-' : '+').join(''),
      ...[...folders].sort().map(folder => this.#files.signature(join(cwd, folder, '.gitignore'))),
      this.#files.signature(join(cwd, '.git', 'info', 'exclude')), excludesFile ? this.#files.signature(excludesFile) : ''].join('\n');
  }
  /** null: a command failed, timed out or said too much — nothing is marked and the answer is not kept. */
  async #askIgnored(cwd: string, paths: readonly string[], excludesFile: string | null): Promise<Set<string> | null> {
    const found = new Set<string>();
    for (let i = 0; i < paths.length; i += WORKROOM_TURN_CHANGE_IGNORE_CHUNK) {
      const chunk = paths.slice(i, i + WORKROOM_TURN_CHANGE_IGNORE_CHUNK);
      // The untracked files among these that git ignores (`check-ignore` refuses the literal pathspecs every run here uses).
      // A file that is gone is not listed: it stays «removed». An error, a timeout or too much output marks nothing at all.
      const result = await this.#run(cwd, [...(excludesFile ? ['-c', `core.excludesFile=${excludesFile}`] : []), 'ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ...chunk], WORKROOM_TURN_CHANGE_COMMAND_MS);
      if (result.failed || result.timedOut || result.overflow || result.code !== 0) return null;
      const asked = new Set(chunk);
      for (const path of result.stdout.split('\0')) if (asked.has(path)) found.add(path);
    }
    return found;
  }
}
