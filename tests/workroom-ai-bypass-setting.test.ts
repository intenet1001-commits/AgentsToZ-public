import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aiStartRunsWithoutApproval, createWorkroomAiBypassSetting, normalizeWorkroomAiBypassRequest, WORKROOM_AI_BYPASS_SETTING_FILE, workroomApprovalReadback} from '../src/workroomAiBypassSetting';

const folder = () => mkdtempSync(join(tmpdir(), 'ai-bypass-'));

test('the saved choice is off until the person turns it on, and a damaged or linked file stays off', () => {
  const dir = folder();
  try {
    const store = createWorkroomAiBypassSetting(dir);
    expect(store.get()).toBe(false);
    expect(store.set(true)).toBe(true);
    expect(store.get()).toBe(true);
    const path = join(dir, WORKROOM_AI_BYPASS_SETTING_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({version: 1, on: true});
    expect(store.set(false)).toBe(false);
    expect(store.get()).toBe(false);
    for (const damaged of ['{', '{"version":2,"on":true}', '{"version":1,"on":"true"}', 'x'.repeat(2_000)]) {
      writeFileSync(path, damaged); expect(store.get()).toBe(false);
    }
    rmSync(path); const elsewhere = join(dir, 'elsewhere.json');
    writeFileSync(elsewhere, '{"version":1,"on":true}'); symlinkSync(elsewhere, path);
    expect(store.get()).toBe(false);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the route request carries only an optional boolean', () => {
  expect(normalizeWorkroomAiBypassRequest({operation: 'ai-bypass'})).toEqual({operation: 'ai-bypass'});
  expect(normalizeWorkroomAiBypassRequest({operation: 'ai-bypass', set: true, requestId: 'request-0001'})).toEqual({operation: 'ai-bypass', set: true});
  for (const bad of [{operation: 'ai-bypass', set: 'true'}, {operation: 'ai-bypass', on: true}, {operation: 'effort'}, null, []])
    expect(() => normalizeWorkroomAiBypassRequest(bad)).toThrow();
});

test('an AI start runs without approvals only from this Mac, the person\'s profile, and a caller that already has it', () => {
  const base = {settingOn: true, localConnection: true, profileAuthorized: true, bot: false, agent: 'codex', caller: null};
  expect(aiStartRunsWithoutApproval(base)).toBe(true);
  // The setting, a remote origin, a missing profile and a bot token each keep approvals.
  expect(aiStartRunsWithoutApproval({...base, settingOn: false})).toBe(false);
  expect(aiStartRunsWithoutApproval({...base, localConnection: false})).toBe(false);
  expect(aiStartRunsWithoutApproval({...base, profileAuthorized: false})).toBe(false);
  expect(aiStartRunsWithoutApproval({...base, bot: true})).toBe(false);
  // Bypass never grows from a Workroom that asks: an OPS worker handling another device's task, an effort helper,
  // or any session started with approvals starts its Workrooms asking too.
  const caller = {bypass: true, opsWorker: false, effortHelper: false};
  expect(aiStartRunsWithoutApproval({...base, caller})).toBe(true);
  expect(aiStartRunsWithoutApproval({...base, caller: {...caller, bypass: false}})).toBe(false);
  expect(aiStartRunsWithoutApproval({...base, caller: {...caller, opsWorker: true}})).toBe(false);
  expect(aiStartRunsWithoutApproval({...base, caller: {...caller, effortHelper: true}})).toBe(false);
  // The setting was agreed for the four native AIs: a generic agent CLI never inherits it (its own flag is unverified).
  for (const agent of ['claude', 'hermes', 'agy']) expect(aiStartRunsWithoutApproval({...base, agent})).toBe(true);
  for (const agent of ['gemini', 'qwen', 'cursor', 'copilot', 'opencode', 'bash', undefined]) {
    expect(aiStartRunsWithoutApproval({...base, agent})).toBe(false);
    expect(aiStartRunsWithoutApproval({...base, agent, caller})).toBe(false);
  }
});

test('only the MCP start and a local team create read the setting, and only the app-only terminals route writes it', () => {
  const server = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  expect(server.match(/workroomAiBypassSetting\.set\(/g)?.length).toBe(1);
  // Two readers, both with the same facts: start_workroom_session and create_team's new Workroom members.
  expect(server.match(/aiStartRunsWithoutApproval\(/g)?.length).toBe(2);
  expect(server).toContain('localConnection: requestOrigin === null, agent: request.agent,');
  expect(server).toContain('appBypass: agent => aiStartRunsWithoutApproval({settingOn, localConnection: requestOrigin === null, agent,');
  expect(server).toContain('...(withoutApproval ? { bypassPermissions: true } : {}),');
  const mcp = readFileSync(join(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts'), 'utf8');
  expect(mcp).not.toContain('ai-bypass');
});

test('an AI that starts or types into a Workroom is told the session\'s approval mode; a mismatch is named, never switched', () => {
  expect(workroomApprovalReadback(true, true)).toEqual({mode: 'bypass', appSetting: 'on'});
  expect(workroomApprovalReadback(true, false)).toEqual({mode: 'bypass', appSetting: 'off'});
  expect(workroomApprovalReadback(null, true)).toEqual({mode: 'unknown', appSetting: 'on'});
  expect(workroomApprovalReadback(false, false)).toEqual({mode: 'asks', appSetting: 'off'});
  const mismatch = workroomApprovalReadback(false, true);
  expect(mismatch).toMatchObject({mode: 'asks', appSetting: 'on'});
  expect(mismatch.note).toContain('모드는 바꾸지 않습니다');
});
