import {describe, expect, test} from 'bun:test';
import {DEVICE_REACH_ACTIONS, DEVICE_REACH_GRANTS, OWNER_APPROVAL_MCP_TOOLS, classifyDeviceReach, delegationCanGrant,
  type DeviceReachGrant} from '../src/deviceReachPolicy';
import {OPS_CEO_WORKER_EXTRA_TOOLS, OPS_QUESTION_WORKER_TOOLS, OPS_WORKER_PREAPPROVED_TOOLS, TEAM_MEMBER_PREAPPROVED_TOOLS} from '../src/opsWorkerToolApproval';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {OPS_WORKER_BYPASS_TARGET_MESSAGE, workroomInputAllowedFrom} from '../src/workroomAiBypassSetting';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// The governance design's table (docs/plans/cross-device-governance-2026-12-11.md, section 2) as code. A change here is a
// change of policy: update the design and docs/claude/community.md with it.
const GOLDEN: Record<string, [row: string, route: 'direct' | 'ops' | 'owner-approval', grant: DeviceReachGrant | null]> = {
  'status-read': ['A', 'direct', 'view'],
  'interpretive-question': ['B', 'ops', null],
  'named-project-task': ['C', 'direct', 'start'],
  'ambiguous-task': ['D', 'ops', null],
  'own-task-follow-up': ['E', 'direct', null],
  'other-session-instruction': ['E', 'direct', 'instruct'],
  'branch-work': ['F', 'direct', 'branch-work'],
  'tester-shard': ['G', 'direct', null],
  'note': ['H', 'direct', null],
  'screen-control': ['I', 'owner-approval', null],
  'create-project': ['J', 'owner-approval', null],
  'merge-to-main': ['J', 'owner-approval', null],
  'push': ['J', 'owner-approval', null],
  'deploy': ['J', 'owner-approval', null],
  'delete': ['J', 'owner-approval', null],
  'account-change': ['J', 'owner-approval', null],
  'operating-memory-change': ['J', 'owner-approval', null],
  'redelegate': ['J', 'owner-approval', null],
  'leave-community': ['J', 'owner-approval', null],
};
const ALL_GRANTS = new Set<DeviceReachGrant>(DEVICE_REACH_GRANTS);
function* everyContext() {
  for (let mask = 0; mask < 1 << DEVICE_REACH_GRANTS.length; mask++) {
    const grants = DEVICE_REACH_GRANTS.filter((_, index) => mask & (1 << index));
    for (const frozen of [false, true]) for (const privateProject of [false, true]) yield {grants, frozen, privateProject};
  }
}

describe('device reach policy', () => {
  test('the table matches the golden rows exactly', () => {
    expect(Object.keys(DEVICE_REACH_ACTIONS).sort()).toEqual(Object.keys(GOLDEN).sort());
    for (const [action, [row, route, grant]] of Object.entries(GOLDEN)) {
      const rule = DEVICE_REACH_ACTIONS[action as keyof typeof DEVICE_REACH_ACTIONS] as {row: string; route: string; grant?: string};
      expect({action, row: rule.row, route: rule.route, grant: rule.grant ?? null}).toEqual({action, row, route, grant});
      // With every grant and no freeze, each action takes its table route.
      expect(classifyDeviceReach(action, {grants: ALL_GRANTS}).route).toBe(route);
    }
  });

  test('an owner-approval action can never be granted by delegation, in any context', () => {
    const ownerOnly = Object.entries(GOLDEN).filter(([, [, route]]) => route === 'owner-approval').map(([action]) => action);
    expect(ownerOnly.length).toBe(10);
    for (const action of ownerOnly) {
      expect(delegationCanGrant(action)).toBe(false);
      for (const context of everyContext()) expect(classifyDeviceReach(action, context)).toEqual({route: 'owner-approval', row: GOLDEN[action]![0], reason: 'owner-only'});
    }
    for (const action of Object.keys(GOLDEN).filter(action => !ownerOnly.includes(action))) {
      expect(delegationCanGrant(action)).toBe(true);
      // ...and nothing else ever reaches owner-approval: the routes never cross in either direction.
      for (const context of everyContext()) expect(classifyDeviceReach(action, context).route).not.toBe('owner-approval');
    }
  });

  test('an unknown kind fails closed', () => {
    for (const action of ['', 'merge', 'toString', '__proto__', 'constructor', 'Status-Read'])
      expect(classifyDeviceReach(action, {grants: ALL_GRANTS})).toEqual({route: 'owner-approval', row: '?', reason: 'unknown-kind'});
    expect(delegationCanGrant('__proto__')).toBe(false);
  });

  test('a missing grant, a private project or a freeze turns a direct action to OPS, never further', () => {
    expect(classifyDeviceReach('status-read', {grants: ['view']})).toEqual({route: 'direct', row: 'A', reason: 'table'});
    expect(classifyDeviceReach('status-read', {})).toEqual({route: 'ops', row: 'A', reason: 'no-grant'});
    expect(classifyDeviceReach('status-read', {grants: ['view'], privateProject: true})).toEqual({route: 'ops', row: 'A', reason: 'private'});
    expect(classifyDeviceReach('named-project-task', {grants: ['view']})).toEqual({route: 'ops', row: 'C', reason: 'no-grant'});
    expect(classifyDeviceReach('named-project-task', {grants: ['start']}).route).toBe('direct');
    expect(classifyDeviceReach('other-session-instruction', {grants: ['view', 'start']}).route).toBe('ops');
    expect(classifyDeviceReach('own-task-follow-up', {}).route).toBe('direct');
    expect(classifyDeviceReach('own-task-follow-up', {frozen: true})).toEqual({route: 'ops', row: 'E', reason: 'frozen'});
    expect(classifyDeviceReach('tester-shard', {frozen: true}).route).toBe('ops');
    expect(classifyDeviceReach('interpretive-question', {grants: ALL_GRANTS}).route).toBe('ops');
  });

  test('no pre-approved worker tool list carries an owner-approval tool', () => {
    const names = new Set(AGENTSTOZ_USE_MCP_TOOLS.map(tool => tool.name));
    for (const [tool, action] of Object.entries(OWNER_APPROVAL_MCP_TOOLS)) {
      expect(names.has(tool)).toBe(true);
      expect(delegationCanGrant(action)).toBe(false);
    }
    for (const list of [OPS_WORKER_PREAPPROVED_TOOLS, OPS_CEO_WORKER_EXTRA_TOOLS, OPS_QUESTION_WORKER_TOOLS, TEAM_MEMBER_PREAPPROVED_TOOLS])
      for (const tool of list) expect(Object.hasOwn(OWNER_APPROVAL_MCP_TOOLS, tool)).toBe(false);
    // The one this step removed (design step 2): a remote-started OPS worker no longer creates a project without asking.
    expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes('agentstoz_use_create_project')).toBe(false);
  });

  // Review 2026-12-11: the pre-approved Workroom tools must not reach an owner-approval action indirectly. An OPS worker
  // (another device's task) typing into a session that runs without approvals would run anything there without asking.
  test('an OPS worker drives only Workroom sessions known to ask for approval', () => {
    expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes('agentstoz_use_send_workroom_instruction')).toBe(true);
    expect(workroomInputAllowedFrom({opsWorker: true}, false)).toBe(true);
    expect(workroomInputAllowedFrom({opsWorker: true}, true)).toBe(false);
    // A session whose mode is unknown is refused too (fail closed).
    expect(workroomInputAllowedFrom({opsWorker: true}, null)).toBe(false);
    // Every other caller keeps what it had.
    for (const bypass of [true, false, null]) {
      expect(workroomInputAllowedFrom(null, bypass)).toBe(true);
      expect(workroomInputAllowedFrom({opsWorker: false}, bypass)).toBe(true);
    }
    expect(OPS_WORKER_BYPASS_TARGET_MESSAGE).toContain('승인 없이 실행 중인 워크룸');
    // The sidecar applies it to instruction and keys, and to the session a reuse=true start would continue.
    const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
    expect(source).toContain('&& workroomInputAllowedFrom(reuseCaller, aiTerminalService.runsWithoutApproval(item.id))');
    expect(source).toContain('(request.action === "send-workroom-instruction" || request.action === "send-workroom-keys")\n            && !workroomInputAllowedFrom({opsWorker: await opsRequestHost.workerSession(caller.id)}, aiTerminalService.runsWithoutApproval(selected.id))');
  });
});
