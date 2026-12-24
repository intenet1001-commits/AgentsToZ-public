import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import type {WorkroomActivityView} from '../src/workroomActivityProtocol';
import {attentionSessions, nextAttentionSession, projectActivityByRoot, projectActivityWindowTitle, targetInventoryDue, unknownActivityTargets, workroomAttentionCounts} from '../src/projectActivityModel';
import type {WorkroomProjectReference} from '../src/workroomProjects';
import {DOCK_REOPEN_EVENT, dockReopenAttentionSession, listenDockReopen, readDockReopenAttention} from '../src/dockReopenAttention';

const view = (sessionId: string, targetId: string, state: WorkroomActivityView['state'], since: number, extra: Partial<WorkroomActivityView> = {}): WorkroomActivityView =>
  ({sessionId, targetId, agent: 'codex', state, since, turn: 1, source: 'screen', exact: true, lastOutputAt: since, ...extra} as WorkroomActivityView);
const projects = new Map<string, WorkroomProjectReference>([
  ['proj-aaaaaaaa', {targetId: 'proj-aaaaaaaa', label: 'Alpha', projectTargetId: 'proj-aaaaaaaa', scope: 'main'}],
  ['wt-registered', {targetId: 'wt-registered', label: 'Alpha · fix', projectTargetId: 'proj-aaaaaaaa', scope: 'worktree'}],
  ['rwt_0123', {targetId: 'rwt_0123', label: 'Alpha · az/1205', projectTargetId: 'proj-aaaaaaaa', scope: 'worktree'}],
  ['proj-bbbbbbbb', {targetId: 'proj-bbbbbbbb', label: 'Beta', projectTargetId: 'proj-bbbbbbbb', scope: 'main'}],
]);

test('sessions go under their main project, in look-at order, ended ones left out', () => {
  const views = [
    view('s-work', 'proj-aaaaaaaa', 'working', 300),
    view('s-ask-late', 'rwt_0123', 'needs-answer', 500),
    view('s-done', 'wt-registered', 'turn-finished', 200),
    view('s-ask-early', 'proj-aaaaaaaa', 'needs-answer', 100),
    view('s-idle-new', 'proj-aaaaaaaa', 'idle', 900),
    view('s-idle-old', 'proj-aaaaaaaa', 'idle', 50),
    view('s-ended', 'proj-aaaaaaaa', 'exited', 999),
    view('s-beta', 'proj-bbbbbbbb', 'working', 10),
    view('s-unknown', 'rwt_ffff', 'needs-answer', 1),
  ];
  const byRoot = projectActivityByRoot(views, projects);
  expect(byRoot.get('proj-aaaaaaaa')!.map(chip => chip.sessionId)).toEqual(['s-ask-early', 's-ask-late', 's-done', 's-work', 's-idle-new', 's-idle-old']);
  // An unregistered worktree's inventory label is already 「<project> · <branch>」: the chip names the branch once.
  expect(byRoot.get('proj-aaaaaaaa')!.find(chip => chip.sessionId === 's-ask-late')!.worktree).toBe('az/1205');
  expect(byRoot.get('proj-aaaaaaaa')!.find(chip => chip.sessionId === 's-done')!.worktree).toBe('fix');
  expect(byRoot.get('proj-aaaaaaaa')!.find(chip => chip.sessionId === 's-work')!.worktree).toBeNull();
  expect(byRoot.get('proj-aaaaaaaa')![0]!.presentation.label).toBe('응답 필요');
  expect(byRoot.get('proj-bbbbbbbb')!.map(chip => chip.sessionId)).toEqual(['s-beta']);
  expect([...byRoot.keys()].sort()).toEqual(['proj-aaaaaaaa', 'proj-bbbbbbbb']);
  expect(unknownActivityTargets(views, projects)).toEqual(['rwt_ffff']);
});

// Review 2026-12-05: chips and window titles read 「alpha-app · alpha-app · az/…」 for an unregistered (`rwt_`) worktree.
test('the Workroom window title names the project once', () => {
  const root = projects.get('proj-aaaaaaaa'), title = (id: string) => projectActivityWindowTitle(root, projects.get(id));
  expect(title('rwt_0123')).toBe('Alpha · az/1205');
  expect(title('wt-registered')).toBe('Alpha · fix');
  expect(title('proj-aaaaaaaa')).toBe('Alpha');
  expect(projectActivityWindowTitle(undefined, projects.get('rwt_0123'))).toBe('Alpha · az/1205');
  expect(projectActivityWindowTitle(root, undefined)).toBe('');
  // A worktree label that does not start with the project's is kept whole; a bare 「<project> · 」 is not cut to nothing.
  expect(projectActivityWindowTitle(root, {targetId: 'wt-x', label: 'Other · b'})).toBe('Alpha · Other · b');
  expect(projectActivityWindowTitle(root, {targetId: 'wt-y', label: 'Alpha · '})).toBe('Alpha · Alpha · ');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain('return openActivitySession(view, projectActivityWindowTitle(root, target));');
});

test('the target inventory is read again only for a target not asked about within a minute', () => {
  const asked = new Map<string, number>();
  expect(targetInventoryDue([], asked, 0)).toBe(false);
  expect(targetInventoryDue(['rwt_a'], asked, 1_000)).toBe(true);
  expect(targetInventoryDue(['rwt_a'], asked, 30_000)).toBe(false);
  expect(targetInventoryDue(['rwt_a', 'rwt_b'], asked, 31_000)).toBe(true);
  expect(targetInventoryDue(['rwt_a', 'rwt_b'], asked, 60_999)).toBe(false);
  expect(targetInventoryDue(['rwt_a'], asked, 91_000)).toBe(true);
});

test('⌘J and 「응답 필요 N」: questions only, longest wait first, round robin', () => {
  const views = [view('a', 'proj-aaaaaaaa', 'needs-answer', 30), view('b', 'proj-bbbbbbbb', 'turn-finished', 1),
    view('c', 'rwt_ffff', 'needs-answer', 10), view('d', 'proj-aaaaaaaa', 'working', 2)];
  expect(attentionSessions(views).map(item => item.sessionId)).toEqual(['c', 'a']);
  expect(nextAttentionSession(views)?.sessionId).toBe('c');
  expect(nextAttentionSession(views, 'c')?.sessionId).toBe('a');
  expect(nextAttentionSession(views, 'a')?.sessionId).toBe('c');
  expect(nextAttentionSession(views, 'gone')?.sessionId).toBe('c');
  expect(nextAttentionSession([view('d', 'x', 'working', 1)])).toBeNull();
  expect(workroomAttentionCounts(views)).toEqual({waiting: 2, total: 3});
});

test('the activity line reads the existing long-poll and opens a verified running session (source shape)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain('projectActivityByRoot(workroomActivity.sessions.values(), activityProjects)');
  expect(app).toContain("item.id === view.sessionId && item.targetId === view.targetId && item.state === 'running'");
  // The window opens with this window's permission mode, so an open window for the session is focused, not duplicated.
  expect(app).toContain('await openWorkroomPopout({sessionId: session.id, targetId: session.targetId, agent: session.agent, bypassPermissions}, workroomPopoutTitle(label, session.agent));');
  const model = readFileSync(new URL('../src/projectActivityModel.ts', import.meta.url), 'utf8');
  expect(model).not.toMatch(/setInterval|setTimeout|fetch\(/);
});

test('⌘J in the main window: KeyJ with ⌘ only, not under another modal, one session per press (source shape)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain("if (event.code !== 'KeyJ' || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;");
  expect(app).toContain("if (document.querySelector('dialog[open], [aria-modal=\"true\"]')) return;");
  expect(app).toContain('data-testid="workroom-attention-jump"');
  // The button sits after the tab list, not inside it (role=tablist holds tabs only).
  const tablistEnd = app.indexOf("<span className=\"workspace-nav-label\">{t(lang, 'tabWhatISaid')}</span>");
  expect(app.indexOf('data-testid="workroom-attention-jump"')).toBeGreaterThan(app.indexOf('</div>', tablistEnd));
});

// Review 2026-12-05: the button's name did not contain its visible 「응답 필요 N」, said 'longest wait' for a round robin, and
// showed ⌘J (and aria-keyshortcuts) on Windows, where the key is not bound.
test('「응답 필요 N」 is named by its text, says it goes in turn, and names ⌘J only where it is bound (source shape)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('data-testid="workroom-attention-jump"'), button = app.slice(start, app.indexOf('</button>', start));
  expect(button).not.toContain('aria-label');
  expect(button).toContain("aria-keyshortcuts={attentionJumpMac ? 'Meta+J' : undefined}");
  expect(button).toContain("{attentionJumpMac ? <kbd aria-hidden=\"true\">⌘J</kbd> : null}");
  expect(button).toContain('가장 오래 기다린 것부터 차례로');
  expect(app).toContain('if (!attentionJumpMac) return;');
});

// Review 2026-12-05: sessions past four were behind a tooltip only.
test('「외 N」 is a button named with its text that shows the rest, reset per project (source shape)', () => {
  const line = readFileSync(new URL('../src/ProjectActivityLine.tsx', import.meta.url), 'utf8');
  expect(line).toContain('aria-label={`외 ${more} · 나머지 작업 세션 보기`}');
  expect(line).toMatch(/<button type="button" className="project-activity-more"[^>]*onClick=\{\(\) => setAll\(true\)\}>외 \{more\}<\/button>/);
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain('<ProjectActivityLine key={sel.id} chips={projectActivity.get(sel.id)}');
});

// Desk review 3921 ⑦a: with one session waiting, a Dock click landed on the project list (two steps), not on that session.
test('a Dock click goes to the waiting session only when exactly one waits', () => {
  const ask = view('session-ask-1', 'proj-aaaaaaaa', 'needs-answer', 40);
  expect(dockReopenAttentionSession([view('session-work-1', 'proj-aaaaaaaa', 'working', 1), ask,
    view('session-done-1', 'proj-bbbbbbbb', 'turn-finished', 2), view('session-idle-1', 'proj-bbbbbbbb', 'idle', 3)])).toBe(ask);
  expect(dockReopenAttentionSession([view('session-work-1', 'proj-aaaaaaaa', 'working', 1)])).toBeNull();
  expect(dockReopenAttentionSession([])).toBeNull();
  // Two waiting: the main list stays (「응답 필요 2」 and ⌘J go through them in turn).
  expect(dockReopenAttentionSession([ask, view('session-ask-2', 'proj-bbbbbbbb', 'needs-answer', 10)])).toBeNull();
  // A finished turn (완료) is shown on the project line, never jumped to.
  expect(dockReopenAttentionSession([view('session-done-1', 'proj-bbbbbbbb', 'turn-finished', 2)])).toBeNull();
});

test('the Dock reads one fresh snapshot, and an answer it cannot read opens nothing', async () => {
  const page = (sessions: unknown[]) => ({activity: {bootId: '00000000-0000-0000-0000-000000000000', cursor: 3, reset: true, sessions, events: []}});
  const ask = view('session-ask-1', 'proj-aaaaaaaa', 'needs-answer', 40);
  const bodies: unknown[] = [];
  expect(await readDockReopenAttention(async body => { bodies.push(body); return page([ask, view('session-work-1', 'proj-aaaaaaaa', 'working', 1)]); })).toEqual(ask);
  // Not the window's paused long-poll: no cursor, no hold.
  expect(bodies).toEqual([{operation: 'activity', waitMs: 0}]);
  expect(await readDockReopenAttention(async () => { throw new Error('offline'); })).toBeNull();
  expect(await readDockReopenAttention(async () => ({activity: {sessions: 'x'}}))).toBeNull();
  expect(await readDockReopenAttention(async () => page([ask, {...ask, sessionId: 'session-ask-2'}]))).toBeNull();
  expect(await readDockReopenAttention(async () => page([view('session-done-1', 'proj-bbbbbbbb', 'turn-finished', 2)]))).toBeNull();
  // Off the Mac app there is no Dock: the listener hears nothing and cleans up.
  let heard = 0;
  const stop = listenDockReopen(() => { heard++; });
  stop();
  expect(heard).toBe(0);
  expect(DOCK_REOPEN_EVENT).toBe('agentstoz-main:dock-reopen');
});

test('a Dock click runs the ⌘J tail on a fresh read, under the ⌘J modal guard (source shape)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  // One tail for a chip-less jump: ⌘J and 「응답 필요 N」 pick the next one, the Dock the only one.
  expect(app).toContain('const openAttentionView = (view: WorkroomActivityView) => {');
  expect(app).toContain('void openAttentionView(next);');
  const start = app.indexOf('useEffect(() => listenDockReopen(');
  expect(start).toBeGreaterThan(-1);
  const handler = app.slice(start, app.indexOf('}), []);', start));
  expect(handler).toContain("if (document.querySelector('dialog[open], [aria-modal=\"true\"]')) return;");
  expect(handler).toContain('const view = await readDockReopenAttention(body => terminalLocalRequest(AI_TERMINAL_PREFIX, body));');
  expect(handler).toContain('await openAttentionViewRef.current(view);');
  // Not the window's own snapshot, which stops while the page is hidden.
  expect(handler).not.toContain('workroomActivity');
  // One Dock jump at a time: a second click while the first is still opening does nothing.
  expect(handler).toContain('if (dockReopenBusyRef.current) return;');
});
