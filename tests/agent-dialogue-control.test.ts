import {expect,test} from 'bun:test';
import {createCommunityControlExecutor,communityControlDetachable,communityControlPollDelay,communityControlSegmentLabel,communityControlSegmentLine,CommunityControlArrivals,COMMUNITY_CONTROL_ACTIVE_POLL_MS,COMMUNITY_CONTROL_ARRIVALS_LIMIT,COMMUNITY_CONTROL_IDLE_POLL_MS} from '../src/agentDialogueControl';
import {AGENT_DIALOGUE_CONTROL_DETACHED} from '../src/agentDialogueHost';
import {COMPUTER_USE_REMOTE_ERRORS} from '../src/computerUseRemoteProtocol';
import {communityDeviceLabel} from '../src/workroomDeviceLabel';
import {REMOTE_HISTORY_ACTIONS} from '../src/workroomHistoryRemoteProtocol';

const executor=()=>{
  const calls:string[]=[];
  const run=createCommunityControlExecutor({
    terminal:async body=>{calls.push('terminal:'+String(body.operation));return {sessions:[]};},
    workspace:async body=>{calls.push('workspace:'+String((body.workspace as any)?.action));return {ok:true};},
    projects:async()=>({projects:[{targetId:'project-aaaa',label:'A'}],opsTargetId:null,deviceName:'3호'}),
  });
  return {run,calls};
};

test('another Mac reaches only the Workroom: terminal operations, workroom actions and the project list',async()=>{
  const {run,calls}=executor();
  expect(await run({kind:'projects'})).toEqual({projects:[{targetId:'project-aaaa',label:'A'}],opsTargetId:null,deviceName:'3호'});
  for(const operation of ['list','start','read','input','resize','close'])
    expect(await run({kind:'terminal',body:{operation}})).toEqual({result:{sessions:[]}});
  expect(await run({kind:'terminal',body:{operation:'workspace',workspace:{action:'workroom.status'}}})).toEqual({result:{ok:true}});
  expect(calls).toEqual(['terminal:list','terminal:start','terminal:read','terminal:input','terminal:resize','terminal:close','workspace:workroom.status']);
});

test('the raw shared shell, unknown kinds and extra keys are refused before anything runs',async()=>{
  const {run,calls}=executor();
  for(const request of [
    {kind:'terminal',body:{operation:'shell.input',data:'rm -rf ~'}},
    {kind:'terminal',body:{operation:'unknown'}},
    {kind:'terminal',body:null},
    {kind:'terminal',body:[]},
    {kind:'shell',body:{}},
    {kind:'projects',extra:true},
    {kind:'terminal',body:{operation:'list'},path:'/etc'},
  ])await expect(run(request as Record<string,unknown>)).rejects.toThrow();
  expect(calls).toEqual([]);
});

test('the inbox is read fast only while another Mac is actually driving this one',()=>{
  expect(communityControlPollDelay(null,1_000_000)).toBe(COMMUNITY_CONTROL_IDLE_POLL_MS);
  expect(communityControlPollDelay(1_000_000-30_000,1_000_000)).toBe(COMMUNITY_CONTROL_ACTIVE_POLL_MS);
  expect(communityControlPollDelay(1_000_000-120_000,1_000_000)).toBe(COMMUNITY_CONTROL_IDLE_POLL_MS);
});

test('the device list shows the device, not the endpoint suffix',()=>{
  expect(communityDeviceLabel('아젠투지3호-회사 / 아젠투지(OPS)')).toBe('아젠투지3호-회사');
  expect(communityDeviceLabel('아젠투지 1호 / qq')).toBe('아젠투지 1호');
  expect(communityDeviceLabel('이름만')).toBe('이름만');
  expect(communityDeviceLabel('  \u0007 ')).toBe('다른 기기');
});

test('the 「기기」 row lays out as a row, not as a stretched column', async()=>{
  // `.ai-terminal-field` is a column flex box. The device row shares that class, so without an
  // explicit row direction its flex bases became heights (a 380px label) and it floated mid-screen.
  const css=await Bun.file(new URL('../src/AiTerminalPanel.css',import.meta.url)).text();
  const rule=css.match(/\.ai-terminal-panel \.ai-terminal-field--device \{([^}]*)\}/)?.[1]??'';
  expect(rule).toContain('flex-direction: row');
  const panel=await Bun.file(new URL('../src/AiTerminalPanel.tsx',import.meta.url)).text();
  // Outside the toolbar grid, whose stretched first row it used to take.
  expect(panel.indexOf('{deviceSwitch}')).toBeLessThan(panel.indexOf('<div className="ai-terminal-toolbar">'));
  // 전용 창(팝아웃)에서도 기기 줄은 남는다 — 거기서 다른 호를 골라 새 작업을 여는 것이 그 창의 동선이다.
  const focused=css.match(/\.ai-terminal-panel--focused \.ai-terminal-field--device \{([^}]*)\}/)?.[1]??'';
  expect(focused).toContain('display: flex');
  expect(focused).not.toContain('display: none');
});

import {createCommunityControlExecutor as executorForPrivilegeTest} from '../src/agentDialogueControl';
test('Windows project and terminal requests require its signed runtime and explicitly confirm readiness', async () => {
  let ready=false;
  const operations:string[]=[];
  const run=executorForPrivilegeTest({
    windowsWorkroomReady:()=>ready,
    projects:async()=>{operations.push('projects');return {projects:[],deviceName:'Windows',opsTargetId:null};},
    terminal:async(body)=>{operations.push(String(body.operation));return {sessions:[]};},
    workspace:async()=>({}),opsRequest:async()=>({state:'queued'}),
  });
  const sender={deviceId:'sender',endpointId:'11111111-2222-4333-8444-555555555555',name:'sender'};
  await expect(run({kind:'projects'})).rejects.toThrow('서명된 커뮤니티 연결과 워크룸 실행 환경');
  await expect(run({kind:'terminal',body:{operation:'list'}})).rejects.toThrow('서명된 커뮤니티 연결과 워크룸 실행 환경');
  expect(operations).toEqual([]);
  expect(await run({kind:'ops-request'},sender)).toEqual({receipt:{state:'queued'}});
  ready=true;
  expect(await run({kind:'projects'})).toMatchObject({windowsWorkroomReady:true});
  expect(await run({kind:'terminal',body:{operation:'list'}})).toEqual({result:{sessions:[]}});
  await expect(run({kind:'terminal',body:{operation:'start',bypassPermissions:true}})).rejects.toThrow('권한 우회');
  ready=false;
  await expect(run({kind:'terminal',body:{operation:'input'}})).rejects.toThrow('서명된 커뮤니티 연결과 워크룸 실행 환경');
  expect(operations).toEqual(['projects','list']);
});

test('a request from another device cannot start a bypassed or resumed session', async () => {
  const seen: unknown[] = [];
  const run = executorForPrivilegeTest({terminal: async body => { seen.push(body); return {}; }, workspace: async () => ({}), projects: async () => ({projects: [], opsTargetId: null, deviceName: 'x'})});
  const start = {operation: 'start', requestId: 'r', targetId: 't', agent: 'claude', cols: 80, rows: 24};
  await expect(run({kind: 'terminal', body: {...start, bypassPermissions: true}})).rejects.toThrow('권한 우회');
  await expect(run({kind: 'terminal', body: {operation: 'start', requestId: 'r', resumeFrom: 's1'}})).rejects.toThrow('권한 우회');
  // The refusal is written by the device that refuses, which may be Windows (2호) — it must not say 「Mac」.
  const refusal = await run({kind: 'terminal', body: {...start, bypassPermissions: true}}).catch((e: Error) => e.message);
  expect(refusal).not.toContain('Mac');
  expect(refusal).toContain('세션을 열 기기 앞에서');
  await run({kind: 'terminal', body: start});
  expect(seen).toHaveLength(1);
});

import {COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR,COMMUNITY_CONTROL_RECEIPT_OWNER,communityReceiptOwner} from '../src/agentDialogueControl';
test('each sending Mac gets its own receipt namespace, keyed by the authenticated sender endpoint', async () => {
  // Two Macs driving this one must not read each other's submission receipts; the namespace comes from the
  // sender the control channel recorded, never from the request body.
  const seen: unknown[] = [];
  const run = createCommunityControlExecutor({terminal: async (_body, options) => { seen.push(options); return {ok: 1}; }, workspace: async () => ({}), projects: async () => ({projects: [], opsTargetId: null, deviceName: 'x'})});
  const body = {operation: 'submission', requestId: 'r1', sessionId: 'session-1', submission: {phase: 'status', id: 'submission-1'}};
  const a = '11111111-2222-4333-8444-555555555555', b = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  await run({kind: 'terminal', body}, {deviceId: 'd1', name: 'one', endpointId: a});
  await run({kind: 'terminal', body}, {deviceId: 'd2', name: 'two', endpointId: b});
  await run({kind: 'terminal', body}, {deviceId: 'd3', name: 'three', endpointId: '../local'});
  expect(seen).toEqual([{receiptOwner: `community:${a}`}, {receiptOwner: `community:${b.toLowerCase()}`}, {receiptOwner: COMMUNITY_CONTROL_RECEIPT_OWNER}]);
  expect(communityReceiptOwner(undefined)).toBe(COMMUNITY_CONTROL_RECEIPT_OWNER);
});
test('another Mac can submit a whole Workroom request, with receipts kept apart from this Mac\'s own', async () => {
  // The receiver advertises terminal-submission-v1 on `list`; refusing `submission` left the other device's
  // composer with a pending banner it could never resolve (installed v791, 2026-10-15).
  const seen: {body: Record<string, unknown>; options: unknown}[] = [];
  const run = createCommunityControlExecutor({terminal: async (body, options) => { seen.push({body, options}); return {ok: 1}; }, workspace: async () => ({}), projects: async () => ({projects: [], opsTargetId: null, deviceName: 'x'})});
  const single = {operation: 'submission', requestId: 'r1', sessionId: 'session-1', submission: {phase: 'single', id: 'submission-1', bytes: 3, digest: 'a'.repeat(64), data: 'aGkN'}};
  expect(await run({kind: 'terminal', body: single})).toEqual({result: {ok: 1}});
  const status = {operation: 'submission', requestId: 'r2', sessionId: 'session-1', submission: {phase: 'status', id: 'submission-1'}};
  expect(await run({kind: 'terminal', body: status})).toEqual({result: {ok: 1}});
  // The receipt namespace is host-only: it rides beside the body, never inside it.
  expect(seen.map(x => x.body)).toEqual([single, status]);
  for (const x of seen) expect(x.options).toEqual({receiptOwner: COMMUNITY_CONTROL_RECEIPT_OWNER});
  expect(COMMUNITY_CONTROL_RECEIPT_OWNER).not.toBe('local');
  // No field on any operation raises privileges.
  for (const body of [{...single, bypassPermissions: true}, {...status, resumeFrom: 'session-0'}, {operation: 'input', requestId: 'r3', sessionId: 'session-1', data: 'x', bypassPermissions: true}])
    await expect(run({kind: 'terminal', body})).rejects.toThrow('권한 우회');
  expect(seen).toHaveLength(2);
  // The refusal an older receiver gives is shared, so a sender can recognise it exactly.
  await expect(run({kind: 'terminal', body: {operation: 'shell.input'}})).rejects.toThrow(COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR);
});

test('conversation history is never reachable from another Mac, even though it is not a `workroom.` action', async () => {
  // History list/resume is granted per phone in the Mac dialog. Community membership is not that grant, so the
  // executor refuses it before the workspace path runs (2026-10-15, S3-7).
  const {run, calls} = executor();
  // Every history action, the restart offer (w14) included.
  for (const action of new Set([...REMOTE_HISTORY_ACTIONS, 'history.restart', 'history.restart.dismiss']))
    await expect(run({kind: 'terminal', body: {operation: 'workspace', requestId: 'request-0001', targetId: 'project-aaaa', workspace: {action, history: {}}}})).rejects.toThrow('대화 기록');
  expect(calls).toEqual([]);
});

test('a computer-use row goes to the receiving host with the mailbox\'s sender and row; without that host it is the unsupported sentence', async () => {
  const terminalCalls: string[] = [];
  const handed: {request: Record<string, unknown>; from: unknown; controlId: string}[] = [];
  const base = {
    terminal: async (body: Record<string, unknown>) => {terminalCalls.push(String(body.operation)); return {sessions: []};},
    workspace: async () => ({ok: true}),
    projects: async () => ({projects: [], opsTargetId: null, deviceName: '3호'}),
  };
  const from = {deviceId: '0a1b2c3d-0000-4000-8000-000000000001', name: '1호 / 아젠투지(OPS)', endpointId: '0a1b2c3d-0000-4000-8000-0000000000e1'};
  const hello = {kind: 'computer-use', v: 1, op: 'hello', session: 'a'.repeat(32), seq: 0, sentAt: 1, pub: 'x', instance: 'b'.repeat(32), platform: 'darwin'};
  const call = {kind: 'computer-use', v: 1, op: 'call', session: 'a'.repeat(32), seq: 1, sentAt: 1, box: 'y'};

  // A Mac whose server cannot receive (no host wired) says so with the fixed sentence, never the unknown-kind one.
  const without = createCommunityControlExecutor(base);
  for (const request of [hello, call])
    await expect(without(request, from, 'c1')).rejects.toThrow(COMPUTER_USE_REMOTE_ERRORS.REMOTE_UNSUPPORTED.message);

  const run = createCommunityControlExecutor({...base, computerUse: async (request, sender, controlId) => {
    handed.push({request, from: sender, controlId});
    return request.op === 'call' ? AGENT_DIALOGUE_CONTROL_DETACHED : {v: 1, pub: 'p', bootId: 'c'.repeat(32)};
  }});
  expect(await run(hello, from, 'control-1')).toEqual({v: 1, pub: 'p', bootId: 'c'.repeat(32)});
  expect(await run(call, from, 'control-2')).toBe(AGENT_DIALOGUE_CONTROL_DETACHED);
  expect(handed).toEqual([{request: hello, from, controlId: 'control-1'}, {request: call, from, controlId: 'control-2'}]);
  // Without the mailbox's sender device or the row, nothing reaches the host.
  const missing: [typeof from | undefined, string | undefined][] = [[undefined, 'c3'], [{...from, deviceId: ''}, 'c3'], [{...from, deviceId: '1호'}, 'c3'], [from, undefined], [from, '']];
  for (const [sender, controlId] of missing)
    await expect(run(call, sender, controlId)).rejects.toThrow(COMPUTER_USE_REMOTE_ERRORS.REMOTE_BAD_REQUEST.message);
  expect(handed).toHaveLength(2);

  // Only a computer-use call may be answered after the poll moved on.
  expect(communityControlDetachable(call)).toBe(true);
  for (const request of [hello, {...call, op: 'part'}, {...call, op: 'heartbeat'}, {kind: 'terminal', body: {operation: 'list'}, op: 'call'}, {kind: 'projects'}])
    expect(communityControlDetachable(request)).toBe(false);

  // The other kinds are untouched by the new branch.
  expect(await run({kind: 'projects'})).toEqual({projects: [], opsTargetId: null, deviceName: '3호'});
  expect(await run({kind: 'terminal', body: {operation: 'list'}}, from, 'c4')).toEqual({result: {sessions: []}});
  await expect(run({kind: 'ops-request'}, from)).rejects.toThrow('이 기기의 OPS 작업 수신 기능을 확인하세요.');
  await expect(run({kind: 'computer-use-x'}, from, 'c5')).rejects.toThrow('지원하지 않는 기기 제어 요청입니다.');
  expect(terminalCalls).toEqual(['list']);
  expect(handed).toHaveLength(2);
});

import {communityControlInboxLog} from '../src/agentDialogueControl';
test('the control inbox says once, in the normal log, why this Mac takes no other Mac\'s request', () => {
  // A normal start is quiet; a poll skipped while another runs changes nothing.
  expect(communityControlInboxLog(null, {state: 'inside', failed: []})).toEqual({key: 'inside:', line: null});
  expect(communityControlInboxLog('inside:', {state: 'unknown', failed: []})).toEqual({key: 'inside:', line: null});
  expect(communityControlInboxLog(null, {state: 'unknown', failed: []})).toEqual({key: null, line: null});
  const outside = communityControlInboxLog('inside:', {state: 'outside', failed: []});
  expect(outside.line).toContain('커뮤니티 방 안에 없어');
  // Said once, not every three seconds.
  expect(communityControlInboxLog(outside.key, {state: 'outside', failed: []}).line).toBeNull();
  expect(communityControlInboxLog(null, {state: 'off', failed: []}).line).toContain('대화 끝점이 꺼져');
  expect(communityControlInboxLog('outside:', {state: 'inside', failed: []}).line).toBe('[AgentDialogue] 제어 우편함: 다른 Mac의 요청을 다시 받습니다');
  expect(communityControlInboxLog('inside:', {state: 'inside', failed: ['agent']}).line).toContain('agent 우편함은 읽지 못했습니다');
  // Keyed on the code: a changing message does not repeat the line; a long one is cut to one line.
  const failed = communityControlInboxLog('inside:', {error: 'AGENT_DIALOGUE_RPC_FAILED', message: 'first\n' + 'x'.repeat(400)});
  expect(failed.key).toBe('error:AGENT_DIALOGUE_RPC_FAILED');
  expect(failed.line).not.toContain('\n');
  expect(failed.line!.length).toBeLessThan(260);
  expect(communityControlInboxLog(failed.key, {error: 'AGENT_DIALOGUE_RPC_FAILED', message: 'second'}).line).toBeNull();
  // A Mac reading only the database mailbox is said even at start: relay senders never reach it, yet it stays listed.
  const database = communityControlInboxLog(null, {state: 'inside', failed: [], via: 'database'});
  expect(database.line).toContain('Control 연결 없이');
  expect(communityControlInboxLog(database.key, {state: 'inside', failed: [], via: 'database'}).line).toBeNull();
  expect(communityControlInboxLog(null, {state: 'inside', failed: [], via: 'relay'}).line).toBeNull();
});

// Tailscale design C5 (DESIGN §4.2-5): how long each stretch took, for the requests a person waits on, without content.
test('only requests a person waits on get a timing line, named by a fixed label', () => {
  expect(communityControlSegmentLabel({kind:'terminal',body:{operation:'start',targetId:'p'}})).toBe('terminal.start');
  expect(communityControlSegmentLabel({kind:'terminal',body:{operation:'submission'}})).toBe('terminal.submission');
  expect(communityControlSegmentLabel({kind:'ops-request',operation:'submit',requestId:'r',text:'비밀 작업 내용'})).toBe('ops-request.submit');
  expect(communityControlSegmentLabel({kind:'tester-shard'})).toBe('tester-shard');
  for(const quiet of [{kind:'terminal',body:{operation:'read'}},{kind:'terminal',body:{operation:'list'}},{kind:'terminal',body:{operation:'resize'}},
    {kind:'terminal',body:{operation:'workspace'}},{kind:'terminal',body:{operation:'start'},bg:1},{kind:'ops-request',operation:'status'},
    {kind:'computer-use',op:'call'},{kind:'projects'},{kind:'terminal',body:{operation:'start\n[AgentDialogue] 가짜 줄'}},{kind:'terminal',body:null},{kind:'unknown'}])
    expect(communityControlSegmentLabel(quiet as Record<string,unknown>)).toBeNull();
});

test('the timing line names the route and each stretch, never the request, device or ID', () => {
  const line=communityControlSegmentLine('terminal.input',{route:'direct',sentAgoMs:41.6,seenAt:1_000},1_012.4,1_830);
  expect(line).toBe('[AgentDialogue] 제어 구간 terminal.input (direct): 보냄→받음 42ms(두 기기 시계) · 받음→꺼냄 12ms · 꺼냄→실행 끝 818ms');
  expect(communityControlSegmentLine('ops-request.submit',{route:'relay',sentAgoMs:-15,seenAt:0},600,601)).toContain('보냄→받음 -15ms');
});

test('arrival times wait for the poll to take their row, and never grow without bound', () => {
  const arrivals=new CommunityControlArrivals();
  arrivals.note({controlId:'c1',route:'relay',sentAgoMs:20},5);
  expect(arrivals.take('c1')).toEqual({route:'relay',sentAgoMs:20,seenAt:5});
  expect(arrivals.take('c1')).toBeUndefined();
  for(let i=0;i<COMMUNITY_CONTROL_ARRIVALS_LIMIT+10;i++)arrivals.note({controlId:`r${i}`,route:'relay',sentAgoMs:1},i);
  expect(arrivals.size).toBe(COMMUNITY_CONTROL_ARRIVALS_LIMIT);
  expect(arrivals.take('r0')).toBeUndefined();
  expect(arrivals.take(`r${COMMUNITY_CONTROL_ARRIVALS_LIMIT+9}`)?.seenAt).toBe(COMMUNITY_CONTROL_ARRIVALS_LIMIT+9);
});

import {COMMUNITY_CONTROL_FEATURE_OFF_ERROR,COMMUNITY_CONTROL_KINDS,COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from '../src/agentDialogueControl';
import {OPS_REQUEST_LEGACY_UNSUPPORTED_MESSAGE} from '../src/opsRequestProtocol';
// Tailscale design C7 (review 2-18): a kind this Mac knows but turned off is not answered like a kind it has never heard of.
test('an unknown kind reads as an older Mac, a turned-off kind as off, an allowed kind runs', async () => {
  const off = new Set<string>(['tester-shard']);
  const calls: string[] = [];
  const asked: string[] = [];
  const from = {deviceId: '11111111-1111-4111-8111-111111111111', name: '1호', endpointId: '22222222-2222-4222-8222-222222222222'};
  const run = createCommunityControlExecutor({
    terminal: async body => {calls.push('terminal:' + String(body.operation)); return {sessions: []};},
    workspace: async () => ({ok: true}),
    projects: async () => ({projects: [], opsTargetId: null, deviceName: '3호'}),
    testerShard: async () => {calls.push('tester-shard'); return {state: 'queued'};},
    computerUse: async () => {calls.push('computer-use'); return {v: 1};},
    featureOff: kind => {asked.push(kind); return off.has(kind);},
  });
  // Unknown: the exact sentence every sender reads as «update that Mac»; the off switch is not even asked.
  for (const kind of ['device-status', 'shell', 'team', ''])
    await expect(run({kind}, from, 'c1')).rejects.toThrow(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
  await expect(run({body: {}}, from, 'c1')).rejects.toThrow(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
  expect(asked).toEqual([]);
  // Turned off here: its own sentence, nothing runs.
  await expect(run({kind: 'tester-shard', operation: 'submit'}, from, 'c2')).rejects.toThrow(COMMUNITY_CONTROL_FEATURE_OFF_ERROR);
  expect(COMMUNITY_CONTROL_FEATURE_OFF_ERROR).not.toBe(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
  // Allowed: runs as before.
  expect(await run({kind: 'terminal', body: {operation: 'list'}}, from, 'c3')).toEqual({result: {sessions: []}});
  // Turning a kind on again is read on the next row, not cached.
  off.delete('tester-shard');
  expect(await run({kind: 'tester-shard', operation: 'submit'}, from, 'c4')).toEqual({receipt: {state: 'queued'}});
  // Computer use keeps its own protocol's refusals: the switch is never asked for it.
  expect(await run({kind: 'computer-use', op: 'hello'}, from, 'c5')).toEqual({v: 1});
  expect(asked).toEqual(['tester-shard', 'terminal', 'tester-shard']);
  expect(calls).toEqual(['terminal:list', 'tester-shard', 'computer-use']);
  // Bypass and resume are still refused with every feature on.
  await expect(run({kind: 'terminal', body: {operation: 'start', bypassPermissions: true}}, from, 'c6')).rejects.toThrow('권한 우회나 다시 시작');
  await expect(run({kind: 'terminal', body: {operation: 'start', resumeFrom: 'x'}}, from, 'c7')).rejects.toThrow('권한 우회나 다시 시작');
  expect(calls).toHaveLength(3);
});

test('an off switch that fails counts as off, and every known kind is one the executor actually handles', async () => {
  const run = createCommunityControlExecutor({
    terminal: async () => ({sessions: []}), workspace: async () => ({}), projects: async () => ({projects: [], opsTargetId: null, deviceName: '3호'}),
    featureOff: () => {throw new Error('settings unreadable');},
  });
  await expect(run({kind: 'terminal', body: {operation: 'list'}})).rejects.toThrow(COMMUNITY_CONTROL_FEATURE_OFF_ERROR);
  expect([...COMMUNITY_CONTROL_KINDS].sort()).toEqual(['computer-use', 'ios-automation-remote', 'ops-request', 'projects', 'terminal', 'tester-shard', 'workroom-peer-approval']);
  // The senders match the receiver's sentence by value; they now share one constant.
  expect(OPS_REQUEST_LEGACY_UNSUPPORTED_MESSAGE).toBe(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
  expect(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR).toBe('지원하지 않는 기기 제어 요청입니다.');
});
