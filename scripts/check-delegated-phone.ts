import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {DelegatedPhonePilotHost} from '../src/delegatedPhonePilotHost';
import {createDelegatedPhoneKat} from '../src/delegatedPhoneKat';
import {NativeHelperExit,type NativePhoneAudio} from '../src/delegatedPhoneNative';
import {PHONE_PILOT_PATH} from '../src/delegatedPhonePilotProtocol';

let pilotDials=0;
let kakaoOpens=0;
let kakaoDials=0;
let katDials=0;
let kakaoInstalled=true;
let katKey:string|null=null;
// KAT status tracking: a dial answered with requestId 'kat-poll' reads its statuses from this queue.
let katPollMode=false, katPollCalls=0;
let katStatuses:string[]=[];
let katDialGate:Promise<void>|undefined;
// Kakao microphone restore: the system default input and the recorded microphone.
const builtInMic={uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false};
const blackHole={uid:'BlackHole2ch_UID',name:'BlackHole 2ch',loopback:true};
let defaultMic=builtInMic, savedMic:{uid:string;name:string}|undefined, micSets:string[]=[];
let kakaoAccessibility:boolean|undefined;
type FixtureStatus={phone:boolean;usb:boolean;loopback:boolean;active:boolean;loopbackOther?:string[];defaultUsesLoopback?:boolean};
const readyStatus:FixtureStatus={phone:true,usb:true,loopback:true,active:false};
let nativeStatus:FixtureStatus|'unresponsive'=readyStatus;
const pilot=new DelegatedPhonePilotHost({
  kakao:async open=>{
    if(!kakaoInstalled)return 'not-installed';
    if(open){kakaoOpens++;return 'running';}
    return 'installed';
  },
  kakaoCall:{
    async prepare(){return 'fixture-chat-window';},
    bind(){
      return {
        status:async()=>({phone:true,usb:true,loopback:true,active:false}),
        routeIssue:async()=>undefined,
        dial:async()=>{kakaoDials++;},
        show:async()=>{},
        audio:()=>({ready:Promise.resolve(),stopped:Promise.resolve(true),stop(){}} as NativePhoneAudio),
      };
    },
  },
  kat:createDelegatedPhoneKat({
    get:async()=>katKey,
    set:async key=>{katKey=key;},
    remove:async()=>{katKey=null;},
  },(async (url,init)=>{
    if(String(url).endsWith('/auth-check'))return Response.json({code:'0',result:{groupIdList:[42]}});
    if(!String(url).endsWith('/mcp'))return Response.json({code:'AU017'},{status:403});
    const rpc=JSON.parse(String(init?.body));
    if(rpc.method==='tools/list')return Response.json({jsonrpc:'2.0',id:rpc.id,result:{tools:[{
      name:'create_ai_outbound_call',inputSchema:{type:'object',required:['idempotencyKey','phoneNumber'],properties:{
        idempotencyKey:{type:'string'},phoneNumber:{type:'string',title:'KAT 받는 번호'},
      }},
    }]}});
    if(rpc.params.name==='create_ai_outbound_call'){
      katDials++;
      if(katDialGate)await katDialGate;
      return Response.json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{requestId:katPollMode?'kat-poll':'kat-fixture',status:'ACCEPTED'}}});
    }
    if(rpc.params.arguments?.requestId==='kat-poll'){
      katPollCalls++;
      return Response.json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{callStatus:katStatuses.shift()??'COMPLETED'}}});
    }
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:{structuredContent:{requestId:'kat-fixture',status:'ACCEPTED'}}});
  }) as typeof fetch),
  native:{
    status:async()=>{if(nativeStatus==='unresponsive')throw new NativeHelperExit(null,true,{});return nativeStatus;},
    routeIssue:async()=>undefined,
    dial:async()=>{pilotDials++;},
    show:async()=>{},
    audio:()=>({ready:Promise.resolve(),stopped:Promise.resolve(true),stop(){}} as NativePhoneAudio),
  },
  gemini:{status:()=>({configured:true,model:'fixture'}),runtimeKey:async()=>'fixture'},
  defaultInput:{
    get:async()=>defaultMic,
    set:async uid=>{if(uid!==builtInMic.uid)throw Error('unexpected restore target');micSets.push(uid);defaultMic=builtInMic;return {name:builtInMic.name};},
  },
  inputRecord:{read:async()=>savedMic,write:async value=>{savedMic=value;}},
  kakaoAccessibility:async()=>kakaoAccessibility,
  voiceBusy:()=>false,
  relay:({caption})=>{
    caption({speaker:'peer',text:'두 분 가능합니다.',final:true});
    return {ready:Promise.resolve(),steer:text=>caption({speaker:'ai',text,final:true}),stop(){}};
  },
});
const bundle=await Bun.build({entrypoints:['tests/fixtures/voice/delegated-phone.tsx'],target:'browser',define:{'process.env.NODE_ENV':'"development"'}});
if(!bundle.success)throw Error(bundle.logs.map(String).join('\n'));
const js=bundle.outputs.find(x=>x.path.endsWith('.js'))!;
const css=(await Promise.all(bundle.outputs.filter(x=>x.path.endsWith('.css')).map(x=>x.text()))).join('\n');
const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch(request){
  const path=new URL(request.url).pathname;
  if(path===PHONE_PILOT_PATH&&request.method==='POST')return request.json().then(body=>pilot.perform(body))
    .then(result=>Response.json(result)).catch(error=>Response.json({error:error.message},{status:400}));
  if(path==='/demo.js')return new Response(js,{headers:{'content-type':'text/javascript'}});
  if(path==='/demo.css')return new Response(css,{headers:{'content-type':'text/css'}});
  if(path!=='/')return new Response(null,{status:404});
  return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/demo.css"><div id="root"></div><script type="module" src="/demo.js"></script></html>',{headers:{'content-type':'text/html'}});
}});
const out=process.env.DELEGATED_PHONE_SCREENSHOTS;
if(out)await mkdir(out,{recursive:true});
try{
  for(const [name,engine] of Object.entries({chromium,webkit})){
    const browser=await engine.launch();
    try{
      for(const width of [320,420,720]){
        const page=await browser.newPage({viewport:{width,height:680}}),errors:string[]=[];
        page.on('pageerror',error=>errors.push(error.message));
        await page.addInitScript(()=>localStorage.setItem('portmanager-voice-preferences','{"interactionMode":"text"}'));
        await page.goto(server.url.toString());
        const composer=page.getByRole('textbox',{name:'아젠투지에게 입력'});
        await composer.fill('아젠투지, 이 식당에 전화해서 토요일 7시 두 자리 가능한지 물어봐.');
        await composer.press('Enter');
        const card=page.getByRole('region',{name:'대신 전화',exact:true});
        const dial=card.getByRole('button',{name:'모의 전화 걸기'});
        assert.equal(await dial.isDisabled(),true);
        assert.equal(await card.getByLabel('받는 사람').inputValue(),'이 식당');
        assert.match(await card.getByLabel('통화 목적').inputValue(),/토요일 7시/);
        await card.getByLabel('전화번호').fill('02-0000-0000');
        assert.equal(await page.evaluate(()=>(window as any).phoneFixture.dials),0);
        if(out)await page.screenshot({path:out+'/'+name+'-'+width+'-review.png'});
        await dial.click();
        await card.getByText('아젠투지가 대신 통화 중입니다.').waitFor();
        const transcript=card.getByRole('list',{name:'실시간 통화 자막'});
        await transcript.getByText(/요청자를 대신해 전화한 AI/).waitFor();
        await transcript.getByText('토요일 저녁 7시는 두 분 자리가 있습니다.').waitFor();
        await card.getByLabel('AI에만 전달할 추가 지시').fill('창가 자리도 물어봐');
        await card.getByRole('button',{name:'추가 지시 보내기'}).click();
        await transcript.getByText('요청자가 방금 추가한 조건도 확인하겠습니다.').waitFor();
        const takeover=card.getByRole('button',{name:'내가 이어받기'}),bounds=await takeover.boundingBox();
        assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=680,'takeover is visible without scrolling the transcript');
        if(out)await page.screenshot({path:out+'/'+name+'-'+width+'-live.png'});
        await takeover.click();
        await card.getByText(/내가 통화 중/).waitFor();
        assert.equal(await card.getByLabel('AI에만 전달할 추가 지시').count(),0);
        assert.equal(await card.getByRole('button',{name:'통화 종료'}).isVisible(),true);
        await card.getByRole('button',{name:'통화 종료'}).click();
        await card.getByText('통화를 종료했습니다.').waitFor();
        await card.getByText(/상대방 마지막 확인 발언/).waitFor();
        assert.deepEqual(await page.evaluate(()=>(window as any).phoneFixture),{dials:1,normal:0,capture:0,sockets:0});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.voice-popout')!.scrollWidth<=innerWidth),true);
        assert.deepEqual(errors,[]);
        await card.getByRole('button',{name:'대신 전화 닫기'}).click();
        await page.getByRole('button',{name:'대신 전화',exact:true}).click();
        assert.equal(await card.getByLabel('전화번호').inputValue(),'');
        await page.close();
        console.log(name,width,'review, captions, steering, takeover, ending passed');
      }
      const page=await browser.newPage({viewport:{width:320,height:680}});
      for(const [scenario,message] of [['unanswered',/상대방 연결을 확인하지 못했습니다/],['dial-unknown',/발신 또는 연결 결과를 확인하지 못했습니다/],['audio-unavailable',/AI 음성이 중단됐습니다/]] as const){
        await page.goto(new URL('?scenario='+scenario,server.url).toString());
        await page.getByRole('button',{name:'대신 전화',exact:true}).click();
        const card=page.getByRole('region',{name:'대신 전화',exact:true});
        await card.getByLabel('받는 사람').fill('예시 식당');
        await card.getByLabel('전화번호').fill('02-0000-0000');
        await card.getByLabel('통화 목적').fill('영업시간 문의');
        await card.getByRole('button',{name:'모의 전화 걸기'}).click();
        await card.getByText(message).waitFor();
        assert.equal(await card.getByRole('list',{name:'실시간 통화 자막'}).count(),0);
        assert.deepEqual(await page.evaluate(()=>(window as any).phoneFixture),{dials:1,normal:0,capture:0,sockets:0});
      }
      await page.goto(new URL('?remote',server.url).toString());
      await page.getByRole('textbox',{name:'아젠투지에게 입력'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'대신 전화',exact:true}).count(),0);
      await page.goto(new URL('?pilot',server.url).toString());
      await page.getByRole('button',{name:'대신 전화',exact:true}).click();
      const live=page.getByRole('region',{name:'대신 전화',exact:true});
      const initialDials=pilotDials;
      const initialKakaoOpens=kakaoOpens;
      const kat=live.getByRole('button',{name:'KAT Cloud',exact:true});
      const usb=live.getByRole('button',{name:'USB 연결 전화',exact:true});
      const kakao=live.getByRole('button',{name:'카카오 보이스톡',exact:true});
      assert.equal(await usb.getAttribute('aria-pressed'),'true');
      await live.getByLabel('받는 사람').fill('테스트 상대');
      await live.getByLabel('전화번호').fill('02-0000-0000');
      await live.getByLabel('통화 목적').fill('두 자리 문의');
      await live.getByRole('button',{name:'발신 내용 확인'}).click();
      await kat.click();
      await live.getByText('저장된 API 키 없음').waitFor();
      assert.equal(await live.getByLabel('받는 사람').count(),0);
      const apiKey=live.getByLabel('KAT Cloud API 키');
      assert.equal(await apiKey.getAttribute('type'),'password');
      await apiKey.fill('fixture-kat-key');
      await live.getByRole('button',{name:'키 저장 및 인증 확인'}).click();
      await live.getByText('API 키 인증 완료').waitFor();
      await live.getByText(/비즈니스 요금제 또는 그룹 별도 허용 필요/).waitFor();
      assert.equal(await apiKey.inputValue(),'');
      assert.equal(pilotDials,initialDials);
      const beforeKat=katDials;
      await live.getByRole('button',{name:'KAT 발신 양식 불러오기'}).click();
      await live.getByLabel('KAT 받는 번호').fill('02-0000-0000');
      await live.getByRole('button',{name:'KAT 발신 내용 확인'}).click();
      assert.equal(katDials,beforeKat);
      await live.getByRole('button',{name:'확인하고 KAT 전화 걸기'}).click();
      await live.getByText(/발신 요청 접수.*kat-fixture/).waitFor();
      assert.equal(katDials,beforeKat+1);
      if(out)await live.screenshot({path:out+'/'+name+'-call-kat.png'});
      kakaoInstalled=false;
      await kakao.click();
      await live.getByText('이 Mac에 카카오톡이 설치되어 있지 않습니다.').waitFor();
      assert.equal(await live.getByRole('button',{name:'카카오톡 열기'}).isDisabled(),true);
      assert.equal(await apiKey.count(),0);
      assert.equal(kakaoOpens,initialKakaoOpens);
      kakaoInstalled=true;
      await live.getByRole('button',{name:'설치 상태 다시 확인'}).click();
      await live.getByText('카카오톡이 설치되어 있습니다.').waitFor();
      await live.getByRole('button',{name:'카카오톡 열기'}).click();
      await live.getByText(/카카오톡이 실행 중입니다/).waitFor();
      assert.equal(kakaoOpens,initialKakaoOpens+1);
      const beforeKakao=kakaoDials;
      await live.getByLabel('카카오톡 친구 이름').fill('테스트 친구');
      await live.getByLabel('통화 목적').fill('좌석 확인');
      await live.getByRole('button',{name:'카카오톡 친구 찾기'}).click();
      await live.getByText(/대화방을 확인했습니다/).waitFor();
      assert.equal(kakaoDials,beforeKakao);
      if(out)await live.screenshot({path:out+'/'+name+'-call-kakao.png'});
      await live.getByRole('button',{name:'확인하고 보이스톡 걸기'}).click();
      await live.getByText(/테스트 친구 님과 보이스톡이 연결됐는지 확인하세요/).waitFor();
      assert.deepEqual(savedMic,{uid:builtInMic.uid,name:builtInMic.name},'the microphone before the call is recorded');
      defaultMic=blackHole;
      assert.equal(await live.getByRole('button',{name:/내 마이크/}).count(),0,'no restore while the call can still start');
      await live.getByRole('button',{name:'연결·동의 확인, AI 시작'}).click();
      await live.getByRole('list',{name:'실시간 통화 자막'}).getByText('두 분 가능합니다.').waitFor();
      await live.getByRole('button',{name:'통화 종료하기'}).click();
      const restoreMic=live.getByRole('button',{name:'내 마이크(MacBook Pro 마이크)로 되돌리기'});
      await restoreMic.waitFor();
      if(out)await live.screenshot({path:out+'/'+name+'-kakao-restore.png'});
      await restoreMic.click();
      await live.getByText('시스템 기본 입력을 MacBook Pro 마이크(으)로 되돌렸습니다.').waitFor();
      assert.deepEqual(micSets,[builtInMic.uid]);
      assert.equal(await restoreMic.count(),0);
      micSets=[];
      await live.getByRole('button',{name:'카카오톡에서 종료 확인'}).click();
      await live.getByText('통화를 종료했습니다.').waitFor();
      await live.getByRole('button',{name:'새 통화'}).click();
      assert.equal(kakaoDials,beforeKakao+1);
      assert.equal(pilotDials,initialDials);
      await kat.click();
      await live.getByText('API 키 저장됨').waitFor();
      await live.getByRole('button',{name:'저장된 키 확인'}).click();
      await live.getByText('API 키 인증 완료').waitFor();
      await live.getByRole('button',{name:'저장된 키 삭제'}).click();
      await live.getByText('저장된 API 키 없음').waitFor();
      await usb.click();
      assert.equal(await live.getByLabel('받는 사람').inputValue(),'테스트 상대');
      assert.equal(await live.getByLabel('전화번호').inputValue(),'02-0000-0000');
      assert.equal(await live.getByLabel('통화 목적').inputValue(),'두 자리 문의');
      assert.equal(await live.getByRole('button',{name:'확인하고 전화 걸기'}).count(),0);
      assert.equal(pilotDials,initialDials);
      if(out)await live.screenshot({path:out+'/'+name+'-call-usb.png'});
      console.log(name,'independent KAT Cloud, USB phone and local KakaoTalk panels passed');
      const before=pilotDials;
      await live.getByRole('button',{name:'발신 내용 확인'}).click();
      assert.equal(pilotDials,before);
      await live.getByRole('button',{name:'확인하고 전화 걸기'}).click();
      await live.getByRole('button',{name:'연결·동의 확인, AI 시작'}).click();
      await live.getByRole('list',{name:'실시간 통화 자막'}).getByText('두 분 가능합니다.').waitFor();
      await live.getByLabel('AI에만 전달할 추가 지시').fill('창가 자리도요.');
      await live.getByRole('button',{name:'추가 지시 보내기'}).click();
      await live.getByRole('list',{name:'실시간 통화 자막'}).getByText('창가 자리도요.').waitFor();
      await live.getByRole('button',{name:'내가 이어받기'}).click();
      await live.getByRole('button',{name:'내 목소리 연결 확인'}).click();
      await live.getByText(/내가 통화 중/).waitFor();
      await live.getByRole('button',{name:'통화 종료하기'}).click();
      await live.getByRole('button',{name:'전화 앱에서 종료 확인'}).click();
      await live.getByText('통화를 종료했습니다.').waitFor();
      assert.equal(pilotDials,before+1);
      assert.deepEqual(await page.evaluate(()=>(window as any).phoneFixture),{dials:0,normal:0,capture:0,sockets:0});
      console.log(name,'iPhone pilot UI with fake native media passed');
      {
        // Readiness banners before anything is dialed: BlackHole 16ch only, an aggregate default, a silent helper.
        nativeStatus={usb:true,phone:true,loopback:false,active:false,loopbackOther:['BlackHole 16ch'],defaultUsesLoopback:true};
        const check=await browser.newPage({viewport:{width:320,height:680}}),checkErrors:string[]=[];
        check.on('pageerror',error=>checkErrors.push(error.message));
        await check.goto(new URL('?pilot',server.url).toString());
        await check.getByRole('button',{name:'대신 전화',exact:true}).click();
        const panel=check.getByRole('region',{name:'대신 전화',exact:true});
        const katTab=panel.getByRole('button',{name:'KAT Cloud',exact:true});
        await check.waitForFunction(()=>document.querySelector('[aria-pressed="true"]')?.textContent==='KAT Cloud');
        assert.equal(await katTab.getAttribute('aria-pressed'),'true','a Mac without a working USB route opens on KAT');
        await panel.getByRole('button',{name:'USB 연결 전화',exact:true}).click();
        await panel.getByText(/USB가 아니라 Wi‑Fi·Bluetooth/).waitFor();
        await panel.getByText(/이 Mac에는 BlackHole 16ch만 있어/).waitFor();
        await panel.getByText(/묶음\(다중 출력·집합\) 장치/).waitFor();
        assert.equal(await panel.getByText(/macOS 26이 필요합니다/).count(),0);
        const item=panel.getByText(/다른 기기에서 통화에서 이 Mac을 허용/);
        assert.equal(await item.isVisible(),false);
        await panel.getByText('준비 사항').focus();
        await check.keyboard.press('Enter');
        await item.waitFor();
        assert.equal(await panel.getByRole('button',{name:'발신 내용 확인'}).isDisabled(),true);
        assert.equal(await check.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow at 320 px');
        await panel.getByRole('button',{name:'카카오 보이스톡',exact:true}).click();
        await panel.getByText(/이 Mac에는 BlackHole 16ch만 있어/).waitFor();
        assert.equal(await panel.getByText(/손쉬운 사용 권한이 확인되지 않습니다/).count(),0,'an unreadable grant is not reported as missing');
        if(out)await check.screenshot({path:out+'/'+name+'-readiness-16ch.png'});
        // Next open after a Kakao call left BlackHole as the default input: a restore banner, and a missing grant named first.
        kakaoAccessibility=false;
        savedMic={uid:builtInMic.uid,name:builtInMic.name};defaultMic=blackHole;
        await check.goto(new URL('?pilot',server.url).toString());
        await check.getByRole('button',{name:'대신 전화',exact:true}).click();
        await panel.getByText(/시스템 기본 입력이 아직 BlackHole입니다/).waitFor();
        await panel.getByRole('button',{name:'카카오 보이스톡',exact:true}).click();
        await panel.getByText(/손쉬운 사용 권한이 확인되지 않습니다/).waitFor();
        assert.equal(await check.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'restore banner fits at 320 px');
        if(out)await check.screenshot({path:out+'/'+name+'-restore-banner.png'});
        await panel.getByRole('button',{name:'내 마이크(MacBook Pro 마이크)로 되돌리기'}).click();
        await panel.getByText(/되돌렸습니다/).waitFor();
        assert.deepEqual(micSets,[builtInMic.uid]);
        assert.equal(savedMic,undefined);
        micSets=[];kakaoAccessibility=undefined;
        nativeStatus='unresponsive';
        await check.goto(new URL('?pilot',server.url).toString());
        await check.getByRole('button',{name:'대신 전화',exact:true}).click();
        await panel.getByRole('button',{name:'USB 연결 전화',exact:true}).click();
        await panel.getByText(/전화 도우미가 응답하지 않았습니다/).waitFor();
        assert.equal(await panel.getByText(/macOS 26이 필요합니다/).count(),0);
        assert.equal(await check.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.deepEqual(checkErrors,[]);
        nativeStatus=readyStatus;
        await check.close();
        console.log(name,'readiness banners (16ch, aggregate, helper), default tab and setup checklist passed');
      }
      {
        // KAT: an honest in-flight state, then automatic status tracking on a fake clock (3 s, 5 s, 10 s), stopping at a terminal value.
        katKey='fixture-kat-key';katPollMode=true;katPollCalls=0;katStatuses=['QUEUED','IN_PROGRESS','COMPLETED'];
        const kat=await browser.newPage({viewport:{width:320,height:680}}),katErrors:string[]=[];
        kat.on('pageerror',error=>katErrors.push(error.message));
        await kat.clock.install();
        await kat.goto(new URL('?pilot',server.url).toString());
        await kat.getByRole('button',{name:'대신 전화',exact:true}).click();
        const panel=kat.getByRole('region',{name:'대신 전화',exact:true});
        await panel.getByRole('button',{name:'KAT Cloud',exact:true}).click();
        await panel.getByText('API 키 저장됨').waitFor();
        await panel.getByRole('button',{name:'KAT 발신 양식 불러오기'}).click();
        await panel.getByLabel('KAT 받는 번호').fill('02-0000-0000');
        await panel.getByRole('button',{name:'KAT 발신 내용 확인'}).click();
        await panel.getByText(/AI라는 소개와 동의 안내도 그 상담원 설정대로/).waitFor();
        let release:()=>void=()=>{};
        katDialGate=new Promise(resolve=>{release=resolve;});
        await panel.getByRole('button',{name:'확인하고 KAT 전화 걸기'}).click();
        await panel.getByText(/접수 중…/).waitFor();
        assert.equal(await panel.getByText(/발신 접수 결과를 확인할 수 없습니다/).count(),0,'no "unknown" alert while the request is in flight');
        release();katDialGate=undefined;
        await panel.getByText(/발신 요청 접수 · kat-poll/).waitFor();
        await panel.getByText('통화 상태를 자동으로 확인하고 있습니다.').waitFor();
        assert.equal(katPollCalls,0);
        for(const [ms,label] of [[3_000,'발신 대기 중'],[5_000,'통화 중'],[10_000,'통화 종료']] as const){
          await kat.clock.runFor(ms);
          await panel.getByText(new RegExp('kat-poll · '+label+'$')).waitFor();
        }
        assert.equal(katPollCalls,3,'three statuses arrived without a click');
        await kat.clock.runFor(120_000);
        await kat.waitForTimeout(200);
        assert.equal(katPollCalls,3,'tracking stops at a terminal status');
        assert.equal(await panel.getByText('통화 상태를 자동으로 확인하고 있습니다.').count(),0);
        assert.equal(await kat.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        if(out)await kat.screenshot({path:out+'/'+name+'-kat-tracking.png'});
        assert.deepEqual(katErrors,[]);
        await kat.close();
        katPollMode=false;katKey=null;
        console.log(name,'KAT in-flight state, automatic status tracking and disclosure caveat passed');
      }
      await page.goto(new URL('?clone-form',server.url).toString());
      const voice=page.getByRole('group',{name:'내 목소리 등록'});
      const project=voice.getByRole('textbox',{name:'Google Cloud 프로젝트 ID'});
      const submit=voice.getByRole('button',{name:'Google에 보내고 합성 음성 듣기'});
      await project.fill('415104041262');
      await voice.getByRole('button',{name:'내 목소리 녹음',exact:true}).click();
      await voice.getByRole('button',{name:'녹음 끝내기'}).click();
      await voice.getByRole('button',{name:'내 목소리 녹음 완료',exact:true}).waitFor();
      assert.match(await voice.getByRole('status').innerText(),/프로젝트 ID, 동의 문장 녹음/);
      assert.equal(await submit.isDisabled(),true);
      await voice.getByRole('button',{name:'동의 문장 녹음',exact:true}).click();
      await voice.getByRole('button',{name:'녹음 끝내기'}).click();
      await voice.getByRole('button',{name:'동의 문장 녹음 완료',exact:true}).waitFor();
      assert.equal(await submit.isDisabled(),true);
      await voice.getByRole('button',{name:'계정 설정에서 프로젝트 ID 가져오기'}).click();
      await page.waitForFunction(()=>document.querySelector<HTMLInputElement>('fieldset input')?.value==='test-project-123');
      await voice.getByRole('button',{name:'음성 복제 API 확인'}).click();
      await voice.getByText(/음성 복제 API가 응답했습니다/).waitFor();
      await voice.getByRole('button',{name:'내 목소리 녹음 완료',exact:true}).waitFor();
      await voice.getByRole('button',{name:'동의 문장 녹음 완료',exact:true}).waitFor();
      assert.equal(await submit.isEnabled(),true);
      await submit.click();
      await voice.getByRole('alert').getByText('fixture request').waitFor();
      assert.deepEqual(await page.evaluate(()=>(window as any).cloneRequest),{action:'clone.prepare',project:'test-project-123'});
      console.log(name,'synthesis requirements and valid submission passed');
      await page.close();
      console.log(name,'unanswered, unknown dial, missing audio and remote isolation passed');
    }finally{await browser.close();}
  }
}finally{await pilot.shutdown();server.stop(true);}
