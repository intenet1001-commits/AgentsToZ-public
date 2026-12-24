import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import type {WorkroomActivityView} from '../src/workroomActivityProtocol';
import {MAC_NOTICE_OPEN_EVENT, listenMacNoticeOpen, macNoticeSessionId, readMacNoticeSession} from '../src/macNoticeOpen';

// Desk review 3921 ⑦: a click on the Mac app's 「답이 필요합니다」 notification opens that session's Workroom, the way 「응답 필요 1」 does.
const view = (sessionId: string, targetId: string, state: WorkroomActivityView['state'], since: number): WorkroomActivityView =>
  ({sessionId, targetId, agent: 'claude', state, since, turn: 1, source: 'screen', exact: true, lastOutputAt: null} as WorkroomActivityView);
const page = (sessions: unknown[]) => ({activity: {bootId: '00000000-0000-0000-0000-000000000000', cursor: 3, reset: true, sessions, events: []}});

test('the click names one session; only a Workroom session id is taken from Rust', () => {
  expect(MAC_NOTICE_OPEN_EVENT).toBe('agentstoz-main:attention-open');
  expect(macNoticeSessionId('session-ask-1')).toBe('session-ask-1');
  expect(macNoticeSessionId('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0')).toBe('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0');
  for (const bad of [null, undefined, 7, {sessionId: 'session-ask-1'}, 'short', 'a b c d e f g', 'x'.repeat(161), 'session/../1']) expect(macNoticeSessionId(bad)).toBeNull();
});

test('a click reads one fresh snapshot and opens that session in whatever state; an unknown or unreadable one opens nothing', async () => {
  const ask = view('session-ask-1', 'proj-aaaaaaaa', 'needs-answer', 40), work = view('session-work-1', 'proj-bbbbbbbb', 'working', 41);
  const bodies: unknown[] = [];
  expect(await readMacNoticeSession(async body => { bodies.push(body); return page([ask, work]); }, 'session-ask-1')).toEqual(ask);
  // Not the window's paused long-poll: no cursor, no hold.
  expect(bodies).toEqual([{operation: 'activity', waitMs: 0}]);
  // Answered meanwhile (from the phone): the person still asked for that session, so it opens.
  expect(await readMacNoticeSession(async () => page([ask, work]), 'session-work-1')).toEqual(work);
  expect(await readMacNoticeSession(async () => page([ask]), 'session-gone-1')).toBeNull();
  expect(await readMacNoticeSession(async () => { throw new Error('offline'); }, 'session-ask-1')).toBeNull();
  expect(await readMacNoticeSession(async () => ({activity: {sessions: 'x'}}), 'session-ask-1')).toBeNull();
  // Off the Mac app there is no notification: the listener hears nothing and cleans up.
  let heard = 0;
  const stop = listenMacNoticeOpen(() => { heard++; });
  stop();
  expect(heard).toBe(0);
});

test('a click runs the 「응답 필요 1」 tail on a fresh read and says when the session is gone (source shape)', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('useEffect(() => listenMacNoticeOpen(');
  expect(start).toBeGreaterThan(-1);
  const handler = app.slice(start, app.indexOf('}), []);', start));
  expect(handler).toContain('const view = await readMacNoticeSession(body => terminalLocalRequest(AI_TERMINAL_PREFIX, body), sessionId);');
  expect(handler).toContain('await openAttentionViewRef.current(view);');
  expect(handler).toContain("showToastRef.current?.('그 작업 세션은 이미 끝났거나 이 Mac에서 찾지 못했습니다.', 'warning');");
  // Not the window's own snapshot, which stops while the page is hidden; one click at a time.
  expect(handler).not.toContain('workroomActivity');
  expect(handler).toContain('if (macNoticeBusyRef.current) return;');
});
