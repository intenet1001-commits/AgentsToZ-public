import {usageWindowFromFile} from './usageLimits';
import {createHash} from 'node:crypto';
import {lstatSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {cliAccountId, HOST_CLI_ACCOUNT_ID} from './cliAccountProtocol';
import {readLocalMetadataFile} from './localMetadataFile';
import type {WorkroomWeeklyUsageResult} from './workroomWeeklyUsageReader';
import type {ClaudeUsageReading} from './claudeUsageReport';

/**
 * A Claude account's weekly figure from wherever that account's CLI last ran on this Mac — a terminal, an IDE, a Workroom
 * (2026-11-24, the person: 「워크룸에 한정되면 안 되지」). Before this the only per-account source was a live Workroom
 * (src/workroomWeeklyUsageReader.ts), so an account used only from a terminal read 「워크룸에서 쓰면 표시」 for ever.
 *
 * The status-line hook (src/weeklyUsageHook.ts, v4) leaves one small file per CLI setup folder; the folder is the account.
 * This reader shows a file only when
 *  - the account's folder still runs our unmodified hook (`connected`),
 *  - the file names that same folder, is private, and its time and bucket are plausible,
 *  - its week has not ended, and it is at most seven days old,
 *  - the login in that folder has not changed since this process first read it. The login digest is kept in memory only
 *    (the rule of src/cliAccountIdentity.ts). Residual: a login changed outside the app, then an app restart, then no
 *    Claude use under the new login — the old figure shows as 「이전 값」 until that account's CLI is used once.
 * Read-only. Nothing here is sent to a client except the figure, its time and a plain reason.
 */
export const CLAUDE_ACCOUNT_OBSERVATION_MAX_AGE_MS = 7 * 24 * 3600_000;
export interface ClaudeAccountUsageSource {configDirectory: string; identity: string | null}
const WAITING = '이 계정으로 Claude를 쓰면 표시됩니다.';
/** The folder does not run our hook: using Claude will never bring a figure, so the phone says how to connect it. */
export const CLAUDE_USAGE_NOT_CONNECTED = '이 계정의 Claude 설정에 사용량 연결이 없습니다.';

export function claudeAccountObservationFile(configDirectory: string): string {
  return createHash('sha256').update(configDirectory, 'utf8').digest('hex') + '.json';
}
function privateDir(path: string) {
  const s = lstatSync(path);
  return s.isDirectory() && !s.isSymbolicLink() && (process.platform === 'win32' || s.uid === process.getuid?.() && (s.mode & 0o077) === 0);
}

export class ClaudeAccountUsageReader {
  #logins = new Map<string, {identity: string; since: number}>();
  constructor(private readonly deps: {
    appDataDir: string;
    /** The account's CLI setup folder and a process-local digest of the login it holds; null for an unknown account. */
    source: (accountId: string) => ClaudeAccountUsageSource | null;
    /** Whether that folder's settings still run our unmodified hook (WeeklyUsageHost.workroomCaptureConnected). */
    connected: (configDirectory: string) => boolean;
    now?: () => number;
  }) {}
  status(accountId: string): WorkroomWeeklyUsageResult {
    if (!cliAccountId(accountId)) throw Error('사용량 조회 계정을 확인하세요.');
    const empty = (reason = WAITING): WorkroomWeeklyUsageResult => ({provider: 'claude', accountId, state: 'waiting', reason, buckets: [], checkedAt: null});
    const now = (this.deps.now ?? Date.now)();
    try {
      const source = this.deps.source(accountId);
      if (!source || !source.identity) return empty();
      const folder = realpathSync(source.configDirectory);
      if (!this.deps.connected(source.configDirectory)) return empty(CLAUDE_USAGE_NOT_CONNECTED);
      // A login that changed while this process watched: nothing seen before the change belongs to the new login.
      const known = this.#logins.get(folder);
      if (!known) { if (this.#logins.size >= 64) this.#logins.clear(); this.#logins.set(folder, {identity: source.identity, since: 0}); }
      else if (known.identity !== source.identity) this.#logins.set(folder, {identity: source.identity, since: now});
      const since = this.#logins.get(folder)!.since;
      const root = join(this.deps.appDataDir, 'weekly-usage'), dir = join(root, 'accounts');
      if (!privateDir(root) || !privateDir(dir)) return empty();
      const path = join(dir, claudeAccountObservationFile(folder)), s = lstatSync(path);
      if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 4096 || process.platform !== 'win32' && (s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0)) return empty();
      const text = readLocalMetadataFile(path, 4096);
      if (!text) return empty();
      const row = JSON.parse(text), at = Date.parse(row?.checkedAt);
      if (!row || row.version !== 1 || row.provider !== 'claude' || row.configDirectory !== folder || !Number.isFinite(at) || at > now + 60_000
        || now - at > CLAUDE_ACCOUNT_OBSERVATION_MAX_AGE_MS || at < since || !Array.isArray(row.buckets) || row.buckets.length !== 1) return empty();
      const b = row.buckets[0];
      if (!b || b.label !== '주간' || typeof b.remainingPercent !== 'number' || !Number.isFinite(b.remainingPercent) || b.remainingPercent < 0 || b.remainingPercent > 100
        || !(b.resetsAt === null || typeof b.resetsAt === 'number' && Number.isFinite(b.resetsAt) && b.resetsAt > 0)) return empty();
      // A week that has ended is not this week's figure.
      if (b.resetsAt !== null && b.resetsAt * 1000 <= now) return empty();
      const state = now - at > 15 * 60_000 ? 'stale' : 'ready';
      const scope = accountId === HOST_CLI_ACCOUNT_ID ? '이 Mac 원래 로그인' : '이 계정';
      return {provider: 'claude', accountId, state, reason: `${scope}으로 실행한 Claude에서 본 ${state === 'stale' ? '이전 값' : '값'}입니다.`,
        buckets: [{label: '주간', remainingPercent: b.remainingPercent, resetsAt: b.resetsAt}], checkedAt: new Date(at).toISOString(),
        session: usageWindowFromFile(row.session)};
    } catch { return empty(); }
  }
}

/** The newer of a live Workroom's observation and the account's own: one figure per account, whichever saw it last. */
export function latestClaudeAccountUsage(workroom: WorkroomWeeklyUsageResult, account: WorkroomWeeklyUsageResult): WorkroomWeeklyUsageResult {
  const has = (r: WorkroomWeeklyUsageResult) => r.buckets.length > 0 && r.checkedAt !== null;
  if (has(workroom) && has(account)) return workroom.checkedAt! >= account.checkedAt! ? workroom : account;
  if (has(workroom)) return workroom;
  if (has(account)) return account;
  // Neither: say what would give a figure, without limiting it to a Workroom.
  return workroom.state === 'unsupported' ? workroom : {...workroom, state: 'waiting', reason: account.reason};
}

/**
 * When neither the hook nor a Workroom has a figure for this account, its CLI's own `/usage` report (src/claudeUsageReport.ts)
 * gives one — so an account whose status line is not ours is no longer 「확인 안 됨」 for ever (2026-12-17). A hook or Workroom
 * figure always wins: it is newer and costs no CLI.
 */
export function withClaudeUsageReport(result: WorkroomWeeklyUsageResult, report: ClaudeUsageReading | null, now = Date.now()): WorkroomWeeklyUsageResult {
  if (result.buckets.length > 0 && result.checkedAt !== null) return result;
  if (!report || result.state === 'unsupported') return result;
  const at = Date.parse(report.checkedAt);
  if (!Number.isFinite(at) || at > now + 60_000) return result;
  // A week that has ended is not this week's figure.
  if (report.weekly.resetsAt !== null && report.weekly.resetsAt * 1000 <= now) return result;
  const state = now - at > 15 * 60_000 ? 'stale' : 'ready';
  return {provider: 'claude', accountId: result.accountId, state, reason: `이 계정 Claude CLI의 /usage에서 본 ${state === 'stale' ? '이전 값' : '값'}입니다.`,
    buckets: [report.weekly], checkedAt: new Date(at).toISOString(), session: report.session, source: 'live'};
}
