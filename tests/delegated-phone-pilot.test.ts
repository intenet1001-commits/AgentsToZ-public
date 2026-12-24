import {expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {DelegatedPhonePilotHost} from '../src/delegatedPhonePilotHost';
import {createDelegatedPhoneKat} from '../src/delegatedPhoneKat';
import {DefaultInputRefused,NativeHelperExit,type NativePhoneAudio,type PhoneNative} from '../src/delegatedPhoneNative';
import {PHONE_CALL_NOT_VISIBLE,PHONE_NOT_VISIBLE_BEFORE_CONSENT,PhoneDialRefused} from '../src/delegatedPhone';
import {startDelegatedPhoneGemini} from '../src/delegatedPhoneGemini';
import {KAT_STATUS_POLL_LIMIT_MS,KAT_STATUS_POLL_MS,katCallStatusLabel,type PhonePilotState,type PhonePilotStatus} from '../src/delegatedPhonePilotProtocol';

test('Kakao Voice Talk only checks or opens the local app and does not require a phone', async () => {
  const calls:boolean[]=[];
  const host = new DelegatedPhonePilotHost({
    kakao:async open=>{calls.push(open);return open?'running':'installed';},
    gemini:{status:()=>({configured:false,model:''}),runtimeKey:async()=>{throw Error('unexpected Gemini access');}},
    voiceBusy:()=>false,
  });
  expect(await host.perform({action:'kakao.status'})).toEqual({status:'installed'});
  await expect(host.perform({action:'kakao.open',url:'tel:020000000'})).rejects.toThrow('요청을 확인하세요');
  await expect(host.perform({action:'kakao.dial'})).rejects.toThrow();
  expect(calls).toEqual([false]);
  expect(await host.perform({action:'kakao.open'})).toEqual({status:'running'});
  expect(calls).toEqual([false,true]);
});

test('KAT Cloud setup is independent of iPhone and validates a replacement before saving it', async () => {
  let stored: string | null = null;
  const requests: string[] = [];
  const kat = createDelegatedPhoneKat({
    get: async () => stored,
    set: async key => { stored = key; },
    remove: async () => { stored = null; },
  }, (async (url, options) => {
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe('https://studio-gateway.zerocall.kr');
    expect(options?.method).toBe('GET');
    expect(options?.redirect).toBe('error');
    const key = new Headers(options?.headers).get('x-api-key');
    requests.push(parsed.pathname + parsed.search);
    if (key !== 'fixture-kat-key') return Response.json({message:'echo '+key},{status:401});
    switch (parsed.pathname) {
      case '/auth-check': return Response.json({code:'0',result:{groupIdList:[1,2,3,4,2]}});
      case '/group/1/agent': return Response.json({code:'0',result:[
        {direction:'OUTBOUND',status:'ACTIVE',prompt:'private agent prompt'},
        {direction:'OUTBOUND',status:'DISABLED'},
      ]});
      case '/group/2/agent': return Response.json({code:'AU017'},{status:403});
      case '/group/3/agent': return Response.json({code:'AG002'},{status:403});
      default: return Response.json({code:'0',result:{unexpected:true}});
    }
  }) as typeof fetch);
  const host = new DelegatedPhonePilotHost({
    kat, gemini:{status:()=>({configured:false,model:''}),runtimeKey:async()=>''}, voiceBusy:()=>false,
  });
  expect(await host.perform({action:'kat.status'})).toEqual({configured:false});
  const verified = await host.perform({action:'kat.save',apiKey:' fixture-kat-key '});
  expect(verified).toEqual({configured:true,remainingGroups:0,groups:[
    {id:1,state:'listed',agents:2,active:1},
    {id:2,state:'plan-required'},
    {id:3,state:'ai-disabled'},
    {id:4,state:'unavailable'},
  ]});
  expect(requests).toEqual(['/auth-check',...[1,2,3,4].map(id=>`/group/${id}/agent?direction=OUTBOUND`)]);
  expect(await host.perform({action:'kat.status'})).toEqual({configured:true});
  await expect(host.perform({action:'kat.save',apiKey:'bad-key'})).rejects.toThrow('API 키를 거부했습니다');
  await expect(host.perform({action:'kat.save',apiKey:'ok\nbad'})).rejects.toThrow('요청 내용을 확인하세요');
  expect(await kat.perform({action:'kat.status'})).toEqual({configured:true});
  expect(await host.perform({action:'kat.check'})).toEqual(verified);
  expect(await host.perform({action:'kat.remove'})).toEqual({configured:false});
  expect(stored).toBeNull();
});

test('KAT fetches the published tool schema and sends one confirmed dial with a stable idempotency key', async () => {
  const calls:Array<Record<string,any>>=[];
  let fail=false;
  const kat=createDelegatedPhoneKat({get:async()=>'fixture-key',set:async()=>{},remove:async()=>{}},(async (url,init)=>{
    expect(new URL(String(url)).origin).toBe('https://studio-gateway.zerocall.kr');
    if (String(url).endsWith('/auth-check')) return Response.json({code:'0',result:{groupIdList:[42,84]}});
    if (String(url).endsWith('/group/84/agent?direction=OUTBOUND')) return Response.json({code:'0',result:[]});
    if (String(url).endsWith('/group/42/agent?direction=OUTBOUND')) return Response.json({code:'0',result:[
      {id:7,name:'Fixture agent',direction:'OUTBOUND',status:'ACTIVE'},
    ]});
    const req=JSON.parse(String(init?.body));
    calls.push(req);
    if (req.method==='tools/list') return Response.json({jsonrpc:'2.0',id:req.id,result:{tools:[{
      name:'create_ai_outbound_call',inputSchema:{type:'object',properties:{
        groupId:{type:'integer'},idempotencyKey:{type:'string'},agentId:{type:'integer'},inputs:{type:'object'},
      },required:['idempotencyKey','agentId','inputs']},
    }]}});
    if(fail)throw Error('lost receipt');
    const data=req.params.name==='create_ai_outbound_call'?{requestId:'fixture-request'}:{callStatus:'COMPLETED'};
    return Response.json({jsonrpc:'2.0',id:req.id,result:{content:[{type:'text',text:JSON.stringify(data)}]}});
  }) as typeof fetch);
  const host=new DelegatedPhonePilotHost({kat,voiceBusy:()=>false,
    gemini:{status:()=>({configured:false,model:''}),runtimeKey:async()=>''}});
  const form=await host.perform({action:'kat.dial-form'}) as {token:string;groups:number[];fields:{name:string;group?:boolean;required:boolean}[];agents:unknown[]};
  const args={groupId:42,agentId:7,inputs:{number:'020000000',purpose:'테스트'}};
  expect(form.fields.map(f=>f.name)).toEqual(['groupId','agentId','inputs']);
  expect(form.groups).toEqual([42,84]);
  expect(form.fields[0]).toMatchObject({name:'groupId',group:true,required:true});
  await expect(host.perform({action:'kat.dial',token:form.token,values:{agentId:7,inputs:args.inputs}})).rejects.toThrow('발신 항목');
  expect(form.agents).toEqual([{groupId:42,id:7,name:'Fixture agent'}]);
  expect(calls.map(r=>r.method)).toEqual(['tools/list']);
  await expect(host.perform({action:'kat.dial',token:form.token,values:{...args,groupId:99}})).rejects.toThrow('그룹');
  const draft={action:'kat.dial',token:form.token,values:args};
  expect(await host.perform(draft)).toEqual({phase:'accepted',requestId:'fixture-request'});
  expect(calls.at(-1)?.params).toEqual({name:'create_ai_outbound_call',arguments:{...args,idempotencyKey:form.token}});
  await expect(host.perform(draft)).rejects.toThrow('만료');
  expect(await host.perform({action:'kat.call-status'})).toEqual({status:'COMPLETED'});
  const next=await host.perform({action:'kat.dial-form'}) as {token:string};
  fail=true;
  expect(await host.perform({...draft,token:next.token})).toEqual({phase:'unknown'});
  expect(await host.perform({action:'kat.call-receipt'})).toEqual({receipt:{phase:'unknown'}});
  const blocked=await host.perform({action:'kat.dial-form'}) as {token:string};
  await expect(host.perform({...draft,token:blocked.token})).rejects.toThrow('이전 요청');
  expect(calls.filter(r=>r.params.name==='create_ai_outbound_call')).toHaveLength(2);
});

interface FixtureOptions {operationTimeoutMs?:number;probe?:(signal?:AbortSignal)=>Promise<void>;koreanVoice?:()=>Promise<string|undefined>;
  status?:()=>Promise<Awaited<ReturnType<PhoneNative['status']>>>;
  /** Use the real Gemini relay with a connect that never resolves and this disclosure player. */
  realGemini?:{announce:()=>Promise<boolean>};
  /** More host dependencies (default input, input record, Kakao accessibility). */
  extra?:Partial<ConstructorParameters<typeof DelegatedPhonePilotHost>[0]>}
function fixture(watchdogMs=1000,options:FixtureOptions={}) {
  const events:string[]=[];
  const id=randomUUID();
  const start={action:'start',id,voice:'default',name:'테스트 상대',number:'020000000',purpose:'창가 자리 문의'};
  let stopAudio: (value:boolean)=>void=()=>{};
  let routeReady=true, routeIssue:string|undefined, usb=true, localBusy=false, callActive=false;
  const activeReads:boolean[]=[];
  /** KakaoTalk call status (kakao-audio-status): queued reads first, then `kakaoActive`. */
  const kakaoReads:boolean[]=[];
  let kakaoActive=false;
  let probes=0, audioVoice:string|undefined;
  let audioFailure:((reason?:string,stage?:string)=>void)|undefined;
  const native:PhoneNative={
    async status(){
      if(options.status)return options.status();
      const active=activeReads.length?activeReads.shift()!:callActive;
      return {usb,phone:true,loopback:true,active};
    },
    async routeIssue(){return routeIssue;},
    async dial(_number,signal){signal.throwIfAborted();events.push('dial');callActive=true;},
    async show(){events.push('show');},
    audio(signal,failure,voice){
      events.push('route');
      audioFailure=failure;
      audioVoice=voice;
      const audio={
        ready:routeReady?Promise.resolve():Promise.reject(Error('wrong route')),
        stopped:new Promise<boolean>(resolve=>{stopAudio=resolve;}),
        stop(){if(!events.includes('stop'))events.push('stop');},
        ...(options.realGemini?{verified:()=>true,announce:options.realGemini.announce,
          capture:()=>()=>{},inject(){},clearOutput(){}}:{}),
      };
      signal.addEventListener('abort',()=>audio.stop(),{once:true});
      return audio as unknown as NativePhoneAudio;
    },
  };
  const realGemini=options.realGemini;
  const host=new DelegatedPhonePilotHost({native,watchdogMs,voiceBusy:()=>localBusy,endedProbeMs:5,endedPollMs:10,
    operationTimeoutMs:options.operationTimeoutMs,koreanVoice:options.koreanVoice,
    kakaoCall:{
      async prepare(name){events.push('find:'+name);return 'fixture-window';},
      bind(name,binding){
        expect(binding).toBe('fixture-window');
        return {...native,async status(){return {phone:true,usb:true,loopback:true,active:kakaoReads.length?kakaoReads.shift()!:kakaoActive};},
          async dial(_number,signal){signal.throwIfAborted();events.push('kakao:'+name);}};
      },
    },
    gemini:{status:()=>({configured:true,model:'fixture'}),runtimeKey:async()=>'fixture-key',
      probe:async(_timeoutMs,signal)=>{probes++;await options.probe?.(signal);}},
    relay:relayOptions=>{
      if(realGemini)return startDelegatedPhoneGemini({...relayOptions,connect:()=>new Promise(()=>{})});
      const options=relayOptions;
      events.push('provider');
      options.caption({speaker:'peer',text:'자리 있습니다.',final:true});
      return {ready:Promise.resolve(),stop:()=>events.push('provider-stop'),steer:text=>events.push('steer:'+text)};
    },
    ...options.extra,
  });
  const perform=async(action:string,fields:Record<string,unknown>={})=>host.perform({id,action,...fields}) as Promise<PhonePilotState>;
  const until=async(predicate:(value:PhonePilotState)=>boolean)=>{
    for(let retry=0;retry<100;retry++){
      const value=await perform('state');
      if(predicate(value))return value;
      await Bun.sleep(2);
    }
    throw Error('expected call state did not arrive');
  };
  return {host,id,start,events,perform,until,stop:()=>stopAudio(true),
    failRoute:()=>{routeReady=false;},setRouteIssue:(issue?:string)=>{routeIssue=issue;},
    unplug:()=>{usb=false;},startLocal:()=>{localBusy=true;},
    probes:()=>probes,audioVoice:()=>audioVoice,hangUp:()=>{callActive=false;},queueActive:(...reads:boolean[])=>{activeReads.push(...reads);},
    queueKakao:(...reads:boolean[])=>{kakaoReads.push(...reads);},setKakaoActive:(value:boolean)=>{kakaoActive=value;},
    audioFault:(reason:string,stage?:string)=>audioFailure?.(reason,stage)};
}

test('Kakao search never dials, confirmation uses the reviewed target, and Gemini waits for the route',async()=>{
  const f=fixture();
  f.unplug();
  try {
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    expect(f.events).toEqual(['find:테스트 친구']);
    const start={action:'kakao.start',id:f.id,token:review.token};
    await expect(f.host.perform({...start,token:'other'})).rejects.toThrow('만료');
    const begun=await f.host.perform(start) as PhonePilotState;
    expect(begun.channel).toBe('kakao');
    await f.until(s=>s.needsRoute);
    await f.host.perform(start);
    expect(f.events).toEqual(['find:테스트 친구','kakao:테스트 친구']);
    f.setRouteIssue('BlackHole 연결 확인');
    await expect(f.perform('connected')).rejects.toThrow('BlackHole 연결 확인');
    expect(f.events).not.toContain('provider');
    f.setRouteIssue();
    await f.perform('connected');
    expect((await f.until(s=>s.phase==='ai')).captions[0]?.text).toBe('자리 있습니다.');
    expect(f.events).toContain('provider');
  } finally {
    f.stop();
    await f.host.shutdown();
  }
});

test('one approved dial, then operator consent, captions, steering and same-line handoff',async()=>{
  const f=fixture();
  try {
    expect((await f.host.perform(f.start) as PhonePilotState).phase).toBe('dial-requested');
    await f.host.perform(f.start);
    await expect(f.host.perform({...f.start,id:randomUUID()})).rejects.toThrow();
    await f.until(x=>x.needsRoute);
    expect(f.events).toEqual(['dial']);
    await f.perform('connected');
    const ai=await f.until(x=>x.phase==='ai');
    expect(ai.captions[0]?.text).toBe('자리 있습니다.');
    await f.perform('steer',{text:'창가 자리도요'});
    await f.perform('takeover');
    expect(f.events).toEqual(['dial','route','provider','steer:창가 자리도요','stop','provider-stop']);
    expect((await f.perform('state')).handoffReady).toBe(false);
    f.stop();
    await f.until(x=>x.handoffReady);
    expect(f.events.at(-1)).toBe('show');
    await f.perform('human');
    await f.until(x=>x.phase==='human');
    await expect(f.perform('steer',{text:'늦은 지시'})).rejects.toThrow();
    await f.perform('end');
    await f.until(x=>x.endingOnPhone);
    await f.perform('ended');
    expect((await f.until(x=>x.phase==='ended')).outcome).toContain('자리 있습니다.');
    await expect(f.host.perform({...f.start,number:'020000001'})).rejects.toThrow();
    expect(f.events.filter(x=>x==='dial')).toHaveLength(1);
  } finally {f.stop();await f.host.shutdown();}
});

test('missing route cannot open Gemini, and a disconnected dock preserves the Phone call',async()=>{
  const f=fixture(70);
  try {
    f.failRoute();
    await f.host.perform(f.start);
    await f.until(x=>x.needsRoute);
    await f.perform('connected');
    await f.until(x=>x.phase==='taking-over');
    expect(f.events).toEqual(['dial','route','stop']);
    f.stop();
    await Bun.sleep(100);
    const state=await f.perform('state');
    expect(state.phase).toBe('unknown');
    expect(f.events.filter(x=>x==='dial')).toHaveLength(1);
    await expect(f.host.perform({...f.start,id:randomUUID()})).rejects.toThrow('이전 통화');
    await f.perform('ended');
    expect((await f.host.perform({action:'status'}) as PhonePilotStatus).current).toBeUndefined();
  } finally {f.stop();await f.host.shutdown();}
});

test('an unverified Phone route keeps the same call available for retry without opening Gemini', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    f.setRouteIssue('전화 앱의 마이크를 BlackHole 2ch로 선택하세요.');
    await expect(f.perform('connected')).rejects.toThrow('BlackHole 2ch');
    expect((await f.perform('state')).needsRoute).toBe(true);
    expect(f.events).toEqual(['dial']);
    f.setRouteIssue();
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    expect(f.events).toEqual(['dial','route','provider']);
  } finally {f.stop();await f.host.shutdown();}
});

test('switching to the macOS dial prompt does not exhaust the AI heartbeat budget', async () => {
  const f=fixture(60);
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await Bun.sleep(90);
    expect((await f.perform('state')).needsRoute).toBe(true);
    expect(f.events).toEqual(['dial']);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    await Bun.sleep(90);
    // A silent screen during the AI phase stops the AI and hands the call over with a named reason.
    const state=await f.perform('state');
    expect(state.phase).toBe('taking-over');
    expect(state.notice).toContain('화면 응답이 끊겨');
    expect(f.events.filter(event=>event==='dial')).toHaveLength(1);
    expect(f.events).toContain('stop');
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a lost heartbeat in the AI phase ends as handoff-unconfirmed after the operation timeout, or human on confirmation', async () => {
  const f=fixture(40,{operationTimeoutMs:150});
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    f.stop();
    // No polling at all now: the watchdog fires, then the handover gate times out.
    await Bun.sleep(260);
    const state=await f.host.perform({action:'status'}) as PhonePilotStatus;
    expect(state.current?.phase).toBe('handoff-unconfirmed');
    expect(state.current?.notice).toContain('화면 응답이 끊겨');
    expect(f.events).toContain('stop');
    expect(f.events).toContain('provider-stop');
  } finally { f.stop(); await f.host.shutdown(); }
  const g=fixture(40,{operationTimeoutMs:5_000});
  try {
    await g.host.perform(g.start);
    await g.until(state=>state.needsRoute);
    await g.perform('connected');
    await g.until(state=>state.phase==='ai');
    g.stop();
    await Bun.sleep(80);
    expect((await g.host.perform({action:'status'}) as PhonePilotStatus).current?.handoffReady).toBe(true);
    await g.perform('human');
    expect((await g.until(state=>state.phase==='human')).notice).toContain('화면 응답이 끊겨');
  } finally { g.stop(); await g.host.shutdown(); }
});

test('a hang-up during the AI phase ends the attempt without a takeover or showing the Phone app', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    f.hangUp();
    f.audioFault('전화 앱의 통화 오디오가 사라졌습니다.','phone-audio');
    const ended=await f.until(state=>state.phase==='ended');
    expect(ended.notice).toBe('상대방이 통화를 종료했습니다.');
    expect(ended.outcome).toContain('자리 있습니다.');
    expect(f.events).not.toContain('show');
    expect(f.events.filter(x=>x==='dial')).toHaveLength(1);
  } finally { f.stop(); await f.host.shutdown(); }
});

test('one inactive read followed by an active one still hands the call over, with the fault reason', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    f.queueActive(false,true);
    f.audioFault('통화 오디오 경로가 바뀌었습니다.','route');
    const state=await f.until(state=>state.phase==='taking-over');
    expect(state.notice).toContain('통화 오디오 경로가 바뀌었습니다.');
    f.stop();
    await f.until(state=>state.handoffReady);
    expect(f.events).toContain('show');
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a fault without a hang-up stage goes straight to takeover', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    f.hangUp();
    f.audioFault('BlackHole 2ch에 AI 음성을 보낼 수 없습니다.','playback');
    expect((await f.until(state=>state.phase==='taking-over')).notice).toContain('BlackHole 2ch에 AI 음성을');
  } finally { f.stop(); await f.host.shutdown(); }
});

test('the person holding the call sees the attempt end when the line goes quiet twice', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    await f.perform('takeover');
    f.stop();
    await f.until(state=>state.handoffReady);
    await f.perform('human');
    await f.until(state=>state.phase==='human');
    f.hangUp();
    await Bun.sleep(60);
    // The Mac losing the call is not proof of a hang-up: the person may have moved it to the iPhone handset.
    const state=await f.perform('state');
    expect(state.phase).toBe('unknown');
    expect(state.notice).toBe(PHONE_CALL_NOT_VISIBLE);
    await expect(f.host.perform({...f.start,id:randomUUID()})).rejects.toThrow('이전 통화');
    await f.perform('ended');
    expect((await f.host.perform({action:'status'}) as PhonePilotStatus).current).toBeUndefined();
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a hang-up while the disclosure plays ends the attempt without a takeover or showing the Phone app', async () => {
  let finishIntro!:(ok:boolean)=>void;
  const f=fixture(1000,{realGemini:{announce:()=>new Promise<boolean>(resolve=>{finishIntro=resolve;})}});
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='starting-ai');
    await Bun.sleep(5);
    // The audio stop receipt is ready at once, so a premature takeover would reach show() before the probe ends.
    f.stop();
    f.hangUp();
    f.audioFault('전화 앱의 통화 오디오가 사라졌습니다.','phone-audio');
    finishIntro(false);
    const ended=await f.until(state=>state.phase==='ended');
    expect(ended.notice).toBe('상대방이 통화를 종료했습니다.');
    expect(f.events).not.toContain('show');
    expect(f.events.filter(x=>x==='dial')).toHaveLength(1);
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a disclosure failure without a hang-up still hands the call over', async () => {
  let finishIntro!:(ok:boolean)=>void;
  const f=fixture(1000,{realGemini:{announce:()=>new Promise<boolean>(resolve=>{finishIntro=resolve;})}});
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='starting-ai');
    await Bun.sleep(5);
    f.queueActive(false,true);
    f.audioFault('전화 앱의 통화 오디오가 사라졌습니다.','phone-audio');
    finishIntro(false);
    expect((await f.until(state=>state.phase==='taking-over')).phase).toBe('taking-over');
    f.stop();
    await f.until(state=>state.handoffReady);
    expect(f.events).toContain('show');
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a phase change while a hang-up poll awaits status leaves a single poll chain', async () => {
  let reads=0, release:(()=>void)|undefined;
  const f=fixture(1000,{status:async()=>{reads++;if(reads===1)return {usb:true,phone:true,loopback:true,active:false};
    if(!release&&reads<=3)await new Promise<void>(resolve=>{release=resolve;});
    return {usb:true,phone:true,loopback:true,active:true};}});
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await f.perform('connected');
    await f.until(state=>state.phase==='ai');
    await f.perform('takeover');
    // Let the taking-over poll start and park inside status().
    for(let i=0;i<100&&!release;i++)await Bun.sleep(2);
    expect(release).toBeDefined();
    f.stop();
    await f.until(state=>state.handoffReady);
    await f.perform('human');
    await f.until(state=>state.phase==='human');
    release!();
    const before=reads;
    await Bun.sleep(100);
    // One chain at a 10 ms interval reads about ten times in 100 ms; two chains would read about twice as often.
    expect(reads-before).toBeLessThanOrEqual(13);
  } finally { f.stop(); await f.host.shutdown(); }
});

test('the operator can report no answer while waiting for the connection', async () => {
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(state=>state.needsRoute);
    await expect(f.perform('no-answer',{extra:true})).rejects.toThrow();
    const asked=Date.now();
    const ending=await f.perform('no-answer');
    expect(ending.phase).toBe('ending');
    // Answered as soon as the operator's 「ended」 step is asked for, like `end` — not after the full settle bound (250ms here).
    expect(ending.endingOnPhone).toBe(true);
    expect(Date.now()-asked).toBeLessThan(180);
    await f.until(state=>state.endingOnPhone);
    await f.perform('ended');
    const done=await f.until(state=>state.phase==='failed');
    expect(done.notice).toContain('상대가 받지 않아');
    expect(f.events).toEqual(['dial','show']);
    await expect(f.perform('no-answer')).rejects.toThrow();
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a failing Gemini probe refuses the call and the Kakao search before anything is dialed or clicked', async () => {
  const f=fixture(1000,{probe:async()=>{throw Error('Gemini API 키가 유효하지 않거나 접근 권한이 없습니다.');}});
  try {
    await f.host.perform(f.start);
    const failed=await f.until(state=>state.phase==='failed');
    expect(failed.notice).toContain('Gemini Live 연결 검사에 실패해 발신하지 않았습니다.');
    expect(failed.notice).toContain('API 키');
    expect(f.events).toEqual([]);
    await expect(f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'})).rejects.toThrow('Gemini Live 연결 검사');
    expect(f.events).toEqual([]);
  } finally { await f.host.shutdown(); }
  const g=fixture(1000,{probe:async()=>{throw Error('raw provider detail');}});
  try {
    await g.host.perform(g.start);
    const failed=await g.until(state=>state.phase==='failed');
    expect(failed.notice).not.toContain('raw provider');
  } finally { await g.host.shutdown(); }
});

test('the Kakao path probes once, at the search, and not again at the start', async () => {
  const f=fixture();
  try {
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    expect(f.probes()).toBe(1);
    await f.host.perform({action:'kakao.start',id:f.id,token:review.token});
    await f.until(state=>state.needsRoute);
    expect(f.probes()).toBe(1);
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a Mac without a Korean voice refuses before dialing, and the found voice reaches the audio helper', async () => {
  const f=fixture(1000,{koreanVoice:async()=>undefined});
  try {
    await f.host.perform(f.start);
    expect((await f.until(state=>state.phase==='failed')).notice).toContain('한국어 음성');
    expect(f.events).toEqual([]);
    expect((await f.host.perform({action:'status'}) as PhonePilotStatus).koreanVoice).toBe(false);
  } finally { await f.host.shutdown(); }
  const g=fixture(1000,{koreanVoice:async()=>'Eddy (Korean (South Korea))'});
  try {
    await g.host.perform(g.start);
    await g.until(state=>state.needsRoute);
    await g.perform('connected');
    await g.until(state=>state.phase==='ai');
    expect(g.audioVoice()).toBe('Eddy (Korean (South Korea))');
  } finally { g.stop(); await g.host.shutdown(); }
});

test('status names an unresponsive or unsupported helper and the BlackHole diagnosis', async () => {
  const cases:Array<[()=>Promise<never>,string]>=[
    [async()=>{throw new NativeHelperExit(null,true,{});},'unresponsive'],
    [async()=>{throw new NativeHelperExit(9,false,{});},'unresponsive'],
    [async()=>{throw new NativeHelperExit(2,false,{});},'unsupported-os'],
  ];
  for (const [status,helper] of cases) {
    const f=fixture(1000,{status});
    try {
      const value=await f.host.perform({action:'status'}) as PhonePilotStatus;
      expect(value).toMatchObject({supported:false,helper});
    } finally { await f.host.shutdown(); }
  }
  const g=fixture(1000,{koreanVoice:async()=>'Yuna',status:async()=>({usb:true,phone:true,loopback:false,active:false,loopbackOther:['BlackHole 16ch'],defaultUsesLoopback:true})});
  try {
    expect(await g.host.perform({action:'status'})).toMatchObject({supported:true,helper:'ok',loopback:false,
      loopbackOther:['BlackHole 16ch'],defaultUsesLoopback:true,koreanVoice:true});
    await expect(g.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'})).rejects.toThrow('BlackHole 16ch만 있습니다');
    expect(g.events).toEqual([]);
  } finally { await g.host.shutdown(); }
});

test('a dial refused by the helper fails with its named reason; an uncertain dial stays unknown', async () => {
  for (const [error,phase,copy] of [
    [new PhoneDialRefused('iPhone USB 연결을 확인하지 못해 발신하지 않았습니다.'),'failed','USB'],
    [new NativeHelperExit(null,true,{}),'unknown','자동으로 다시 걸지 않습니다'],
  ] as const) {
    const f=fixture();
    const native=(f.host as unknown as {deps:{native:PhoneNative}}).deps.native;
    native.dial=async()=>{throw error;};
    try {
      await f.host.perform(f.start);
      expect((await f.until(state=>state.phase===phase)).notice).toContain(copy);
    } finally { await f.host.shutdown(); }
  }
});

test('a missing USB device or existing local audio owner never triggers a call',async()=>{
  const f=fixture();
  try {
    f.startLocal();
    await expect(f.host.perform(f.start)).rejects.toThrow();
    expect(f.events).toEqual([]);
  } finally {await f.host.shutdown();}
  const g=fixture();
  try {
    g.unplug();
    await g.host.perform(g.start);
    await g.until(x=>x.phase==='failed');
    expect(g.events).toEqual([]);
  } finally {await g.host.shutdown();}
});

test('closing the dock stops AI and leaves the Phone call open',async()=>{
  const f=fixture();
  try {
    await f.host.perform(f.start);
    await f.until(x=>x.needsRoute);
    await f.perform('connected');
    await f.until(x=>x.phase==='ai');
    const closed=f.host.perform({action:'window-close'});
    expect(f.events).toEqual(['dial','route','provider','stop','provider-stop']);
    f.stop();
    expect(await closed).toEqual({closed:true});
    expect((await f.perform('state')).phase).toBe('unknown');
  } finally {f.stop();await f.host.shutdown();}
});

function inputFixture(initial:{uid:string;name:string;loopback:boolean}) {
  let current=initial;
  let saved:{uid:string;name:string}|undefined;
  const sets:string[]=[];
  const devices:Record<string,{uid:string;name:string;loopback:boolean}>={[initial.uid]:initial,
    BlackHole2ch_UID:{uid:'BlackHole2ch_UID',name:'BlackHole 2ch',loopback:true}};
  return {
    defaultInput:{
      async get(){return current;},
      async set(uid:string){
        if(devices[uid]?.loopback)throw new DefaultInputRefused('BlackHole이나 BlackHole을 포함한 묶음 장치로는 되돌리지 않습니다.');
        sets.push(uid);current=devices[uid]!;return {name:current.name};
      },
    },
    inputRecord:{async read(){return saved;},async write(value?:{uid:string;name:string}){saved=value;}},
    choose(uid:string){current=devices[uid]!;},
    sets,saved:()=>saved,
  };
}

test('Kakao records the previous default input and restores it only after the call audio stops', async () => {
  const input=inputFixture({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  const f=fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  try {
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    expect(input.saved()).toEqual({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
    // The person switches the system input to BlackHole for the call; the earlier record is kept.
    input.choose('BlackHole2ch_UID');
    await f.host.perform({action:'kakao.start',id:f.id,token:review.token});
    expect(input.saved()?.uid).toBe('BuiltInMicrophoneDevice');
    const waiting=await f.until(s=>s.needsRoute);
    expect(waiting.restoreInput).toBeUndefined();
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('통화 음성이 멈춘 뒤');
    await f.perform('connected');
    await f.until(s=>s.phase==='ai');
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('통화 음성이 멈춘 뒤');
    await f.perform('end');
    expect((await f.perform('state')).restoreInput).toBeUndefined();
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('통화 음성이 멈춘 뒤');
    expect(input.sets).toEqual([]);
    f.stop();
    const ending=await f.until(s=>s.endingOnPhone);
    expect(ending.restoreInput).toBe('MacBook Pro 마이크');
    expect(await f.host.perform({action:'kakao.restore-input'})).toEqual({restored:'MacBook Pro 마이크'});
    expect(input.sets).toEqual(['BuiltInMicrophoneDevice']);
    expect(input.saved()).toBeUndefined();
    expect((await f.perform('state')).restoreInput).toBeUndefined();
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('이전 마이크 기록이 없습니다');
    await expect(f.host.perform({action:'kakao.restore-input',uid:'BlackHole2ch_UID'})).rejects.toThrow('요청을 확인하세요');
  } finally { f.stop(); await f.host.shutdown(); }
});

function gatedInput() {
  const input=inputFixture({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  let gate:Promise<void>|undefined, open=()=>{}, entered=()=>{};
  let reached=new Promise<void>(resolve=>{entered=resolve;});
  const get=input.defaultInput.get;
  input.defaultInput.get=async()=>{if(gate){entered();await gate;}return get();};
  return {input,hold(){gate=new Promise<void>(resolve=>{open=resolve;});reached=new Promise<void>(resolve=>{entered=resolve;});},
    reached:()=>reached,release:()=>{gate=undefined;open();}};
}

test('while kakao.start records the input, a USB start, a Kakao search and a restore are refused, and only one call is placed', async () => {
  const g=gatedInput();
  const f=fixture(1000,{extra:{defaultInput:g.input.defaultInput,inputRecord:g.input.inputRecord}});
  try {
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    g.hold();
    const kakao=f.host.perform({action:'kakao.start',id:f.id,token:review.token}) as Promise<PhonePilotState>;
    await g.reached();
    await expect(f.host.perform({...f.start,id:randomUUID()})).rejects.toThrow('진행 중');
    await expect(f.host.perform({action:'kakao.prepare',name:'다른 친구',purpose:'일정 확인'})).rejects.toThrow('진행 중');
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('통화 음성이 멈춘 뒤');
    g.release();
    expect((await kakao).channel).toBe('kakao');
    await f.until(s=>s.needsRoute);
    expect(f.events.filter(e=>e==='dial'||e.startsWith('kakao:'))).toEqual(['kakao:테스트 친구']);
  } finally { g.release(); f.stop(); await f.host.shutdown(); }
});

test('restoring the microphone prevents a new dial until the input switch is settled', async () => {
  const input = inputFixture({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const set = input.defaultInput.set;
  input.defaultInput.set = async uid => {
    entered.resolve();
    await release.promise;
    return set(uid);
  };
  const f = fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  let restoring: Promise<unknown> | undefined;
  try {
    const review = await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    input.choose('BlackHole2ch_UID');
    restoring = f.host.perform({action:'kakao.restore-input'});
    await entered.promise;
    const start = {action:'kakao.start',id:f.id,token:review.token};
    await expect(f.host.perform(start)).rejects.toThrow('진행 중');
    await expect(f.host.perform({...f.start,id:randomUUID()})).rejects.toThrow('진행 중');
    await expect(f.host.perform({action:'kakao.prepare',name:'다른 친구',purpose:'일정 확인'})).rejects.toThrow('진행 중');
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('통화 음성이 멈춘 뒤');
    expect(f.events.some(e=>e==='dial'||e.startsWith('kakao:'))).toBe(false);
    release.resolve();
    expect(await restoring).toEqual({restored:'MacBook Pro 마이크'});
    expect(input.sets).toEqual(['BuiltInMicrophoneDevice']);
    expect(input.saved()).toBeUndefined();
    input.choose('BlackHole2ch_UID');
    await f.host.perform(start);
    await f.until(s=>s.needsRoute);
    expect(f.events.filter(e=>e==='dial'||e.startsWith('kakao:'))).toEqual(['kakao:테스트 친구']);
  } finally {
    release.resolve();
    await restoring?.catch(()=>{});
    f.stop();
    await f.host.shutdown();
  }
});

test('a refused microphone restore keeps the saved input and permits a retry', async () => {
  const input = inputFixture({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  const set = input.defaultInput.set;
  input.defaultInput.set = async () => { throw new DefaultInputRefused('이전 장치에 아직 연결되지 않았습니다.'); };
  const f = fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  try {
    await input.inputRecord.write({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
    input.choose('BlackHole2ch_UID');
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('이전 장치에 아직 연결되지 않았습니다.');
    expect(input.saved()?.uid).toBe('BuiltInMicrophoneDevice');
    input.defaultInput.set = set;
    expect(await f.host.perform({action:'kakao.restore-input'})).toEqual({restored:'MacBook Pro 마이크'});
    expect(input.sets).toEqual(['BuiltInMicrophoneDevice']);
  } finally { await f.host.shutdown(); }
});

test('a host shutdown while kakao.start records the input places no call', async () => {
  const g=gatedInput();
  const f=fixture(1000,{extra:{defaultInput:g.input.defaultInput,inputRecord:g.input.inputRecord}});
  try {
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    g.hold();
    const kakao=f.host.perform({action:'kakao.start',id:f.id,token:review.token});
    await g.reached();
    const closing=f.host.shutdown();
    g.release();
    await expect(kakao).rejects.toThrow('요청을 확인하세요');
    await closing;
    expect(f.events.some(e=>e==='dial'||e.startsWith('kakao:'))).toBe(false);
  } finally { g.release(); f.stop(); await f.host.shutdown(); }
});

test('a BlackHole default is never recorded, and a USB call never offers a microphone restore', async () => {
  const input=inputFixture({uid:'BlackHole2ch_UID',name:'BlackHole 2ch',loopback:true});
  const f=fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  try {
    await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'});
    expect(input.saved()).toBeUndefined();
    await f.host.perform(f.start);
    await f.until(s=>s.needsRoute);
    await f.perform('end');
    f.stop();
    const ended=await f.until(s=>s.endingOnPhone);
    expect(ended.restoreInput).toBeUndefined();
    await expect(f.host.perform({action:'kakao.restore-input'})).rejects.toThrow('이전 마이크 기록이 없습니다');
    expect(input.sets).toEqual([]);
  } finally { f.stop(); await f.host.shutdown(); }
});

test('the recorded microphone survives a host restart: a banner while the input is BlackHole, cleared once it is not', async () => {
  const input=inputFixture({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  await input.inputRecord.write({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
  input.choose('BlackHole2ch_UID');
  const f=fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  try {
    expect((await f.host.perform({action:'status'}) as PhonePilotStatus).inputRestore).toBe('MacBook Pro 마이크');
    expect(await f.host.perform({action:'kakao.restore-input'})).toEqual({restored:'MacBook Pro 마이크'});
    expect(input.sets).toEqual(['BuiltInMicrophoneDevice']);
  } finally { await f.host.shutdown(); }
  await input.inputRecord.write({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
  const g=fixture(1000,{extra:{defaultInput:input.defaultInput,inputRecord:input.inputRecord}});
  try {
    // The person already picked a normal microphone: no banner, and the record is dropped.
    expect((await g.host.perform({action:'status'}) as PhonePilotStatus).inputRestore).toBeUndefined();
    expect(input.saved()).toBeUndefined();
  } finally { await g.host.shutdown(); }
});

test('status reports Kakao accessibility when the helper could read it', async () => {
  const f=fixture(1000,{extra:{kakaoAccessibility:async()=>false}});
  try { expect((await f.host.perform({action:'status'}) as PhonePilotStatus).kakaoAccessibility).toBe(false); }
  finally { await f.host.shutdown(); }
  const g=fixture(1000,{extra:{kakaoAccessibility:async()=>undefined}});
  try { expect(await g.host.perform({action:'status'})).not.toHaveProperty('kakaoAccessibility'); }
  finally { await g.host.shutdown(); }
});

test('KAT status labels: known values map to Korean, unknown values show verbatim and keep tracking', () => {
  expect(katCallStatusLabel('COMPLETED')).toEqual({label:'통화 종료',terminal:true,known:true});
  expect(katCallStatusLabel('in_progress')).toEqual({label:'통화 중',terminal:false,known:true});
  expect(katCallStatusLabel('NO_ANSWER').terminal).toBe(true);
  expect(katCallStatusLabel('SOMETHING_NEW')).toEqual({label:'상태: SOMETHING_NEW',terminal:false,known:false});
  expect(KAT_STATUS_POLL_MS).toEqual([3000,5000,10000]);
  expect(KAT_STATUS_POLL_LIMIT_MS).toBe(600_000);
});

test('KAT requests wait their turn instead of failing while another one runs', async () => {
  let release:()=>void=()=>{};
  const gate=new Promise<void>(resolve=>{release=resolve;});
  let statusCalls=0;
  const kat=createDelegatedPhoneKat({get:async()=>'fixture-key',set:async()=>{},remove:async()=>{}},(async (url,init)=>{
    if (String(url).endsWith('/auth-check')) { await gate; return Response.json({code:'0',result:{groupIdList:[]}}); }
    const rpc=JSON.parse(String(init?.body));
    statusCalls++;
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{callStatus:'IN_PROGRESS'}}});
  }) as typeof fetch);
  const host=new DelegatedPhonePilotHost({kat,gemini:{status:()=>({configured:false,model:''}),runtimeKey:async()=>''},voiceBusy:()=>false});
  const check=host.perform({action:'kat.check'});
  const receipt=host.perform({action:'kat.call-receipt'});
  await Bun.sleep(5);
  expect(statusCalls).toBe(0);
  release();
  expect(await check).toEqual({configured:true,groups:[],remainingGroups:0});
  expect(await receipt).toEqual({receipt:null});
});

test('Kakao: a flickering call status keeps waiting; a call that stays out of sight before consent is `unknown`, and the next call waits for the end to be confirmed', async () => {
  const f=fixture(1000,{extra:{connectionPollMs:5}});
  try {
    // The readiness read sees no call; then the call shows, drops for two reads (route switch), and shows again.
    f.queueKakao(false,true,false,false);
    f.setKakaoActive(true);
    const review=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    await f.host.perform({action:'kakao.start',id:f.id,token:review.token});
    await f.until(s=>s.needsRoute);
    await Bun.sleep(80);
    expect((await f.perform('state')).phase).toBe('awaiting-connection');
    // The call stays out of sight: not visible, never a definitive end.
    f.setKakaoActive(false);
    const lost=await f.until(s=>s.phase==='unknown');
    expect(lost.notice).toBe(PHONE_NOT_VISIBLE_BEFORE_CONSENT);
    expect(f.events).not.toContain('provider');
    // Searching is allowed (nothing is busy), but no new call starts until the person confirms the end.
    const again=await f.host.perform({action:'kakao.prepare',name:'테스트 친구',purpose:'일정 확인'}) as {token:string};
    await expect(f.host.perform({action:'kakao.start',id:randomUUID(),token:again.token})).rejects.toThrow('먼저 확인');
    await f.perform('ended');
    expect((await f.host.perform({action:'status'}) as {current?:unknown}).current).toBeUndefined();
  } finally { f.stop(); await f.host.shutdown(); }
});

test('a refused dial closes the parallel Live probe at once, and 「Gemini 키 확인」 never runs next to a voice conversation',async()=>{
  // The probe hangs until it is cancelled (a slow network): the line already has a call, so the dial is refused.
  const signals:AbortSignal[]=[];
  const f=fixture(1000,{probe:signal=>new Promise((_resolve,reject)=>{
    if(signal)signals.push(signal);
    signal?.addEventListener('abort',()=>reject(Error('Live 연결 검사를 취소했습니다.')),{once:true});
  })});
  f.queueActive(true);
  const started=performance.now();
  await f.perform('start',f.start);
  const failed=await f.until(value=>value.phase==='failed');
  expect(failed.notice).toBe('이미 열려 있는 통화 또는 음성 대화를 먼저 마무리하세요.');
  expect(performance.now()-started).toBeLessThan(1_000);
  expect(f.probes()).toBe(1);
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(true);
  expect(f.events).not.toContain('dial');
  // A dock voice conversation is a Live session already: the on-request check refuses instead of opening another.
  const g=fixture();
  g.startLocal();
  await expect(g.host.perform({action:'gemini.check'})).rejects.toThrow('진행 중인 음성 대화가 끝난 뒤에 확인하세요.');
  expect(g.probes()).toBe(0);
});
