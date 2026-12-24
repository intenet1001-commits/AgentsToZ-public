import { expect, test } from 'bun:test';
import { parseAgentsToZUseActionRequest } from '../src/agentstozUseControl';
import { MANAGED_SESSION_LIST_LIMIT, MANAGED_SESSION_NUMBER, selectManagedSessions, type ManagedSessionCandidate } from '../src/managedSessionDirectory';

const workroom: ManagedSessionCandidate = {
  targetId: 'worktree-dev', identity: 'conversation-original', title: null, agent: 'codex',
  route: { surface: 'workroom', sessionId: 'terminal-before-resume' },
};
const codex: ManagedSessionCandidate = {
  targetId: 'dev-main', identity: 'native-codex-id', title: 'DEV work', agent: 'codex',
  route: { surface: 'codex-app', threadId: 'native-codex-id' },
};
const paseo: ManagedSessionCandidate = {
  targetId: 'dev-main', identity: 'verified-paseo-route', title: 'DEV work', agent: 'claude',
  route: { surface: 'paseo', serverId: 'paseo-server', agentId: 'paseo-agent' },
};
const scope = { storeId: 'device-local-store', projectId: 'dev-main', targetIds: new Set(['dev-main', 'worktree-dev']) };

test('a device-scoped project resolves three distinct sessions even with the same title', () => {
  const foreign = { ...codex, targetId: 'unrelated-nested-project' };
  const rows = selectManagedSessions({ ...scope, candidates: [workroom, codex, paseo, foreign] }).sessions;
  expect(rows.map(row => row.route.surface)).toEqual(['workroom', 'codex-app', 'paseo']);
  expect(new Set(rows.map(row => row.sessionNumber)).size).toBe(3);
  for (const row of rows) {
    expect(row.sessionNumber).toMatch(MANAGED_SESSION_NUMBER);
    expect(selectManagedSessions({ ...scope, candidates: [paseo, codex, workroom], sessionNumber: row.sessionNumber }).sessions).toEqual([row]);
    expect(selectManagedSessions({ ...scope, storeId: 'other-device', candidates: [workroom, codex, paseo], sessionNumber: row.sessionNumber }).sessions).toEqual([]);
    expect(selectManagedSessions({ ...scope, projectId: 'another-registration', candidates: [workroom, codex, paseo], sessionNumber: row.sessionNumber }).sessions).toEqual([]);
  }
});

test('a resumed Workroom retains its number, rejects ambiguous active segments, and never selects another conversation', () => {
  const before = selectManagedSessions({ ...scope, candidates: [workroom] }).sessions[0]!;
  const resumed: ManagedSessionCandidate = { ...workroom, route: { surface: 'workroom', sessionId: 'terminal-after-resume' } };
  expect(selectManagedSessions({ ...scope, candidates: [resumed], sessionNumber: before.sessionNumber }).sessions)
    .toEqual([{ ...before, route: resumed.route }]);
  for (const candidates of [[workroom, resumed], [codex], []]) {
    expect(selectManagedSessions({ ...scope, candidates, sessionNumber: before.sessionNumber }).sessions).toEqual([]);
  }
});

test('exact native routes and external observations are listed before a full MCP inbox directory', () => {
  const mcpRows = Array.from({length: MANAGED_SESSION_LIST_LIMIT + 1}, (_, index): ManagedSessionCandidate => ({
    targetId: 'dev-main', identity: `mcp-${index}`, title: null, agent: 'mcp', route: {surface: 'mcp'},
  }));
  const observed: ManagedSessionCandidate = {
    targetId: 'dev-main', identity: 'claude-external', title: null, agent: 'claude',
    route: {surface: 'observed', application: 'Claude Desktop'},
  };
  const candidates = [...mcpRows, observed, codex, workroom];
  const result = selectManagedSessions({...scope, candidates});
  expect(result.truncated).toBe(true);
  expect(result.sessions.map(row => row.route.surface).slice(0, 4)).toEqual(['codex-app', 'workroom', 'observed', 'mcp']);
  const lastMcp = selectManagedSessions({...scope, candidates: [mcpRows.at(-1)!]}).sessions[0]!;
  expect(selectManagedSessions({...scope, candidates, sessionNumber: lastMcp.sessionNumber}).sessions).toEqual([lastMcp]);
});

test('the host contract requires a device-local project or OPS and accepts only the managed session number as a filter', () => {
  const sessionNumber = selectManagedSessions({ ...scope, candidates: [codex] }).sessions[0]!.sessionNumber;
  const base = { action: 'managed-sessions', controllerPortId: 'controller' };
  expect(parseAgentsToZUseActionRequest({ ...base, portId: scope.projectId, managedSessionNumber: sessionNumber }))
    .toMatchObject({ portId: scope.projectId, managedSessionNumber: sessionNumber });
  expect(parseAgentsToZUseActionRequest({ ...base, target: 'ops' })).toMatchObject({ target: 'ops', portId: null });
  for (const fields of [{}, { portId: scope.projectId, target: 'ops' }, { portId: scope.projectId, managedSessionNumber: codex.identity },
    { portId: scope.projectId, memoryId: 'shared-memory' }]) {
    expect(() => parseAgentsToZUseActionRequest({ ...base, ...fields })).toThrow();
  }
});
