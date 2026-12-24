import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsSentLedger} from '../src/opsSentLedger';
import {opsSentPageFromReply,opsSentPhase,type OpsSentRequest} from '../src/opsSentLedgerModel';
import {OpsSentFinisher,opsSentFollowUp,opsSentFollowUpTarget,OPS_SENT_FOLLOW_UP_WINDOW_MS,OPS_SENT_NOT_FOUND_MARGIN_MS,OPS_SENT_SENDING_GRACE_MS} from '../src/opsSentFinisher';
import {createOpsRequestDispatch} from '../src/opsRequestDispatch';
import {AgentDialogueHostError,AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT} from '../src/agentDialogueHost';
import {requestView,ROOM_FOLLOW_UP_WHEN_BACK} from '../src/agentstozRoomsTimeline';
import {OPS_REQUEST_NOT_FOUND_MESSAGE,type OpsRequestReceipt} from '../src/opsRequestProtocol';

// 2026-11-08 「단톡방 잘 이용하면 항상 소통되잖아」: a sent request finishes by itself — the same two same-ID actions a person
// presses in the 「아젠투지 대화」 window, done by the sidecar, never under a new ID and never a resend of an unknown outcome.

const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const id=(n:number)=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const NOW=Date.parse('2026-11-08T08:00:00Z');
const MAC1=id(901);
const row=(extra:Partial<OpsSentRequest>={}):OpsSentRequest=>({kind:'request',requestId:id(1),endpointId:MAC1,deviceId:'mac1',displayName:'1호',
  text:'README 한 줄 써 줘',createdAt:NOW-60_000,updatedAt:NOW-60_000,followUp:true,...extra});
const fail=(code:string,outcome:'not-sent'|'unknown'|'answered',at:number)=>({code,outcome,message:'x',at});
const receipt=(requestId:string,state:OpsRequestReceipt['state']='queued'):OpsRequestReceipt=>({version:'ops-request-v1',requestId,state,createdAt:NOW,updatedAt:NOW,windowOpened:false,
  ...(state==='completed'?{result:'끝났습니다.',evidence:'git log'}:{})});

describe('what a row may get by itself',()=>{
  test('each phase gets the same-ID action it allows, and only rows that promised it, for a day',()=>{
    const unreached=fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW-30_000);
    expect(opsSentFollowUp(row({failure:unreached}),NOW)).toBe('submit');
    expect(opsSentFollowUp(row({failure:fail('COMMUNITY_PEER_OFFLINE','not-sent',NOW)}),NOW)).toBe('submit');
    // A refusal that does not pass by itself waits for a person.
    expect(opsSentFollowUp(row({failure:fail('OPS_REQUEST_RECEIVER_NOT_MAC','not-sent',NOW)}),NOW)).toBeNull();
    expect(opsSentFollowUp(row({failure:fail('OPS_REQUEST_PERMISSION','not-sent',NOW)}),NOW)).toBeNull();
    // Unknown outcome: read only, never sent again.
    expect(opsSentFollowUp(row({failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-30_000)}),NOW)).toBe('status');
    expect(opsSentFollowUp(row({receipt:receipt(id(1),'running')}),NOW)).toBe('status');
    expect(opsSentFollowUp(row({receipt:receipt(id(1),'completed')}),NOW)).toBeNull();
    expect(opsSentFollowUp(row({failure:fail('OPS_REQUEST_FAILED','answered',NOW)}),NOW)).toBeNull();
    expect(opsSentFollowUp(row({updatedAt:NOW-1000}),NOW)).toBeNull();
    expect(opsSentFollowUp(row({updatedAt:NOW-OPS_SENT_SENDING_GRACE_MS}),NOW)).toBe('status');
    // 「없음」 counts toward a resend only past every window in which the failed attempt could still be taken.
    const timeout=fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-20*60_000);
    const notFound=(at:number)=>({code:'OPS_REQUEST_NOT_FOUND',outcome:'answered' as const,message:OPS_REQUEST_NOT_FOUND_MESSAGE,at});
    expect(opsSentFollowUp(row({failure:timeout,check:notFound(timeout.at+60_000)}),NOW)).toBe('status');
    expect(opsSentFollowUp(row({failure:timeout,check:notFound(timeout.at+OPS_SENT_NOT_FOUND_MARGIN_MS)}),NOW)).toBe('submit');
    expect(opsSentFollowUp(row({check:notFound(NOW)}),NOW)).toBe('status');
    // Older rows and rows from before this build wait for a person.
    expect(opsSentFollowUp(row({failure:unreached,followUp:undefined}),NOW)).toBeNull();
    expect(opsSentFollowUp(row({failure:unreached,createdAt:NOW-OPS_SENT_FOLLOW_UP_WINDOW_MS-1}),NOW)).toBeNull();
  });
});

test('the window says a row finishes by itself instead of asking for a press, and an older row still asks',()=>{
  const unreached=row({failure:{...fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW),message:AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT}});
  expect(requestView(unreached,NOW)).toMatchObject({label:'상대 연결 대기',tone:'pending',canResend:true});
  expect(requestView(unreached,NOW).note).toContain('자동으로 다시 보냅니다');
  expect(requestView({...unreached,followUp:undefined},NOW).label).toBe('보내지 않음');
  expect(requestView(unreached).label).toBe('보내지 않음');
  const unknown=row({failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW)});
  expect(requestView(unknown,NOW).note).toContain('결과를 계속 확인합니다');
  expect(requestView(unknown,NOW).note).not.toContain('다시 보냅니다');
});

test('only a sidecar that runs the follow-up lets the window promise it',()=>{
  const unreached=row({followUp:true,failure:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',message:'닿지 않음',outcome:'not-sent',at:NOW-1000}});
  expect(opsSentPageFromReply({requests:[unreached],fanouts:[],finishing:true}).requests[0]!.followUp).toBe(true);
  for(const reply of [{requests:[unreached],fanouts:[]},{requests:[unreached],fanouts:[],finishing:'yes'}]){
    const shown=opsSentPageFromReply(reply).requests[0]!;
    expect(shown.followUp).toBeUndefined();
    expect(requestView(shown,NOW).label).toBe('보내지 않음');
  }
});

describe('the finisher',()=>{
  function make(rows:OpsSentRequest[],options:{inside?:boolean;present?:string[];answer?:(request:Record<string,unknown>)=>Promise<unknown>}={}){
    let now=NOW;const calls:Record<string,unknown>[]=[],lines:string[]=[];
    const finisher=new OpsSentFinisher({list:async()=>({requests:rows,fanouts:[]}),now:()=>now,log:line=>lines.push(line),
      devices:async()=>({inside:options.inside??true,devices:(options.present??[MAC1]).map(endpointId=>({endpointId}))}),
      dispatch:async request=>{calls.push(request);return options.answer?.(request);}},{perTick:2,firstDelayMs:15_000,maxDelayMs:60_000});
    return {finisher,calls,lines,advance:(ms:number)=>{now+=ms;}};
  }
  test('a not-sent row is sent again with its own ID and text, then waits out a growing delay',async()=>{
    const unreached=row({failure:fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW-30_000)});
    const f=make([unreached],{answer:async()=>{throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED',AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT,409,'not-sent');}});
    expect(await f.finisher.tick()).toEqual({acted:1});
    expect(f.calls).toEqual([{operation:'submit',endpointId:MAC1,requestId:id(1),text:'README 한 줄 써 줘'}]);
    expect(f.lines).toEqual([`[OpsFollowUp] submit ${id(1).slice(0,8)} after not-sent (attempt 1): AGENT_DIALOGUE_CONTROL_UNREACHED`]);
    expect(f.lines.join('')).not.toContain('README');
    expect(await f.finisher.tick()).toEqual({acted:0});
    f.advance(15_000);expect(await f.finisher.tick()).toEqual({acted:1});
    f.advance(15_000);expect(await f.finisher.tick()).toEqual({acted:0});
    f.advance(15_000);expect(await f.finisher.tick()).toEqual({acted:1});
    expect(f.calls.every(c=>c.requestId===id(1))).toBe(true);
  });
  test('an unknown row is only read; a phase change restarts the delay',async()=>{
    const rows=[row({failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-30_000)})];
    const f=make(rows);
    await f.finisher.tick();
    expect(f.calls).toEqual([{operation:'status',endpointId:MAC1,requestId:id(1)}]);
    rows[0]={...rows[0]!,receipt:receipt(id(1),'running')};
    expect(opsSentPhase(rows[0]!)).toBe('pending');
    expect(await f.finisher.tick()).toEqual({acted:1});
    expect(f.calls.filter(c=>c.operation==='submit')).toEqual([]);
  });
  test('nothing is done outside the community, for a device that left, or past the per-tick cap',async()=>{
    const unreached=(n:number)=>row({requestId:id(n),createdAt:NOW-60_000+n,failure:fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW)});
    expect((await make([unreached(1)],{inside:false}).finisher.tick()).acted).toBe(0);
    expect((await make([unreached(1)],{present:[id(902)]}).finisher.tick()).acted).toBe(0);
    const f=make([unreached(3),unreached(1),unreached(2)]);
    expect(await f.finisher.tick()).toEqual({acted:2});
    expect(f.calls.map(c=>c.requestId)).toEqual([id(1),id(2)]);
  });
  test('a device back under a new endpoint is followed there, same ID; a 「없음」 resend becomes a read there (2026-11-08)',async()=>{
    const MOVED=id(905),listed=[{endpointId:MOVED,deviceId:'mac1'}];
    const unreached=row({requestId:id(1),createdAt:NOW-60_000,failure:fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW-30_000)});
    const unknown=row({requestId:id(2),createdAt:NOW-50_000,failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-30_000)});
    const notFound=row({requestId:id(3),createdAt:NOW-40_000,failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-20*60_000),
      check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:OPS_REQUEST_NOT_FOUND_MESSAGE,at:NOW-60_000}});
    expect(opsSentFollowUp(notFound,NOW)).toBe('submit');
    const calls:Record<string,unknown>[]=[],lines:string[]=[];
    const finisher=new OpsSentFinisher({list:async()=>({requests:[unreached,unknown,notFound],fanouts:[]}),now:()=>NOW,log:line=>lines.push(line),
      devices:async()=>({inside:true,devices:listed}),dispatch:async request=>{calls.push(request);}},{perTick:3,firstDelayMs:15_000,maxDelayMs:60_000});
    // Before, every row of 1호 was skipped once its endpoint changed: nothing was followed until a person pressed a button.
    expect(await finisher.tick()).toEqual({acted:3});
    expect(calls).toEqual([
      {operation:'submit',endpointId:MOVED,requestId:id(1),text:'README 한 줄 써 줘'},
      {operation:'status',endpointId:MOVED,requestId:id(2)},
      {operation:'status',endpointId:MOVED,requestId:id(3)},
    ]);
    expect(lines.filter(l=>l.includes('skip'))).toEqual([`[OpsFollowUp] skip ${id(3).slice(0,8)}: endpoint changed → status only`]);
    // At its own endpoint the 「없음」 row is still sent again, same ID.
    expect(opsSentFollowUpTarget(notFound,'submit',[{endpointId:MAC1,deviceId:'mac1'}])).toEqual({endpointId:MAC1,action:'submit',skip:null});
  });
  test('a row held back because its device is not listed is logged once, and again only after it was followed',async()=>{
    const unknown=row({failure:fail('AGENT_DIALOGUE_CONTROL_TIMEOUT','unknown',NOW-30_000)});
    let listed:{endpointId:string;deviceId?:string}[]=[{endpointId:id(902),deviceId:'mac2'}];const lines:string[]=[];let now=NOW;
    const finisher=new OpsSentFinisher({list:async()=>({requests:[unknown],fanouts:[]}),now:()=>now,log:line=>lines.push(line),
      devices:async()=>({inside:true,devices:listed}),dispatch:async()=>{}},{perTick:2,firstDelayMs:15_000,maxDelayMs:60_000});
    for(let n=0;n<4;n++){expect(await finisher.tick()).toEqual({acted:0});now+=15_000;}
    expect(lines).toEqual([`[OpsFollowUp] skip ${id(1).slice(0,8)}: device not listed`]);
    listed=[{endpointId:MAC1,deviceId:'mac1'}];expect(await finisher.tick()).toEqual({acted:1});
    listed=[];now+=15_000;await finisher.tick();now+=15_000;await finisher.tick();
    expect(lines.filter(l=>l.includes('device not listed')).length).toBe(2);
  });
  // 2026-12-06 (F2): 434f0cf7 was resent 207 times on 12-03 and its lines could not say to which Mac.
  test('its lines name the seat of the row\'s device when one is known, never a name or ID',async()=>{
    const unreached=row({failure:fail('AGENT_DIALOGUE_CONTROL_UNREACHED','not-sent',NOW-30_000)});
    const run=async(seatOf:(deviceId:string)=>string|null,listed:{endpointId:string;deviceId?:string}[]=[{endpointId:MAC1,deviceId:'mac1'}])=>{
      const lines:string[]=[],asked:string[]=[];
      const finisher=new OpsSentFinisher({list:async()=>({requests:[unreached],fanouts:[]}),now:()=>NOW,log:line=>lines.push(line),
        seatOf:deviceId=>{asked.push(deviceId);return seatOf(deviceId);},
        devices:async()=>({inside:true,devices:listed}),dispatch:async()=>{}},{perTick:2,firstDelayMs:15_000,maxDelayMs:60_000});
      await finisher.tick();return {lines,asked};
    };
    const seated=await run(()=>'3호');
    expect(seated.lines).toEqual([`[OpsFollowUp] submit ${id(1).slice(0,8)} after not-sent (attempt 1): ok seat=3호`]);
    expect(seated.asked).toEqual(['mac1']);
    expect((await run(()=>'3호',[{endpointId:id(902),deviceId:'mac2'}])).lines).toEqual([`[OpsFollowUp] skip ${id(1).slice(0,8)}: device not listed seat=3호`]);
    // No seat, a name, an ID or a throwing lookup: the line is as before.
    for(const seatOf of [()=>null,()=>'아젠투지3호',()=>'mac1',()=>'0호',()=>{throw Error('lease read failed');}])
      expect((await run(seatOf)).lines).toEqual([`[OpsFollowUp] submit ${id(1).slice(0,8)} after not-sent (attempt 1): ok`]);
  });
});

test('a room whose device left says the follow-up resumes when it is back, not that it goes on now',()=>{
  const unknown=row({failure:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',message:'늦음.',outcome:'unknown',at:NOW-30_000}});
  expect(requestView(unknown,NOW,{present:false}).note).toBe(`늦음. ${ROOM_FOLLOW_UP_WHEN_BACK} 새 작업으로 보내지 마세요.`);
  expect(requestView(unknown,NOW,{present:true}).note).toContain('결과를 계속 확인합니다');
  const unreached=row({failure:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',message:'닿지 않음.',outcome:'not-sent',at:NOW-30_000}});
  expect(requestView(unreached,NOW,{present:false}).note).toBe('닿지 않음. 기기가 목록에 다시 들어오면 지금 쓰는 이 기기가 같은 요청 ID로 자동으로 다시 보냅니다.');
});

// RC review (2026-12-07): these notes are computed on whichever device opens 「아젠투지 대화」 — a Windows PC too (#197) — so
// the device that follows the row up is 「지금 쓰는 이 기기」, never 「이 Mac」; a bare 「이 기기」 would read as the room's device.
test('a device room names the device that follows up 지금 쓰는 이 기기, never 이 Mac',()=>{
  expect(ROOM_FOLLOW_UP_WHEN_BACK).toBe('기기가 목록에 다시 들어오면 지금 쓰는 이 기기가 같은 요청 ID로 이어서 확인합니다.');
  const unreached=row({failure:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',message:'닿지 않음.',outcome:'not-sent',at:NOW-30_000}});
  const unknown=row({failure:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',message:'늦음.',outcome:'unknown',at:NOW-30_000}});
  expect(requestView(unreached,NOW,{present:true}).note).toBe('닿지 않음. 상대 기기가 다시 연결되면 지금 쓰는 이 기기가 같은 요청 ID로 자동으로 다시 보냅니다.');
  expect(requestView(unknown,NOW,{present:true}).note).toBe('늦음. 지금 쓰는 이 기기가 같은 요청 ID로 결과를 계속 확인합니다. 새 작업으로 보내지 마세요.');
  expect(requestView(row({updatedAt:NOW-OPS_SENT_SENDING_GRACE_MS}),NOW).note).toBe('지금 쓰는 이 기기가 보내던 중 답을 받지 못했을 수 있습니다. 같은 요청 ID로 확인합니다.');
  const notes=[ROOM_FOLLOW_UP_WHEN_BACK,...[unreached,unknown,row({updatedAt:NOW-OPS_SENT_SENDING_GRACE_MS})]
    .flatMap(r=>[true,false].map(present=>requestView(r,NOW,{present}).note??''))];
  for(const note of notes){
    expect(note).not.toMatch(/Mac|⌘/);
    expect(note.replaceAll('지금 쓰는 이 기기','')).not.toContain('이 기기');
  }
});

test('the sidecar follows up only a day of requests, read straight from the ledger',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-ops-finisher-'));roots.push(dir);
  const ledger=new OpsSentLedger(dir,{read:async()=>Buffer.alloc(32,9),create:async()=>Buffer.alloc(32,9)});
  const device={endpointId:MAC1,deviceId:'mac1',displayName:'1호',text:'t'};
  await ledger.beginRequest({...device,requestId:id(1)},NOW-OPS_SENT_FOLLOW_UP_WINDOW_MS-1);
  await ledger.beginRequest({...device,requestId:id(2)},NOW-60_000);
  await ledger.beginFanout({fanoutId:id(3),question:'q'},NOW);
  const day=await ledger.list({kind:'request',limit:200,since:NOW-OPS_SENT_FOLLOW_UP_WINDOW_MS});
  expect([day.requests.map(r=>r.requestId),day.fanouts]).toEqual([[id(2)],[]]);
  const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  expect(source).toContain("new OpsSentFinisher({list:()=>opsSentLedger.list({kind:'request',limit:200,since:Date.now()-OPS_SENT_FOLLOW_UP_WINDOW_MS})");
});

describe('with the real ledger and dispatch',()=>{
  const devices=[{endpointId:MAC1,deviceId:'mac1',displayName:'1호',kind:'ops' as const,lastSeenAt:new Date(NOW).toISOString(),platform:'darwin' as const}];
  test('a phone can read an admitted result before background backoff is due, through its original device and request',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-ops-finisher-'));roots.push(dir);
    const ledger=new OpsSentLedger(dir,{read:async()=>Buffer.alloc(32,9),create:async()=>Buffer.alloc(32,9)});
    const scope='a'.repeat(64),intent='b'.repeat(64),requestId=id(12),moved=id(905);
    const original=row({requestId,createdAt:NOW});
    await ledger.beginRequest({...original,phoneRoom:{scope,intent}},NOW);
    await ledger.recordRequest(requestId,{receipt:receipt(requestId,'running')},NOW);
    let now=NOW,visible=false,listing=devices;
    const calls:{endpointId:string;operation:unknown;requestId:unknown;timeout?:number}[]=[];
    const listDevices=async()=>({inside:true,devices:listing});
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:listDevices,now:()=>now,ledger,
      call:async(endpointId,request,timeout)=>{
        calls.push({endpointId,...request,timeout} as typeof calls[number]);
        return {ok:true,body:{receipt:receipt(requestId,visible?'completed':'running')}};
      }});
    const finisher=new OpsSentFinisher({list:()=>ledger.list(),devices:listDevices,dispatch,readPending:dispatch.readOriginal,now:()=>now});
    for(const elapsed of [15,30,60,120,240,480]){now=NOW+elapsed*1000;expect(await finisher.tick()).toEqual({acted:1});}
    now=NOW+516_000;
    expect(await finisher.tick()).toEqual({acted:0});
    const other=(await ledger.phoneRoomRequests([requestId],'c'.repeat(64),now)).map(({request})=>request);
    expect(other).toEqual([]);
    expect(await finisher.observePending(other,()=>true)).toBe(false);
    listing=[devices[0]!,{...devices[0]!,endpointId:moved}];
    await expect(dispatch.readOriginal(original,()=>true)).rejects.toThrow('기기 목록');
    expect(calls).toHaveLength(6);
    listing=[{...devices[0]!,deviceId:'a-different-device'}, {...devices[0]!,endpointId:moved}];visible=true;
    const scoped=(await ledger.phoneRoomRequests([requestId],scope,now)).map(({request})=>request);
    expect(await finisher.observePending(scoped,()=>true)).toBe(true);
    expect(calls.at(-1)).toMatchObject({endpointId:moved,operation:'status',requestId,timeout:5000});
    expect(calls).toHaveLength(7);
    expect((await ledger.phoneRoomRequests([requestId],scope,now))[0]?.request.receipt?.state).toBe('completed');
  });

  test('visible reads share the finisher budget, coalesce by request, and do not observe an unadmitted request',async()=>{
    const running=row({receipt:receipt(id(1),'running')});
    const second=row({requestId:id(2),receipt:receipt(id(2),'running')});
    const unsent=row({requestId:id(3),failure:fail('COMMUNITY_PEER_OFFLINE','not-sent',NOW-15_000)});
    let release!:()=>void;
    const pause=new Promise<void>(resolve=>{release=resolve;});
    const reads:string[]=[],background:unknown[]=[];
    const finisher=new OpsSentFinisher({list:async()=>({requests:[running,second,unsent],fanouts:[]}),
      devices:async()=>({inside:true,devices}),dispatch:async request=>{background.push(request.requestId);},now:()=>NOW,
      readPending:async task=>{reads.push(task.requestId);await pause;}},{perTick:2});
    expect(await finisher.observePending([unsent],()=>true)).toBe(false);
    expect(await finisher.observePending([running],()=>false)).toBe(false);
    const first=finisher.observePending([running],()=>true);
    expect(await finisher.observePending([running],()=>true)).toBe(false);
    expect(await finisher.tick()).toEqual({acted:1});
    expect(background).toEqual([id(2)]);
    expect(await finisher.observePending([second],()=>true)).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(reads).toEqual([id(1)]);
  });

  test('a phone voice receipt is kept for its pairing and is excluded from the unscoped Rooms finisher',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-ops-finisher-'));roots.push(dir);
    const ledger=new OpsSentLedger(dir,{read:async()=>Buffer.alloc(32,9),create:async()=>Buffer.alloc(32,9)});
    const request={endpointId:MAC1,deviceId:'mac1',displayName:'1호',text:'원래 요청'};
    const voiceScope='a'.repeat(64);
    const failed={code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent' as const,message:'기기에 닿지 않았습니다.',at:NOW};
    await ledger.beginRequest({...request,requestId:id(1),voiceScope},NOW);
    await ledger.beginRequest({...request,requestId:id(2)},NOW);
    await ledger.recordRequest(id(1),{failure:failed},NOW);
    await ledger.recordRequest(id(2),{failure:failed},NOW);
    const sent:unknown[]=[];
    const finisher=new OpsSentFinisher({
      list:()=>ledger.list(),devices:async()=>({inside:true,devices}),
      dispatch:async value=>{sent.push(value.requestId);},now:()=>NOW+15_000,
    });
    expect(await finisher.tick()).toEqual({acted:1});
    expect(sent).toEqual([id(2)]);
    expect(await ledger.voiceRequestRoute(id(1),voiceScope,NOW+15_000)).toEqual({endpointId:MAC1,deviceId:'mac1'});
    expect((await ledger.list()).requests.find(row=>row.requestId===id(1))?.followUp).toBeUndefined();
  });

  test('a request to a Mac that was off is admitted once it is back, under the same ID, and nothing else is sent',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-ops-finisher-'));roots.push(dir);
    const ledger=new OpsSentLedger(dir,{read:async()=>Buffer.alloc(32,9),create:async()=>Buffer.alloc(32,9)});
    let now=NOW,online=false;const sent:Record<string,unknown>[]=[];
    const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},devices:async()=>({inside:true,devices}),now:()=>now,sleep:async()=>{},ledger,
      call:async(_endpointId,request)=>{sent.push(request);
        if(!online)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED',AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT,409,'not-sent');
        return {ok:true,body:{receipt:receipt(String(request.requestId),request.operation==='status'?'completed':'queued')}};}});
    const first=await dispatch({operation:'submit',endpointId:MAC1,requestId:id(7),text:'새 프로젝트 만들어 줘'}).then(()=>null,e=>e);
    expect([first?.code,(await ledger.list()).requests[0]!.followUp,opsSentPhase((await ledger.list()).requests[0]!)]).toEqual(['AGENT_DIALOGUE_CONTROL_UNREACHED',true,'not-sent']);
    const finisher=new OpsSentFinisher({list:()=>ledger.list({limit:200}),devices:async()=>({inside:true,devices}),dispatch:r=>dispatch(r),now:()=>now});
    now+=15_000;await finisher.tick();
    expect(opsSentPhase((await ledger.list()).requests[0]!)).toBe('not-sent');
    online=true;now+=60_000;await finisher.tick();
    expect(opsSentPhase((await ledger.list()).requests[0]!)).toBe('pending');
    now+=60_000;await finisher.tick();
    const done=(await ledger.list()).requests[0]!;
    expect([opsSentPhase(done),done.receipt?.state]).toEqual(['done','completed']);
    now+=60_000;expect(await finisher.tick()).toEqual({acted:0});
    expect(sent.map(r=>[r.operation,r.requestId])).toEqual([['submit',id(7)],['submit',id(7)],['submit',id(7)],['status',id(7)]]);
  });
});
