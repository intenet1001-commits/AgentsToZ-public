import {describe, expect, test} from 'bun:test';
import {readFileSync, readdirSync} from 'node:fs';
import {
  WORKROOM_POPOUT_LABEL_GLOB, buildWorkroomPopoutQuery, buildWorkroomPopoutUrl, isWorkroomPopoutLabel,
  parseWorkroomPopout, workroomPopoutAvailability, workroomPopoutTitle, workroomPopoutWindowTitle,
  WORKROOM_SELECT_EVENT, WORKROOM_SELECT_PENDING, deliverWorkroomSelect, takePendingWorkroomSelect, workroomSelectRequest,
} from '../src/workroomPopout';
import {isUsableRootPath, workroomProjectsFromPorts} from '../src/workroomProjects';
import {workroomPopoutSize} from '../src/workroomPopoutClient';

const golden = JSON.parse(readFileSync(new URL('./fixtures/workroom-popout-golden.json', import.meta.url), 'utf8')) as {
  queries: {query: string; valid: boolean}[]; labels: {label: string; valid: boolean}[];
  geometry: {area: [number, number, number, number]; expected: [number, number, number, number]}[];
};
const route = {sessionId: 'fixture-session-alpha', targetId: 'fixture-project-alpha', agent: 'codex' as const, bypassPermissions: true};

describe('Workroom pop-out route (shared golden with Rust)', () => {
  test('every golden query parses exactly as the Rust validator decides', () => {
    for (const {query, valid} of golden.queries) {
      expect({query, valid: parseWorkroomPopout('?' + query) !== null}).toEqual({query, valid});
    }
  });
  test('the builder produces a golden-valid query and round-trips', () => {
    const query = buildWorkroomPopoutQuery(route);
    expect(query).toBe(golden.queries[0]!.query);
    expect(parseWorkroomPopout('?' + query)).toEqual(route);
    expect(parseWorkroomPopout('?' + buildWorkroomPopoutQuery({...route, agent: 'claude', bypassPermissions: false})))
      .toEqual({...route, agent: 'claude', bypassPermissions: false});
  });
  test('the browser view rides as one optional key and round-trips; nothing else is a view', () => {
    const query = buildWorkroomPopoutQuery({...route, view: 'browser'});
    expect(query).toBe(golden.queries[0]!.query + '&view=browser');
    expect(golden.queries.some(entry => entry.query === query && entry.valid)).toBe(true);
    expect(parseWorkroomPopout('?' + query)).toEqual({...route, view: 'browser'});
    // Without it the route has no `view` key at all, so the five-key route stays exactly as before.
    expect('view' in parseWorkroomPopout('?' + buildWorkroomPopoutQuery(route))!).toBe(false);
    expect(() => buildWorkroomPopoutQuery({...route, view: 'terminal' as never})).toThrow();
  });
  test('the builder refuses anything that is not an opaque id', () => {
    expect(() => buildWorkroomPopoutQuery({...route, targetId: '/Users/me/project'})).toThrow();
    expect(() => buildWorkroomPopoutQuery({...route, sessionId: 'x'})).toThrow();
    expect(() => buildWorkroomPopoutQuery({...route, agent: 'bash' as never})).toThrow();
  });
  test('the web URL is the app entry on the current origin with only the pop-out query', () => {
    const url = new URL(buildWorkroomPopoutUrl('http://127.0.0.1:9000/some/page?tab=terminal#x', route));
    expect(url.origin).toBe('http://127.0.0.1:9000');
    expect(url.pathname).toBe('/');
    expect(url.hash).toBe('');
    expect(parseWorkroomPopout(url.search)).toEqual(route);
  });
  test('window labels match the capability glob and nothing else', () => {
    for (const {label, valid} of golden.labels) expect({label, valid: isWorkroomPopoutLabel(label)}).toEqual({label, valid});
    expect(WORKROOM_POPOUT_LABEL_GLOB).toBe('workroom-*');
  });
  test('title names the project and agent, strips control characters and stays short', () => {
    expect(workroomPopoutTitle('입력 검증 A', 'codex')).toBe('입력 검증 A · Codex CLI — 워크룸');
    expect(workroomPopoutTitle('a\u0000b\nc', 'claude')).toBe('a b c · Claude Code — 워크룸');
    expect(workroomPopoutTitle('', 'agy')).toBe('프로젝트 · Antigravity — 워크룸');
    expect(workroomPopoutTitle('x'.repeat(500), 'hermes').length).toBeLessThanOrEqual(120);
  });
  test('a named session puts its own name first; 총괄 only for an OPS session (C30·C31, 2026-12-12)', () => {
    expect(workroomPopoutTitle('AgentsToZ_byCS', 'claude', 'bench-r2-B')).toBe('bench-r2-B — AgentsToZ_byCS · Claude Code');
    expect(workroomPopoutTitle('AgentsToZ_byCS', 'claude', '  ')).toBe('AgentsToZ_byCS · Claude Code — 워크룸');
    expect(workroomPopoutTitle('p', 'codex', 'n\u0000a\nme')).toBe('n a me — p · Codex CLI');
    expect(workroomPopoutTitle('x'.repeat(500), 'hermes', 'y'.repeat(500)).length).toBeLessThanOrEqual(120);
    // A project session: no 총괄, even on a Mac with a device name (the pop-out used to prefix 「총괄(이 Mac)」 to every session).
    expect(workroomPopoutWindowTitle({id: 's', label: 'AgentsToZ_byCS', agent: 'claude'})).toBe('AgentsToZ_byCS · Claude Code — 워크룸');
    expect(workroomPopoutWindowTitle({id: 's', label: 'AgentsToZ_byCS', agent: 'claude', name: 'bench-r2-B'}, '● 응답 필요 · '))
      .toBe('● 응답 필요 · bench-r2-B — AgentsToZ_byCS · Claude Code');
    expect(workroomPopoutWindowTitle({id: 's', label: 'AgentsToZ-OPS', agent: 'codex', owner: '총괄(아젠투지 1호)'}))
      .toBe('총괄(아젠투지 1호) · AgentsToZ-OPS · Codex CLI — 워크룸');
    expect(workroomPopoutWindowTitle(null)).toBe('워크룸');
  });
  test('the pop-out and the panel say 총괄 only from the OPS target, never from the device name alone', () => {
    const popout = readFileSync(new URL('../src/WorkroomPopoutApp.tsx', import.meta.url), 'utf8');
    expect(popout).not.toMatch(/총괄\(\$\{|validateDeviceName/);
    expect(popout).toContain('opsTargetId={opsTargetId}');
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('activeSession&&sessionIsOps(activeSession.targetId)?sessionOwner(activeSession.targetId):undefined');
  });
  test('remote transports cannot be shared across windows, so the button explains instead of opening', () => {
    const remote = workroomPopoutAvailability({remote: true, tauri: false});
    expect(remote.available).toBe(false);
    expect(remote.reason).toContain('휴대폰');
    expect(workroomPopoutAvailability({remote: false, tauri: true}).available).toBe(true);
    expect(workroomPopoutAvailability({remote: false, tauri: false}).available).toBe(true);
  });
  test('browser and native popup sizes fit laptop work areas and keep space for the OS frame', () => {
    for (const {area, expected} of golden.geometry) {
      expect(workroomPopoutSize(area[2], area[3])).toEqual({width: expected[0], height: expected[1]});
    }
    expect(workroomPopoutSize(0, 0)).toEqual({width: 1120, height: 780});
    expect(workroomPopoutSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({width: 1120, height: 780});
  });
});

describe('Workroom pop-out Tauri capability scoping', () => {
  const dir = new URL('../src-tauri/capabilities/', import.meta.url);
  const read = (name: string) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
  test('the main window capability is unchanged and still main-only', () => {
    const main = read('default.json');
    expect(main.windows).toEqual(['main']);
    expect(main.permissions).toEqual([
      'core:default', 'core:webview:allow-set-webview-zoom', 'dialog:default', 'dialog:allow-open', 'dialog:allow-save',
      'fs:default', 'fs:allow-read-text-file', 'fs:allow-read-file', 'fs:allow-exists', 'fs:allow-stat', 'fs:allow-write-text-file',
      'global-shortcut:default', 'global-shortcut:allow-register', 'global-shortcut:allow-unregister', 'global-shortcut:allow-is-registered',
    ]);
  });
  test('bringing the main window forward is a main-only Rust command, not a JS window capability', () => {
    // Receiving OPS work and the voice window's device choice reveal main. They call `reveal_main_window`
    // (src-tauri/src/main_window.rs) instead of JS show()/setFocus(), which would need window capabilities.
    const lib = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
    expect(lib.includes('main_window::reveal_main_window')).toBe(true);
    for (const file of ['../src/App.tsx', '../src/NativeVoiceLauncher.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect({file, jsReveal: /getCurrentWindow\(\)\.(show|setFocus)\(/.test(source)}).toEqual({file, jsReveal: false});
    }
  });
  test('the browser window gets no core permission at all, and no other capability names it', () => {
    const browser = read('agentstoz-browser.json');
    expect(browser.windows).toEqual(['agentstoz-browser']);
    expect(browser.permissions).toEqual([]);
    expect(browser.remote).toBeUndefined();
    for (const file of readdirSync(dir).filter(name => name.endsWith('.json') && name !== 'agentstoz-browser.json')) {
      const text = readFileSync(new URL(file, dir), 'utf8');
      expect({file, names: text.includes('agentstoz-browser')}).toEqual({file, names: false});
    }
  });
  test('pop-outs can confirm an action and set their own title, without file or window creation privileges', () => {
    const popout = read('workroom-popout.json');
    expect(popout.windows).toEqual([WORKROOM_POPOUT_LABEL_GLOB]);
    // The dialog plugin replaces window.confirm in every webview. Main-only dialog grants do not reach a pop-out.
    expect(popout.permissions).toEqual(['core:window:allow-set-title', 'dialog:allow-confirm']);
    expect(popout.remote).toBeUndefined();
    for (const file of readdirSync(dir).filter(name => name.endsWith('.json'))) {
      const text = readFileSync(new URL(file, dir), 'utf8');
      expect({file, creates: /create-webview|allow-create/.test(text)}).toEqual({file, creates: false});
    }
  });
});

describe('Workroom project list shared by the main window and pop-outs', () => {
  test('registered rows become opaque targets; paths never leave', () => {
    const projects = workroomProjectsFromPorts([
      {id: 'project-main-1', name: '메인', folderPath: '/Users/me/a'},
      {id: 'project-tree-1', name: '트리\u0007', worktreePath: '/Users/me/a/worktrees/x', worktreeParentId: 'project-main-1'},
      {id: 'project-main-1', name: '중복', folderPath: '/Users/me/b'},
      {id: 'no/slash-ok?', name: '나쁜 id', folderPath: '/Users/me/c'},
      {id: 'project-nopath', name: '경로 없음'},
      {id: 'project-noname', name: '  ', folderPath: '/Users/me/d'},
    ]);
    expect(projects).toEqual([
      {targetId: 'project-main-1', projectTargetId: 'project-main-1', label: '메인', scope: 'main', worktreeCapable: false},
      {targetId: 'project-tree-1', projectTargetId: 'project-main-1', label: '트리', scope: 'worktree', worktreeCapable: true},
    ]);
    expect(JSON.stringify(projects)).not.toContain('/Users/');
  });
  test('only absolute paths for this platform count', () => {
    expect(isUsableRootPath('/Users/me')).toBe(true);
    expect(isUsableRootPath('relative/path')).toBe(false);
    expect(isUsableRootPath('')).toBe(false);
  });
});

describe('selecting a session in an open Workroom window', () => {
  const detail = {sessionId: 'fixture-session-bravo', targetId: 'fixture-project-alpha', agent: 'codex' as const};
  const fakeWindow = () => Object.assign(new EventTarget(), {CustomEvent}) as unknown as Window;
  test('a request sent before the window mounted its listener waits on the window and is applied once', () => {
    const target = fakeWindow();
    deliverWorkroomSelect(target, detail);
    expect(takePendingWorkroomSelect(target)).toEqual(detail);
    expect(takePendingWorkroomSelect(target)).toBeNull();
    expect(WORKROOM_SELECT_PENDING in target).toBe(false);
  });
  test('a mounted listener handles the event and leaves nothing pending', () => {
    const target = fakeWindow();
    const seen: unknown[] = [];
    target.addEventListener(WORKROOM_SELECT_EVENT, event => { takePendingWorkroomSelect(target); seen.push(workroomSelectRequest((event as CustomEvent).detail)); });
    deliverWorkroomSelect(target, detail);
    expect(seen).toEqual([detail]);
    expect(takePendingWorkroomSelect(target)).toBeNull();
  });
  test('the browser view rides as the one optional key; a malformed pending request is dropped', () => {
    expect(workroomSelectRequest({...detail, view: 'browser'})).toEqual({...detail, view: 'browser'});
    expect(workroomSelectRequest({...detail, view: 'other'})).toEqual(detail);
    const target = fakeWindow();
    (target as unknown as Record<string, unknown>)[WORKROOM_SELECT_PENDING] = {sessionId: '../x'};
    expect(takePendingWorkroomSelect(target)).toBeNull();
  });
  test('the pop-out keeps a new-session draft when it is asked to select a session, and applies a waiting request on mount', () => {
    const source = readFileSync(new URL('../src/WorkroomPopoutApp.tsx', import.meta.url), 'utf8');
    expect(source).toContain('setEntry({nonce: ++entryNonce.current, keepDraft: true, ...request});');
    expect(source).toContain('const pending = takePendingWorkroomSelect(window);');
    expect(source).toContain("if (view === 'browser') requestInitialBrowserView(request.sessionId);");
  });
});
