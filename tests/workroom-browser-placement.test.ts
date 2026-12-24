import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  OTHER_WINDOW_REFUSAL, WORKROOM_BROWSER_PLACEMENT_EVENT, WORKROOM_BROWSER_PLACEMENT_KEY, browserHubHeld, browserHubTarget, clearInitialBrowserView,
  initialBrowserView, isOwnedByAnotherWindow, parseWorkroomBrowserPlacement, readWorkroomBrowserPlacement, requestInitialBrowserView,
  subscribeWorkroomBrowserPlacement, workroomBrowserViewTarget, writeWorkroomBrowserPlacement,
} from '../src/workroomBrowserPlacement';
import {AGENTSTOZ_BROWSER_LABEL, AGENTSTOZ_BROWSER_QUERY, parseAgentstozBrowserWindow, parseAgentstozMainTab, parseAgentstozSessionBrowser} from '../src/agentstozBrowserWindow';
import {startBrowserWindowWorkroom, type BrowserWindowStartDeps} from '../src/browserWindowWorkroomStart';
import type {AiTerminalRequest} from '../src/aiTerminalProtocol';

const root = join(import.meta.dir, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const memoryStorage = () => {
  const values = new Map<string, string>();
  return {values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key)};
};

/** Browser globals only inside the test, restored at once: `bun test` runs every file in one process. */
function withWindow<T>(run: (fire: (type: string, event: object) => void) => T): T {
  const scope = globalThis as Record<string, unknown>;
  const had = {window: 'window' in scope, event: 'CustomEvent' in scope}, prior = {window: scope.window, event: scope.CustomEvent};
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const fire = (type: string, event: object) => { for (const listener of listeners.get(type) ?? []) listener({type, ...event}); };
  scope.CustomEvent = class { type: string; detail: unknown; constructor(type: string, init?: {detail?: unknown}) { this.type = type; this.detail = init?.detail; } };
  scope.window = {
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)); },
    removeEventListener: (type: string, listener: (event: unknown) => void) => { listeners.get(type)?.delete(listener); },
    dispatchEvent: (event: {type: string}) => { fire(event.type, event); return true; },
  };
  try { return run(fire); }
  finally {
    for (const [key, present, value] of [['window', had.window, prior.window], ['CustomEvent', had.event, prior.event]] as const)
      if (present) scope[key] = value; else delete scope[key];
  }
}

test('the browser opens inside the app unless 「별도 창」 is saved; anything else is the default', () => {
  expect(parseWorkroomBrowserPlacement('window')).toBe('window');
  for (const value of ['embedded', null, undefined, '', 'Window', 'popout', 1, {}]) expect(parseWorkroomBrowserPlacement(value)).toBe('embedded');
  const storage = memoryStorage();
  expect(readWorkroomBrowserPlacement(storage)).toBe('embedded');
  storage.values.set(WORKROOM_BROWSER_PLACEMENT_KEY, 'sideways');
  expect(readWorkroomBrowserPlacement(storage)).toBe('embedded');
  expect(readWorkroomBrowserPlacement({getItem: () => { throw new Error('blocked'); }})).toBe('embedded');
  expect(readWorkroomBrowserPlacement(null)).toBe('embedded');
});

test('the choice is saved, the default is stored as no key, and an unknown choice is refused', () => {
  const storage = memoryStorage();
  writeWorkroomBrowserPlacement('window', storage);
  expect(storage.values.get(WORKROOM_BROWSER_PLACEMENT_KEY)).toBe('window');
  expect(readWorkroomBrowserPlacement(storage)).toBe('window');
  writeWorkroomBrowserPlacement('embedded', storage);
  expect(storage.values.size).toBe(0);
  expect(() => writeWorkroomBrowserPlacement('sideways' as never, storage)).toThrow();
  expect(storage.values.size).toBe(0);
});

test('this window hears its own change, and the others hear the storage event for this key only', () => {
  withWindow(fire => {
    let heard = 0;
    const stop = subscribeWorkroomBrowserPlacement(() => { heard++; });
    writeWorkroomBrowserPlacement('window', memoryStorage());
    expect(heard).toBe(1);
    fire('storage', {key: WORKROOM_BROWSER_PLACEMENT_KEY});
    fire('storage', {key: null});
    fire('storage', {key: 'agentstoz-workroom-default-agent'});
    expect(heard).toBe(3);
    fire(WORKROOM_BROWSER_PLACEMENT_EVENT, {detail: 'embedded'});
    expect(heard).toBe(4);
    stop();
    fire('storage', {key: WORKROOM_BROWSER_PLACEMENT_KEY});
    expect(heard).toBe(4);
  });
  expect('window' in (globalThis as Record<string, unknown>)).toBe(false);
});

test('pages never move: a browser this window holds stays here, and nothing moves without the built-in browser', () => {
  expect(workroomBrowserViewTarget('embedded', 'none')).toBe('here');
  expect(workroomBrowserViewTarget('embedded', 'elsewhere')).toBe('here');
  expect(workroomBrowserViewTarget('window', 'here')).toBe('here');
  expect(workroomBrowserViewTarget('window', 'unavailable')).toBe('here');
  expect(workroomBrowserViewTarget('window', 'none')).toBe('window');
  // Its own window already holds the pages: that window is shown in the browser view.
  expect(workroomBrowserViewTarget('window', 'elsewhere')).toBe('window');
  expect(browserHubTarget('embedded', false)).toBe('here');
  expect(browserHubTarget('window', true)).toBe('here');
  expect(browserHubTarget('window', false)).toBe('window');
});

test('only the native other-window refusal is read as 「다른 창에서 보는 중」', () => {
  expect(isOwnedByAnotherWindow(OTHER_WINDOW_REFUSAL)).toBe(true);
  expect(isOwnedByAnotherWindow(new Error(OTHER_WINDOW_REFUSAL))).toBe(true);
  for (const other of ['Open the embedded browser first', 'This saved browser profile is already open in another Workroom.', `${OTHER_WINDOW_REFUSAL} `, null, undefined, {message: OTHER_WINDOW_REFUSAL}])
    expect(isOwnedByAnotherWindow(other)).toBe(false);
  // The exact sentence native/workroom-browser returns.
  expect(read('native/workroom-browser/src/lib.rs')).toContain(`"${OTHER_WINDOW_REFUSAL}"`);
});

test('a pop-out opened in the browser view starts there once, for its own session only', () => {
  requestInitialBrowserView('fixture-session-alpha');
  expect(initialBrowserView('fixture-session-beta')).toBe(false);
  expect(initialBrowserView('fixture-session-alpha')).toBe(true);
  clearInitialBrowserView('fixture-session-beta');
  expect(initialBrowserView('fixture-session-alpha')).toBe(true);
  clearInitialBrowserView('fixture-session-alpha');
  expect(initialBrowserView('fixture-session-alpha')).toBe(false);
  requestInitialBrowserView(null);
  expect(initialBrowserView('fixture-session-alpha')).toBe(false);
});

test('the browser window has exactly one address and the main window takes only its three tabs', () => {
  expect(parseAgentstozBrowserWindow(AGENTSTOZ_BROWSER_QUERY)).toBe(true);
  for (const bad of ['', '?agentstoz-browser=0', '?agentstoz-browser=1&x=1', '?agentstoz-browser', '?x=1&agentstoz-browser=1', 'agentstoz-browser=1', '?agentstoz-browser=1#'])
    expect(parseAgentstozBrowserWindow(bad)).toBeNull();
  expect(AGENTSTOZ_BROWSER_LABEL).toBe('agentstoz-browser');
  expect(parseAgentstozMainTab('terminal')).toBe('terminal');
  expect(parseAgentstozMainTab('browser')).toBe('browser');
  // 「북마크에서 보기」 after the browser added a page.
  expect(parseAgentstozMainTab('portal')).toBe('portal');
  for (const bad of ['ports', 'memory', '', 'portal ', null, {tab: 'browser'}]) expect(parseAgentstozMainTab(bad)).toBeNull();
  // main.tsx routes it to the browser app before the whole app.
  const main = read('src/main.tsx');
  expect(main).toContain('parseAgentstozBrowserWindow(window.location.search)');
  expect(main).toContain("import('./AgentsToZBrowserApp')");
  expect(main).toContain("React.lazy(() => import('./App'))");
  expect(main).not.toMatch(/^import\s+App\s+from/m);
});

const deps = (overrides: Partial<BrowserWindowStartDeps> = {}) => {
  const starts: AiTerminalRequest[] = [];
  const value: BrowserWindowStartDeps = {
    targets: async () => ({targets: [{targetId: 'fixture-project-alpha'}, {targetId: 'fixture-project-beta'}]}),
    start: async request => {
      starts.push(request);
      return {session: {
        id: 'fixture-session-new', targetId: request.targetId!, agent:request.agent!, state:'running',
        createdAt:'2026-11-20T00:01:00Z', exitCode:null, cols:100, rows:28,
      }};
    },
    requestId: () => 'fixture-request-1',
    ...overrides,
  };
  return {starts, value};
};

test('the browser starts once with the page grant and returns the exact inline Workroom', async () => {
  const {starts, value} = deps();
  expect(await startBrowserWindowWorkroom('fixture-project-alpha', 'claude', 'TASK-WITH-GRANT', value))
    .toMatchObject({id:'fixture-session-new',targetId:'fixture-project-alpha',agent:'claude'});
  expect(starts).toEqual([{operation:'start',requestId:'fixture-request-1',targetId:'fixture-project-alpha',
    agent:'claude',cols:100,rows:28,prompt:'TASK-WITH-GRANT',bypassPermissions:false}]);
});

test('an uncertain start throws without resending and an unknown project starts nothing', async () => {
  let starts = 0;
  const failing = deps({start: async () => { starts++; throw new Error('timeout'); }});
  await expect(startBrowserWindowWorkroom('fixture-project-alpha', 'codex', 'task', failing.value)).rejects.toThrow('timeout');
  expect(starts).toBe(1);
  const noSession = deps({start: async () => { starts++; return {session: null}; }});
  await expect(startBrowserWindowWorkroom('fixture-project-alpha', 'codex', 'task', noSession.value)).rejects.toThrow();
  expect(starts).toBe(2);
  const unknown = deps();
  await expect(startBrowserWindowWorkroom('fixture-project-gone', 'codex', 'task', unknown.value)).rejects.toThrow();
  expect(unknown.starts).toEqual([]);
});

test('a mismatched launch receipt is never displayed in the browser chat', async () => {
  const {value} = deps();
  const start = value.start;
  value.start = request => start({...request,targetId:'fixture-project-beta'});
  await expect(startBrowserWindowWorkroom('fixture-project-alpha', 'claude', 'task', value)).rejects.toThrow();
});

test('browser chat launches keep approvals for an untrusted page regardless of saved Workroom preferences', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const {starts, value} = deps();
    await startBrowserWindowWorkroom('fixture-project-alpha', agent, 'task', value);
    expect(starts.map(request => request.bypassPermissions)).toEqual([false]);
  }
  expect(read('src/browserWindowWorkroomStart.ts')).not.toMatch(/terminalDefaults|localStorage|getItem/);
});

test('the sidebar browser reports whether it holds pages only after it has looked', () => {
  expect(browserHubHeld(null)).toBeUndefined();
  expect(browserHubHeld({opened: false, phase: null})).toBeUndefined();
  expect(browserHubHeld({checked: false, opened: true})).toBeUndefined();
  expect(browserHubHeld({checked: true, opened: false, phase: null})).toBe(false);
  expect(browserHubHeld({checked: true, opened: true, phase: null})).toBe(true);
  expect(browserHubHeld({checked: true, opened: false, phase: 'loading'})).toBe(true);
  const hub = read('src/BrowserHubPanel.tsx');
  expect(hub).toContain('const held=browserHubHeld(ownedPage)');
  expect(hub).toContain('held!==undefined');
});

test('「그 창 보기」 in the main window takes exactly a session and its project, two opaque ids', () => {
  expect(parseAgentstozSessionBrowser({sessionId: 'fixture-session-alpha', targetId: 'fixture-project-alpha'})).toEqual({sessionId: 'fixture-session-alpha', targetId: 'fixture-project-alpha'});
  for (const bad of [null, 'fixture-session-alpha', ['fixture-session-alpha'], {sessionId: 'fixture-session-alpha'}, {sessionId: 'fixture-session-alpha', targetId: 'short'},
    {sessionId: 'fixture-session-alpha', targetId: 'fixture-project-alpha', view: 'browser'}, {sessionId: '../../etc/passwd', targetId: 'fixture-project-alpha'}, {sessionId: 1, targetId: 'fixture-project-alpha'}])
    expect(parseAgentstozSessionBrowser(bad)).toBeNull();
  const app = read('src/App.tsx');
  expect(app).toContain('listenAgentstozSessionBrowser(({sessionId, targetId}) => {');
  expect(app).toContain('window.dispatchEvent(new CustomEvent(WORKROOM_BROWSER_VIEW_EVENT, {detail: {sessionId}}));');
  expect(read('src/OwnedWorkroomBrowser.tsx')).toContain('showWorkroomBrowserOwner(sessionId,targetId)');
});

const frame = read('src/WorkroomBrowserFrame.tsx');
const pickViewSource = frame.slice(frame.indexOf(' const pickView='), frame.indexOf(' // Another window asks'));
const pickView = (over: {held?: 'here' | 'elsewhere' | 'none' | 'unavailable'; workspace?: object | null; source?: 'owned' | 'chrome'; open?: () => Promise<void>; openBoundProfile?: () => Promise<boolean>} = {}) => {
  const calls: {held: number; open: number; chosen: string[]; notes: string[]; notices: string[]} = {held: 0, open: 0, chosen: [], notes: [], notices: []};
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const env = {opening: {current: false}, shown: false, placement: 'window', workspace: over.workspace ?? null, source: over.source ?? 'owned', sessionId: 'fixture-session-alpha',
    mounted: {current: true}, ui: {placement: {windowFailed: 'WINDOW-FAILED'}}, workroomBrowserViewTarget,
    openBoundProfile: over.openBoundProfile,
    onOpenInWindow: over.open ?? (async () => { calls.open++; }), chooseView: (next: string) => calls.chosen.push(next),
    browserSessionHeld: async () => { calls.held++; await gate; return over.held ?? 'none'; },
    setPlacementNote: (note: string) => calls.notes.push(note), setNotice: (note: string) => calls.notices.push(note)};
  const names = Object.keys(env);
  const body = new Bun.Transpiler({loader: 'ts'}).transformSync(`${pickViewSource}\nreturn pickView;`);
  const run = new Function(...names, body)(...names.map(name => env[name as keyof typeof env])) as (next: 'terminal' | 'split' | 'browser') => void;
  return {calls, run, release, settle: async () => { release(); for (let i = 0; i < 5; i++) await Promise.resolve(); }};
};

test('「별도 창」: a double press opens one window, and a browser already connected here stays here', async () => {
  expect(pickViewSource).toContain('const pickView=');
  const double = pickView();
  double.run('browser'); double.run('browser'); double.run('split');
  await double.settle();
  expect(double.calls).toEqual({held: 1, open: 1, chosen: [], notes: [], notices: []});
  // A connected browser (a workspace, or 「내 Chrome」) lives in this window: chosen at once, no window asked for.
  for (const over of [{workspace: {id: 'fixture-workspace'}}, {source: 'chrome' as const}]) {
    const here = pickView(over);
    here.run('browser');
    expect(here.calls.chosen).toEqual(['browser']);
    await here.settle();
    expect(here.calls.held + here.calls.open).toBe(0);
  }
  // The terminal is never held back by an open still deciding.
  const terminal = pickView();
  terminal.run('browser'); terminal.run('terminal');
  expect(terminal.calls.chosen).toEqual(['terminal']);
  await terminal.settle();
});

test('「별도 창」: a window that could not open leaves the browser here with the placement line, never the page notice', async () => {
  const failed = pickView({open: async () => { throw new Error('no window'); }});
  failed.run('browser');
  await failed.settle();
  expect(failed.calls.chosen).toEqual(['browser']);
  expect(failed.calls.notes).toEqual(['WINDOW-FAILED']);
  expect(failed.calls.notices).toEqual([]);
  // Pages this window holds stay here.
  const held = pickView({held: 'here'});
  held.run('split');
  await held.settle();
  expect(held.calls).toMatchObject({open: 0, chosen: ['split']});
});

test('a project profile opens once, and a removed profile asks for a new choice before opening', async () => {
  let opened = 0;
  const bound = pickView({openBoundProfile: async () => {opened++; return true;}});
  bound.run('browser');
  bound.run('browser');
  await bound.settle();
  expect(opened).toBe(1);
  expect(bound.calls).toMatchObject({open: 0, chosen: [], notes: []});

  const removed = pickView({openBoundProfile: async () => {throw Error('프로필을 다시 선택해 주세요.');}});
  removed.run('browser');
  await removed.settle();
  expect(removed.calls).toMatchObject({open: 0, chosen: [], notes: ['프로필을 다시 선택해 주세요.']});
});

test('the setting row, the hub settings and the Workroom wiring', () => {
  // 앱 설정 since 2026-11-13 (this Mac's preference, not the OPS profile's).
  expect(read('src/AppearanceSettings.tsx')).toContain('<WorkroomBrowserPlacementSetting buttonClass={select}/>');
  expect(read('src/ControlProfilePanel.tsx')).not.toContain('<WorkroomBrowserPlacementSetting');
  const row = read('src/WorkroomBrowserPlacementSetting.tsx');
  expect(row).toContain('aria-label="브라우저 열기"');
  expect(row).toContain('writeWorkroomBrowserPlacement(');
  // Q7: the choice is a browser setting, so it left the page's 「⋯」 menu for the browser's own settings (the hub's 설정).
  const toolbar = read('src/WorkroomBrowserFrameToolbar.tsx');
  expect(toolbar).not.toContain('menuitemradio');
  expect(toolbar).not.toContain('workroom-browser-placement');
  expect(toolbar).toContain("'[role^=menuitem]:not(:disabled)'");
  for (const file of ['src/OwnedWorkroomBrowser.tsx', 'src/WorkroomBrowserFrame.tsx', 'src/BrowserHubPanel.tsx', 'src/AgentsToZBrowserApp.tsx', 'src/App.tsx']) expect(read(file)).not.toContain('placementMenu');
  const hub = read('src/BrowserHubPanel.tsx');
  const settings = hub.slice(hub.indexOf('id="browser-hub-settings-panel"'), hub.indexOf('</div>', hub.indexOf('id="browser-hub-settings-panel"')));
  expect(settings).toContain('<BrowserHubPlacementField lang={lang}/>');
  expect(hub).toMatch(/data-testid="browser-hub-placement-select" value=\{current\} onChange=/);
  expect(hub).toContain('writeWorkroomBrowserPlacement(value as WorkroomBrowserPlacement)');
  expect(hub).toContain('{ui.saveFailed}');
  // Only the main window's Workroom (its session directory, which renders every session `popout`) opens a session's own
  // window; the phone, a pop-out and another Mac's Workroom never do.
  const panel = read('src/AiTerminalPanel.tsx');
  expect(panel).toContain("...(!remote&&mainWindow&&isTauri()?{onOpenInWindow:");
  expect(read('src/WorkroomSessionDirectory.tsx')).toContain(' popout mainWindow ');
  for (const file of ['src/WorkroomPopoutApp.tsx', 'src/WorkroomDeviceSwitch.tsx', 'src/AgentsToZThreadsApp.tsx']) expect(read(file)).not.toContain('mainWindow');
  expect(panel).toContain("view:'browser'");
  // The phone never reads this Mac's setting.
  for (const file of ['src/remoteControlMobilePage.ts', 'src/RemoteControlPortal.tsx']) {
    let source = '';
    try { source = read(file); } catch { continue; }
    expect(source).not.toContain('workroomBrowserPlacement');
  }
  // The grant in a hand-off prompt goes into the one start only, never into storage, an address or a log.
  const start = read('src/browserWindowWorkroomStart.ts');
  expect(start).not.toMatch(/localStorage\.setItem|sessionStorage|console\./);
});
