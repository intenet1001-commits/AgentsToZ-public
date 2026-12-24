import {afterEach, expect, test} from 'bun:test';
import {appendFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync} from 'node:fs';
import {COMPUTER_USE_EFFORT_MCP_TOOL} from '../src/computerUseEffortMcp';
import {COMPUTER_USE_AGENT_PATH} from '../src/computerUseProtocol';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {resolveConversationTargetAlias} from '../src/conversationTargetAlias';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {managedSessionNumber, selectManagedSessions} from '../src/managedSessionDirectory';
import {ManagedMcpSessions, readManagedMcpHeaders} from '../src/managedMcpSession';
import {CONTROL_PROFILE_HEADER} from '../src/controlProfileContract';
import {
  AGENT_MOBILE_CONFIRMATION_INSTANCE_HEADER, AGENT_MOBILE_CONFIRMATION_PATH, AGENT_MOBILE_CONFIRMATION_TOOL,
  parseAgentMobileConfirmationRequest,
} from '../src/agentMobileConfirmation';
import {parseServiceUseRequest} from '../src/serviceUseProtocol';
import {parseTavilyRequest, TAVILY_MCP_PATH, TAVILY_MCP_TOOL} from '../src/external-ai/tavilyProtocol';

const children: Bun.Subprocess[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
const homes: string[] = [];

test('a local MCP client finds Tavily and sends only the strict request to its loopback endpoint', async () => {
  const operations: string[] = [];
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe(TAVILY_MCP_PATH);
    expect(request.headers.get(CONTROL_PROFILE_HEADER)).toBe('a'.repeat(64));
    const input = parseTavilyRequest(await request.json());
    operations.push(input.operation);
    return Response.json({success: true, state: 'off'});
  }});
  servers.push(server);
  const client = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`, true);
  client.write({id: 1, method: 'initialize'});
  await within(client.read(1), 'MCP initialize did not answer');
  client.write({id: 2, method: 'tools/list'});
  const listed = (await within(client.read(2), 'MCP tools list did not answer')).value.result.tools;
  expect(listed).toContainEqual(TAVILY_MCP_TOOL);
  const call = async (id: number, args: object) => {
    client.write({id, method: 'tools/call', params: {name: TAVILY_MCP_TOOL.name, arguments: args}});
    return (await within(client.read(id), 'Tavily tool did not answer')).value;
  };
  const reply = await call(3, {operation: 'status'});
  expect(reply.result.structuredContent).toEqual({success: true, state: 'off'});
  expect((await call(4, {operation: 'status', deviceId: 'unrecognized'})).result.isError).toBe(true);
  expect(operations).toEqual(['status']);
});

test('a Codex iPhone request uses native MCP call metadata to bind an unnamed boundary', async () => {
  const bundleId = 'com.openai.codex';
  const threadId = '01800000-0000-7000-8000-000000001001';
  const turnId = '01800000-0000-7000-8000-000000001002';
  const conversation = '전체 대화 제목 · 모바일에서는 잘려 보임';
  const metadata = (nativeTurnId = turnId, sessionId = threadId) => ({
    threadId, sessionId,
    'x-codex-turn-metadata':{thread_id:threadId,session_id:threadId,turn_id:nativeTurnId},
  });
  let codexDesktopCaller = false;
  const requests: Record<string,unknown>[] = [];
  const server = Bun.serve({hostname:'127.0.0.1', port:0, async fetch(req) {
    expect(new URL(req.url).pathname).toBe(COMPUTER_USE_AGENT_PATH);
    requests.push(await req.json() as Record<string,unknown>);
    return Response.json({success:true,...(codexDesktopCaller?{codexDesktopCaller:true}:{})});
  }});
  servers.push(server);
  const client=startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`,true);
  const home=join(client.home,'.codex');
  mkdirSync(join(home,'sessions'),{recursive:true});
  const index=join(home,'session_index.jsonl');
  writeFileSync(index,JSON.stringify({id:threadId,thread_name:conversation})+'\n');
  const rollout=join(home,'sessions',`rollout-fixture-${threadId}.jsonl`);
  const row=(type:string,payload:object)=>JSON.stringify({type,timestamp:'2026-12-15T22:36:02.670Z',payload})+'\n';
  writeFileSync(rollout,row('session_meta',{id:threadId,originator:'Codex Desktop',model_provider:'openai',source:'vscode',thread_source:'user'})
    +row('event_msg',{type:'task_started',turn_id:turnId,turn_attribution:{turn_trigger:'remote_ios'}})
    +row('turn_context',{turn_id:turnId,model:'gpt-6.3-astra',effort:'xhigh'}));
  const call=async(id:number, input:object, meta:object|null=metadata())=>{
    client.write({id,method:'tools/call',params:{name:COMPUTER_USE_EFFORT_MCP_TOOL.name,arguments:input,...(meta?{_meta:meta}:{})}});
    return (await within(client.read(id),'Codex effort tool did not answer')).value.result;
  };
  expect((await call(10,{operation:'status'})).structuredContent).toEqual({success:true});
  codexDesktopCaller = true;
  expect((await call(1,{operation:'status'})).structuredContent).toMatchObject({
    currentTurnRuntime:{model:'gpt-6.3-astra',effort:'xhigh'},
    currentConversation:{bundleId,conversation,source:'codex-session-index'},
  });
  const boundary={operation:'boundary',bundleId,phase:'implementation',context:'Implement this provider change',requestId:'ios_boundary_1'};
  expect((await call(2,boundary)).isError).toBe(false);
  expect(requests[2]).toEqual({...boundary,operation:'effort-boundary',conversation,codexThreadId:threadId});
  expect((await call(3,{...boundary,conversation:'Another named chat',requestId:'ios_boundary_2'})).isError).toBe(false);
  expect(requests[3]).toEqual({...boundary,operation:'effort-boundary',conversation:'Another named chat',requestId:'ios_boundary_2'});
  const automatic={...boundary,automaticModel:true,requestId:'ios_boundary_3'};
  expect((await call(4,automatic)).isError).toBe(false);
  expect(requests[4]).toEqual({...automatic,operation:'effort-boundary',conversation,codexThreadId:threadId});
  const differentId = '01800000-0000-7000-8000-000000001003';
  for (const [index,meta] of [metadata(differentId),metadata(turnId,differentId),null].entries()) {
    expect((await call(20+index,{...automatic,requestId:'ios_stale_'+index},meta)).structuredContent)
      .toMatchObject({skipped:'target-unconfirmed'});
  }
  appendFileSync(index,JSON.stringify({id:'01800000-0000-7000-8000-000000001003',thread_name:conversation})+'\n');
  expect((await call(5,{...automatic,requestId:'ios_boundary_4'})).structuredContent).toMatchObject({skipped:'target-unconfirmed'});
  expect(requests).toHaveLength(5);
});

test('external and Workroom clients use the same mobile confirmation tool with separate connection proofs', async () => {
  let owner: string | null = null;
  const requestId = crypto.randomUUID();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe(AGENT_MOBILE_CONFIRMATION_PATH);
    expect(request.headers.get(CONTROL_PROFILE_HEADER)).toBe('a'.repeat(64));
    const instance = request.headers.get(AGENT_MOBILE_CONFIRMATION_INSTANCE_HEADER);
    expect(instance).toMatch(/^[0-9a-f]{64}$/);
    const input = parseAgentMobileConfirmationRequest(await request.json());
    expect(input?.requestId).toBe(requestId);
    if (input?.operation === 'request') owner = instance;
    return Response.json({ success: true, requestId, state: owner === instance
      ? (input?.operation === 'request' ? 'pending' : 'confirmed') : 'unknown' });
  } });
  servers.push(server);
  const endpoint = `http://127.0.0.1:${server.port}/api/agentstoz-use/action`;
  const outside = startMcp(endpoint, true);
  const workroom = startMcp(endpoint, true);
  const name = AGENT_MOBILE_CONFIRMATION_TOOL.name;
  for (const [client, app] of [[outside, 'Desktop'], [workroom, 'Workroom']] as const) {
    client.write({ id: 1, method: 'initialize', params: { clientInfo: { name: app } } });
    await client.read(1);
    client.write({ id: 2, method: 'tools/list' });
    expect((await client.read(2)).value.result.tools.some((tool: { name: string }) => tool.name === name)).toBe(true);
  }
  const call = async (client: typeof outside, id: number, operation: string) => {
    client.write({ id, method: 'tools/call', params: { name, arguments: { operation, requestId } } });
    const reply = (await within(client.read(id), 'mobile confirmation stalled')).value.result;
    expect(reply.isError).toBe(false);
    return reply.structuredContent.state;
  };
  expect(await call(outside, 3, 'request')).toBe('pending');
  expect(await call(workroom, 3, 'receipt')).toBe('unknown');
  expect(await call(outside, 4, 'receipt')).toBe('confirmed');
});

test('external agents discover another app catalog and invoke only its declared action through MCP',async()=>{
  const calls:any[]=[],actions=[{id:'booking.lookup',label:'예약 확인',effect:'read',fields:[{key:'reference',label:'예약 번호',type:'string',required:true}]}];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const body:any=await request.json();calls.push(body);expect(body.action).toBe('service-use');expect(body.portId).toBe('booking-project');
    const value=parseServiceUseRequest(body.serviceUse);
    if(value.operation==='status')return Response.json({success:true,performed:true,actions,tools:['app.invoke'],readiness:{enabled:true,memoryReady:true,tools:'verified',environmentReady:true,executionReady:true}});
    if(value.operation==='execute')expect(value.call).toEqual({role:'use',serviceKey:'default',tool:'app.invoke',input:{actionId:'booking.lookup',arguments:{reference:'known-booking-13'}}});
    return Response.json({success:true,performed:true,outcome:{state:'completed',message:'예약 확인',operationId:value.requestId}});
  }});servers.push(server);
  const mcp=startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);mcp.write({id:1,method:'initialize'});await mcp.read(1);
  mcp.write({id:2,method:'tools/list'});const tool=(await mcp.read(2)).value.result.tools.find((t:any)=>t.name==='agentstoz_use_service_operation');expect(JSON.stringify(tool.inputSchema)).toContain('app.invoke');
  const invoke=async(id:number,serviceUse:any)=>{mcp.write({id,method:'tools/call',params:{name:tool.name,arguments:{portId:'booking-project',serviceUse}}});return (await mcp.read(id)).value.result.structuredContent;};
  expect((await invoke(3,{operation:'status'})).actions).toEqual(actions);
  expect((await invoke(4,{operation:'execute',requestId:'booking-test-request',call:{role:'use',serviceKey:'default',tool:'app.invoke',input:{actionId:'booking.lookup',arguments:{reference:'known-booking-13'}}}})).outcome.state).toBe('completed');
  expect((await invoke(5,{operation:'receipt',requestId:'booking-test-request'})).outcome.operationId).toBe('booking-test-request');
  expect(calls.map(c=>c.serviceUse.operation)).toEqual(['status','execute','receipt']);mcp.child.stdin.end();expect(await mcp.child.exited).toBe(0);await mcp.reading;
});

test('an external MCP client discovers and calls the named product USE without an @ UI or DEV Workroom',async()=>{
  const calls:any[]=[],receipts=new Map<string,unknown>();
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const action:any=await request.json();calls.push(action);
    if(action.action==='resolve-target')return Response.json({success:true,performed:true,resolution:resolveConversationTargetAlias(action.targetAlias,[{id:'project-shadowloop',name:'ShadowLoop'}])});
    expect(action.action).toBe('service-use');expect(action.portId).toBe('project-shadowloop');
    const operation=parseServiceUseRequest(action.serviceUse);
    if(operation.operation==='status')return Response.json({success:true,performed:true,readiness:{enabled:true,memoryReady:true,tools:'verified',environmentReady:true,executionReady:true}});
    if(operation.operation==='execute')receipts.set(operation.requestId,{state:'completed',message:'synthetic application completed',materialId:'material-one'});
    return Response.json({success:true,performed:true,outcome:receipts.get(operation.requestId)});
  }});servers.push(server);
  const mcp=startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({id:1,method:'initialize'});await mcp.read(1);
  mcp.write({id:2,method:'tools/list'});
  const tools=(await mcp.read(2)).value.result.tools;
  expect(tools.find((t:any)=>t.name==='agentstoz_use_service_operation').description).toContain('ShadowLoop USE로 자료 만들어줘');
  const call=async(id:number,name:string,args:unknown)=>{mcp.write({id,method:'tools/call',params:{name,arguments:args}});return (await within(mcp.read(id),'USE MCP response missing')).value.result.structuredContent;};
  const resolved=await call(3,'agentstoz_use_resolve_target',{targetAlias:'ShadowLoop-USE'});
  expect(resolved.resolution).toMatchObject({projectId:'project-shadowloop',executionRole:'use'});
  const portId=resolved.resolution.projectId;
  expect((await call(4,'agentstoz_use_service_operation',{portId,serviceUse:{operation:'status'}})).readiness.executionReady).toBe(true);
  const serviceUse={operation:'execute',requestId:'external-use-request',call:{role:'use',serviceKey:'default',tool:'materials.generate',input:{text:'A short greeting.'}}};
  expect((await call(5,'agentstoz_use_service_operation',{portId,serviceUse})).outcome.state).toBe('completed');
  expect((await call(6,'agentstoz_use_service_operation',{portId,serviceUse:{operation:'receipt',requestId:serviceUse.requestId}})).outcome.materialId).toBe('material-one');
  expect(calls.map(c=>c.action)).toEqual(['resolve-target','service-use','service-use','service-use']);
  expect(calls.filter(c=>c.serviceUse?.operation==='execute')).toHaveLength(1);
  mcp.child.stdin.end();expect(await mcp.child.exited).toBe(0);await mcp.reading;
});

test('an MCP client discovers and resolves one existing managed session without launching anything', async () => {
  const candidate = {
    targetId: 'local-project', identity: 'codex-native-thread', agent: 'codex', title: 'Existing DEV',
    route: { surface: 'codex-app' as const, threadId: 'codex-native-thread' },
  };
  const actions: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = parseAgentsToZUseActionRequest(await request.json());
      actions.push(body.action);
      expect(body.portId).toBe('local-project');
      return Response.json({ success: true, performed: true, ...selectManagedSessions({
        storeId: 'fixture-store', projectId: body.portId!, targetIds: new Set(['local-project']),
        candidates: [candidate], sessionNumber: body.managedSessionNumber,
      }) });
    },
  });
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({ id: 1, method: 'initialize' });
  await mcp.read(1);
  mcp.write({ id: 2, method: 'tools/list' });
  const name = 'agentstoz_use_managed_sessions';
  expect((await mcp.read(2)).value.result.tools.some((tool: {name:string}) => tool.name === name)).toBe(true);
  const call = async (id: number, args: object) => {
    mcp.write({ id, method: 'tools/call', params: { name, arguments: { portId: 'local-project', ...args } } });
    return (await within(mcp.read(id), 'Managed session reply missing')).value.result;
  };
  const response = await call(3, {});
  expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
  const listed = response.structuredContent.sessions;
  expect(listed).toHaveLength(1);
  expect((await call(4, { sessionNumber: listed[0].sessionNumber })).structuredContent.sessions).toEqual(listed);
  expect(listed[0].route).toEqual(candidate.route);
  expect((await call(5, { memoryId: 'shared-memory' })).isError).toBe(true);
  expect(actions).toEqual(['managed-sessions', 'managed-sessions']);
});

test('initialized MCP clients from unrelated apps enroll with separate session identities', async () => {
  const registrations = new ManagedMcpSessions();
  const project = { projectId: 'team-project', targetId: 'team-project', root: resolve(import.meta.dir, '..'), title: 'Team' };
  const bound = new Set<string>();
  let resolveHandshakes!: () => void;
  const handshakes = new Promise<void>(resolve => { resolveHandshakes = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const action = parseAgentsToZUseActionRequest(await req.json());
    const connection = readManagedMcpHeaders(req.headers);
    expect(connection?.cwd).toBe(project.root);
    expect(req.headers.get(CONTROL_PROFILE_HEADER)).toBe('a'.repeat(64));
    if (!connection) return Response.json({ success: false }, { status: 400 });
    if (action.action === 'get-control-profile') {
      expect(registrations.bind(connection.instanceId, { ...project, title: connection.clientName! })).toBe(true);
      bound.add(connection.instanceId);
      if (bound.size === 2) resolveHandshakes();
      return Response.json({ success: true, performed: true });
    }
    const self = registrations.owned(connection.instanceId, project);
    return Response.json({ success: true, performed: true, selfSessionNumber: self && managedSessionNumber('fixture', project.projectId, self) });
  } });
  servers.push(server);
  const endpoint = `http://127.0.0.1:${server.port}/api/agentstoz-use/action`;
  const clients = ['Editor A', 'Terminal App B'].map(name => {
    const client = startMcp(endpoint, true);
    client.write({ id: 1, method: 'initialize', params: { clientInfo: { name, version: '1' } } });
    return client;
  });
  for (const client of clients) {
    await within(client.read(1), 'MCP initialize did not answer');
    client.write({ method: 'notifications/initialized' });
  }
  await within(handshakes, 'Both MCP connections did not enroll');
  const numbers = await Promise.all(clients.map(async client => {
    client.write({ id: 2, method: 'tools/call', params: { name: 'agentstoz_use_managed_sessions', arguments: { portId: project.projectId } } });
    const answer = (await within(client.read(2), 'Managed session directory did not answer')).value;
    return answer.result.structuredContent.selfSessionNumber;
  }));
  expect(numbers[0]).toMatch(/^atzs_[a-f0-9]{32}$/);
  expect(numbers[1]).toMatch(/^atzs_[a-f0-9]{32}$/);
  expect(numbers[0]).not.toBe(numbers[1]);
  expect(registrations.list(project).map(row => row.title).sort()).toEqual(['Editor A', 'Terminal App B']);
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    await child.exited.catch(() => undefined);
  }
  for (const server of servers.splice(0)) server.stop(true);
  for (const home of homes.splice(0)) rmSync(home, {recursive: true, force: true});
});

test('Hands shares local Computer Use identity, preserves holds and never accepts a remote target',async()=>{
  const calls:{operation:string;instance:string|null}[]=[];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const body=await request.json();
    if(new URL(request.url).pathname!=='/api/computer-use-agent')return Response.json({success:false},{status:404});
    calls.push({operation:body.operation,instance:request.headers.get('X-AgentsToZ-Computer-Instance')});
    return Response.json(body.operation==='hands-press'
      ?{success:false,state:'ambiguous',notice:'핸즈 · 버튼을 확인하세요.'}:{success:true});
  }});servers.push(server);
  const mcp=startMcp('http://127.0.0.1:'+server.port+'/api/agentstoz-use/action',true);
  mcp.write({id:1,method:'initialize',params:{clientInfo:{name:'fixture'}}});await mcp.read(1);
  const call=async (id:number,name:string,args:unknown)=>{
    mcp.write({id,method:'tools/call',params:{name,arguments:args}});
    return (await mcp.read(id)).value.result;
  };
  await call(2,'agentstoz_use_computer_session',{operation:'status'});
  const press={operation:'press',grant:'b'.repeat(64),epoch:1,bundleId:'com.example.app',label:'Next',requestId:'hands_test_1'};
  // A Hands hold is an answer the AI reads, not a tool error (1.161.0).
  expect(await call(3,'agentstoz_use_hands',press)).toMatchObject({isError:false,structuredContent:{state:'ambiguous'}});
  expect((await call(4,'agentstoz_use_hands',{...press,device:'other'})).isError).toBe(true);
  await call(5,'agentstoz_use_hands',{operation:'stop'});
  expect(calls.map(c=>c.operation)).toEqual(['scope-status','hands-press','hands-stop']);
  expect(new Set(calls.map(c=>c.instance)).size).toBe(1);
  mcp.child.stdin.end();expect(await mcp.child.exited).toBe(0);await mcp.reading;
});

function startMcp(endpoint: string,computerAccess=false) {
  const home = mkdtempSync(join(tmpdir(), 'agentstoz-mcp-stdio-'));
  homes.push(home);
  if(computerAccess){const folder=join(home,'app-data','control-profile');mkdirSync(folder,{recursive:true,mode:0o700});writeFileSync(join(folder,'access.json'),JSON.stringify({schemaVersion:1,profileId:'11111111-1111-4111-8111-111111111111',token:'a'.repeat(64)}),{mode:0o600});}
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts')], {
    cwd: resolve(import.meta.dir, '..'),
    env: {
      ...process.env,
      HOME: home,
      APP_DATA_DIR: join(home, 'app-data'),
      AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller',
      AGENTSTOZ_USE_ENDPOINT: endpoint,
      CODEX_THREAD_ID: '',
    },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  });
  children.push(child);
  const received = new Map<number, {value: any; at: number}>();
  const lines: any[] = [];
  const waiters = new Map<number, (value: {value: any; at: number}) => void>();
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, {stream: true});
      while (buffer.includes('\n')) {
        const newline = buffer.indexOf('\n');
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const value = JSON.parse(line);
        lines.push(value);
        const item = {value, at: performance.now()};
        received.set(value.id, item);
        waiters.get(value.id)?.(item);
        waiters.delete(value.id);
      }
    }
  })();
  const write = (request: Record<string, unknown>) => child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', ...request})}\n`);
  const read = (id: number): Promise<{value: any; at: number}> => {
    const existing = received.get(id);
    if (existing) return Promise.resolve(existing);
    return new Promise(resolve => waiters.set(id, resolve));
  };
  return {child, home, write, read, reading, lines};
}

function within<T>(promise: Promise<T>, message: string, timeoutMs = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    void promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

test('a Workroom wait does not block ping and EOF drains both replies', async () => {
  let waitAccepted!: () => void;
  let releaseWait!: () => void;
  const accepted = new Promise<void>(resolve => { waitAccepted = resolve; });
  const waitGate = new Promise<void>(resolve => { releaseWait = resolve; });
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    const action = await request.json() as {action: string};
    if (action.action === 'wait-workroom-session') {
      waitAccepted();
      await waitGate;
    }
    return Response.json({success: true, performed: true, action: action.action, effect: 'read-only'});
  }});
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({id: 1, method: 'initialize', params: {clientInfo: {name: 'stdio-test'}}});
  expect((await mcp.read(1)).value.result.serverInfo.name).toBe('agentstoz-use');
  mcp.write({id: 2, method: 'tools/call', params: {name: 'agentstoz_use_wait_workroom_session', arguments: {
    portId: 'fixture-project', sessionId: 'fixture-session', timeoutMs: 1000,
  }}});
  await accepted;
  const pingSentAt = performance.now();
  mcp.write({id: 3, method: 'ping'});
  mcp.child.stdin.end();
  let ping!: Awaited<ReturnType<typeof mcp.read>>;
  try {
    ping = await within(mcp.read(3), 'ping was blocked behind the Workroom wait');
  } finally {
    releaseWait();
  }
  const waited = await mcp.read(2);
  expect(ping.value.result).toEqual({});
  expect(waited.value.result.structuredContent.success).toBe(true);
  expect(ping.at).toBeLessThan(waited.at);
  console.info(`MCP ping while Workroom wait held: ${(ping.at - pingSentAt).toFixed(1)} ms`);
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
});

test('stdio bounds host calls and queue while keeping protocol requests responsive', async () => {
  let active = 0;
  let peak = 0;
  let allAccepted!: () => void;
  let releaseCalls!: () => void;
  const accepted = new Promise<void>(resolve => { allAccepted = resolve; });
  const callsGate = new Promise<void>(resolve => { releaseCalls = resolve; });
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    const action = await request.json() as {action: string};
    active += 1;
    peak = Math.max(peak, active);
    if (active === 15) allAccepted();
    await callsGate;
    active -= 1;
    return Response.json({success: true, performed: true, action: action.action, effect: 'read-only'});
  }});
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({id: 1, method: 'initialize'});
  await mcp.read(1);
  const count = 90;
  for (let id = 2; id < count + 2; id += 1) {
    mcp.write({id, method: 'tools/call', params: {name: 'agentstoz_use_list_projects', arguments: {}}});
  }
  await accepted;
  const protocolSentAt = performance.now();
  mcp.write({id: 100, method: 'ping'});
  mcp.write({id: 101, method: 'tools/list'});
  mcp.child.stdin.end();
  try {
    const protocol = await within(
      Promise.all([mcp.read(100), mcp.read(101)]),
      'MCP protocol requests were blocked at host-call capacity',
    );
    expect(protocol[0].value.result).toEqual({});
    expect(protocol[1].value.result.tools.length).toBeGreaterThan(0);
    console.info(`MCP ping/list at 15 occupied read slots: ${(Math.max(...protocol.map(item => item.at)) - protocolSentAt).toFixed(1)} ms`);
  } finally {
    releaseCalls();
  }
  const replies = await Promise.all(Array.from({length: count}, (_, index) => mcp.read(index + 2)));
  expect(replies.filter(reply => reply.value.result?.structuredContent?.success === true)).toHaveLength(78);
  expect(replies.filter(reply => reply.value.error?.code === -32000)).toHaveLength(12);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(15);
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
});

test('a reserved MCP slot serves ordered mutations behind sixteen long Workroom waits', async () => {
  let activeWaits = 0;
  let allWaitsAccepted!: () => void;
  let firstMutationAccepted!: () => void;
  let secondMutationAccepted!: () => void;
  let releaseWaits!: () => void;
  let releaseFirstMutation!: () => void;
  const waitsAccepted = new Promise<void>(resolve => { allWaitsAccepted = resolve; });
  const firstAccepted = new Promise<void>(resolve => { firstMutationAccepted = resolve; });
  const secondAccepted = new Promise<void>(resolve => { secondMutationAccepted = resolve; });
  const waitGate = new Promise<void>(resolve => { releaseWaits = resolve; });
  const mutationGate = new Promise<void>(resolve => { releaseFirstMutation = resolve; });
  const seen: string[] = [];
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    const action = await request.json() as {action: string; projectName?: string};
    if (action.action === 'wait-workroom-session') {
      activeWaits += 1;
      if (activeWaits === 15) allWaitsAccepted();
      await waitGate;
      return Response.json({success: true, performed: true, effect: 'read-only'});
    }
    if (action.action === 'create-project') {
      seen.push(action.projectName ?? '');
      if (action.projectName === 'First') {
        firstMutationAccepted();
        await mutationGate;
      } else secondMutationAccepted();
      return Response.json({success: true, performed: true, effect: 'created-local-project'});
    }
    return Response.json({success: true, performed: true, effect: 'read-only'});
  }});
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({id: 1, method: 'initialize'});
  await mcp.read(1);
  for (let id = 2; id < 18; id += 1) mcp.write({id, method: 'tools/call', params: {
    name: 'agentstoz_use_wait_workroom_session', arguments: {
      portId: 'fixture-project', sessionId: 'fixture-session', timeoutMs: 50_000,
    },
  }});
  await within(waitsAccepted, 'fifteen Workroom waits never reached the host');
  const create = (id: number, projectName: string) => mcp.write({id, method: 'tools/call', params: {
    name: 'agentstoz_use_create_project', arguments: {workspaceRootId: 'fixture-root', projectName},
  }});
  create(18, 'First');
  create(19, 'Second');
  try {
    await within(firstAccepted, 'the first mutation starved behind a queued read', 2_000);
    expect(activeWaits).toBe(15);
    expect(seen).toEqual(['First']);
    mcp.write({id: 20, method: 'ping'});
    expect((await within(mcp.read(20), 'ping was blocked by Workroom waits')).value.result).toEqual({});
    await Bun.sleep(20);
    expect(seen).toEqual(['First']);
    releaseFirstMutation();
    await within(secondAccepted, 'the second mutation starved behind a queued read', 2_000);
    expect(seen).toEqual(['First', 'Second']);
    expect(activeWaits).toBe(15);
  } finally {
    releaseFirstMutation();
    releaseWaits();
  }
  mcp.child.stdin.end();
  const replies = await Promise.all(Array.from({length: 18}, (_, index) => mcp.read(index + 2)));
  expect(replies.every(reply => reply.value.result?.structuredContent?.success === true)).toBe(true);
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
});

test('mutating MCP tools reach the host in input order', async () => {
  let firstAccepted!: () => void;
  let releaseFirst!: () => void;
  const accepted = new Promise<void>(resolve => { firstAccepted = resolve; });
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const seen: string[] = [];
  let active = 0;
  let peak = 0;
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    const action = await request.json() as {action: string; projectName: string};
    active += 1;
    peak = Math.max(peak, active);
    seen.push(action.projectName);
    if (action.projectName === 'First') {
      firstAccepted();
      await firstGate;
    }
    active -= 1;
    return Response.json({success: true, performed: true, action: action.action, effect: 'created-local-project'});
  }});
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`);
  mcp.write({id: 1, method: 'initialize'});
  await mcp.read(1);
  const create = (id: number, projectName: string) => mcp.write({id, method: 'tools/call', params: {
    name: 'agentstoz_use_create_project', arguments: {workspaceRootId: 'fixture-root', projectName},
  }});
  create(2, 'First');
  create(3, 'Second');
  await accepted;
  try {
    mcp.write({id: 4, method: 'ping'});
    await within(mcp.read(4), 'ping was blocked by a host mutation');
    await Bun.sleep(20);
    expect(seen).toEqual(['First']);
  } finally {
    releaseFirst();
  }
  mcp.child.stdin.end();
  const responses = await Promise.all([mcp.read(2), mcp.read(3)]);
  expect(responses.map(item => item.value.result.structuredContent.success)).toEqual([true, true]);
  expect(seen).toEqual(['First', 'Second']);
  expect(peak).toBe(1);
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
});

test('non-object JSON-RPC input returns errors and leaves the connection usable', async () => {
  const mcp = startMcp('http://127.0.0.1:1/api/agentstoz-use/action');
  mcp.child.stdin.write('null\n[]\n123\n');
  mcp.write({id: 1, method: 'ping'});
  mcp.child.stdin.end();
  expect((await within(mcp.read(1), 'MCP did not survive non-object JSON')).value.result).toEqual({});
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
  expect(mcp.lines.filter(line => line.id === null).map(line => line.error.code)).toEqual([-32600, -32600, -32600]);
});


test('computer-use MCP keeps its instance secret in a header, advertises only closed actions, and retires on EOF',async()=>{
  const calls:{path:string;body:any;instance:string|null;access:string|null}[]=[];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const body=await request.json(),instance=request.headers.get('X-AgentsToZ-Computer-Instance');
    calls.push({path:new URL(request.url).pathname,body,instance,access:request.headers.get('X-AgentsToZ-Control-Profile')});
    return Response.json({success:true,scope:'mcp-connection',grants:[],available:false});
  }});servers.push(server);
  const mcp=startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`,true);
  mcp.write({id:1,method:'initialize',params:{clientInfo:{name:'computer-test'}}});await mcp.read(1);
  mcp.write({id:2,method:'tools/list'});const tool=(await mcp.read(2)).value.result.tools.find((t:any)=>t.name==='agentstoz_use_computer');
  expect(tool.inputSchema.properties.operation.enum).not.toContain('approve');expect(tool.inputSchema.properties.operation.enum).not.toContain('catalog');
  mcp.write({id:3,method:'tools/call',params:{name:tool.name,arguments:{operation:'status'}}});const result=await mcp.read(3);
  expect(result.value.result.structuredContent.scope).toBe('mcp-connection');expect(calls).toHaveLength(1);
  expect(calls[0]!.path).toBe('/api/computer-use-agent');expect(calls[0]!.body).toEqual({operation:'status'});expect(calls[0]!.instance).toMatch(/^[a-f0-9]{64}$/);expect(calls[0]!.access).toBe('a'.repeat(64));
  expect(JSON.stringify(result)).not.toContain(calls[0]!.instance!);
  mcp.write({id:4,method:'tools/call',params:{name:tool.name,arguments:{operation:'status',caller:{sessionId:'forged'}}}});expect((await mcp.read(4)).value.result.isError).toBe(true);expect(calls).toHaveLength(1);
  mcp.child.stdin.end();expect(await mcp.child.exited).toBe(0);await mcp.reading;
  expect(calls.map(c=>c.body.operation)).toEqual(['status','disconnect']);expect(calls[1]!.instance).toBe(calls[0]!.instance);
});

test('a Codex app draft offers a separate Computer Use check on the current MCP connection', async () => {
  const calls: Record<string, unknown>[] = [];
  const server = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request) {
    const body = await request.json() as Record<string, unknown>;
    calls.push(body);
    if (body.action === 'open-code-app') {
      return Response.json({success:true,performed:true,agent:'codex',mode:'new',taskApplied:'prefilled'});
    }
    return Response.json({success:true,applicationTarget:{bundleId:'com.openai.codex',state:'own-host'}});
  }});
  servers.push(server);
  const mcp = startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`, true);
  mcp.write({id:1,method:'initialize'});
  await mcp.read(1);
  mcp.write({id:2,method:'tools/call',params:{name:'agentstoz_use_open_code_app',arguments:{
    portId:'fixture-project',agent:'codex',surface:'app',task:'검토 결과를 정리해 주세요.',
  }}});
  const draft = (await mcp.read(2)).value.result.structuredContent;
  expect(draft.taskSubmission).toMatchObject({
    state:'awaiting-submit',
    statusCall:{tool:'agentstoz_use_computer_session',arguments:{operation:'status',applicationBundleId:'com.openai.codex'}},
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({action:'open-code-app',mode:'new',surface:'app'});
  const {tool, arguments: args} = draft.taskSubmission.statusCall;
  mcp.write({id:3,method:'tools/call',params:{name:tool,arguments:args}});
  expect((await mcp.read(3)).value.result.structuredContent.applicationTarget.state).toBe('own-host');
  expect(calls.slice(1)).toEqual([{operation:'scope-status',applicationBundleId:'com.openai.codex'}]);
  mcp.child.stdin.end();
  expect(await mcp.child.exited).toBe(0);
  await mcp.reading;
});


test('a broken computer-use response explains unknown delivery without replaying the input',async()=>{
  const calls:any[]=[];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){calls.push(await request.json());return new Response('broken response');}});servers.push(server);
  const mcp=startMcp(`http://127.0.0.1:${server.port}/api/agentstoz-use/action`,true);
  mcp.write({id:1,method:'initialize',params:{clientInfo:{name:'computer-test'}}});await mcp.read(1);
  const input={operation:'press',grant:'b'.repeat(64),epoch:1,requestId:'fixture_unknown_1',observationId:'fixture_observation_1',element:'field1'};
  mcp.write({id:2,method:'tools/call',params:{name:'agentstoz_use_computer',arguments:input}});
  const result=(await within(mcp.read(2),'computer-use error response stalled')).value.result;
  expect(result.isError).toBe(true);expect(JSON.stringify(result)).toContain('입력을 다시 보내지 말고 같은 requestId로 receipt');
  expect(calls).toEqual([input]);mcp.child.stdin.end();expect(await mcp.child.exited).toBe(0);await mcp.reading;
  expect(calls).toEqual([input]);
});
