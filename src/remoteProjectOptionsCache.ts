/**
 * The last project list this phone was shown for each Mac, so 기록 › 내가 한 말 can offer its projects the moment the page
 * opens. After a cold launch the restored connection asks the Mac for its first project page only after a quiet moment
 * (remote-control-portal-main.tsx), and until it answers the picker held nothing but 「프로젝트 선택」 — 2.9 s median, 5.3 s
 * at worst on a real iPhone (QA 2026-11-10, M2).
 *
 * Only what the picker shows is kept: each project's `controlId` (a relay-visible, session-scoped id — never a path or a
 * secret) and its name, per relay host id. Nothing new travels between the phone and the Mac: no remote DTO key, no
 * protocol change. The live list always wins. A cached id can be stale (the Mac restarted and issued new ids); the Mac then
 * refuses that one read, and the panel moves the selection to the live project of the same name once the list arrives.
 * A host forgotten on this phone loses its entry (`forgetRemoteProjectOptions`); the iPhone app's 「연결 정보 지우기」
 * removes the whole store. Every storage access is guarded: a browser that refuses storage simply waits for the Mac.
 *
 * A second use (S5, src/remoteColdStart.ts `remoteColdAgentsHint`): the first saved id is the anchor a restored open reads
 * Home's 「에이전트」 with before page 0 — the Mac answers that list for every project whichever is named. Only while the
 * session token is still the one the ids were minted under; a refusal of a stale id clears nothing here or in the list.
 */
export interface RemoteProjectOption {
  controlId: string;
  name: string;
  kind?: 'main' | 'worktree';
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const STORAGE_PREFIX = 'agentstoz-remote-project-options:v1:';
/** Under 기록's project picker while it also holds remembered entries. */
export const RECORD_PROJECTS_FROM_CACHE = '이 휴대폰이 마지막으로 받은 프로젝트 목록이 함께 보입니다. Mac의 지금 목록과 다를 수 있습니다.';
export const REMOTE_PROJECT_OPTIONS_MAX = 512;
const MAX_ID = 256;
const MAX_NAME = 200;

export function remoteProjectOptionsStorageKey(hostId: string): string {
  return `${STORAGE_PREFIX}${hostId}`;
}

function cleanOptions(value: unknown): RemoteProjectOption[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const options: RemoteProjectOption[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const {controlId, name, kind} = item as Record<string, unknown>;
    if (typeof controlId !== 'string' || !controlId || controlId.length > MAX_ID || seen.has(controlId)) continue;
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_NAME) continue;
    seen.add(controlId);
    options.push({controlId, name, ...(kind === 'main' || kind === 'worktree' ? {kind} : {})});
    if (options.length >= REMOTE_PROJECT_OPTIONS_MAX) break;
  }
  return options;
}

/** The last list saved for this Mac, or [] when there is none, it is unreadable, or storage is refused. */
export function readRemoteProjectOptions(storage: ReadableStorage | null | undefined, hostId: string | null | undefined): RemoteProjectOption[] {
  if (!storage || !hostId) return [];
  try {
    const raw = storage.getItem(remoteProjectOptionsStorageKey(hostId));
    return raw ? cleanOptions(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/**
 * What the picker offers: the live list once it is complete; while the Mac is still paging it (or has sent nothing yet),
 * the live projects first and then the remembered ones it has not sent yet — never one already listed under the same id
 * or name. `fromCache` says the picker holds remembered entries, so the panel can say so.
 */
export function remoteProjectOptionsForPicker(
  live: readonly RemoteProjectOption[],
  cached: readonly RemoteProjectOption[],
  liveComplete: boolean,
): {options: RemoteProjectOption[]; fromCache: boolean} {
  const current = cleanOptions(live);
  if (liveComplete) return {options: current, fromCache: false};
  const ids = new Set(current.map(option => option.controlId));
  const names = new Set(current.map(option => option.name));
  const extra = cleanOptions(cached).filter(option => !ids.has(option.controlId) && !names.has(option.name));
  return {options: [...current, ...extra].slice(0, REMOTE_PROJECT_OPTIONS_MAX), fromCache: extra.length > 0};
}

/**
 * Said under a project picker while the Mac's own list is still partial (`nextPage` is set): without it a picker holding the
 * Mac's first pages — and no remembered list to add — looked complete (QA 2026-11-10, R4: 39 of 160 with no note). The same
 * words as the projects tab (「전체 프로젝트 불러오는 중 · n/N」) and the Workroom hint (「프로젝트 n / N개 받음」).
 * Nothing when the list is complete or nothing has arrived yet (the remembered-list note or the empty picker says that).
 */
export function remoteProjectListProgress(input: {received: number; total: number; complete: boolean; loading: boolean}): string | undefined {
  if (input.complete || input.received <= 0) return undefined;
  // More pages exist, so a total that is not above what arrived is out of date: say only what arrived, never a guessed total.
  const known = input.total > input.received;
  return input.loading
    ? `전체 프로젝트 불러오는 중 · ${known ? `${input.received}/${input.total}` : `${input.received}개 받음`}`
    : `프로젝트 ${known ? `${input.received} / ${input.total}` : input.received}개 받음 · 나머지는 아직 받지 못했습니다`;
}

/** Saves what the Mac sent. A partial list keeps the remembered rest until a complete list replaces it. */
export function rememberRemoteProjectOptions(
  storage: WritableStorage | null | undefined,
  hostId: string | null | undefined,
  live: readonly RemoteProjectOption[],
  liveComplete: boolean,
): void {
  if (!storage || !hostId) return;
  const current = cleanOptions(live);
  if (!current.length && !liveComplete) return;
  const next = liveComplete ? current : remoteProjectOptionsForPicker(current, readRemoteProjectOptions(storage, hostId), false).options;
  try {
    const serialized = JSON.stringify(next.map(({controlId, name, kind}) => ({controlId, name, ...(kind ? {kind} : {})})));
    if (storage.getItem(remoteProjectOptionsStorageKey(hostId)) !== serialized) storage.setItem(remoteProjectOptionsStorageKey(hostId), serialized);
  } catch { /* Storage full or refused: the next launch waits for the Mac, as before. */ }
}

export function forgetRemoteProjectOptions(storage: WritableStorage | null | undefined, hostId: string | null | undefined): void {
  if (!storage || !hostId) return;
  try { storage.removeItem(remoteProjectOptionsStorageKey(hostId)); } catch { /* nothing to forget */ }
}

/** `window.localStorage`, or null where reading the property itself throws (blocked storage, a sandboxed frame). */
export function remoteProjectOptionsStorage(): WritableStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}
