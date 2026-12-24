import {expect, test} from 'bun:test';
import {agentsToZUseActionNeedsWorkroomCaller} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {CONTROL_PROFILE_CONTROLLER} from '../src/controlProfileContract';
import type {OrcaJson, SessionResolveDeps} from '../src/sessionCard';
import {readCallerPlace, runSessionCardTool, sessionCardCallerPlace} from '../src/sessionCardMcp';

const LIVE = 'term_983627d3-8cd0-455a-9ab7-b4826fe3c206', ORCA_SESSION = '0927a704-8189-4928-8c66-32057c6cc2fe';
const PANE = '9bb17bb7-fde9-443c-bf9d-d6f8100772c1:4956465f-d5dd-488a-9232-0a9ca0f91a13';
const WORKROOM = 'wr_0123456789abcdef';

/** A fake Orca with one live Codex terminal; every call is recorded. */
function fakeOrca(calls: string[][]): NonNullable<SessionResolveDeps['orca']> {
  return async (args): Promise<OrcaJson> => {
    calls.push(args);
    const key = args.slice(0, 2).join(' ');
    if (key === 'terminal show' && args[3] === LIVE) return {ok: true, result: {terminal: {handle: LIVE, connected: true, writable: true, agentIdentity: 'codex',
      tabId: PANE.split(':')[0], leafId: PANE.split(':')[1], title: 'codex'}}};
    if (key === 'agent list') return {ok: true, result: {agents: [{orcaSessionId: ORCA_SESSION, kind: 'terminal', agent: 'codex', state: 'working', paneKey: PANE}]}};
    if (key === 'terminal list') return {ok: true, result: {terminals: [{handle: LIVE, tabId: PANE.split(':')[0], leafId: PANE.split(':')[1]}]}};
    return {ok: false, errorCode: 'not_found'};
  };
}

test('the host answers only a terminal handle or a Workroom ID, never what it read to find them', () => {
  expect(sessionCardCallerPlace({kind: 'orca-terminal', terminal: LIVE, agent: 'codex', title: 'secret title'})).toEqual({terminal: LIVE});
  expect(sessionCardCallerPlace({kind: 'workroom', sessionId: WORKROOM})).toEqual({workroomId: WORKROOM});
  expect(sessionCardCallerPlace(null)).toEqual({});
  // Read back strictly: malformed values and any extra field are dropped.
  expect(readCallerPlace({terminal: LIVE, env: 'OPENAI_API_KEY=sk-x', workroomId: 'bad id!'})).toEqual({terminal: LIVE});
  expect(readCallerPlace({terminal: 'term_nope'})).toEqual({});
  expect(readCallerPlace('term_x')).toEqual({});
});

test('session-card-caller is a bare local action that sends the caller processes', () => {
  expect(parseAgentsToZUseActionRequest({action: 'session-card-caller', controllerPortId: CONTROL_PROFILE_CONTROLLER})).toMatchObject({action: 'session-card-caller'});
  expect(() => parseAgentsToZUseActionRequest({action: 'session-card-caller', controllerPortId: CONTROL_PROFILE_CONTROLLER, env: 'x'})).toThrow();
  expect(agentsToZUseActionNeedsWorkroomCaller('session-card-caller')).toBe(true);
});

test('Codex hides its environment: self asks the host for its terminal and resolves it through Orca', async () => {
  const calls: string[][] = [];
  let asked = 0;
  // Codex passes no ORCA_* or CODEX_THREAD_ID to its tool servers.
  const result = await runSessionCardTool({operation: 'self'}, {env: {HOME: '/Users/me'}, cwd: '/', host: null, withNumber: false, orca: fakeOrca(calls),
    callerPlace: async () => { asked++; return {terminal: LIVE, environment: 'OPENAI_API_KEY=sk-secret'}; }});
  expect(asked).toBe(1);
  expect(String(result.cardText)).toContain(LIVE);
  expect(String(result.cardText)).toContain(`orca_session_id:${ORCA_SESSION}`);
  expect(result.card).toMatchObject({identity: {agent: 'codex', orca: {terminal: LIVE, paneKey: PANE}}});
  expect(JSON.stringify(result)).not.toContain('sk-secret');
  expect(JSON.stringify(result)).not.toContain('OPENAI_API_KEY');
});

test('its own variables win: the host is not asked when the terminal is in the environment', async () => {
  let asked = 0;
  const result = await runSessionCardTool({operation: 'self'}, {env: {ORCA_TERMINAL_HANDLE: LIVE, CODEX_THREAD_ID: '019b2c3d-aaaa-7bbb-8ccc-0123456789ab'}, cwd: '/', host: null,
    withNumber: false, orca: fakeOrca([]), callerPlace: async () => { asked++; return {terminal: 'term_00000000-0000-4000-8000-000000000000'}; }});
  expect(asked).toBe(0);
  expect(String(result.cardText)).toContain(LIVE);
});

test('a Workroom caller gets its Workroom ID; a host that refuses or is old leaves the card as it was', async () => {
  const workroom = await runSessionCardTool({operation: 'self'}, {env: {}, cwd: '/', host: null, withNumber: false, orca: null, callerPlace: async () => ({workroomId: WORKROOM})});
  expect(String(workroom.cardText)).toContain(`워크룸 세션 ${WORKROOM}`);
  const refused = await runSessionCardTool({operation: 'self'}, {env: {}, cwd: '/', host: null, withNumber: false, orca: null,
    callerPlace: async () => { throw new Error('AGENTSTOZ_USE_ACTION_NOT_ALLOWED'); }});
  expect(refused).toMatchObject({success: true, card: {identity: {orca: null, workroomId: null}}});
});
