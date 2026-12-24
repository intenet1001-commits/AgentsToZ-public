/**
 * Workroom diff review and git flow (2026-12-01, mission 9) — the local `gitReview` operation on
 * `/api/agent-runtime/terminals`, this Mac's own screens only (like `activity` and `turnChanges`). Browser-safe: no node
 * imports. The host side is src/workroomGitReviewHost.ts; the window is src/WorkroomGitReview.tsx.
 *
 * Reads (no AI call, time-bounded, read-only git):
 * - `turnDiff`: one file of one turn, against the commit the turn started from (src/workroomTurnChanges.ts keeps it).
 * - `status`: the session folder against HEAD (staged / unstaged / new) and against a base branch, with the base choices.
 * - `diff`: one file against HEAD, the index, the working tree or the base.
 * Person actions (each one a click; push also a confirmation): `stage`, `unstage`, `commit`, `push`, `pull`. Every action
 * carries the window's `requestId`; the host keeps a receipt per id, so the same id never runs twice in one sidecar.
 * 「결과 확인」 is the read-only `receipt` action (`requestId` + `of`, the action it asks about): it answers the kept receipt,
 * or `no-receipt` when this sidecar has none (restarted, or the id was evicted) — it never runs anything, so an old
 * confirmation is never reused. The window never re-sends an action on its own.
 * The session is the handle: the window never names a folder, the host resolves it from the session.
 */
export const WORKROOM_GIT_REVIEW_OPERATION = 'gitReview';

/** A diff answers at most this many rows; a longer one is cut and says so. */
export const WORKROOM_GIT_DIFF_ROWS = 20_000;
/** A diff row's text is cut to this many characters. */
export const WORKROOM_GIT_DIFF_ROW_CHARS = 2_000;
/** Files listed per status side (HEAD / base); `total` still counts them all. */
export const WORKROOM_GIT_STATUS_FILES = 500;
export const WORKROOM_GIT_BASES = 60;
export const WORKROOM_GIT_MESSAGE_CHARS = 4_000;

export const WORKROOM_GIT_REVIEW_READS = ['status', 'diff', 'turnDiff'] as const;
export const WORKROOM_GIT_REVIEW_ACTIONS = ['stage', 'unstage', 'commit', 'push', 'pull'] as const;
export type WorkroomGitReviewRead = typeof WORKROOM_GIT_REVIEW_READS[number];
export type WorkroomGitReviewAction = typeof WORKROOM_GIT_REVIEW_ACTIONS[number];
export const isWorkroomGitReviewAction = (value: unknown): value is WorkroomGitReviewAction => (WORKROOM_GIT_REVIEW_ACTIONS as readonly unknown[]).includes(value);

/** head: working tree vs HEAD (staged and unstaged together). staged: index vs HEAD. unstaged: working tree vs index. base: working tree vs the merge base with `base`. */
export const WORKROOM_GIT_DIFF_SIDES = ['head', 'staged', 'unstaged', 'base'] as const;
export type WorkroomGitDiffSide = typeof WORKROOM_GIT_DIFF_SIDES[number];

export type WorkroomGitReviewRequest =
  | {action: 'status'; sessionId: string; base?: string}
  | {action: 'diff'; sessionId: string; path: string; side: WorkroomGitDiffSide; base?: string}
  | {action: 'turnDiff'; sessionId: string; startedAt: number; path: string}
  | {action: 'stage' | 'unstage'; sessionId: string; requestId: string; path: string}
  | {action: 'commit'; sessionId: string; requestId: string; message: string}
  | {action: 'push'; sessionId: string; requestId: string; confirmed: true}
  | {action: 'pull'; sessionId: string; requestId: string}
  | {action: 'receipt'; sessionId: string; requestId: string; of: WorkroomGitReviewAction};

/** Why a read or an action did not run. */
export const WORKROOM_GIT_REFUSALS = ['no-session', 'not-git', 'unavailable', 'filter', 'timeout', 'in-progress', 'conflicted', 'detached', 'no-origin',
  'not-listed', 'nothing-staged', 'busy', 'turn-gone', 'unconfirmed', 'failed', 'unknown-outcome', 'running', 'no-receipt'] as const;
export type WorkroomGitRefusal = typeof WORKROOM_GIT_REFUSALS[number];
export const WORKROOM_GIT_REFUSAL_TEXT: Record<WorkroomGitRefusal, string> = {
  'no-session': '이 Mac의 워크룸 서버에 이 세션이 없습니다. 앱을 다시 시작했거나 세션이 정리됐습니다.',
  'not-git': '세션 폴더가 git 저장소가 아닙니다.',
  unavailable: '이 Mac에서 git을 쓸 수 없거나 아직 커밋이 없습니다.',
  filter: '저장소에 내용 필터가 설정돼 있어 비교하지 않았습니다(비교가 필터를 실행할 수 있습니다).',
  timeout: 'git이 제한 시간 안에 답하지 않았습니다.',
  'in-progress': '병합·리베이스·체리픽이 진행 중인 저장소라 실행하지 않았습니다. 터미널에서 먼저 마무리하거나 중단하세요.',
  conflicted: '충돌이 남은 파일이 있어 실행하지 않았습니다. 충돌을 먼저 해결하세요.',
  detached: '분리된 HEAD 상태라 실행하지 않았습니다. 브랜치를 체크아웃한 뒤 다시 시도하세요.',
  'no-origin': 'origin 원격이 없어 실행하지 않았습니다.',
  'not-listed': '그 파일은 지금 변경 목록에 없습니다. 목록을 새로 고친 뒤 다시 고르세요.',
  'nothing-staged': '스테이지된 변경이 없어 커밋하지 않았습니다.',
  busy: '이 저장소에서 다른 git 작업이 진행 중입니다. 끝난 뒤 다시 누르세요.',
  'turn-gone': '이 턴의 기준 커밋은 워크룸 서버의 메모리에만 있어, 앱을 다시 시작했거나 오래된 턴이면 남아 있지 않습니다.',
  unconfirmed: '푸시는 확인을 거친 뒤에만 실행합니다.',
  failed: 'git이 실패했습니다.',
  'unknown-outcome': '결과를 확인하지 못했습니다. 자동으로 다시 보내지 않았습니다 — 「결과 확인」으로 같은 요청의 결과를 물어보세요.',
  running: '아직 실행 중입니다. 자동으로 다시 보내지 않았습니다 — 잠시 뒤 「결과 확인」으로 같은 요청의 결과를 물어보세요.',
  'no-receipt': '이 Mac의 워크룸 서버에 이 요청의 기록이 없습니다(앱이 다시 시작됐을 수 있습니다). 다시 실행하지 않았습니다 — 저장소와 원격을 직접 확인하세요.',
};

/** One row of a unified diff. h: hunk header · c: context · a: added · d: deleted · n: "\ No newline at end of file". */
export interface WorkroomGitDiffRow {t: 'h' | 'c' | 'a' | 'd' | 'n'; o?: number; n?: number; s: string}
export interface WorkroomGitDiff {
  path: string;
  /** text: rows below. binary: no text diff. large: over the size caps — counts only. none: no difference. missing: the file is not there to compare. */
  kind: 'text' | 'binary' | 'large' | 'none' | 'missing';
  added: number | null;
  deleted: number | null;
  rows: WorkroomGitDiffRow[];
  /** The rows stop before the end of the diff. */
  truncated?: boolean;
  /** A new (untracked) file: every line is added. */
  untracked?: boolean;
  /** turnDiff only: the file changed again after the turn ended — the rows show it now, against the turn's start. */
  drifted?: boolean;
  /** turnDiff only: the file was already modified before the turn; the rows include those earlier edits. */
  carried?: boolean;
  /** What the rows are compared against, for the header («턴 시작 커밋 a1b2c3d», «HEAD», «origin/main과의 공통 조상 …»). */
  against: string;
}

/** X/Y of `git status`: `.` unchanged, M modified, A added, D deleted, R renamed, T type change, U unmerged, ? untracked. */
export interface WorkroomGitFile {path: string; staged: string; unstaged: string; added: number | null; deleted: number | null}
export interface WorkroomGitBaseFile {path: string; added: number | null; deleted: number | null; untracked?: boolean}
export interface WorkroomGitStatus {
  branch: string | null;
  head: string;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  hasOrigin: boolean;
  /** merge / rebase / cherry-pick / revert in progress, or null. */
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;
  conflicted: number;
  files: WorkroomGitFile[];
  total: number;
  /** The branch the comparison below is against, its merge base with HEAD, and what differs from it. */
  base: {ref: string; mergeBase: string | null; files: WorkroomGitBaseFile[]; total: number; added: number; deleted: number} | null;
  /** Branches a person can pick as the base; the first is the default. */
  bases: string[];
  defaultBase: string | null;
}

export interface WorkroomGitReceipt {
  requestId: string;
  action: WorkroomGitReviewAction;
  /** done: git finished with success. refused: not run (see `refusal`). failed: git ran and failed. unknown: no answer within the limit — not re-run. */
  outcome: 'done' | 'refused' | 'failed' | 'unknown';
  refusal?: WorkroomGitRefusal;
  /** Who asked: always the person (a click in this Mac's window); no AI runs these. */
  actor: 'person';
  at: number;
  /** git's own output, trimmed and bounded (no tokens: the host redacts). */
  output: string;
  /** The commit made (commit) or HEAD after the action. */
  head?: string;
}

export type WorkroomGitReviewResponse =
  | {gitReview: {action: 'status'; status: WorkroomGitStatus}}
  | {gitReview: {action: 'diff' | 'turnDiff'; diff: WorkroomGitDiff}}
  | {gitReview: {action: WorkroomGitReviewAction | 'receipt'; receipt: WorkroomGitReceipt}}
  | {gitReview: {action: WorkroomGitReviewRead | WorkroomGitReviewAction | 'receipt'; refusal: WorkroomGitRefusal; detail?: string}};

const ID = /^[A-Za-z0-9_-]{8,160}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** A branch name as `for-each-ref --format=%(refname:short)` prints it — and nothing that reads as an option or a range. */
export const WORKROOM_GIT_REF = /^(?!-)(?!.*\.\.)(?!.*\.lock$)(?!.*\/$)[A-Za-z0-9._\/-]{1,200}$/;

/** A project-relative path: nothing absolute, nothing that climbs out, no control characters, nothing that reads as an option. */
export function isWorkroomGitPath(path: unknown): path is string {
  return typeof path === 'string' && !!path && path.length <= 400 && !/[\u0000-\u001f\u007f]/.test(path) && !path.startsWith('/') && !path.startsWith('-')
    && !/^[A-Za-z]:/.test(path) && !path.includes('\\') && !path.split('/').includes('..');
}

export const isWorkroomGitReviewOperation = (value: unknown) =>
  !!value && typeof value === 'object' && !Array.isArray(value) && (value as {operation?: unknown}).operation === WORKROOM_GIT_REVIEW_OPERATION;

export function normalizeWorkroomGitReviewRequest(value: unknown): WorkroomGitReviewRequest {
  const fail = (): never => { throw new Error('워크룸 변경 사항 요청이 올바르지 않습니다.'); };
  if (!isWorkroomGitReviewOperation(value)) return fail();
  const r = value as Record<string, unknown>;
  const allowed = (keys: string[]) => { if (Object.keys(r).some(key => !['operation', 'action', 'sessionId', ...keys].includes(key))) fail(); };
  if (typeof r.sessionId !== 'string' || !ID.test(r.sessionId)) return fail();
  const sessionId = r.sessionId;
  const base = () => r.base === undefined ? {} : typeof r.base === 'string' && WORKROOM_GIT_REF.test(r.base) ? {base: r.base} : fail();
  const requestId = () => typeof r.requestId === 'string' && REQUEST_ID.test(r.requestId) ? r.requestId : fail();
  const path = () => isWorkroomGitPath(r.path) ? r.path : fail();
  switch (r.action) {
    case 'status': allowed(['base']); return {action: 'status', sessionId, ...base()};
    case 'diff':
      allowed(['path', 'side', 'base']);
      if (!(WORKROOM_GIT_DIFF_SIDES as readonly unknown[]).includes(r.side)) return fail();
      if (r.side === 'base' && r.base === undefined) return fail();
      return {action: 'diff', sessionId, path: path(), side: r.side as WorkroomGitDiffSide, ...base()};
    case 'turnDiff':
      allowed(['startedAt', 'path']);
      if (typeof r.startedAt !== 'number' || !Number.isSafeInteger(r.startedAt) || r.startedAt < 0) return fail();
      return {action: 'turnDiff', sessionId, startedAt: r.startedAt, path: path()};
    case 'stage': case 'unstage': allowed(['requestId', 'path']); return {action: r.action, sessionId, requestId: requestId(), path: path()};
    case 'commit': {
      allowed(['requestId', 'message']);
      const message = typeof r.message === 'string' ? r.message.replace(/\r\n/g, '\n').trim() : '';
      if (!message || message.length > WORKROOM_GIT_MESSAGE_CHARS || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) return fail();
      return {action: 'commit', sessionId, requestId: requestId(), message};
    }
    // Push needs the window's confirmation in the request itself: a body without it is refused, not run.
    case 'push': allowed(['requestId', 'confirmed']); if (r.confirmed !== true) return fail(); return {action: 'push', sessionId, requestId: requestId(), confirmed: true};
    case 'pull': allowed(['requestId']); return {action: 'pull', sessionId, requestId: requestId()};
    // 「결과 확인」: a read of the receipt kept for `requestId` — no body of the action, so nothing can be run from it.
    case 'receipt': allowed(['requestId', 'of']); if (!isWorkroomGitReviewAction(r.of)) return fail(); return {action: 'receipt', sessionId, requestId: requestId(), of: r.of};
    default: return fail();
  }
}

// ---- Response checks (the window trusts nothing it did not check) ----------------------------------------------------

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const countOrNull = (value: unknown) => value === null || count(value);
const short = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
const HASH = /^[0-9a-f]{40,64}$/;
const STATUS_CODE = /^[.MADRCTU?!]$/;
const failResponse = (): never => { throw new Error('워크룸 변경 사항 응답 형식이 올바르지 않습니다.'); };
const object = (value: unknown, keys: string[]): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) return failResponse();
  return value as Record<string, unknown>;
};

function diffRow(value: unknown): WorkroomGitDiffRow {
  const r = object(value, ['t', 'o', 'n', 's']);
  if (!['h', 'c', 'a', 'd', 'n'].includes(r.t as string) || !short(r.s, WORKROOM_GIT_DIFF_ROW_CHARS + 1)) return failResponse();
  if ((r.o !== undefined && !count(r.o)) || (r.n !== undefined && !count(r.n))) return failResponse();
  return {t: r.t as WorkroomGitDiffRow['t'], s: r.s as string, ...(r.o !== undefined ? {o: r.o as number} : {}), ...(r.n !== undefined ? {n: r.n as number} : {})};
}
function diff(value: unknown): WorkroomGitDiff {
  const r = object(value, ['path', 'kind', 'added', 'deleted', 'rows', 'truncated', 'untracked', 'drifted', 'carried', 'against']);
  if (!isWorkroomGitPath(r.path) || !['text', 'binary', 'large', 'none', 'missing'].includes(r.kind as string) || !countOrNull(r.added) || !countOrNull(r.deleted)
    || !Array.isArray(r.rows) || r.rows.length > WORKROOM_GIT_DIFF_ROWS || !short(r.against, 300)) return failResponse();
  for (const flag of ['truncated', 'untracked', 'drifted', 'carried']) if (r[flag] !== undefined && typeof r[flag] !== 'boolean') return failResponse();
  return {path: r.path, kind: r.kind as WorkroomGitDiff['kind'], added: r.added as number | null, deleted: r.deleted as number | null, rows: r.rows.map(diffRow),
    against: r.against as string, ...(r.truncated ? {truncated: true} : {}), ...(r.untracked ? {untracked: true} : {}), ...(r.drifted ? {drifted: true} : {}), ...(r.carried ? {carried: true} : {})};
}
function status(value: unknown): WorkroomGitStatus {
  const r = object(value, ['branch', 'head', 'upstream', 'ahead', 'behind', 'hasOrigin', 'operation', 'conflicted', 'files', 'total', 'base', 'bases', 'defaultBase']);
  const ref = (v: unknown) => v === null || (typeof v === 'string' && WORKROOM_GIT_REF.test(v));
  if (!ref(r.branch) || typeof r.head !== 'string' || !HASH.test(r.head) || !ref(r.upstream) || !countOrNull(r.ahead) || !countOrNull(r.behind)
    || typeof r.hasOrigin !== 'boolean' || !(r.operation === null || ['merge', 'rebase', 'cherry-pick', 'revert'].includes(r.operation as string)) || !count(r.conflicted)
    || !Array.isArray(r.files) || r.files.length > WORKROOM_GIT_STATUS_FILES || !count(r.total) || !Array.isArray(r.bases) || r.bases.length > WORKROOM_GIT_BASES
    || !r.bases.every(item => typeof item === 'string' && WORKROOM_GIT_REF.test(item)) || !ref(r.defaultBase)) return failResponse();
  const files = r.files.map(item => {
    const f = object(item, ['path', 'staged', 'unstaged', 'added', 'deleted']);
    if (!isWorkroomGitPath(f.path) || typeof f.staged !== 'string' || !STATUS_CODE.test(f.staged) || typeof f.unstaged !== 'string' || !STATUS_CODE.test(f.unstaged)
      || !countOrNull(f.added) || !countOrNull(f.deleted)) return failResponse();
    return {path: f.path, staged: f.staged, unstaged: f.unstaged, added: f.added as number | null, deleted: f.deleted as number | null};
  });
  let base: WorkroomGitStatus['base'] = null;
  if (r.base !== null) {
    const b = object(r.base, ['ref', 'mergeBase', 'files', 'total', 'added', 'deleted']);
    if (typeof b.ref !== 'string' || !WORKROOM_GIT_REF.test(b.ref) || !(b.mergeBase === null || (typeof b.mergeBase === 'string' && HASH.test(b.mergeBase)))
      || !Array.isArray(b.files) || b.files.length > WORKROOM_GIT_STATUS_FILES || !count(b.total) || !count(b.added) || !count(b.deleted)) return failResponse();
    base = {ref: b.ref, mergeBase: b.mergeBase as string | null, total: b.total as number, added: b.added as number, deleted: b.deleted as number, files: b.files.map(item => {
      const f = object(item, ['path', 'added', 'deleted', 'untracked']);
      if (!isWorkroomGitPath(f.path) || !countOrNull(f.added) || !countOrNull(f.deleted) || (f.untracked !== undefined && typeof f.untracked !== 'boolean')) return failResponse();
      return {path: f.path, added: f.added as number | null, deleted: f.deleted as number | null, ...(f.untracked ? {untracked: true} : {})};
    })};
  }
  return {branch: r.branch as string | null, head: r.head, upstream: r.upstream as string | null, ahead: r.ahead as number | null, behind: r.behind as number | null,
    hasOrigin: r.hasOrigin, operation: r.operation as WorkroomGitStatus['operation'], conflicted: r.conflicted as number, files, total: r.total as number, base,
    bases: r.bases as string[], defaultBase: r.defaultBase as string | null};
}
function receipt(value: unknown): WorkroomGitReceipt {
  const r = object(value, ['requestId', 'action', 'outcome', 'refusal', 'actor', 'at', 'output', 'head']);
  if (typeof r.requestId !== 'string' || !REQUEST_ID.test(r.requestId) || !isWorkroomGitReviewAction(r.action) || !['done', 'refused', 'failed', 'unknown'].includes(r.outcome as string)
    || (r.refusal !== undefined && !(WORKROOM_GIT_REFUSALS as readonly unknown[]).includes(r.refusal)) || r.actor !== 'person' || !count(r.at) || !short(r.output, 8_000)
    || (r.head !== undefined && (typeof r.head !== 'string' || !HASH.test(r.head)))) return failResponse();
  return {requestId: r.requestId, action: r.action, outcome: r.outcome as WorkroomGitReceipt['outcome'], actor: 'person', at: r.at as number, output: r.output as string,
    ...(r.refusal ? {refusal: r.refusal as WorkroomGitRefusal} : {}), ...(r.head ? {head: r.head as string} : {})};
}

export function normalizeWorkroomGitReviewResponse(value: unknown): WorkroomGitReviewResponse['gitReview'] {
  const outer = object(value, ['gitReview']);
  const r = object(outer.gitReview, ['action', 'status', 'diff', 'receipt', 'refusal', 'detail']);
  const action = r.action;
  if (!(WORKROOM_GIT_REVIEW_READS as readonly unknown[]).includes(action) && !isWorkroomGitReviewAction(action) && action !== 'receipt') return failResponse();
  if (r.refusal !== undefined) {
    if (!(WORKROOM_GIT_REFUSALS as readonly unknown[]).includes(r.refusal) || (r.detail !== undefined && !short(r.detail, 2_000))) return failResponse();
    return {action: action as WorkroomGitReviewRead, refusal: r.refusal as WorkroomGitRefusal, ...(r.detail ? {detail: r.detail as string} : {})};
  }
  if (action === 'status') return {action, status: status(r.status)};
  if (action === 'diff' || action === 'turnDiff') return {action, diff: diff(r.diff)};
  return {action: action as WorkroomGitReviewAction | 'receipt', receipt: receipt(r.receipt)};
}

// ---- Parsing (shared by the host and the tests) ----------------------------------------------------------------------

/**
 * A unified diff (`git diff -U3`, one file) to rows. File headers (`diff --git`, `index`, `---`, `+++`, mode lines) are
 * dropped; hunk headers keep their line numbers. At most `maxRows` rows, each cut to WORKROOM_GIT_DIFF_ROW_CHARS.
 */
export function parseWorkroomGitDiff(text: string, maxRows = WORKROOM_GIT_DIFF_ROWS): {rows: WorkroomGitDiffRow[]; truncated: boolean; added: number; deleted: number; binary: boolean} {
  const rows: WorkroomGitDiffRow[] = [];
  let oldNo = 0, newNo = 0, inHunk = false, truncated = false, added = 0, deleted = 0, binary = false;
  const cut = (s: string) => s.length > WORKROOM_GIT_DIFF_ROW_CHARS ? `${s.slice(0, WORKROOM_GIT_DIFF_ROW_CHARS)}…` : s;
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunk) {
      inHunk = true; oldNo = Number(hunk[1]); newNo = Number(hunk[2]);
      if (rows.length >= maxRows) { truncated = true; continue; }
      rows.push({t: 'h', s: cut(line)});
      continue;
    }
    if (!inHunk) { if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') binary = true; continue; }
    if (line.startsWith('diff --git ')) { inHunk = false; continue; }
    const mark = line[0], body = line.slice(1);
    let row: WorkroomGitDiffRow | null = null;
    if (mark === '+') { added++; row = {t: 'a', n: newNo++, s: cut(body)}; }
    else if (mark === '-') { deleted++; row = {t: 'd', o: oldNo++, s: cut(body)}; }
    else if (mark === ' ' || line === '') { row = {t: 'c', o: oldNo++, n: newNo++, s: cut(body)}; }
    else if (mark === '\\') row = {t: 'n', s: cut(line.slice(2))};
    if (!row) continue;
    if (rows.length >= maxRows) { truncated = true; continue; }
    rows.push(row);
  }
  return {rows, truncated, added, deleted, binary};
}

/** Rows for a new file shown whole: every line added. */
export function workroomGitNewFileRows(text: string, maxRows = WORKROOM_GIT_DIFF_ROWS): {rows: WorkroomGitDiffRow[]; truncated: boolean; added: number} {
  const lines = text.split('\n');
  const endsWithNewline = lines.length > 1 && lines[lines.length - 1] === '';
  if (endsWithNewline) lines.pop();
  if (lines.length === 1 && lines[0] === '') return {rows: [], truncated: false, added: 0};
  const rows: WorkroomGitDiffRow[] = [{t: 'h', s: `@@ -0,0 +1,${lines.length} @@`}];
  let truncated = false;
  lines.forEach((line, index) => {
    if (rows.length >= maxRows) { truncated = true; return; }
    const body = line.endsWith('\r') ? line.slice(0, -1) : line;
    rows.push({t: 'a', n: index + 1, s: body.length > WORKROOM_GIT_DIFF_ROW_CHARS ? `${body.slice(0, WORKROOM_GIT_DIFF_ROW_CHARS)}…` : body});
  });
  if (!endsWithNewline && rows.length < maxRows) rows.push({t: 'n', s: 'No newline at end of file'});
  return {rows, truncated, added: lines.length};
}

/** «a1b2c3d» */
export const workroomGitShortHash = (hash: string) => hash.slice(0, 7);

/** The status letter a person reads: «수정», «새 파일», … */
export const WORKROOM_GIT_STATUS_TEXT: Record<string, string> = {
  M: '수정', A: '추가', D: '삭제', R: '이름 바뀜', C: '복사', T: '형식 바뀜', U: '충돌', '?': '새 파일', '!': '무시됨', '.': '',
};
