import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {OPS_FANOUT_HEADER,OPS_FANOUT_MAX_DEVICES} from '../src/opsRequestFanout';
import type {OpsRequestReceipt} from '../src/opsRequestProtocol';
import type {OpsSentFanout,OpsSentRequest} from '../src/opsSentLedgerModel';
import type {RemoteCommunityMessage} from '../src/remoteCommunity';
import {opsSentLedgerQuery} from '../src/opsSentLedger';
import {createPageFollower,createReadOrder,deviceRoomOlder,fanoutDeviceView,fanoutPollTargets,fanoutSkipCanAsk,fanoutView,HALL_FANOUT_LIMIT,hallFanoutScope,hallOlder,hallOpenFanouts,hallTimeline,requestView,ROOM_DEVICE_PAGE,ROOM_DEVICE_PAGE_MAX,ROOM_FANOUT_HEADER,
  ROOM_FANOUT_MAX_DEVICES,ROOM_POLL_MAX,ROOM_POLL_MID_MS,ROOM_POLL_MS,ROOM_POLL_SLOW_MS,ROOM_POLL_UNREACHED_MS,ROOM_POLL_WINDOW_MS,ROOM_SENDING_GRACE_MS,roomPollTargets,sendIdFor,
  receivedView,RECEIVED_ATTENTION_ABANDONED_NOTE,RECEIVED_QUIET_ABANDONED_NOTE} from '../src/agentstozRoomsTimeline';
import {OPS_ATTENTION_ABANDONED_MESSAGES,OPS_ATTENTION_KINDS,OPS_QUESTION_STALL_MESSAGES} from '../src/opsAttentionMessages';
import type {OpsReceivedRequest} from '../src/opsReceivedModel';

const NOW=Date.parse('2026-11-07T12:00:00Z');
const id=(n:number)=>`40000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const receipt=(n:number,state:OpsRequestReceipt['state'],extra:Partial<OpsRequestReceipt>={}):OpsRequestReceipt=>
  ({version:'ops-request-v1',requestId:id(n),state,createdAt:NOW,updatedAt:NOW,windowOpened:true,...extra});
const row=(n:number,extra:Partial<OpsSentRequest>={}):OpsSentRequest=>({kind:'request',requestId:id(n),endpointId:id(900),deviceId:'mac3',displayName:'3호',
  text:'빌드해 줘',createdAt:NOW-n*1000,updatedAt:NOW-n*1000,...extra});
const failure=(outcome:'not-sent'|'answered'|'unknown',message='이유입니다.')=>({code:'C',outcome,message,at:NOW});

describe('a sent request offers only same-ID actions',()=>{
  test('each phase says what happened and what may be done next',()=>{
    const old=NOW-ROOM_SENDING_GRACE_MS-1;
    const views=[
      requestView(row(1,{updatedAt:old})),
      requestView(row(2,{receipt:receipt(2,'running',{agent:'claude'})})),
      requestView(row(3,{receipt:receipt(3,'completed',{result:'끝'})})),
      requestView(row(4,{failure:failure('not-sent','이 Mac에서 막혔습니다.')})),
      requestView(row(5,{failure:failure('answered','상대가 바쁩니다.')})),
      requestView(row(6,{failure:failure('unknown','상대 기기가 제때 답하지 않았습니다.')})),
      requestView(row(7,{failure:failure('unknown'),check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:'m',at:NOW+1}})),
      requestView(row(8,{receipt:receipt(8,'needs-attention')})),
    ];
    expect(views.map(v=>[v.label,v.canCheck,v.canResend])).toEqual([
      ['보내는 중 · 결과 확인 전',true,true],
      ['처리 중 · claude',true,false],
      ['완료',false,false],
      ['보내지 않음',false,true],
      ['거절됨',true,true],
      ['접수 미확정',true,true],
      ['상대 기기에 없음',true,true],
      ['승인·확인 필요',true,false],
    ]);
    expect(views[3]!.note).toBe('이 Mac에서 막혔습니다. 같은 요청을 다시 보낼 수 있습니다.');
    // RC review (2026-12-07): what the window adds itself is computed on a Windows PC too (#197) — the device that was sending is
    // 「지금 쓰는 이 기기」 (a bare 「이 기기」 reads as the room's device), never 「이 Mac」. Row 4's 「이 Mac」 is the failure text it carries.
    expect(views[0]!.note).toBe('지금 쓰는 이 기기가 보내던 중 답을 받지 못했을 수 있습니다. 같은 요청 ID로 확인합니다.');
    for(const v of views.filter((_,i)=>i!==3))expect(v.note??'').not.toMatch(/Mac|⌘/);
    expect(views[5]!.note).toContain('새 작업으로 보내지 말고 같은 요청을 확인하세요');
    expect(views[6]!.note).toContain('같은 요청 ID라 두 번 실행되지 않습니다');
    // No phase ever suggests a new task for work that may have run.
    for(const v of views)expect(v.note??'').not.toMatch(/새 작업으로 보내세요/);
  });
});

describe('what the window reads by itself',()=>{
  test('device room: unsettled, recent rows only, newest first, at most three, never one being sent from here',()=>{
    const rows=[
      row(1,{receipt:receipt(1,'running')}),
      row(2,{failure:failure('unknown')}),
      row(3,{receipt:receipt(3,'queued')}),
      row(4,{receipt:receipt(4,'queued')}),
      row(5,{receipt:receipt(5,'completed')}),
      row(6,{failure:failure('not-sent')}),
      row(7,{createdAt:NOW-ROOM_POLL_WINDOW_MS-1,receipt:receipt(7,'running')}),
      row(8),                                                     // written ahead just now: may still be in flight
      row(9,{updatedAt:NOW-ROOM_SENDING_GRACE_MS}),               // written ahead a minute ago: safe to read
    ];
    expect(roomPollTargets(rows,NOW,new Set()).map(r=>r.requestId)).toEqual([id(1),id(2),id(3)]);
    expect(roomPollTargets(rows,NOW,new Set([id(1),id(2)])).map(r=>r.requestId)).toEqual([id(3),id(4),id(9)]);
    expect(ROOM_POLL_MAX).toBe(3);
  });
  test('전체방: asked fan-outs still waiting, and for each only the devices that may still change',()=>{
    const f=(n:number,devices:OpsSentFanout['devices'],extra:Partial<OpsSentFanout>={}):OpsSentFanout=>
      ({kind:'fanout',fanoutId:id(50+n),question:'q',createdAt:NOW-n,updatedAt:NOW-n,devices,skipped:[],asked:true,...extra});
    const dev=(n:number,extra:Partial<OpsSentFanout['devices'][number]>={})=>({endpointId:id(900+n),deviceId:'d'+n,displayName:n+'호',requestId:id(70+n),...extra});
    const fanouts=[
      f(1,[dev(1,{receipt:receipt(71,'completed')}),dev(2,{receipt:receipt(72,'running')}),dev(3,{error:{code:'C',error:'e',outcome:'not-sent'}})]),
      f(2,[dev(1,{receipt:receipt(71,'completed')})]),                 // settled
      f(3,[dev(1)],{asked:undefined}),                                   // not asked yet: nothing to read
    ];
    expect(fanoutPollTargets(fanouts,NOW,new Set())).toEqual([{fanoutId:id(51),endpointIds:[id(902)]}]);
    expect(fanoutPollTargets(fanouts,NOW,new Set([id(51)]))).toEqual([]);
  });
  test('each row is read at its own pace: every 5 s at first, then 30 s, then 2 min; 30 s after an unreachable read (2026-11-08)',()=>{
    const at=(ageMs:number,extra:Partial<OpsSentRequest>={})=>row(1,{createdAt:NOW-ageMs,updatedAt:NOW-ageMs,receipt:receipt(1,'running'),...extra});
    const due=(r:OpsSentRequest,lastReadAgo:number|null,now=NOW)=>roomPollTargets([r],now,new Set(),lastReadAgo===null?new Map():new Map([[r.requestId,now-lastReadAgo]])).length===1;
    // A row nobody read yet is due at once, whatever its age.
    expect([due(at(10_000),null),due(at(10*60_000),null),due(at(3*60*60_000),null)]).toEqual([true,true,true]);
    // In its first 2 minutes: every 5 s.
    expect([due(at(10_000),ROOM_POLL_MS-1),due(at(10_000),ROOM_POLL_MS)]).toEqual([false,true]);
    // A 10-minute-old row read 10 s ago waits; 31 s after its read it is read again.
    expect([due(at(10*60_000),10_000),due(at(10*60_000),ROOM_POLL_MID_MS+1_000)]).toEqual([false,true]);
    // Past 30 minutes: every 2 minutes.
    expect([due(at(3*60*60_000),ROOM_POLL_MID_MS+1_000),due(at(3*60*60_000),ROOM_POLL_SLOW_MS)]).toEqual([false,true]);
    // A read that could not reach the other Mac holds the row back 30 s, even a brand-new one.
    const unreached=at(10_000,{receipt:undefined,failure:failure('unknown'),check:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent',message:'m',at:NOW-10_000}});
    expect([due(unreached,null),due(unreached,null,NOW-10_000+ROOM_POLL_UNREACHED_MS)]).toEqual([false,true]);
    // Rows not yet due leave their slot to the next one: three due rows are still read in one round.
    const rows=[1,2,3,4].map(n=>row(n,{createdAt:NOW-10*60_000-n,updatedAt:NOW-10*60_000,receipt:receipt(n,'running')}));
    expect(roomPollTargets(rows,NOW,new Set(),new Map([[id(1),NOW-1_000]])).map(r=>r.requestId)).toEqual([id(2),id(3),id(4)]);
    // A fan-out is paced the same way.
    const fan:OpsSentFanout={kind:'fanout',fanoutId:id(60),question:'q',createdAt:NOW-10*60_000,updatedAt:NOW,skipped:[],asked:true,
      devices:[{endpointId:id(901),deviceId:'d1',displayName:'1호',requestId:id(71),receipt:receipt(71,'running')}]};
    expect(fanoutPollTargets([fan],NOW,new Set(),new Map([[id(60),NOW-10_000]]))).toEqual([]);
    expect(fanoutPollTargets([fan],NOW,new Set(),new Map([[id(60),NOW-ROOM_POLL_MID_MS]]))).toEqual([{fanoutId:id(60),endpointIds:[id(901)]}]);
  });
});

describe('a device room says why its page is cut (2026-11-09)',()=>{
  test('a page short of its size was cut by the texts; a full one widens; at the ledger’s 200 rows the cut is the count',()=>{
    expect(deviceRoomOlder({more:false,rows:50,limit:ROOM_DEVICE_PAGE})).toBeNull();
    // The sidecar's size budget left rows out: fewer than asked for.
    expect(deviceRoomOlder({more:true,rows:31,limit:ROOM_DEVICE_PAGE})).toEqual({kind:'note',reason:'size',text:'글과 결과가 길어 이 방에는 최근 31건만 보입니다.'});
    expect(deviceRoomOlder({more:true,rows:120,limit:ROOM_DEVICE_PAGE_MAX})).toMatchObject({reason:'size'});
    // A full page: 「이전 기록 더 보기」 until the page asks for 200 rows.
    for(const limit of [ROOM_DEVICE_PAGE,100,150])expect(deviceRoomOlder({more:true,rows:limit,limit})).toEqual({kind:'button'});
    // 200 rows shown and more exist: it is the row count, never 「글과 결과가 길어」 (the hint used to say that here).
    const rows=deviceRoomOlder({more:true,rows:ROOM_DEVICE_PAGE_MAX,limit:ROOM_DEVICE_PAGE_MAX});
    expect(rows).toEqual({kind:'note',reason:'rows',text:'보낸 작업이 많아 이 방에는 최근 200건만 보입니다.'});
    expect(rows&&'text' in rows&&rows.text).not.toContain('길어');
  });
  test('the widest page is the ledger’s own limit',()=>{
    expect(opsSentLedgerQuery({operation:'ops-ledger',deviceId:'mac3',kind:'request',limit:ROOM_DEVICE_PAGE_MAX})).toMatchObject({limit:200});
    expect(()=>opsSentLedgerQuery({operation:'ops-ledger',deviceId:'mac3',kind:'request',limit:ROOM_DEVICE_PAGE_MAX+1})).toThrow();
  });
  test('the room judges the cut from the page it read, not the size it is about to ask for',()=>{
    const app=readFileSync(join(import.meta.dir,'..','src','AgentsToZRoomsApp.tsx'),'utf8');
    expect(app).toContain('const cut=deviceRoomOlder({more:page.more,rows:next.length,limit});');
    expect(app).toContain('data-testid="rooms-device-older-cut" data-reason={older.reason}>{older.text}</li>');
    expect(app).not.toContain('글과 결과가 길어');
  });
});

describe('전체방',()=>{
  test('a fan-out reads as one card; each device keeps its own state',()=>{
    expect(fanoutDeviceView({endpointId:id(1),deviceId:'a',displayName:'a',requestId:id(2),receipt:receipt(2,'completed')}).label).toBe('완료');
    expect(fanoutDeviceView({endpointId:id(1),deviceId:'a',displayName:'a',requestId:id(2),error:{code:'C',error:'e',outcome:'unknown'}})).toMatchObject({label:'접수 미확정',canCheck:true});
    const base:OpsSentFanout={kind:'fanout',fanoutId:id(5),question:'q',createdAt:NOW,updatedAt:NOW,devices:[],skipped:[]};
    expect(fanoutView(base,NOW)).toMatchObject({label:'보내는 중',canResend:false});
    expect(fanoutView({...base,updatedAt:NOW-ROOM_SENDING_GRACE_MS-1},NOW)).toMatchObject({label:'보내다 멈춤 · 결과 확인 전',canResend:true});
    // RC review (2026-12-07): 전체방 has no device of its own, and a Windows PC opens it too (#197) — 「이 기기」, never 「이 Mac」.
    expect(fanoutView({...base,updatedAt:NOW-ROOM_SENDING_GRACE_MS-1},NOW).note).toBe('이 기기가 묻던 중 기기 목록을 받지 못했습니다. 「같은 질문 다시 보내기」는 기기마다 같은 요청 ID를 씁니다.');
    expect(fanoutView({...base,failure:failure('unknown')},NOW)).toMatchObject({label:'접수 미확정',canResend:true});
    expect(fanoutView({...base,asked:true,devices:[{endpointId:id(1),deviceId:'a',displayName:'a',requestId:id(2),receipt:receipt(2,'running')}]},NOW).label).toBe('답 0/1 · 기다리는 중');
  });
  test('the card counts answers and is green only when every asked device completed (2026-11-08)',()=>{
    const base:OpsSentFanout={kind:'fanout',fanoutId:id(5),question:'q',createdAt:NOW,updatedAt:NOW,devices:[],skipped:[],asked:true};
    const dev=(n:number,extra:Partial<OpsSentFanout['devices'][number]>)=>({endpointId:id(900+n),deviceId:'d'+n,displayName:n+'호',requestId:id(70+n),...extra});
    const unsent={error:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',error:'e',outcome:'not-sent' as const}};
    // Nobody was asked: every Mac was quiet, or Windows.
    const none=fanoutView({...base,skipped:[{endpointId:id(901),deviceId:'d1',displayName:'1호',reason:'stale',message:'m'}]},NOW);
    expect(none).toMatchObject({label:'물은 기기 없음',tone:'muted'});
    expect(none.note).toContain('묻지 않은 기기');
    // Every device ended without a word.
    const allUnsent=fanoutView({...base,devices:[dev(1,unsent),dev(2,unsent)]},NOW);
    expect([allUnsent.label,allUnsent.tone]).toEqual(['답 0/2 · 보내지 않음 2','warn']);
    const mixed=fanoutView({...base,devices:[dev(1,{receipt:receipt(71,'completed')}),dev(2,unsent),dev(3,{receipt:receipt(73,'failed',{message:'실패'})})]},NOW);
    expect([mixed.label,mixed.tone]).toEqual(['답 1/3 · 보내지 않음 1 · 답 못 받음 1','warn']);
    expect(fanoutView({...base,devices:[dev(1,{receipt:receipt(71,'completed')}),dev(2,{receipt:receipt(72,'running')})]},NOW)).toMatchObject({label:'답 1/2 · 기다리는 중',tone:'pending'});
    expect(fanoutView({...base,devices:[dev(1,{receipt:receipt(71,'completed')}),dev(2,{receipt:receipt(72,'completed')})]},NOW)).toMatchObject({label:'답 2/2 · 모든 기기 답 확인',tone:'ok'});
    for(const view of [none,allUnsent,mixed])expect(view.label).not.toContain('모든 기기 답 확인');
  });
  test('a failed read keeps the device checkable; same-ID re-ask only where nothing proves the receiver holds it',()=>{
    const dev=(extra:Partial<OpsSentFanout['devices'][number]>)=>({endpointId:id(901),deviceId:'d1',displayName:'1호',requestId:id(71),...extra});
    const unknown=dev({error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',error:'늦음',outcome:'unknown'},check:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',error:'닿지 않음',outcome:'not-sent',at:NOW}});
    expect(fanoutDeviceView(unknown)).toMatchObject({label:'접수 미확정',canCheck:true,canReask:false,note:'닿지 않음'});
    const fan:OpsSentFanout={kind:'fanout',fanoutId:id(60),question:'q',createdAt:NOW,updatedAt:NOW,devices:[unknown],skipped:[],asked:true};
    // Read again, once the 30 s after an unreachable read have passed.
    expect(fanoutPollTargets([fan],NOW,new Set())).toEqual([]);
    expect(fanoutPollTargets([fan],NOW+ROOM_POLL_UNREACHED_MS,new Set())).toEqual([{fanoutId:id(60),endpointIds:[id(901)]}]);
    expect(fanoutDeviceView(dev({error:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',error:'e',outcome:'not-sent'}}))).toMatchObject({label:'보내지 않음',canCheck:false,canReask:true});
    expect(fanoutDeviceView({...unknown,check:{code:'OPS_REQUEST_NOT_FOUND',error:'없음',outcome:'answered',at:NOW}})).toMatchObject({label:'상대 기기에 없음',canCheck:true,canReask:true});
    expect(fanoutDeviceView(dev({error:{code:'OPS_REQUEST_FAILED',error:'거절',outcome:'answered'}}))).toMatchObject({label:'거절됨',canReask:false});
    expect(fanoutDeviceView(dev({receipt:receipt(71,'running')})).canReask).toBe(false);
    expect(['stale','limit','no-ops','not-mac'].map(reason=>fanoutSkipCanAsk({endpointId:id(1),deviceId:'d',displayName:'n',reason,message:'m'}))).toEqual([true,true,false,false]);
  });
  test('전체방 reads the fan-outs its badge counts, even those its own page left out for size (2026-11-09)',()=>{
    const dev=(n:number,state:OpsRequestReceipt['state'])=>({endpointId:id(900+n),deviceId:'d'+n,displayName:n+'호',requestId:id(70+n),receipt:receipt(70+n,state)});
    const f=(n:number,state:OpsRequestReceipt['state'],extra:Partial<OpsSentFanout>={}):OpsSentFanout=>
      ({kind:'fanout',fanoutId:id(100+n),question:'질문 '+n,createdAt:NOW-n*60_000,updatedAt:NOW-n*60_000,devices:[dev(1,state)],skipped:[],asked:true,...extra});
    const all=Array.from({length:HALL_FANOUT_LIMIT+5},(_,n)=>f(n,'running'));
    // The page fit only the newest 8 full rows; the room list has summaries of all 25.
    const page=all.slice(0,8).map(x=>({...x,question:x.question+' (전체)'})),summaries=all;
    const scope=hallFanoutScope(page,summaries);
    expect(scope.map(x=>x.fanoutId)).toEqual(all.slice(0,HALL_FANOUT_LIMIT).map(x=>x.fanoutId));
    // A full row wins over its summary; the rest come from the room list.
    expect(scope[0]!.question).toBe('질문 0 (전체)');
    expect(scope[8]!.question).toBe('질문 8');
    // Exactly the badge's fan-outs are read; the 21st on is neither read nor counted.
    const read=new Set<string>();let now=NOW;
    for(let round=0;round<10&&read.size<HALL_FANOUT_LIMIT;round++,now+=ROOM_POLL_MS)
      for(const t of fanoutPollTargets(scope,now,new Set(),new Map([...read].map(r=>[r,now])))){read.add(t.fanoutId);}
    expect([...read].sort()).toEqual(hallOpenFanouts(summaries,NOW).map(x=>x.fanoutId).sort());
    // Only a page cut short by size is said; a full page of 20 with older ones beyond is not.
    expect(hallOlder({more:true,rows:8})).toBe('글과 답이 길어 이 방에는 최근 질문 8개만 보입니다.');
    expect([hallOlder({more:true,rows:HALL_FANOUT_LIMIT}),hallOlder({more:false,rows:3})]).toEqual([null,null]);
    const app=readFileSync(join(import.meta.dir,'..','src','AgentsToZRoomsApp.tsx'),'utf8');
    expect(app).toContain('usePoll(()=>hallPollRound({load:loadFanouts,overview:()=>overviewRef.current,');
    expect(readFileSync(join(import.meta.dir,'..','src','agentstozRoomsTimeline.ts'),'utf8')).toContain('fanoutPollTargets(hallFanoutScope(current,d.overview()),');
    expect(app).toContain('overview={overview.fanouts}');
  });
  test('messages and fan-outs interleave by time; equal times keep their own order',()=>{
    const m=(seq:number,at:string):RemoteCommunityMessage=>({seq,from:'3호',self:false,kind:'chat',text:'t'+seq,at});
    const fan=(n:number,at:number):OpsSentFanout=>({kind:'fanout',fanoutId:id(n),question:'q',createdAt:at,updatedAt:at,devices:[],skipped:[]});
    const items=hallTimeline([m(1,'2026-11-07T11:00:00Z'),m(2,'2026-11-07T11:30:00Z'),m(3,'2026-11-07T11:30:00Z')],[fan(9,Date.parse('2026-11-07T11:10:00Z'))]);
    expect(items.map(i=>i.kind==='message'?'m'+i.message.seq:'f')).toEqual(['m1','f','m2','m3']);
  });
  test('the question budget counts the header the receivers see',()=>{
    expect(ROOM_FANOUT_HEADER).toBe(OPS_FANOUT_HEADER);
    // The 전체방 hint promises this many devices per question.
    expect(ROOM_FANOUT_MAX_DEVICES).toBe(OPS_FANOUT_MAX_DEVICES);
  });
});

describe('the room list’s overview reads in order (2026-11-09)',()=>{
  // The overview is read by its poll and again after every action in a room; the two reads can overlap.
  type Answer={page:string;rev:string|null}|null;
  function follower(){
    const pending:{rev:string|null;resolve:(a:Answer)=>void;reject:(e:unknown)=>void}[]=[],shown:string[]=[],log:string[]=[];
    const load=createPageFollower<string>(rev=>new Promise<Answer>((resolve,reject)=>{pending.push({rev,resolve,reject});}),
      {page:p=>{shown.push(p);},ok:()=>{log.push('ok');},fail:e=>{log.push('fail:'+String(e));}});
    return {load,pending,shown,log};
  }
  const tick=()=>new Promise(r=>setTimeout(r,0));
  test('a slow older page never replaces a newer one, nor the rev it came with',async()=>{
    const f=follower();
    const older=f.load(),newer=f.load();
    f.pending[1]!.resolve({page:'new',rev:'b'.repeat(64)});await newer;
    f.pending[0]!.resolve({page:'old',rev:'a'.repeat(64)});await older;
    expect(f.shown).toEqual(['new']);
    // The next read asks with the newer page's rev, so an unchanged answer keeps 'new' on screen.
    const next=f.load();await tick();
    expect(f.pending[2]!.rev).toBe('b'.repeat(64));
    f.pending[2]!.resolve(null);await next;
    expect(f.shown).toEqual(['new']);
  });
  test('an older failure after a newer answer shows no error; a newer 「unchanged」 also outranks an older page',async()=>{
    const f=follower();
    const a=f.load(),b=f.load();
    f.pending[1]!.resolve({page:'new',rev:'b'.repeat(64)});await b;
    f.pending[0]!.reject('늦은 실패');expect(await a).toBe(false);
    expect([f.shown,f.log]).toEqual([['new'],['ok']]);
    const c=f.load(),d=f.load();
    f.pending[3]!.resolve(null);await d;
    f.pending[2]!.resolve({page:'stale',rev:'c'.repeat(64)});await c;
    expect(f.shown).toEqual(['new']);
    // In order, every answer is taken.
    const e=f.load();await tick();f.pending[4]!.resolve({page:'newest',rev:'d'.repeat(64)});await e;
    expect(f.shown).toEqual(['new','newest']);
  });
  test('the window reads its overview through the ordered follower',()=>{
    const app=readFileSync(join(import.meta.dir,'..','src','AgentsToZRoomsApp.tsx'),'utf8');
    expect(app).toContain('const loadOverview=useMemo(()=>createPageFollower<OpsSentLedgerPage>(async rev=>{');
    expect(app).not.toContain('overviewRev');
    expect(app).toContain('function useReadOrder(){return useMemo(createReadOrder,[]);}');
    const order=createReadOrder(),[n1,n2]=[order.start(),order.start()];
    expect([order.latest(n2),order.latest(n1)]).toEqual([true,false]);
  });
});

describe('composers',()=>{
  test('sending the same draft again reuses its first ID; a changed draft gets a new one',()=>{
    let n=0;const fresh=()=>id(++n);
    const first=sendIdFor(null,'빌드해 줘',fresh);
    expect(sendIdFor({id:first,text:'빌드해 줘'},'빌드해 줘',fresh)).toBe(first);
    expect(sendIdFor({id:first,text:'빌드해 줘'},'배포해 줘',fresh)).not.toBe(first);
  });
  test('the timeline module stays browser-safe',()=>{
    const source=readFileSync(join(import.meta.dir,'..','src','agentstozRoomsTimeline.ts'),'utf8');
    expect(source).not.toMatch(/from ['"](node:|bun:)/);
    expect(source).not.toMatch(/from ['"]\.\/(opsRequestFanout|opsSentLedger|opsRequestDispatch|communityDeviceRef)['"]/);
    // The screen parser pulls in the Workroom delivery client; the window reads only the fixed sentences.
    expect(source).not.toMatch(/from ['"]\.\/opsAttention['"]/);
    expect(readFileSync(join(import.meta.dir,'..','src','opsAttentionMessages.ts'),'utf8')).not.toMatch(/^import (?!type )/m);
  });
});

describe('received rows given back to the queue (2026-12-11)',()=>{
  const row=(message:string|undefined,state:OpsRequestReceipt['state']='unknown'):OpsReceivedRequest=>({requestId:id(1),from:'아젠투지1호',via:'community',text:'x',
    receipt:{...receipt(1,state),...(message===undefined?{}:{message})},abandoned:true});
  test('a worker given up at an unanswered screen says so, not that it was an hour without output',()=>{
    for(const kind of OPS_ATTENTION_KINDS){
      const view=receivedView(row(OPS_ATTENTION_ABANDONED_MESSAGES[kind]));
      expect(view.note).toBe(RECEIVED_ATTENTION_ABANDONED_NOTE);
      expect(view.note).toContain('30분');expect(view.note).not.toContain('한 시간');
    }
  });
  test('the hour-without-output abandon and any other sentence keep the one-hour note',()=>{
    expect(receivedView(row('OPS AI가 60분 동안 출력도 결과 제출도 없어 다음 작업에 차례를 넘겼습니다. 작업을 자동으로 다시 실행하지 않고 워크룸도 종료하지 않습니다. 받는 기기의 워크룸에서 확인하세요.')).note)
      .toBe(RECEIVED_QUIET_ABANDONED_NOTE);
    expect(receivedView(row(undefined)).note).toBe(RECEIVED_QUIET_ABANDONED_NOTE);
    // A failed question stall is not an abandon at a waiting screen.
    expect(receivedView(row(OPS_QUESTION_STALL_MESSAGES.trust,'failed')).note).toBe(RECEIVED_QUIET_ABANDONED_NOTE);
    expect(RECEIVED_QUIET_ABANDONED_NOTE).toContain('한 시간');
  });
});
