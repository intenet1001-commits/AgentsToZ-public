import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {OpsRequestReceipt} from '../src/opsRequestProtocol';
import type {OpsSentFanout,OpsSentFanoutDevice} from '../src/opsSentLedgerModel';
import {ROOM_FANOUT_MAX_BYTES,ROOM_FANOUT_MAX_DEVICES,ROOM_POLL_MID_MS} from '../src/agentstozRoomsTimeline';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {workroomEffortUnsupported} from '../src/workroomEffortView';
import {REMOTE_COMMUNITY_ASK_ACTION,REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL,REMOTE_COMMUNITY_ASK_COST,REMOTE_COMMUNITY_ASK_HINT,REMOTE_COMMUNITY_ASK_MAX_BYTES,
  REMOTE_COMMUNITY_ASK_MAX_DEVICES,REMOTE_COMMUNITY_ASK_RATE_LIMITED,REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE,REMOTE_COMMUNITY_ASKS_ACTION,REMOTE_COMMUNITY_ASKS_LIMIT,
  normalizeRemoteCommunityAsks,remoteCommunityAskQuestion} from '../src/remoteCommunityAsks';
import {REMOTE_COMMUNITY_ASKS_BUDGET_BYTES,createPhoneHallFollower,remoteCommunityAsks} from '../src/remoteCommunityAsksHost';

// 2026-11-09, 「전체방 대화창은 없는거같은데 모바일에서」 → 「Mac과 똑같이」: the phone's 전체방 asks every OPS through the Mac it
// is connected to, and shows that Mac's newest questions with each device's own answer.
const NOW=Date.parse('2026-11-09T07:00:00Z');
const id=(n:number)=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const receipt=(n:number,state:OpsRequestReceipt['state'],extra:Partial<OpsRequestReceipt>={}):OpsRequestReceipt=>
  ({version:'ops-request-v1',requestId:id(n),state,createdAt:NOW,updatedAt:NOW,windowOpened:true,...extra});
const device=(n:number,extra:Partial<OpsSentFanoutDevice>={}):OpsSentFanoutDevice=>
  ({endpointId:id(900+n),deviceId:`d${n}`,displayName:`${n}호`,requestId:id(700+n),...extra});
const fanout=(n:number,extra:Partial<OpsSentFanout>={}):OpsSentFanout=>
  ({kind:'fanout',fanoutId:id(n),question:`질문 ${n}`,createdAt:NOW-n*60_000,updatedAt:NOW-n*60_000,devices:[],skipped:[],asked:true,...extra});
const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length;
const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');

describe('the Mac answers with its newest questions, in its own words',()=>{
  test('newest first, at most three, each device on its own line with the Mac window’s labels',()=>{
    const rows=[
      fanout(1,{devices:[device(1,{receipt:receipt(1,'completed',{agent:'claude',result:'1호는 v2689입니다.',evidence:'git log'})}),device(2,{receipt:receipt(2,'running')})]}),
      fanout(2,{devices:[device(1,{receipt:receipt(11,'completed',{result:'끝'})})]}),
      fanout(3),fanout(4),
    ];
    const {asks}=remoteCommunityAsks(rows,NOW);
    expect(asks.map(a=>a.fanoutId)).toEqual([id(1),id(2),id(3)]);
    expect(asks).toHaveLength(REMOTE_COMMUNITY_ASKS_LIMIT);
    const [first,second]=asks;
    expect(first!.label).toBe('답 1/2 · 기다리는 중');
    expect(first!.settled).toBe(false);
    expect(first!.devices.map(d=>[d.name,d.label,d.tone])).toEqual([['1호','완료 · claude','ok'],['2호','처리 중','pending']]);
    expect(first!.devices[0]).toMatchObject({result:'1호는 v2689입니다.',evidence:'git log'});
    expect(second!.label).toBe('답 1/1 · 모든 기기 답 확인');
    expect(second!.settled).toBe(true);
    // A fan-out nobody received is counted, never shown as answered.
    expect(asks[2]!.label).toBe('물은 기기 없음');
  });

  test('a call that failed before its list offers the Mac’s 「같은 질문 다시 보내기」 under the same ID',()=>{
    const failed=fanout(1,{asked:undefined,failure:{code:'OPS_REQUEST_OUTCOME_UNKNOWN',outcome:'unknown',message:'상대가 늦었습니다.',at:NOW}});
    const [ask]=remoteCommunityAsks([failed],NOW).asks;
    expect(ask).toMatchObject({fanoutId:id(1),label:'접수 미확정',canResend:true,question:'질문 1'});
    expect(ask!.questionCut).toBeUndefined();
  });

  test('long answers are cut to fit one phone answer; a cut question cannot be resent from the phone',()=>{
    const long='가'.repeat(4000);
    const devices=Array.from({length:ROOM_FANOUT_MAX_DEVICES},(_,i)=>device(i+1,{receipt:receipt(i+1,'completed',{result:long,evidence:long,message:long})}));
    const skipped=Array.from({length:16},(_,i)=>({endpointId:id(800+i),deviceId:`s${i}`,displayName:`${i}호`,reason:'stale',message:long}));
    const failed=fanout(2,{asked:undefined,question:long,failure:{code:'X',outcome:'not-sent',message:long,at:NOW}});
    const value=remoteCommunityAsks([fanout(1,{question:long,devices,skipped}),failed,fanout(3,{question:long,devices,skipped})],NOW);
    expect(bytes(value)).toBeLessThanOrEqual(REMOTE_COMMUNITY_ASKS_BUDGET_BYTES);
    expect(value.asks.length).toBeGreaterThanOrEqual(1);
    for(const ask of value.asks){
      expect(ask.questionCut).toBe(true);
      expect(ask.canResend).toBe(false);
      for(const d of ask.devices)expect(d.cut).toBe(true);
    }
    // The phone's strict read and its 8,500-byte answer both hold it.
    const result=normalizeMobileWorkspaceResult({kind:'workspace',action:REMOTE_COMMUNITY_ASKS_ACTION,communityAsks:value});
    expect(result.communityAsks).toEqual(value);
    expect(bytes(result)).toBeLessThanOrEqual(8500);
  });
});

describe('the phone reads only what it can show',()=>{
  const ask={fanoutId:id(1),question:'q',at:NOW,label:'답 0/1 · 기다리는 중',tone:'pending',settled:false,canResend:false,devices:[{name:'1호',label:'실행 중',tone:'pending'}],skipped:[]};
  test('a well-formed answer passes; anything else refuses the whole answer',()=>{
    expect(normalizeRemoteCommunityAsks({asks:[ask]})).toEqual({asks:[ask]} as never);
    for(const bad of [
      {asks:[{...ask,extra:1}]},
      {asks:[{...ask,tone:'green'}]},
      {asks:[ask,{...ask}]},
      {asks:[ask,{...ask,fanoutId:id(2)},{...ask,fanoutId:id(3)},{...ask,fanoutId:id(4)}]},
      {asks:[{...ask,questionCut:true,canResend:true}]},
      {asks:[{...ask,question:'a\u0000b'}]},
      {asks:[{...ask,fanoutId:'not-a-uuid'}]},
      {asks:[{...ask,devices:[{name:'1호',label:'x',tone:'ok',secret:'y'}]}]},
      {asks:[ask],more:true},
    ])expect(()=>normalizeRemoteCommunityAsks(bad)).toThrow('모든 OPS에 묻기 응답 형식이 올바르지 않습니다.');
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:REMOTE_COMMUNITY_ASKS_ACTION,communityAsks:{asks:[]},community:{}})).toThrow();
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'community.read',communityAsks:{asks:[]}})).toThrow();
  });
});

describe('the request: one question under an ID the phone keeps',()=>{
  const base={operation:'workspace',requestId:'request_ask_0001',targetId:'control_ops_1'} as const;
  test('community.ask takes a fan-out ID and a natural-language question within the phone’s size',()=>{
    const request=normalizeMobileWorkspaceRequest({...base,workspace:{action:REMOTE_COMMUNITY_ASK_ACTION,fanoutId:id(1),question:'  지금 버전은?  '}});
    expect(request.workspace).toEqual({action:'community.ask',fanoutId:id(1),question:'지금 버전은?'});
    expect(normalizeMobileWorkspaceRequest({...base,workspace:{action:REMOTE_COMMUNITY_ASKS_ACTION}}).workspace).toEqual({action:'community.asks'});
    const receipt=normalizeMobileWorkspaceRequest({...base,workspace:{action:REMOTE_COMMUNITY_ASKS_ACTION,fanoutId:id(1)}});
    expect(receipt.workspace).toEqual({action:'community.asks',fanoutId:id(1)});
    expect(isBackgroundTerminalRequest(receipt)).toBe(true);
    expect(readOnlyTerminalProbe(receipt)).toBe(true);
    for(const workspace of [
      {action:'community.ask',question:'q'},
      {action:'community.ask',fanoutId:'abc',question:'q'},
      {action:'community.ask',fanoutId:id(1),question:'/effort high'},
      {action:'community.ask',fanoutId:id(1),question:''},
      {action:'community.ask',fanoutId:id(1),question:'가'.repeat(1001)},
      {action:'community.ask',fanoutId:id(1),question:'q',text:'q'},
      {action:'community.asks',fanoutId:'abc'},
      {action:'community.asks',fanoutId:id(1),question:'unexpected write'},
    ])expect(()=>normalizeMobileWorkspaceRequest({...base,workspace})).toThrow();
    // Within the Mac's own fan-out size, and the request within the phone's 8,500-byte envelope.
    expect(REMOTE_COMMUNITY_ASK_MAX_BYTES).toBeLessThan(ROOM_FANOUT_MAX_BYTES);
    expect(remoteCommunityAskQuestion('a'.repeat(REMOTE_COMMUNITY_ASK_MAX_BYTES))).toHaveLength(REMOTE_COMMUNITY_ASK_MAX_BYTES);
    expect(REMOTE_COMMUNITY_ASK_MAX_DEVICES).toBe(ROOM_FANOUT_MAX_DEVICES);
  });

  test('reading the cards is a background probe an older Mac may refuse; asking is something the person pressed',()=>{
    const asks={...base,workspace:{action:REMOTE_COMMUNITY_ASKS_ACTION}} as never;
    const ask={...base,workspace:{action:REMOTE_COMMUNITY_ASK_ACTION,fanoutId:id(1),question:'q'}} as never;
    expect(isBackgroundTerminalRequest(asks)).toBe(true);
    expect(readOnlyTerminalProbe(asks)).toBe(true);
    expect(isBackgroundTerminalRequest(ask)).toBe(false);
    expect(readOnlyTerminalProbe(ask)).toBe(false);
    // An older Mac's strict request check is how the phone learns to hide the composer.
    expect(workroomEffortUnsupported(new Error('모바일 작업 요청 형식이 올바르지 않습니다.'))).toBe(true);
    expect(workroomEffortUnsupported(new Error('아젠투지 총괄(OPS) 프로젝트를 대상으로 해야 커뮤니티를 쓸 수 있습니다.'))).toBe(false);
  });
});

describe('the gateway',()=>{
  function fixture(){
    const calls={perform:0,forward:0};
    const gateway=createMobileWorkspaceGateway({
      terminal:async()=>({sessions:[]}),active:()=>true,
      resolve:async()=>[{controlId:'control_ops_1',runtimeTargetId:'runtime_ops_1'}],
      consent:async()=>({targetIds:new Set(['runtime_ops_1']),workspaceScopes:[],isActive:()=>true,requestOwner:'device_1234'}),
      perform:async(request:{workspace:{action:string}})=>{calls.perform++;return {kind:'workspace',action:request.workspace.action,communityAsks:{asks:[]}};},
      opsRuntimeTargetId:()=>'runtime_ops_1',
      forward:async()=>{calls.forward++;throw new Error('forward must not run');},
    } as never);
    return {gateway,calls};
  }
  test('another community Mac never fans out for this phone',async()=>{
    const {gateway,calls}=fixture();
    for(const workspace of [{action:REMOTE_COMMUNITY_ASK_ACTION,fanoutId:id(1),question:'q'},{action:REMOTE_COMMUNITY_ASKS_ACTION}])
      await expect(gateway({operation:'workspace',requestId:'request_ask_0002',targetId:'control_ops_1',workspace} as never,[],'owner',()=>true,'device_ref_1ho'))
        .rejects.toThrow(REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL);
    expect(calls).toEqual({perform:0,forward:0});
  });
  test('asks have their own small budget: each one starts a task on every Mac it reaches',async()=>{
    const {gateway,calls}=fixture();
    const ask=(n:number)=>gateway({operation:'workspace',requestId:`request_ask_${1000+n}`,targetId:'control_ops_1',
      workspace:{action:REMOTE_COMMUNITY_ASK_ACTION,fanoutId:id(n),question:'q'}} as never,[],'owner');
    for(let n=0;n<REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE;n++)await ask(n);
    await expect(ask(99)).rejects.toThrow(REMOTE_COMMUNITY_ASK_RATE_LIMITED);
    // Reading the cards is not counted against it.
    await gateway({operation:'workspace',requestId:'request_asks_0001',targetId:'control_ops_1',workspace:{action:REMOTE_COMMUNITY_ASKS_ACTION}} as never,[],'owner');
    expect(calls.perform).toBe(REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE+1);
  });
});

describe('while the phone looks, the Mac reads the waiting devices again — and sends nothing',()=>{
  test('the Mac window’s pacing: unsettled fan-outs only, one read at a time, the same fanoutId',async()=>{
    let now=NOW;
    const waits:{fanoutId:string;endpointIds:string[]}[]=[];
    let release=()=>{};
    const follow=createPhoneHallFollower(target=>{waits.push(target);return new Promise<void>(resolve=>{release=resolve;});},()=>now);
    const waiting=fanout(1,{createdAt:NOW-10*60_000,devices:[device(1,{receipt:receipt(1,'running')}),device(2,{receipt:receipt(2,'completed')})]});
    const done=fanout(2,{createdAt:NOW-10*60_000,devices:[device(1,{receipt:receipt(3,'completed')})]});
    follow([waiting,done]);
    expect(waits).toEqual([{fanoutId:id(1),endpointIds:[id(901)]}]);
    follow([waiting,done]);
    expect(waits).toHaveLength(1);
    release();await Promise.resolve();await Promise.resolve();
    follow([waiting,done]);
    expect(waits).toHaveLength(1);
    now+=ROOM_POLL_MID_MS;
    follow([waiting,done]);
    expect(waits).toHaveLength(2);
  });
});

describe('the same path as the Mac window',()=>{
  test('the Mac asks through its own dispatch, writes ahead, and answers from its ledger behind the OPS gate',()=>{
    const server=read('api-server.ts');
    const start=server.indexOf("if(action==='community.ask'||action==='community.asks'){");
    expect(start).toBeGreaterThan(0);
    const handler=server.slice(start,server.indexOf("if(action==='community.status'||action==='community.read'||action==='community.send'){",start));
    expect(handler).toContain("if(!ops||targetId!==ops)throw new Error('아젠투지 총괄(OPS) 프로젝트를 대상으로 해야 커뮤니티를 쓸 수 있습니다.');");
    expect(handler).toContain("await dispatchOpsRequest({operation:'ask',fanoutId,question},active,undefined,{scope,intent})");
    expect(handler).toContain("phoneRoomFanout(fanoutId,phoneRoomTaskScope(owner),Date.now())");
    expect(handler).toContain("opsSentLedger.page({kind:'fanout',limit:REMOTE_COMMUNITY_ASKS_LIMIT})");
    expect(handler).toContain('그대로 다시 보내면 기기마다 같은 요청 ID로 묻습니다.');
    expect(server).toContain("createPhoneHallFollower(target=>dispatchOpsRequest({operation:'ask-wait',fanoutId:target.fanoutId,endpointIds:target.endpointIds,timeoutMs:0}))");
  });
  test('the phone hides the composer for an older Mac and shares the Mac window’s question help',()=>{
    const panel=read('src/RemoteCommunityPanel.tsx'),mac=read('src/AgentsToZRoomsApp.tsx');
    expect(panel).toContain('if(workroomEffortUnsupported(e)){setAsksSupported(false);');
    expect(panel).toContain('{asksSupported===true&&<div className="remote-community-ask-compose"');
    expect(panel).not.toContain('requestId:crypto.randomUUID()');
    // The Mac's 전체방 adds @ routing (P2, 2026-11-29); the phone gets it with P3. The read-only sentence stays one constant.
    expect(mac).toContain("placeholder={mode==='ask'?`@3호처럼 부르면 그 기기에만 묻습니다 · ${REMOTE_COMMUNITY_ASK_HINT}`");
    expect(mac).toContain('Mac 모두 · 최대 ${ROOM_FANOUT_MAX_DEVICES}대)마다 OPS 작업을 하나씩 시작해 기기별 답을 받습니다. 각 기기의 AI 사용량이 듭니다.');
    expect(REMOTE_COMMUNITY_ASK_COST).toBe(`물을 수 있는 Mac마다 OPS 작업을 하나씩 시작해(최대 ${ROOM_FANOUT_MAX_DEVICES}대) 기기별 답을 받습니다. 각 기기의 AI 사용량이 듭니다.`);
    const css=read('src/remote-control-portal.css');
    expect(css).toMatch(/@media \(max-width:640px\), \(pointer:coarse\) \{\n \.remote-community-ask-draft \{ font-size: 16px; \}/);
  });
});
