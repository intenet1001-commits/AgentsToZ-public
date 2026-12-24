import {useEffect, useState} from 'react';

/**
 * 「브라우저 열기: 앱 안에 / 별도 창」 (2026-11-10, the person's request: the built-in browser inside the app is too small).
 * `embedded` (the default, also when nothing is saved) keeps today's browser inside the app window. `window` opens the
 * sidebar 「브라우저」 in its own window (src/agentstozBrowserWindow.ts) and a Workroom's browser in that session's pop-out,
 * which starts in the browser view (`view=browser`, src/workroomPopout.ts).
 *
 * Kept in this Mac app's localStorage like the Workroom's default AI (src/workroomDefaultAgent.ts): the same window hears
 * `WORKROOM_BROWSER_PLACEMENT_EVENT`, the other windows a `storage` event. The phone never reads it.
 *
 * A native page stays in the window that made it (native/workroom-browser binds each view to its window), so the setting
 * decides only where the NEXT browser opens. Pages already open stay where they are.
 */
export const WORKROOM_BROWSER_PLACEMENT_KEY = 'agentstoz-workroom-browser-placement';
export const WORKROOM_BROWSER_PLACEMENT_EVENT = 'agentstoz-workroom-browser-placement';
export const WORKROOM_BROWSER_PLACEMENTS = ['embedded', 'window'] as const;
export type WorkroomBrowserPlacement = (typeof WORKROOM_BROWSER_PLACEMENTS)[number];

/** Exactly `embedded` or `window`; anything else (unset, unknown, unreadable) is the default, `embedded`. */
export function parseWorkroomBrowserPlacement(value: unknown): WorkroomBrowserPlacement {
  return value === 'window' ? 'window' : 'embedded';
}

export function readWorkroomBrowserPlacement(storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage): WorkroomBrowserPlacement {
  try { return parseWorkroomBrowserPlacement(storage?.getItem(WORKROOM_BROWSER_PLACEMENT_KEY)); } catch { return 'embedded'; }
}

/** Saves the choice and tells this window. The default is stored as no key. Throws when it could not be saved. */
export function writeWorkroomBrowserPlacement(placement: WorkroomBrowserPlacement, storage: Pick<Storage, 'setItem' | 'removeItem'> = globalThis.localStorage): void {
  if (!(WORKROOM_BROWSER_PLACEMENTS as readonly string[]).includes(placement)) throw new Error('브라우저를 열 곳을 다시 고르세요.');
  if (placement === 'window') storage.setItem(WORKROOM_BROWSER_PLACEMENT_KEY, placement); else storage.removeItem(WORKROOM_BROWSER_PLACEMENT_KEY);
  try { window.dispatchEvent(new CustomEvent(WORKROOM_BROWSER_PLACEMENT_EVENT, {detail: placement})); } catch { /* no window (tests): nothing to tell */ }
}

/** Calls `onChange` whenever the setting may have changed, here or in another window. Returns the cleanup. */
export function subscribeWorkroomBrowserPlacement(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === WORKROOM_BROWSER_PLACEMENT_KEY) onChange(); };
  window.addEventListener(WORKROOM_BROWSER_PLACEMENT_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(WORKROOM_BROWSER_PLACEMENT_EVENT, onChange); window.removeEventListener('storage', onStorage); };
}

/** The current setting, updated live from this window and the others. `enabled=false` (the phone) reads nothing. */
export function useWorkroomBrowserPlacement(enabled = true): WorkroomBrowserPlacement {
  const [placement, setPlacement] = useState<WorkroomBrowserPlacement>(() => enabled ? readWorkroomBrowserPlacement() : 'embedded');
  useEffect(() => {
    if (!enabled) { setPlacement('embedded'); return; }
    const read = () => setPlacement(readWorkroomBrowserPlacement());
    read();
    return subscribeWorkroomBrowserPlacement(read);
  }, [enabled]);
  return placement;
}

/** Where this window's browser pages for one session are: here, in another window, none open, or no built-in browser. */
export type WorkroomBrowserHeld = 'here' | 'elsewhere' | 'none' | 'unavailable';
/**
 * Where the main window's Workroom shows a session's browser view. Pages it already holds stay here, and without the
 * built-in browser nothing moves; otherwise `window` opens the session's own window in the browser view.
 */
export function workroomBrowserViewTarget(placement: WorkroomBrowserPlacement, held: WorkroomBrowserHeld): 'here' | 'window' {
  return placement === 'window' && (held === 'none' || held === 'elsewhere') ? 'window' : 'here';
}
/** The sidebar 「브라우저」 in the main window: its own window unless the main window still holds the pages. */
export function browserHubTarget(placement: WorkroomBrowserPlacement, heldHere: boolean): 'here' | 'window' {
  return placement === 'window' && !heldHere ? 'window' : 'here';
}
/**
 * Whether the sidebar browser's panel holds its pages, as it reports to App (which swaps a panel holding none for the
 * window card). Unknown (undefined) until the panel has looked for its pages: a fresh mount reporting 「none」 would
 * unmount the panel before it found the pages this window holds, and they could never be shown again. A page still
 * opening counts as held.
 */
export function browserHubHeld(page: {checked?: boolean; opened?: boolean; phase?: unknown} | null | undefined): boolean | undefined {
  return page?.checked ? !!page.opened || !!page.phase : undefined;
}

/** Exactly the native refusal for a page another window owns (native/workroom-browser `action`). */
export const OTHER_WINDOW_REFUSAL = 'This browser belongs to another Workroom window.';
export function isOwnedByAnotherWindow(error: unknown): boolean {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  return message === OTHER_WINDOW_REFUSAL;
}

/**
 * A pop-out opened with `view=browser` starts that session's Workroom browser in the browser view, once. The route sets
 * it before the first render; the frame of that session reads it at mount and clears it after.
 */
let browserViewSession: string | null = null;
export function requestInitialBrowserView(sessionId: string | null): void { browserViewSession = sessionId; }
export function initialBrowserView(sessionId: string): boolean { return browserViewSession === sessionId; }
export function clearInitialBrowserView(sessionId: string): void { if (browserViewSession === sessionId) browserViewSession = null; }
/** Rust's reshow of an existing pop-out for `view=browser` (workroom_popout.rs) asks that session's frame to switch. */
export const WORKROOM_BROWSER_VIEW_EVENT = 'agentstoz-workroom-browser-view';
