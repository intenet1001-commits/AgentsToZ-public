import {describe, expect, test} from 'bun:test';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';
import {REMOTE_ACTIVITY_ACK_KEY, REMOTE_ACTIVITY_ACK_LIMIT, acknowledgeRemoteActivity, holdRowOrder, orderRemoteSessions, subscribeRemoteActivityAcks, readRemoteActivityAcks, remoteActivityHot,
  remoteActivityListStale, remoteActivityPresentation, remoteActivityRowName} from '../src/remoteWorkroomActivity';

const session = (id: string, state: 'running' | 'exited' = 'running', createdAt = '2026-11-30T00:00:00.000Z'): AiTerminalSummary =>
  ({id, targetId: 'target-0001', agent: 'codex', state, createdAt, exitCode: state === 'running' ? null : 0, cols: 80, rows: 24});
const entry = (sessionId: string, state: string, since = 1_000, exact = true) => ({sessionId, state, since, exact});
const memory = () => { const data = new Map<string, string>(); return {getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data}; };

describe('phone activity presentation', () => {
  test('desktop labels; an unknown or missing state reads 실행 중', () => {
    const s = session('session-0001');
    expect(remoteActivityPresentation(s, entry(s.id, 'needs-answer'), {}).label).toBe('응답 필요');
    expect(remoteActivityPresentation(s, entry(s.id, 'working'), {}).label).toBe('작업 중');
    expect(remoteActivityPresentation(s, entry(s.id, 'turn-finished'), {}).label).toBe('완료');
    expect(remoteActivityPresentation(s, entry(s.id, 'turn-finished', 1_000, false), {}).label).toBe('응답 멈춤');
    expect(remoteActivityPresentation(s, entry(s.id, 'idle'), {}).label).toBe('대기');
    expect(remoteActivityPresentation(s, entry(s.id, 'brand-new-state'), {}).label).toBe('실행 중');
    expect(remoteActivityPresentation(s, undefined, {}).label).toBe('실행 중');
    expect(remoteActivityPresentation(session('session-0002', 'exited'), entry('session-0002', 'working'), {}).label).toBe('종료');
  });

  test('a phone acknowledgment turns this finished turn into 대기, never a later turn or a question', () => {
    const s = session('session-0001');
    expect(remoteActivityPresentation(s, entry(s.id, 'turn-finished', 1_000), {[s.id]: 1_000}).label).toBe('대기');
    expect(remoteActivityPresentation(s, entry(s.id, 'turn-finished', 2_000), {[s.id]: 1_000}).label).toBe('완료');
    expect(remoteActivityPresentation(s, entry(s.id, 'needs-answer', 900), {[s.id]: 1_000}).label).toBe('응답 필요');
  });

  test('order: 응답 필요 → 작업 중 → 완료 → 응답 멈춤 → 대기 → 실행 중, newest change first in a group', () => {
    const ids = ['run', 'idle', 'stop', 'done', 'work', 'ask', 'ask-new'].map(id => `session-${id}`);
    const sessions = ids.map(id => session(id));
    const activity = new Map([
      ['session-idle', entry('session-idle', 'idle')], ['session-stop', entry('session-stop', 'turn-finished', 1_000, false)],
      ['session-done', entry('session-done', 'turn-finished')], ['session-work', entry('session-work', 'working')],
      ['session-ask', entry('session-ask', 'needs-answer', 1_000)], ['session-ask-new', entry('session-ask-new', 'needs-answer', 2_000)],
    ]);
    expect(orderRemoteSessions(sessions, activity, {}).map(s => s.id)).toEqual(
      ['session-ask-new', 'session-ask', 'session-work', 'session-done', 'session-stop', 'session-idle', 'session-run']);
  });

  test('hot only while a question waits or the AI works; the list is stale when the sessions differ', () => {
    expect(remoteActivityHot([entry('session-0001', 'idle'), entry('session-0002', 'turn-finished')])).toBe(false);
    expect(remoteActivityHot([entry('session-0001', 'working')])).toBe(true);
    expect(remoteActivityHot([entry('session-0001', 'needs-answer')])).toBe(true);
    expect(remoteActivityListStale(['session-0001'], [entry('session-0001', 'idle'), entry('session-0002', 'exited')])).toBe(false);
    expect(remoteActivityListStale(['session-0001'], [entry('session-0001', 'idle'), entry('session-0002', 'working')])).toBe(true);
    expect(remoteActivityListStale(['session-0001', 'session-0002'], [entry('session-0001', 'idle')])).toBe(true);
  });

  test('the row name says the state', () => {
    expect(remoteActivityRowName('Project A · codex', '응답 필요', '11월 30일 09:00')).toBe('Project A · codex, 응답 필요, 11월 30일 09:00 시작');
  });
});

describe('per-phone acknowledgment store', () => {
  test('per Mac, bounded, and unreadable storage reads as none', () => {
    const store = memory();
    acknowledgeRemoteActivity('host-a', 'session-0001', 1_000, store);
    expect(readRemoteActivityAcks('host-a', store)).toEqual({'session-0001': 1_000});
    expect(readRemoteActivityAcks('host-b', store)).toEqual({});
    for (let i = 0; i < REMOTE_ACTIVITY_ACK_LIMIT + 5; i++) acknowledgeRemoteActivity('host-a', `session-${String(i).padStart(4, '0')}-x`, i, store);
    expect(Object.keys(readRemoteActivityAcks('host-a', store))).toHaveLength(REMOTE_ACTIVITY_ACK_LIMIT);
    store.setItem(REMOTE_ACTIVITY_ACK_KEY, '{not json');
    expect(readRemoteActivityAcks('host-a', store)).toEqual({});
    const throwing = {getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('denied'); }};
    expect(readRemoteActivityAcks('host-a', throwing)).toEqual({});
    // The page still keeps the acknowledgment it just made.
    expect(acknowledgeRemoteActivity('host-a', 'session-0001', 5, throwing)).toEqual({'session-0001': 5});
    expect(acknowledgeRemoteActivity('host-a', 'session-0001', 5, null)).toEqual({'session-0001': 5});
  });
});

describe('one acknowledgment store for the whole page (review 2026-11-30)', () => {
  test('every surface hears an acknowledgment at once, also when storage refuses it', () => {
    const heard: [string, Record<string, number>][] = [];
    const off = subscribeRemoteActivityAcks((host, acks) => heard.push([host, {...acks}]));
    acknowledgeRemoteActivity('mac-a', 'session-0001', 1_000, memory());
    const refusing = {getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }};
    acknowledgeRemoteActivity('mac-a', 'session-0002', 2_000, refusing);
    off();
    acknowledgeRemoteActivity('mac-a', 'session-0003', 3_000, memory());
    expect(heard).toEqual([['mac-a', {'session-0001': 1_000}], ['mac-a', {'session-0002': 2_000}]]);
  });

  test('a listener that throws never keeps the others from hearing', () => {
    const heard: string[] = [];
    const offA = subscribeRemoteActivityAcks(() => { throw new Error('boom'); });
    const offB = subscribeRemoteActivityAcks(host => heard.push(host));
    acknowledgeRemoteActivity('mac-b', 'session-0001', 1_000, memory());
    offA(); offB();
    expect(heard).toEqual(['mac-b']);
  });
});

describe('rows held under a finger (review 2026-11-30)', () => {
  test('the shown order stays; rows that left drop out, new rows go last, fresh objects are used', () => {
    const a = session('session-000a'), b = session('session-000b'), c = session('session-000c');
    const reordered = [{...b, cols: 99}, a, c];
    const held = holdRowOrder(['session-000a', 'session-000b', 'session-gone'], reordered);
    expect(held.map(row => row.id)).toEqual(['session-000a', 'session-000b', 'session-000c']);
    expect(held[1]!.cols).toBe(99);
    expect(holdRowOrder([], reordered)).toEqual(reordered);
  });
});
