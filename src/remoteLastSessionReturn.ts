/**
 * 「앱을 열면 보던 세션으로」 (2026-12-07, opt-in, this phone only). Pure.
 *
 * The Workroom already reopens the session this phone had open full screen (w11, `openWorkroomSessionToRestore` in
 * src/workroomSessionView.ts) — but only once the Workroom tab is shown. A phone that opens on Home never got there. With
 * this setting on, an open that lands on Home by default (no tab named by history or `?tab=`) goes to the Workroom tab when
 * a fresh record of an open session exists for the selected Mac; the Workroom's own restore then opens the session if it
 * still runs, or shows the session list. Nothing is sent, nothing is resized: it only switches the tab.
 *
 * This module only reads. It never removes the record — the Workroom's restore forgets it, and so does Home's 「지난 대화」,
 * where the person chose 대화 기록 over the session (src/remote-control-portal-main.tsx).
 */
import {WORKROOM_OPEN_SESSION_TTL_MS, workroomOpenSessionKey} from './workroomSessionView';

export const RETURN_LAST_SESSION_KEY = 'agentstoz:return-last-session:v1';

type ReadStorage = {getItem(key: string): string | null};
type WriteStorage = ReadStorage & {setItem(key: string, value: string): void; removeItem(key: string): void};

/** '1' is on; anything else (missing, blocked storage, another value) is off. */
export function readReturnLastSession(storage: ReadStorage | null | undefined): boolean {
  if (!storage) return false;
  try { return storage.getItem(RETURN_LAST_SESSION_KEY) === '1'; } catch { return false; }
}

/** Kept only on this phone. Storage that refuses keeps nothing; it never throws. */
export function writeReturnLastSession(storage: WriteStorage | null | undefined, on: boolean): void {
  if (!storage) return;
  try { if (on) storage.setItem(RETURN_LAST_SESSION_KEY, '1'); else storage.removeItem(RETURN_LAST_SESSION_KEY); } catch { /* nothing kept */ }
}

/**
 * Whether the Workroom's restore would find a session to reopen for `scope` (the panel's `sessionScope`, the host id):
 * the same shape, the same minute of clock skew and the same TTL as `openWorkroomSessionToRestore` — but it never removes
 * anything, so the restore itself still decides and forgets.
 */
export function hasFreshOpenWorkroomSession(storage: ReadStorage | null | undefined, scope: string, now: number): boolean {
  if (!storage || !scope) return false;
  let raw: string | null;
  try { raw = storage.getItem(workroomOpenSessionKey(scope)); } catch { return false; }
  if (raw === null) return false;
  let value: unknown = null;
  try { value = JSON.parse(raw); } catch { return false; }
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as {id?: unknown; at?: unknown} : null;
  const id = typeof record?.id === 'string' && record.id ? record.id : '';
  const at = typeof record?.at === 'number' && Number.isFinite(record.at) ? record.at : NaN;
  return !!id && at <= now + 60_000 && now - at <= WORKROOM_OPEN_SESSION_TTL_MS;
}

export interface ReturnLastSessionInput {
  /** The setting. */
  enabled: boolean;
  /** The open named its tab (a history entry's `workspaceTab`, or `?tab=`): never overridden. */
  explicitTab: boolean;
  /** The tab on screen now. Only Home is left. */
  currentTab: string;
  /** Already decided on this page (once per page, at the first Mac), or the person already moved. */
  decided: boolean;
  /** `hasFreshOpenWorkroomSession` for the selected Mac. */
  hasRecord: boolean;
}

export function shouldReturnToLastSession({enabled, explicitTab, currentTab, decided, hasRecord}: ReturnLastSessionInput): boolean {
  return enabled && !explicitTab && !decided && currentTab === 'home' && hasRecord;
}

/**
 * 「지난 대화」 (2026-12-07) scrolls to 대화 기록 once the portal says the panel is shown (its pending request waits for that,
 * however late): the element then appears within a commit or two, also when it moves into 「더보기」. Calls `run` with the
 * element at the first frame it exists, trying at most `frames` frames; gives up quietly after that.
 * The first try is already a frame later, so React has committed the state.
 */
export const PAST_CONVERSATIONS_SCROLL_FRAMES = 30;
export function whenElementPresent<T>(find: () => T | null | undefined, run: (element: T) => void, frames = PAST_CONVERSATIONS_SCROLL_FRAMES,
  schedule: (next: () => void) => void = next => { requestAnimationFrame(() => next()); }): void {
  let left = Math.max(1, Math.floor(frames));
  const attempt = () => {
    const element = find();
    if (element) { run(element); return; }
    if (--left > 0) schedule(attempt);
  };
  schedule(attempt);
}
