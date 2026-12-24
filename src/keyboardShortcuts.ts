/**
 * The shortcut sheet (「?」 in the main window, or 도구 › 단축키). It lists every key the app already binds, the way the
 * handler reads it, and binds nothing new except 「?」 itself. Paseo's 「?」 sheet showed why: AgentsToZ had ⌘J, ⌘K,
 * ⌘1–9 and ⌘N, but nothing on screen said so (hands-on comparison, 2026-12-06).
 *
 * When a handler changes, change its row here. tests/keyboard-shortcuts.test.ts ties each row to its handler's source.
 *
 * Platform: ⌘J, ⌘K (the main window's 「찾기」 and the rail's finder) and ⌘1–9 are bound on a Mac only, because Ctrl belongs to the terminal there. ⌘F, zoom, ⌘N (both windows), ⌘↩ and
 * the VOC key also answer to Ctrl off a Mac.
 */
export interface ShortcutRow {
  id: string;
  keys: readonly string[];
  label: string;
}
export interface ShortcutGroup {
  id: 'main' | 'workroom';
  title: string;
  note?: string;
  rows: readonly ShortcutRow[];
}

export function keyboardShortcutGroups(mac: boolean): ShortcutGroup[] {
  const mod = mac ? '⌘' : 'Ctrl';
  const shift = mac ? '⇧' : 'Shift';
  const main: ShortcutRow[] = [
    // App.tsx: ⌘J opens the next session waiting on a question (Mac only).
    ...(mac ? [{id: 'attention-jump', keys: ['⌘', 'J'], label: '「응답 필요」 다음 작업 세션 열기 (가장 오래 기다린 것부터)'}] : []),
    // App.tsx: ⌘K opens 「찾기」 (Mac only; elsewhere the sidebar's 「찾기」 button). A visible session rail keeps its own ⌘K.
    ...(mac ? [{id: 'palette', keys: ['⌘', 'K'], label: '찾기·명령 (프로젝트·동작)'}] : []),
    // App.tsx: ⌘N (Ctrl+N off a Mac) opens 「+ 워크트리」 for the selected project, else the first project row.
    {id: 'new-worktree', keys: [mod, 'N'], label: '새 워크트리에서 작업 (「+ 워크트리」, 선택한 프로젝트 · 없으면 첫 프로젝트)'},
    {id: 'search', keys: [mod, 'F'], label: '프로젝트 검색'},
    {id: 'zoom-in', keys: [mod, '+'], label: '화면 크게'},
    {id: 'zoom-out', keys: [mod, '-'], label: '화면 작게'},
    {id: 'zoom-reset', keys: [mod, '0'], label: '화면 원래 크기'},
    {id: 'voc', keys: [mod, shift, 'V'], label: '오류 신고·개선 요청 (대화상자 위에서도)'},
    {id: 'sheet', keys: ['?'], label: '이 단축키 목록'},
  ];
  const workroom: ShortcutRow[] = [
    {id: 'new-session', keys: [mod, 'N'], label: '새 작업 세션 (세션 목록이 펼쳐져 있을 때)'},
    ...(mac ? [
      {id: 'finder', keys: ['⌘', 'K'], label: '세션·지난 대화 찾기'},
      {id: 'nth-session', keys: ['⌘', '1–9'], label: 'n번째 세션 열기'},
      {id: 'rail-attention', keys: ['⌘', 'J'], label: '「응답 필요」 다음 세션'},
    ] : []),
    {id: 'launch', keys: [mod, '↩'], label: '새 세션 시작 (첫 요청 칸에서)'},
  ];
  return [
    {id: 'main', title: '메인 창', rows: main},
    {id: 'workroom', title: '작업 세션 창', note: '새 창으로 연 워크룸', rows: workroom},
  ];
}

/** Text fields, the terminal and editable regions keep 「?」 as a typed character. */
const TYPING_TARGET = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], .xterm';

type SheetKeyEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'isComposing' | 'defaultPrevented'> & {
  target: EventTarget | null;
};

/** Whether a keydown opens the sheet: a bare 「?」 outside any text field, terminal or other open dialog. */
export function isShortcutSheetKey(event: SheetKeyEvent, otherModalOpen: boolean): boolean {
  if (event.key !== '?' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return false;
  if (otherModalOpen) return false;
  const target = event.target as {closest?: (selector: string) => unknown} | null;
  if (!target || typeof target.closest !== 'function') return true;
  return !target.closest(TYPING_TARGET);
}

type PaletteKeyEvent = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'defaultPrevented'> & {
  target: EventTarget | null;
};

/**
 * Whether a keydown opens the main window's 「찾기」 palette: ⌘K on a Mac (read by `code`, since the Korean input source
 * reports 「ㅏ」 for K), not over another dialog and not in the terminal, where ⌘K clears the screen. A text field is
 * fine — ⌘K types nothing. The Workroom rail's own ⌘K runs first (capture) and stops the event, so a press it took
 * arrives here prevented or not at all. Off a Mac there is no key in v1, only the button.
 */
export function isCommandPaletteKey(event: PaletteKeyEvent, {otherModalOpen, mac}: {otherModalOpen: boolean; mac: boolean}): boolean {
  if (!mac || event.code !== 'KeyK' || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (event.isComposing || event.defaultPrevented || otherModalOpen) return false;
  const target = event.target as {closest?: (selector: string) => unknown} | null;
  return !(target && typeof target.closest === 'function' && target.closest('.xterm'));
}

/** A Tauri accelerator such as `CommandOrControl+Alt+P` as keycaps: ⌘ ⌥ P on a Mac, Ctrl Alt P elsewhere. */
export function acceleratorKeys(accelerator: string, mac: boolean): string[] {
  return accelerator.split('+').filter(Boolean).map(part => {
    switch (part) {
      case 'CommandOrControl': case 'CmdOrCtrl': case 'Command': case 'Cmd': case 'Super': case 'Meta':
        return mac ? '⌘' : 'Ctrl';
      case 'Control': case 'Ctrl': return mac ? '⌃' : 'Ctrl';
      case 'Alt': case 'Option': return mac ? '⌥' : 'Alt';
      case 'Shift': return mac ? '⇧' : 'Shift';
      default: return part.length === 1 ? part.toUpperCase() : part;
    }
  });
}

type NewWorktreeKeyEvent = PaletteKeyEvent;

/**
 * Whether a keydown in the main window opens 「+ 워크트리」 (desk review 3921 ⑤a: ⌘N there did nothing). The same key and
 * platform rule as the Workroom window's ⌘N (AiTerminalPanel): ⌘N on a Mac (Ctrl+N stays a terminal and caret key there),
 * Ctrl+N elsewhere but never from the terminal. Read by `code`: the Korean input source reports 「ㅜ」 for N. Not over
 * another dialog, and not for a press something else already took.
 */
export function isMainNewWorktreeKey(event: NewWorktreeKeyEvent, {otherModalOpen, mac}: {otherModalOpen: boolean; mac: boolean}): boolean {
  if (event.code !== 'KeyN' || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented || otherModalOpen) return false;
  if (mac ? (!event.metaKey || event.ctrlKey) : (!event.ctrlKey || event.metaKey)) return false;
  if (mac) return true;
  const target = event.target as {closest?: (selector: string) => unknown} | null;
  return !(target && typeof target.closest === 'function' && target.closest('.xterm'));
}

const QUICK_WORKTREE_BUTTON = '[data-testid="sidebar-quick-worktree"]';

/** The 「+ 워크트리」 button ⌘N opens next to: the selected project row's, else the first one on screen; null when none is shown. */
export function quickWorktreeShortcutAnchor(root: ParentNode): HTMLElement | null {
  const shown = (element: HTMLElement) => element.getClientRects().length > 0;
  const selected = root.querySelector<HTMLElement>(`[data-testid="sidebar-project-row"][data-selected="true"] ${QUICK_WORKTREE_BUTTON}`);
  if (selected && shown(selected)) return selected;
  return Array.from(root.querySelectorAll<HTMLElement>(QUICK_WORKTREE_BUTTON)).find(shown) ?? null;
}
