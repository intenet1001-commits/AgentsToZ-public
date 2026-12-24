import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsSentLedger,opsSentLedgerQuery} from '../src/opsSentLedger';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {OPS_REQUEST_NOT_FOUND_MESSAGE,type OpsRequestReceipt} from '../src/opsRequestProtocol';
import type {OpsSentFanout,OpsSentLedgerPage,OpsSentRequest} from '../src/opsSentLedgerModel';
import {createPageFollower,deviceRoomPollRound,hallOpenFanouts,hallPollRound,ledgerReplyPage,ROOM_CHAT_MS,ROOM_DEVICE_PAGE,ROOM_DEVICES_MS,ROOM_POLL_MS,startRoomPoll,
  type RoomPollTimers} from '../src/agentstozRoomsTimeline';

/**
 * What the 「아젠투지 대화」 window costs while it is open, pinned so it cannot grow back silently (2026-11-09).
 *
 * Deterministic: a virtual clock drives the window's own poll loop (startRoomPoll) and room rounds (deviceRoomPollRound,
 * hallPollRound, createPageFollower) against the real OPS dispatch and the real encrypted sending ledger in a temporary
 * folder. Only the other Macs are fake, and no request leaves the process. The numbers are counts and bytes, never times.
 * The 2026-11-08 pacing they pin (docs/claude/community.md): a running task was read every 5 s — 120 / 360 / 720 status
 * reads in 10 / 30 / 60 minutes — and an open device room's ledger page was read in full about 48 times a minute.
 * If a change moves a number here on purpose, update it together with that note.
 */

const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const MIN=60_000,T0=Date.parse('2026-11-09T09:00:00Z'),OPEN=T0-MIN;
const id=(n:number)=>`70000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const MAC3=id(3),MAC4=id(4);

/** Timers on a virtual clock. Every fake answer settles in microtasks, so each timer's whole round runs at its own instant. */
class VirtualClock implements RoomPollTimers {
  now=OPEN;private queue:{at:number;seq:number;run:()=>void}[]=[];private seq=0;
  set=(run:()=>void,ms:number)=>{const timer={at:this.now+ms,seq:++this.seq,run};this.queue.push(timer);return timer;};
  clear=(handle:unknown)=>{this.queue=this.queue.filter(timer=>timer!==handle);};
  async settle(){for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));}
  async runUntil(end:number){
    await this.settle();
    for(;;){
      this.queue.sort((a,b)=>a.at-b.at||a.seq-b.seq);
      const next=this.queue[0];if(!next||next.at>end)break;
      this.queue.shift();this.now=next.at;next.run();await this.settle();
    }
    this.now=end;
  }
}

type CallKind='devices'|'overview'|'room page'|'hall page'|'received'|'status'|'ask-wait'|'chat'|'submit'|'ask';
interface Call {at:number;kind:CallKind;bytes:number}
/**
 * The sidecar behind the window: the same answers as api-server.ts's /api/agent-dialogue/control (`ops-ledger` adds
 * `finishing`, checked below) over the real dispatch and ledger. Every call is one HTTP request of the window.
 */
function sidecar(clock:VirtualClock){
  const dir=mkdtempSync(join(tmpdir(),'atz-rooms-perf-'));roots.push(dir);
  const ledger=new OpsSentLedger(dir,{read:async()=>Buffer.alloc(32,5),create:async()=>Buffer.alloc(32,5)});
  // The other Macs: a submit is taken at once, then the task keeps running (the same receipt on every read).
  const tasks=new Map<string,number>(),peer:{at:number;endpointId:string;operation:string;requestId:string}[]=[];
  const receipt=(requestId:string,state:OpsRequestReceipt['state'],at:number):OpsRequestReceipt=>
    ({version:'ops-request-v1',requestId,state,createdAt:at,updatedAt:at,windowOpened:true,agent:'claude',sessionId:'session_0001',targetId:'target_0001'});
  const listing=()=>[MAC3,MAC4].map((endpointId,i)=>({endpointId,deviceId:'dev'+(3+i),displayName:`아젠투지${3+i}호 / 아젠투지(OPS)`,kind:'ops' as const,
    lastSeenAt:new Date(clock.now-30_000).toISOString(),platform:'darwin' as const}));
  const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},ledger,sleep:async()=>{},now:()=>clock.now,
    devices:async()=>({inside:true,devices:listing()}),
    call:async(endpointId,request)=>{
      const requestId=String(request.requestId),key=endpointId+'|'+requestId;peer.push({at:clock.now,endpointId,operation:String(request.operation),requestId});
      if(request.operation==='submit'){if(!tasks.has(key))tasks.set(key,clock.now);return {ok:true,body:{receipt:receipt(requestId,'queued',tasks.get(key)!)}};}
      return tasks.has(key)?{ok:true,body:{receipt:receipt(requestId,'running',tasks.get(key)!)}}:{ok:false,error:OPS_REQUEST_NOT_FOUND_MESSAGE};
    }});
  const calls:Call[]=[];
  const kindOf=(body:Record<string,unknown>):CallKind=>body.operation==='ops-ledger'?(body.summary?'overview':body.kind==='fanout'?'hall page':'room page')
    :body.operation==='ops-action'?(String((body.request as {operation:string}).operation) as CallKind)
    :body.operation==='community-read'?'chat':body.operation==='ops-received'?'received':(body.operation as CallKind);
  const control=async(body:Record<string,unknown>):Promise<Record<string,unknown>>=>{
    const reply:Record<string,unknown>=body.operation==='devices'?{success:true,inside:true,deviceId:'dev1',devices:listing(),unread:0,lastMessageAt:null}
      :body.operation==='ops-ledger'?{success:true,...await ledger.page(opsSentLedgerQuery(body)),finishing:true}
      :body.operation==='ops-received'?{success:true,unchanged:true,rev:'e'.repeat(64)}
      :body.operation==='community-read'?{success:true,community:{inside:true,unread:0,members:[],devices:[],messages:[],nextSeq:0}}
      :{success:true,...await dispatch(body.request)};
    calls.push({at:clock.now,kind:kindOf(body),bytes:Buffer.byteLength(JSON.stringify(reply))});
    return reply;
  };
  return {ledger,control,peer,calls};
}

/**
 * The window's loops while visible, as src/AgentsToZRoomsApp.tsx runs them (the last test pins that file's usePoll calls to
 * exactly these): the device list and the room list's overview always, then the open room's own. `hide()` is what the
 * window does when document.visibilityState turns hidden: every usePoll effect stops its loop; the rooms stay mounted, so
 * `show()` starts the same loops again with what they already hold (shown rev, when each row was last read).
 */
function openWindow(clock:VirtualClock,control:(body:Record<string,unknown>)=>Promise<Record<string,unknown>>,room:'device'|'hall'|'self'){
  const stops:(()=>void)[]=[];let overview:OpsSentLedgerPage={requests:[],fanouts:[]};
  const loadOverview=createPageFollower<OpsSentLedgerPage>(async rev=>{
    const read=ledgerReplyPage(await control({operation:'ops-ledger',summary:true,limit:200,...(rev?{rev}:{})}),rev);
    return read&&{page:{requests:read.requests,fanouts:read.fanouts},rev:read.rev};
  },{page:page=>{overview=page;},ok(){},fail(){}});
  const reads={reading:new Set<string>(),lastRead:new Map<string,number>()},alive=()=>true,now=()=>clock.now;
  let rev:string|null=null,rows:OpsSentRequest[]=[],fanouts:OpsSentFanout[]=[];
  const loadRoom=async()=>{const read=ledgerReplyPage(await control({operation:'ops-ledger',deviceId:'dev3',kind:'request',limit:ROOM_DEVICE_PAGE,...(rev?{rev}:{})}),rev);
    if(read){rev=read.rev;rows=[...read.requests].reverse();}return rows;};
  const loadHall=async()=>{const read=ledgerReplyPage(await control({operation:'ops-ledger',kind:'fanout',limit:20,...(rev?{rev}:{})}),rev);
    if(read){rev=read.rev;fanouts=read.fanouts;}return fanouts;};
  const show=()=>{
    const poll=(task:()=>Promise<boolean|void>,ms:number)=>{stops.push(startRoomPoll(task,ms,clock));};
    poll(async()=>{await control({operation:'devices'});return true;},ROOM_DEVICES_MS);
    poll(loadOverview,ROOM_POLL_MS);
    if(room==='device')poll(()=>deviceRoomPollRound({load:loadRoom,reachable:true,busy:new Set(),...reads,now,alive,
      status:requestId=>control({operation:'ops-action',request:{operation:'status',endpointId:MAC3,requestId}})}),ROOM_POLL_MS);
    if(room==='hall'){
      poll(async()=>{await control({operation:'community-read'});return true;},ROOM_CHAT_MS);
      poll(()=>hallPollRound({load:loadHall,overview:()=>overview.fanouts,busy:new Set(),...reads,now,alive,
        askWait:t=>control({operation:'ops-action',request:{operation:'ask-wait',fanoutId:t.fanoutId,endpointIds:t.endpointIds,timeoutMs:0}})}),ROOM_POLL_MS);
    }
    if(room==='self')poll(async()=>{await control({operation:'ops-received'});return true;},ROOM_POLL_MS);
  };
  show();
  return {hide(){for(const stop of stops.splice(0))stop();},show,loadRoom,loadHall,loadOverview};
}
/** Hidden just before minute `at` begins, so nothing that minute was read while visible. */
async function hideBefore(clock:VirtualClock,window:{hide():void},at:number){await clock.runUntil(at-1);window.hide();}

const perMinute=(calls:readonly Call[],from:number)=>{
  const out:Partial<Record<CallKind,number>>={};
  for(const call of calls)if(call.at>=from&&call.at<from+MIN)out[call.kind]=(out[call.kind]??0)+1;
  return out;
};
const total=(counts:Partial<Record<CallKind,number>>)=>Object.values(counts).reduce((a,b)=>a+(b??0),0);

describe('a running task in an open device room',()=>{
  test('status reads over 10 / 30 / 60 minutes and the window’s calls per minute (round 1: 120/360/720 -> 39/79/94)',async()=>{
    const clock=new VirtualClock(),side=sidecar(clock),window=openWindow(clock,side.control,'device');
    // The window has been open a minute; the task is sent right after a round (the composer's submit, then its refresh).
    await clock.runUntil(T0);
    const requestId=id(100);
    await side.control({operation:'ops-action',request:{operation:'submit',endpointId:MAC3,requestId,text:'빌드 상태 확인해 줘'}});
    await window.loadRoom();await window.loadOverview();
    // Read every 5 s for 2 minutes, every 30 s until 30 minutes, then every 2 minutes.
    const counts:number[]=[];
    for(const minutes of [10,30,60]){await clock.runUntil(T0+minutes*MIN);counts.push(side.peer.filter(c=>c.operation==='status'&&c.requestId===requestId&&c.at>T0).length);}
    expect(counts).toEqual([39,79,94]);
    // Minute 10: 4 device lists, 12 overviews, 12 page rounds and 2 pages after its 2 status reads — 26 ledger reads.
    const steady=perMinute(side.calls,T0+10*MIN);
    expect(steady).toEqual({devices:4,overview:12,'room page':14,status:2});
    expect(total(steady)).toBe(32);
    // Every one of those ledger reads was answered 「unchanged」 by its rev: 123 bytes, nothing decrypted or sent again.
    expect(side.calls.filter(c=>c.at>=T0+10*MIN&&c.at<T0+11*MIN&&(c.kind==='overview'||c.kind==='room page')).map(c=>c.bytes)).toEqual(Array(26).fill(123));
    // Minutes 40 and 41: one status read every 2 minutes.
    expect(perMinute(side.calls,T0+40*MIN)).toEqual({devices:4,overview:12,'room page':12});
    expect(perMinute(side.calls,T0+41*MIN)).toEqual({devices:4,overview:12,'room page':13,status:1});
    window.hide();
  },60_000);

  test('hidden, the window reads nothing; shown again, it reads at once',async()=>{
    const clock=new VirtualClock(),side=sidecar(clock),window=openWindow(clock,side.control,'device');
    await clock.runUntil(T0);
    await side.control({operation:'ops-action',request:{operation:'submit',endpointId:MAC3,requestId:id(101),text:'세션 목록 보여 줘'}});
    // Minute 0 of a new task: its status every 5 s after the send, each followed by its page.
    await hideBefore(clock,window,T0+MIN);
    expect(perMinute(side.calls,T0)).toEqual({devices:4,overview:12,'room page':23,status:11,submit:1});
    await clock.runUntil(T0+2*MIN);
    expect(total(perMinute(side.calls,T0+MIN))).toBe(0);
    expect(side.peer.filter(c=>c.at>=T0+MIN)).toEqual([]);
    // Shown again: one round at once, and the task, last read 65 s ago, is read in it.
    window.show();
    await clock.runUntil(T0+2*MIN);
    expect(side.calls.filter(c=>c.at===T0+2*MIN).map(c=>c.kind).sort()).toEqual(['devices','overview','room page','room page','status']);
    window.hide();
  });
});

describe('the room list’s overview when nothing changed',()=>{
  test('is answered by its rev in 123 bytes, decrypting nothing',async()=>{
    const clock=new VirtualClock(),side=sidecar(clock);
    clock.now=T0;
    for(let n=0;n<30;n++)await side.control({operation:'ops-action',request:{operation:'submit',endpointId:n%2?MAC3:MAC4,requestId:id(200+n),text:'작업 '+n}});
    await side.control({operation:'ops-action',request:{operation:'ask',fanoutId:id(300),question:'오늘 빌드 번호는?'}});
    const full=await side.control({operation:'ops-ledger',summary:true,limit:200});
    expect([(full.requests as unknown[]).length,(full.fanouts as unknown[]).length]).toEqual([30,1]);
    const proto=OpsSentLedger.prototype as unknown as {decode:(...args:unknown[])=>unknown};
    const decode=proto.decode;let decoded=0;
    proto.decode=function(this:unknown,...args:unknown[]){decoded++;return decode.apply(this,args);};
    try{
      const again=await side.control({operation:'ops-ledger',summary:true,limit:200,rev:full.rev});
      expect(again).toEqual({success:true,unchanged:true,rev:full.rev,finishing:true});
      expect([side.calls.at(-1)!.bytes,decoded]).toEqual([123,0]);
      // The full overview it saves is this ledger's summary page.
      expect(side.calls.at(-2)!.bytes).toBeGreaterThan(10_000);
      // The same holds for a device room's page and 전체방's.
      for(const query of [{deviceId:'dev3',kind:'request',limit:ROOM_DEVICE_PAGE},{kind:'fanout',limit:20}]){
        const page=await side.control({operation:'ops-ledger',...query});
        decoded=0;
        await side.control({operation:'ops-ledger',...query,rev:page.rev});
        expect([side.calls.at(-1)!.bytes,decoded]).toEqual([123,0]);
      }
    }finally{proto.decode=decode;}
  });
});

describe('전체방 and this Mac’s room, open and hidden',()=>{
  test('a question to two Macs still running at minute 10: 37 calls a minute, none hidden',async()=>{
    const clock=new VirtualClock(),side=sidecar(clock),window=openWindow(clock,side.control,'hall');
    await clock.runUntil(T0);
    await side.control({operation:'ops-action',request:{operation:'ask',fanoutId:id(400),question:'각 기기 빌드 번호는?'}});
    await window.loadHall();await window.loadOverview();
    await hideBefore(clock,window,T0+11*MIN);
    // 4 device lists, 12 overviews, 5 room-line reads, 12 hall rounds + 2 after the 2 ask-wait reads (each reads both Macs).
    expect(perMinute(side.calls,T0+10*MIN)).toEqual({devices:4,overview:12,chat:5,'hall page':14,'ask-wait':2});
    expect(side.peer.filter(c=>c.operation==='status'&&c.at>=T0+10*MIN&&c.at<T0+11*MIN).length).toBe(4);
    await clock.runUntil(T0+12*MIN);
    expect(total(perMinute(side.calls,T0+11*MIN))).toBe(0);
  },60_000);
  test('this Mac’s own room: 28 calls a minute, none hidden',async()=>{
    const clock=new VirtualClock(),side=sidecar(clock),window=openWindow(clock,side.control,'self');
    await hideBefore(clock,window,T0+MIN);
    expect(perMinute(side.calls,T0)).toEqual({devices:4,overview:12,received:12});
    await clock.runUntil(T0+2*MIN);
    expect(total(perMinute(side.calls,T0+MIN))).toBe(0);
  });
});

// The tests above hide the window between rounds only. These pin what the loop itself promises in the cases they do not
// reach: hidden while a read is still out, a read that does not answer, and failures (review, 2026-11-09).
describe('the poll loop itself (startRoomPoll)',()=>{
  test('a read that has not answered gets no second read beside it; hidden meanwhile, nothing is read after it',async()=>{
    const clock=new VirtualClock();let calls=0,answer=()=>{};
    const stop=startRoomPoll(()=>{calls++;return new Promise<boolean>(resolve=>{answer=()=>resolve(true);});},ROOM_POLL_MS,clock);
    await clock.runUntil(OPEN+MIN);
    expect(calls).toBe(1);
    // The window hides while that read is out; its answer comes back afterwards.
    stop();answer();
    await clock.runUntil(OPEN+10*MIN);
    expect(calls).toBe(1);
  });
  test('failures back off 10 / 20 / 40 / 60 s and never past 60 s; a success reads every 5 s again',async()=>{
    const clock=new VirtualClock(),at:number[]=[];
    // false, a throw, false, false, false, then two successes and a failure.
    const outcomes:('fail'|'throw'|'ok')[]=['fail','throw','fail','fail','fail','ok','ok','fail'];
    const stop=startRoomPoll(async()=>{const outcome=outcomes[at.length]??'ok';at.push(clock.now-OPEN);
      if(outcome==='throw')throw new Error('읽지 못함');return outcome==='ok';},ROOM_POLL_MS,clock);
    await clock.runUntil(OPEN+200_000);stop();
    expect(at).toEqual([0,10_000,30_000,70_000,130_000,190_000,195_000,200_000]);
  });
});

describe('전체방 reads what its badge counts',()=>{
  const fan=(n:number,state:OpsRequestReceipt['state']):OpsSentFanout=>{
    const at=T0-(10+n)*MIN,requestId=id(600+n);
    return {kind:'fanout',fanoutId:id(500+n),question:'질문 '+n,createdAt:at,updatedAt:at,asked:true,skipped:[],
      devices:[{endpointId:MAC3,deviceId:'dev3',displayName:'아젠투지3호',requestId,
        receipt:{version:'ops-request-v1',requestId,state,createdAt:at,updatedAt:at,windowOpened:true,agent:'claude',sessionId:'session_0001',targetId:'target_0001'}}]};
  };
  test('a fan-out its own page left out for size is read from the room list’s summary; the 21st is not',async()=>{
    // 21 questions: the newest 18 answered, the next three still running. 전체방's page fit only the newest 2 full rows.
    const all=Array.from({length:21},(_,n)=>fan(n,n<18?'completed':'running'));
    const asked:string[][]=[];
    await hallPollRound({load:async()=>all.slice(0,2),overview:()=>all,busy:new Set(),reading:new Set(),lastRead:new Map(),now:()=>T0,alive:()=>false,
      askWait:async t=>{asked.push([t.fanoutId,...t.endpointIds]);}});
    // Read under their own fanoutId at the endpoint they were asked at: exactly the fan-outs the badge counts.
    expect(asked).toEqual([[id(518),MAC3],[id(519),MAC3]]);
    expect(hallOpenFanouts(all,T0).map(f=>f.fanoutId)).toEqual([id(518),id(519)]);
  });
});

describe('the harness runs the window’s own loops',()=>{
  /** Each `usePoll(...)` call of the window with its arguments, split at the top level. */
  function pollCalls(source:string){
    const out:string[][]=[];
    for(let i=source.indexOf('usePoll(');i>=0;i=source.indexOf('usePoll(',i+1)){
      if(source.slice(i-9,i)==='function ')continue;
      const args:string[]=[];let depth=0,start=i+'usePoll('.length;
      for(let j=i+'usePoll'.length;j<source.length;j++){
        const c=source[j]!;
        if('([{'.includes(c))depth++;
        else if(')]}'.includes(c)){depth--;if(depth===0){args.push(source.slice(start,j).trim());break;}}
        else if(c===','&&depth===1){args.push(source.slice(start,j).trim());start=j+1;}
      }
      out.push(args);
    }
    return out;
  }
  test('every loop of the window is one of the loops above, and each stops when the window is hidden',()=>{
    const app=readFileSync(join(import.meta.dir,'..','src','AgentsToZRoomsApp.tsx'),'utf8');
    const calls=pollCalls(app);
    // The app's three (devices, the ledger summaries, 「확인 필요」's bots), this Mac's room, a device room, 전체방's room lines, fan-outs and announcements.
    expect(calls.map(args=>[args[0]!.startsWith('()=>deviceRoomPollRound(')?'deviceRoomPollRound':args[0]!.startsWith('()=>hallPollRound(')?'hallPollRound'
      :/^[A-Za-z]+$/.test(args[0]!)?args[0]:'inline',args[1],args[2]])).toEqual([
      ['loadDevices','ROOM_DEVICES_MS','visible'],['loadOverview','ROOM_POLL_MS','visible'],['inline','ROOM_POLL_MID_MS','visible'],['inline','ROOM_POLL_MS','visible'],
      ['deviceRoomPollRound','ROOM_POLL_MS','visible'],['inline','ROOM_CHAT_MS','visible'],['hallPollRound','ROOM_POLL_MS','visible'],['inline','20_000','visible'],
      ['refresh','15_000','visible']]);
    // 전체방 reads who leads (the 선임 lease) from this Mac's sidecar every 20 s: a local read, nothing is sent.
    expect(calls[7]![0]).toContain("communityControlRequest({operation:'seats'})");
    // 「확인 필요」 reads the bots' own lists (src/agentstozNeedsMe.ts) every 30 s, through the bot window's local route only.
    expect(calls[2]![0]).toContain('await readNeedsMeBots()');
    expect(app).toContain("botRequest({action:'conversations',bot:{botId:b.botId}}),botRequest({action:'routines',bot:{botId:b.botId}})");
    // The inline ones read this Mac's receiving ledger and 전체방's room lines, once a round.
    expect(calls[3]![0]).toContain('await readReceived(shownRev.current)');
    expect(calls[5]![0]).toContain("manageAgentDialogue('community-read',");
    // Announcements add one bounded, visibility-gated read every 15 seconds; errors use the same backoff.
    expect(app).toContain('const result=await readCommunityAnnouncements();');
    expect(calls[8]![3]).toBe('reconnect');
    expect(app).toContain('useEffect(()=>enabled?startRoomPoll(()=>ref.current(),ms):undefined,[enabled,ms,key]);');
    expect(app).toContain("document.visibilityState==='visible'");
    // No other timer of the window reads anything: useNow only redraws the times.
    expect(app.match(/setTimeout\(/g)).toBeNull();
    expect(app.match(/setInterval\(/g)).toHaveLength(1);
    expect(app).toContain('const t=setInterval(()=>setNow(Date.now()),ms);');
    // The sidecar's ledger answer is the envelope this harness measures.
    const server=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(server).toContain("if(body.operation==='ops-ledger')return Response.json({success:true,...await opsSentLedger.page(opsSentLedgerQuery(body)),finishing:OPS_REQUESTS_ENABLED},{headers:responseHeaders});");
  });
});
