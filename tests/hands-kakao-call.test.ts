/**
 * The call sends a KakaoTalk message itself (2026-12-20): the person asked 「인애한테 카톡으로 오늘도 구본하냐고 물어봐줘」,
 * the host's own parser does not read that, and the call's AI answered 「카카오톡에서 인애에게 오늘도 구본하냐고 물어봐」처럼
 * 말해 달라 — a sentence the host does not read either. Now the AI calls hands_kakao_message: the host shows the recipient
 * and the text in the call window's KakaoTalk check and sends only on the person's 「카카오톡 전송」, the same command as
 * typing 「카카오톡에서 ○○에게 △△ 보내」. KakaoTalk's window still never reaches the AI.
 */
import {afterEach,expect,test} from 'bun:test';
import {VoiceSessionHost,type VoiceResolvedTarget} from '../src/voiceSessionHost';
import {HandsAgent,HANDS_KAKAO_TOOL} from '../src/handsAgent';
import {parseHandsCall,reviewedKakaoCommand} from '../src/liveHandsCommand';
import {normalizeVoiceResponse} from '../src/voiceSessionProtocol';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';

const native={owner:'local',active:()=>true,nativeHandsSend:true as const};
const hosts:VoiceSessionHost[]=[];
afterEach(async()=>{await Promise.all(hosts.splice(0).map(h=>h.shutdown()));});
const settle=()=>Bun.sleep(8);

async function call(authority:{owner:string;active:()=>boolean;nativeHandsSend?:true}=native){
  const sent:Record<string,any>[]=[],kakao:unknown[][]=[];let input:VoiceProviderInput|undefined,now=1000,n=0;
  const connect=async(i:VoiceProviderInput)=>{input=i;return {sdp:'v=0',send:(e:Record<string,unknown>)=>{sent.push(e);},close:async()=>{}};};
  const binding:VoiceResolvedTarget={label:'총괄',key:'ops',validate:async()=>{},tools:[],run:async()=>({})};
  const host=new VoiceSessionHost({now:()=>now,wait:async()=>{},bind:async()=>binding,provider:connect as never,
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'test-only',configure:async()=>({configured:true})},
    hands:{press:async()=>({success:true,state:'confirmed',notice:'핸즈 · 눌렀습니다.'}),
      openApp:async()=>({opened:true,notice:'핸즈 · 카카오톡 앱을 열었습니다.'}),
      kakao:async(owner,recipient,text,send)=>{kakao.push([recipient,text,send]);return {notice:send?`핸즈 · 카카오톡 「${recipient}」에 보낸 메시지가 채팅방에 표시됐습니다.`:'핸즈 · 열었습니다.'};},
      stop:()=>({success:true,state:'idle',notice:'핸즈 · 대기 중인 입력이 없습니다.'}),
      steps:{run:async()=>({state:'done',message:'했습니다.'}),answer:async()=>undefined,asking:()=>undefined,drop:()=>{},forget:()=>{}}}});
  hosts.push(host);
  const ask=(action:string,more:Record<string,unknown>={},by:typeof authority=authority)=>host.perform({action,requestId:crypto.randomUUID(),...more} as never,by);
  const {session}=await ask('prepare',{target:{kind:'ops'},mode:'conversation',consent:true,provider:'openai'});
  const sessionId=session!.id;
  await ask('connect',{sessionId,sdp:'v=0'});
  const event=(e:Record<string,unknown>)=>input!.onEvent(e);
  return {sent,kakao,tools:input!.tools.map(t=>t.name),
    type:(text:string,more:Record<string,unknown>={})=>ask('say',{sessionId,text,...more}),
    state:async()=>(await ask('state',{sessionId})).session!,
    later:(ms:number)=>{now+=ms;},
    tool:async(name:string,args:Record<string,unknown>={})=>{const id='call_'+n++;event({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args)});await settle();
      return JSON.parse(sent.find(e=>e.item?.call_id===id)?.item.output??'null');}};
}

test('the host does not read the person\'s sentence or the one the AI used to suggest',()=>{
  expect(parseHandsCall('인애한테 카톡으로 오늘도 구본하냐고 물어봐줘',true)).toBeNull();
  expect(parseHandsCall('카카오톡에서 인애에게 오늘도 구본하냐고 물어봐',true)).toBeNull();
});

test('the AI prepares the message; only the person\'s 「카카오톡 전송」 sends it, by the host\'s own path',async()=>{
  const c=await call();
  expect(c.tools).toContain(HANDS_KAKAO_TOOL.name);
  await c.type('인애한테 카톡으로 오늘도 구본하냐고 물어봐줘');
  const prepared=await c.tool('hands_kakao_message',{recipient:'인애',message:'오늘도 구본해?'});
  expect(prepared.state).toBe('ask-person');expect(prepared.message).toContain('아직 보내지 않았습니다');
  // Nothing went to KakaoTalk yet; the call window holds the check.
  expect(c.kakao).toEqual([]);
  const shown=await c.state();
  expect(shown.kakaoReview).toMatchObject({recipient:'인애',message:'오늘도 구본해?'});
  expect(shown.notice).toContain('카카오톡 전송을 눌러');
  // The snapshot passes the dock's strict reading.
  expect(normalizeVoiceResponse({session:shown}).session?.kakaoReview?.recipient).toBe('인애');
  // 「카카오톡 전송」: the dock sends the validated command on this Mac's own window.
  await c.type(reviewedKakaoCommand('인애','오늘도 구본해?')!,{handsOnly:true});
  expect(c.kakao).toEqual([['인애','오늘도 구본해?',true]]);
  expect((await c.state()).kakaoReview).toBeUndefined();
});

test('no request from the person, a message that is not one short line, another window or late: nothing is prepared',async()=>{
  const c=await call();
  expect((await c.tool('hands_kakao_message',{recipient:'인애',message:'안녕'})).state).toBe('not-asked');
  await c.type('인애한테 카톡 좀 보내줄래 안녕이라고');
  expect((await c.tool('hands_kakao_message',{recipient:'인애',message:'첫 줄\n둘째 줄'})).state).toBe('invalid');
  expect((await c.tool('hands_kakao_message',{recipient:'',message:'안녕'})).state).toBe('invalid');
  expect((await c.state()).kakaoReview).toBeUndefined();
  expect((await c.tool('hands_kakao_message',{recipient:'인애',message:'안녕'})).state).toBe('ask-person');
  c.later(120_001);
  expect((await c.state()).kakaoReview).toBeUndefined();
  expect(c.kakao).toEqual([]);
  const other=await call({owner:'local',active:()=>true});
  expect(other.tools).not.toContain(HANDS_KAKAO_TOOL.name);
});

test('KakaoTalk\'s screen still never reaches the AI, which now hears how to send instead of asking the person to repeat',async()=>{
  const reads:string[]=[];
  const deps=(answers:boolean)=>new HandsAgent({running:async()=>({name:'카카오톡',bundleId:'com.kakao.KakaoTalkMac'}),front:async()=>undefined,
    open:async()=>({opened:true,notice:''}),openUrl:async()=>({opened:true,notice:''}),volume:async()=>'',
    control:async()=>{reads.push('control');throw Error('never');},personAnswers:()=>answers});
  const forCall=await deps(true).run('voice_1','hands_look',{app:'카카오톡'},'r1',()=>true);
  expect(forCall.state).toBe('blocked');
  expect(forCall.message).toContain('hands_kakao_message');expect(forCall.message).not.toContain('처럼 말하면');
  expect(forCall.notice).toBe('핸즈 · 카카오톡 화면은 AI에 보내지 않습니다.');
  const forAgent=await deps(false).run('mcp_hands:1','hands_look',{app:'카카오톡'},'r2',()=>true);
  expect(forAgent.message).not.toContain('hands_kakao_message');
  expect(reads).toEqual([]);
});
