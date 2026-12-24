import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {EXTERNAL_OPS_MCP_CONFIG, EXTERNAL_OPS_MCP_LEGACY_MAX_AGE, checkExternalOpsMcpRoute, createExternalOpsMcpHandler, externalOpsGrantLive,
  externalOpsServerTitle, issueExternalOpsGrant, readExternalOpsGrant, revokeExternalOpsGrant} from '../src/externalOpsMcp';
import {createExternalOpsActions} from '../src/externalOpsMcpRoutes';
import {nextExternalOpsSetup} from '../src/externalOpsMcpTitle';
import type {AgentDialoguePeerRouteEvidence} from '../src/agentDialogueHost';
import type {OpsRequestReceipt, OpsRequestState} from '../src/opsRequestProtocol';
import type {RoomSenior} from '../src/agentstozRoomRouter';
import {OPS_QUESTION_MCP_FAILURES,opsWorkerApprovalArgs} from '../src/opsWorkerToolApproval';

const host = 'test-device.example.com';
const request = (token: string | undefined, body: unknown, extra: Record<string, string> = {}, method = 'POST') =>
  new Request('http://' + host + '/mcp', {method, ...(method === 'POST' ? {body: JSON.stringify(body)} : {}),
    headers: {host, 'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {}), ...extra}});
const rpc = (method: string, params: unknown) => ({jsonrpc: '2.0', id: 1, method, params});
const tool = (name: string, args: unknown) => rpc('tools/call', {name, arguments: args});

function fixture(status: (deviceId: string) => OpsRequestState | Promise<OpsRequestState> = () => 'completed', startFailure?: string) {
  const root = mkdtempSync(join(tmpdir(), 'external-ops-mcp-'));
  const token = issueExternalOpsGrant(root, host, 'profile-A').token;
  let current = true;
  let loseNextReceipt = false;
  let peerConnection: AgentDialoguePeerRouteEvidence | undefined;
  let senior: RoomSenior = {state: 'held', self: false, deviceKey: 'device:peer', label: '3호'};
  const submitted: {deviceId: string; requestId: string; text: string}[] = [];
  const checked: {deviceId: string; requestId: string}[] = [];
  const devices = [
    {kind: 'ops' as const, deviceId: 'peer', endpointId: 'peer-endpoint', displayName: '3호', platform: 'darwin' as const, lastSeenAt: new Date().toISOString()},
    {kind: 'ops' as const, deviceId: 'windows', endpointId: 'win-endpoint', displayName: '2호', platform: 'win32' as const, lastSeenAt: new Date().toISOString()},
  ];
  const receipt = (requestId: string, state: OpsRequestState): OpsRequestReceipt => ({
    version: 'ops-request-v1', requestId, state, createdAt: 10, updatedAt: 20,
    windowOpened: false, ...(state === 'completed' ? {result: 'OPS reply', evidence: 'internal evidence'} : {}),
  });
  const actions = () => createExternalOpsActions(root, {
    async directory() {
      return {inside: true, devices: devices.map(device => ({
          ...device, connection: device.deviceId === 'peer' ? peerConnection : undefined,
        })), senior,
        self: {deviceId: 'self', endpointId: 'self-endpoint', label: '1호', local: true}};
    },
    async submit(target, requestId, text) {
      submitted.push({deviceId: target.deviceId, requestId, text});
      if (loseNextReceipt) {
        loseNextReceipt = false;
        throw new Error('The original receipt was lost after submit');
      }
      return {receipt: receipt(requestId, 'queued')};
    },
    async result(target, requestId) {
      checked.push({deviceId: target.deviceId, requestId});
      const value = receipt(requestId, await status(target.deviceId));
      if (startFailure !== undefined) return {receipt: {...value, state: 'failed', result: undefined, message: startFailure}};
      return {receipt: value};
    },
    failureOutcome: () => 'unknown',
  });
  const handler = () => createExternalOpsMcpHandler({grant: () => readExternalOpsGrant(root),
    isCurrent: grant => current && grant.profileScope === 'profile-A', actions: actions()});
  const call = async (body: unknown, secret = token, handle = handler()) => {
    const json = await (await handle(request(secret, body))).json() as any;
    return json.result?.content ? {error: json.result.isError, value: JSON.parse(json.result.isError
      ? JSON.stringify(json.result.content[0].text) : json.result.content[0].text)} : {value: json.result ?? json.error};
  };
  return {root, token, actions, handler, call, submitted, checked, expireProfile: () => {current = false;},
    dropNextReceipt: () => {loseNextReceipt = true;},
    observePeer: (connection: AgentDialoguePeerRouteEvidence) => {peerConnection = connection;},
    leadLost: () => {senior = {state: 'asleep', label: '3호'};},
    assignLocalLead: () => {senior = {state: 'held', self: true, deviceKey: 'device:self', label: '1호'};},
    close: () => rmSync(root, {recursive: true, force: true})};
}

test('Streamable HTTP rejects unauthenticated, wrong-host, browser-origin, wrong-profile and revoked calls', async () => {
  const f = fixture();
  try {
    const handle = f.handler();
    const list = rpc('tools/list', {});
    expect((await handle(request(undefined, list))).status).toBe(401);
    expect((await handle(request(f.token, list, {host: 'unrelated.example.org'}))).status).toBe(403);
    expect((await handle(request(f.token, list, {Origin: 'https://' + host}))).status).toBe(403);
    expect((await handle(request(f.token, list, {}, 'GET'))).status).toBe(405);
    expect((await handle(request(f.token, list, {'MCP-Protocol-Version': 'unknown'}))).status).toBe(400);
    expect((await handle(request(f.token, {jsonrpc: '2.0', method: 'notifications/initialized'}))).status).toBe(202);
    const initialized = (await f.call(rpc('initialize', {protocolVersion: '2025-06-18'}))).value;
    expect(initialized.protocolVersion).toBe('2025-06-18');
    expect(initialized.serverInfo).toMatchObject({name: 'agentstoz-ops', title: 'AgentsToZ OPS'});
    expect((await f.call(list)).value.tools.map((entry: {name: string}) => entry.name)).toEqual(['list_ops', 'ask_ops', 'get_ops_result']);
    revokeExternalOpsGrant(f.root);
    expect((await handle(request(f.token, list))).status).toBe(404);
    const rotated = issueExternalOpsGrant(f.root, host, 'profile-A');
    expect((await handle(request(f.token, list))).status).toBe(401);
    f.expireProfile();
    expect((await handle(request(rotated.token, list))).status).toBe(404);
  } finally { f.close(); }
});

// 2026-12-06, the owner on the Vooy connection: 「27년 1월5일에 끝나는건 너무 짧은데? 쭉 가야지」.
test('a new grant has no fixed end; a grant from before keeps its own 30-day end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-ops-grant-'));
  try {
    const issued = issueExternalOpsGrant(root, host, 'profile-A');
    expect(Object.keys(issued).sort()).toEqual(['token', 'url']);
    const grant = (await readExternalOpsGrant(root))!;
    expect(grant.expiresAt).toBeUndefined();
    expect(externalOpsGrantLive(grant, Date.now() + 10 * 365 * 24 * 60 * 60 * 1000)).toBe(true);
    const legacy = (expiresAt: number) => writeFileSync(join(root, EXTERNAL_OPS_MCP_CONFIG), JSON.stringify({...grant, expiresAt}));
    legacy(Date.now() + 5 * 24 * 60 * 60 * 1000);
    const kept = (await readExternalOpsGrant(root))!;
    expect(kept.expiresAt).toBeGreaterThan(Date.now());
    expect(externalOpsGrantLive(kept)).toBe(true);
    expect(externalOpsGrantLive(kept, kept.expiresAt! + 1)).toBe(false);
    legacy(Date.now() - 1);
    expect(await readExternalOpsGrant(root)).toBeNull();
    legacy(Date.now() + EXTERNAL_OPS_MCP_LEGACY_MAX_AGE + 60_000);
    expect(await readExternalOpsGrant(root)).toBeNull();
    legacy(Date.now() + 0.5);
    expect(await readExternalOpsGrant(root)).toBeNull();
  } finally { rmSync(root, {recursive: true, force: true}); }
});

// 2026-12-06, the owner: 「지금연결한거는 아젠투지 오피에스 1호이잖아 , 1호라는거 명확히 표시했니?」
test('the listed server name says which Mac answers, and the protocol name stays', async () => {
  const f = fixture();
  try {
    const titled = (label: () => Promise<string | null>) => createExternalOpsMcpHandler({grant: () => readExternalOpsGrant(f.root),
      isCurrent: () => true, actions: f.actions(), label});
    const init = rpc('initialize', {protocolVersion: '2025-06-18'});
    expect((await f.call(init, f.token, titled(async () => '1호'))).value.serverInfo)
      .toEqual({name: 'agentstoz-ops', title: 'AgentsToZ OPS · 1호', version: '1.0.0'});
    expect((await f.call(init, f.token, titled(async () => null))).value.serverInfo.title).toBe('AgentsToZ OPS');
    expect((await f.call(init, f.token, titled(async () => { throw new Error('community offline'); }))).value.serverInfo.title)
      .toBe('AgentsToZ OPS');
    // A seat lookup that never settles costs the client at most a moment, never the connection.
    expect((await f.call(init, f.token, titled(() => new Promise<never>(() => {})))).value.serverInfo.title).toBe('AgentsToZ OPS');
    expect(externalOpsServerTitle(' 3호 · 회사\n')).toBe('AgentsToZ OPS · 3호 · 회사');
    expect(externalOpsServerTitle('가'.repeat(80))).toBe('AgentsToZ OPS · ' + '가'.repeat(40));
  } finally { f.close(); }
});

test('the app names this Mac by its seat in the listed name and in the settings panel', () => {
  const server = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  expect(server).toContain('}}, externalOpsGrantIsCurrent, thisDeviceSeat, externalOpsOAuth);');
  expect(server).toContain('const deviceLabel = await thisDeviceSeat();');
  expect(server).not.toContain('grant.expiresAt <= Date.now()');
  const panel = readFileSync(join(import.meta.dir, '..', 'src', 'ExternalOpsMcpSettings.tsx'), 'utf8');
  expect(panel).toContain('externalOpsServerTitle(setup.deviceLabel)');
  expect(panel).toContain('만료 없음 · 「연결 해제」나 「토큰 다시 발급」 전까지 유지됩니다.');
  expect(panel).toContain('setSetup(previous=>nextExternalOpsSetup(previous,next,operation));');
});

// 2026-12-06: after 「새로 발급」 the panel read 「AgentsToZ OPS (이 Mac)」 — the issue answer has no seat, and it replaced the
// status answer that had one. Issue and revoke keep the seat the last status read; a status read without a seat clears it.
test('the settings panel keeps this Mac\'s seat across issue and revoke, and a status read decides it', () => {
  type Reply = {success: boolean; available: boolean; url?: string; token?: string; expiresAt?: number; deviceLabel?: string; projects?: {id: string; name: string}[]};
  const projects = [{id: 'p1', name: '프로젝트'}];
  const status: Reply = {success: true, available: true, projects, deviceLabel: '1호'};
  const issued = nextExternalOpsSetup<Reply>(status, {success: true, available: true, url: 'https://ops.example.test/mcp', token: 't', expiresAt: 1}, 'issue');
  expect(issued.deviceLabel).toBe('1호');
  expect(issued.projects).toEqual(projects);
  expect(issued.url).toBe('https://ops.example.test/mcp');
  expect(externalOpsServerTitle(issued.deviceLabel)).toBe('AgentsToZ OPS · 1호');
  expect(nextExternalOpsSetup<Reply>(issued, {success: true, available: true}, 'revoke').deviceLabel).toBe('1호');
  // A newer seat from the answer itself wins; a status read without one means the seat is gone.
  expect(nextExternalOpsSetup<Reply>(status, {success: true, available: true, deviceLabel: '3호'}, 'issue').deviceLabel).toBe('3호');
  const cleared = nextExternalOpsSetup<Reply>(issued, {success: true, available: true, projects}, 'status');
  expect('deviceLabel' in cleared).toBe(false);
  expect(nextExternalOpsSetup<Reply>(undefined, {success: true, available: true}, 'issue')).toEqual({success: true, available: true, projects: undefined});
});

test('HTTPS preflight authenticates neither the local listener nor the public route', async () => {
  const f = fixture();
  const handle = f.handler();
  const calls: {url: string; method?: string}[] = [];
  const signal = new AbortController().signal;
  try {
    expect(await checkExternalOpsMcpRoute(host, {signal, request: async (url, init) => {
      calls.push({url, method: init.method});
      expect(init.redirect).toBe('manual');
      expect(init.signal?.aborted).toBe(false);
      expect(init.body).toBeUndefined();
      expect(init.headers).toBeUndefined();
      return handle(new Request(url, {...init, headers: {host: new URL(url).host}}));
    }})).toBe('ready');
    expect(calls).toEqual([
      {url:'http://127.0.0.1:32142/mcp',method:'POST'},
      {url:'https://'+host+'/mcp',method:'POST'},
      {url:'https://'+host+'/atz-ops-preflight',method:'GET'},
    ]);
    expect(f.submitted).toEqual([]);
    expect(f.checked).toEqual([]);
  } finally { f.close(); }
});

test('HTTPS preflight distinguishes unavailable local service, TLS failure and the wrong proxy route', async () => {
  const signal = new AbortController().signal;
  const expected = () => new Response(null, {status:401,headers:{'WWW-Authenticate':'Bearer realm="AgentsToZ OPS"'}});
  let outside = 0;
  expect(await checkExternalOpsMcpRoute(host, {signal, request:async url=>{
    if (url.startsWith('https:')) outside++;
    return new Response(null,{status:404});
  }})).toBe('local-unavailable');
  expect(outside).toBe(0);
  expect(await checkExternalOpsMcpRoute(host, {signal, request:async url=>{
    if (url.startsWith('https:')) throw Error('certificate check failed');
    return expected();
  }})).toBe('https-unreachable');
  expect(await checkExternalOpsMcpRoute(host, {signal, request:async url=>url.startsWith('http:')
    ? expected() : new Response(null,{status:401,headers:{'WWW-Authenticate':'Bearer realm="unrelated"'}})})).toBe('wrong-route');
  expect(await checkExternalOpsMcpRoute(host, {signal, request:async url=>url.endsWith('/mcp')
    ? expected() : new Response(null,{status:200})})).toBe('wrong-route');
  expect(await checkExternalOpsMcpRoute('https://'+host+'/unexpected', {signal, request:async()=>{throw Error('invalid host must never be requested');}}))
    .toBe('unconfigured');
});

test('a delayed external grant read leaves the same runtime responsive and bounds requests waiting on disk', async () => {
  const f = fixture();
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let readers = 0;
  const handler = createExternalOpsMcpHandler({
    async grant() {
      if (++readers === 6) reading.resolve();
      await resume.promise;
      return readExternalOpsGrant(f.root);
    },
    isCurrent: () => true,
    actions: {async list() {}, async ask() {}, async result() {}},
  });
  const ops = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: handler});
  const local = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: () => new Response('ready')});
  const send = () => fetch(new URL('/mcp', ops.url), {
    method: 'POST', headers: {Host: host, Authorization: 'Bearer ' + f.token, 'Content-Type': 'application/json'},
    body: JSON.stringify(rpc('ping', {})), signal: AbortSignal.timeout(3_000),
  });
  const waiting = Promise.all(Array.from({length: 6}, send));
  try {
    await Promise.race([reading.promise, waiting]);
    expect(readers).toBe(6);
    expect(await (await fetch(local.url, {signal: AbortSignal.timeout(2_000)})).text()).toBe('ready');
    expect((await send()).status).toBe(429);
    expect(readers).toBe(6);
    resume.resolve();
    expect((await waiting).map(response => response.status)).toEqual(Array(6).fill(200));
    expect((await send()).status).toBe(200);
  } finally {
    resume.resolve();
    await waiting.catch(() => {});
    ops.stop(true);
    local.stop(true);
    f.close();
  }
});

test('rotating the grant while the directory loads prevents an old request from being dispatched', async () => {
  const f = fixture();
  const enteredDirectory = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let submitted = false;
  const handle = createExternalOpsMcpHandler({
    grant: () => readExternalOpsGrant(f.root),
    isCurrent: () => true,
    actions: createExternalOpsActions(f.root, {
      async directory() {
        enteredDirectory.resolve();
        await resume.promise;
        return {devices: [], inside: true, senior: {state: 'held', self: true, deviceKey: 'device:self', label: '1호'},
          self: {deviceId: 'self', endpointId: 'self-ops', label: '1호', local: true}};
      },
      async submit() { submitted = true; return {outcome: 'not-sent'}; },
      async result() { return {outcome: 'unknown'}; },
      failureOutcome: () => 'unknown',
    }),
  });
  const query = tool('ask_ops', {requestId: randomUUID(), question: '시험 답변을 주세요.', target: 'lead'});
  const pending = handle(request(f.token, query));
  try {
    await Promise.race([enteredDirectory.promise, pending]);
    const next = issueExternalOpsGrant(f.root, host, 'profile-A');
    resume.resolve();
    expect((await pending).status).toBe(401);
    expect(submitted).toBe(false);
    expect((await handle(request(next.token, rpc('ping', {})))).status).toBe(200);
  } finally {
    resume.resolve();
    await pending.catch(() => {});
    f.close();
  }
});

test('device, lead and all use explicit selection and skip Windows without authenticated readiness', async () => {
  const f = fixture();
  try {
    const list = (await f.call(tool('list_ops', {}))).value;
    expect(list).toMatchObject({lead: 'held', devices: [
      {label: '1호', ready: true, lead: false, connection: 'local'},
      {label: '3호', ready: true, lead: true, current: true, connection: 'unverified'},
      {label: '2호', ready: false, lead: false, connection: 'unverified'},
    ]});
    expect(JSON.stringify(list)).not.toContain('peer-endpoint');
    f.observePeer('recent-unreachable');
    expect((await f.call(tool('list_ops', {}))).value.devices[1]).toMatchObject({
      ref: list.devices[1].ref, label: '3호', ready: true, current: true, connection: 'recent-unreachable',
    });
    expect(f.submitted).toHaveLength(0);
    expect(f.checked).toHaveLength(0);
    f.observePeer('recent-response');
    expect((await f.call(tool('list_ops', {}))).value.devices[1].connection).toBe('recent-response');
    await f.call(tool('ask_ops', {requestId: randomUUID(), question: '설치 상태가 어때요?', target: 'device', deviceRef: list.devices[0].ref}));
    await f.call(tool('ask_ops', {requestId: randomUUID(), question: '설치 상태가 어때요?', target: 'lead'}));
    const all = await f.call(tool('ask_ops', {requestId: randomUUID(), question: '설치 상태가 어때요?', target: 'all'}));
    expect(all.value.unavailable).toEqual(['2호']);
    expect(f.submitted.slice(0, 2).map(row => row.deviceId)).toEqual(['self', 'peer']);
    expect(f.submitted.slice(2).map(row => row.deviceId).sort()).toEqual(['peer', 'self']);
    expect(all.value.devices.map((row: {device: string}) => row.device)).toEqual(['1호', '3호']);
    expect(f.submitted.every(row => row.text.includes('읽기 전용'))).toBe(true);
    f.leadLost();
    const offline = await f.call(tool('ask_ops', {requestId: randomUUID(), question: '설치 상태가 어때요?', target: 'lead'}));
    expect(offline.error).toBe(true);
    expect(f.submitted).toHaveLength(4);
  } finally { f.close(); }
});

test('lead reassignment affects new requests and preserves the original recipient after a concurrent retry', async () => {
  const f = fixture();
  try {
    const requestId = randomUUID(), body = tool('ask_ops', {requestId, question: '설치 상태가 어때요?', target: 'lead'});
    await Promise.all([f.call(body), f.call(body)]);
    expect(f.submitted).toHaveLength(1);
    f.assignLocalLead();
    expect((await f.call(body)).value).toEqual({requestId, devices: [{device: '3호', state: 'completed', answer: 'OPS reply'}], unavailable: []});
    expect((await f.call(tool('get_ops_result', {requestId}))).value.devices[0].answer).toBe('OPS reply');
    expect((await f.call(tool('ask_ops', {requestId, question: '다른 질문', target: 'all'}))).error).toBe(true);
    const newId = randomUUID();
    const newRequest = await f.call(tool('ask_ops', {requestId: newId, question: '새 선임의 연결 상태가 어때요?', target: 'lead'}));
    expect(newRequest.value).toEqual({requestId: newId, devices: [{device: '1호', state: 'completed', answer: 'OPS reply'}], unavailable: []});
    const next = issueExternalOpsGrant(f.root, host, 'profile-A');
    expect((await f.call(tool('get_ops_result', {requestId}), next.token)).error).toBe(true);
    expect(f.submitted.map(row => row.deviceId)).toEqual(['peer', 'self']);
  } finally { f.close(); }
});

test('an unfinished OPS returns the original follow-up beside completed answers and sends nothing again', async () => {
  let peer: OpsRequestState = 'running';
  const f = fixture(deviceId => deviceId === 'peer' ? peer : 'completed');
  try {
    const requestId = randomUUID();
    const query = {requestId, question: '설치 상태가 어때요?', target: 'all'};
    const first = (await f.call(tool('ask_ops', {...query, waitMs: 0}))).value;
    expect(f.checked).toHaveLength(0);
    expect(first.followUp).toEqual({tool: 'get_ops_result', arguments: {requestId}});
    const mixed = (await f.call(tool(first.followUp.tool, {...first.followUp.arguments, waitMs: 0}))).value;
    expect(mixed).toEqual({requestId, devices: [
      {device: '1호', state: 'completed', answer: 'OPS reply'}, {device: '3호', state: 'running'},
    ], unavailable: ['2호'], followUp: first.followUp});
    peer = 'completed';
    const finished = (await f.call(tool('ask_ops', {...query, waitMs: 125}))).value;
    expect(finished.followUp).toBeUndefined();
    expect(finished.devices.map((device: {answer?: string}) => device.answer)).toEqual(['OPS reply', 'OPS reply']);
    expect(f.submitted).toHaveLength(2);
    expect(new Set(f.checked.map(row => row.requestId))).toEqual(new Set(f.submitted.map(row => row.requestId)));
  } finally { f.close(); }
});

test('a slow optional status read cannot hold the question response beyond its wait budget', async () => {
  const status = Promise.withResolvers<OpsRequestState>();
  const f = fixture(() => status.promise);
  try {
    const requestId = randomUUID();
    const result = (await f.call(tool('ask_ops', {requestId, question: '연결을 확인해 주세요.', target: 'lead', waitMs: 1000}))).value;
    expect(f.checked).toHaveLength(1);
    expect(result).toMatchObject({requestId, devices: [{device: '3호', state: 'queued'}], followUp: {tool: 'get_ops_result', arguments: {requestId}}});
    expect(f.submitted).toHaveLength(1);
  } finally {
    status.resolve('completed');
    f.close();
  }
});

test('the default wait returns a report that completes after the first three receipt checks', async () => {
  let reads = 0;
  const f = fixture(() => ++reads >= 4 ? 'completed' : 'running');
  try {
    const requestId = randomUUID();
    const result = (await f.call(tool('ask_ops', {requestId, question: '1호 업무보고를 확인해 주세요.', target: 'lead'}))).value;
    expect(result).toEqual({requestId, devices: [{device: '3호', state: 'completed', answer: 'OPS reply'}], unavailable: []});
    expect(f.submitted).toHaveLength(1);
    expect(f.checked).toHaveLength(4);
    expect(new Set(f.checked.map(row => row.requestId))).toEqual(new Set(f.submitted.map(row => row.requestId)));
  } finally { f.close(); }
}, 9000);

test('a lost admission receipt still offers lookup of the original request without submitting again', async () => {
  const f = fixture();
  try {
    const requestId = randomUUID();
    f.dropNextReceipt();
    const unknown = (await f.call(tool('ask_ops', {requestId, question: '설치 상태가 어때요?', target: 'lead', waitMs: 0}))).value;
    expect(unknown).toEqual({requestId, devices: [{device: '3호', state: 'unknown'}], unavailable: [],
      followUp: {tool: 'get_ops_result', arguments: {requestId}}});
    const completed = (await f.call(tool(unknown.followUp.tool, unknown.followUp.arguments))).value;
    expect(completed).toEqual({requestId, devices: [{device: '3호', state: 'completed', answer: 'OPS reply'}], unavailable: []});
    expect(f.submitted).toHaveLength(1);
    expect(f.checked[0]?.requestId).toBe(f.submitted[0]?.requestId);
  } finally { f.close(); }
});

test('an unknown receipt from a worker stops automatic follow-up unlike a missing receipt', async () => {
  const f = fixture(() => 'unknown');
  try {
    const requestId = randomUUID();
    const asked = (await f.call(tool('ask_ops', {requestId, question: '설치 상태가 어때요?', target: 'lead'}))).value;
    expect(asked).toEqual({requestId, devices: [{device: '3호', state: 'unknown'}], unavailable: []});
    expect(f.checked).toHaveLength(1);
    const after = (await f.call(tool('get_ops_result', {requestId}))).value;
    expect(after).toEqual(asked);
    expect(f.checked).toHaveLength(2);
    expect(f.submitted).toHaveLength(1);
  } finally { f.close(); }
});

test('a stalled optional authorization check shares the answer deadline and never starts a late lookup', async () => {
  const f = fixture();
  const grant = Promise.withResolvers<boolean>();
  let checks = 0;
  const active = () => ++checks === 3 ? grant.promise : Promise.resolve(true);
  try {
    const requestId = randomUUID();
    const result = await f.actions().ask('fixture-scope', {requestId, question: '연결을 확인해 주세요.', target: 'lead'},
      active, performance.now() + 1000);
    expect(result).toMatchObject({requestId, devices: [{device: '3호', state: 'queued'}], followUp: {tool: 'get_ops_result'}});
    expect(checks).toBe(4);
    grant.resolve(true);
    await Bun.sleep(0);
    expect(f.checked).toHaveLength(0);
  } finally {
    grant.resolve(false);
    f.close();
  }
});

test('answer checks stop when a person needs to act and reject invalid wait budgets', async () => {
  const f = fixture(() => 'needs-attention');
  try {
    const requestId = randomUUID();
    const query = {requestId, question: '연결을 확인해 주세요.', target: 'lead'};
    for (const waitMs of [-1, 12001, 500.5, '1000']) {
      expect((await f.call(tool('ask_ops', {...query, waitMs}))).error).toBe(true);
    }
    expect(f.submitted).toHaveLength(0);
    const result = (await f.call(tool('ask_ops', query))).value;
    expect(result.devices).toEqual([{device: '3호', state: 'needs-attention'}]);
    expect(result.followUp).toBeUndefined();
    expect(f.checked).toHaveLength(1);
  } finally { f.close(); }
});

test('question workers do not preapprove writes or task forwarding', () => {
  for (const agent of ['codex', 'claude'] as const) {
    const args = opsWorkerApprovalArgs(agent, false, true).join(' ');
    expect(args).toContain('agentstoz_use_complete_ops_request');
    for (const unavailable of ['create_project', 'start_workroom_session', 'submit_ops_request', 'start_ops_thread'])
      expect(args).not.toContain(unavailable);
  }
});

test('a separate HTTP client initializes, discovers tools and reads a receipt over a real socket', async () => {
  const f = fixture();
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: f.handler()});
  try {
    async function send(body: unknown, protocol?: string) {
      const response = await fetch(new URL('/mcp', server.url), {
        method: 'POST', body: JSON.stringify(body),
        headers: {Host: host, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + f.token, ...(protocol ? {'MCP-Protocol-Version': protocol} : {})},
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as any).result;
    }
    const {protocolVersion} = await send(rpc('initialize', {protocolVersion: '2025-11-25'}));
    const {tools} = await send(rpc('tools/list', {}), protocolVersion);
    expect(tools).toHaveLength(3);
    const requestId = randomUUID();
    const asked = await send(tool('ask_ops', {requestId, question: '시험 응답을 주세요.', target: 'lead'}), protocolVersion);
    expect(JSON.parse(asked.content[0].text)).toMatchObject({requestId, devices: [{device: '3호', state: 'completed', answer: 'OPS reply'}]});
    const result = await send(tool('get_ops_result', {requestId}), protocolVersion);
    expect(JSON.parse(result.content[0].text)).toMatchObject({requestId, devices: [{device: '3호', answer: 'OPS reply'}]});
    expect(f.submitted).toHaveLength(1);
  } finally { server.stop(true); f.close(); }
});

test('a known start refusal is visible to Vooy while private launch details stay on the host', async () => {
  for (const message of [OPS_QUESTION_MCP_FAILURES.timeout, 'private launch detail']) {
    const f = fixture(undefined, message);
    try {
      const requestId = randomUUID();
      await f.call(tool('ask_ops', {requestId, question: '시험 질문', target: 'lead'}));
      const result = (await f.call(tool('get_ops_result', {requestId}))).value;
      expect(result.requestId).toBe(requestId);
      expect(result.devices).toEqual([{device: '3호', state: 'failed',
        ...(message === OPS_QUESTION_MCP_FAILURES.timeout ? {message} : {})}]);
    } finally { f.close(); }
  }
});
