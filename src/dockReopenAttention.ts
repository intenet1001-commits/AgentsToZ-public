/**
 * Dock click → the one waiting session (desk review 3921 ⑦a, 2026-12-07). With exactly one of this Mac's sessions waiting
 * on a question, a Dock click opens (or brings forward) its Workroom window — one step, as in Orca/Paseo — instead of the
 * project list with 「응답 필요 1 ⌘J」 on it.
 *
 * Rust (`on_dock_reopen`, src-tauri/src/workroom_popout.rs) restores the main window exactly as before and then sends this
 * event to the main page, but only when no Workroom window is on screen and no window of the app had the keys from before
 * the click (the person may be typing there). The page decides, because only it knows the unsaved permission mode the
 * window opens with and the project title. It runs the same tail as 「응답 필요 1」 and ⌘J (App.tsx `openAttentionView`).
 *
 * The page reads a fresh snapshot: its own activity loop stops while the page is hidden (src/workroomActivityStore.ts), and
 * that is exactly when the Dock gets clicked. One read per click, no loop. Anything it cannot read opens nothing.
 */
import {isTauri} from './lib/env';
import {attentionSessions} from './projectActivityModel';
import {normalizeWorkroomActivityResponse, type WorkroomActivityView} from './workroomActivityProtocol';

/** Rust → main window (src-tauri/src/workroom_popout.rs `DOCK_REOPEN_EVENT`). No payload. */
export const DOCK_REOPEN_EVENT = 'agentstoz-main:dock-reopen';

/** The session a Dock click opens: the only one waiting on a question. None, two or more, or a finished turn: null. */
export function dockReopenAttentionSession(views: Iterable<WorkroomActivityView>): WorkroomActivityView | null {
  const waiting = attentionSessions(views);
  return waiting.length === 1 ? waiting[0]! : null;
}

/** One `{operation:'activity', waitMs:0}` snapshot (no cursor, no hold). A failed or malformed answer is null: unknown is not one. */
export async function readDockReopenAttention(request: (body: Record<string, unknown>) => Promise<unknown>): Promise<WorkroomActivityView | null> {
  try {
    return dockReopenAttentionSession(normalizeWorkroomActivityResponse(await request({operation: 'activity', waitMs: 0})).sessions);
  } catch {
    return null;
  }
}

/** The main window's listener (the Mac app only; there is no Dock elsewhere). Returns the cleanup. */
export function listenDockReopen(onReopen: () => void): () => void {
  if (!isTauri()) return () => {};
  let stopped = false, unlisten: (() => void) | null = null;
  void import('@tauri-apps/api/event').then(({listen}) => listen(DOCK_REOPEN_EVENT, () => { if (!stopped) onReopen(); }))
    .then(stop => { if (stopped) stop(); else unlisten = stop; })
    .catch(() => { /* The main window still came forward; the Dock just does what it did before. */ });
  return () => { stopped = true; unlisten?.(); };
}
