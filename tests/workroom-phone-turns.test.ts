import {describe,expect,test} from 'bun:test';
import {WorkroomPhoneTurnsRecorder,WORKROOM_PHONE_TURNS_SESSIONS} from '../src/workroomPhoneTurnsRecorder';
import {workroomTurnsWorkspace,workroomConversationIsLive,WORKROOM_CONVERSATION_BYTES,WORKROOM_CONVERSATION_TURNS,WORKROOM_TURNS_ACTION,WORKROOM_TURNS_RUNTIME_ACTION,WORKROOM_TURNS_ACTIVE_ACTION,WORKROOM_TURNS_PENDING_ACTION,WORKROOM_TURNS_LIVE_ACTION,WORKROOM_TURNS_ACTIONS,WORKROOM_LIVE_BYTES,normalizeWorkroomConversation,workroomConversationWire,workroomConversationLiveWire,workroomLiveWire,workroomLiveTurnsBudget,workroomLiveLine,type WorkroomSessionLive,type WorkroomTurnsAction} from '../src/workroomPhoneTurnsProtocol';
import {buildWorkroomTurnTimeline} from '../src/workroomTurnModel';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {createWorkroomConversationRequest,laterSameRequest,workroomConversationFailure,WORKROOM_CONVERSATION_OLD_MAC} from '../src/WorkroomPhoneConversation';
import {AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from '../src/aiTerminalProtocol';
import {REMOTE_CONTROL_PROTOCOL_VERSION} from '../src/remoteControlProtocol';

const S='11111111-1111-4111-8111-111111111111';
const t0=Date.parse('2026-12-01T09:00:00.000Z');
const ev=(state:string,since:number,turn:number,exact=true,extra:Record<string,unknown>={})=>({sessionId:S,state,since,turn,exact,source:exact?'transcript':'screen',...extra}) as any;

function twoTurns(){
  const r=new WorkroomPhoneTurnsRecorder();
  r.observe(ev('starting',t0,0));
  r.request(S,'첫 요청\n둘째 줄',t0+1000);r.observe(ev('working',t0+1000,1));
  r.observe(ev('turn-finished',t0+61_000,1));r.answer(S,1,'첫 답');
  r.request(S,'둘째 요청',t0+120_000);r.observe(ev('working',t0+120_000,2));
  return r;
}

describe('r11 「대화」: the Mac\'s record of each turn',()=>{
  test('a turn takes its request\'s first line, its duration, its outcome and the answer recorded for its own input revision',()=>{
    const r=twoTurns();
    r.observe(ev('turn-finished',t0+180_000,2));r.answer(S,2,'둘째 답');
    const c=r.conversation(S,[{startedAt:t0+1000,at:t0+61_000,files:3,added:10,deleted:2,exactLines:true,committed:false},{startedAt:t0+120_000,at:t0+180_000,skipped:'not-git'}]);
    expect(c).toEqual({earlier:0,turns:[
      {index:1,request:'첫 요청',startedAt:t0+1000,endedAt:t0+61_000,endExact:true,outcome:'finished',files:3,answer:'첫 답',answerTruncated:false},
      {index:2,request:'둘째 요청',startedAt:t0+120_000,endedAt:t0+180_000,endExact:true,outcome:'finished',files:null,answer:'둘째 답',answerTruncated:false},
    ]});
  });
  test('a running turn shows no answer — the earlier turn\'s answer is never passed off as the latest',()=>{
    const c=twoTurns().conversation(S);
    expect(c.turns.map(t=>[t.outcome,t.answer])).toEqual([['finished','첫 답'],['running',null]]);
  });
  test('v3 labels one exact open request while v1 and v2 never accept active metadata', () => {
    const recorder = twoTurns();
    const runtime = {model: 'gpt-observed', effort: 'high'};
    const active = {startedAt: t0 + 120_000, runtime};
    const conversation = recorder.conversation(S, [], true, active);
    const result = {kind: 'workspace', action: WORKROOM_TURNS_ACTIVE_ACTION, conversation};
    expect(normalizeMobileWorkspaceResult(result).conversation?.turns.map(turn => turn.runtime)).toEqual([undefined, runtime]);
    expect(() => normalizeMobileWorkspaceResult({...result, action: WORKROOM_TURNS_RUNTIME_ACTION})).toThrow();
    expect(() => normalizeMobileWorkspaceResult({...result, action: WORKROOM_TURNS_ACTION})).toThrow();
    expect(recorder.conversation(S, [], true, {...active, startedAt: t0 + 1}).turns.at(-1)?.runtime).toBeUndefined();
    recorder.observe(ev('turn-finished', t0 + 180_000, 2));
    expect(recorder.conversation(S, [], true, active).turns.at(-1)?.runtime).toBeUndefined();
  });
  test('an exact end without text drops an answer kept for the same revision',()=>{
    const r=twoTurns();r.noAnswer(S,1);
    expect(r.conversation(S).turns[0]!.answer).toBeNull();
  });
  test('a keystroke during a turn (answering a permission menu) moves the revision; the answer still belongs to that turn',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    r.request(S,'파일 고쳐줘',t0);r.observe(ev('working',t0,5));
    r.observe(ev('needs-answer',t0+5000,5,false));r.observe(ev('working',t0+9000,6,false));
    r.observe(ev('turn-finished',t0+30_000,6));r.answer(S,6,'고쳤습니다');
    expect(r.conversation(S).turns.map(t=>[t.request,t.outcome,t.answer])).toEqual([['파일 고쳐줘','finished','고쳤습니다']]);
  });
  test('a heuristic end takes no answer, and two exact ends of one revision: only the later takes it',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    r.request(S,'첫',t0);r.observe(ev('working',t0,1));r.observe(ev('turn-finished',t0+10_000,1,false));
    r.answer(S,1,'답');
    expect(r.conversation(S).turns[0]!.answer).toBeNull();
    r.observe(ev('turn-finished',t0+20_000,1));
    expect(r.conversation(S).turns.map(t=>t.answer)).toEqual(['답']);
  });
  test('a native end supersedes the same-millisecond quiet end and keeps its reply', () => {
    const recorder = twoTurns();
    const endedAt = t0 + 180_000;
    recorder.observe(ev('turn-finished', endedAt, 2, false));
    recorder.observe(ev('turn-finished', endedAt, 2));
    recorder.answer(S, 2, '기록된 답');
    expect(recorder.conversation(S).turns.at(-1)).toMatchObject({endExact: true, answer: '기록된 답'});
  });
  test('a line typed while the CLI asks a question is an answer: never recorded',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    r.request(S,'ghp_secret_token_answer',t0,true);
    r.request(S,'   ',t0);
    expect(r.conversation(S).turns).toEqual([]);
  });
  test('a waiting question is the last row\'s outcome; an exit with a failure code is an error',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    r.request(S,'배포해',t0);r.observe(ev('working',t0,1));r.observe(ev('needs-answer',t0+5000,1,false));
    expect(r.conversation(S).turns.at(-1)!.outcome).toBe('needs-answer');
    r.observe(ev('exited',t0+9000,1,true,{exitCode:2,cause:'exit'}));
    expect(r.conversation(S).turns.at(-1)!.outcome).toBe('error');
  });
  test('sessions are bounded; an unknown session has no turns',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    for(let i=0;i<=WORKROOM_PHONE_TURNS_SESSIONS;i++)r.request(`session-${i}`,'요청',t0+i);
    expect(r.conversation('session-0').turns).toEqual([]);
    expect(r.conversation(`session-${WORKROOM_PHONE_TURNS_SESSIONS}`).turns).toHaveLength(1);
  });
  test('each confirmed model follows its exact completed turn and never appears in the original wire shape',()=>{
    const r=twoTurns();
    const first={model:'gpt-6.2-sol',effort:'medium'};
    const second={model:'gpt-6.2-astra',effort:null};
    r.runtime(S,1,t0+61_000,first);
    expect(r.conversation(S,[],true).turns.map(t=>t.runtime)).toEqual([first,undefined]);
    r.observe(ev('turn-finished',t0+180_000,2));r.runtime(S,2,t0+180_000,second);
    expect(r.conversation(S,[],true).turns.map(t=>t.runtime)).toEqual([first,second]);
    expect(r.conversation(S).turns.every(t=>!Object.hasOwn(t,'runtime'))).toBe(true);
    r.runtime(S,2,t0+180_000);
    expect(r.conversation(S,[],true).turns.map(t=>t.runtime)).toEqual([first,undefined]);
    expect(r.conversation('different-session',[],true).turns).toHaveLength(0);
  });
  test('a receipt for the wrong exact end cannot label a reply',()=>{
    const r=twoTurns();
    r.runtime(S,1,t0+61_001,{model:'gpt-6.2-sol',effort:'high'});
    expect(r.conversation(S,[],true).turns[0]?.runtime).toBeUndefined();
  });
});

describe('r11 「대화」 wire',()=>{
  const many=(n:number,answer:string)=>{
    const events:any[]=[],requests:any[]=[];
    for(let i=0;i<n;i++){events.push({state:'working',since:t0+i*10_000,turn:i+1,exact:true},{state:'turn-finished',since:t0+i*10_000+5000,turn:i+1,exact:true});requests.push({at:t0+i*10_000,line:`요청 ${i+1} `+'가'.repeat(100)});}
    const turns=buildWorkroomTurnTimeline({events,requests});
    return {turns,answers:new Map(turns.map(t=>[t.startedAt,answer]))};
  };
  test('newest turns first fill the budget; the rest are counted; the newest answer keeps the larger share',()=>{
    const {turns,answers}=many(40,'답 '.repeat(3000));
    const c=workroomConversationWire(turns,answers);
    expect(c.turns.length).toBeLessThanOrEqual(WORKROOM_CONVERSATION_TURNS);
    expect(c.turns.at(-1)!.index).toBe(40);
    expect(c.earlier).toBe(40-c.turns.length);
    expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThanOrEqual(WORKROOM_CONVERSATION_BYTES);
    expect(c.turns.at(-1)!.answerTruncated).toBe(true);
    expect(c.turns.at(-1)!.answer!.length).toBeGreaterThan(c.turns[0]!.answer!.length);
    // The whole workspace answer, as the phone checks it, fits the 8,500-byte envelope.
    const result={kind:'workspace',action:WORKROOM_TURNS_ACTION,conversation:c};
    expect(normalizeMobileWorkspaceResult(result)).toEqual(result as any);
  });
  test('a JSON-heavy answer is measured by its escaped size',()=>{
    const {turns,answers}=many(1,'"\\\n'.repeat(5000));
    const c=workroomConversationWire(turns,answers);
    expect(c.turns[0]!.answerTruncated).toBe(true);
    expect(normalizeWorkroomConversation(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });
  test('the versioned runtime fits the same response limit and rejects ambiguous or unsafe fields',()=>{
    const {turns,answers}=many(40,'답 '.repeat(3000));
    const runtime=new Map(turns.map(turn=>[turn.index,{model:'m'.repeat(128),effort:'xhigh'}]));
    const c=workroomConversationWire(turns,answers,runtime);
    const result={kind:'workspace',action:WORKROOM_TURNS_RUNTIME_ACTION,conversation:c};
    expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThanOrEqual(WORKROOM_CONVERSATION_BYTES);
    expect(normalizeMobileWorkspaceResult(result)).toEqual(result as any);
    expect(()=>normalizeMobileWorkspaceResult({...result,action:WORKROOM_TURNS_ACTION})).toThrow();
    for(const unconfirmed of [{model:'/private/path',effort:'high'},{model:null,effort:null},{model:'gpt-6.2-sol',effort:'custom'},{model:'gpt-6.2-sol',effort:null,path:'hidden'}]) {
      expect(()=>normalizeWorkroomConversation({earlier:0,turns:[{...c.turns.at(-1),runtime:unconfirmed}]},true)).toThrow();
    }
    expect(()=>normalizeWorkroomConversation({earlier:0,turns:[{...c.turns.at(-1),outcome:'running',endExact:false,endedAt:null}]},true)).toThrow();
  });
  test('the phone refuses any other shape',()=>{
    const good=workroomConversationWire(many(2,'답').turns,many(2,'답').answers);
    expect(normalizeWorkroomConversation(good)).toEqual(good);
    const bad=[
      {...good,extra:1},{turns:good.turns},{...good,earlier:-1},
      {...good,turns:[{...good.turns[0],path:'/Users/x'}]},
      {...good,turns:[{...good.turns[0],outcome:'done'}]},
      {...good,turns:[{...good.turns[0],endedAt:good.turns[0]!.startedAt-1}]},
      {...good,turns:[{...good.turns[0],answer:null,answerTruncated:true}]},
      {...good,turns:[good.turns[1],good.turns[0]]},
    ];
    for(const value of bad)expect(()=>normalizeWorkroomConversation(value)).toThrow('대화 응답 형식 오류');
  });
});

describe('r11 「대화」 travels as its own workspace action',()=>{
  test('v4 exposes only the exact completed answer awaiting proof and older responses reject it',()=>{
    const record=twoTurns(), pending={revision:1,endedAt:t0+61_000};
    const conversation=record.conversation(S,[],true,undefined,pending);
    const first=conversation.turns[0]!;
    expect(first).toMatchObject({answer:'첫 답',runtimePending:true});
    expect(conversation.turns[1]?.runtimePending).toBeUndefined();
    const result={kind:'workspace',action:WORKROOM_TURNS_PENDING_ACTION,conversation};
    expect(normalizeMobileWorkspaceResult(result).conversation).toEqual(conversation);
    expect(()=>normalizeMobileWorkspaceResult({...result,action:WORKROOM_TURNS_ACTIVE_ACTION})).toThrow();
    expect(()=>normalizeWorkroomConversation({earlier:0,turns:[{...first,runtime:{model:'gpt-6.2-sol',effort:null}}]},true,true,true)).toThrow();
    expect(()=>normalizeWorkroomConversation({earlier:0,turns:[first,{...first,index:2}]},true,true,true)).toThrow();
    record.runtime(S,1,pending.endedAt,{model:'gpt-6.2-sol',effort:'high'});
    expect(record.conversation(S,[],true,undefined,pending).turns[0]).toMatchObject({runtime:{model:'gpt-6.2-sol',effort:'high'}});
    expect(record.conversation(S,[],true,undefined,pending).turns[0]?.runtimePending).toBeUndefined();
  });
  test('request: only a session id; the project range is the whole check',()=>{
    const request=normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace:{action:WORKROOM_TURNS_ACTION,sessionId:S}});
    expect(request.workspace).toEqual({action:WORKROOM_TURNS_ACTION,sessionId:S});
    expect(workspaceScope(WORKROOM_TURNS_ACTION)).toBeNull();
    expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace:{action:WORKROOM_TURNS_ACTION}})).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace:{action:WORKROOM_TURNS_ACTION,sessionId:S,set:true}})).toThrow();
    expect(isBackgroundTerminalRequest(request)).toBe(true);
    expect(readOnlyTerminalProbe(request)).toBe(true);
  });
  test('result: the new key only on the new action; no existing DTO changes, so the protocol version stays',()=>{
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'workroom.reply',reply:null,conversation:{turns:[],earlier:0}})).toThrow();
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_TURNS_ACTION})).toThrow();
    expect(REMOTE_CONTROL_PROTOCOL_VERSION).toBe('agentstoz-local-v9');
  });
  test('versioned runtime applies the same project-only read shape and priority',()=>{
    const request={operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace:{action:WORKROOM_TURNS_RUNTIME_ACTION,sessionId:S}};
    const parsed=normalizeMobileWorkspaceRequest(request);
    expect(parsed).toEqual(request as any);
    expect(workspaceScope(WORKROOM_TURNS_RUNTIME_ACTION)).toBeNull();
    expect(isBackgroundTerminalRequest(parsed)).toBe(true);
    expect(readOnlyTerminalProbe(parsed)).toBe(true);
    expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{action:WORKROOM_TURNS_RUNTIME_ACTION,sessionId:S,set:true}})).toThrow();
  });
  test('the same host falls back once on unsupported versions; a transport error does not downgrade',async()=>{
    const request=createWorkroomConversationRequest();
    const actions:WorkroomTurnsAction[]=[];
    const old=async(action:WorkroomTurnsAction)=>{
      actions.push(action);
      if(action!==WORKROOM_TURNS_ACTION)throw Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
      return {turns:[],earlier:0};
    };
    expect(await request(old)).toEqual({turns:[],earlier:0});
    await request(old);
    expect(actions).toEqual([WORKROOM_TURNS_LIVE_ACTION,WORKROOM_TURNS_PENDING_ACTION,WORKROOM_TURNS_ACTIVE_ACTION,WORKROOM_TURNS_RUNTIME_ACTION,WORKROOM_TURNS_ACTION,WORKROOM_TURNS_ACTION]);
    expect(request.live()).toBe(false);
    const newHost=createWorkroomConversationRequest();
    const transport:WorkroomTurnsAction[]=[];
    const read=async(action:WorkroomTurnsAction)=>{transport.push(action);throw Error('연결이 끊겼습니다.');};
    await expect(newHost(read)).rejects.toThrow('연결이 끊겼습니다.');
    await expect(newHost(read)).rejects.toThrow('연결이 끊겼습니다.');
    expect(transport).toEqual([WORKROOM_TURNS_LIVE_ACTION,WORKROOM_TURNS_LIVE_ACTION]);
    expect(newHost.live()).toBeNull();
  });
  test('an older Mac\'s refusal is stated on screen and never asked again; a network failure is not that',()=>{
    for(const message of ['모바일 작업 요청 형식이 올바르지 않습니다.','지원하지 않는 모바일 작업입니다.',AI_TERMINAL_UNKNOWN_REQUEST_ERROR])
      expect(workroomConversationFailure(new Error(message))).toEqual({status:'old-mac'});
    expect(workroomConversationFailure(new Error('네트워크 연결이 끊겼습니다.'))).toEqual({status:'error',message:'네트워크 연결이 끊겼습니다.'});
    expect(WORKROOM_CONVERSATION_OLD_MAC).toContain('업데이트');
  });
  test('a jump counts later same requests from the end, like the desktop timeline',()=>{
    const row=(index:number,request:string|null)=>({index,request,startedAt:index,endedAt:null,endExact:false,outcome:null,files:null,answer:null,answerTruncated:false});
    const turns=[row(1,'다시 해'),row(2,'다른 것'),row(3,'다시 해'),row(4,null)];
    expect([0,1,2,3].map(i=>laterSameRequest(turns,i))).toEqual([1,0,0,0]);
  });
});

describe('M3 workroom.turns.v5: the Mac\'s time and the live progress of the open turn',()=>{
  const now=t0+200_000;
  const progress=(extra:Record<string,unknown>={})=>({index:2,note:'마이그레이션 검사를 고친 뒤 테스트를 돌립니다',noteAt:t0+190_000,
    steps:{done:3,total:7,current:'테스트 돌리는 중'},tools:{commands:12,edits:4,reads:9,other:0,failed:1},files:3,partial:false,...extra});
  const live=(extra:Record<string,unknown>={}):WorkroomSessionLive=>({state:'working',since:t0+120_000,exact:true,lastOutputAt:t0+199_000,
    turn:progress() as any,compaction:{at:t0+50_000,trigger:'manual',beforeTokens:152_000,afterTokens:18_000},...extra} as any);
  const v5=(record=twoTurns(),value:WorkroomSessionLive|null=live(),at=now)=>{
    const wire=workroomLiveWire(value,at);
    const turns=record.conversation(S,[],true,undefined,undefined,{budget:workroomLiveTurnsBudget(at,wire)});
    return workroomConversationLiveWire(turns,at,wire);
  };
  const result=(conversation:unknown)=>({kind:'workspace',action:WORKROOM_TURNS_LIVE_ACTION,conversation});

  test('v5 is tried first and counts as active and pending; older actions keep their keys',()=>{
    expect(WORKROOM_TURNS_ACTIONS[0]).toBe(WORKROOM_TURNS_LIVE_ACTION);
    const c=v5();
    expect(Object.keys(c)).toEqual(['turns','earlier','now','live']);
    expect(c.live!.turn!.index).toBe(2);
    expect(normalizeMobileWorkspaceResult(result(JSON.parse(JSON.stringify(c)))).conversation).toEqual(c);
    for(const action of [WORKROOM_TURNS_ACTION,WORKROOM_TURNS_RUNTIME_ACTION,WORKROOM_TURNS_ACTIVE_ACTION,WORKROOM_TURNS_PENDING_ACTION])
      expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action,conversation:c})).toThrow('대화 응답 형식 오류');
    const {now:_now,live:_live,...plain}=c;
    expect(()=>normalizeMobileWorkspaceResult(result(plain))).toThrow('대화 응답 형식 오류');
  });
  test('v1–v4 answers are byte-for-byte what they were',()=>{
    const r=twoTurns();
    r.runtime(S,1,t0+61_000,{model:'gpt-6.2-sol',effort:'high'});
    const c=r.conversation(S,[{startedAt:t0+1000,at:t0+61_000,files:3,added:1,deleted:0,exactLines:true,committed:false}],true,{startedAt:t0+120_000,runtime:{model:'gpt-6.2-sol',effort:null}});
    expect(JSON.stringify(c)).toBe('{"turns":[{"index":1,"request":"첫 요청","startedAt":1796115601000,"endedAt":1796115661000,"endExact":true,"outcome":"finished","files":3,"answer":"첫 답","answerTruncated":false,"runtime":{"model":"gpt-6.2-sol","effort":"high"}},{"index":2,"request":"둘째 요청","startedAt":1796115720000,"endedAt":null,"endExact":false,"outcome":"running","files":null,"answer":null,"answerTruncated":false,"runtime":{"model":"gpt-6.2-sol","effort":null}}],"earlier":0}');
  });
  test('request: latestOnly only on v5 and only true; never on v1–v4',()=>{
    const ask=(workspace:Record<string,unknown>)=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace});
    expect(ask({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S,latestOnly:true}).workspace).toEqual({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S,latestOnly:true});
    expect(ask({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S}).workspace).toEqual({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S});
    for(const bad of [false,'true',1,null])expect(()=>ask({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S,latestOnly:bad})).toThrow();
    for(const action of [WORKROOM_TURNS_ACTION,WORKROOM_TURNS_RUNTIME_ACTION,WORKROOM_TURNS_ACTIVE_ACTION,WORKROOM_TURNS_PENDING_ACTION])
      expect(()=>ask({action,sessionId:S,latestOnly:true})).toThrow();
    const parsed=ask({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S,latestOnly:true});
    expect(workspaceScope(WORKROOM_TURNS_LIVE_ACTION)).toBeNull();
    expect(isBackgroundTerminalRequest(parsed)).toBe(true);
    expect(readOnlyTerminalProbe(parsed)).toBe(true);
    expect(REMOTE_CONTROL_PROTOCOL_VERSION).toBe('agentstoz-local-v9');
  });
  test('latest only: the newest turn alone, with the same live',()=>{
    const r=twoTurns();
    const wire=workroomLiveWire(live(),now);
    const c=workroomConversationLiveWire(r.conversation(S,[],true,undefined,undefined,{budget:workroomLiveTurnsBudget(now,wire),limit:1}),now,wire);
    expect(c.turns.map(t=>t.index)).toEqual([2]);
    expect(c.earlier).toBe(1);
    expect(c.live!.turn!.index).toBe(2);
    expect(normalizeWorkroomConversation(c,true,true,true,true)).toEqual(c);
  });
  test('every timestamp is at or before now: the Mac clamps, the phone refuses what is not',()=>{
    const ahead=workroomLiveWire(live({since:now+5_000,lastOutputAt:now+9_000,compaction:{at:now+1,trigger:'auto',beforeTokens:1,afterTokens:null}}),now)!;
    expect([ahead.since,ahead.lastOutputAt,ahead.compaction!.at]).toEqual([now,now,now]);
    const c=v5();
    const bad=[
      {...c,live:{...c.live,since:now+1}},{...c,live:{...c.live,lastOutputAt:now+1}},
      {...c,live:{...c.live,compaction:{...c.live!.compaction,at:now+1}}},
      {...c,live:{...c.live,turn:{...c.live!.turn,noteAt:now+1}}},
      {...c,turns:[c.turns[0],{...c.turns[1],startedAt:now+1}]},
      {...c,turns:[{...c.turns[0],endedAt:now+1},c.turns[1]]},
      {...c,now:0},{...c,now:-1},{...c,now:1.5},
    ];
    for(const value of bad)expect(()=>normalizeWorkroomConversation(value,true,true,true,true)).toThrow('대화 응답 형식 오류');
    const clamped=workroomConversationLiveWire({turns:[{...c.turns[1]!,startedAt:now+10}],earlier:0},now,null);
    expect(clamped.turns[0]!.startedAt).toBe(now);
  });
  test('the progress belongs to the newest turn and only while it is open',()=>{
    const r=twoTurns();
    r.observe(ev('turn-finished',t0+180_000,2));
    const ended=v5(r,live({state:'working'}));
    expect(ended.live!.turn).toBeNull();
    const c=v5();
    const bad=[
      {...c,live:{...c.live,turn:{...c.live!.turn,index:1}}},
      {...c,live:{...c.live,state:'turn-finished'}},
      {...c,turns:[c.turns[0]],live:{...c.live,turn:{...c.live!.turn,index:1}}},
      {...c,turns:[],earlier:2},
      {...c,turns:[c.turns[0],{...c.turns[1],outcome:'finished',endedAt:now,endExact:true}]},
    ];
    for(const value of bad)expect(()=>normalizeWorkroomConversation(value,true,true,true,true)).toThrow('대화 응답 형식 오류');
    expect(normalizeWorkroomConversation({...c,live:{...c.live,state:'needs-answer'}},true,true,true,true).live!.state).toBe('needs-answer');
    expect(normalizeWorkroomConversation({...c,live:null},true,true,true,true).live).toBeNull();
  });
  test('exact keys and bounds on every part of live',()=>{
    const c=v5();
    const turn=c.live!.turn!;
    const bad=[
      {...c,extra:1},
      {...c,live:{...c.live,extra:1}},{...c,live:{...c.live,state:'busy'}},{...c,live:{...c.live,exact:'yes'}},
      {...c,live:{...c.live,turn:{...turn,path:'/Users/x'}}},
      {...c,live:{...c.live,turn:{...turn,note:'a'.repeat(161)}}},
      {...c,live:{...c.live,turn:{...turn,note:'줄\n바꿈'}}},{...c,live:{...c.live,turn:{...turn,note:'벨\u0007'}}},
      {...c,live:{...c.live,turn:{...turn,note:''}}},{...c,live:{...c.live,turn:{...turn,noteAt:null}}},
      {...c,live:{...c.live,turn:{...turn,note:null}}},
      {...c,live:{...c.live,turn:{...turn,steps:{done:8,total:7,current:null}}}},
      {...c,live:{...c.live,turn:{...turn,steps:{done:0,total:0,current:null}}}},
      {...c,live:{...c.live,turn:{...turn,steps:{done:0,total:100,current:null}}}},
      {...c,live:{...c.live,turn:{...turn,steps:{done:1,total:2,current:'가'.repeat(81)}}}},
      {...c,live:{...c.live,turn:{...turn,steps:{done:1,total:2}}}},
      {...c,live:{...c.live,turn:{...turn,tools:{...turn.tools,commands:10_000}}}},
      {...c,live:{...c.live,turn:{...turn,tools:{...turn.tools,failed:-1}}}},
      {...c,live:{...c.live,turn:{...turn,tools:{...turn.tools,paths:1}}}},
      {...c,live:{...c.live,turn:{...turn,files:1000}}},{...c,live:{...c.live,turn:{...turn,files:1.5}}},
      {...c,live:{...c.live,turn:{...turn,partial:0}}},
      {...c,live:{...c.live,compaction:{...c.live!.compaction,trigger:'big'}}},
      {...c,live:{...c.live,compaction:{...c.live!.compaction,beforeTokens:10_000_001}}},
      {...c,live:{...c.live,compaction:{...c.live!.compaction,command:'/compact'}}},
    ];
    for(const value of bad)expect(()=>normalizeWorkroomConversation(value,true,true,true,true)).toThrow('대화 응답 형식 오류');
    expect(normalizeWorkroomConversation({...c,live:{...c.live,turn:{...turn,note:'가'.repeat(160),steps:null,files:null}}},true,true,true,true).live!.turn!.note).toHaveLength(160);
  });
  test('live fits 1,024 bytes: the note is cut first, then the step, then the note goes, never a made-up value',()=>{
    const long=live({turn:progress({note:'긴 설명 '.repeat(80),steps:{done:2,total:9,current:'현재 단계 '.repeat(30)}}) as any});
    const fitted=workroomLiveWire(long,now)!;
    expect([...fitted.turn!.note!].length).toBeLessThanOrEqual(160);
    expect(fitted.turn!.note!.endsWith('…')).toBe(true);
    expect([...fitted.turn!.steps!.current!].length).toBeLessThanOrEqual(80);
    expect(new TextEncoder().encode(JSON.stringify(fitted)).length).toBeLessThanOrEqual(WORKROOM_LIVE_BYTES);
    expect(fitted.turn!.tools).toEqual({commands:12,edits:4,reads:9,other:0,failed:1});
    // Every count out of range: clamped to its bound, or null where a bound would be a guess.
    const wild=workroomLiveWire(live({turn:progress({tools:{commands:1e6,edits:-3,reads:2.7,other:Number.NaN,failed:5},files:5000,steps:{done:9,total:500,current:'x'}}) as any}),now)!;
    expect(wild.turn!.tools).toEqual({commands:9999,edits:0,reads:2,other:0,failed:5});
    expect(wild.turn!.files).toBeNull();
    expect(wild.turn!.steps).toBeNull();
    expect(workroomLiveWire(live({state:'idle'}),now)!.turn).toBeNull();
    expect(workroomLiveLine('  첫 줄\n\t둘째\u0007 줄 ',160)).toBe('첫 줄 둘째 줄');
    expect(workroomLiveLine('   ',160)).toBeNull();
  });
  test('a full conversation and the widest live stay inside 7,600 and the 8,500-byte workspace answer',()=>{
    const r=new WorkroomPhoneTurnsRecorder();
    for(let i=1;i<=30;i++){r.request(S,`요청 ${i} `+'가'.repeat(150),t0+i*10_000);r.observe(ev('working',t0+i*10_000,i));if(i<30){r.observe(ev('turn-finished',t0+i*10_000+5_000,i));r.answer(S,i,'답 '.repeat(3000));}}
    const wide=live({turn:progress({index:30,note:'가'.repeat(400),steps:{done:1,total:99,current:'나'.repeat(200)}}) as any});
    const wire=workroomLiveWire(wide,t0+400_000);
    const c=workroomConversationLiveWire(r.conversation(S,[],true,undefined,undefined,{budget:workroomLiveTurnsBudget(t0+400_000,wire)}),t0+400_000,wire);
    expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThanOrEqual(WORKROOM_CONVERSATION_BYTES);
    expect(c.live!.turn!.index).toBe(30);
    const whole=result(c);
    expect(new TextEncoder().encode(JSON.stringify(whole)).length).toBeLessThanOrEqual(8500);
    expect(normalizeMobileWorkspaceResult(JSON.parse(JSON.stringify(whole))).conversation).toEqual(c);
  });
});

describe('M3 C4: the phone asks v5 first, steps down to v4, and anchors the count on the Mac\'s time',()=>{
  test('a v4 Mac refuses v5 once; latestOnly never travels with an older action, and is refused if it did',async()=>{
    const request=createWorkroomConversationRequest();
    const sent:Record<string,unknown>[]=[];
    const v4Mac=async(action:WorkroomTurnsAction)=>{
      const workspace=workroomTurnsWorkspace(action,S,true);sent.push(workspace);
      // The v4 Mac's own request check: v5 is unknown to it.
      if(action===WORKROOM_TURNS_LIVE_ACTION)throw Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
      normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',workspace});
      return {turns:[],earlier:0};
    };
    expect(request.live()).toBeNull();
    await request(v4Mac);await request(v4Mac);
    expect(sent).toEqual([{action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S,latestOnly:true},{action:WORKROOM_TURNS_PENDING_ACTION,sessionId:S},{action:WORKROOM_TURNS_PENDING_ACTION,sessionId:S}]);
    expect(request.live()).toBe(false);
    expect(workroomTurnsWorkspace(WORKROOM_TURNS_LIVE_ACTION,S)).toEqual({action:WORKROOM_TURNS_LIVE_ACTION,sessionId:S});
    expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:crypto.randomUUID(),targetId:'project-1',
      workspace:{action:WORKROOM_TURNS_PENDING_ACTION,sessionId:S,latestOnly:true}})).toThrow();
  });
  test('a new Mac answers v5 at once; the answer is told apart by its own `now`',async()=>{
    const request=createWorkroomConversationRequest();
    const answer={turns:[],earlier:0,now:t0,live:null};
    const actions:WorkroomTurnsAction[]=[];
    expect(await request(async action=>{actions.push(action);return answer;})).toBe(answer);
    expect(actions).toEqual([WORKROOM_TURNS_LIVE_ACTION]);
    expect(request.live()).toBe(true);
    expect(workroomConversationIsLive(answer)).toBe(true);
    expect(workroomConversationIsLive({turns:[],earlier:0})).toBe(false);
  });
});
