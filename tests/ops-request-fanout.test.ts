import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost,callerOpsRequestDispatch} from '../src/opsRequestHost';
import {createOpsRequestDispatch,handleOpsRequestMcpHttp} from '../src/opsRequestDispatch';
import {createCommunityControlExecutor} from '../src/agentDialogueControl';
import {AgentDialogueHostError} from '../src/agentDialogueHost';
import {OPS_REQUEST_MCP_TOOLS,opsRequestMcpBody} from '../src/opsRequestMcp';
import {OPS_FANOUT_HEADER,OPS_FANOUT_MAX_DEVICES,deriveFanoutRequestId,opsFanoutText} from '../src/opsRequestFanout';
import {opsRequestId,OpsRequestError} from '../src/opsRequestProtocol';
import {OPS_WORKER_PREAPPROVED_TOOLS} from '../src/opsWorkerToolApproval';
import {COMMUNITY_DEVICE_STALE_MS} from '../src/communityDeviceLiveness';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

// 2026-11-05: 「사용자가 커뮤니티에 있는 아젠투지 OPS들에게 물으면 OPS가 해당 기기들의 장기기억을 파악하여 답할 수 있게」.
// A fan-out is N ordinary OPS requests whose IDs are derived from one fanoutId, so a retry can never create a second task.

const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const NOW=Date.parse('2026-11-05T12:00:00Z');
const fresh=new Date(NOW-60_000).toISOString(),stale=new Date(NOW-COMMUNITY_DEVICE_STALE_MS-60_000).toISOString();
const self={endpointId:id(9),deviceId:'self',name:'3호 · Claude'};
function receiver(name:string,tag:string){
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-fanout-'));roots.push(dir);
  const launches:{prompt:string}[]=[];
  const host=new OpsRequestHost({store:new OpsRequestStore(dir,{read:async()=>Buffer.alloc(32,4),create:async()=>Buffer.alloc(32,4)}),
    binding:()=>({scope:`scope-${tag}`,targetId:'registered_ops',agent:'claude' as const}),peerActive:async()=>true,
    start:async(input:{prompt:string})=>{launches.push(input);return {id:`session_${tag}_${launches.length}`,targetId:'registered_ops',agent:'claude',state:'running',createdAt:new Date(NOW).toISOString(),exitCode:null,cols:100,rows:28} as AiTerminalSummary;},
    inspect:async()=>({state:'running' as const,awaitingAnswer:false}),now:()=>NOW});
  const execute=createCommunityControlExecutor({terminal:async()=>{throw Error('not used');},workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:'registered_ops',deviceName:name}),
    opsRequest:(request,from)=>host.receive(request,{...from,endpointId:from.endpointId!})});
  return {host,launches,execute};
}
function community(){
  const one=receiver('1호','one'),two=receiver('2호','two');
  const devices=[
    {endpointId:id(1),deviceId:'d1',displayName:'1호',kind:'ops' as const,lastSeenAt:fresh},
    {endpointId:id(2),deviceId:'d2',displayName:'2호',kind:'ops' as const,lastSeenAt:stale},
    {endpointId:id(3),deviceId:'d3',displayName:'4호 프로젝트',kind:'project' as const,lastSeenAt:fresh},
  ];
  const calls:{endpointId:string;request:Record<string,unknown>}[]=[];
  let failFor:string|null=null,failWith:unknown=null;
  const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:async()=>({inside:true,devices}),now:()=>NOW,sleep:async()=>{},
    call:async(endpointId,request)=>{calls.push({endpointId,request});
      if(endpointId===failFor)throw failWith;
      const peer=endpointId===id(1)?one:endpointId===id(2)?two:null;if(!peer)throw Error('no such peer');
      // Like the real control channel: a receiver refusal comes back as an answer carrying only its message.
      try{return {ok:true,body:await peer.execute(request,self)};}catch(error){return {ok:false,error:(error as Error).message};}}});
  return {one,two,devices,calls,dispatch,fail:(endpointId:string,error:unknown)=>{failFor=endpointId;failWith=error;}};
}

describe('derived request IDs',()=>{
  test('are UUIDv8, stable across retries and distinct per device and per fan-out',()=>{
    const a=deriveFanoutRequestId(id(100),id(1));
    expect(opsRequestId(a)).toBe(a);expect(a[14]).toBe('8');expect('89ab').toContain(a[19]!);
    expect(deriveFanoutRequestId(id(100),id(1))).toBe(a);
    expect(deriveFanoutRequestId(id(100),id(2))).not.toBe(a);
    expect(deriveFanoutRequestId(id(101),id(1))).not.toBe(a);
  });
  test('the question keeps the natural-language rule and the byte bound, with a fixed header',()=>{
    expect(opsFanoutText(' 최근 배포 상태는? ')).toBe(OPS_FANOUT_HEADER+'최근 배포 상태는?');
    expect(()=>opsFanoutText('/compact')).toThrow(OpsRequestError);
    expect(()=>opsFanoutText('가'.repeat(3400))).toThrow(OpsRequestError);
  });
});

describe('ask every community OPS',()=>{
  test('fresh OPS devices get one task each; stale and project-only devices are skipped and named',async()=>{
    const c=community(),fanoutId=id(200);
    const answer=await c.dispatch({operation:'ask',fanoutId,question:'이 기기에서 최근 고친 것을 알려줘'});
    expect((answer.devices as any[]).map(d=>[d.displayName,d.requestId,d.receipt?.state])).toEqual([['1호',deriveFanoutRequestId(fanoutId,id(1)),'queued']]);
    expect((answer.skipped as any[]).map(s=>[s.displayName,s.reason])).toEqual([['2호','stale'],['4호 프로젝트','no-ops']]);
    expect((answer.skipped as any[])[0].message).toContain('30분');
    expect(answer).toMatchObject({pending:1,answered:0,errors:0,waitAgain:true});
    await c.one.host.tick();
    expect(c.one.launches).toHaveLength(1);
    // The receiver sees the fixed header, then the question, and the memory-first worker prompt.
    expect(c.one.launches[0]!.prompt).toContain(JSON.stringify({task:OPS_FANOUT_HEADER+'이 기기에서 최근 고친 것을 알려줘'}));
    expect(c.one.launches[0]!.prompt).toContain('agentstoz_use_read_project_git');
    expect(c.two.launches).toHaveLength(0);
  });

  test('a retry with the same fanoutId creates nothing new anywhere; a named stale device is asked',async()=>{
    const c=community(),fanoutId=id(201),question='배포 준비 상태는?';
    await c.dispatch({operation:'ask',fanoutId,question,endpointIds:[id(1),id(2)]});
    await c.dispatch({operation:'ask',fanoutId,question,endpointIds:[id(1),id(2)]});
    await Promise.all([c.one.host.tick(),c.two.host.tick()]);
    const asked=(prompt:string)=>/요청 ID: (\S+)/.exec(prompt)?.[1];
    expect(c.one.launches.map(l=>asked(l.prompt))).toEqual([deriveFanoutRequestId(fanoutId,id(1))]);
    expect(c.two.launches.map(l=>asked(l.prompt))).toEqual([deriveFanoutRequestId(fanoutId,id(2))]);
    // Changing the question under the same fanoutId is refused by each receiver, never sent as a second task.
    const changed=await c.dispatch({operation:'ask',fanoutId,question:'다른 질문',endpointIds:[id(1)]});
    expect((changed.devices as any[])[0].error).toMatchObject({code:'OPS_REQUEST_FAILED',outcome:'answered'});
    await c.one.host.tick();expect(c.one.launches).toHaveLength(1);
  });

  test('one device failing is its own entry with its own outcome; the others proceed',async()=>{
    const c=community(),fanoutId=id(202);
    c.fail(id(2),new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','응답이 늦어 실행됐는지 알 수 없습니다.',504,'unknown'));
    const answer=await c.dispatch({operation:'ask',fanoutId,question:'상태 알려줘',endpointIds:[id(1),id(2)]});
    const [first,second]=answer.devices as any[];
    expect(first.receipt.state).toBe('queued');
    expect(second.error).toMatchObject({code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown'});
    expect(second.error.error).toContain('새 요청 ID로 보내지 말고');
    expect(answer).toMatchObject({pending:1,errors:1});
    c.fail(id(2),new AgentDialogueHostError('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','이 기기에 「에이전트 통신」 기능이 승인되지 않았습니다.',403,'not-sent'));
    const again=await c.dispatch({operation:'ask',fanoutId,question:'상태 알려줘',endpointIds:[id(2)]});
    expect((again.devices as any[])[0].error).toMatchObject({code:'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',outcome:'not-sent'});
    expect((again.devices as any[])[0].error.error).toContain('같은 요청 ID로 다시 보내도 됩니다');
  });

  test('a named device that is not a current member sends nothing at all',async()=>{
    const c=community();
    await expect(c.dispatch({operation:'ask',fanoutId:id(203),question:'상태?',endpointIds:[id(1),id(7)]})).rejects.toMatchObject({code:'OPS_REQUEST_TARGET'});
    expect(c.calls).toHaveLength(0);
  });

  test('wait reads each derived ID and returns every device’s own answer',async()=>{
    const c=community(),fanoutId=id(204);
    await c.dispatch({operation:'ask',fanoutId,question:'최근 커밋 요약해줘',endpointIds:[id(1),id(2)]});
    await Promise.all([c.one.host.tick(),c.two.host.tick()]);
    const capability=(prompt:string)=>prompt.match(/capability=([a-f0-9]{64})/)![1]!;
    await c.one.host.complete({requestId:deriveFanoutRequestId(fanoutId,id(1)),capability:capability(c.one.launches[0]!.prompt),state:'completed',
      result:'[프로젝트 DEV 기억] 「배포」: 어제 배포함.',evidence:'agentstoz_use_read_project_git log ab12cd34'});
    const answer=await c.dispatch({operation:'ask-wait',fanoutId,endpointIds:[id(1),id(2),id(7)],timeoutMs:0});
    const [one,two,gone]=answer.devices as any[];
    expect(one).toMatchObject({displayName:'1호',receipt:{state:'completed',result:'[프로젝트 DEV 기억] 「배포」: 어제 배포함.'}});
    expect(two.receipt.state).toBe('running');
    expect(gone.error).toMatchObject({code:'OPS_REQUEST_TARGET',outcome:'not-sent'});
    expect(answer).toMatchObject({answered:1,pending:1,errors:1,waitAgain:true});
    // Reads only: nothing was submitted by the wait.
    expect(c.calls.filter(call=>call.request.operation==='submit')).toHaveLength(2);
  });

  test('an OPS worker cannot fan out from a handed-over task',async()=>{
    const c=community();
    const host={workerSession:async()=>true,complete:async()=>{throw Error();}} as unknown as OpsRequestHost;
    const dispatch=callerOpsRequestDispatch(host,{devices:async()=>({inside:true,devices:c.devices}),call:async()=>{throw Error('must not send');}},'session_worker');
    await expect(dispatch({operation:'ask',fanoutId:id(205),question:'모두 상태?'})).rejects.toMatchObject({code:'OPS_REQUEST_FORWARD_DENIED'});
  });
});

describe('the tools',()=>{
  const tool=(name:string)=>OPS_REQUEST_MCP_TOOLS.find(t=>t.name===name)!;
  test('descriptions carry the flow and the rules; neither is pre-approved for a worker',()=>{
    expect(tool('agentstoz_use_ask_community_ops').description).toContain('explicitly asks');
    expect(tool('agentstoz_use_ask_community_ops').description).toContain('never a new fanoutId');
    expect(tool('agentstoz_use_wait_community_ops').description).toContain('Never resubmit');
    for(const name of ['agentstoz_use_ask_community_ops','agentstoz_use_wait_community_ops'])
      expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes(name)).toBe(false);
  });
  test('inputs: one fanoutId, a natural-language question, 1-8 distinct devices',()=>{
    expect(opsRequestMcpBody('agentstoz_use_ask_community_ops',{fanoutId:id(300),question:' 상태? '})).toEqual({operation:'ask',fanoutId:id(300),question:'상태?'});
    expect(()=>opsRequestMcpBody('agentstoz_use_ask_community_ops',{fanoutId:id(300),question:'상태?',endpointIds:[id(1),id(1)]})).toThrow();
    expect(()=>opsRequestMcpBody('agentstoz_use_ask_community_ops',{fanoutId:id(300),question:'상태?',endpointIds:Array.from({length:OPS_FANOUT_MAX_DEVICES+1},(_,i)=>id(i+1))})).toThrow();
    expect(()=>opsRequestMcpBody('agentstoz_use_ask_community_ops',{fanoutId:id(300),question:'!rm'})).toThrow();
    expect(()=>opsRequestMcpBody('agentstoz_use_wait_community_ops',{fanoutId:id(300)})).toThrow();
    expect(opsRequestMcpBody('agentstoz_use_wait_community_ops',{fanoutId:id(300),endpointIds:[id(1)]})).toEqual({operation:'ask-wait',fanoutId:id(300),endpointIds:[id(1)],timeoutMs:20000});
  });
  test('a refused fan-out says over MCP HTTP that nothing was sent',async()=>{
    const c=community();
    const response=await handleOpsRequestMcpHttp(new Request('http://127.0.0.1/api/agent-dialogue/ops-mcp',{method:'POST',
      body:JSON.stringify({operation:'ask',fanoutId:id(301),question:'상태?',endpointIds:[id(7)]})}),{authorize:()=>true,dispatch:c.dispatch});
    const body=await response.json() as Record<string,unknown>;
    expect(body).toMatchObject({success:false,code:'OPS_REQUEST_TARGET',outcome:'not-sent'});
    expect(body.error).toContain('같은 요청 ID로 다시 보내도 됩니다');
  });
});
