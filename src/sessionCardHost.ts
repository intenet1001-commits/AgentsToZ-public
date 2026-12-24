import {execFile} from 'node:child_process';
import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {macSafeGitCommand} from './macDeveloperToolsGuard';
import {formatSessionCard, homeRelative, parseSessionRefs, readSessionIdentity, resolveSessionRef, sessionCardLine, type OrcaJson, type ResolvedSession,
  type SessionCard, type SessionIdentity, type SessionResolveDeps} from './sessionCard';

/**
 * This Mac's side of 세션 카드 (src/sessionCard.ts): Orca's CLI, Git's branch, and the existence — never the content — of
 * Claude and Codex transcripts. Used by the MCP server process and by its `session-card` subcommand, so it needs no
 * AgentsToZ host; what only the host knows (this Mac's name, the session number) comes in through `extras`.
 */
const ORCA_CANDIDATES = ['/Applications/Orca.app/Contents/Resources/bin/orca', join(homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca'), '/opt/homebrew/bin/orca', '/usr/local/bin/orca'];
export function findOrcaCli(): string | null {
  if (process.platform !== 'darwin') return null;
  return ORCA_CANDIDATES.find(path => existsSync(path)) ?? null;
}

/** Orca's own JSON (`ok`, `result`, `error.code`), or null when it did not answer within the time. */
export function orcaJsonRunner(cli: string, timeoutMs = 6_000): (args: string[]) => Promise<OrcaJson> {
  return args => new Promise(resolve => {
    execFile(cli, [...args, '--json'], {timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, cwd: '/'}, (_error, stdout) => {
      const text = String(stdout ?? '');
      let parsed: {ok?: unknown; result?: unknown; error?: {code?: unknown}} | null = null;
      try { parsed = JSON.parse(text); } catch { const at = text.indexOf('{'); try { parsed = at >= 0 ? JSON.parse(text.slice(at)) : null; } catch { parsed = null; } }
      if (!parsed || typeof parsed.ok !== 'boolean') return resolve(null);
      resolve({ok: parsed.ok, result: parsed.result, ...(typeof parsed.error?.code === 'string' ? {errorCode: parsed.error.code} : {})});
    });
  });
}

/** The branch, or null — also when this Mac has only the /usr/bin/git stub, which would open Apple's installer window. */
export function gitBranch(cwd: string): Promise<string | null> {
  const git = macSafeGitCommand({fallback: '/usr/bin/git'});
  if (!git) return Promise.resolve(null);
  return new Promise(resolve => execFile(git, ['-C', cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'], {timeout: 3_000},
    (error, stdout) => resolve(error ? null : String(stdout).trim().slice(0, 200) || null)));
}

/** `~/.claude/projects/<folder>/<uuid>.jsonl`: the folder's name, when that file exists. */
export function claudeTranscriptFolder(home: string, uuid: string): string | null {
  const root = join(home, '.claude', 'projects');
  let folders: string[] = [];
  try { folders = readdirSync(root); } catch { return null; }
  return folders.slice(0, 5_000).find(folder => existsSync(join(root, folder, `${uuid}.jsonl`))) ?? null;
}
/** `~/.codex/sessions/YYYY/MM/DD/rollout-…<id>.jsonl` exists. Names only; newest days first, bounded. */
export function codexRolloutExists(home: string, id: string): boolean {
  const root = join(home, '.codex', 'sessions');
  const list = (path: string) => { try { return readdirSync(path).sort().reverse(); } catch { return []; } };
  let days = 0;
  for (const year of list(root)) for (const month of list(join(root, year))) for (const day of list(join(root, year, month))) {
    if (++days > 400) return false;
    if (list(join(root, year, month, day)).some(name => name.startsWith('rollout-') && name.endsWith(`${id}.jsonl`))) return true;
  }
  return false;
}

export interface SessionCardExtras {
  device?: string | null; sessionNumber?: string | null; project?: {id: string; name: string} | null;
  /** The caller's Orca terminal as the host found it by process (Codex hides its environment from tools). */
  terminal?: string | null;
  /** The caller's Workroom as the host found it by process, for the same reason. */
  workroomId?: string | null;
  sessionNumberLookup?: SessionResolveDeps['sessionNumber'];
  /** Orca's CLI in place of this Mac's (tests); null: no Orca. */
  orca?: SessionResolveDeps['orca'] | null;
}
export function localResolveDeps(extras: SessionCardExtras = {}, home = homedir()): SessionResolveDeps {
  const cli = extras.orca === undefined ? findOrcaCli() : null;
  const orca = extras.orca === undefined ? (cli ? orcaJsonRunner(cli) : null) : extras.orca;
  return {...(orca ? {orca} : {}), claudeTranscript: uuid => claudeTranscriptFolder(home, uuid), codexRollout: id => codexRolloutExists(home, id),
    ...(extras.sessionNumberLookup ? {sessionNumber: extras.sessionNumberLookup} : {}), device: extras.device ?? null, home};
}

/** This conversation's card: its own variables, then Orca for the session ID of its terminal, then Git for the branch. */
export async function buildSelfSessionCard(env: Record<string, string | undefined>, cwd: string, extras: SessionCardExtras = {}): Promise<{card: SessionCard; cardText: string; cardLine: string; self?: ResolvedSession}> {
  const identity: SessionIdentity = readSessionIdentity(env, cwd);
  const home = env.HOME || homedir();
  if (!identity.workroomId && extras.workroomId) identity.workroomId = extras.workroomId;
  if (!identity.orca?.terminal && extras.terminal) identity.orca = {terminal: extras.terminal, paneKey: identity.orca?.paneKey ?? null, worktreeId: identity.orca?.worktreeId ?? null};
  const deps = localResolveDeps(extras, home);
  const terminal = identity.orca?.terminal ?? null;
  const [self, branch] = await Promise.all([
    terminal && deps.orca ? resolveSessionRef({kind: 'orca-terminal', id: terminal, text: terminal}, deps).catch(() => undefined) : Promise.resolve(undefined),
    gitBranch(cwd),
  ]);
  if (identity.orca && self?.ids.paneKey && !identity.orca.paneKey) identity.orca.paneKey = self.ids.paneKey;
  // The terminal's AI, when this process's own variables did not say (an AI that sets none, such as agy).
  if (!identity.agent && self?.agent && /^(claude|codex|hermes|agy)$/.test(self.agent)) identity.agent = self.agent as SessionIdentity['agent'];
  const card: SessionCard = {identity, device: extras.device ?? null, orcaSessionId: self?.ids.orcaSessionId ?? null, sessionNumber: extras.sessionNumber ?? null,
    project: extras.project ?? null, branch, place: homeRelative(cwd, home)};
  return {card, cardText: formatSessionCard(card), cardLine: sessionCardLine(card), ...(self ? {self} : {})};
}

export async function resolvePastedSessions(text: string, extras: SessionCardExtras = {}): Promise<{refs: number; sessions: ResolvedSession[]; note?: string}> {
  const refs = parseSessionRefs(text);
  if (!refs.length) return {refs: 0, sessions: [], note: '붙여넣은 글에서 세션 ID(orca_session_id:…, term_…, atzs_…, claude:…, codex:…, hermes:…, UUID)를 찾지 못했습니다.'};
  const deps = localResolveDeps(extras);
  const sessions = await Promise.all(refs.map(ref => resolveSessionRef(ref, deps)));
  // One conversation named twice (its card holds several IDs) is said once, by its terminal or its Orca session.
  const seen = new Set<string>();
  return {refs: refs.length, sessions: sessions.filter(row => {
    const key = row.ids.terminal ?? row.ids.orcaSessionId ?? row.ids.sessionNumber ?? row.ref;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })};
}
