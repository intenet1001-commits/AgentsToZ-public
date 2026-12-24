/** An Orca sidebar terminal requires an Orca-created checkout; an ordinary git worktree cannot be silently adopted. */
import {createHash} from 'node:crypto';
import {closeSync, existsSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {dirname, isAbsolute} from 'node:path';
import {Database} from 'bun:sqlite';
import {TeamOrcaCliFailure, type TeamExternalOrcaRunner} from './teamExternalHost';

export interface TeamOrcaCheckoutInput {requestId: string; teamId: string; memberId: string; primaryPath: string; baseCommit: string}
export interface TeamOrcaCheckoutResult {path: string; branch: string}
export interface TeamOrcaCheckoutGit {
  /** Canonical paths and Git common-dir from actual Git/realpath inspection, not copies of the requested values. */
  primaryPath: string; checkoutPath: string; primaryCommonDir: string; checkoutCommonDir: string;
  head: string; branch: string | null; worktrees: Array<{path: string; branch: string | null}>; branches: string[];
}
export interface TeamOrcaCheckoutRecord {
  version: 1; key: string; revision: number; fingerprint: string; input: TeamOrcaCheckoutInput;
  state: 'reserved' | 'created' | 'unknown' | 'refused'; result?: TeamOrcaCheckoutResult;
  /** Unverified candidate is retained for reconciliation, never treated as an owned/verified checkout. */
  candidate?: Partial<TeamOrcaCheckoutResult>; reason?: string;
  /** `refused`: the error code Orca answered with, when it gave one. */
  orcaCode?: string;
}
/** Durable atomic CAS. TeamStore can implement this in its own transaction instead of using the supplied SQLite factory. */
export interface TeamOrcaCheckoutJournal {
  read(key: string): Promise<TeamOrcaCheckoutRecord | null>;
  compareAndSet(key: string, revision: number | null, next: TeamOrcaCheckoutRecord): Promise<boolean>;
}
export interface TeamOrcaCheckoutDeps {
  journal: TeamOrcaCheckoutJournal;
  resolveOrcaCli(): string | null | Promise<string | null>;
  runOrca: TeamExternalOrcaRunner;
  /** Called before creation with newPath=primaryPath, then with the actual result.worktree.path. Must be read-only. */
  inspectGit(primaryPath: string, newPath: string): Promise<TeamOrcaCheckoutGit>;
  /** Caller additionally holds the existing workspace lease. No new checkout is created for a superseded member. */
  isCurrent?(input: TeamOrcaCheckoutInput): boolean;
}
export class TeamOrcaCheckoutError extends Error {
  /**
   * What this failure leaves on disk, for the team ledger: `none` — no checkout was made (the request never reached Orca,
   * or Orca refused it and Git shows nothing new); `unknown` — one may exist, at `candidate` when Orca named it.
   */
  readonly checkout: {created: 'none' | 'unknown'; path?: string; branch?: string};
  constructor(readonly code: string, readonly receipt?: TeamOrcaCheckoutRecord, message?: string) {
    super(message ?? checkoutMessage(code, receipt));
    const candidate = receipt?.state === 'unknown' ? receipt.candidate : undefined;
    this.checkout = NOTHING_MADE.has(code) ? {created: 'none'}
      : {created: 'unknown', ...(candidate?.path ? {path: candidate.path} : {}), ...(candidate?.branch ? {branch: candidate.branch} : {})};
  }
}
/** Failures that provably made no checkout: refused before the CLI ran, or refused by Orca with Git unchanged. */
const NOTHING_MADE = new Set(['ORCA_TEAM_CHECKOUT_INPUT_INVALID', 'ORCA_TEAM_CHECKOUT_STALE', 'ORCA_TEAM_CHECKOUT_NOT_CONNECTED', 'ORCA_TEAM_PRIMARY_UNVERIFIED',
  'ORCA_TEAM_CHECKOUT_REFUSED', 'ORCA_TEAM_CHECKOUT_REPO_NOT_ADDED', 'ORCA_TEAM_CHECKOUT_JOURNAL_CAPACITY']);
const worktreeName = (receipt?: TeamOrcaCheckoutRecord) => receipt ? `atz-${receipt.input.teamId}-${receipt.input.memberId}` : 'atz-…';
/** The person-readable line a team member's error shows; the code stays on `code`. */
function checkoutMessage(code: string, receipt?: TeamOrcaCheckoutRecord): string {
  const repo = receipt?.input.primaryPath ?? '이 저장소';
  switch (code) {
    case 'ORCA_TEAM_CHECKOUT_REPO_NOT_ADDED': return `Orca에 이 저장소(${repo})가 추가되어 있지 않아 Orca가 워크트리를 만들지 않았습니다. 아무것도 만들지 않았습니다 — `
      + `Orca 앱에서 이 저장소를 추가하거나(Add Repository) 터미널에서 orca repo add --path "${repo}"를 실행한 뒤, 새 requestId로 팀을 다시 만드세요.`;
    case 'ORCA_TEAM_CHECKOUT_REFUSED': return `Orca가 워크트리 만들기를 거절했습니다${receipt?.orcaCode ? `(${receipt.orcaCode})` : ''}. 아무것도 만들지 않았습니다 — Orca 앱에서 이 저장소(${repo})를 확인한 뒤 새 requestId로 팀을 다시 만드세요.`;
    case 'ORCA_TEAM_CHECKOUT_NOT_CONNECTED': return 'Orca CLI를 찾지 못해 Orca 워크트리를 만들지 않았습니다. Orca를 설치·실행한 뒤 새 requestId로 팀을 다시 만드세요.';
    case 'ORCA_TEAM_CHECKOUT_STALE': return '팀원이 바뀌어 Orca 워크트리를 만들지 않았습니다.';
    case 'ORCA_TEAM_PRIMARY_UNVERIFIED': return '주 체크아웃을 Git으로 확인하지 못해 Orca 워크트리를 만들지 않았습니다.';
    case 'ORCA_TEAM_CHECKOUT_INPUT_INVALID': return 'Orca 워크트리 요청 값이 올바르지 않아 만들지 않았습니다.';
    case 'ORCA_TEAM_CHECKOUT_CONFLICT': return '이 팀원의 Orca 워크트리는 다른 요청으로 이미 만들어졌거나 시도되었습니다. 다시 만들지 않습니다.';
    case 'ORCA_TEAM_CHECKOUT_UNKNOWN': return `Orca가 워크트리(${worktreeName(receipt)})를 만들었는지 확인하지 못했습니다. 다시 만들거나 지우지 않습니다 — `
      + `Orca 사이드바에서 그 워크트리가 생겼는지 확인하세요.`;
    default: return `Orca 워크트리를 만들지 못했습니다(${code}).`;
  }
}
const copy = <T>(value: T): T => structuredClone(value);
const fail = (code: string, receipt?: TeamOrcaCheckoutRecord): never => {throw new TeamOrcaCheckoutError(code, receipt ? copy(receipt) : undefined);};
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): value is string => typeof value === 'string' && !!value && !/[\x00-\x20\x7f]/.test(value);
const path = (value: unknown): value is string => typeof value === 'string' && isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
const branchName = (value: string) => value.replace(/^refs\/heads\//, '');
function safeBranch(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/.test(value) && value !== 'HEAD' && value !== '@' && !value.includes('..') && !value.includes('@{')
    && !value.endsWith('.') && !value.endsWith('/') && value.split('/').every(part => !!part && !part.startsWith('.') && !part.endsWith('.lock'));
}
const fingerprint = (input: TeamOrcaCheckoutInput) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
function normalize(raw: TeamOrcaCheckoutInput): TeamOrcaCheckoutInput {
  if (!raw || Object.keys(raw).some(key => !['requestId', 'teamId', 'memberId', 'primaryPath', 'baseCommit'].includes(key))
    || !text(raw.requestId) || raw.requestId.length > 200 || !text(raw.teamId) || !/^[a-zA-Z0-9_-]{1,80}$/.test(raw.teamId)
    || !text(raw.memberId) || !/^[a-zA-Z0-9_-]{1,24}$/.test(raw.memberId) || !path(raw.primaryPath) || !text(raw.baseCommit)
    || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(raw.baseCommit)) fail('ORCA_TEAM_CHECKOUT_INPUT_INVALID');
  return {requestId: raw.requestId, teamId: raw.teamId, memberId: raw.memberId, primaryPath: raw.primaryPath, baseCommit: raw.baseCommit.toLowerCase()};
}
function assertPrimary(facts: TeamOrcaCheckoutGit, primary: string): void {
  if (facts.primaryPath !== primary || facts.checkoutPath !== primary || !path(facts.primaryCommonDir) || facts.primaryCommonDir !== facts.checkoutCommonDir
    || facts.worktrees.filter(entry => entry.path === primary).length !== 1) fail('ORCA_TEAM_PRIMARY_UNVERIFIED');
}
function verify(before: TeamOrcaCheckoutGit, after: TeamOrcaCheckoutGit, input: TeamOrcaCheckoutInput, result: TeamOrcaCheckoutResult): void {
  const branch = branchName(after.branch ?? '');
  if (after.primaryPath !== input.primaryPath || after.primaryCommonDir !== before.primaryCommonDir || after.checkoutCommonDir !== before.primaryCommonDir
    || after.checkoutPath !== result.path || result.path === input.primaryPath || before.worktrees.some(entry => entry.path === result.path)
    || after.head.toLowerCase() !== input.baseCommit || !safeBranch(result.branch) || branch !== result.branch
    || before.branches.some(existing => branchName(existing) === result.branch)
    || after.worktrees.filter(entry => entry.path === result.path && branchName(entry.branch ?? '') === result.branch).length !== 1
    || after.worktrees.filter(entry => branchName(entry.branch ?? '') === result.branch).length !== 1
    || after.worktrees.filter(entry => entry.path === result.path).length !== 1
    || after.worktrees.filter(entry => entry.path === input.primaryPath).length !== 1) fail('ORCA_TEAM_CHECKOUT_GIT_UNVERIFIED');
}

type Refusal = {code?: string};
const orcaCode = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value) ? value : undefined;
/**
 * The runner's own failure: `refused` is Orca's {ok:false, error:{code}}. `unreadable` may still be a refusal, but only when
 * `orca repo list` then shows the repository missing. A timeout, or anything else thrown, is never one: the call may have gone through.
 */
function cliRefusal(cause: unknown): Refusal | null {
  if (!(cause instanceof TeamOrcaCliFailure)) return null;
  if (cause.kind === 'refused') { const code = orcaCode(cause.orcaCode); return code ? {code} : {}; }
  return cause.kind === 'unreadable' ? {} : null;
}
/** A runner that returns Orca's envelope as is: {ok:false, error:{code}} with no checkout named in it. */
function envelopeRefusal(envelope: Record<string, unknown> | null): Refusal | null {
  const code = envelope?.ok === false ? orcaCode(object(envelope.error)?.code) : undefined;
  return code ? {code} : null;
}
/** Whether Orca has this repository (`orca repo list --json` → result.repos[].path); null when it cannot be read. */
async function orcaListsRepo(run: TeamExternalOrcaRunner, cli: string, primaryPath: string): Promise<boolean | null> {
  try {
    const repos = object(object(await run(cli, ['repo', 'list', '--json'], {cwd: '/', timeoutMs: 10_000, attempts: 1}))?.result)?.repos;
    if (!Array.isArray(repos)) return null;
    const trim = (value: string) => value.length > 1 ? value.replace(/\/+$/, '') : value;
    return repos.some(repo => { const at = object(repo)?.path; return typeof at === 'string' && trim(at) === trim(primaryPath); });
  } catch { return null; }
}
/** No checkout and no branch appeared or went away between the two reads. */
function sameCheckouts(before: TeamOrcaCheckoutGit, now: TeamOrcaCheckoutGit): boolean {
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);
  return now.primaryPath === before.primaryPath && same(before.worktrees.map(entry => entry.path), now.worktrees.map(entry => entry.path))
    && same(before.branches.map(branchName), now.branches.map(branchName));
}

export function createTeamOrcaCheckout(deps: TeamOrcaCheckoutDeps) {
  const current = (input: TeamOrcaCheckoutInput) => !deps.isCurrent || deps.isCurrent(copy(input));
  return async function create(raw: TeamOrcaCheckoutInput): Promise<TeamOrcaCheckoutResult> {
    const input = normalize(raw), key = `${input.teamId}:${input.memberId}`, hash = fingerprint(input);
    const previous = await deps.journal.read(key);
    if (previous) {
      if (previous.fingerprint !== hash) return fail('ORCA_TEAM_CHECKOUT_CONFLICT', previous);
      if (previous.state === 'created' && previous.result) return copy(previous.result);
      // Orca said no and Git showed nothing new: the same answer again, never a second CLI call.
      if (previous.state === 'refused') return fail(previous.reason ?? 'ORCA_TEAM_CHECKOUT_REFUSED', previous);
      return fail('ORCA_TEAM_CHECKOUT_UNKNOWN', previous);
    }
    if (!current(input)) return fail('ORCA_TEAM_CHECKOUT_STALE');
    const cli = await deps.resolveOrcaCli();
    if (!cli) return fail('ORCA_TEAM_CHECKOUT_NOT_CONNECTED');
    const before = copy(await deps.inspectGit(input.primaryPath, input.primaryPath));
    assertPrimary(before, input.primaryPath);
    if (!current(input)) return fail('ORCA_TEAM_CHECKOUT_STALE');
    const reserved: TeamOrcaCheckoutRecord = {version: 1, key, revision: 1, fingerprint: hash, input, state: 'reserved'};
    if (!await deps.journal.compareAndSet(key, null, copy(reserved))) return create(input);
    let candidate: Partial<TeamOrcaCheckoutResult> | undefined;
    try {
      if (!current(input)) return fail('ORCA_TEAM_CHECKOUT_STALE');
      const answered = await deps.runOrca(cli, ['worktree', 'create', '--repo', `path:${input.primaryPath}`, '--name', `atz-${input.teamId}-${input.memberId}`,
        '--base-branch', input.baseCommit, '--setup', 'skip', '--no-parent', '--json'], {cwd: '/', timeoutMs: 30_000, attempts: 1})
        .then(value => ({value}), (cause: unknown) => ({cause}));
      const envelope = 'value' in answered ? object(answered.value) : null, body = object(envelope?.result), worktree = object(body?.worktree);
      candidate = {...(path(worktree?.path) ? {path: worktree.path} : {}), ...(text(worktree?.branch) ? {branch: branchName(worktree.branch)} : {})};
      const refusal = 'cause' in answered ? cliRefusal(answered.cause) : !candidate.path && !candidate.branch ? envelopeRefusal(envelope) : null;
      if (refusal) {
        // Orca's no is only taken as 「nothing made」 when Git agrees: no new checkout and no new branch since before the call.
        const now = copy(await deps.inspectGit(input.primaryPath, input.primaryPath));
        const listed = await orcaListsRepo(deps.runOrca, cli, input.primaryPath);
        if (!sameCheckouts(before, now) || !refusal.code && listed !== false) throw Error('ORCA_TEAM_CHECKOUT_OUTCOME_UNKNOWN');
        const reason = listed === false || refusal.code === 'repo_not_found' && listed !== true ? 'ORCA_TEAM_CHECKOUT_REPO_NOT_ADDED' : 'ORCA_TEAM_CHECKOUT_REFUSED';
        const settled: TeamOrcaCheckoutRecord = {...reserved, revision: 2, state: 'refused', reason, ...(refusal.code ? {orcaCode: refusal.code} : {})};
        await deps.journal.compareAndSet(key, 1, copy(settled)).catch(() => false);
        return fail(reason, settled);
      }
      if ('cause' in answered) throw answered.cause;
      if (envelope?.ok !== true || !candidate.path || !candidate.branch || !safeBranch(candidate.branch)) return fail('ORCA_TEAM_CHECKOUT_RESULT_UNVERIFIED');
      const result = {path: candidate.path, branch: candidate.branch};
      const after = copy(await deps.inspectGit(input.primaryPath, result.path));
      verify(before, after, input, result);
      if (!current(input)) return fail('ORCA_TEAM_CHECKOUT_STALE');
      const settled: TeamOrcaCheckoutRecord = {...reserved, revision: 2, state: 'created', result};
      if (!await deps.journal.compareAndSet(key, 1, settled)) return fail('ORCA_TEAM_CHECKOUT_PERSISTENCE_UNKNOWN');
      return copy(result);
    } catch (cause) {
      // A refusal is already settled in the journal as such; it is not an uncertain outcome.
      if (cause instanceof TeamOrcaCheckoutError && cause.receipt?.state === 'refused') throw cause;
      const unknown: TeamOrcaCheckoutRecord = {...reserved, revision: 2, state: 'unknown', ...(candidate ? {candidate} : {}),
        reason: cause instanceof TeamOrcaCheckoutError ? cause.code : 'ORCA_TEAM_CHECKOUT_OUTCOME_UNKNOWN'};
      // Never re-run the CLI or remove a possibly-created checkout to repair an uncertain response/persistence write.
      await deps.journal.compareAndSet(key, 1, unknown).catch(() => false);
      return fail('ORCA_TEAM_CHECKOUT_UNKNOWN', unknown);
    }
  };
}

/** Bounded, durable exactly-once tombstones. No active, unknown or created record is evicted; capacity fails closed. */
export function createTeamOrcaCheckoutJournal(file: string, limits: {maxRecords?: number; maxBytes?: number} = {}): TeamOrcaCheckoutJournal & {close(): void} {
  const maxRecords = limits.maxRecords ?? 2_048, maxBytes = limits.maxBytes ?? 8 * 1024 * 1024;
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) fail('ORCA_TEAM_CHECKOUT_JOURNAL_CAPACITY_INVALID');
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  if (!existsSync(file)) {try {closeSync(openSync(file, 'wx', 0o600));} catch (cause) {if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;}}
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) fail('ORCA_TEAM_CHECKOUT_JOURNAL_UNSAFE');
  const db = new Database(file, {create: true});
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=250; CREATE TABLE IF NOT EXISTS team_orca_checkout_receipts (key TEXT PRIMARY KEY, revision INTEGER NOT NULL, record_json TEXT NOT NULL)');
  const get = db.query('SELECT revision, record_json FROM team_orca_checkout_receipts WHERE key = ?');
  function stored(key: string): TeamOrcaCheckoutRecord | null {
    const row = get.get(key) as {revision: number; record_json: string} | null;
    if (!row) return null;
    const parsed = object(JSON.parse(row.record_json));
    if (parsed?.version !== 1 || parsed.key !== key || parsed.revision !== row.revision || !['reserved', 'created', 'unknown', 'refused'].includes(String(parsed.state))) return fail('ORCA_TEAM_CHECKOUT_JOURNAL_CORRUPT');
    return parsed as unknown as TeamOrcaCheckoutRecord;
  }
  const cas = db.transaction((key: string, revision: number | null, next: TeamOrcaCheckoutRecord) => {
    const previous = stored(key);
    if ((previous?.revision ?? null) !== revision) return false;
    if (next.version !== 1 || next.key !== key || next.revision !== (revision ?? 0) + 1 || previous && previous.fingerprint !== next.fingerprint) return fail('ORCA_TEAM_CHECKOUT_JOURNAL_REVISION_INVALID');
    const size = db.query('SELECT count(*) AS count, coalesce(sum(length(CAST(record_json AS BLOB))),0) AS bytes FROM team_orca_checkout_receipts').get() as {count: number; bytes: number};
    const data = JSON.stringify(next), oldBytes = previous ? Buffer.byteLength(JSON.stringify(previous)) : 0;
    if (!previous && size.count >= maxRecords || size.bytes - oldBytes + Buffer.byteLength(data) > maxBytes) return fail('ORCA_TEAM_CHECKOUT_JOURNAL_CAPACITY');
    db.query('INSERT INTO team_orca_checkout_receipts (key, revision, record_json) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, record_json=excluded.record_json').run(key, next.revision, data);
    return true;
  });
  return {read: async key => copy(stored(key)), compareAndSet: async (key, revision, next) => cas.immediate(key, revision, copy(next)), close: () => db.close()};
}
