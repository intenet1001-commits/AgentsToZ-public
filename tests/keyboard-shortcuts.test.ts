import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {acceleratorKeys, isCommandPaletteKey, isMainNewWorktreeKey, isShortcutSheetKey, keyboardShortcutGroups, quickWorktreeShortcutAnchor} from '../src/keyboardShortcuts';

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const ids = (mac: boolean) => keyboardShortcutGroups(mac).flatMap(group => group.rows.map(row => `${group.id}:${row.id}:${row.keys.join(' ')}`));

describe('shortcut sheet rows', () => {
  test('a Mac lists the ⌘-only keys; elsewhere they are left out and Ctrl is shown', () => {
    expect(ids(true)).toEqual([
      'main:attention-jump:⌘ J', 'main:palette:⌘ K', 'main:new-worktree:⌘ N', 'main:search:⌘ F', 'main:zoom-in:⌘ +', 'main:zoom-out:⌘ -', 'main:zoom-reset:⌘ 0',
      'main:voc:⌘ ⇧ V', 'main:sheet:?',
      'workroom:new-session:⌘ N', 'workroom:finder:⌘ K', 'workroom:nth-session:⌘ 1–9', 'workroom:rail-attention:⌘ J', 'workroom:launch:⌘ ↩',
    ]);
    expect(ids(false)).toEqual([
      'main:new-worktree:Ctrl N', 'main:search:Ctrl F', 'main:zoom-in:Ctrl +', 'main:zoom-out:Ctrl -', 'main:zoom-reset:Ctrl 0', 'main:voc:Ctrl Shift V', 'main:sheet:?',
      'workroom:new-session:Ctrl N', 'workroom:launch:Ctrl ↩',
    ]);
  });

  // Each row names a key some handler already reads. If a handler moves or goes, this fails, so the sheet is fixed too.
  test('every listed key is still bound where the sheet says', () => {
    const app = source('App.tsx');
    expect(app).toContain("if (event.code !== 'KeyJ' || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;");
    expect(app).toContain("if ((e.metaKey || e.ctrlKey) && e.key === 'f') {");
    expect(app).toContain("if (event.key === '+' || event.key === '=') { event.preventDefault(); setUiZoom(zoomIn); }");
    expect(app).toContain("else if (event.key === '-' || event.key === '_') { event.preventDefault(); setUiZoom(zoomOut); }");
    expect(app).toContain("else if (event.key === '0') { event.preventDefault(); setUiZoom(UI_ZOOM_DEFAULT); }");
    expect(app).toContain('if (!isVocShortcut(e)) return;');
    expect(app).toContain("if (!isShortcutSheetKey(event, !!document.querySelector('dialog[open], [aria-modal=\"true\"]'))) return;");
    expect(app).toContain('if (showShortcutSheet) { setShowShortcutSheet(false); return; }');
    expect(app).toContain("if (!isCommandPaletteKey(event, {otherModalOpen: !!document.querySelector('dialog[open], [aria-modal=\"true\"]'), mac: true})) return;");
    expect(app).toContain('if (showCommandPalette) { setShowCommandPalette(false); return; }');
    expect(app).toContain("if (!isMainNewWorktreeKey(event, {mac: attentionJumpMac, otherModalOpen: !!document.querySelector('dialog[open], [aria-modal=\"true\"]')})) return;");
    // The palette closes first in the Escape chain: it is opened over the main window only, never under another dialog.
    expect(app.indexOf('if (showCommandPalette) { setShowCommandPalette(false); return; }')).toBeLessThan(app.indexOf('if (showShortcutSheet) { setShowShortcutSheet(false); return; }'));
    const tabs = source('WorkroomSessionTabs.tsx');
    expect(tabs).toContain("if (event.code === 'KeyK' && hasRail) {");
    expect(tabs).toContain('const digit = /^Digit([1-9])$/.exec(event.code);');
    expect(tabs).toContain("else if (event.code === 'KeyJ') {");
    const panel = source('AiTerminalPanel.tsx');
    expect(panel).toContain("event.code!=='KeyN'");
    expect(panel).toContain("if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();event.stopPropagation();if(deskSheetWindow&&!prompt.trim())");
  });
});

describe('「?」 opens the sheet only where it is not typed text', () => {
  const element = (typing: boolean) => ({closest: (selector: string) => (typing && selector.includes('textarea') ? {} : null)});
  const key = (overrides: Partial<Parameters<typeof isShortcutSheetKey>[0]> = {}) => ({
    key: '?', metaKey: false, ctrlKey: false, altKey: false, isComposing: false, defaultPrevented: false, target: element(false) as unknown as EventTarget, ...overrides,
  });

  test('a bare 「?」 on the page opens it', () => {
    expect(isShortcutSheetKey(key(), false)).toBe(true);
    expect(isShortcutSheetKey(key({target: null}), false)).toBe(true);
  });

  test('a field, the terminal, a modifier, a composition or another dialog keeps it closed', () => {
    expect(isShortcutSheetKey(key({target: element(true) as unknown as EventTarget}), false)).toBe(false);
    expect(isShortcutSheetKey(key({metaKey: true}), false)).toBe(false);
    expect(isShortcutSheetKey(key({ctrlKey: true}), false)).toBe(false);
    expect(isShortcutSheetKey(key({altKey: true}), false)).toBe(false);
    expect(isShortcutSheetKey(key({isComposing: true}), false)).toBe(false);
    expect(isShortcutSheetKey(key({defaultPrevented: true}), false)).toBe(false);
    expect(isShortcutSheetKey(key({key: '/'}), false)).toBe(false);
    expect(isShortcutSheetKey(key(), true)).toBe(false);
  });

  test('the typing check covers the terminal and editable regions', () => {
    const seen: string[] = [];
    isShortcutSheetKey(key({target: {closest: (selector: string) => { seen.push(selector); return null; }} as unknown as EventTarget}), false);
    for (const part of ['input', 'textarea', 'select', '[contenteditable="true"]', '[role="textbox"]', '.xterm']) expect(seen[0]).toContain(part);
  });
});

describe('the 「앱 열기」 accelerator as keycaps', () => {
  test('a Mac shows symbols, elsewhere names', () => {
    expect(acceleratorKeys('CommandOrControl+Alt+P', true)).toEqual(['⌘', '⌥', 'P']);
    expect(acceleratorKeys('CommandOrControl+Alt+P', false)).toEqual(['Ctrl', 'Alt', 'P']);
    expect(acceleratorKeys('Control+Shift+Space', true)).toEqual(['⌃', '⇧', 'Space']);
    expect(acceleratorKeys('CommandOrControl+Shift+k', false)).toEqual(['Ctrl', 'Shift', 'K']);
  });
});

describe('⌘K opens 「찾기」 only where nothing else owns it', () => {
  const target = (inTerminal: boolean) => ({closest: (selector: string) => (inTerminal && selector.includes('.xterm') ? {} : null)});
  const key = (overrides: Partial<Parameters<typeof isCommandPaletteKey>[0]> = {}) => ({
    code: 'KeyK', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false,
    target: target(false) as unknown as EventTarget, ...overrides,
  });
  const mac = {otherModalOpen: false, mac: true};

  test('⌘K on a Mac opens it, from the page or a text field (⌘K types nothing)', () => {
    expect(isCommandPaletteKey(key(), mac)).toBe(true);
    expect(isCommandPaletteKey(key({target: null}), mac)).toBe(true);
    const field = {closest: (selector: string) => (selector.includes('input') ? {} : null)};
    expect(isCommandPaletteKey(key({target: field as unknown as EventTarget}), mac)).toBe(true);
  });

  test('off a Mac, with another modifier, in a composition, over a dialog or in the terminal it stays closed', () => {
    expect(isCommandPaletteKey(key(), {otherModalOpen: false, mac: false})).toBe(false);
    expect(isCommandPaletteKey(key({metaKey: false, ctrlKey: true}), {otherModalOpen: false, mac: false})).toBe(false);
    expect(isCommandPaletteKey(key({metaKey: false}), mac)).toBe(false);
    expect(isCommandPaletteKey(key({ctrlKey: true}), mac)).toBe(false);
    expect(isCommandPaletteKey(key({altKey: true}), mac)).toBe(false);
    expect(isCommandPaletteKey(key({shiftKey: true}), mac)).toBe(false);
    expect(isCommandPaletteKey(key({isComposing: true}), mac)).toBe(false);
    expect(isCommandPaletteKey(key({code: 'KeyJ'}), mac)).toBe(false);
    expect(isCommandPaletteKey(key(), {otherModalOpen: true, mac: true})).toBe(false);
    expect(isCommandPaletteKey(key({target: target(true) as unknown as EventTarget}), mac)).toBe(false);
  });

  // The Workroom rail takes ⌘K in its capture handler (preventDefault + stopPropagation) while it is shown; the main
  // window's handler listens in the bubble phase and gives way to any press already taken.
  test('a press the session rail already took is left alone', () => {
    expect(isCommandPaletteKey(key({defaultPrevented: true}), mac)).toBe(false);
    const tabs = source('WorkroomSessionTabs.tsx');
    const rail = tabs.slice(tabs.indexOf("if (event.code === 'KeyK' && hasRail) {"));
    expect(rail.slice(0, rail.indexOf('}'))).toContain('event.preventDefault();');
    expect(tabs).toContain("window.addEventListener('keydown', onKey, true);");
    const app = source('App.tsx');
    const handler = app.slice(app.indexOf('if (!isCommandPaletteKey(event'));
    expect(handler.slice(0, handler.indexOf('return () =>'))).toContain("window.addEventListener('keydown', onKey);");
  });

  test('the Korean input source still opens it: the key is read by code, not by 「ㅏ」', () => {
    expect(isCommandPaletteKey(key({code: 'KeyK'}), mac)).toBe(true);
    expect(source('keyboardShortcuts.ts')).toContain("event.code !== 'KeyK'");
  });
});

// Desk review 3921 ⑤a: ⌘N did nothing in the main window — the handler and the new-session card exist only in a Workroom
// window, which opens only on an existing session. In the main window ⌘N now opens 「+ 워크트리」 for the selected project
// (else the first project row that has the button). The Workroom window's own ⌘N listens on its own window and is unchanged.
describe('⌘N in the main window opens 「+ 워크트리」', () => {
  const target = (inTerminal: boolean) => ({closest: (selector: string) => (inTerminal && selector.includes('.xterm') ? {} : null)});
  const key = (overrides: Partial<Parameters<typeof isMainNewWorktreeKey>[0]> = {}) => ({
    code: 'KeyN', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false,
    target: target(false) as unknown as EventTarget, ...overrides,
  });
  const mac = {otherModalOpen: false, mac: true}, other = {otherModalOpen: false, mac: false};

  test('⌘N on a Mac and Ctrl+N elsewhere, read by code (the Korean input source reports 「ㅜ」)', () => {
    expect(isMainNewWorktreeKey(key(), mac)).toBe(true);
    expect(isMainNewWorktreeKey(key({target: null}), mac)).toBe(true);
    expect(isMainNewWorktreeKey(key({metaKey: false, ctrlKey: true}), other)).toBe(true);
    expect(source('keyboardShortcuts.ts')).toContain("event.code !== 'KeyN'");
  });

  test('the other platform\'s modifier, extra modifiers, a composition, a press already taken or another dialog do nothing', () => {
    expect(isMainNewWorktreeKey(key({metaKey: false, ctrlKey: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key(), other)).toBe(false);
    expect(isMainNewWorktreeKey(key({ctrlKey: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key({altKey: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key({shiftKey: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key({isComposing: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key({defaultPrevented: true}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key({code: 'KeyM'}), mac)).toBe(false);
    expect(isMainNewWorktreeKey(key(), {otherModalOpen: true, mac: true})).toBe(false);
  });

  test('off a Mac the terminal keeps Ctrl+N (its next-history key), as in the Workroom window', () => {
    expect(isMainNewWorktreeKey(key({metaKey: false, ctrlKey: true, target: target(true) as unknown as EventTarget}), other)).toBe(false);
    expect(isMainNewWorktreeKey(key({target: target(true) as unknown as EventTarget}), mac)).toBe(true);
  });

  type Fake = {dataset: {projectId?: string}; shown: boolean; getClientRects(): {length: number}};
  const button = (projectId: string, shown = true): Fake => ({dataset: {projectId}, shown, getClientRects: () => ({length: shown ? 1 : 0})});
  const root = (selected: Fake | null, all: Fake[]) => ({
    querySelector: (selector: string) => selector.includes('[data-selected="true"]') && selector.includes('sidebar-quick-worktree') ? selected : null,
    querySelectorAll: (selector: string) => selector === '[data-testid="sidebar-quick-worktree"]' ? all : [],
  }) as unknown as ParentNode;

  test('the selected project\'s button first, else the first shown one, else nothing', () => {
    const a = button('a'), b = button('b'), hidden = button('h', false);
    expect(quickWorktreeShortcutAnchor(root(b, [a, b])) as unknown).toBe(b);
    expect(quickWorktreeShortcutAnchor(root(null, [a, b])) as unknown).toBe(a);
    expect(quickWorktreeShortcutAnchor(root(hidden, [hidden, b])) as unknown).toBe(b);
    expect(quickWorktreeShortcutAnchor(root(null, [hidden]))).toBeNull();
    expect(quickWorktreeShortcutAnchor(root(null, []))).toBeNull();
  });

  test('the main window opens the popover, never toggles it shut, and the button names the key', () => {
    const app = source('App.tsx');
    const handler = app.slice(app.indexOf('if (!isMainNewWorktreeKey(event'));
    const body = handler.slice(0, handler.indexOf('return () =>'));
    expect(body).toContain('const anchor = quickWorktreeShortcutAnchor(document);');
    expect(body).toContain("anchor.scrollIntoView({block: 'nearest'});");
    expect(body).toContain('setQuickWorktree({projectId, anchor});');
    expect(app).toContain("title={`새 워크트리를 만들고 워크룸에서 작업을 엽니다 (${attentionJumpMac ? '⌘N' : 'Ctrl+N'})`}");
    // The Workroom window keeps its own ⌘N (capture phase, popout only).
    expect(source('AiTerminalPanel.tsx')).toContain('useEffect(()=>{if(!popout||remote||!visible||fullscreen)return;');
  });
});
