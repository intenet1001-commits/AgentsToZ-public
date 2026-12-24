import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';
import {createOpsRequestDispatch,handleOpsRequestMcpHttp} from '../src/opsRequestDispatch';
import {OpsRequestHost,callerOpsRequestDispatch} from '../src/opsRequestHost';
import {parseWorkroomCallerHint} from '../src/workroomCaller';import {OpsRequestStore} from '../src/opsRequestStore';
const roots:string[]=[];afterEach(()=>{roots.splice(0).forEach(r=>rmSync(r,{recursive:true,force:true}));});
const endpoint='40000000-0000-4000-8000-000000000001';
test('Codex, Claude, Hermes and agy MCP clients submit, wait and get the same receiving OPS result over HTTP',async()=>{
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-http-'));roots.push(root);const token='a'.repeat(64);
  mkdirSync(join(root,'control-profile'));writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token}),{mode:0o600});
  const launch:{prompt:string;requestId:string;agent:string}[]=[];
  const host=new OpsRequestHost({store:new OpsRequestStore(root,{read:async()=>Buffer.alloc(32,1),create:async()=>Buffer.alloc(32,1)}),
    binding:()=>({scope:'one-profile',targetId:'registered_ops',agent:'hermes'}),peerActive:async()=>true,
    start:async input=>{launch.push(input);return {id:'session_'+launch.length,targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:80,rows:24};},
    inspect:async()=>({state:'running',awaitingAnswer:false})});
  const dispatch=createOpsRequestDispatch({host,devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'target',displayName:'2호',kind:'ops'}]}),
    call:async(_e,request)=>({ok:true,body:{receipt:await host.receive(request,{endpointId:endpoint,deviceId:'source',name:'1호'})}})});
  let unauthorized=0;
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:req=>new URL(req.url).pathname==='/api/agent-dialogue/ops-mcp'
    ?handleOpsRequestMcpHttp(req,{authorize:value=>{if(value!==token)unauthorized++;return value===token;},dispatch}):new Response('not found',{status:404})});
  const env={APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  const call=async(name:string,args:Record<string,unknown>)=>{
    const reply=await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name,arguments:args}},env) as any;
    expect(reply.result.isError).toBe(false);return reply.result.structuredContent;
  };
  try{
    for(const agent of ['codex','claude','hermes','agy']){
      await handleAgentsToZUseMcpRequest({id:0,method:'initialize',params:{clientInfo:{name:agent}}},env);
      expect((await call('agentstoz_use_list_ops_devices',{})).devices[0].displayName).toBe('2호');
      const requestId=crypto.randomUUID();await call('agentstoz_use_submit_ops_request',{endpointId:endpoint,requestId,text:`${agent}의 상태 확인 요청`});
      await host.tick();expect(launch.at(-1)!.agent).toBe('hermes');
      const capability=launch.at(-1)!.prompt.match(/capability=([a-f0-9]{64})/)![1];
      await call('agentstoz_use_complete_ops_request',{requestId,capability,state:'completed',result:'정상 상태 확인',evidence:'대상 기기에서 실제 목록 확인'});
      const result=await call('agentstoz_use_wait_ops_request',{endpointId:endpoint,requestId,timeoutMs:0});
      expect(result.receipt.state).toBe('completed');expect(result.receipt.result).toBe('정상 상태 확인');expect(JSON.stringify(result)).not.toContain(capability);
    }
    const url=`http://127.0.0.1:${server.port}/api/agent-dialogue/ops-mcp`;
    expect((await fetch(url,{method:'POST',body:'{"operation":"devices"}'})).status).toBe(403);
    expect((await fetch(url,{method:'POST',headers:{Origin:'http://localhost:9000','X-AgentsToZ-Control-Profile':token},body:'{"operation":"devices"}'})).status).toBe(403);
    expect(unauthorized).toBeGreaterThan(0);expect(launch).toHaveLength(4);
  }finally{server.stop(true);}
});

test('the OPS MCP reports why a listed Windows receiver is unavailable before sending',async()=>{
  let remoteCalls=0,reason:'not-approved'|'check-unavailable'='not-approved';
  const dispatch=createOpsRequestDispatch({
    host:{complete:async()=>{throw Error('unexpected completion');}},
    devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'target',displayName:'2호',kind:'ops',
      platform:'win32',opsReceiveBlocked:reason}]}),
    call:async()=>{remoteCalls++;throw Error('the receiver is not approved');},
  });
  const authHeaders={'X-AgentsToZ-Control-Profile':'fixture'};
  const request=(body:Record<string,unknown>)=>handleOpsRequestMcpHttp(new Request('http://127.0.0.1/api/agent-dialogue/ops-mcp',
    {method:'POST',headers:authHeaders,body:JSON.stringify(body)}),{authorize:token=>token==='fixture',dispatch});
  const listed=await (await request({operation:'devices'})).json();
  expect(listed.devices[0]).toMatchObject({displayName:'2호',opsReceiveBlocked:'not-approved'});
  const submit={operation:'submit',endpointId:endpoint,requestId:crypto.randomUUID(),text:'연결 확인'};
  const refused=await (await request(submit)).json();
  expect(refused).toMatchObject({success:false,code:'OPS_REQUEST_RECEIVER_NOT_MAC',outcome:'not-sent'});
  expect(refused.error).toContain('OPS 등록 요청');
  expect(refused.error).toContain('Windows Hello');
  expect(refused.error).toContain('OPS 수신 활성화');
  reason='check-unavailable';
  const unavailable=await (await request(submit)).json();
  expect(unavailable).toMatchObject({success:false,code:'OPS_REQUEST_RECEIVER_NOT_MAC',outcome:'not-sent'});
  expect(unavailable.error).toContain('승인 목록을 지금 읽을 수 없어');
  expect(unavailable.error).not.toContain('OPS 등록 요청');
  expect(remoteCalls).toBe(0);
});

test('an older host with no OPS protocol is an error, never a successful task receipt',async()=>{
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-old-'));roots.push(root);mkdirSync(join(root,'control-profile'));
  writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token:'a'.repeat(64)}),{mode:0o600});
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:()=>Response.json({success:true})});
  try{const reply=await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name:'agentstoz_use_list_ops_devices',arguments:{}}},
    {APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`}) as any;
    expect(reply.result.isError).toBe(true);expect(reply.result.content[0].text).toContain('업데이트');
  }finally{server.stop(true);}
});

test('an authorized local OPS reads one received receipt without contacting the sender or changing the ledger',async()=>{
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-received-'));roots.push(root);
  const token='e'.repeat(64),sender=crypto.randomUUID(),otherSender=crypto.randomUUID(),requestId=crypto.randomUUID();
  mkdirSync(join(root,'control-profile'));writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token}),{mode:0o600});
  let scope='current-profile',launches=0,remoteCalls=0,deviceLists=0;
  const store=new OpsRequestStore(root,{read:async()=>Buffer.alloc(32,3),create:async()=>Buffer.alloc(32,3)});
  const host=new OpsRequestHost({store,binding:()=>({scope,targetId:'registered_ops',agent:'codex'}),peerActive:async()=>true,
    start:async input=>{launches++;return {id:'received_worker',targetId:input.targetId,agent:input.agent,state:'running',
      createdAt:new Date().toISOString(),exitCode:null,cols:80,rows:24};},
    inspect:async()=>({state:'running',awaitingAnswer:false})});
  const origin={endpointId:endpoint,deviceId:sender,name:'3호'};
  await host.receive({kind:'ops-request',operation:'submit',requestId,text:'원래 인계문 원문'},origin);
  await host.tick();
  const deps={devices:async()=>{deviceLists++;throw Error('The sender list is offline');},
    call:async()=>{remoteCalls++;throw Error('No remote calls are expected');}};
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:req=>handleOpsRequestMcpHttp(req,{authorize:value=>value===token,
    dispatch:callerOpsRequestDispatch(host,deps,parseWorkroomCallerHint(req.headers).sessionId)})});
  const env={APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  const args={receivedFromDeviceId:sender,requestId};
  const lookup=async(input:Record<string,unknown>,callerEnv:Record<string,string>=env)=>
    (await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name:'agentstoz_use_get_ops_request_result',arguments:input}},callerEnv) as any).result;
  try{
    const worker={...env,AGENTSTOZ_WORKROOM_SESSION_ID:'received_worker'};
    const workerRead=await lookup(args,worker);
    expect(JSON.parse(workerRead.content[0].text).data.code).toBe('OPS_REQUEST_PERMISSION');
    await host.complete({requestId,callerSessionId:'received_worker',state:'failed',result:'대상이 바빠 인계 실패',evidence:'보호된 입력창의 사유 확인'});
    const [before]=await store.list(scope);
    if(!before)throw Error('The original receipt was not recorded');
    for(let i=0;i<2;i++){
      const reply=await lookup(args);
      expect(reply.isError).toBe(false);
      expect(reply.structuredContent.receipt).toEqual(before.receipt);
      expect(JSON.stringify(reply)).not.toContain(before.token);
      expect(JSON.stringify(reply)).not.toContain(before.text);
    }
    expect((await store.list(scope))[0]).toEqual(before);
    expect(JSON.parse((await lookup({...args,receivedFromDeviceId:otherSender})).content[0].text).data.code).toBe('OPS_REQUEST_NOT_FOUND');
    expect((await lookup({...args,endpointId:endpoint})).isError).toBe(true);
    expect((await lookup({requestId})).isError).toBe(true);
    scope='another-profile';
    expect(JSON.parse((await lookup(args)).content[0].text).data.code).toBe('OPS_REQUEST_NOT_FOUND');
    for(const extra of [{}, {'X-AgentsToZ-Control-Profile':token,Origin:'http://localhost:9000'}]){
      const reply=await fetch(`http://127.0.0.1:${server.port}/api/agent-dialogue/ops-mcp`,{method:'POST',headers:extra as Record<string,string>,
        body:JSON.stringify({operation:'received-status',...args})});
      expect(reply.status).toBe(403);
    }
    expect([launches,remoteCalls,deviceLists]).toEqual([1,0,0]);
  }finally{server.stop(true);}
});

test('a receiving OPS worker hands in its result from its own Workroom and cannot forward the task to another device',async()=>{
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-worker-'));roots.push(root);const token='b'.repeat(64);
  mkdirSync(join(root,'control-profile'));writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token}),{mode:0o600});
  const launch:{prompt:string}[]=[];
  const host=new OpsRequestHost({store:new OpsRequestStore(root,{read:async()=>Buffer.alloc(32,2),create:async()=>Buffer.alloc(32,2)}),
    binding:()=>({scope:'one-profile',targetId:'registered_ops',agent:'codex'}),peerActive:async()=>true,
    start:async input=>{launch.push(input);return {id:'worker_session_'+launch.length,targetId:input.targetId,agent:input.agent,state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:80,rows:24};},
    inspect:async()=>({state:'running',awaitingAnswer:false})});
  const deps={devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'target',displayName:'2호',kind:'ops' as const}]}),
    call:async(_e:string,request:Record<string,unknown>)=>({ok:true,body:{receipt:await host.receive(request,{endpointId:endpoint,deviceId:'source',name:'1호'})}})};
  // The route resolves the caller from the headers the MCP server sends, as api-server does.
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:req=>handleOpsRequestMcpHttp(req,{authorize:value=>value===token,
    dispatch:callerOpsRequestDispatch(host,deps,parseWorkroomCallerHint(req.headers).sessionId)})});
  const base={APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  const call=async(env:Record<string,string>,name:string,args:Record<string,unknown>)=>
    (await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name,arguments:args}},env) as any).result;
  try{
    const requestId=crypto.randomUUID();
    expect((await call(base,'agentstoz_use_submit_ops_request',{endpointId:endpoint,requestId,text:'2호 상태 확인'})).isError).toBe(false);
    await host.tick();expect(launch).toHaveLength(1);
    const worker={...base,AGENTSTOZ_WORKROOM_SESSION_ID:'worker_session_1'};
    const forwarded=await call(worker,'agentstoz_use_submit_ops_request',{endpointId:endpoint,requestId:crypto.randomUUID(),text:'다른 기기에도 똑같이 맡겨줘'});
    expect(forwarded.isError).toBe(true);expect(JSON.stringify(forwarded)).toContain('OPS_REQUEST_FORWARD_DENIED');
    // Another Workroom's session cannot hand in this task's result without the capability.
    const foreign=await call({...base,AGENTSTOZ_WORKROOM_SESSION_ID:'other_session_9'},'agentstoz_use_complete_ops_request',{requestId,state:'completed',result:'완료',evidence:'확인'});
    expect(foreign.isError).toBe(true);
    const done=await call(worker,'agentstoz_use_complete_ops_request',{requestId,state:'completed',result:'정상 상태 확인',evidence:'대상 기기에서 실제 목록 확인'});
    expect(done.isError).toBe(false);expect(done.structuredContent.receipt.state).toBe('completed');
    expect(launch).toHaveLength(1);
  }finally{server.stop(true);}
});

test('the MCP answer says whether an OPS call reached the other device; only a proven not-sent is "not performed"',async()=>{
  const {AgentDialogueHostError}=await import('../src/agentDialogueHost');
  const {communityControlFailureText}=await import('../src/communityControlFailure');
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-outcome-'));roots.push(root);const token='c'.repeat(64);
  mkdirSync(join(root,'control-profile'));writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token}),{mode:0o600});
  let next:()=>Promise<Record<string,unknown>>=async()=>({ok:true});
  const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},
    devices:async()=>({inside:true,devices:[{endpointId:endpoint,deviceId:'target',displayName:'1호',kind:'ops'}]}),call:async()=>next()});
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch:req=>handleOpsRequestMcpHttp(req,{authorize:value=>value===token,dispatch})});
  const env={APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  const submit=async()=>{
    const reply=await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name:'agentstoz_use_submit_ops_request',
      arguments:{endpointId:endpoint,requestId:crypto.randomUUID(),text:'공증 프로필 이름을 알려줘'}}},env) as any;
    expect(reply.result.isError).toBe(true);return JSON.parse(reply.result.content[0].text);
  };
  try{
    next=async()=>{throw new AgentDialogueHostError('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',communityControlFailureText('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','agent')!,409,'not-sent');};
    const notSent=await submit();
    expect([notSent.outcome,notSent.performed,notSent.data.code]).toEqual(['not-sent',false,'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED']);
    expect(notSent.error).toContain('「에이전트 통신」');expect(notSent.error).toContain('상대 기기로 보내지 않았습니다.');
    next=async()=>{throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','요청이 실행됐는지는 알 수 없습니다.',504,'unknown');};
    const unknown=await submit();
    expect([unknown.outcome,'performed' in unknown,unknown.data.code]).toEqual(['unknown',false,'AGENT_DIALOGUE_CONTROL_TIMEOUT']);
    next=async()=>({ok:false,error:'대기 중인 작업이 너무 많습니다.'});
    const answered=await submit();
    expect([answered.outcome,'performed' in answered,answered.data.code]).toEqual(['answered',false,'OPS_REQUEST_FAILED']);
  }finally{server.stop(true);}
  // An older host sends no outcome: the answer keeps today's shape.
  const old=Bun.serve({port:0,hostname:'127.0.0.1',fetch:()=>Response.json({success:false,version:'ops-request-v1',code:'OPS_REQUEST_FAILED',error:'old'},{status:400})});
  try{
    const reply=await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name:'agentstoz_use_submit_ops_request',
      arguments:{endpointId:endpoint,requestId:crypto.randomUUID(),text:'질문'}}},{...env,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${old.port}/api/agentstoz-use/action`}) as any;
    const body=JSON.parse(reply.result.content[0].text);expect([body.performed,'outcome' in body]).toEqual([false,false]);
  }finally{old.stop(true);}
});

test('a submit whose call is cut off after the app took it is unknown, and only a refused connection is "not performed"',async()=>{
  const {createServer}=await import('node:net');
  const root=mkdtempSync(join(tmpdir(),'ops-mcp-cutoff-'));roots.push(root);const token='d'.repeat(64);
  mkdirSync(join(root,'control-profile'));writeFileSync(join(root,'control-profile','access.json'),JSON.stringify({schemaVersion:1,profileId:crypto.randomUUID(),token}),{mode:0o600});
  const call=async(port:number,name:string,args:Record<string,unknown>)=>{
    const reply=await handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name,arguments:args}},
      {APP_DATA_DIR:root,HOME:root,AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${port}/api/agentstoz-use/action`}) as any;
    expect(reply.result.isError).toBe(true);return JSON.parse(reply.result.content[0].text);
  };
  const submit={endpointId:endpoint,requestId:crypto.randomUUID(),text:'공증 프로필 이름을 알려줘'};
  // The app read the request, then the connection died before any answer (a restart mid-wait).
  const cut=createServer(socket=>socket.once('data',()=>socket.destroy()));
  await new Promise<void>(resolve=>cut.listen(0,'127.0.0.1',()=>resolve()));
  const cutPort=(cut.address() as {port:number}).port;
  try{
    const lost=await call(cutPort,'agentstoz_use_submit_ops_request',submit);
    expect([lost.outcome,'performed' in lost,lost.data.code]).toEqual(['unknown',false,'OPS_REQUEST_UNCONFIRMED']);
    expect(lost.error).toContain('같은 ID');
    const asked=await call(cutPort,'agentstoz_use_ask_community_ops',{fanoutId:crypto.randomUUID(),question:'공증 프로필 이름은?'});
    expect([asked.outcome,'performed' in asked]).toEqual(['unknown',false]);
    // A read changes nothing on the other device: it keeps today's answer.
    const status=await call(cutPort,'agentstoz_use_get_ops_request_result',{endpointId:endpoint,requestId:submit.requestId});
    expect([status.performed,'outcome' in status]).toEqual([false,false]);
  }finally{cut.close();}
  // Nothing listens: the app never got the request.
  const refused=await call(1,'agentstoz_use_submit_ops_request',submit);
  expect([refused.performed,'outcome' in refused]).toEqual([false,false]);
});
