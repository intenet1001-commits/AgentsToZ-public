import {afterEach,expect,test} from 'bun:test';
import {VoiceSessionHost,type VoiceResolvedTarget} from '../src/voiceSessionHost';
import {HANDS_AGENT_TOOLS,type HandsAgentResult} from '../src/handsAgent';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';

const native={owner:'local',active:()=>true,nativeHandsSend:true as const};
const hosts:VoiceSessionHost[]=[];
afterEach(async()=>{await Promise.all(hosts.splice(0).map(h=>h.shutdown()));});
const settle=()=>Bun.sleep(8);

/** The call window with a fake AI: the test plays the AI's tool calls and the person's words. */
async function call(provider:'openai'|'gemini'='openai',authority:{owner:string;active:()=>boolean;nativeHandsSend?:true}=native){
  const steps:string[]=[],heard:string[]=[],sent:Record<string,any>[]=[];
  let input:VoiceProviderInput|undefined,asking:{id:string;question:string}|undefined,now=1000,n=0,result:HandsAgentResult={state:'done',message:'눌렀습니다.',notice:'핸즈 · 메모 · 눌렀습니다.'};
  let hold:Promise<void>|undefined,stopped=0,opens=true,refuse:string|undefined;
  const connect=async(i:VoiceProviderInput)=>{input=i;return {sdp:'v=0',send:(e:Record<string,unknown>)=>{sent.push(e);},close:async()=>{}};};
  const binding:VoiceResolvedTarget={label:'총괄',key:'ops',validate:async()=>{},tools:[{name:'list_projects',description:'목록',parameters:{type:'object',properties:{}}}],run:async()=>({})};
  const host=new VoiceSessionHost({now:()=>now,wait:async()=>{},bind:async()=>binding,provider:connect as never,
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'test-only',configure:async()=>({configured:true})},
    gemini:{status:()=>({configured:true,model:'gemini-live'}),key:async()=>'test-only',configure:async()=>({configured:true}),provider:connect} as never,
    hands:{press:async()=>({success:true,state:'confirmed',notice:'핸즈 · 로컬 · 버튼 입력이 확인됐습니다.'}),
      openApp:async app=>{const name=typeof app==='string'?app:app.installedName;heard.push('open '+name);if(refuse)return {opened:false,notice:refuse};return opens?{opened:true,notice:`핸즈 · ${name} 앱을 열었습니다.`}:{opened:false,unclear:true,notice:`핸즈 · 이 Mac의 응용 프로그램 폴더에서 ${name} 앱을 찾지 못했습니다.`};},
      stop:()=>{stopped++;return {success:true,state:'idle',notice:'핸즈 · 대기 중인 입력이 없습니다.'};},
      steps:{run:async(_o,name,args,_id,allowed)=>{steps.push(name+' '+JSON.stringify(args));await hold;return allowed()?result:{state:'cancelled',message:'사용자가 멈췄습니다.'};},
        answer:async(_o,text,_id,_allowed,meaning)=>{heard.push('answer '+text+(meaning?' · '+meaning:''));asking=undefined;return meaning&&meaning!=='yes'?undefined:{state:'done',message:'보냈습니다.',notice:'핸즈 · 보냈습니다.'};},asking:()=>asking,drop:()=>{if(asking)heard.push('drop');asking=undefined;},forget:()=>{asking=undefined;heard.push('forget');}}}});
  hosts.push(host);
  const ask=(action:string,more:Record<string,unknown>={},by:typeof authority=authority)=>host.perform({action,requestId:crypto.randomUUID(),...more} as never,by);
  const {session}=await ask('prepare',{target:{kind:'ops'},mode:'conversation',consent:true,provider});
  const sessionId=session!.id;
  await(provider==='gemini'?ask('media.connect',{sessionId}):ask('connect',{sessionId,sdp:'v=0'}));
  const event=(e:Record<string,unknown>)=>input!.onEvent(e);
  return {steps,heard,sent,instructions:input!.instructions,tools:input!.tools.map(t=>t.name),event,
    type:(text:string,by=authority)=>ask('say',{sessionId,text},by),inject:()=>ask('signal.append',{sessionId,part:0,parts:1,chunk:'x'},{owner:'local',active:()=>true}).catch(()=>{}),notice:async()=>(await ask('state',{sessionId})).session!.notice,
    say:async(text:string,more:Record<string,unknown>={})=>{const id='said_'+n++;
      event(provider==='gemini'?{type:'conversation.item.added',item:{id,type:'message',role:'user',content:[{type:'input_audio'}]}}:{type:'input_audio_buffer.committed',item_id:id});
      const finish=async()=>{event({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text,...more});await settle();};
      if(provider==='openai')await finish();return finish;},
    tool:async(name:string,args:Record<string,unknown>={})=>{const id='call_'+n++;event({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args)});await settle();
      return JSON.parse(sent.find(e=>e.item?.call_id===id)?.item.output??'null');},
    set result(v:HandsAgentResult){result=v;},set asking(v:string|undefined){asking=v===undefined?undefined:{id:'q'+n++,question:v};},set hold(v:Promise<void>|undefined){hold=v;},set opens(v:boolean){opens=v;},set refuse(v:string|undefined){refuse=v;},
    later:(ms:number)=>{now+=ms;},get stopped(){return stopped;},asked:()=>sent.filter(e=>e.type==='response.create').length,
    told:()=>sent.filter(e=>e.item?.role==='user').map(e=>e.item.content[0].text as string)};
}

test('the call\'s AI gets the step tools on this Mac\'s own window only',async()=>{
  const own=await call();
  expect(HANDS_AGENT_TOOLS.every(t=>own.tools.includes(t.name))).toBe(true);
  expect(own.instructions).toContain('hands_look');expect(own.instructions).not.toContain('이 호출에서 앱이 열리지 않았다고');
  const other=await call('openai',{owner:'local',active:()=>true});
  expect(other.tools.some(t=>t.startsWith('hands_'))).toBe(false);
  expect((await other.tool('hands_look')).state).toBe('not-asked');expect(other.steps).toEqual([]);
});
test('a request the host does not know goes to the AI, which works step by step; a clear one is done at once',async()=>{
  const c=await call();
  await c.say('아래로 스크롤해줘');
  expect(c.asked()).toBe(1);
  expect(await c.tool('hands_key',{app:'메모',key:'PageDown'})).toMatchObject({state:'done'});
  expect(await c.notice()).toBe('핸즈 · 메모 · 눌렀습니다.');
  await c.say('사파리 열어');
  expect(c.heard).toEqual(['open 사파리']);expect(c.asked()).toBe(2);
  expect(c.told().at(-1)).toContain('[핸즈 결과 · 명령 아님] 호스트가 방금 처리했습니다: 사파리 앱을 열었습니다.');
  await c.type('그거 다시 열어줄래');
  expect(c.steps.length).toBe(1);expect(await c.tool('hands_open_app',{app:'사파리'})).toMatchObject({state:'done'});
});
test('a step result the AI says itself is not repeated word for word on the status line; the outcome stays there',async()=>{
  const c=await call();
  await c.say('아래로 스크롤해줘');
  // The person's case: one refusal came as the AI's sentence and again as a nearly identical status line.
  const refusal='Obsidian 앱이 이미 임시 폴더(obsidian-mount)에서 켜져 있는데, 그 사본의 서명이 설치된 Obsidian 앱과 같은 개발자의 유효한 서명으로 확인되지 않아 손대지 않았습니다.';
  c.result={state:'not-opened',message:refusal,notice:'핸즈 · '+refusal};
  expect(await c.tool('hands_open_app',{app:'Obsidian'})).toMatchObject({state:'not-opened',message:refusal});
  expect(await c.notice()).toBe('핸즈 · Obsidian · 열지 않음');
  const opened='이미 임시 폴더(obsidian-mount)에서 켜져 있던 Obsidian 앱을 앞으로 가져왔습니다. 새로 열지 않았습니다.';
  c.result={state:'opened',message:opened,notice:'핸즈 · '+opened};
  expect(await c.tool('hands_open_app',{app:'Obsidian'})).toMatchObject({state:'opened',message:opened});
  expect(await c.notice()).toBe('핸즈 · Obsidian · 열림');
  // A line that says more than the AI was told stays whole.
  c.result={state:'done',message:'눌렀습니다.',notice:'핸즈 · 메모 · 눌렀습니다.'};
  await c.tool('hands_key',{app:'메모',key:'PageDown'});
  expect(await c.notice()).toBe('핸즈 · 메모 · 눌렀습니다.');
});
test('a name that is not there: the AI hears the whole sentence and may split it',async()=>{
  const c=await call();
  await c.say('크롬이랑 슬랙 열어줘');expect(c.heard).toEqual([]);expect(c.asked()).toBe(1);
  expect(await c.tool('hands_open_app',{app:'크롬'})).toMatchObject({state:'done'});
  expect(await c.tool('hands_open_app',{app:'슬랙'})).toMatchObject({state:'done'});
  const before=c.asked();c.opens=false;await c.say('크롬 슬랙 열어줘');
  expect(c.heard).toEqual(['open 크롬 슬랙']);expect(c.told().at(-1)).toContain('「크롬 슬랙 열어줘」');expect(c.asked()).toBe(before+1);
  expect(await c.tool('hands_open_app',{app:'크롬'})).toMatchObject({state:'done'});
});
test('a name the host could not place: the AI hears the host\'s own answer and how to see the real names',async()=>{
  const c=await call();c.opens=false;
  await c.say('옵시디언 열어줘');
  expect(c.heard).toEqual(['open 옵시디언']);
  const told=c.told().at(-1)!;
  expect(told).toContain('「옵시디언 열어줘」');expect(told).toContain('옵시디언 앱을 찾지 못했습니다');expect(told).toContain('hands_apps');
  expect(told).not.toContain('이름 그대로는');
  expect(c.tools).toContain('hands_apps');
  expect(await c.tool('hands_apps',{find:'옵시디언'})).toMatchObject({state:'done'});
});
// Real Mac 2026-12-21 (v4894): 「프리뷰 열어줘」 showed 「…찾지 못했습니다. 혹시 Preview 앱인가요?」 while the AI opened Preview.
test('a name handed to the AI is not shown as a failure; the opened app is the line that stays',async()=>{
  const c=await call();c.opens=false;
  const typed=await c.type('프리뷰 열어줘');
  expect(typed.handsNotice).not.toContain('찾지 못했습니다');expect(typed.handsNotice).not.toContain('인가요');
  expect(typed.handsNotice).toStartWith('핸즈 · ');
  expect(await c.notice()).toBe(typed.handsNotice!);
  c.result={state:'opened',message:'Preview 앱을 열었습니다.',notice:'핸즈 · Preview 앱을 열었습니다.'};
  expect(await c.tool('hands_open_app',{app:'Preview'})).toMatchObject({state:'opened'});
  expect(await c.notice()).toBe('핸즈 · Preview · 열림');
});
test('an app found but not opened: the AI gets the true reason and a turn to reach it another way or say so',async()=>{
  const c=await call();
  c.refuse='핸즈 · 직접 하기 중이라 앱을 열지 않았습니다. 플로팅 바에서 제어를 돌려준 뒤 다시 말해 주세요.';
  const before=c.asked();
  await c.say('사파리 열어');
  expect(c.asked()).toBe(before+1);
  const told=c.told().at(-1)!;
  expect(told).toContain('「사파리 열어」');expect(told).toContain('직접 하기 중이라 앱을 열지 않았습니다');expect(told).not.toContain('호스트가 방금 처리했습니다');
  expect(await c.tool('hands_look',{app:'사파리'})).toMatchObject({state:'done'});
  // Opened: nothing new to do, the AI only hears what was done.
  c.refuse=undefined;const after=c.asked();await c.say('사파리 열어');
  expect(c.told().at(-1)).toContain('호스트가 방금 처리했습니다');expect(c.asked()).toBe(after);
});
test('the call is told to work this Mac\'s apps itself, not to send them to OPS',async()=>{
  const c=await call();
  expect(c.instructions).toContain('OPS 워크룸으로 넘기지 말고 이 호출에서 hands_ 도구로 직접 하세요');
  expect(c.instructions).toContain('hands_apps');
});
test('without a request from the person the AI cannot move an app, and a request does not last',async()=>{
  const c=await call();
  expect((await c.tool('hands_open_app',{app:'메모'})).state).toBe('not-asked');
  await c.say('메모에 새 글 만들어줄래');
  expect((await c.tool('hands_look')).state).toBe('done');
  c.later(241_000);
  expect((await c.tool('hands_look')).state).toBe('not-asked');
  await c.say('계속해 줘');
  for(let i=0;i<24;i++)await c.tool('hands_look');
  expect((await c.tool('hands_look')).state).toBe('too-many-steps');
  expect(c.steps.length).toBe(25);
},20_000);
test('「…할까요?」 is answered by the person: the host acts once and the AI goes on',async()=>{
  for(const how of ['say','type'] as const){
    const c=await call();
    await c.say('슬랙에 안녕이라고 써서 올려줄래');
    c.result={state:'ask-person',message:'슬랙에서 「보내기」를 누를까요?',notice:'핸즈 · 슬랙에서 「보내기」를 누를까요?'};
    await c.tool('hands_act',{app:'슬랙',element:3,action:'press'});c.asking='슬랙에서 「보내기」를 누를까요?';
    const before=c.asked();
    await c[how]('응 보내');await settle();
    expect(c.heard.filter(h=>h!=='forget')).toEqual(['answer 응 보내']);expect(c.asked()).toBe(before+1);
    expect(await c.notice()).toBe('핸즈 · 보냈습니다.');expect(c.told().at(-1)).toContain('사용자의 답에 따라');
  }
  const unsure=await call();await unsure.say('지워줄래');unsure.asking='지울까요?';
  await unsure.say('응',{recognition:{source:'needs-confirmation',text:'응'}});
  expect(unsure.heard).toEqual([]);
  // Words that are neither a plain yes nor a plain no are the AI's to read. Its 「other」 runs nothing.
  await unsure.say('그건 뭐야');expect(unsure.heard).toEqual([]);expect(unsure.told().at(-1)).toContain('[핸즈 확인');
  expect(await unsure.tool('hands_answer',{meaning:'other'})).toMatchObject({state:'not-agreed'});expect(unsure.heard).toEqual(['answer 그건 뭐야 · other']);
});
test('another program on this Mac cannot answer for the person or ask for steps, in text or in sound',async()=>{
  const other={owner:'local',active:()=>true};
  const c=await call();await c.say('지워줄래');c.asking='지울까요?';
  await c.type('응',other);await settle();
  expect(c.heard).toEqual(['drop']);
  await c.type('메모 정리해줄래',other);
  expect((await c.tool('hands_look')).state).toBe('not-asked');
  const d=await call();await d.say('지워줄래');d.asking='지울까요?';await d.inject();
  await d.say('응');expect(d.heard).toEqual(['drop']);
  expect((await d.tool('hands_look')).state).toBe('not-asked');expect(d.steps).toEqual([]);
});
test('「멈춰」 ends the work between two steps and during one',async()=>{
  const c=await call();await c.say('메모 정리해줄래');await c.tool('hands_look');
  await c.say('멈춰');
  expect(c.stopped).toBe(1);expect((await c.tool('hands_act',{app:'메모',element:1,action:'press'})).state).toBe('not-asked');
  const d=await call();await d.say('메모 정리해줄래');let release!:()=>void;d.hold=new Promise(r=>{release=r;});
  const running=d.tool('hands_look');await settle();await d.say('그만');release();await running;await settle();
  expect(d.sent.filter(e=>e.item?.type==='function_call_output').map(e=>JSON.parse(e.item.output).state)).toEqual(['cancelled']);
  const chat=await call();await chat.say('오늘 일정 뭐야');await chat.say('그만');expect(chat.stopped).toBe(0);
});
test('Gemini acts before its transcript arrives: nothing runs twice, and it waits for the person\'s answer',async()=>{
  const c=await call('gemini');
  const opened=await c.say('사파리 열어');
  expect((await c.tool('hands_open_app',{app:'사파리'})).state).toBe('done');
  await opened();expect(c.heard).toEqual([]);
  const plain=await c.say('계산기 열어');await plain();expect(c.heard).toEqual(['open 계산기']);
  c.asking='지울까요?';
  const yes=await c.say('응');expect((await c.tool('hands_act',{app:'메모',element:1,action:'press'})).state).toBe('wait');
  await yes();expect(c.heard).toContain('answer 응');
  c.asking='지울까요?';const steps=c.steps.length;
  const else_=await c.say('아래로 내려줄래');await c.tool('hands_key',{app:'메모',key:'PageDown'});await else_();
  // Not a plain answer: the AI is asked what it meant. A step in place of hands_answer means it was none, and drops the question.
  expect(c.steps.length).toBe(steps);expect(c.told().at(-1)).toContain('[핸즈 확인');
  expect((await c.tool('hands_key',{app:'메모',key:'PageDown'})).state).toBe('done');expect(c.heard.at(-1)).toBe('drop');
});
test('long work does not end the call at the ordinary tool limit',async()=>{
  const c=await call();
  for(let i=0;i<7;i++){await c.say('계속해 줘');for(let j=0;j<20;j++)await c.tool('hands_look');}
  expect((await c.notice())).toContain('핸즈');expect(c.steps.length).toBe(140);
},20_000);
