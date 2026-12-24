/**
 * A click on the Mac app's own 「답이 필요합니다」 notification (desk review 3921 ⑦, 2026-12-07) opens that session's Workroom
 * through the same tail as 「응답 필요 1」 and ⌘J (App.tsx `openAttentionView` → `openActivitySession`).
 *
 * The notification is posted by the app process (src-tauri/src/mac_notify.rs) for a question the sidecar decided to tell
 * (src/deviceNotifyMacHost.ts). On a click Rust brings the main window forward (as a Dock click does, so a hidden page is awake)
 * and sends this event with the session id only. The page reads a fresh snapshot — its own activity loop stops while it is
 * hidden — and opens that session whatever its state now (the person asked for it; answered from the phone meanwhile is still
 * that session). A session it cannot find opens nothing and says so. One read per click, no loop.
 */
import {isTauri} from './lib/env';
import {normalizeWorkroomActivityResponse, type WorkroomActivityView} from './workroomActivityProtocol';

/** Rust → main window (src-tauri/src/mac_notify.rs `ATTENTION_OPEN_EVENT`). Payload: the session id. */
export const MAC_NOTICE_OPEN_EVENT = 'agentstoz-main:attention-open';

/** A Workroom session id as the activity protocol has it; anything else from the event is ignored. */
export function macNoticeSessionId(payload: unknown): string | null {
  return typeof payload === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(payload) ? payload : null;
}

/** One `{operation:'activity', waitMs:0}` snapshot: that session, or null when it is gone or the answer cannot be read. */
export async function readMacNoticeSession(request: (body: Record<string, unknown>) => Promise<unknown>, sessionId: string): Promise<WorkroomActivityView | null> {
  try {
    return normalizeWorkroomActivityResponse(await request({operation: 'activity', waitMs: 0})).sessions.find(view => view.sessionId === sessionId) ?? null;
  } catch {
    return null;
  }
}

/** The main window's listener (the Mac app only; nothing posts these elsewhere). Returns the cleanup. */
export function listenMacNoticeOpen(onOpen: (sessionId: string) => void): () => void {
  if (!isTauri()) return () => {};
  let stopped = false, unlisten: (() => void) | null = null;
  void import('@tauri-apps/api/event').then(({listen}) => listen<unknown>(MAC_NOTICE_OPEN_EVENT, event => {
    const sessionId = macNoticeSessionId(event.payload);
    if (!stopped && sessionId) onOpen(sessionId);
  })).then(stop => { if (stopped) stop(); else unlisten = stop; })
    .catch(() => { /* The main window still came forward; the person opens the session from 「응답 필요」. */ });
  return () => { stopped = true; unlisten?.(); };
}
