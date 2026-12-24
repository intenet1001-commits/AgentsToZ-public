// terminal-activity-v1 (2026-11-30): the phone's read-only snapshot of its own Mac's Workroom states.
import {describe, expect, test} from 'bun:test';
import {AI_TERMINAL_ACTIVITY_FEATURE, normalizeAiTerminalRequest, normalizeAiTerminalResponse} from '../src/aiTerminalProtocol';
import {createMobileWorkspaceGateway, REMOTE_ACTIVITY_COMMUNITY_REFUSAL} from '../src/mobileWorkspaceGateway';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS} from '../src/agentDialogueControl';

const row = (sessionId: string, state = 'needs-answer') => ({sessionId, state, since: 1_764_000_000_000, exact: true});

describe('terminal-activity-v1 wire', () => {
  test('the request is a snapshot only', () => {
    expect(normalizeAiTerminalRequest({operation: 'activity', requestId: 'request-0001', waitMs: 0}).operation).toBe('activity');
    for (const bad of [{waitMs: 1}, {waitMs: 25_000}, {}, {waitMs: 0, sessionId: 'session-0001'}, {waitMs: 0, after: {bootId: crypto.randomUUID(), seq: 1}}])
      expect(() => normalizeAiTerminalRequest({operation: 'activity', requestId: 'request-0001', ...bad})).toThrow();
    expect(() => normalizeAiTerminalRequest({operation: 'seen', requestId: 'request-0001', sessionId: 'session-0001'})).toThrow();
  });

  test('the answer carries `activity` alone; no other answer may carry it', () => {
    const answer = {activity: [row('session-0001'), row('session-0002', 'some-new-state')]};
    // An unknown state passes the checker: the phone shows it as 「실행 중」.
    expect(normalizeAiTerminalResponse(answer)).toEqual(answer);
    expect(normalizeAiTerminalResponse({activity: []})).toEqual({activity: []});
    const fails = [
      {activity: [row('session-0001')], sessions: []},
      {sessions: [], features: [AI_TERMINAL_ACTIVITY_FEATURE], activity: []},
      {submissions: [], activity: []},
      {activity: [{...row('session-0001'), targetId: 'target-0001'}]},
      {activity: [{...row('session-0001'), since: -1}]},
      {activity: [{...row('session-0001'), exact: 'yes'}]},
      {activity: [{...row('session-0001'), state: 'Needs Answer'}]},
      {activity: [row('session-0001'), row('session-0001')]},
      {activity: Array.from({length: 25}, (_, i) => row(`session-${String(i).padStart(4, '0')}`))},
      {activity: {}},
    ];
    for (const value of fails) expect(() => normalizeAiTerminalResponse(value)).toThrow();
  });

  test('the terminal list holds the feature as its 4th and last slot', () => {
    const four = ['terminal-submission-v1', 'terminal-start-submission-v1', 'terminal-submission-recent-v1', AI_TERMINAL_ACTIVITY_FEATURE];
    expect(normalizeAiTerminalResponse({sessions: [], features: four}).features).toEqual(four);
    expect(() => normalizeAiTerminalResponse({sessions: [], features: [...four, 'terminal-fifth-v1']})).toThrow();
  });

  test('a background, read-only probe on the relay queue', () => {
    const request = {operation: 'activity', requestId: 'request-0001', waitMs: 0} as const;
    expect(isBackgroundTerminalRequest(request)).toBe(true);
    expect(readOnlyTerminalProbe(request)).toBe(true);
  });

  test('community stays neutral: never forwarded, never executed by a receiving Mac', async () => {
    expect(AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS as readonly string[]).not.toContain('activity');
    let forwarded = 0, terminal = 0;
    const gateway = createMobileWorkspaceGateway({
      terminal: async () => { terminal++; return {activity: []}; }, active: () => true, resolve: async () => [],
      consent: async () => ({targetIds: new Set(['ops-0001']), isActive: () => true}),
      perform: async () => { throw Error('not a project action'); },
      forward: async () => { forwarded++; return {activity: []}; }, opsRuntimeTargetId: () => 'ops-0001',
    } as any);
    const request = {operation: 'activity', requestId: 'request-0001', waitMs: 0} as const;
    await expect(gateway(request, [], 'internet:phone', () => true, 'community:endpoint-0001')).rejects.toThrow(REMOTE_ACTIVITY_COMMUNITY_REFUSAL);
    expect(forwarded).toBe(0);
    // The phone's own Mac answers it through the terminal gateway.
    await expect(gateway(request, [], 'internet:phone')).resolves.toEqual({activity: []});
    expect(terminal).toBe(1);
  });
});
