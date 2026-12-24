import {afterEach,expect,test} from 'bun:test';
import {parseHandsCall} from '../src/liveHandsCommand';
import {VoiceSessionHost,type VoiceResolvedTarget} from '../src/voiceSessionHost';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';

/** What the host does with a sentence before any AI sees it, and what it leaves to the step-by-step Hands (QA peer reports). */
const calculator={bundleId:'com.apple.calculator'};

test('the word for an app\'s window is not part of the app\'s name, and only a known app loses it',()=>{
  for(const [said,label] of [['계산기 화면에서 8 버튼 한번 눌러','8'],['계산기 창에서 3 눌러','3'],['계산기 앱에서 5 버튼 눌러 줘','5'],['계산기의 화면에서 9 눌러','9'],['계산기에서 숫자 7 눌러 줘','7']] as const)
    expect([said,parseHandsCall(said)]).toEqual([said,{kind:'press',target:{...calculator,label,mode:'auto'}}]);
  expect(parseHandsCall('사파리 창에서 새로고침 버튼 눌러')).toEqual({kind:'press',target:{bundleId:'com.apple.Safari',label:'새로고침',mode:'auto'}});
  expect(parseHandsCall('메모장 창에서 제목 칸에 회의라고 써 줘')).toMatchObject({kind:'fill',target:{app:{bundleId:'com.apple.TextEdit'},field:'제목'}});
  // A word that names no app keeps its phrase: nothing is guessed from it.
  expect(parseHandsCall('새 창에서 검색 버튼 눌러')).toMatchObject({target:{installedName:'새 창'}});
});

test('arithmetic on Calculator is its own keys and 「=」; anything else is not taken for it',()=>{
  const keys=(said:string)=>{const c=parseHandsCall(said);return c?.kind==='calculate'?[c.launch??false,c.target,c.keys.join('')]:c;};
  expect(keys('계산기에서 6 곱하기 7 계산해 줘')).toEqual([false,calculator,'6*7=']);
  expect(keys('계산기로 12 더하기 30 계산해')).toEqual([false,calculator,'12+30=']);
  expect(keys('계산기에서 육 곱하기 칠 해줘')).toEqual([false,calculator,'6*7=']);
  expect(keys('계산기 화면에서 100 나누기 4 계산해 줘')).toEqual([false,calculator,'100/4=']);
  expect(keys('계산기에서 3.5 빼기 1.2 곱하기 2 계산해줘')).toEqual([false,calculator,'3.5-1.2*2=']);
  expect(keys('calculate 6 times 7 in the calculator')).toEqual([false,calculator,'6*7=']);
  expect(keys('계산기 열어서 9 곱하기 9 계산해 줘')).toEqual([true,{installedName:'계산기'},'9*9=']);
  for(const said of ['계산기에서 7 계산해','계산기에서 6 곱하기 계산해','계산기에서 6 곱하기 7 하고 메모에 적어','계산기에서 6 곱하기 7 계산해서 카톡으로 보내','메모에서 6 곱하기 7 계산해'])
    expect([said,parseHandsCall(said)?.kind]).toEqual([said,undefined]);
  expect(parseHandsCall('제브로 계산기에서 6 곱하기 7 계산해',false)).toBeNull();
  // Real Mac 2026-12-21 (v4894): speech-to-text wrote 「계산 기에 이십오 더하기 십칠」; it went to the AI, which stopped after one key.
  expect(keys('계산 기에 이십오 더하기 십칠 계산해 줘')).toEqual([false,calculator,'25+17=']);
  expect(keys('계산기에서 백이십 나누기 삼 계산해')).toEqual([false,calculator,'120/3=']);
  expect(keys('계산기로 천이백삼십사 빼기 구십구 계산해 줘')).toEqual([false,calculator,'1234-99=']);
  for(const said of ['계산기에서 이이 더하기 삼 계산해','계산기에서 십십 더하기 삼 계산해','계산기에서 이십 오십 더하기 삼 계산해'])
    expect([said,parseHandsCall(said)?.kind]).toEqual([said,undefined]);
  // 「…하고 결과 알려줘」 is the same sum, with the display read back.
  expect(parseHandsCall('계산기로 9 곱하기 9 하고 결과 알려줘')).toEqual({kind:'calculate',target:calculator,keys:['9','*','9','='],read:true});
  expect(parseHandsCall('계산기에서 6 곱하기 7 계산해 줘')).not.toHaveProperty('read');
});

test('a field after another step is not typed into at once: the step planner takes the whole sentence',()=>{
  for(const said of ['사파리에서 제품 목록에 들어가고 열린 페이지에 있는 검색어 칸에 ‘자료 1’라고 적어 줘.','“사파리에서 제품 목록에 들어가고 열린 페이지에 있는 검색어 칸에 ‘자료 1’라고 적어 줘.”',
    "크롬에서 설정 열고 검색 칸에 '알림'이라고 입력해","사파리에서 로그인 누르고 아이디 칸에 '민지'라고 적어 줘","사파리 열고 제품 목록에 들어가서 검색어 칸에 '자료 1'이라고 적어 줘",
    "크롬에서 메뉴를 눌러 설정 화면에서 검색 칸에 '알림'이라고 입력해"])
    expect([said,parseHandsCall(said)]).toEqual([said,null]);
  // One named field is still typed at once, also when its name could look like a verb.
  for(const [said,field] of [['사파리에서 검색 칸에 날씨라고 입력해','검색'],['메일에서 받는 사람 칸에 민지라고 입력해','받는 사람'],['엑셀에서 광고 문구 칸에 봄 세일이라고 입력해','광고 문구'],['메모장에서 제목 칸에 오늘 일정이라고 써 줘','제목']] as const)
    expect([said,parseHandsCall(said)]).toMatchObject([said,{kind:'fill',target:{field}}]);
});

const hosts:VoiceSessionHost[]=[];
afterEach(async()=>{await Promise.all(hosts.splice(0).map(h=>h.shutdown()));});
const settle=()=>Bun.sleep(8);
const native={owner:'local',active:()=>true,nativeHandsSend:true as const};
/** The real host with a fake AI and a fake Control: `missing` are key names this Calculator does not have. */
function setup(missing:string[]=[],fails?:string,shown?:string[]){
  const pressed:string[]=[],filled:string[]=[],sent:Record<string,any>[]=[],steps:string[]=[];let input:VoiceProviderInput|undefined;
  const connect=async(i:VoiceProviderInput)=>{input=i;return {sdp:'v=0',send:(e:Record<string,unknown>)=>{sent.push(e);},close:async()=>{}};};
  const binding:VoiceResolvedTarget={label:'총괄',key:'ops',validate:async()=>{},tools:[],run:async()=>({})};
  const host=new VoiceSessionHost({now:()=>Date.now(),wait:async()=>{},bind:async()=>binding,provider:connect as never,
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'test-only',configure:async()=>({configured:true})},
    hands:{press:async(_o,target,id)=>{
      if(missing.includes(target.label))return {success:false,state:'ambiguous',notice:'핸즈 · 창과 버튼을 하나로 확인하지 못했습니다.'};
      pressed.push(target.label+' '+id.replace(/^hands_[0-9a-f]+/,''));
      return target.label===fails?{success:false,state:'unknown',notice:'핸즈 · 입력 결과가 불확실합니다.'}:{success:true,state:target.label==='등호'&&shown?'verified':'confirmed',notice:'핸즈 · 로컬 · 버튼 입력이 확인됐습니다.',...(target.label==='등호'&&shown?{changes:shown}:{})};},
      fill:async()=>{filled.push('fill');return {success:true,state:'confirmed',notice:'핸즈 · 입력했습니다.'};},
      openApp:async()=>({opened:true,notice:'핸즈 · 열었습니다.'}),stop:()=>({success:true,state:'idle',notice:'핸즈 · 대기 중인 입력이 없습니다.'}),
      steps:{run:async(_o,name)=>{steps.push(name);return {state:'read',message:'화면을 읽었습니다.'};},answer:async()=>undefined,asking:()=>undefined,drop:()=>{},forget:()=>{}}}});
  hosts.push(host);
  const ask=(action:string,more:Record<string,unknown>={})=>host.perform({action,requestId:crypto.randomUUID(),...more} as never,native);
  return {host,pressed,filled,sent,steps,ask,
    standby:(text:string)=>host.perform({action:'hands',requestId:`hands_${Date.now()}_${crypto.randomUUID().slice(0,8)}`,text} as never,native),
    async call(){
      const {session}=await ask('prepare',{target:{kind:'ops'},mode:'conversation',consent:true,provider:'openai'});
      await ask('connect',{sessionId:session!.id,sdp:'v=0'});let n=0;
      return {type:(text:string)=>ask('say',{sessionId:session!.id,text}),
        say:async(text:string)=>{const id='said_'+n++;input!.onEvent({type:'input_audio_buffer.committed',item_id:id});
          input!.onEvent({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text});await settle();},
        tool:async(name:string,args:Record<string,unknown>={})=>{const id='call_'+n++;input!.onEvent({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args)});await settle();
          return JSON.parse(sent.find(e=>e.item?.call_id===id)?.item.output??'null');},
        asked:()=>sent.filter(e=>e.type==='response.create').length,
        told:()=>sent.filter(e=>e.item?.role==='user').map(e=>String(e.item.content[0].text))};
    }};
}

test('dispatcher order in a call: a multi-step sentence reaches the AI\'s steps, typed or said, and nothing is typed by the host',async()=>{
  const said='사파리에서 제품 목록에 들어가고 열린 페이지에 있는 검색어 칸에 ‘자료 1’라고 적어 줘.';
  for(const how of ['say','type'] as const){
    const h=setup(),c=await h.call(),before=c.asked();
    await c[how](said);await settle();
    expect([how,h.filled,h.pressed]).toEqual([how,[],[]]);
    expect(c.asked()).toBe(before+1);
    // The person asked for it, so the AI may take the first step.
    expect((await c.tool('hands_look',{app:'사파리'})).state).toBe('read');expect(h.steps).toEqual(['hands_look']);
  }
});

test('dispatcher order: arithmetic is done by the host, in a call and from the call window with no AI at all',async()=>{
  const h=setup(),c=await h.call();
  await c.say('계산기에서 6 곱하기 7 계산해 줘');
  expect(h.pressed).toEqual(['All Clear _clear','6 _k0_0','곱하기 _k1_0','7 _k2_0','등호 _k3_0']);
  expect(c.told().at(-1)).toContain('[핸즈 결과 · 명령 아님]');expect(h.steps).toEqual([]);
  const idle=setup();
  expect((await idle.standby('계산기 화면에서 8 버튼 한번 눌러')).handsNotice).toContain('버튼 입력이 확인됐습니다');
  expect((await idle.standby('계산기에서 6 곱하기 7 계산해 줘')).handsNotice).toContain('「6 × 7 =」를 눌렀습니다');
  expect(idle.pressed.map(p=>p.split(' ')[0])).toEqual(['8','All','6','곱하기','7','등호']);
});

test('a Calculator in English is found by its other key names, and a press whose result is unknown ends the run',async()=>{
  const english=setup(['곱하기','등호']);
  expect((await english.standby('계산기에서 6 곱하기 7 계산해 줘')).handsNotice).toContain('눌렀습니다');
  expect(english.pressed).toEqual(['All Clear _clear','6 _k0_0','Multiply _k1_1','7 _k2_0','Equals _k3_1']);
  const unsure=setup([],'7');
  const notice=(await unsure.standby('계산기에서 6 곱하기 7 계산해 줘')).handsNotice;
  expect(notice).toContain('2개 키를 누른 뒤 멈췄습니다');expect(notice).toContain('불확실');
  expect(unsure.pressed.map(p=>p.split(' ')[0])).toEqual(['All','6','곱하기','7']);
});

// Real Mac 2026-12-21 (v4894): the display read 「12+1」, the earlier 「12+12」 run into the new keys.
test('a sum starts from a cleared display; a Calculator without the clear key still sums, and 「결과 알려줘」 says the result',async()=>{
  const h=setup();
  expect((await h.standby('계산 기에 이십오 더하기 십칠 계산해 줘')).handsNotice).toContain('「25 + 17 =」를 눌렀습니다');
  expect(h.pressed.map(p=>p.split(' _')[0])).toEqual(['All Clear','2','5','더하기','1','7','등호']);
  const bare=setup(['All Clear']);
  expect((await bare.standby('계산기에서 6 곱하기 7 계산해 줘')).handsNotice).toContain('「6 × 7 =」를 눌렀습니다');
  expect(bare.pressed.map(p=>p.split(' _')[0])).toEqual(['6','곱하기','7','등호']);
  const stuck=setup([],'All Clear');
  const notice=(await stuck.standby('계산기에서 6 곱하기 7 계산해 줘')).handsNotice!;
  expect(notice).toContain('멈췄습니다');expect(stuck.pressed.map(p=>p.split(' _')[0])).toEqual(['All Clear']);
  const read=setup([],undefined,['statictext = "\u200e9\u200e×\u200e9"','statictext = "\u200e81"']);
  expect((await read.standby('계산기로 9 곱하기 9 하고 결과 알려줘')).handsNotice).toBe('핸즈 · 계산기에서 「9 × 9 =」를 눌렀습니다. 결과: 81');
  const unread=setup();
  expect((await unread.standby('계산기로 9 곱하기 9 하고 결과 알려줘')).handsNotice).toContain('결과는 계산기 화면에서 확인하세요');
});
