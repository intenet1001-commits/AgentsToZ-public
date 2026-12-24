import {expect,test} from 'bun:test';
import {handsPressTiming} from '../src/handsPressReading';
import {createJevHandsDecision} from '../src/external-ai/jevLiveHandsPreview';
import type {ExternalAiRuntime} from '../src/external-ai/runtime';
import {LiveHands,type HandsControl} from '../src/liveHands';

const target={bundleId:'com.example.fixture',label:'선택',position:'오른쪽 위',mode:'jev'} as const;
const yes=()=>true;
function fixture(){
  const f={now:1000,epoch:1,revision:'a',checkedAt:1,keyId:'first',on:true,ready:true,confidence:.9,choice:'upperRight',
    sent:0,reads:0,grants:0,views:0,charges:0,settled:0,released:0,pressed:[] as string[],state:'confirmed',
    beforeRead:async()=>{},beforeFetch:()=>{},wait:async(_signal:AbortSignal)=>{},ambiguous:false,allowed:true};
  const runtime={
    effective:()=>f.on,hasReadyKey:()=>f.ready,state:()=>f.on?'on':'paused-after-restart',
    switches:{jev:{epoch:()=>f.epoch}},now:()=>f.now,
    begin:()=>({ok:true,ticket:{signal:new AbortController().signal,stillOn:()=>f.on,settle:()=>{f.settled++;}}}),
    keyrings:{jev:{listSync:()=>({revision:f.revision,keys:[{phase:'active',keyId:f.keyId}]}),
      read:async()=>{f.reads++;await f.beforeRead();return {ok:true,key:'fixture'};}}},
    usage:{jev:{keyState:()=>({state:f.ready?'ready':'rejected',checkedAt:f.checkedAt}),record:async()=>{f.charges++;}}},
    audit:{call:async()=>{}},specs:{jev:{hosts:['fixture']}},
  } as unknown as ExternalAiRuntime;
  const decision=createJevHandsDecision(runtime,async req=>{
    f.beforeFetch();
    if(!req.beforeFetch())throw Error('authorization expired');
    f.sent++;
    await f.wait(req.signal!);
    return {ok:true,status:200,bytes:40,sentBytes:64,retryAfterSeconds:null,
      json:{answers:{target:{type:'choice',choice:f.choice,confidence:f.confidence}}}};
  });
  const hands=new LiveHands(decision);
  const control:HandsControl={
    async observe(){
      const id=++f.views;
      const elements=[{role:'window',name:'fixture'},{role:'text',value:'우측 상단'},{role:'button',name:'선택',ref:'e'+id}];
      if(f.ambiguous)elements.push({role:'text',value:'오른쪽 위'},{role:'button',name:'선택',ref:'e99'});
      return {success:true,observationId:'obs_'+id,observation:{application:{bundleId:target.bundleId,id:'app_1'},elements}};
    },
    async press(obs,ref,requestId){f.pressed.push(obs+'/'+ref);return {success:true,receipt:{state:f.state,requestId}};},
    release(){f.released++;},
  };
  const press=(owner='one',source:'mcp'|'voice'='mcp',position:string=target.position)=>
    hands.press(owner,source,{...target,position},'hands_trial_'+f.grants,async()=>{f.grants++;return control;},()=>f.allowed);
  return {f,hands,press,control};
}

test('eight explicit Jev presses use one charged direction and eight new grants, views and refs',async()=>{
  const {f,press}=fixture();
  f.state='dispatched-unverified';
  const timing=handsPressTiming.readBackMs;handsPressTiming.readBackMs=[0];
  try{for(let i=1;i<=8;i++){
    const result=await press();
    // 1.161.0: delivered is an agent's result (verified:false); each press is read back once here (one pause).
    expect(result).toMatchObject({route:'jev',jevDecision:i===1?'fresh':'reused',state:f.state,success:true,verified:false});
    expect(f.pressed.at(-1)).toBe('obs_'+(2*i-1)+'/e'+(2*i-1));
  }}finally{handsPressTiming.readBackMs=timing;}
  expect(f).toMatchObject({sent:1,charges:1,reads:1,settled:1,grants:8,views:16,released:8});
});
test('reuse is scoped to one owner, source, exact position, key, revision, epoch and fixed lifetime',async()=>{
  const {f,press,hands}=fixture();
  expect((await press()).jevDecision).toBe('fresh');
  expect((await press('two')).jevDecision).toBe('fresh');
  expect((await press('one','voice')).jevDecision).toBe('fresh');
  expect((await press()).jevDecision).toBe('fresh');
  expect((await press('one','mcp','우측 상단')).jevDecision).toBe('fresh');
  expect((await press()).jevDecision).toBe('fresh');
  f.now+=29_999;
  expect((await press()).jevDecision).toBe('reused');
  f.now++;
  expect((await press()).jevDecision).toBe('fresh');
  f.now--;
  expect((await press()).jevDecision).toBe('fresh');
  f.epoch++;
  expect((await press()).jevDecision).toBe('fresh');
  f.revision='b';
  expect((await press()).jevDecision).toBe('fresh');
  f.keyId='second';
  expect((await press()).jevDecision).toBe('fresh');
  hands.stop('one');
  expect((await press()).jevDecision).toBe('fresh');
  f.on=false;
  expect((await press()).notice).toContain('Jev 다시 켜기');
  f.on=true;
  expect((await press()).jevDecision).toBe('fresh');
  f.ready=false;
  expect((await press()).state).toBe('jev-unavailable');
  f.ready=true;
  expect((await press()).jevDecision).toBe('fresh');
  expect(f.sent).toBe(14);
});
test('an absent or ambiguous target releases control and aborts a still-pending provider',async()=>{
  const {f,press,control}=fixture();
  const late=Promise.withResolvers<void>();
  const started=Promise.withResolvers<void>();
  const view=control.observe;
  control.observe=async()=>{await started.promise;return view();};
  let provider:AbortSignal|undefined;
  f.ambiguous=true;
  f.wait=async signal=>{provider=signal;started.resolve();await late.promise;};
  try{
    expect((await press()).state).toBe('ambiguous');
    expect(provider?.aborted).toBe(true);
    expect(f.released).toBe(1);
    expect(f.pressed).toEqual([]);
  }finally{late.resolve();}
  f.ambiguous=false;
  expect((await press()).jevDecision).toBe('fresh');
});
test('a revoked key during a fresh view, denied owner or ambiguous match never presses a cached target',async()=>{
  const {f,press,control}=fixture();
  await press();
  const view=control.observe;
  control.observe=async()=>{const data=await view();f.keyId='new';return data;};
  expect((await press()).state).toBe('jev-undecided');
  control.observe=view;
  f.ambiguous=true;
  expect((await press()).state).toBe('ambiguous');
  f.allowed=false;
  expect((await press()).state).toBe('cancelled');
  expect(f.pressed).toEqual(['obs_1/e1']);
});
test('mismatch, low confidence, refusal and unknown receipts cannot supply a later direction',async()=>{
  const {f,press}=fixture();
  f.choice='lowerRight';
  expect((await press()).state).toBe('jev-undecided');
  f.choice='upperRight';f.confidence=.69;
  expect((await press()).state).toBe('jev-undecided');
  f.confidence=.9;
  for(const state of ['refused','unknown','confirmed']){
    f.state=state;
    expect(await press()).toMatchObject({state,jevDecision:'fresh'});
  }
  expect(f.sent).toBe(5);
  expect(f.pressed.length).toBe(3);
});
test('timeout releases Hands even if the sender ignores abort and only later settles its own accounting',async()=>{
  const {f,press}=fixture();
  const late=Promise.withResolvers<void>();
  f.wait=()=>late.promise;
  try{
    expect((await press()).state).toBe('jev-undecided');
    expect(f).toMatchObject({released:1,settled:0,charges:0,pressed:[]});
  }finally{late.resolve();}
  await Bun.sleep(1);
  expect(f).toMatchObject({settled:1,charges:1,pressed:[]});
  expect((await press()).jevDecision).toBe('fresh');
});

test('a new verification of the same key invalidates the prior direction',async()=>{
  const {f,press}=fixture();
  expect((await press()).jevDecision).toBe('fresh');
  f.checkedAt++;
  expect((await press()).jevDecision).toBe('fresh');
});
for(const phase of ['read','fetch'])for(const change of ['grant','key','check']){
  test('no Jev transmission after '+change+' changes during '+phase,async()=>{
    const {f,press,control}=fixture();
    let current=true;
    control.current=()=>current;
    const invalidate=()=>{
      if(change==='grant')current=false;
      else if(change==='key')f.revision='b';
      else f.checkedAt++;
    };
    if(phase==='read')f.beforeRead=async()=>invalidate();
    else f.beforeFetch=invalidate;
    expect((await press()).success).toBe(false);
    expect(f).toMatchObject({reads:1,sent:0,charges:0,settled:1,pressed:[]});
  });
}
test('only an explicit pre-dispatch refusal rules out an unknown click',async()=>{
  const {f,press,control}=fixture();
  control.press=async()=>{throw Object.assign(Error('stale'),{notDispatched:true});};
  expect(await press()).toMatchObject({success:false,state:'refused'});
  control.press=async()=>{throw Error('transport closed');};
  expect(await press()).toMatchObject({success:false,state:'unknown'});
  expect(f.sent).toBe(2);
});
