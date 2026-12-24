/**
 * Workroom diff review and git flow, host side (2026-12-01, mission 9). Protocol and limits: src/workroomGitReviewProtocol.ts.
 *
 * Reads never write the repository and never call an AI: the same isolated git as the turn counts
 * (src/workroomTurnChanges.ts — no optional locks, no hooks, no fsmonitor, no external diff or textconv, no system/global
 * config, nothing fetched), each command and each read under a deadline, output bounded. A repository with a content
 * filter is not compared (a comparison could run it).
 *
 * Actions are a person's clicks in this Mac's window, one at a time per repository (the app's workspace lease), and are
 * refused — not attempted — while a merge, rebase, cherry-pick or revert is in progress or a conflict is left.
 * - stage / unstage take one listed path. commit commits what is staged, with the person's message (their own hooks and
 *   identity apply: it runs with their git configuration, like typing it).
 * - push never forces: `git push --set-upstream origin <branch>`, after the project's own GitHub account when one is bound
 *   (the same path as the app's Push button). pull is fast-forward only. Neither puts a token in the environment — the
 *   project CLI account shim and git credential helper choose the account (docs/platform-cli-accounts.md); GH_TOKEN-like
 *   variables and GIT_* overrides the sidecar inherited are removed.
 * - Each action has a receipt keyed by the window's requestId: the same id is never run twice in this sidecar. 「결과 확인」
 *   is the separate read-only `receipt` action: the kept receipt, or `no-receipt` (restart, eviction) — never a run, so an
 *   old push confirmation is never reused. A run that did not answer in time is «unknown» and is never run again by itself.
 * - The window gets an answer within WORKROOM_GIT_ANSWER_MS (under the app proxy's 75 s); a run still going then answers
 *   «unknown / running» but keeps its workspace lease until it really ends, and its final receipt is what 결과 확인 reads.
 * - A write's time limit ends it: git runs in its own process group (POSIX) and the whole group is killed, so a transport
 *   child (ssh, git-remote-https, a credential helper) holding git's stderr cannot keep the action — and the lease — open.
 */
import {spawn} from 'node:child_process';
import {existsSync, lstatSync, openSync, readSync, closeSync} from 'node:fs';
import {join} from 'node:path';
import {projectGitText} from './projectGitRead';
import {createWorkroomTurnGitRunner, workroomTurnGitExecutable, type WorkroomTurnChanges, type WorkroomTurnGitRun, type WorkroomTurnGitRunner} from './workroomTurnChanges';
import {
  parseWorkroomGitDiff, workroomGitNewFileRows, workroomGitShortHash, isWorkroomGitPath, WORKROOM_GIT_REF, WORKROOM_GIT_BASES, WORKROOM_GIT_STATUS_FILES,
  normalizeWorkroomGitReviewRequest, type WorkroomGitDiff, type WorkroomGitFile, type WorkroomGitBaseFile, type WorkroomGitReceipt, type WorkroomGitRefusal,
  type WorkroomGitReviewAction, type WorkroomGitReviewRequest, type WorkroomGitReviewResponse, type WorkroomGitStatus, type WorkroomGitDiffSide,
} from './workroomGitReviewProtocol';

export const WORKROOM_GIT_READ_COMMAND_MS = 4_000;
export const WORKROOM_GIT_READ_TOTAL_MS = 10_000;
/** Raw diff text read for one file; more is «large» (counts only). Keeps the answer under the app proxy's 3 MB. */
export const WORKROOM_GIT_DIFF_BYTES = 1_200_000;
/** A working-tree file larger than this is not diffed (counts only). */
export const WORKROOM_GIT_FILE_BYTES = 4 * 1024 * 1024;
/** A new file shown whole is read only up to this size. */
export const WORKROOM_GIT_NEW_FILE_BYTES = 1024 * 1024;
export const WORKROOM_GIT_STAGE_MS = 15_000;
export const WORKROOM_GIT_COMMIT_MS = 45_000;
export const WORKROOM_GIT_NETWORK_MS = 60_000;
export const WORKROOM_GIT_RECEIPTS = 300;
/** The longest the window waits for an action's answer (the proxy and the window allow 75 s): reads, lease and git together. */
export const WORKROOM_GIT_ANSWER_MS = 70_000;
/** 「결과 확인」 waits at most this long for a run still going (the proxy allows 20 s for it). */
export const WORKROOM_GIT_RECEIPT_WAIT_MS = 15_000;
/** After git itself exited, how long its pipes may stay open (a grandchild holding them) before the run settles anyway. */
export const WORKROOM_GIT_PIPE_GRACE_MS = 1_000;
const NEW_FILE_COUNTED = 20;

export interface WorkroomGitWriteRun {code: number | null; stdout: string; stderr: string; timedOut?: boolean; failed?: boolean}
export type WorkroomGitWriteRunner = (cwd: string, args: readonly string[], timeoutMs: number) => Promise<WorkroomGitWriteRun>;

/** Variables that would hand git a token or point it at another repository. The person's own configuration still applies. */
const DROPPED_ENV = /^(GIT_|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITHUB_ENTERPRISE_TOKEN$|GH_HOST$)/;
export function workroomGitWriteEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (typeof value === 'string' && !DROPPED_ENV.test(key)) env[key] = value;
  return {...env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', GIT_PAGER: 'cat', PAGER: 'cat', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C'};
}
const WRITE_GLOBAL = ['--no-pager', '--literal-pathspecs', '-c', 'color.ui=never', '-c', 'core.quotePath=false', '-c', 'diff.external='];

/**
 * `envSource`: the environment the person's git runs with (default: the sidecar's, filtered by workroomGitWriteEnv).
 * The run settles on git's own exit (plus a short grace for its pipes), never only on 'close': a transport child that
 * inherited stderr would otherwise hold the action open after git is gone. On the time limit the whole process group is
 * killed (POSIX; Windows kills git itself).
 */
export function createWorkroomGitWriteRunner(executable: () => string | null = workroomTurnGitExecutable, envSource: NodeJS.ProcessEnv = process.env,
  pipeGraceMs = WORKROOM_GIT_PIPE_GRACE_MS): WorkroomGitWriteRunner {
  const group = process.platform !== 'win32';
  return (cwd, args, timeoutMs) => new Promise(resolve => {
    const git = executable();
    if (!git) return resolve({code: null, stdout: '', stderr: '', failed: true});
    let child: ReturnType<typeof spawn>;
    try { child = spawn(git, [...WRITE_GLOBAL, ...args], {cwd, env: workroomGitWriteEnv(envSource), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: group}); }
    catch { return resolve({code: null, stdout: '', stderr: '', failed: true}); }
    const out: Buffer[] = [], err: Buffer[] = [];
    let size = 0, timedOut = false, settled = false, grace: ReturnType<typeof setTimeout> | undefined;
    const keep = (into: Buffer[]) => (bytes: Buffer) => { size += bytes.length; if (size <= 256 * 1024) into.push(bytes); };
    child.stdout?.on('data', keep(out)); child.stderr?.on('data', keep(err));
    const text = (code: number | null): WorkroomGitWriteRun =>
      ({code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ...(timedOut ? {timedOut} : {})});
    const settle = (run: WorkroomGitWriteRun) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(grace);
      // Stop reading pipes a leftover grandchild may still hold; the run is over for us.
      try { child.stdout?.destroy(); child.stderr?.destroy(); } catch { /* closed */ }
      resolve(run);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (group && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
      catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
    }, Math.max(1, timeoutMs));
    child.once('error', () => settle({code: null, stdout: '', stderr: '', failed: true}));
    child.once('exit', code => { grace = setTimeout(() => settle(text(code)), timedOut ? 0 : Math.max(0, pipeGraceMs)); });
    child.once('close', code => settle(text(code)));
  });
}

export interface WorkroomGitReviewFiles {
  /** Contents of a regular file (no symlink) up to `max` bytes; 'large' over it; null when absent or unreadable. */
  read(path: string, max: number): Buffer | 'large' | null;
  size(path: string): number | null;
  exists(path: string): boolean;
}
const realFiles: WorkroomGitReviewFiles = {
  read(path, max) {
    let fd: number | null = null;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) return null;
      if (stat.size > max) return 'large';
      const bytes = Buffer.alloc(stat.size);
      fd = openSync(path, 'r');
      const read = readSync(fd, bytes, 0, stat.size, 0);
      return bytes.subarray(0, read);
    } catch { return null; }
    finally { if (fd !== null) try { closeSync(fd); } catch { /* nothing to release */ } }
  },
  size(path) { try { const stat = lstatSync(path); return stat.isFile() ? stat.size : null; } catch { return null; } },
  exists(path) { return existsSync(path); },
};

export interface WorkroomGitReviewDependencies {
  /** The session's folder and project on this Mac, or null when the host has no such session. */
  session(sessionId: string): {cwd: string; targetId?: string} | null;
  turnChanges?: Pick<WorkroomTurnChanges, 'turnFile'> | null;
  read?: WorkroomTurnGitRunner;
  write?: WorkroomGitWriteRunner;
  files?: WorkroomGitReviewFiles;
  /** Runs `work` holding the app's workspace lease for `cwd`; throws when another writer holds it. */
  withLease?: <T>(cwd: string, label: string, work: () => Promise<T>) => Promise<T>;
  /**
   * The app's Push path for a project bound to a GitHub account: its message, or null when none is bound (plain git push).
   * An error carrying `outcomeUnknown: true` means git push may have reached the server: the receipt is «unknown», not «failed».
   */
  pushConfigured?: (cwd: string, requestId: string, targetId?: string) => Promise<string | null>;
  now?: () => number;
  /** Tests only: WORKROOM_GIT_ANSWER_MS / WORKROOM_GIT_RECEIPT_WAIT_MS. */
  answerMs?: number;
  receiptWaitMs?: number;
}

class Refused extends Error { constructor(readonly refusal: WorkroomGitRefusal, readonly detail?: string) { super(refusal); } }
type Answer = WorkroomGitReviewResponse;

interface Repo {top: string; gitDir: string; head: string; operation: WorkroomGitStatus['operation']}

/** `# branch.*` headers and entries of `git status --porcelain=v2 -z --branch`. */
export function parseWorkroomGitStatusV2(stdout: string): {branch: string | null; upstream: string | null; ahead: number | null; behind: number | null;
  entries: {path: string; staged: string; unstaged: string; conflicted?: true}[]} {
  let branch: string | null = null, upstream: string | null = null, ahead: number | null = null, behind: number | null = null;
  const entries: {path: string; staged: string; unstaged: string; conflicted?: true}[] = [];
  const records = stdout.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (!record) continue;
    if (record.startsWith('# branch.head ')) { const name = record.slice(14); branch = name === '(detached)' ? null : name; continue; }
    if (record.startsWith('# branch.upstream ')) { upstream = record.slice(18); continue; }
    if (record.startsWith('# branch.ab ')) { const m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record); if (m) { ahead = Number(m[1]); behind = Number(m[2]); } continue; }
    if (record.startsWith('#')) continue;
    const kind = record[0];
    if (kind === '?') { entries.push({path: record.slice(2), staged: '?', unstaged: '?'}); continue; }
    if (kind === '!') continue;
    const parts = record.split(' ');
    if (kind === '1') { const xy = parts[1] ?? '..'; entries.push({path: parts.slice(8).join(' '), staged: xy[0]!, unstaged: xy[1]!}); continue; }
    if (kind === '2') { const xy = parts[1] ?? '..'; entries.push({path: parts.slice(9).join(' '), staged: xy[0]!, unstaged: xy[1]!}); i++; continue; }
    if (kind === 'u') { entries.push({path: parts.slice(10).join(' '), staged: 'U', unstaged: 'U', conflicted: true}); continue; }
  }
  return {branch, upstream, ahead, behind, entries};
}

/** The host's diff review and git actions for this Mac's Workroom sessions. */
export class WorkroomGitReview {
  readonly #deps: WorkroomGitReviewDependencies;
  readonly #read: WorkroomTurnGitRunner;
  readonly #write: WorkroomGitWriteRunner;
  readonly #files: WorkroomGitReviewFiles;
  readonly #now: () => number;
  readonly #receipts = new Map<string, {key: string; done: Promise<WorkroomGitReceipt>}>();
  constructor(dependencies: WorkroomGitReviewDependencies) {
    this.#deps = dependencies;
    this.#read = dependencies.read ?? createWorkroomTurnGitRunner(undefined, WORKROOM_GIT_DIFF_BYTES);
    this.#write = dependencies.write ?? createWorkroomGitWriteRunner();
    this.#files = dependencies.files ?? realFiles;
    this.#now = dependencies.now ?? Date.now;
  }

  /** The local `gitReview` operation. Throws only for a malformed request; every other «no» is a refusal in the answer. */
  async perform(value: unknown): Promise<Answer> {
    const request = normalizeWorkroomGitReviewRequest(value);
    if (request.action === 'status' || request.action === 'diff' || request.action === 'turnDiff') {
      try { return await this.#readOperation(request); }
      catch (error) { return {gitReview: {action: request.action, refusal: error instanceof Refused ? error.refusal : 'failed', ...(error instanceof Refused && error.detail ? {detail: error.detail} : {})}}; }
    }
    if (request.action === 'receipt') return {gitReview: {action: 'receipt', receipt: await this.#lookup(request)}};
    return {gitReview: {action: request.action, receipt: await this.#act(request)}};
  }

  // ---- reads ----------------------------------------------------------------------------------------------------------

  #git(cwd: string, deadline: number) {
    return async (args: readonly string[]): Promise<WorkroomTurnGitRun> => {
      const left = deadline - this.#now();
      if (left <= 0) throw new Refused('timeout');
      const result = await this.#read(cwd, args, Math.min(WORKROOM_GIT_READ_COMMAND_MS, left));
      if (result.failed) throw new Refused('unavailable');
      if (result.timedOut) throw new Refused('timeout');
      return result;
    };
  }

  async #repo(cwd: string, git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>): Promise<Repo> {
    const where = await git(['rev-parse', '--absolute-git-dir', '--show-toplevel', 'HEAD']);
    const [gitDir, top, head] = where.stdout.split('\n');
    if (!gitDir || !top) throw new Refused('not-git');
    if (where.code !== 0 || !head || !/^[0-9a-f]{40,64}$/.test(head)) throw new Refused('unavailable');
    const filter = await git(['config', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$']);
    if (filter.stdout.trim()) throw new Refused('filter');
    const has = (name: string) => this.#files.exists(join(gitDir, name));
    const operation: Repo['operation'] = has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge'
      : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : null;
    return {top, gitDir, head, operation};
  }

  #where(sessionId: string): {cwd: string; targetId?: string} {
    const session = this.#deps.session(sessionId);
    if (!session) throw new Refused('no-session');
    return session;
  }

  async #readOperation(request: Extract<WorkroomGitReviewRequest, {action: 'status' | 'diff' | 'turnDiff'}>): Promise<Answer> {
    const deadline = this.#now() + WORKROOM_GIT_READ_TOTAL_MS;
    if (request.action === 'turnDiff') {
      const base = this.#deps.turnChanges?.turnFile(request.sessionId, request.startedAt, request.path) ?? null;
      if (!base) throw new Refused('turn-gone');
      const git = this.#git(base.cwd, deadline);
      await this.#repo(base.cwd, git);
      const flags = {...(base.endSignature !== null && base.endSignature !== base.currentSignature ? {drifted: true} : {}), ...(base.note === 'carried' ? {carried: true} : {})};
      const against = `턴 시작 커밋 ${workroomGitShortHash(base.head)}`;
      if (base.note === 'removed') return {gitReview: {action: 'turnDiff', diff: {path: request.path, kind: 'missing', added: null, deleted: null, rows: [], against, ...flags}}};
      if (base.note === 'new' && await this.#untracked(git, request.path)) return {gitReview: {action: 'turnDiff', diff: {...this.#wholeFile(base.cwd, request.path, against), ...flags}}};
      const diff = await this.#diff(git, base.cwd, request.path, [base.head], against);
      return {gitReview: {action: 'turnDiff', diff: {...diff, ...flags}}};
    }
    const {cwd} = this.#where(request.sessionId);
    const git = this.#git(cwd, deadline);
    const repo = await this.#repo(cwd, git);
    const top = this.#git(repo.top, deadline);
    if (request.action === 'status') return {gitReview: {action: 'status', status: await this.#status(top, repo, request.base)}};
    let side: string[], against: string;
    const untracked = request.side !== 'staged' && await this.#untracked(top, request.path);
    if (untracked) return {gitReview: {action: 'diff', diff: this.#wholeFile(repo.top, request.path, '새 파일 (추적 전)')}};
    switch (request.side as WorkroomGitDiffSide) {
      case 'head': side = [repo.head]; against = `HEAD ${workroomGitShortHash(repo.head)}`; break;
      case 'staged': side = ['--cached', repo.head]; against = `HEAD ${workroomGitShortHash(repo.head)} (스테이지된 변경)`; break;
      case 'unstaged': side = []; against = '스테이지 (아직 스테이지하지 않은 변경)'; break;
      default: {
        const bases = await this.#bases(top);
        if (!request.base || !bases.list.includes(request.base)) throw new Refused('not-listed');
        const mergeBase = await this.#mergeBase(top, request.base);
        if (!mergeBase) throw new Refused('not-listed', `${request.base}와 공통 조상이 없습니다.`);
        side = [mergeBase]; against = `${request.base}과의 공통 조상 ${workroomGitShortHash(mergeBase)}`;
      }
    }
    return {gitReview: {action: 'diff', diff: await this.#diff(top, repo.top, request.path, side, against)}};
  }

  async #untracked(git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>, path: string): Promise<boolean> {
    const listed = await git(['ls-files', '-z', '--others', '--exclude-standard', '--', path]);
    return listed.code === 0 && listed.stdout.split('\0').includes(path);
  }

  #wholeFile(cwd: string, path: string, against: string): WorkroomGitDiff {
    const bytes = this.#files.read(join(cwd, path), WORKROOM_GIT_NEW_FILE_BYTES);
    if (bytes === null) return {path, kind: 'missing', added: null, deleted: null, rows: [], against, untracked: true};
    if (bytes === 'large') return {path, kind: 'large', added: null, deleted: null, rows: [], against, untracked: true};
    if (bytes.includes(0)) return {path, kind: 'binary', added: null, deleted: null, rows: [], against, untracked: true};
    const whole = workroomGitNewFileRows(bytes.toString('utf8'));
    return {path, kind: whole.rows.length ? 'text' : 'none', added: whole.added, deleted: 0, rows: whole.rows, against, untracked: true, ...(whole.truncated ? {truncated: true} : {})};
  }

  /** `git diff <side> -- path`: counts first (binary shows as «-»), then the text unless the file or the output is too large. */
  async #diff(git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>, cwd: string, path: string, side: string[], against: string): Promise<WorkroomGitDiff> {
    const common = ['--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-color'];
    const numstat = await git(['diff', '--numstat', '-z', ...common, ...side, '--', path]);
    if (numstat.code !== 0) throw new Refused('failed');
    const counted = /^(-|\d+)\t(-|\d+)\t/.exec(numstat.stdout);
    if (!counted) return {path, kind: 'none', added: 0, deleted: 0, rows: [], against};
    const added = counted[1] === '-' ? null : Number(counted[1]), deleted = counted[2] === '-' ? null : Number(counted[2]);
    if (added === null || deleted === null) return {path, kind: 'binary', added: null, deleted: null, rows: [], against};
    const size = this.#files.size(join(cwd, path));
    if (size !== null && size > WORKROOM_GIT_FILE_BYTES) return {path, kind: 'large', added, deleted, rows: [], against};
    const text = await git(['diff', '-U3', ...common, ...side, '--', path]);
    if (text.overflow) return {path, kind: 'large', added, deleted, rows: [], against};
    if (text.code !== 0) throw new Refused('failed');
    const parsed = parseWorkroomGitDiff(text.stdout);
    if (parsed.binary) return {path, kind: 'binary', added: null, deleted: null, rows: [], against};
    return {path, kind: parsed.rows.length ? 'text' : 'none', added, deleted, rows: parsed.rows, against, ...(parsed.truncated ? {truncated: true} : {})};
  }

  async #bases(git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>): Promise<{list: string[]; preferred: string | null}> {
    const refs = await git(['for-each-ref', '--format=%(refname:short)', '--count=400', 'refs/heads', 'refs/remotes']);
    const all = refs.code === 0 ? refs.stdout.split('\n').filter(ref => ref && !ref.endsWith('/HEAD') && WORKROOM_GIT_REF.test(ref)) : [];
    const originHead = await git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
    const named = originHead.code === 0 ? originHead.stdout.trim() : '';
    const preferred = [named, 'origin/main', 'origin/master', 'main', 'master'].find(ref => ref && all.includes(ref)) ?? null;
    // The likely bases first (origin's default, then local main/master), then the rest as git listed them.
    const order = [preferred, 'origin/main', 'origin/master', 'main', 'master'].filter((ref): ref is string => !!ref && all.includes(ref));
    const list = [...new Set([...order, ...all])].slice(0, WORKROOM_GIT_BASES);
    return {list, preferred};
  }

  async #mergeBase(git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>, ref: string): Promise<string | null> {
    const found = await git(['merge-base', '--end-of-options', ref, 'HEAD']);
    const hash = found.stdout.trim();
    return found.code === 0 && /^[0-9a-f]{40,64}$/.test(hash) ? hash : null;
  }

  #lines(cwd: string, path: string): number | null {
    const bytes = this.#files.read(join(cwd, path), 256 * 1024);
    if (bytes === null || bytes === 'large' || bytes.includes(0)) return null;
    if (!bytes.length) return 0;
    let lines = 0;
    for (const byte of bytes) if (byte === 10) lines++;
    return bytes[bytes.length - 1] === 10 ? lines : lines + 1;
  }

  async #status(git: (args: readonly string[]) => Promise<WorkroomTurnGitRun>, repo: Repo, wanted?: string): Promise<WorkroomGitStatus> {
    const raw = await git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--no-renames', '--ignore-submodules=all']);
    if (raw.overflow) throw new Refused('failed', '변경 파일이 너무 많아 목록을 만들지 않았습니다.');
    if (raw.code !== 0) throw new Refused('failed');
    const parsed = parseWorkroomGitStatusV2(raw.stdout);
    const numstat = await git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', repo.head, '--']);
    const lines = new Map<string, {added: number | null; deleted: number | null}>();
    if (numstat.code === 0) for (const record of numstat.stdout.split('\0')) {
      const m = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(record);
      if (m) lines.set(m[3]!, {added: m[1] === '-' ? null : Number(m[1]), deleted: m[2] === '-' ? null : Number(m[2])});
    }
    let counted = 0;
    const files: WorkroomGitFile[] = [];
    for (const entry of parsed.entries) {
      if (!isWorkroomGitPath(entry.path) || files.length >= WORKROOM_GIT_STATUS_FILES) continue;
      const known = lines.get(entry.path);
      const newLines = entry.staged === '?' && counted < NEW_FILE_COUNTED ? (counted++, this.#lines(repo.top, entry.path)) : null;
      files.push({path: entry.path, staged: entry.staged, unstaged: entry.unstaged,
        added: known ? known.added : entry.staged === '?' ? newLines : null, deleted: known ? known.deleted : entry.staged === '?' && newLines !== null ? 0 : null});
    }
    const hasOrigin = (await git(['config', '--get', 'remote.origin.url'])).code === 0;
    const bases = await this.#bases(git);
    const ref = wanted ?? bases.preferred;
    let base: WorkroomGitStatus['base'] = null;
    if (ref) {
      if (!bases.list.includes(ref)) throw new Refused('not-listed', `${ref}는 이 저장소의 브랜치 목록에 없습니다.`);
      const mergeBase = await this.#mergeBase(git, ref);
      const baseFiles: WorkroomGitBaseFile[] = [];
      let total = 0, added = 0, deleted = 0;
      if (mergeBase) {
        const diff = await git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', mergeBase, '--']);
        if (diff.code === 0 && !diff.overflow) for (const record of diff.stdout.split('\0')) {
          const m = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(record);
          if (!m) continue;
          total++;
          const a = m[1] === '-' ? null : Number(m[1]), d = m[2] === '-' ? null : Number(m[2]);
          added += a ?? 0; deleted += d ?? 0;
          if (isWorkroomGitPath(m[3]) && baseFiles.length < WORKROOM_GIT_STATUS_FILES) baseFiles.push({path: m[3]!, added: a, deleted: d});
        }
        for (const file of files) if (file.staged === '?') {
          total++; added += file.added ?? 0;
          if (baseFiles.length < WORKROOM_GIT_STATUS_FILES) baseFiles.push({path: file.path, added: file.added, deleted: file.deleted, untracked: true});
        }
        baseFiles.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      }
      base = {ref, mergeBase, files: baseFiles, total, added, deleted};
    }
    return {branch: parsed.branch && WORKROOM_GIT_REF.test(parsed.branch) ? parsed.branch : null, head: repo.head,
      upstream: parsed.upstream && WORKROOM_GIT_REF.test(parsed.upstream) ? parsed.upstream : null, ahead: parsed.ahead, behind: parsed.behind, hasOrigin,
      operation: repo.operation, conflicted: parsed.entries.filter(entry => entry.conflicted).length, files, total: parsed.entries.length, base, bases: bases.list,
      defaultBase: bases.preferred};
  }

  // ---- actions --------------------------------------------------------------------------------------------------------

  /** The final receipt, or «unknown / running» when it is not there within `ms` (the run keeps going and keeps its lease). */
  async #within(done: Promise<WorkroomGitReceipt>, ms: number, request: {requestId: string; action: WorkroomGitReviewAction}): Promise<WorkroomGitReceipt> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([done, new Promise<WorkroomGitReceipt>(resolve => { timer = setTimeout(() => resolve(this.#receipt(request, 'unknown', '', 'running')), Math.max(1, ms)); })]);
    } finally { clearTimeout(timer); }
  }

  /** One receipt per requestId: asked again, the same run answers (never a second run). */
  #act(request: Extract<WorkroomGitReviewRequest, {requestId: string; action: WorkroomGitReviewAction}>): Promise<WorkroomGitReceipt> {
    const key = `${request.action}:${request.sessionId}`;
    const known = this.#receipts.get(request.requestId);
    if (known) {
      if (known.key !== key) throw new Error('같은 요청 번호로 다른 git 작업을 보낼 수 없습니다.');
      return this.#within(known.done, this.#deps.answerMs ?? WORKROOM_GIT_ANSWER_MS, request);
    }
    const done = this.#run(request).catch((): WorkroomGitReceipt => this.#receipt(request, 'unknown', '', 'unknown-outcome'));
    this.#receipts.set(request.requestId, {key, done});
    while (this.#receipts.size > WORKROOM_GIT_RECEIPTS) this.#receipts.delete(this.#receipts.keys().next().value!);
    return this.#within(done, this.#deps.answerMs ?? WORKROOM_GIT_ANSWER_MS, request);
  }

  /** 「결과 확인」: the receipt kept for the id — never a run. None in this sidecar (restart, eviction) is `no-receipt`. */
  async #lookup(request: Extract<WorkroomGitReviewRequest, {action: 'receipt'}>): Promise<WorkroomGitReceipt> {
    const asked = {requestId: request.requestId, action: request.of};
    const known = this.#receipts.get(request.requestId);
    if (!known) return this.#receipt(asked, 'unknown', '', 'no-receipt');
    if (known.key !== `${request.of}:${request.sessionId}`) throw new Error('같은 요청 번호로 다른 git 작업을 물을 수 없습니다.');
    return this.#within(known.done, this.#deps.receiptWaitMs ?? WORKROOM_GIT_RECEIPT_WAIT_MS, asked);
  }

  #receipt(request: {requestId: string; action: WorkroomGitReviewAction}, outcome: WorkroomGitReceipt['outcome'], output: string, refusal?: WorkroomGitRefusal, head?: string): WorkroomGitReceipt {
    return {requestId: request.requestId, action: request.action, outcome, actor: 'person', at: this.#now(), output: projectGitText(output.trim(), 4_000),
      ...(refusal ? {refusal} : {}), ...(head ? {head} : {})};
  }

  /** The repository's state and every refusal an action has; run before the lease and again under it. */
  async #checked(request: Extract<WorkroomGitReviewRequest, {requestId: string; action: WorkroomGitReviewAction}>, cwd: string): Promise<{repo: Repo; status: WorkroomGitStatus}> {
    const deadline = this.#now() + WORKROOM_GIT_READ_TOTAL_MS;
    const repo = await this.#repo(cwd, this.#git(cwd, deadline));
    if (repo.operation) throw new Refused('in-progress');
    const status = await this.#status(this.#git(repo.top, deadline), repo);
    if (status.conflicted) throw new Refused('conflicted');
    if (request.action === 'stage' && !status.files.some(file => file.path === request.path && (file.unstaged !== '.' || file.staged === '?'))) throw new Refused('not-listed');
    if (request.action === 'unstage' && !status.files.some(file => file.path === request.path && file.staged !== '.' && file.staged !== '?')) throw new Refused('not-listed');
    if (request.action === 'commit' && !status.files.some(file => file.staged !== '.' && file.staged !== '?')) throw new Refused('nothing-staged');
    if ((request.action === 'push' || request.action === 'pull') && !status.branch) throw new Refused('detached');
    if ((request.action === 'push' || request.action === 'pull') && !status.hasOrigin) throw new Refused('no-origin');
    return {repo, status};
  }

  async #run(request: Extract<WorkroomGitReviewRequest, {requestId: string; action: WorkroomGitReviewAction}>): Promise<WorkroomGitReceipt> {
    let where: {cwd: string; targetId?: string};
    let repo: Repo;
    try {
      where = this.#where(request.sessionId);
      repo = (await this.#checked(request, where.cwd)).repo;
    } catch (error) {
      if (error instanceof Refused) return this.#receipt(request, 'refused', error.detail ?? '', error.refusal);
      throw error;
    }
    const lease = this.#deps.withLease ?? (async <T>(_cwd: string, _label: string, work: () => Promise<T>) => work());
    try {
      return await lease(repo.top, `workroom-git-${request.action}`, async () => {
        // Every check again under the lease, on a fresh status: another writer (a terminal, another app) may have started a
        // merge, left a conflict, switched branch or changed the index in between. The run uses this status, not the first.
        let fresh: {repo: Repo; status: WorkroomGitStatus};
        try { fresh = await this.#checked(request, where.cwd); }
        catch (error) { if (error instanceof Refused) return this.#receipt(request, 'refused', error.detail ?? '', error.refusal); throw error; }
        return this.#execute(request, fresh.repo.top, fresh.status, where);
      });
    } catch (error) {
      if (error instanceof Refused) return this.#receipt(request, 'refused', error.detail ?? '', error.refusal);
      // The lease is held by another writer (or the app is shutting down): nothing ran.
      return this.#receipt(request, 'refused', error instanceof Error ? error.message : '', 'busy');
    }
  }

  async #execute(request: Extract<WorkroomGitReviewRequest, {requestId: string; action: WorkroomGitReviewAction}>, top: string, status: WorkroomGitStatus, where: {cwd: string; targetId?: string}): Promise<WorkroomGitReceipt> {
    const finish = async (run: WorkroomGitWriteRun): Promise<WorkroomGitReceipt> => {
      const output = `${run.stdout}${run.stderr ? `\n${run.stderr}` : ''}`;
      if (run.failed) return this.#receipt(request, 'refused', '', 'unavailable');
      if (run.timedOut) return this.#receipt(request, 'unknown', output, 'unknown-outcome');
      if (run.code !== 0) return this.#receipt(request, 'failed', output, 'failed');
      const head = await this.#read(top, ['rev-parse', 'HEAD'], WORKROOM_GIT_READ_COMMAND_MS).catch(() => null);
      const hash = head?.code === 0 ? head.stdout.trim() : '';
      return this.#receipt(request, 'done', output, undefined, /^[0-9a-f]{40,64}$/.test(hash) ? hash : undefined);
    };
    switch (request.action) {
      case 'stage': return finish(await this.#write(top, ['add', '--', request.path], WORKROOM_GIT_STAGE_MS));
      case 'unstage': return finish(await this.#write(top, ['restore', '--staged', '--', request.path], WORKROOM_GIT_STAGE_MS));
      case 'commit': return finish(await this.#write(top, ['commit', '--cleanup=strip', '-m', request.message], WORKROOM_GIT_COMMIT_MS));
      case 'pull': return finish(await this.#write(top, ['pull', '--ff-only', '--no-rebase', 'origin', status.branch!], WORKROOM_GIT_NETWORK_MS));
      case 'push': {
        if (this.#deps.pushConfigured) {
          // Awaited to its end inside the lease (its own steps are time-bounded): a slow push keeps the repository's one
          // writer until it is over. The window's answer is capped separately (#within) and reads «running» meanwhile.
          const configured = await this.#deps.pushConfigured(top, request.requestId, where.targetId).then(value => ({value}), (error: unknown) => ({error}));
          if ('error' in configured) {
            const message = configured.error instanceof Error ? configured.error.message : '';
            // git push may have reached the server: unknown, so the person checks instead of pushing again with a new id.
            if ((configured.error as {outcomeUnknown?: unknown} | null)?.outcomeUnknown === true) return this.#receipt(request, 'unknown', message, 'unknown-outcome');
            return this.#receipt(request, 'failed', message, 'failed');
          }
          if (configured.value !== null) return this.#receipt(request, 'done', configured.value, undefined, status.head);
        }
        // Never a force: no --force, no +refspec (the branch name cannot hold one), no --mirror.
        return finish(await this.#write(top, ['push', '--set-upstream', 'origin', `refs/heads/${status.branch}:refs/heads/${status.branch}`], WORKROOM_GIT_NETWORK_MS));
      }
    }
  }
}
