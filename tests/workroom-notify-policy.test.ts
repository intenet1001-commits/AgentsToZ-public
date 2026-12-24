import {describe, expect, test} from 'bun:test';
import golden from './fixtures/workroom-notify-golden.json';
import {WORKROOM_NOTIFY_HEURISTIC_HOLD_MS, WORKROOM_NOTIFY_RATE_MS, initialWorkroomNotifyMemory, stepWorkroomNotify, workroomNotifyText, workroomResetClock, type WorkroomNotifyStep} from '../src/workroomNotifyPolicy';
import {workroomPushKind} from '../src/workroomPushHost';
import {workroomActivityPresentation, workroomActivityTitlePrefix} from '../src/workroomActivityView';

// One policy for Mac notifications and phone push; the golden table is the contract a Rust caller shares later.
describe('workroom notify policy (golden table)', () => {
  test('constants match the table', () => {
    expect(golden.rateMs).toBe(WORKROOM_NOTIFY_RATE_MS);
    expect(golden.heuristicHoldMs).toBe(WORKROOM_NOTIFY_HEURISTIC_HOLD_MS);
  });
  for (const golden_case of golden.cases) test(golden_case.name, () => {
    let memory = initialWorkroomNotifyMemory();
    for (const [index, {step, expect: expected}] of golden_case.steps.entries()) {
      const result = stepWorkroomNotify(memory, step as WorkroomNotifyStep);
      expect(result.notifications, `step ${index}`).toEqual(expected as any);
      // The memory round-trips through JSON (a Rust or persisted caller holds it as data).
      memory = JSON.parse(JSON.stringify(result.memory));
    }
  });
  test('wording never claims what the host has not proven', () => {
    expect(workroomNotifyText('turn-finished', false)).not.toContain('끝났');
    expect(workroomNotifyText('turn-finished', true)).toBe('작업이 끝났습니다');
    expect(workroomNotifyText('needs-answer', false)).toBe('답이 필요합니다');
    expect(workroomNotifyText('exited', true, 0)).toBe('종료됨(코드 0)');
  });

  // S06: a turn that ended on the CLI's error line. The reset clock is this Mac's local time (the golden table stays
  // time-zone free; these cases compute the expected clock with the same local Date fields).
  test('a usage limit names when it lifts: the same day as HH:MM, a later day as M/D HH:MM', () => {
    const now = new Date(2026, 11, 12, 20, 52).getTime();
    const today = new Date(2026, 11, 12, 23, 5).getTime(), later = new Date(2026, 11, 15, 9, 0).getTime();
    expect(workroomResetClock(today, now)).toBe('23:05');
    expect(workroomResetClock(later, now)).toBe('12/15 09:00');
    expect(workroomNotifyText('turn-finished', true, null, {kind: 'limit', resetsAt: today}, now)).toBe('사용량 한도 · 23:05 재개');
    expect(workroomNotifyText('turn-finished', true, null, {kind: 'limit', resetsAt: later}, now)).toBe('사용량 한도 · 12/15 09:00 재개');
    const step = stepWorkroomNotify(initialWorkroomNotifyMemory(), {type: 'event', now, event: {sessionId: 's', state: 'turn-finished', since: now, turn: 3, exact: true,
      reason: {kind: 'limit', text: "You've hit your weekly limit", resetsAt: today}}});
    expect(step.notifications).toEqual([{sessionId: 's', turn: 3, kind: 'turn-finished', exact: true, text: '사용량 한도 · 23:05 재개', at: now, reason: {kind: 'limit', resetsAt: today}}]);
    // The CLI's own words never reach a notification.
    expect(JSON.stringify(step)).not.toContain('weekly limit');
  });
  test('an error end is pushed as stopped, never as finished, and its row says why', () => {
    expect(workroomPushKind({kind: 'turn-finished', exact: true, reason: {kind: 'limit'}})).toBe('turn-stalled');
    expect(workroomPushKind({kind: 'turn-finished', exact: true})).toBe('turn-finished');
    const base = {sessionId: 'session-a', targetId: 'target-a', agent: 'claude', since: 1, turn: 1, source: 'transcript' as const, exact: true, lastOutputAt: null, state: 'turn-finished' as const};
    expect(workroomActivityPresentation('running', {...base, reason: {kind: 'auth', text: 'Please run /login'}})).toEqual({group: 'stopped', label: '로그인 필요', tone: 'stopped'});
    expect(workroomActivityPresentation('running', {...base, reason: {kind: 'transient', text: 'Overloaded'}}).label).toBe('일시 오류');
    expect(workroomActivityTitlePrefix({...base, reason: {kind: 'limit', text: 'limit'}})).toBe('◦ 사용량 한도 · ');
    expect(workroomActivityPresentation('running', base).label).toBe('완료');
  });
});
