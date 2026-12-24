/**
 * Files changed per Workroom turn — the local `turnChanges` operation on `/api/agent-runtime/terminals` (this Mac's own
 * screens only, like `activity`). Browser-safe: no node imports. The host side is src/workroomTurnChanges.ts.
 *
 * A summary compares the session folder's git working tree at the two boundaries the host already detects: the request
 * written to the CLI (an exact «working») and the turn's end («turn-finished» / «exited»). It is a count and a short list
 * of project-relative paths — never file contents — and it says so when it could not count (`skipped`).
 */
export const WORKROOM_TURN_CHANGES_OPERATION = 'turnChanges';
/** At most this many paths are listed per turn; `files` still counts them all. */
export const WORKROOM_TURN_CHANGE_LIST_LIMIT = 50;
/** At most this many turns per session are kept by the host and answered. */
export const WORKROOM_TURN_CHANGE_TURNS = 60;

/**
 * Why a turn has no count. `not-git`: the folder is not a git working tree. `unavailable`: no git on this Mac, or the
 * repository has no commit yet. `huge`: the index is too large to compare cheaply. `timeout`: git did not answer within
 * the limit. `filter`: the repository runs a content filter, which a comparison could execute. `too-many`: more changed
 * or untracked files than are compared. `switched`: HEAD moved somewhere that is not a descendant of the turn's start
 * (another branch was checked out), so the difference is not this turn's.
 */
export const WORKROOM_TURN_CHANGE_SKIPS = ['not-git', 'unavailable', 'huge', 'timeout', 'filter', 'too-many', 'switched'] as const;
export type WorkroomTurnChangeSkip = typeof WORKROOM_TURN_CHANGE_SKIPS[number];

/**
 * `new`: an untracked file that appeared in the turn. `carried`: it was already modified before the turn and changed
 * again — the turn's own lines cannot be told apart, so `added`/`deleted` are null. `reverted`: a change that existed
 * before the turn is gone. `removed`: an untracked file that existed before the turn is gone. `binary`: no line count.
 */
export const WORKROOM_TURN_CHANGE_NOTES = ['new', 'carried', 'reverted', 'removed', 'binary'] as const;
export type WorkroomTurnChangeNote = typeof WORKROOM_TURN_CHANGE_NOTES[number];

/**
 * `ignored`: git ignores this path now (its .gitignore, info/exclude or the person's global ignore file), checked when the
 * window asked — a hook's cache whose ignore rule came after the turn's end picture, or an untracked file a rule added in
 * the turn now hides (desk review 3921 ⑥a). Such a file is listed after the others and is not part of `files`/`added`/`deleted`.
 */
export interface WorkroomTurnChangedFile {path: string; added: number | null; deleted: number | null; note?: WorkroomTurnChangeNote; ignored?: true}

export interface WorkroomTurnChangeCount {
  /** How many files changed in the turn (all of them, even when the list is cut). */
  files: number;
  /** Lines added / deleted, over the files whose lines could be counted. */
  added: number;
  deleted: number;
  /** False when at least one file has no line count (carried, binary, too large): the totals are a lower bound. */
  exactLines: boolean;
  /** HEAD moved forward during the turn (the AI committed); the count includes those commits. */
  committed: boolean;
}
export interface WorkroomTurnChangeSummary extends Partial<WorkroomTurnChangeCount> {
  /** The turn's start: the `since` of the exact «working» transition — the timeline's `startedAt`. */
  startedAt: number;
  /** When the end comparison was taken. */
  at: number;
  skipped?: WorkroomTurnChangeSkip;
  list?: WorkroomTurnChangedFile[];
  /** The list holds fewer paths than `files`. */
  truncated?: boolean;
  /** How many listed files git ignores (each marked `ignored`); they are left out of `files`, `added` and `deleted`. */
  ignored?: number;
}
export interface WorkroomTurnChangesResponse {sessionId: string; turns: WorkroomTurnChangeSummary[]}

const ID = /^[A-Za-z0-9_-]{8,160}$/;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isWorkroomTurnChangesOperation = (value: unknown) =>
  !!value && typeof value === 'object' && !Array.isArray(value) && (value as {operation?: unknown}).operation === WORKROOM_TURN_CHANGES_OPERATION;

export function normalizeWorkroomTurnChangesRequest(value: unknown): {sessionId: string} {
  const fail = (): never => { throw new Error('턴 변경 파일 요청이 올바르지 않습니다.'); };
  if (!isWorkroomTurnChangesOperation(value)) return fail();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some(key => !['operation', 'requestId', 'sessionId'].includes(key))) return fail();
  if (r.requestId !== undefined && (typeof r.requestId !== 'string' || !ID.test(r.requestId))) return fail();
  if (typeof r.sessionId !== 'string' || !ID.test(r.sessionId)) return fail();
  return {sessionId: r.sessionId};
}

function file(value: unknown): WorkroomTurnChangedFile {
  const fail = (): never => { throw new Error('턴 변경 파일 응답 형식이 올바르지 않습니다.'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some(key => !['path', 'added', 'deleted', 'note', 'ignored'].includes(key))) return fail();
  // A project-relative path only: nothing absolute, nothing that climbs out, no control characters.
  if (typeof r.path !== 'string' || !r.path || r.path.length > 400 || /[\u0000-\u001f\u007f]/.test(r.path) || r.path.startsWith('/') || /^[A-Za-z]:/.test(r.path)
    || r.path.split('/').includes('..')) return fail();
  if (!(r.added === null || count(r.added)) || !(r.deleted === null || count(r.deleted))) return fail();
  if (r.note !== undefined && !(WORKROOM_TURN_CHANGE_NOTES as readonly unknown[]).includes(r.note)) return fail();
  if (r.ignored !== undefined && r.ignored !== true) return fail();
  return {path: r.path, added: r.added as number | null, deleted: r.deleted as number | null, ...(r.note ? {note: r.note as WorkroomTurnChangeNote} : {}), ...(r.ignored ? {ignored: true} : {})};
}

export function normalizeWorkroomTurnChangesResponse(value: unknown): WorkroomTurnChangesResponse {
  const fail = (): never => { throw new Error('턴 변경 파일 응답 형식이 올바르지 않습니다.'); };
  const outer = value as {turnChanges?: unknown} | null;
  if (!outer || typeof outer !== 'object' || Array.isArray(outer) || Object.keys(outer).length !== 1 || !outer.turnChanges) return fail();
  const r = outer.turnChanges as Record<string, unknown>;
  if (typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(key => key !== 'sessionId' && key !== 'turns')
    || typeof r.sessionId !== 'string' || !ID.test(r.sessionId) || !Array.isArray(r.turns) || r.turns.length > WORKROOM_TURN_CHANGE_TURNS) return fail();
  const turns = r.turns.map((raw): WorkroomTurnChangeSummary => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail();
    const t = raw as Record<string, unknown>;
    if (Object.keys(t).some(key => !['startedAt', 'at', 'skipped', 'files', 'added', 'deleted', 'exactLines', 'committed', 'list', 'truncated', 'ignored'].includes(key))) return fail();
    if (!count(t.startedAt) || !count(t.at)) return fail();
    if (t.skipped !== undefined) {
      if (!(WORKROOM_TURN_CHANGE_SKIPS as readonly unknown[]).includes(t.skipped) || Object.keys(t).length !== 3) return fail();
      return {startedAt: t.startedAt as number, at: t.at as number, skipped: t.skipped as WorkroomTurnChangeSkip};
    }
    if (t.ignored !== undefined && (!count(t.ignored) || !(t.ignored as number))) return fail();
    const ignored = (t.ignored as number | undefined) ?? 0;
    if (!count(t.files) || !count(t.added) || !count(t.deleted) || typeof t.exactLines !== 'boolean' || typeof t.committed !== 'boolean'
      || !Array.isArray(t.list) || t.list.length > WORKROOM_TURN_CHANGE_LIST_LIMIT || t.list.length > (t.files as number) + ignored
      || (t.truncated !== undefined && typeof t.truncated !== 'boolean')) return fail();
    const list = t.list.map(file);
    if (list.filter(item => item.ignored).length !== ignored) return fail();
    return {startedAt: t.startedAt as number, at: t.at as number, files: t.files as number, added: t.added as number, deleted: t.deleted as number,
      exactLines: t.exactLines, committed: t.committed, list, ...(t.truncated ? {truncated: true} : {}), ...(ignored ? {ignored} : {})};
  });
  return {sessionId: r.sessionId, turns};
}

export const WORKROOM_TURN_CHANGE_SKIP_TEXT: Record<WorkroomTurnChangeSkip, string> = {
  'not-git': 'git 저장소가 아닌 폴더라 변경 파일을 세지 않습니다.',
  unavailable: '이 Mac에서 git을 쓸 수 없거나 아직 커밋이 없어 변경 파일을 세지 않았습니다.',
  huge: '저장소가 너무 커서 변경 파일을 세지 않았습니다.',
  timeout: 'git이 제한 시간 안에 답하지 않아 변경 파일을 세지 않았습니다.',
  filter: '저장소에 내용 필터가 설정돼 있어 변경 파일을 세지 않았습니다.',
  'too-many': '바뀐 파일이 너무 많아 세지 않았습니다.',
  switched: '턴 도중 다른 브랜치로 바뀌어 이 턴의 변경으로 세지 않았습니다.',
};
export const WORKROOM_TURN_CHANGE_NOTE_TEXT: Record<WorkroomTurnChangeNote, string> = {
  new: '새 파일', carried: '턴 전부터 수정 중 · 줄 수 미상', reverted: '턴 전 변경이 되돌려짐', removed: '턴 전 새 파일이 삭제됨', binary: '바이너리',
};

/** «파일 3개 · +12 −4», with «이상» when some file's lines could not be counted; «변경 없음» when the turn changed no file. */
export function workroomTurnChangeLabel(change: WorkroomTurnChangeCount): string {
  if (!change.files) return '변경 없음';
  const lines = change.added || change.deleted || change.exactLines ? ` · +${change.added} −${change.deleted}` : '';
  return `파일 ${change.files}개${lines}${change.exactLines || !lines ? '' : ' 이상'}`;
}
