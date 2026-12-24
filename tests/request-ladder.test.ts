import {describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LADDER_ALERT_STALE_MS,LADDER_NEEDS_ALERTS,LADDER_TRACK_LIMIT,LADDER_WATCH_LIMIT,LADDER_WATCH_MS,advanceLadder,ladderFromOpsRequest,ladderLabel,ladderRows,
  ladderStepFromBot,ladderStepFromRoomTaskLabel,observeLadder,readLadderTracks,stepRequestLadderAlerts,watchRequestLadder,type LadderStep} from '../src/requestLadder';
import {normalizeRequestAlertsRequest,normalizeRequestAlertsResult,readRequestAlertsConsent,requestAlertsDevice,writeRequestAlertsConsent,REQUEST_ALERTS_COPY} from '../src/requestAlerts';
import {RequestAlertsHost,requestAlertsKey,requestAlertsSession} from '../src/requestAlertsHost';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {requestView} from '../src/agentstozRoomsTimeline';
import {deviceChatTurn} from '../src/agentstozRoomsTimeline';
import type {OpsSentRequest} from '../src/opsSentLedgerModel';
import {workroomPushSession} from '../src/workroomPushHost';
import {REMOTE_CONTROL_PROTOCOL_VERSION} from '../src/remoteControlProtocol';

const ID='0b7c9f2e-3d4a-4b5c-8d6e-7f8091a2b3c4',DEVICE='1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d';
const memoryStore=()=>{const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},m};};
const row=(over:Partial<OpsSentRequest>={}):OpsSentRequest=>({kind:'request',requestId:ID,endpointId:ID,deviceId:'dev',displayName:'아젠투지3호',text:'일',createdAt:1000,updatedAt:1000,...over});
const receipt=(state:any,created=2000,updated=3000,extra:Record<string,unknown>={})=>({version:'ops-request-v1',requestId:ID,state,createdAt:created,updatedAt:updated,windowOpened:false,...extra}) as any;

describe('ladder words and rows',()=>{
  test('the same six words everywhere; the receiver gets the right particle',()=>{
    expect(['recorded','received','working','needs-person','finished','unknown'].map(s=>ladderLabel(s as LadderStep)))
      .toEqual(['기록됨','Mac이 받음','작업 중','사람 필요','끝남','결과 모름']);
    expect(ladderLabel('received','3호')).toBe('3호가 받음');
    expect(ladderLabel('received','아젠투지1호')).toBe('아젠투지1호가 받음');
  });
  test('사람 필요 appears only when it happened; 결과 모름 replaces 끝남; passed steps without a time stay timeless',()=>{
    const working=ladderRows({step:'working',at:{recorded:1,working:5}});
    expect(working.map(r=>[r.step,r.state,r.at])).toEqual([['recorded','done',1],['received','done',null],['working','current',5],['finished','todo',null]]);
    const answered=ladderRows({step:'working',at:{recorded:1,'needs-person':3,working:2}});
    expect(answered.map(r=>[r.step,r.state])).toContainEqual(['needs-person','done']);
    expect(ladderRows({step:'unknown',at:{unknown:9}}).at(-1)).toMatchObject({step:'unknown',label:'결과 모름',state:'current',at:9});
  });
  test('advance keeps the first time of a step and lets ledger times win',()=>{
    let t=advanceLadder(null,'working',10);
    t=advanceLadder(t,'needs-person',20);t=advanceLadder(t,'working',30);
    expect(t).toEqual({step:'working',at:{working:10,'needs-person':20}});
    expect(advanceLadder(t,'working',40,{working:7}).at.working).toBe(7);
  });
});

describe('what each surface reads',()=>{
  test('a Mac ledger row: written, received at the receipt, current at its last change',()=>{
    expect(ladderFromOpsRequest(row())).toEqual({step:'recorded',at:{recorded:1000}});
    expect(ladderFromOpsRequest(row({receipt:receipt('queued')}))).toEqual({step:'received',at:{recorded:1000,received:2000}});
    expect(ladderFromOpsRequest(row({receipt:receipt('needs-attention')}))).toEqual({step:'needs-person',at:{recorded:1000,received:2000,'needs-person':3000}});
    expect(ladderFromOpsRequest(row({receipt:receipt('completed',2000,4000,{result:'r',evidence:'e'})})).step).toBe('finished');
    expect(ladderFromOpsRequest(row({failure:{code:'X',outcome:'unknown',message:'m',at:1500}}))).toEqual({step:'unknown',at:{recorded:1000,unknown:1500}});
    expect(ladderFromOpsRequest(row({failure:{code:'X',outcome:'not-sent',message:'m',at:1500}})).step).toBe('recorded');
  });
  test('the Mac rooms window turn carries the ladder',()=>{
    expect(deviceChatTurn(row({receipt:receipt('running')}),5000,{deviceName:'3호'}).ladder.step).toBe('working');
  });
  test('a phone room task label (requestView on the Mac) maps back to its step',()=>{
    const label=(over:Partial<OpsSentRequest>)=>requestView(row(over),5000).label;
    expect(ladderStepFromRoomTaskLabel(label({receipt:receipt('queued',2000,3000,{agent:'codex'})}))).toBe('received');
    expect(ladderStepFromRoomTaskLabel(label({receipt:receipt('running')}))).toBe('working');
    expect(ladderStepFromRoomTaskLabel(label({receipt:receipt('needs-attention',2000,3000,{agent:'claude'})}))).toBe('needs-person');
    expect(ladderStepFromRoomTaskLabel(label({receipt:receipt('failed')}))).toBe('finished');
    expect(ladderStepFromRoomTaskLabel(label({receipt:receipt('unknown')}))).toBe('unknown');
    expect(ladderStepFromRoomTaskLabel(label({failure:{code:'X',outcome:'unknown',message:'m',at:1}}))).toBe('unknown');
    expect(ladderStepFromRoomTaskLabel(label({}))).toBe('recorded');
  });
  test('bot conversation states',()=>{
    expect((['starting','running','needs-answer','completed','failed','unknown','closed'] as const).map(ladderStepFromBot))
      .toEqual(['received','working','needs-person','finished','finished','unknown','finished']);
  });
  test('the phone keeps first-seen times, bounded; damaged storage reads as nothing',()=>{
    const s=memoryStore();
    observeLadder(s,'k',[{id:'a',step:'received',known:{recorded:5}}],100);
    const t=observeLadder(s,'k',[{id:'a',step:'working'}],200);
    expect(t.a).toEqual({step:'working',at:{recorded:5,received:100,working:200}});
    // Seen first at a later step: recorded by then.
    expect(observeLadder(s,'k',[{id:'b',step:'working'}],300).b!.at.recorded).toBe(300);
    for(let i=0;i<LADDER_TRACK_LIMIT+5;i++)observeLadder(s,'k',[{id:'x'+i,step:'recorded'}],400+i);
    expect(Object.keys(readLadderTracks(s,'k')).length).toBe(LADDER_TRACK_LIMIT);
    s.setItem('bad','{not json');
    expect(readLadderTracks(s,'bad')).toEqual({});
  });
});

describe('alert decision',()=>{
  const now=10_000_000;
  test('only watched requests; 사람 필요 each return (capped), 끝남 once, then the watch ends',()=>{
    let memory=watchRequestLadder({},'a',now);
    const step=(s:LadderStep,at=now)=>{const r=stepRequestLadderAlerts(memory,[{id:'a',step:s,at},{id:'other',step:'finished',at}],at);memory=r.memory;return r.alerts;};
    expect(step('received')).toEqual([]);
    expect(step('working')).toEqual([]);
    expect(step('needs-person')).toEqual([{id:'a',kind:'needs-person',at:now,count:1}]);
    expect(step('needs-person')).toEqual([]);
    expect(step('working')).toEqual([]);
    expect(step('needs-person')).toEqual([{id:'a',kind:'needs-person',at:now,count:2}]);
    expect(step('finished')).toEqual([{id:'a',kind:'finished',at:now,count:2}]);
    expect(memory).toEqual({});
  });
  test('결과 모름 tells nothing and ends; stale steps move memory silently; the cap holds',()=>{
    let m=watchRequestLadder({},'a',now);
    expect(stepRequestLadderAlerts(m,[{id:'a',step:'unknown',at:now}],now)).toEqual({memory:{},alerts:[]});
    m=watchRequestLadder({},'b',now);
    const stale=stepRequestLadderAlerts(m,[{id:'b',step:'needs-person',at:now-LADDER_ALERT_STALE_MS-1}],now);
    expect(stale.alerts).toEqual([]);expect(stale.memory.b!.last).toBe('needs-person');
    m={c:{since:now,last:'working',needs:LADDER_NEEDS_ALERTS}};
    expect(stepRequestLadderAlerts(m,[{id:'c',step:'needs-person',at:now}],now).alerts).toEqual([]);
  });
  test('a watch expires; registering again keeps its memory; the oldest go first past the limit',()=>{
    const m=watchRequestLadder({},'a',0);
    expect(stepRequestLadderAlerts(m,[{id:'a',step:'finished',at:LADDER_WATCH_MS}],LADDER_WATCH_MS).alerts).toEqual([]);
    const kept={a:{since:5,last:'working' as LadderStep,needs:1}};
    expect(watchRequestLadder(kept,'a',99)).toBe(kept);
    let many={};
    for(let i=0;i<LADDER_WATCH_LIMIT+3;i++)many=watchRequestLadder(many,'w'+i,i);
    expect(Object.keys(many).length).toBe(LADDER_WATCH_LIMIT);
    expect(Object.hasOwn(many,'w0')).toBe(false);
  });
});

describe('request.alerts wire',()=>{
  test('strict request: exactly watch or off; ids checked',()=>{
    expect(normalizeRequestAlertsRequest({device:DEVICE,watch:{kind:'room',id:ID.toUpperCase()}})).toEqual({device:DEVICE,watch:{kind:'room',id:ID}});
    expect(normalizeRequestAlertsRequest({device:DEVICE,watch:{kind:'bot',botId:'bot_abcdef12',conversationId:'thr_abcdef12'}}).watch).toEqual({kind:'bot',botId:'bot_abcdef12',conversationId:'thr_abcdef12'});
    expect(normalizeRequestAlertsRequest({device:DEVICE,off:true})).toEqual({device:DEVICE,off:true});
    for(const bad of [{device:DEVICE},{device:DEVICE,off:true,watch:{kind:'room',id:ID}},{device:'x',off:true},{device:DEVICE,off:false},
      {device:DEVICE,watch:{kind:'room',id:ID,extra:1}},{device:DEVICE,watch:{kind:'bot',botId:'a/b',conversationId:'c'}},{device:DEVICE,off:true,more:1}])
      expect(()=>normalizeRequestAlertsRequest(bad)).toThrow();
  });
  test('the workspace envelope carries it under its own action and key; answers are strict',()=>{
    const r=normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'req_12345678',targetId:'target_123',workspace:{action:'request.alerts',requestAlerts:{device:DEVICE,off:true}}});
    expect(r.workspace.requestAlerts).toEqual({device:DEVICE,off:true});
    expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'req_12345678',targetId:'target_123',workspace:{action:'request.alerts',requestAlerts:{device:DEVICE,off:true},taskIds:[ID]}})).toThrow();
    expect(normalizeMobileWorkspaceResult({kind:'workspace',action:'request.alerts',requestAlerts:{watching:1,screen:'on',devices:2}}).requestAlerts).toEqual({watching:1,screen:'on',devices:2});
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'request.alerts',requestAlerts:{watching:1,screen:'on',devices:2,extra:1}})).toThrow();
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'room.tasks',roomTasks:[],requestAlerts:{watching:1,screen:'on',devices:2}})).toThrow();
    expect(()=>normalizeRequestAlertsResult({watching:-1,screen:'on',devices:0})).toThrow();
  });
  test('no existing DTO changed: the protocol version stays',()=>{
    expect(REMOTE_CONTROL_PROTOCOL_VERSION).toBe('agentstoz-local-v9');
  });
});

describe('consent on the phone',()=>{
  test('default OFF; damaged reads OFF; the device name is made once',()=>{
    const s=memoryStore();
    expect(readRequestAlertsConsent(s)).toBe(false);
    writeRequestAlertsConsent(s,true);expect(readRequestAlertsConsent(s)).toBe(true);
    writeRequestAlertsConsent(s,false);expect(readRequestAlertsConsent(s)).toBe(false);
    s.setItem('agentstoz.request-alerts.v1','{"version":1,"enabled":true,"x":1}');expect(readRequestAlertsConsent(s)).toBe(false);
    s.setItem('agentstoz.request-alerts.v1','garbage');expect(readRequestAlertsConsent(s)).toBe(false);
    let made=0;const make=()=>{made++;return DEVICE;};
    expect(requestAlertsDevice(s,make)).toBe(DEVICE);expect(requestAlertsDevice(s,make)).toBe(DEVICE);expect(made).toBe(1);
    expect(REQUEST_ALERTS_COPY.consent).toContain('기본은 꺼짐');
  });
});

describe('Mac host',()=>{
  const setup=(steps:Record<string,{step:LadderStep;at:number}|null>,deliverOverride?:(h:any)=>void)=>{
    const root=join(mkdtempSync(join(tmpdir(),'request-alerts-')),'request-push');
    const handed:any[]=[];
    const deliver=deliverOverride??((h:any)=>{handed.push(h);});
    let clock=1_000_000;
    const host=new RequestAlertsHost({root,now:()=>clock,read:async w=>steps[requestAlertsKey(w)]??null,label:async()=>'아젠투지3호',
      deliver,screen:()=>({state:'on',devices:1})});
    return {root,host,handed,steps,tick:(ms:number)=>{clock+=ms;},done:()=>rmSync(join(root,'..'),{recursive:true,force:true})};
  };
  test('stores before handing over; one notice per move; off drops only this phone; the hash is not a Workroom hash',async()=>{
    const key=`room:${ID}`,steps:Record<string,{step:LadderStep;at:number}|null>={[key]:null};
    const t=setup(steps);
    try{
      expect(await t.host.handle({device:DEVICE,watch:{kind:'room',id:ID}},'owner')).toEqual({watching:1,screen:'on',devices:1});
      expect(statSync(t.root).mode&0o777).toBe(0o700);
      expect(statSync(join(t.root,'watches.json')).mode&0o777).toBe(0o600);
      expect(await t.host.poll()).toEqual([]);
      steps[key]={step:'working',at:1_000_000};expect(await t.host.poll()).toEqual([]);
      steps[key]={step:'needs-person',at:1_000_000};
      const [notice]=await t.host.poll();
      expect(notice).toEqual({version:1,kind:'needs-answer',session:requestAlertsSession(key),turn:1,label:'아젠투지3호',observedAt:1_000_000});
      expect(notice!.session).toMatch(/^[0-9a-f]{32}$/);
      expect(notice!.session).not.toBe(workroomPushSession(key));
      expect(await t.host.poll()).toEqual([]);
      // A restart reads the stored memory: the same step is not told again.
      const again=new RequestAlertsHost({root:t.root,now:()=>1_000_000,read:async()=>steps[key]!,label:async()=>null,deliver:h=>t.handed.push(h),screen:()=>({state:'missing'})});
      expect(await again.poll()).toEqual([]);
      steps[key]={step:'finished',at:1_000_001};
      expect((await again.poll()).map(h=>h.kind)).toEqual(['turn-finished']);
      expect(JSON.parse(readFileSync(join(t.root,'watches.json'),'utf8')).watches).toEqual([]);
      await again.handle({device:DEVICE,watch:{kind:'bot',botId:'bot_abcdef12',conversationId:'thr_abcdef12'}},'o');
      expect(await again.handle({device:'2a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d',off:true},'o')).toMatchObject({watching:0});
      expect(await again.handle({device:DEVICE,off:true},'o')).toEqual({watching:0,screen:'missing',devices:0});
    }finally{t.done();}
  });
  test('a failed hand-off is not retried',async()=>{
    const key=`room:${ID}`,steps:Record<string,{step:LadderStep;at:number}|null>={[key]:null};
    let calls=0;
    const t=setup(steps,()=>{calls++;throw Error('outbox full');});
    try{
      await t.host.handle({device:DEVICE,watch:{kind:'room',id:ID}},'owner');
      steps[key]={step:'finished',at:1_000_000};
      expect(await t.host.poll()).toEqual([]);
      expect(await t.host.poll()).toEqual([]);
      expect(calls).toBe(1);
    }finally{t.done();}
  });
});
