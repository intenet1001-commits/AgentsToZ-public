/**
 * Opens a Workroom pop-out. In the Mac app, Rust creates the window
 * (`open_workroom_window`) so no window needs a JS window-creation permission.
 * In the local web build it is an ordinary `window.open` of the same route.
 *
 * One window (2026-12-01): while a Workroom window is open, opening a session focuses that window and selects the
 * session in its rail (`focus_workroom_window`, or the web opener's own window). A new window opens only when none
 * exists, or when the person asks for one (`newWindow`: ⌥-click, 「새 창으로」). The browser view keeps its own rule.
 */
import {isTauri} from './lib/env';
import {buildWorkroomPopoutQuery, buildWorkroomPopoutUrl, deliverWorkroomSelect, type WorkroomPopoutRoute} from './workroomPopout';

/** Keep the conversation wide, with room for the OS frame on a laptop screen. */
export function workroomPopoutSize(availableWidth: number, availableHeight: number): {width: number; height: number} {
  const width = Number.isFinite(availableWidth) && availableWidth > 32 ? availableWidth - 32 : 1120;
  const height = Number.isFinite(availableHeight) && availableHeight > 64 ? availableHeight - 64 : 780;
  return {width: Math.floor(Math.min(1120, width)), height: Math.floor(Math.min(780, height))};
}

/** `focused`: an open Workroom window now shows the session; `opened`: a new window was created. */
export type WorkroomPopoutOutcome = 'focused' | 'opened';
export interface WorkroomPopoutOptions {
  /** The person asked for another window (⌥-click, 「새 창으로」). */
  newWindow?: boolean;
}

/** The web build's own Workroom windows (same origin), newest last. */
const webWindows: {window: Window; bypass: boolean}[] = [];
let webWindowCount = 0;

function focusWebWindow(route: WorkroomPopoutRoute): boolean {
  for (let index = webWindows.length - 1; index >= 0; index--) {
    const open = webWindows[index]!;
    let alive = false;
    try { alive = !open.window.closed && !!open.window.document; } catch { alive = false; }
    if (!alive) { webWindows.splice(index, 1); continue; }
    if (open.bypass !== route.bypassPermissions) continue;
    try {
      // Left on the window as well: a window still mounting applies it when its listener appears.
      deliverWorkroomSelect(open.window, {sessionId: route.sessionId, targetId: route.targetId, agent: route.agent});
      open.window.focus();
      return true;
    } catch { webWindows.splice(index, 1); }
  }
  return false;
}

/** Like {@link openWorkroomPopout}, and says whether an open window was focused or a new one opened. */
export async function openWorkroomWindow(route: WorkroomPopoutRoute, title: string, options: WorkroomPopoutOptions = {}): Promise<WorkroomPopoutOutcome> {
  const reuse = !options.newWindow && !route.view;
  if (isTauri()) {
    const {invoke} = await import('@tauri-apps/api/core');
    const query = buildWorkroomPopoutQuery(route);
    if (reuse) {
      // A failure to focus is not a failure to open: fall through to a new window.
      const label = await invoke<string | null>('focus_workroom_window', {query}).catch(() => null);
      if (label) return 'focused';
    }
    await invoke<string>('open_workroom_window', {query, title});
    return 'opened';
  }
  if (reuse && focusWebWindow(route)) return 'focused';
  // A unique name each time so an explicit 「새 창으로」 opens one more window.
  const {width, height} = workroomPopoutSize(window.screen.availWidth, window.screen.availHeight);
  const opened = window.open(buildWorkroomPopoutUrl(window.location.href, route), `workroom-${Date.now()}-${++webWindowCount}`, `popup=yes,width=${width},height=${height}`);
  if (!opened) throw new Error('브라우저가 새 창을 막았습니다. 이 페이지의 팝업을 허용한 뒤 다시 눌러 주세요.');
  if (!route.view) webWindows.push({window: opened, bypass: route.bypassPermissions});
  return 'opened';
}

export async function openWorkroomPopout(route: WorkroomPopoutRoute, title: string, options: WorkroomPopoutOptions = {}): Promise<void> {
  await openWorkroomWindow(route, title, options);
}

/** A pop-out follows its session: its OS title names the project and agent it shows now. */
export function setWorkroomWindowTitle(title: string): void {
  document.title = title;
  if (!isTauri()) return;
  void import('@tauri-apps/api/window')
    .then(({getCurrentWindow}) => getCurrentWindow().setTitle(title))
    .catch(() => { /* The title is a convenience; the window keeps working. */ });
}
