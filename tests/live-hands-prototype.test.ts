import {expect,test} from 'bun:test';
import {LiveHandsPrototype,LIVE_HANDS_PROTOTYPE_TOOL} from '../src/liveHandsPrototype';
import {createLiveHandsPreview} from '../src/liveHandsPreviewApi';
import {VoiceSessionHost} from '../src/voiceSessionHost';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';
import {createJevPreviewDecision} from '../src/external-ai/jevLiveHandsPreview';
import type {ExternalAiRuntime} from '../src/external-ai/runtime';

function preview(decide?: ConstructorParameters<typeof LiveHandsPrototype>[0]) {
  const editor = new LiveHandsPrototype(decide);
  const key = editor.connect();
  let sequence = 0;
  const run = (operation: string, target?: string, requestId = `request_${++sequence}`) =>
    editor.run(key,{operation,...(operation==='status'?{}:{requestId}),...(target?{target}:{})});
  return {editor,key,run};
}

test('pointing and correction leave the shapes untouched until the requested action', async () => {
  const {run} = preview();
  await run('start');
  await run('point','right');
  const corrected = await run('point','upper');
  expect(corrected.state).toMatchObject({pointed:'upper',colors:{upper:'slate',right:'slate'}});
  expect((await run('paint')).state.colors).toEqual({upper:'blue',right:'slate',left:'slate'});
});

test('takeover and reset discard late results and never resume automatically', async () => {
  let decide!: (target: 'upper')=>void;
  const {editor,run} = preview(() => new Promise(resolve=>{decide=resolve;}));
  await run('start');
  const point = run('point','upper');
  expect((await run('paint')).ok).toBeFalse();
  await run('take-over');
  editor.manualPaint('right','blue');
  decide('upper');
  expect((await point).ok).toBeFalse();
  expect((await run('start')).ok).toBeFalse();
  expect((await run('paint')).ok).toBeFalse();
  expect((await run('status')).state).toMatchObject({phase:'manual',pointed:null,colors:{right:'blue',upper:'slate'}});
  await run('resume');
  expect((await run('paint')).ok).toBeFalse();
  editor.reset();
  expect((await run('status')).state.colors.right).toBe('slate');
});

test('receipts prevent duplicate paint after manual takeover and reject argument changes', async () => {
  const {editor,run,key} = preview();
  await run('start');
  await run('point','upper');
  const paint = await run('paint',undefined,'original_request');
  editor.manualPaint('upper','slate');
  expect(await run('paint',undefined,'original_request')).toEqual(paint);
  expect((await run('status')).state.colors.upper).toBe('slate');
  await expect(run('stop',undefined,'original_request')).rejects.toThrow('다른 화면 지시');
  editor.connect();
  await expect(editor.run(key,{operation:'status'})).rejects.toThrow('이 대화를 연결');
});

test('a panel waiting for a new revision wakes immediately when another conversation points', async () => {
  const {editor,run} = preview();
  await run('start');
  const stopped = new AbortController();
  const after = editor.snapshot().revision;
  const changes = editor.waitAfter(after,stopped.signal);
  await run('point','right');
  await changes;
  expect(editor.snapshot()).toMatchObject({pointed:'right'});
});

test('Jev mode reports an unavailable provider without a local selection', async () => {
  const runtime = {
    begin: () => ({ok:false,code:'EXT_AI_NOT_READY'}),
  } as unknown as ExternalAiRuntime;
  const decide = createJevPreviewDecision(runtime,async () => {
    throw Error('a refused request must never reach the provider');
  });
  const {run} = preview(decide);
  await run('start');
  expect(await run('point','right')).toMatchObject({ok:false,state:{pointed:null}});
  expect(await run('paint')).toMatchObject({ok:false,state:{colors:{right:'slate'}}});
});

test('the practice panel cannot enable Jev while the registered service is unavailable', async () => {
  const hands = createLiveHandsPreview({
    voice:false,jevReady:()=>false,decide:async ()=>{throw Error('unexpected Jev call');},
  });
  const url = new URL(hands.link('http://127.0.0.1:9001'));
  const command = new URL(url.pathname+'/command',url.origin);
  const response = await hands.route(new Request(command,{
    method:'POST',headers:{'Content-Type':'application/json','X-Live-Hands-Panel':url.hash.slice(1)},
    body:JSON.stringify({action:'provider',enabled:true}),
  }),command,'127.0.0.1');
  expect(response?.status).toBe(409);
  expect(await response?.json()).toMatchObject({ok:false,providerEnabled:false,state:{phase:'idle'}});
});

test('changing Jev mode revokes the old connection and fences its late answer', async () => {
  const hands = createLiveHandsPreview({voice:false,decide:async ()=>null});
  const url = new URL(hands.link('http://127.0.0.1:9001'));
  const command = new URL(url.pathname+'/command',url.origin);
  const owner = async (action: string, fields: Record<string,unknown>={}) => {
    const response = await hands.route(new Request(command,{
      method:'POST',headers:{'Content-Type':'application/json','X-Live-Hands-Panel':url.hash.slice(1)},
      body:JSON.stringify({action,...fields}),
    }),command,'127.0.0.1');
    return await response?.json();
  };
  const {key:local} = await owner('connect');
  await hands.editor.run(local,{operation:'start',requestId:'loc_start'});
  await hands.editor.run(local,{operation:'point',target:'right',requestId:'loc_point'});
  expect(await owner('provider',{enabled:true})).toMatchObject({providerEnabled:true,state:{phase:'idle',pointed:null}});
  await expect(hands.editor.run(local,{operation:'paint',requestId:'old_paint'})).rejects.toThrow('이 대화를 연결');
  const {key:jev} = await owner('connect');
  await hands.editor.run(jev,{operation:'start',requestId:'jev_start'});
  expect(await hands.editor.run(jev,{operation:'point',target:'right',requestId:'jev_point'}))
    .toMatchObject({ok:false,state:{pointed:null}});
});

test('local AgentsToZ Live uses the same preview after the person arms it and releases it on end', async () => {
  const hands = createLiveHandsPreview({voice:true,decide:async target=>target});
  const url = new URL(hands.link('http://127.0.0.1:9001'));
  const command = new URL(url.pathname+'/command',url.origin);
  const arming = await hands.route(new Request(command,{
    method:'POST',headers:{'Content-Type':'application/json','X-Live-Hands-Panel':url.hash.slice(1)},
    body:JSON.stringify({action:'arm-voice'}),
  }),command,'127.0.0.1');
  expect(await arming?.json()).toMatchObject({ok:true,armedVoice:true});
  let provider!: VoiceProviderInput;
  const host = new VoiceSessionHost({
    liveHandsPreview:hands,
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'fixture',configure:async()=>({})},
    bind:async()=>({label:'AgentsToZ OPS',key:'fixture',validate:async()=>{},tools:[],run:async()=>({})}),
    provider:async input=>{
      provider=input;
      return {sdp:'v=0',send:()=>{},close:async()=>{}};
    },
  });
  const authority={owner:'local',active:()=>true};
  try {
    const {session}=await host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    await host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId:session!.id,sdp:'v=0'},authority);
    expect(provider.tools.map(tool=>tool.name)).toContain(LIVE_HANDS_PROTOTYPE_TOOL.name);
    const call = async (operation: string, target?: string) => {
      const revision = hands.editor.snapshot().revision;
      const waiting = hands.editor.waitAfter(revision,AbortSignal.timeout(750));
      provider.onEvent({type:'response.function_call_arguments.done',call_id:crypto.randomUUID(),
        name:LIVE_HANDS_PROTOTYPE_TOOL.name,arguments:JSON.stringify({operation,...(target?{target}:{})})});
      await waiting;
    };
    await call('start');
    await call('point','right');
    expect(hands.editor.snapshot()).toMatchObject({phase:'active',pointed:'right'});
    await host.perform({action:'stop',requestId:crypto.randomUUID(),sessionId:session!.id},authority);
    expect(hands.editor.snapshot()).toMatchObject({phase:'idle',pointed:null});
  } finally {
    await host.shutdown();
  }
});
