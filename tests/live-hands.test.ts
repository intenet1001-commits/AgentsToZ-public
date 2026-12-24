import {expect,test} from 'bun:test';
import {LiveHands,resolveHandsButton,type HandsControl,type HandsDecision} from '../src/liveHands';
import {agrees,directCorner,handsLaunchApps,parseHandsCall,reviewedKakaoCommand,parseHandsTool,type HandsTarget,type HandsFieldTarget,type HandsValueTarget} from '../src/liveHandsCommand';
import {VoiceSessionHost} from '../src/voiceSessionHost';
import {normalizeVoiceResponse} from '../src/voiceSessionProtocol';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';
import {ComputerUseMcpConnection} from '../src/computerUseMcp';
import {createJevHandsDecision} from '../src/external-ai/jevLiveHandsPreview';
import type {ExternalAiRuntime} from '../src/external-ai/runtime';

const target:HandsTarget={bundleId:'com.agentstoz.live-hands-benchmark',label:'선택',position:'오른쪽 위',mode:'auto'};
const requestId='hands_trial_0001';
const text='아젠투지 핸즈, 벤치마크에서 오른쪽 위의 선택 버튼을 한 번 눌러 줘.';
const scene=()=>({success:true,observationId:'obs_1',observation:{application:{bundleId:target.bundleId,id:'app_1'},elements:[
  {role:'window',name:'Benchmark'},{role:'text',value:'오른쪽 아래'},{role:'button',ref:'e1',name:'선택'},
  {role:'text',value:'오른쪽 위'},{role:'button',ref:'e2',name:'선택'},
]}});
const ok={success:true,receipt:{state:'confirmed',requestId}};
const yes=()=>true;
const top:HandsDecision={ready:yes,resolve:async()=>({corner:'upperRight',current:yes})};
function trial(jev?:HandsDecision,state='confirmed'){
  const log:string[]=[];
  const control:HandsControl={observe:async()=>{log.push('observe');return scene();},
    press:async(o,ref,id)=>{log.push([o,ref,id].join('/'));return {success:true,receipt:{state,requestId:id}};},release:()=>log.push('release')};
  const run=new LiveHands(jev);
  return {log,control,run,go:(changes:Partial<HandsTarget>={})=>run.press('owner','mcp',{...target,...changes},requestId,async()=>control,yes)};
}
test('ordinary talk stays in conversation, negation and ambiguous triggers are never presses',()=>{
  expect(parseHandsCall('핸즈를 연구해 봐')).toBeNull();
  expect(parseHandsCall('그가 핸즈 버튼을 눌러 달라고 했어')).toBeNull();
  expect(parseHandsCall(text)).toEqual({kind:'press',target});
  expect(parseHandsCall('핸즈 멈춰')).toEqual({kind:'stop'});
  expect(parseHandsCall('핸즈, 계산기에서 7 버튼 눌러 줘')).toMatchObject({target:{bundleId:'com.apple.calculator',label:'7'}});
  expect(parseHandsCall('계산기에서 7 버튼 눌러 줘')).toMatchObject({target:{bundleId:'com.apple.calculator',label:'7'}});
  expect(parseHandsCall('계산기에서 7 버튼 눌러 줘',false)).toBeNull();
  for(const prefix of ['제브로','Jev로'])
    expect(parseHandsCall(`핸즈, ${prefix} 벤치마크에서 우측 상단의 선택 버튼을 눌러 줘`))
      .toEqual({kind:'press',target:{...target,position:'우측 상단',mode:'jev'}});
  expect(parseHandsCall('핸즈, 제브로 계산기에서 7 버튼 눌러 줘')).toEqual({kind:'invalid'});
  for(const s of ['핸즈, 벤치마크에서 오른쪽 선택 버튼 눌러','핸즈, 벤치마크에서 선택 버튼 누르지 마','핸즈, 메모에서 삭제 버튼 눌러','핸즈, 사파리에서 허용 버튼 눌러','핸즈, 벤치마크에서 선택 버튼 눌러 줘 그리고 다시 눌러 줘'])
    expect(parseHandsCall(s)).toEqual({kind:'invalid'});
});
const egoLiteCommand='Hands, open ego lite browser';
test('only an explicit, complete Hands command can open Ego Lite',()=>{
  for(const command of [egoLiteCommand,'Live Hands, open the Ego Lite browser.',
    '핸즈, 에고 라이트 브라우저를 열어 줘','Hands, ego lite 브라우저 열어줘',
    '핸즈,브라우저열어','핸즈,에고라이트열어','핸즈, 에고라이트를 열어줘',
    'Hands, open the browser.','Hands, open Egolite.',
    '브라우저열어','에고라이트열어','브라우저 열어 줘','Open the browser.']){
    expect(parseHandsCall(command)).toEqual({kind:'open-app',app:'ego-lite'});
  }
  for(const command of ['Hands, don’t open Ego Lite',
    'Hands, open ego lite browser at example.test','Hands,\nopen ego lite browser',
    '핸즈,브라우저열지마','핸즈,브라우저열어 example.test','핸즈,브라우저\n열어']){
    expect(parseHandsCall(command)).toEqual({kind:'invalid'});
  }
  expect(parseHandsCall('She said: Hands, open ego lite browser')).toBeNull();
  expect(parseHandsCall('Hands down, Ego Lite is my favorite browser.')).toBeNull();
  for(const text of ['브라우저 열어 줘라고 했어요','“브라우저 열어”','브라우저 열어 example.test','브라우저\n열어','멈춰'])
    expect(parseHandsCall(text)).toBeNull();
  expect(parseHandsCall('브라우저 열어',false)).toBeNull();
  expect(parseHandsCall('Hands open ego lite browser')).toEqual({kind:'open-app',app:'ego-lite'});
  expect(parseHandsCall('Hands, stop')).toEqual({kind:'stop'});
});
test('opening Notepad in the local Call resolves to TextEdit',()=>{
  for(const command of ['메모장 열어','메모장열어','메모장을 열어 주세요.','메모장 앱을 열어 주세요.',
    '핸즈, 메모장 열어 줘','텍스트 편집기 열어','Open Notepad.','Open TextEdit','Open the Notepad app']){
    expect(parseHandsCall(command)).toEqual({kind:'open-app',app:'text-edit'});
  }
  for(const text of ['메모장 열지 마','“메모장 열어”','메모장 열어서 파일 지워','메모장 열어 example.txt'])
    expect(parseHandsCall(text)).toBeNull();
  expect(parseHandsCall('메모장 열어',false)).toBeNull();
});
test('opening KakaoTalk from the local Call accepts its Korean and English names',()=>{
  for(const command of ['카톡열어','카톡 앱을 열어 주세요.','카카오톡을 열어줘','핸즈,카톡열어','Open KakaoTalk','Open the Kakao Talk app']){
    expect(parseHandsCall(command)).toEqual({kind:'open-app',app:'kakao-talk'});
  }
  for(const text of ['카톡 열지 마','“카톡열어”','카톡 열어서 메시지 보내지 마','카톡 열어 kakao://chat']){
    expect(parseHandsCall(text)).toBeNull();
  }
  expect(parseHandsCall('카톡열어',false)).toBeNull();
});
test('direct Call opens a named installed app without treating a path or follow-up action as a name',()=>{
  for(const [command,installedName] of [
    ['사파리열어','사파리'],['사파리를 열어 주세요.','사파리'],['Hands, open Safari','Safari'],
    ['Open the Visual Studio Code app.','Visual Studio Code'],['계산기 앱 열어 줘','계산기'],
  ] as const){
    expect(parseHandsCall(command)).toEqual({kind:'open-app',app:{installedName}});
  }
  for(const text of ['사파리 열지 마','“사파리열어”','사파리 열어서 example.com 접속해','Open /Applications/Safari.app',
    'Open https://example.com','Open Safari; say hello','Open Safari\nDelete downloads','브라우저 열어 줘라고 했어요']){
    expect(parseHandsCall(text)).toBeNull();
  }
  expect(parseHandsCall('사파리열어',false)).toBeNull();
});
const kakaoMessageCommand='카톡열어서 cs에게 메시지보내';
const kakaoTextCommand='카톡열어서 cs-assistant에 테스트 라고 보내';
test('KakaoTalk commands retain the exact recipient and an explicit message',()=>{
  expect(parseHandsCall(kakaoTextCommand)).toEqual({kind:'kakao-message',recipient:'cs-assistant',message:'테스트'});
  expect(parseHandsCall('카톡으로 cs-assistant에게 “확인  했어요!”라고 보내')).toEqual(
    {kind:'kakao-message',recipient:'cs-assistant',message:'확인  했어요!'});
  expect(parseHandsCall('Open KakaoTalk and send “test” to cs-assistant.')).toEqual(
    {kind:'kakao-message',recipient:'cs-assistant',message:'test'});
  for(const spoken of [`“${kakaoTextCommand}”`, `${kakaoTextCommand}지 마`, `${kakaoTextCommand}고 앱 닫아`])
    expect(parseHandsCall(spoken)).toBeNull();
});

test('ambiguous send instructions stay local and cannot dispatch to an excluded or extra recipient',async()=>{
  const f=voice(undefined,undefined,false,true,true);
  const native={...authority,nativeHandsSend:true as const};
  try{
    for(const text of ['카톡열어서 민수에게 말고 영희에게 테스트 라고 보내','카톡으로 민수한테 영희한테 테스트 라고 보내',
      '카톡으로 민수에게 아니 영희한테 확인이라고 보내','카톡으로 민수에게 “취소” 또는 “확인”라고 보내',
      '카톡으로 민수 말고 영희에게 “확인”라고 보내','Open KakaoTalk and send “test” to Jane and John.',
      'Open KakaoTalk and send “one” or “two” to Jane.']){
      expect(parseHandsCall(text)).toEqual({kind:'invalid'});
      await f.host.perform({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text},native);
    }
    expect(f.calls).toEqual([]);
    expect(f.providerOutput).toEqual([]);
    expect(parseHandsCall('카톡으로 민수에게 “영희한테 연락해”라고 보내')).toEqual(
      {kind:'kakao-message',recipient:'민수',message:'영희한테 연락해'});
  }finally{await f.host.shutdown();}
});

test('a direct KakaoTalk request with no message body preserves the named recipient',()=>{
  for(const [command,recipient] of [
    [kakaoMessageCommand,'cs'],['카카오톡을 열고 CS한테 메세지 보내 주세요.','CS'],
    ['카톡으로 CS에게 메시지를 보내줘','CS'],['Open KakaoTalk and send a message to CS.','CS'],
  ] as const){
    expect(parseHandsCall(command)).toEqual({kind:'kakao-message',recipient});
  }
  expect(parseHandsCall('카톡 열어서 메시지 보내')).toEqual({kind:'kakao-message',recipient:undefined});
  for(const text of ['카톡 열어서 cs에게 메시지 보내지 마','“카톡열어서 cs에게 메시지보내”',
    '카톡 열어서 cs에게 메시지 보내고 삭제해','카톡 열어서 cs에게\n메시지 보내']){
    expect(parseHandsCall(text)).toBeNull();
  }
  expect(parseHandsCall(kakaoMessageCommand,false)).toBeNull();
});
test('one valid AX ref only, including the sibling label for duplicate names',()=>{
  expect(resolveHandsButton(scene(),target,'upperRight')).toEqual({observationId:'obs_1',ref:'e2'});
  for(const patch of [{disabled:true},{name:'취소'},{secure:true},{ref:'oops'},{dialog:true}]){
    const s=scene();Object.assign(s.observation.elements[4]!,patch);
    expect(resolveHandsButton(s,target,'upperRight')).toBeNull();
  }
  const s=scene();Object.assign(s.observation,{truncated:true});
  expect(resolveHandsButton(s,target,'upperRight')).toBeNull();
  expect(resolveHandsButton(scene(),{...target,bundleId:'wrong'},'upperRight')).toBeNull();
  expect(resolveHandsButton(scene(),{...target,windowTitle:'other'},'upperRight')).toBeNull();
  expect(resolveHandsButton(scene(),{...target,position:undefined})).toBeNull();
});
test.each(['오른쪽 위','우측 상단','윗쪽 오른편 모서리','우상단'])('auto resolves %s with one observation and no provider traffic',async position=>{
  const t=trial({ready:()=>{throw Error('unexpected Jev');},resolve:top.resolve});
  expect(await t.go({position})).toMatchObject({success:true,route:'local'});
  expect(t.log).toEqual(['observe','obs_1/e2/'+requestId,'release']);
});
test('local directions and Jev agreement share the same two-axis interpretation',()=>{
  const cases=[
    ['상단 오른쪽','upperRight'],['왼편윗쪽','upperLeft'],
    ['우하단 모서리','lowerRight'],['아래 좌측','lowerLeft'],
  ] as const;
  for(const [position,corner] of cases){
    expect(directCorner(position)).toBe(corner);
    expect(agrees(position,corner)).toBe(true);
    expect(agrees(position,'either')).toBe(false);
  }
  for(const incomplete of ['오른쪽','상단','왼쪽 오른쪽 위','우측 상단 다른 문구']){
    expect(directCorner(incomplete)).toBeUndefined();
    expect(agrees(incomplete,undefined)).toBe(false);
  }
});
test('Jev mode is explicit, no silent fallback or disagreement',async()=>{
  expect((await trial().go({mode:'jev'})).state).toBe('jev-unavailable');
  expect((await trial(top).go({mode:'jev',position:'우측 상단'})).route).toBe('jev');
  for(const resolve of [async()=>null,async()=>({corner:'lowerRight' as const,current:yes}),async()=>({corner:'upperRight' as const,current:()=>false})]){
    const t=trial({ready:yes,resolve});expect((await t.go({mode:'jev'})).state).toBe('jev-undecided');
    expect(t.log).toEqual(['observe','release']);
  }
});
test('target changes during a slow decision are not pressed',async()=>{
  let n=0;const t=trial({ready:yes,resolve:async()=>{await Bun.sleep(160);return {corner:'upperRight',current:yes};}});
  t.control.observe=async()=>{const s=scene();if(++n>1)s.observation.elements[0]!.name='new';return s;};
  expect((await t.go({mode:'jev'})).state).toBe('changed');
  expect(t.log).toEqual(['release']);
});
test('observation and Jev overlap. Stop fences a late decision and only affects its owner',async()=>{
  const waiting=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();
  const t=trial({ready:yes,resolve:async()=>{entered.resolve();await waiting.promise;return {corner:'upperRight',current:yes};}});
  const action=t.go({mode:'jev'});await entered.promise;
  expect(t.log).toEqual(['observe']);
  expect((await t.go()).state).toBe('busy');
  expect(t.run.stop('other').state).toBe('idle');expect(t.run.stop('owner').state).toBe('cancelled');
  waiting.resolve();expect((await action).state).toBe('cancelled');expect(t.log).toEqual(['observe','release']);
});
test.each(['refused','unknown'])('a receipt of %s never becomes a success or automatic retry',async state=>{
  const t=trial(undefined,state);
  expect(await t.go()).toMatchObject({state,success:false,requestId});expect(t.log.length).toBe(3);
});
// 1.161.0: a delivered press is read back. Nothing changed on screen: an agent gets a result it reads (verified:false, what
// to observe), never a tool failure; it is still not pressed again.
test('a receipt of dispatched-unverified is read back, never pressed again, and is a result for an agent',async()=>{
  const t=trial(undefined,'dispatched-unverified');
  expect(await t.go()).toMatchObject({state:'dispatched-unverified',success:true,delivered:true,verified:false,requestId});
  expect(t.log.filter(line=>line!=='observe'&&line!=='release')).toHaveLength(1);
});
test('every agent shares the local MCP connection. No remote, unknown argument or malformed grant',async()=>{
  const bodies:unknown[]=[];const conn=new ComputerUseMcpConnection(async body=>{bodies.push(body);return ok;});
  const cmd={operation:'press',...target,grant:'a'.repeat(64),epoch:1,requestId};
  for(const mod of [{device:'another'},{grant:'bad'},{position:'email@example.com'},{epoch:0},{coordinates:[10,20]}])
    expect(()=>parseHandsTool({...cmd,...mod})).toThrow();
  await conn.hands(cmd);await conn.hands({operation:'stop'});
  expect(bodies).toEqual([{...cmd,operation:'hands-press'},{operation:'hands-stop'}]);
});
test('registered key path sends a closed direction only, rechecks switch epoch and validates model output',async()=>{
  let epoch=1,sent='',settled=false,confidence=.95;
  const runtime={effective:yes,hasReadyKey:yes,switches:{jev:{epoch:()=>epoch}},now:Date.now,
    begin:()=>({ok:true,ticket:{signal:new AbortController().signal,stillOn:yes,settle:(s:boolean)=>{settled=s;}}}),
    keyrings:{jev:{listSync:()=>({keys:[{phase:'active',keyId:'id'}]}),read:async()=>({ok:true,key:'fake'})}},
    usage:{jev:{keyState:()=>({state:'ready'}),record:async()=>{}}},audit:{call:async()=>{}},specs:{jev:{hosts:['fixture']}}} as unknown as ExternalAiRuntime;
  const jev=createJevHandsDecision(runtime,async r=>{
    sent=r.body!;
    return {ok:true,status:200,bytes:40,sentBytes:64,retryAfterSeconds:null,json:{answers:{target:{type:'choice',choice:'upperRight',confidence}}}};
  });
  const resolve=(p:string)=>jev.resolve(p,new AbortController().signal,'mcp');
  expect(await resolve('우측 상단 private text')).toBeNull();expect(sent).toBe('');
  const decision=await resolve('우측 상단');expect(decision?.corner).toBe('upperRight');
  expect(JSON.parse(sent).state).toBe('우측 상단');expect(sent).not.toContain(target.label);expect(sent).not.toContain(target.bundleId);
  expect(decision?.current()).toBe(true);expect(settled).toBe(true);
  epoch++;expect(decision?.current()).toBe(false);
  confidence=.2;expect(await resolve('우측 상단')).toBeNull();
});
function voice(validate:()=>Promise<void>=async()=>{},beforeOpening:()=>Promise<void>=async()=>{},hasWorkroomPartner=true,appOpened=true,connectKakao=false,noMatch=false){
  const calls:string[]=[],providerOutput:unknown[]=[];let provider!:VoiceProviderInput;
  const host=new VoiceSessionHost({hands:{press:async(owner,target,id,allowed)=>{
    if(allowed())calls.push(target.label);
    return {success:true,state:'confirmed',notice:'핸즈 · 로컬 · 버튼 입력이 확인됐습니다.'};
  },fill:async(_owner,target,_id,allowed)=>{
    if(allowed())calls.push('fill '+target.field);
    return {success:true,state:'confirmed',notice:'핸즈 · 글을 확인했습니다.'};
  },openApp:async (app,allowed)=>{
    await beforeOpening();
    if(!allowed())return {opened:false,notice:'핸즈 · 앱 열기 요청을 중단했습니다.'};
    if(!appOpened)return {opened:false,notice:'핸즈 · 앱 열기 권한을 확인하세요.'};
    const name=typeof app==='string'?handsLaunchApps[app].name:app.installedName;
    calls.push(`open ${typeof app==='string'?app:app.installedName}`);
    return {opened:true,notice:`핸즈 · ${name} 앱이 열렸습니다.`};
  },...(connectKakao?{kakao:async(_owner:string,recipient:string,text:string,send:boolean,active:()=>boolean)=>{
    if(active()&&noMatch){calls.push('no match');return {notice:'핸즈 · 정확한 채팅방 이름을 확인하세요.',needsRecipient:true as const};}
    if(active())calls.push(`${send?'send':'open'} ${recipient}:${text}`);
    return {notice:'핸즈 · '+(send?'전송 확인':'채팅방 확인')};
  }}:{}),stop:()=>({success:true,state:'idle',notice:'핸즈 · 대기 중인 입력이 없습니다.'})},
  credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'fixture',configure:async()=>({})},
  bind:async()=>({label:'OPS',key:'fixture',validate,tools:[{name:'prepare_ops_instruction',description:'Prepare an OPS draft',parameters:{type:'object',properties:{}}}],run:async()=>({}),
    activeTarget:()=>hasWorkroomPartner?{kind:'workroom',targetId:'project_1',sessionId:'room_123',agent:'codex',label:'Codex'}:{kind:'ops',label:'OPS'},
    reviewOps:async()=>{calls.push('review OPS');return {label:'OPS · Codex',send:async()=>{}};},
    reviewWorkroom:async()=>{calls.push('relay');throw Error('unexpected relay');}}),
  provider:async input=>{provider=input;return {sdp:'v=0',send:event=>{providerOutput.push(event);},close:async()=>{}};}});
  return {host,calls,providerOutput,providerInput:()=>provider,tools:()=>provider.tools,tool:(name:string,text:string)=>provider.onEvent({type:'response.function_call_arguments.done',call_id:'call_test_local',name,arguments:JSON.stringify({text})}),
    transcript:(id:string,uncertain=false,spoken=text)=>provider.onEvent({type:'conversation.item.input_audio_transcription.completed',
    item_id:id,transcript:spoken,...(uncertain?{recognition:{source:'needs-confirmation'}}:{})})};
}
const authority={owner:'local',active:yes};
const finderQuery='파인더 검색창에 사진 입력해';
const finderField: HandsFieldTarget={app:{bundleId:'com.apple.finder'},field:'검색',text:'사진'};
test('direct field requests preserve exact literals and identify an app, never generic focus',()=>{
  for(const text of [finderQuery,'파인더에서 검색 창에 사진이라고 입력해 주세요.','핸즈, 파인더에서 검색 입력칸에 “사진” 입력해줘'])
    expect(parseHandsCall(text)).toEqual({kind:'fill',target:finderField});
  expect(parseHandsCall('메모장에 아이라고 써 줘')).toMatchObject({target:{field:'본문',text:'아이'}});
  expect(parseHandsCall('텍스트 편집기에서 본문에 “  띄어  쓰기!  ”라고 입력해줘')).toEqual(
    {kind:'fill',target:{app:{bundleId:'com.apple.TextEdit'},field:'본문',text:'  띄어  쓰기!  '}});
  expect(parseHandsCall('In My App, type “Jane  Doe” into the Full Name field.')).toEqual(
    {kind:'fill',target:{app:{installedName:'My App'},field:'Full Name',text:'Jane  Doe'}});
  expect(parseHandsCall('Hands type summer into the Search field in Safari')).toEqual(
    {kind:'fill',target:{app:{bundleId:'com.apple.Safari'},field:'Search',text:'summer'}});
  expect(parseHandsCall('com.example.Table에서 제목 입력란에 "문서  7" 입력해 줘')).toEqual(
    {kind:'fill',target:{app:{bundleId:'com.example.Table'},field:'제목',text:'문서  7'}});
  for(const phrase of ['검색창에 사진 입력해','입력해', '“파인더 검색창에 사진 입력해”','파인더 검색창에 사진 입력하지 마',
    '파인더 검색창에 사진 입력해 그리고 보내','파인더 검색창에 "a" 또는 "b" 입력해','파인더 검색창에 ”사진 입력해',
    '메모장에 “ ” 써줘','메모장에 "a\u202Eb" 입력해','메모장에 "a\nb" 입력해','Type "a\tb" into the Name field in Finder',
    'Type "a" into the Search field in /Applications/My App','Type "a" into the Search field','메모장에 "'+'x'.repeat(121)+'" 입력해'])
    expect(parseHandsCall(phrase)).toBeNull();
  expect(parseHandsCall(finderQuery,false)).toBeNull();
});

function fillTrial(){
  const log:string[]=[];
  const state={
    bundleId:'com.apple.finder',truncated:false,
    scope:{kind:'desktop'} as Record<string,unknown>,foreground:null as Record<string,unknown>|null,
    current:async()=>true,
    rows:[{role:'window',name:'Document'},{role:'searchfield',ref:'e1',empty:true}] as Record<string,unknown>[],
    inspect:async()=>{},available:true,
    result:async():Promise<unknown>=>({success:true,receipt:{requestId,state:'confirmed'}}),
  };
  const run=new LiveHands({ready:()=>{throw Error('unexpected external service');},resolve:top.resolve});
  const go=(target:HandsValueTarget=finderField)=>run.fill('owner',target,requestId,async(bundleId,active)=>{
    log.push('open '+bundleId);
    return {
      observe:async()=>{
        log.push('observe');
        await state.inspect();
        return {success:true,observationId:'obs_field',observation:{
          application:{id:'app_1',bundleId:state.bundleId},elements:state.rows,truncated:state.truncated,
          scope:state.scope,foreground:state.foreground,
        }};
      },
      setValue:async(obs,ref,id,text)=>{
        expect(active()).toBe(true);
        log.push(['set-value',obs,ref,id,text].join('/'));
        return state.result();
      },
      select:async(obs,ref,id,target)=>{
        expect(active()).toBe(true);
        log.push([target.action,obs,ref,id,'text'in target?target.text:''].join('/'));
        return state.result();
      },
      release:()=>log.push('release'),
    };
  },()=>state.available,async name=>{
    log.push('lookup '+name);
    if(name==='My App')return {bundleId:'com.example.MyApp',pid:42,current:async()=>{
      log.push('verify');
      return state.current();
    }};
  });
  return {log,state,run,go};
}
test('text fields use one scoped set-value and its exact readback, never focus, press, paste or submit',async()=>{
  const finder=fillTrial();
  expect(await finder.go()).toMatchObject({success:true,state:'confirmed',requestId,route:'local'});
  expect(finder.log).toEqual(['open com.apple.finder','observe','set-value/obs_field/e1/'+requestId+'/사진','release']);
  const document=fillTrial();
  document.state.bundleId='com.apple.TextEdit';
  document.state.rows[1]={role:'textarea',empty:true,ref:'e2'};
  expect((await document.go({app:{bundleId:'com.apple.TextEdit'},field:'본문',text:'Hello!'})).success).toBe(true);
  const named=fillTrial();
  named.state.bundleId='com.example.MyApp';
  named.state.rows[1]={role:'textfield',name:'Full Name',empty:true,ref:'e3'};
  const value=await named.go({app:{installedName:'My App'},field:'Full Name',text:'Jane  Doe'});
  expect(value.success).toBe(true);
  expect(JSON.stringify(value)).not.toContain('Jane');
  expect(named.log).toEqual(['lookup My App','open com.example.MyApp','observe','verify','set-value/obs_field/e3/'+requestId+'/Jane  Doe','release']);
});
test('a named app must still be the exact running copy after observation, including an app-scoped grant',async()=>{
  const bundleId='com.example.MyApp',request={...finderField,app:{installedName:'My App'}};
  const fx=()=>{const t=fillTrial();t.state.bundleId=bundleId;return t;};
  for(const change of [
    {scope:{kind:'application',application:{bundleId,pid:43}}},
    {scope:{kind:'application',application:{bundleId:'other.app',pid:42}}},
    {foreground:{applicationId:'app_1',pid:43}},
    {current:async()=>false},
  ]){
    const t=fx();Object.assign(t.state,change);
    expect((await t.go(request)).state).toBe('changed');
    expect(t.log.some(row=>row.startsWith('set-value'))).toBe(false);
    expect(t.log.at(-1)).toBe('release');
  }
  const approved=fx();
  approved.state.scope={kind:'application',application:{bundleId,pid:42}};
  expect((await approved.go(request)).success).toBe(true);
  const stopped=fx();
  stopped.state.current=async()=>{stopped.state.available=false;return true;};
  expect((await stopped.go(request)).state).toBe('cancelled');
  expect(stopped.log.some(row=>row.startsWith('set-value'))).toBe(false);
});
test('ambiguous or missing field evidence holds before dispatch, including legacy Control with omitted values',async()=>{
  for(const patch of [{disabled:true},{dialog:true},{secure:true},{role:'button'},{name:'Security code'},{ref:'x'},{empty:undefined},
    {empty:false},{value:' '},{value:'Search'},{value:'other text'}]){
    const t=fillTrial();Object.assign(t.state.rows[1]!,patch);
    expect((await t.go()).success).toBe(false);
    expect(t.log).toEqual(['open com.apple.finder','observe','release']);
  }
  for(const row of [{role:'window'},{role:'searchfield',ref:'e2',value:'other'},{role:'textfield',name:'Search',disabled:true},
    {role:'securefield'},{role:'button',dialog:true}]){
    const t=fillTrial();t.state.rows.push(row);
    expect((await t.go()).state).toBe('ambiguous');
    expect(t.log).toEqual(['open com.apple.finder','observe','release']);
  }
  for(const change of [{bundleId:'other.app'},{truncated:true}]){
    const t=fillTrial();Object.assign(t.state,change);
    expect((await t.go()).state).toBe('ambiguous');
    expect(t.log).toEqual(['open com.apple.finder','observe','release']);
  }
});
test('sensitive fields and protected apps are not generic input targets',async()=>{
  const t=fillTrial();
  for(const bundleId of ['com.apple.systempreferences','com.apple.Terminal','com.kakao.KakaoTalkMac','com.apple.ScreenSharing'])
    expect((await t.go({...finderField,app:{bundleId}})).state).toBe('blocked');
  for(const field of ['Password','비밀번호','인증 번호','API Key'])
    expect((await t.go({...finderField,field})).state).toBe('blocked');
  expect(t.log).toEqual([]);
  expect((await t.go({...finderField,app:{installedName:'Missing'}})).state).toBe('app');
  expect(t.log).toEqual(['lookup Missing']);
});
test('press, fill and stop share the input owner and yield before dispatch',async()=>{
  for(const stop of [true,false]){
    const t=fillTrial(),entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
    t.state.inspect=async()=>{entered.resolve();await resume.promise;};
    const pending=t.go();await entered.promise;
    expect((await t.go()).state).toBe('busy');
    expect((await t.run.press('owner','voice',target,requestId,async()=>{throw Error('unexpected press');},yes)).state).toBe('busy');
    if(stop)expect(t.run.stop('owner').state).toBe('cancelled');
    else t.state.available=false;
    resume.resolve();
    expect((await pending).state).toBe('cancelled');
    expect(t.log).toEqual(['open com.apple.finder','observe','release']);
  }
});
test('refusal, missing or incorrect receipt and transport loss never confirm or repeat a field operation',async()=>{
  for(const answer of [{success:true,receipt:{state:'refused',requestId}},{success:true,receipt:{state:'dispatched-unverified',requestId}},
    {success:true,receipt:{state:'confirmed',requestId:'different'}},{success:true},null]){
    const t=fillTrial();
    t.state.result=async()=>{if(!answer)throw Error('transport');return answer;};
    expect(await t.go()).toMatchObject({success:false,requestId});
    expect(t.log.filter(row=>row.startsWith('set-value'))).toHaveLength(1);
    expect(t.log.at(-1)).toBe('release');
  }
});
test('authenticated standby, active text and confirmed speech fill without invoking a provider or an OPS draft',async()=>{
  const native={...authority,nativeHandsSend:true as const};
  const v=voice(undefined,undefined,false);
  try{
    const req={action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:finderQuery};
    await expect(v.host.perform(req,{owner:'mobile',active:yes})).rejects.toThrow();
    expect((await v.host.perform(req,native)).handsNotice).toContain('글을 확인');
    await v.host.perform(req,native);
    expect(v.calls).toEqual(['fill 검색']);
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
    const providerCount=v.providerOutput.length;
    const say={action:'say',requestId:crypto.randomUUID(),sessionId,text:finderQuery};
    expect((await v.host.perform(say,native)).session?.notice).toContain('글을 확인');
    await v.host.perform(say,native);
    expect((await v.host.perform({...say,requestId:crypto.randomUUID()},authority)).session?.notice).toContain('설치된');
    v.transcript('uncertain_field',true,finderQuery);
    v.transcript('final_field',false,finderQuery);
    v.transcript('final_field',false,finderQuery);
    await Bun.sleep(10);
    expect(v.calls).toEqual(['fill 검색','fill 검색','fill 검색']);
    expect(v.providerOutput.length).toBe(providerCount);
  }finally{await v.host.shutdown();}
});
test('an authenticated voice preparation cannot authorize audio from an untrusted client',async()=>{
  const v=voice(undefined,undefined,false);
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},
      {...authority,nativeHandsSend:true});
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId:session!.id,sdp:'v=0'},authority);
    v.transcript('untrusted_field',false,finderQuery);
    await Bun.sleep(10);
    expect(v.calls).toEqual([]);
  }finally{await v.host.shutdown();}
});
test('offline dock needs no provider, deduplicates and rejects remote reuse',async()=>{
  const {host,calls}=voice();const body={action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text};
  try{
    const result=await host.perform(body,authority);
    expect(normalizeVoiceResponse(result).handsNotice).toContain('입력이 확인');
    await host.perform(body,authority);
    await expect(host.perform({...body,text:'핸즈 정지'},authority)).rejects.toThrow();
    await expect(host.perform(body,{owner:'mobile',active:yes})).rejects.toThrow();
    expect(calls).toEqual(['선택']);
  }finally{await host.shutdown();}
});
test('text and final speech in a Workroom never relay twice or act on uncertain recognition',async()=>{
  const v=voice();
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    const r={action:'say',sessionId,requestId:crypto.randomUUID(),text};
    await v.host.perform(r,authority);await v.host.perform(r,authority);
    expect(v.calls).toEqual(['선택']);
    v.transcript('spoken_1',true);v.transcript('spoken_2');v.transcript('spoken_2');
    await Bun.sleep(10);expect(v.calls).toEqual(['선택','선택']);
  }finally{await v.host.shutdown();}
});

test.each([
  {app:'ego-lite',typed:'브라우저열어',said:'에고라이트열어',spoken:'브라우저 열어'},
  {app:'text-edit',typed:'메모장열어',said:'메모장 앱을 열어 주세요.',spoken:'메모장 열어'},
  {app:'kakao-talk',typed:'카톡열어',said:'카톡열어',spoken:'카카오톡 열어'},
  {app:'사파리',typed:'사파리열어',said:'사파리열어',spoken:'사파리 열어'},
])('$app opens once per local dock, conversational text, or confirmed speech request',async({app,typed,said,spoken})=>{
  const v=voice(undefined,undefined,false);
  try{
    const body={action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:typed};
    await expect(v.host.perform(body,{owner:'mobile',active:yes})).rejects.toThrow();
    expect((await v.host.perform(body,authority)).handsNotice).toContain('열렸');
    await v.host.perform(body,authority);
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    const response=await v.host.perform({action:'say',sessionId,requestId:crypto.randomUUID(),text:said},authority);
    expect(response.session?.notice).toContain('열렸습니다');
    v.transcript('uncertain_open',true,spoken);
    v.transcript('confirmed_open',false,spoken);
    v.transcript('confirmed_open',false,spoken);
    await Bun.sleep(10);
    expect(v.calls).toEqual([`open ${app}`,`open ${app}`,`open ${app}`]);
  }finally{await v.host.shutdown();}
});

test('the KakaoTalk request opens only the app and reports that the body is missing in standby and in a conversation',async()=>{
  const v=voice(undefined,undefined,false);
  try{
    const body={action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:kakaoMessageCommand};
    const reply=await v.host.perform(body,authority);
    expect(normalizeVoiceResponse(reply).handsNotice).toContain('「cs」에게 보낼 메시지 본문이 필요합니다');
    await v.host.perform(body,authority);
    expect(v.calls).toEqual(['open kakao-talk']);
    expect(v.providerOutput).toEqual([]);
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    const priorProviderCalls=v.providerOutput.length;
    const r={action:'say',sessionId,requestId:crypto.randomUUID(),text:kakaoMessageCommand};
    const result=await v.host.perform(r,authority);
    expect(result.session?.notice).toContain('「cs」에게 보낼 메시지 본문이 필요합니다');
    expect(result.session?.draft).toBeNull();
    await v.host.perform(r,authority);
    v.transcript('uncertain_composite',true,kakaoMessageCommand);
    v.transcript('certain_composite',false,kakaoMessageCommand);
    await Bun.sleep(10);
    expect(v.calls).toEqual(['open kakao-talk','open kakao-talk','open kakao-talk']);
    expect(v.providerOutput.length).toBe(priorProviderCalls);
  }finally{await v.host.shutdown();}
});

const kakaoNameFirst='가람에게 카톡보내 테스트라고';
test('recipient-first and postposed KakaoTalk literals stay local for explicit review',()=>{
  for(const text of [kakaoNameFirst,'카톡으로 가람에게 테스트 보내줘','아젠투지, 가람한테 카카오톡으로 보내 줘, 테스트라고.',
    '가람에게 카톡으로 테스트라고 보내','카카오톡 열고 가람에게 보내줘 테스트라고']){
    expect(parseHandsCall(text)).toEqual({kind:'kakao-message',recipient:'가람',message:'테스트',review:true});
    expect(parseHandsCall(text,false)).toBeNull();
  }
  expect(parseHandsCall('가람에게 카톡 보내 안녕이라고')).toMatchObject({message:'안녕',review:true});
  expect(parseHandsCall('가람에게 카톡 보내 아이라고')).toMatchObject({message:'아이',review:true});
  expect(parseHandsCall('가람한테 카톡 보내줘')).toEqual({kind:'kakao-message',recipient:'가람'});
  for(const text of ['가람','응','“'+kakaoNameFirst+'”','2호에서 '+kakaoNameFirst,'가람에게 카톡보내지 말라고',
    '가람한테 카톡 보내지 마','가람 말고 다온에게 카톡 보내 테스트라고','가람에게 카톡 보내 테스트라고 하지 마',
    '가람한테 카톡 보내 테스트라고\n오늘','가람에게 카톡 보내 다온에게 전달하라고']){
    expect(parseHandsCall(text)?.kind).not.toBe('kakao-message');
  }
  for(const message of ['테스트','  출발  시간!','잘 "들려"? 😀','확인이라고']){
    const command=reviewedKakaoCommand('다온',message);
    expect(command).toBeDefined();
    expect(parseHandsCall(command!)).toEqual({kind:'kakao-message',recipient:'다온',message});
  }
  expect(reviewedKakaoCommand('가람 말고 다온','테스트')).toBeUndefined();
  expect(reviewedKakaoCommand('가람','  ')).toBeUndefined();
  expect(reviewedKakaoCommand('가람','1\n2')).toBeUndefined();
  expect(reviewedKakaoCommand('가람','가'.repeat(151))).toBeUndefined();
  expect(()=>normalizeVoiceResponse({handsKakao:'review'})).toThrow();
  expect(()=>normalizeVoiceResponse({handsKakao:'send',handsNotice:'핸즈 · 확인'})).toThrow();
});

test('local standby and active OPS review before opening or sending, failed exact lookup offers correction',async()=>{
  for(const miss of [true,false]){
    const v=voice(undefined,undefined,false,true,true,miss);
    const native={...authority,nativeHandsSend:true as const};
    try{
      const hands=(text:string)=>({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text});
      expect((await v.host.perform(hands(kakaoNameFirst),authority)).handsKakao).toBeUndefined();
      const standby=normalizeVoiceResponse(await v.host.perform(hands(kakaoNameFirst),native));
      expect(standby.handsKakao).toBe('review');
      expect(standby.handsNotice).toContain('아직 보내지 않았습니다');
      const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
      const sessionId=session!.id;
      await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
      const count=v.providerOutput.length;
      const say=(text:string)=>({action:'say',sessionId,requestId:crypto.randomUUID(),text,handsOnly:true});
      const review=normalizeVoiceResponse(await v.host.perform(say(kakaoNameFirst),native));
      expect(review.handsKakao).toBe('review');
      expect(review.handsNotice).toBe(review.session?.notice);
      v.transcript('review_only',false,kakaoNameFirst);
      await Bun.sleep(10);
      expect(v.calls).toEqual([]);
      const confirmation=say(reviewedKakaoCommand('다온','테스트')!);
      const result=normalizeVoiceResponse(await v.host.perform(confirmation,native));
      expect(result.handsKakao).toBe(miss?'recipient':undefined);
      await v.host.perform(confirmation,native);
      expect(v.calls).toEqual(['open kakao-talk',miss?'no match':'send 다온:테스트']);
      expect((await v.host.perform(hands('가람에게 카톡 보내줘'),native)).handsKakao).toBe('message');
      expect((await v.host.perform(hands('카톡 열어서 메시지 보내'),native)).handsKakao).toBe('recipient');
      expect(v.providerOutput.length).toBe(count);
    }finally{await v.host.shutdown();}
  }
});

test('only a native typed Call dispatches the explicit KakaoTalk body, with no provider or workroom routing',async()=>{
  const f=voice(undefined,undefined,false,true,true);
  const native={...authority,nativeHandsSend:true as const};
  try{
    const request={action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:kakaoTextCommand};
    expect((await f.host.perform(request,native)).handsNotice).toBe('핸즈 · 전송 확인');
    await f.host.perform(request,native);
    expect(f.calls).toEqual(['open kakao-talk','send cs-assistant:테스트']);
    expect(f.providerOutput).toEqual([]);
    const {session}=await f.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
    const sessionId=session!.id;
    await f.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
    const providerCount=f.providerOutput.length;
    const say={action:'say',requestId:crypto.randomUUID(),sessionId,text:kakaoTextCommand};
    expect((await f.host.perform(say,native)).session?.notice).toBe('핸즈 · 전송 확인');
    expect((await f.host.perform({...say,requestId:crypto.randomUUID()},authority)).session?.notice).toBe('핸즈 · 채팅방 확인');
    f.transcript('kakao_speech_without_send',false,kakaoTextCommand);
    await Bun.sleep(10);
    expect(f.calls.filter(line=>line.startsWith('send '))).toHaveLength(2);
    expect(f.calls.filter(line=>line.startsWith('open cs-assistant:'))).toHaveLength(2);
    expect(f.providerOutput.length).toBe(providerCount);
  }finally{await f.host.shutdown();}
});

test('a new spoken or typed turn does not inherit the last Hands receipt',async()=>{
  const v=voice(undefined,undefined,false);
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    const say=(text:string)=>v.host.perform({action:'say',sessionId,requestId:crypto.randomUUID(),text},authority);
    expect((await say('Slack 열어')).session?.notice).toContain('Slack');
    expect((await say('오늘은 무슨 요일이야?')).session?.notice).not.toContain('Slack');
    expect((await say('Slack 열어')).session?.notice).toContain('Slack');
    v.transcript('ordinary_followup',false,'오늘은 무슨 요일이야?');
    expect((await v.host.perform({action:'state',sessionId,requestId:crypto.randomUUID()},authority)).session?.notice).not.toContain('Slack');
  }finally{await v.host.shutdown();}
});

test('an app launch that finishes after a newer turn does not replace that turn’s notice',async()=>{
  const started=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
  const v=voice(undefined,async()=>{started.resolve();await finish.promise;},false);
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    const say=(text:string)=>v.host.perform({action:'say',sessionId,requestId:crypto.randomUUID(),text},authority);
    const launch=say('Slack 열어');
    await started.promise;
    await say('오늘은 무슨 요일이야?');
    finish.resolve();
    expect((await launch).session?.notice).not.toContain('Slack');
    expect(v.calls).toEqual(['open Slack']);
  }finally{finish.resolve();await v.host.shutdown();}
});

test('KakaoTalk cannot report a partial success when app access was denied',async()=>{
  const v=voice(undefined,undefined,false,false);
  try{
    const reply=await v.host.perform({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:kakaoMessageCommand},authority);
    expect(reply.handsNotice).toBe('핸즈 · 앱 열기 권한을 확인하세요.');
    expect(v.calls).toEqual([]);
  }finally{await v.host.shutdown();}
});

test('the desktop Live Call keeps a generic request in Live until the person selects a workroom',async()=>{
  const v=voice(undefined,undefined,false);
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    const sessionId=session!.id;
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},authority);
    expect(v.tools().some(tool=>tool.name==='prepare_ops_instruction')).toBe(false);
    v.tool('prepare_ops_instruction','메모장 앱을 열어 주세요.');
    await Bun.sleep(10);
    expect(v.calls).toEqual([]);
    expect(JSON.stringify(v.providerOutput)).toContain('먼저 보낼 워크룸을 선택하세요');
    expect((await v.host.perform({action:'state',requestId:crypto.randomUUID(),sessionId},authority)).session?.draft).toBeNull();
  }finally{await v.host.shutdown();}
});

test('the local dock can stop an Ego Lite launch while the host is checking it',async()=>{
  const gate=Promise.withResolvers<void>();
  const v=voice(async()=>{},()=>gate.promise);
  const hands=(text:string)=>v.host.perform({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text},authority);
  try{
    const opening=hands(egoLiteCommand);
    expect((await hands('Hands, stop')).handsNotice).toContain('취소를 요청');
    expect((await hands('카톡 켜줘')).handsNotice).toContain('처리 중');
    gate.resolve();
    expect((await opening).handsNotice).toContain('중단');
    expect(v.calls).toEqual([]);
  }finally{gate.resolve();await v.host.shutdown();}
});

test('a spoken stop can interrupt pending validation before any input or relay',async()=>{
  const gate=Promise.withResolvers<void>();
  let pending=false;
  const v=voice(async()=>{if(pending)await gate.promise;});
  try{
    const {session}=await v.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    await v.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId:session!.id,sdp:'v=0'},authority);
    pending=true;
    v.transcript('spoken_press');v.transcript('spoken_stop',false,'멈춰');
    gate.resolve();await Bun.sleep(10);
    expect(v.calls).toEqual([]);
    const r=await v.host.perform({action:'state',requestId:crypto.randomUUID(),sessionId:session!.id},authority);
    expect(r.session?.notice).toContain('중단');
  }finally{gate.resolve();await v.host.shutdown();}
});

test('local launch synonyms retain the verified paths, leave controls, questions and relays alone',()=>{
  for(const [text,app] of [
    ['카톡 켜줘','kakao-talk'],['카카오톡 띄워 주세요','kakao-talk'],['아젠투지, 카톡 실행해줘','kakao-talk'],
    ['핸즈 메모장 켜','text-edit'],['메모장 앱을 띄워줘','text-edit'],['Launch Notepad','text-edit'],
    ['브라우저 실행해 주세요','ego-lite'],['Hands launch Ego Lite','ego-lite'],
  ] as const){
    expect(parseHandsCall(text)).toEqual({kind:'open-app',app});
  }
  for(const [text,name] of [['사파리 켜줘','사파리'],['계산기 띄워','계산기'],['시계 앱을 실행해 주세요','시계'],
    ['아젠투지 사전 열어줄래','사전'],['Launch the Sample Reader app','Sample Reader']] as const){
    expect(parseHandsCall(text)).toEqual({kind:'open-app',app:{installedName:name}});
    expect(parseHandsCall(text,false)).toBeNull();
  }
  for(const text of ['마이크 켜줘','음성 켜줘','불 켜줘','카톡 켜지 마','카톡을 띄우는 방법은?', '“카톡 켜줘”',
    '아젠투지, 2호에서 사파리 열어','3호 사파리 앱 켜 줘','아젠투지, 카톡말고 사파리 열어',
    'Open Safari on Mac 2','Open Calendar and then Calculator','2호 메모장에서 본문 입력칸에 “사진” 입력해',
    '@OPS 계산기 열어','#개발자 열어','다른 기기에서 먼저 켜줘','launch /tmp/X.app','잠깐 멈춰','Launch https://example.com'])
    expect(parseHandsCall(text)).toBeNull();
});

test('a press in a named installed app requires a single signed running instance until dispatch',async()=>{
  const phrase='Sample Reader에서 Next 버튼 눌러 줘';
  const action=parseHandsCall(phrase);
  if(action?.kind!=='press')throw Error('expected a press');
  expect(action.target).toMatchObject({installedName:'Sample Reader',label:'Next'});
  expect(parseHandsCall('Press the Next button in Sample Reader')).toEqual(action);
  expect(parseHandsCall('press the next button in Sample Reader')).toEqual(action);
  expect(parseHandsCall(phrase,false)).toBeNull();
  expect(parseHandsCall('계산기에서 7 눌러줘')).toMatchObject({kind:'press',target:{bundleId:'com.apple.calculator',label:'7'}});
  for(const text of ['Sample Reader에서 삭제 버튼 눌러','Sample Reader에서 다음 버튼 눌러 줘 그리고 승인해',
    'Sample Reader 말고 Notes에서 다음 버튼 눌러','Press the Send button in Sample Reader','Press Next button in /Applications/Reader.app'])
    expect(parseHandsCall(text)).toBeNull();
  const run=new LiveHands(),calls:string[]=[];
  const id='dev.example.reader';
  let pid=100,owned=true,available=true,bundleId=id;
  const lookup=async(name:string)=>{
    expect(name).toBe('Sample Reader');
    return available?{bundleId,pid:100,current:async()=>owned}:undefined;
  };
  const open=async(_active:()=>boolean,bundle:string)=>{
    expect(bundle).toBe(id);
    return {observe:async()=>({success:true,observationId:'view',observation:{
      application:{id:'app_1',bundleId:id},scope:{kind:'application',application:{pid,bundleId:id}},
      elements:[{role:'window',name:'Reader'},{role:'button',name:'Next',ref:'e1'}]}}),
      press:async(view:string,ref:string)=>{calls.push(view+'/'+ref);return ok;}};
  };
  const go=()=>run.press('owner','voice',action.target,requestId,open,yes,lookup);
  available=false;expect((await go()).state).toBe('app');
  available=true;owned=false;expect((await go()).state).toBe('changed');
  owned=true;pid=101;expect((await go()).state).toBe('changed');
  pid=100;bundleId=handsLaunchApps['kakao-talk'].bundleId;expect((await go()).state).toBe('blocked');
  bundleId=id;expect((await run.press('owner','mcp',action.target,requestId,open,yes,lookup)).success).toBe(false);
  expect(calls).toEqual([]);
  expect((await go()).state).toBe('confirmed');
  expect(calls).toEqual(['view/e1']);
});

test('a named press cannot be triggered by an untrusted bridge, a stop during lookup cancels before opening Control',async()=>{
  const phrase='Sample Reader에서 다음 버튼 눌러 줘';
  const f=voice(undefined,undefined,false);
  const act=()=>({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:phrase});
  try{
    expect((await f.host.perform(act(),authority)).handsNotice).toContain('이 Mac');
    expect(f.calls).toEqual([]);
    await f.host.perform(act(),{...authority,nativeHandsSend:true});
    expect(f.calls).toEqual(['다음']);
  }finally{await f.host.shutdown();}
  const action=parseHandsCall(phrase);
  if(action?.kind!=='press')throw Error('expected a press');
  const gate=Promise.withResolvers<void>();
  const run=new LiveHands();
  let opens=0;
  const task=run.press('owner','voice',action.target,requestId,async()=>{opens++;throw Error('unexpected');},yes,async()=>{
    await gate.promise;return {bundleId:'dev.example.reader',pid:5,current:async()=>true};
  });
  expect(run.stop('owner').state).toBe('cancelled');
  gate.resolve();
  expect((await task).state).toBe('cancelled');
  expect(opens).toBe(0);
});

test.each(['잠깐 멈춰','내가 할게','Stop.'])('short spoken interruption %s only cancels while work is in progress',async stop=>{
  const gate=Promise.withResolvers<void>();
  let pending=false;
  const f=voice(async()=>{if(pending)await gate.promise;},undefined,false);
  try{
    const {session}=await f.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},authority);
    await f.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId:session!.id,sdp:'v=0'},authority);
    pending=true;
    f.transcript('first',false,'계산기에서 7 눌러줘');f.transcript('second',false,stop);
    gate.resolve();await Bun.sleep(10);
    expect(f.calls).toEqual([]);
    const r=await f.host.perform({action:'state',requestId:crypto.randomUUID(),sessionId:session!.id},authority);
    expect(r.session?.notice).toContain('중단');
  }finally{gate.resolve();await f.host.shutdown();}
});

test('using a bundle ID does not bypass the installed-name press exclusions',async()=>{
  const hands=new LiveHands();
  let grants=0;
  for(const bundleId of ['com.kakao.KakaoTalkMac','com.apple.Terminal','com.microsoft.VSCode']){
    const action=parseHandsCall('Press Next button in '+bundleId);
    if(action?.kind!=='press')throw Error('expected a button request');
    const answer=await hands.press('test','voice',action.target,requestId,async()=>{grants++;throw Error('unexpected grant');},yes);
    expect(answer.state).toBe('blocked');
  }
  expect(grants).toBe(0);
});

test('the Korean quotation marker is not part of the requested KakaoTalk message',()=>{
  for(const [phrase,message] of [['안녕이라고','안녕'],['“확인”이라고','확인'],['확인이라고','확인'],['아이라고','아이'],
    ['“안녕이”라고','안녕이'],['테스트 라고','테스트'],['“   확인!  ”이라고','   확인!  ']]){
    expect(parseHandsCall('아젠투지, 카톡에서 민수에게 '+phrase+' 보내')).toEqual({kind:'kakao-message',recipient:'민수',message});
  }
});

test('ten ways to request each of ten apps keep pinned identities and leave relay mode untouched',()=>{
  const apps=[['계산기','Calculator'],['메모장','TextEdit','text-edit'],['시계','Clock'],['카톡','KakaoTalk','kakao-talk'],
    ['사전','Dictionary'],['메모','Notes'],['사파리','Safari'],['캘린더','Calendar'],['Ego Lite','Ego Lite','ego-lite'],['슬랙','Slack']] as const;
  let count=0;
  for(const [i,example] of [
    (a:string)=>a+' 열어', (a:string)=>a+' 켜줘',(a:string)=>a+' 띄워 줘',(a:string)=>a+' 실행해 주세요',
    (a:string)=>a+' 앱을 열어 줘',(a:string)=>'아젠투지, '+a+' 열어줘',(a:string)=>a+' 열어줄래',
    (a:string,b:string)=>'Open '+b,(a:string,b:string)=>'Launch the '+b+' app',(a:string)=>a+' 앱 켜 주세요',
  ].entries()){
   for(const [alias,en,special] of apps){
     const command=example(alias,en),parsed=parseHandsCall(command);
     const expected=special||{installedName:i===7||i===8?en:alias};
     expect(parsed).toEqual({kind:'open-app',app:expected});
     expect(parseHandsCall(command,false)).toBeNull();
     count++;
   }
  }
  expect(count).toBe(100);
});

const launchInputs=[
  {text:'계산기 열어서 7 눌러 줘',app:'계산기',kind:'press',target:{installedName:'계산기',label:'7',mode:'auto'}},
  {text:'계산기 열고 7 버튼 눌러',app:'계산기',kind:'press',target:{installedName:'계산기',label:'7',mode:'auto'}},
  {text:'Sample Reader 앱을 열고 Next 버튼 눌러 줘',app:'Sample Reader',kind:'press',target:{installedName:'Sample Reader',label:'Next',mode:'auto'}},
  {text:'사전 열어서 검색창에 “오늘  일정” 입력해 줘',app:'사전',kind:'fill',target:{app:{installedName:'사전'},field:'검색',text:'오늘  일정'}},
  {text:'사전 켜서 검색창에 “오늘” 입력해',app:'사전',kind:'fill',target:{app:{installedName:'사전'},field:'검색',text:'오늘'}},
] as const;

test('launch then input binds one installed app, including known aliases, and preserves the literal',()=>{
  for(const {text,kind,target} of launchInputs){
    const parsed=parseHandsCall(text);
    expect(parsed).toMatchObject({kind,launch:true});
    if(parsed?.kind!=='press'&&parsed?.kind!=='fill')throw Error('expected a local input');
    expect(parsed.target).toEqual(target);
    expect(parseHandsCall(text,false)).toBeNull();
  }
});

test('an incomplete, ambiguous, protected or non-local second step cannot even launch the app',async()=>{
  let openings=0;
  const v=voice(undefined,async()=>{openings++;},false);
  try{
    for(const text of [
      '계산기 열어서','계산기 열어서 7 누르지 마','계산기 열고 7 말고 8 눌러',
      '계산기 열고 7 버튼 눌러 그리고 다시 눌러','계산기 열고 사전에서 검색 버튼 눌러',
      'Sample Reader 앱을 열고 삭제 버튼 눌러 줘','Sample Reader 열고 허용 버튼 눌러',
      '사전 열어서 비밀번호 입력칸에 “123” 입력해','사전 열고 검색창에 “  ” 입력해',
      '2호 계산기 열어서 7 눌러 줘','다른 기기에서 계산기 열고 7 버튼 눌러',
      '@OPS 계산기 열고 7 버튼 눌러','#프로젝트 사전 열어서 검색창에 “오늘” 입력해',
    ]){
      expect(parseHandsCall(text)?.kind??'invalid').toBe('invalid');
      await v.host.perform({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text},
        {...authority,nativeHandsSend:true});
    }
    expect(openings).toBe(0);
    expect(v.calls).toEqual([]);
    expect(v.providerOutput).toEqual([]);
  }finally{await v.host.shutdown();}
});

// Record every attempt, even an input invoked with an already revoked lease.
async function launchInputHost(surface:'hands'|'say'){
  const calls:unknown[]=[],providerOutput:unknown[]=[];
  const state={active:true,opened:true,revokeAfterOpen:false};
  const launchGuard=()=>true;
  const guards:unknown[]=[];
  const native={owner:'local',active:()=>state.active,nativeHandsSend:true as const};
  const confirmed={success:true,state:'confirmed',notice:'핸즈 · 입력 확인'};
  const host=new VoiceSessionHost({
    hands:{
      openApp:async app=>{
        calls.push(['open',app]);
        if(state.revokeAfterOpen)state.active=false;
        return {opened:state.opened,launchGuard,notice:state.opened?'핸즈 · 앱 열림':'핸즈 · 실행 보류'};
      },
      press:async(_owner,target,_id,_current,guard)=>{guards.push(guard);calls.push(['press',target]);return confirmed;},
      fill:async(_owner,target,_id,_current,guard)=>{guards.push(guard);calls.push(['fill',target]);return confirmed;},
      closeWindows:async(_owner,target)=>{calls.push(['close-windows',target]);return confirmed;},
      stop:()=>({success:true,state:'idle',notice:'핸즈 · 중단'}),
    },
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'fixture',configure:async()=>({})},
    bind:async()=>({key:'fixture',label:'OPS',validate:async()=>{},tools:[],run:async()=>({}),
      activeTarget:()=>({kind:'ops',label:'OPS'}),routeInput:async()=>{throw Error('explicit route only');}}),
    provider:async()=>({sdp:'v=0',send:event=>{providerOutput.push(event);},close:async()=>{}}),
  });
  let sessionId:string|undefined;
  if(surface==='say'){
    const {session}=await host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
    sessionId=session!.id;
    await host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
  }
  const request=(text:string)=>surface==='hands'?{action:'hands',text,requestId:'hands_'+Date.now()+'_'+crypto.randomUUID()}
    :{action:'say',text,sessionId,requestId:crypto.randomUUID()};
  return {host,native,request,state,calls,providerOutput,guards,launchGuard};
}

test.each(['hands','say'] as const)('%s sends the Photos window command to local Control once',async surface=>{
  const {host,native,request,calls,providerOutput}=await launchInputHost(surface);
  const before=providerOutput.length;
  try{
    const req=request('사진 윈도우열린거 다 닫아');
    const [first,duplicate]=await Promise.all([host.perform(req,native),host.perform(req,native)]);
    expect(first.handsNotice).toContain('입력 확인');
    expect(duplicate).toEqual(first);
    expect(calls).toEqual([['close-windows',{installedName:'사진',all:true}]]);
    expect(providerOutput.length).toBe(before);
  }finally{await host.shutdown();}
});

test.each(['hands','say'] as const)('%s launch then input uses one native request and never hands either step to a provider',async surface=>{
  const {host,native,request,state,calls,providerOutput,guards,launchGuard}=await launchInputHost(surface);
  const before=providerOutput.length;
  try{
    for(const {text,app,kind,target} of launchInputs){
      const req=request(text);
      await expect(host.perform(request(text),{owner:'mobile',active:yes})).rejects.toThrow();
      await host.perform(request(text),authority);
      if(surface==='say')await expect(host.perform({...request(text),route:'project_fixture'},native)).rejects.toThrow('explicit route only');
      expect(calls).toEqual([]);
      const [first,duplicate]=await Promise.all([host.perform(req,native),host.perform(req,native)]);
      expect(first.handsNotice).toContain('입력 확인');
      expect(duplicate).toEqual(first);
      expect(await host.perform(req,native)).toEqual(first);
      expect(calls.splice(0)).toEqual([['open',{installedName:app}],[kind,target]]);
      expect(guards.splice(0)).toEqual([launchGuard]);
      state.opened=false;
      const denied=request(text);
      expect((await host.perform(denied,native)).handsNotice).toContain('실행 보류');
      await host.perform(denied,native);
      expect(calls.splice(0)).toEqual([['open',{installedName:app}]]);
      state.opened=true;
    }
    await host.perform(request('계산기에서 7 눌러 줘'),native);
    await host.perform(request('사전에서 검색창에 “테스트” 입력해'),native);
    expect(guards).toEqual([undefined,undefined]);
    expect(providerOutput.length).toBe(before);
  }finally{await host.shutdown();}
});

test.each(['hands','say'] as const)('%s launch confirmation cannot authorize the second step after cancellation',async surface=>{
  for(const {app,text} of [launchInputs[0],launchInputs[3]]){
    const {host,native,request,state,calls,providerOutput}=await launchInputHost(surface);
    try{
      const before=providerOutput.length;
      state.revokeAfterOpen=true;
      await host.perform(request(text),native);
      expect(calls).toEqual([['open',{installedName:app}]]);
      expect(providerOutput.length).toBe(before);
    }finally{await host.shutdown();}
  }
});

test('a local-only command cannot become chat or a relay after the server has switched partners',async()=>{
  const f=voice(undefined,undefined,true,true,true);
  const native={...authority,nativeHandsSend:true as const};
  try{
    const {session}=await f.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
    const sessionId=session!.id;
    await f.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
    const before=f.providerOutput.length;
    for(const text of [reviewedKakaoCommand('가람','확인')!,kakaoNameFirst,'계산기 열어서 7 눌러 줘','다른 대화']){
      const req={action:'say',sessionId,requestId:crypto.randomUUID(),text,handsOnly:true};
      await expect(f.host.perform(req,native)).rejects.toThrow('로컬 핸즈');
      await expect(f.host.perform({...req,route:'another_project'},native)).rejects.toThrow();
      await expect(f.host.perform({...req,references:['another_project']},native)).rejects.toThrow();
    }
    expect(f.providerOutput.length).toBe(before);
    expect(f.calls).toEqual([]);
  }finally{await f.host.shutdown();}
});

test('local Hands selects named controls across apps and preserves the exact option',async()=>{
  const forms=[
    {text:'파인더에서 “Wrap” 체크박스 체크해 줘',role:'checkbox',name:'Wrap',action:'check',value:''},
    {text:'파인더에서 “Wrap” 체크박스 해제해 줘',role:'checkbox',name:'Wrap',action:'uncheck',value:''},
    {text:'파인더에서 “Options” 드롭다운에서 “두  번째” 골라 줘',role:'popup',name:'Options',action:'choose',value:'두  번째'},
  ] as const;
  for(const {text,role,name,action,value} of forms){
    const command=parseHandsCall(text);
    expect(parseHandsCall(text,false)).toBeNull();
    if(command?.kind!=='select')throw Error('missing typed action');
    const f=fillTrial();
    const row={role,name,ref:'e2'};
    f.state.rows=[{role:'window',name:'Fixture'},row,{role:'button',name,ref:'e3'}];
    expect((await f.go(command.target)).state).toBe('confirmed');
    expect(f.log).toContain([action,'obs_field','e2',requestId,value].join('/'));
    f.log.length=0;
    f.state.rows.push({...row,ref:'e4',disabled:true});
    expect((await f.go(command.target)).state).toBe('ambiguous');
    expect(f.log.filter(x=>x.startsWith(action+'/'))).toHaveLength(0);
  }
  expect(parseHandsCall('파인더에서 “공유” 체크박스 체크해')).toEqual({kind:'invalid'});
  expect(parseHandsCall('이 맥에서 Sample Reader 앱을 열고 “Option” 드롭다운에서 “Beta” 골라 줘')).toEqual({
    kind:'select',launch:true,target:{app:{installedName:'Sample Reader'},field:'Option',action:'choose',text:'Beta'},
  });
});

test('native local OPS routes speech before asking OpenAI for a response',async()=>{
  const f=voice(undefined,undefined,false);
  const native={...authority,nativeHandsSend:true as const};
  try{
    const {session}=await f.host.perform({action:'prepare',requestId:crypto.randomUUID(),target:{kind:'ops'},mode:'conversation',consent:true},native);
    const sessionId=session!.id;
    await f.host.perform({action:'connect',requestId:crypto.randomUUID(),sessionId,sdp:'v=0'},native);
    expect(f.providerInput().hostRoutesSpokenTurns).toBe(true);
    const outputs=()=>f.providerOutput.filter((event:any)=>event.type==='response.create');
    for(const text of ['점프투데스크탑 열어','이 맥에서 점프 투 데스크톱 좀 열어 줄래요','Open Jump Desktop for me']){
      const parsed=parseHandsCall(text);
      expect(parsed?.kind).toBe('open-app');
      const before=f.calls.length;
      f.transcript(crypto.randomUUID(),false,text);
      await Bun.sleep(15);
      expect(f.calls).toHaveLength(before+1);
      expect(outputs()).toHaveLength(0);
    }
    f.transcript('uncertain_open',true,'점프투데스크탑 열어');
    f.transcript('uncertain_open',true,'점프투데스크탑 열어');
    expect(f.calls).toHaveLength(3);
    expect(outputs()).toHaveLength(0);
    f.transcript('ordinary_chat',false,'오늘 일정이 어떻게 돼?');
    f.transcript('ordinary_chat',false,'오늘 일정이 어떻게 돼?');
    expect(outputs()).toHaveLength(1);
    const receipt=await f.host.perform({action:'say',text:'점프투데스크탑 열어',sessionId,handsOnly:true,requestId:crypto.randomUUID()},native);
    expect(receipt.handsNotice).toContain('점프투데스크탑 앱이 열렸습니다');
    expect(outputs()).toHaveLength(1);
  }finally{await f.host.shutdown();}
});
