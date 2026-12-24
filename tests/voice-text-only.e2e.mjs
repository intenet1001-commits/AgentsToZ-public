// Real dock, panel and media client. Synthetic host/RTC only; no microphone, provider, CLI or cloud.
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {mkdir} from 'node:fs/promises';
import {join,basename} from 'node:path';
const built=await Bun.build({entrypoints:['tests/fixtures/voice/text-only.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"production"'}});
if(!built.success)throw Error(built.logs.join('\n'));
const js=built.outputs.find(o=>o.path.endsWith('.js')),css=built.outputs.find(o=>o.path.endsWith('.css'));
const assets=new Map(built.outputs.map(o=>['/'+basename(o.path),o]));
const remoteCss=(await Bun.file('src/remote-control-portal.css').text()).replace(/^@import[^;]+;/gm,'');
// This Mac's 아젠투지봇 API: one usable bot, one that cannot start, and a first send whose outcome is unknown.
const BOT_ON='bot_'+'a'.repeat(24),BOT_OFF='bot_'+'b'.repeat(24),botCalls=[];
const botApi=async r=>{
 if(r.method==='GET'){botCalls.push({method:'GET'});return Response.json({success:true,bots:[{botId:BOT_ON,name:'리서치봇',enabled:true,launch:{ok:true}},{botId:BOT_OFF,name:'점검봇',enabled:true,launch:{ok:false,reason:'Claude 로그인이 필요합니다.'}},{botId:'bot_'+'c'.repeat(24),name:'꺼둔봇',enabled:false,launch:{ok:true}}]});}
 const body=await r.json();botCalls.push({method:'POST',body});
 return botCalls.filter(c=>c.method==='POST').length===1?Response.json({success:false,error:'봇이 받았는지 확인하지 못했습니다. 같은 내용으로 다시 누르면 같은 요청으로 다시 확인합니다.'},{status:504}):Response.json({success:true,page:{conversation:{id:'conv_fixture'}}});
};
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:r=>{const path=new URL(r.url).pathname;if(path==='/api/control-profile/bots')return botApi(r);return path==='/panel.js'?new Response(js,{headers:{'Content-Type':'text/javascript'}}):path==='/panel.css'?new Response(css,{headers:{'Content-Type':'text/css'}}):path==='/remote-theme.css'?new Response(remoteCss,{headers:{'Content-Type':'text/css'}}):assets.has(path)?new Response(assets.get(path)):new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/panel.css"><div id="root"></div><script type="module" src="/panel.js"></script>',{headers:{'Content-Type':'text/html'}});}});
const shots=process.env.TEXT_ONLY_SHOTS;if(shots)await mkdir(shots,{recursive:true});
const startupOnly=process.argv.includes('--startup-only');
const selectedEngine=process.env.VOICE_TEXT_ONLY_ENGINE;
async function checkHandsAfterRouteChange(context,name){
 const page=await context.newPage();
 try{
  await page.goto(server.url.toString());
  await page.getByTestId('voice-dock-text-start').click();
  const panel=page.getByTestId('voice-panel');
  await panel.getByRole('checkbox').last().check();
  await panel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
  await page.waitForFunction(()=>window.client.snapshot().textOnly&&window.client.snapshot().phase==='review');
  await panel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
  const input=page.getByTestId('voice-dock-type').locator('input');
  const checkRelease=async(text,action)=>{
   await input.fill(text);
   await input.focus();
   await page.keyboard.down('Enter');
   try{
    assert.equal(await page.evaluate(({text,action})=>window.requests.filter(r=>r.action===action&&r.text===text).length,{text,action}),0);
   }finally{await page.keyboard.up('Enter');}
   await page.waitForFunction(({text,action})=>window.requests.some(r=>r.action===action&&r.text===text),{text,action});
  };
  await input.fill('#테스트');
  await page.getByRole('option').filter({hasText:'테스트 프로젝트'}).click();
  assert.match(await input.inputValue(),/#테스트 프로젝트/);
  await checkRelease('에고 라이트 열어','say');
  assert.equal(await page.evaluate(()=>window.requests.find(r=>r.action==='say'&&r.text==='에고 라이트 열어')?.handsOnly),true);
  await page.evaluate(async()=>{
   await window.client.switchPartner({kind:'project',targetId:'project_fixture',agent:'codex'});
   await window.client.stop();
  });
  assert.equal(await page.evaluate(()=>window.client.snapshot().session?.activeTarget?.kind),'workroom');
  await checkRelease('에고라이트 열어','hands');
  console.log(name+' Hands waits for key release after a mention is removed or a Workroom call ends.');
 }finally{await page.close();}
}
async function checkStartup(context,name){
 const observations=[];
 for(const textOnly of [true,false]){
  const page=await context.newPage();
  try{
   await page.goto(server.url.toString()+'?remote=1');
   await page.evaluate(()=>{window.holdStartup=['prepare','microphone','connect','channel'];});
   await page.getByTestId(textOnly?'voice-dock-text-start':'voice-dock-call').click();
   const panel=page.getByTestId('voice-panel');
   const status=panel.locator('.voice-status').first();
   await panel.getByRole('checkbox').last().check();
   await panel.getByRole('button',{name:textOnly?'텍스트로 대화 시작':'마이크 켜고 시작',exact:true}).click();
   const observed=[];
   const waitForGate=stage=>page.waitForFunction(key=>typeof window.releaseStartup?.[key]==='function',stage);
   const release=stage=>page.evaluate(key=>window.releaseStartup[key](),stage);
   const observe=async()=>{
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const statusText=await status.innerText();
    assert.ok(statusText.endsWith(' · 아젠투지'),statusText);
    assert.match(await page.getByTestId('ops-voice-button').getAttribute('aria-label'),/^아젠투지 · /);
    observed.push(statusText.slice(0,-' · 아젠투지'.length));
   };
   await waitForGate('prepare');
   await observe();
   assert.equal(await page.evaluate(()=>window.captureRequests),0);
   await release('prepare');
   if(!textOnly){
    await waitForGate('microphone');
    await observe();
    await release('microphone');
   }
   await waitForGate('connect');
   await observe();
   await release('connect');
   await page.waitForFunction(()=>window.answerApplied===true);
   if(textOnly)assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='state').length),0);
   else await page.waitForFunction(()=>window.client.snapshot().session?.notice==='음성 연결됨');
   assert.equal(await page.evaluate(()=>window.client.snapshot().phase),'preparing','The local data channel is still held');
   await observe();
   const showedHostNotice=(await panel.getByText('음성 연결됨',{exact:true}).count())!==0;
   await release('channel');
   await page.waitForFunction(phase=>window.client.snapshot().phase===phase,textOnly?'review':'listening');
   await observe();
   if(textOnly)await page.waitForFunction(()=>window.client.snapshot().session?.notice==='음성 연결됨');
   assert.equal(await page.evaluate(()=>window.captureRequests),textOnly?0:1);
   assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length),0);
   observations.push({mode:textOnly?'text':'voice',observed,showedHostNotice});
  }finally{await page.close();}
 }
 console.log(`${name} voice startup ${JSON.stringify(observations)}`);
 const host='연결한 기기에서 대화 준비 중…',provider='OpenAI 대화 연결을 기다리는 중…';
 assert.deepEqual(observations,[
  {mode:'text',observed:[host,provider,provider,'텍스트로만 · 대화 연결됨'],showedHostNotice:false},
  {mode:'voice',observed:[host,'마이크 연결을 기다리는 중…',provider,provider,'● 마이크 켜짐'],showedHostNotice:false},
 ]);
}
async function checkKakaoReview(context,name){
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(5000);
 try{
  await page.goto(server.url.toString()+'?idle-layout=1&kakao-fixture=1');
  const box=page.getByTestId('voice-dock-type').locator('input');
  const card=page.getByTestId('hands-kakao');
  const recipient=card.getByRole('textbox',{name:'받는 사람'}),message=card.getByRole('textbox',{name:'내용'});
  const recipientSelected=()=>recipient.evaluate(e=>document.activeElement===e&&e.selectionStart===0&&e.selectionEnd===e.value.length);
  const confirm=card.getByRole('button',{name:'카카오톡 전송',exact:true});
  const calls=()=>page.evaluate(()=>window.requests.filter(r=>['hands','say','caption','submit'].includes(r.action)).map(r=>[r.action,r.text]));
  const expected=[];
  const failed='카톡에서 가림에게 “테스트”라고 보내',draft='가람에게 카톡보내 테스트라고';
  for(const action of ['hands','say']){
   if(action==='say'){
    assert.equal(await page.evaluate(()=>window.requests.filter(r=>['prepare','connect'].includes(r.action)).length),0);
    await page.getByTestId('voice-dock-call').click();
    const panel=page.getByTestId('voice-panel');
    await panel.getByRole('checkbox').last().check();
    await panel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
    await page.waitForFunction(()=>window.client.snapshot().textOnly&&window.client.snapshot().phase==='review');
    await panel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
    await page.evaluate(()=>window.client.setCaptionMode('bilingual'));
   }
   await box.fill(failed);
   const send=page.getByTestId('voice-dock-type').getByRole('button',{name:'입력한 글 보내기',exact:true});
   await send.hover();
   assert.equal(await send.getAttribute('aria-keyshortcuts'),'Enter');
   for(const field of [box,send])assert.equal(await field.evaluate(e=>e.closest('[title]')===null),true);
   await box.press('Enter');
   expected.push([action,failed]);
   await card.waitFor();
   assert.equal(await card.locator('[title]').count(),0);
   assert.equal(await recipient.inputValue(),'가림');
   assert.equal(await recipientSelected(),true);
   assert.equal(await message.inputValue(),'테스트');
   await recipient.fill('');
   assert.equal(await confirm.isDisabled(),true);
   await recipient.fill('가람');await recipient.press('Enter');
   assert.equal(await message.evaluate(e=>document.activeElement===e),true);
   assert.equal(await message.inputValue(),'테스트');
   await message.press('Enter');
   assert.deepEqual(await calls(),expected,'Editing a recipient or pressing Enter must not send, translate or relay');
   await confirm.click();
   expected.push([action,'카톡에서 가람에게 "테스트"라고 보내']);
   await page.getByTestId(action==='say'?'voice-dock-captions':'hands-notice').filter({hasText:'모의 채팅방 「가람」'}).waitFor();
   assert.deepEqual(await calls(),expected,'Only the explicit button sends one corrected command');
   if(action==='say')await page.getByTestId('voice-dock-fullscreen-open').click();
   await box.fill(draft);await box.press('Enter');
   expected.push([action,draft]);
   await card.waitFor();
   assert.equal(await recipient.inputValue(),'가람');
   assert.equal(await message.inputValue(),'테스트');
   assert.equal(await recipientSelected(),true);
   if(action==='say'){
    await page.getByTestId('voice-dock-fullscreen-captions').filter({hasText:'아직 보내지 않았습니다.'}).waitFor();
    assert.equal(await page.evaluate(()=>window.client.snapshot().captions.every(line=>line.state==='original'&&line.translation===null)),true);
    await recipient.press('Escape');
   }else await card.getByRole('button',{name:'취소',exact:true}).click();
   await box.waitFor();
   assert.equal(await box.inputValue(),'');
   assert.deepEqual(await calls(),expected,'Cancel drops the local review without a transport request');
  }
  assert.equal(await page.evaluate(()=>window.captureRequests),0);
  await page.evaluate(()=>window.client.stop());
  assert.deepEqual(errors,[]);
  console.log(name+' mock KakaoTalk standby and active correction, explicit confirmation, focus and cancellation passed');
 }finally{await page.close();}
}
async function checkStandbyStop(context,name){
 const page=await context.newPage(),errors=[],expected=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.setDefaultTimeout(5000);
 try{
  await page.goto(server.url.toString()+'?idle-layout=1');
  await page.evaluate(()=>{window.deferStandbyHands=true;});
  const box=page.getByTestId('voice-dock-type').locator('input');
  const stop=page.getByTestId('hands-stop'),pending=page.getByTestId('hands-pending');
  const notice=page.getByTestId('hands-notice'),card=page.getByTestId('hands-kakao');
  const sendStop=async()=>{
   assert.equal(await stop.getAttribute('aria-keyshortcuts'),'Escape');
   assert.equal(await stop.evaluate(e=>e.closest('[title]')===null),true);
   await stop.click();
   await page.waitForFunction(()=>!!window.releaseHandsStop);
   expected.push('핸즈 멈춰');
  };
  const begin=async text=>{
   await box.fill(text);await box.press('Enter');
   await pending.waitFor();
   expected.push(text);
   await sendStop();
  };
  const ack=()=>page.evaluate(()=>window.releaseHandsStop({handsNotice:'핸즈 · 중단을 요청했습니다.'}));
  const finish=reply=>page.evaluate(result=>window.releaseHandsCommand(result),reply);
  for(const stopFirst of [false,true]){
   for(const handsNotice of ['핸즈 · 전송을 확인했습니다.','핸즈 · 전송 여부를 확인하지 못했습니다.']){
    await begin('카톡에서 가람에게 “테스트”라고 보내');
    if(stopFirst){
     await ack();
     await notice.filter({hasText:'중단을 요청'}).waitFor();
     await finish({handsNotice});
    }else{
     await finish({handsNotice});
     await notice.filter({hasText:handsNotice}).waitFor();
     assert.equal(await box.isDisabled(),true,'The delayed stop must drain before another input');
     await ack();
    }
    await pending.waitFor({state:'detached'});
    assert.equal(await notice.innerText(),handsNotice,'Only the original command reports the outcome');
    assert.equal(await card.count(),0);
   }
  }
  await begin('계산기 열어서 7 눌러 줘');
  await ack();
  await notice.filter({hasText:'중단을 요청'}).waitFor();
  await finish(null);
  await pending.waitFor({state:'detached'});
  assert.match(await notice.innerText(),/실행 결과를 확인하지 못했습니다/);
  for(const retry of [false,true]){
   await begin('가람에게 카톡보내 테스트라고');
   await page.evaluate(()=>window.releaseHandsStop(null));
   await notice.filter({hasText:'중단 여부'}).waitFor();
   assert.equal(await stop.isEnabled(),true);
   if(retry)await sendStop();
   await finish({handsNotice:'핸즈 · 받는 사람과 내용을 확인하세요.',handsKakao:'review'});
   if(retry)await ack();
   await pending.waitFor({state:'detached'});
   assert.equal(await card.count(),0,'A failed stop or retry must never restore a canceled review');
   assert.match(await notice.innerText(),/보내지 않았습니다/);
  }
  assert.deepEqual(await page.evaluate(()=>window.requests.filter(r=>['hands','say','prepare','connect','caption','submit'].includes(r.action)).map(r=>r.text)),expected);
  assert.deepEqual(errors,[]);
  console.log(name+' mock standby Hands stop preserved original outcomes in both orders and suppressed canceled drafts');
 }finally{await page.close();}
}
async function phoneDockGeometry(page,{idle=false}={}){
 const g=await page.getByTestId('voice-dock').evaluate(dock=>{
  const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
  return {dock:rect(dock),main:rect(dock.querySelector('.az-voice-dock__main')),form:rect(dock.querySelector('form')),call:rect(dock.querySelector('[data-testid="voice-dock-call"]')),settings:rect(dock.querySelector('[data-testid="voice-dock-settings"]')),controls:[...dock.querySelectorAll('.az-voice-dock__main button')].map(rect),input:rect(dock.querySelector('form input')),nav:rect(document.querySelector('nav.workspace-navigation')),viewport:innerWidth,viewportHeight:innerHeight};
 });
 assert.ok(g.dock.left>=0&&g.dock.right<=g.viewport,JSON.stringify(g));
 assert.ok(Math.abs(g.main.left-g.form.left)<=1&&Math.abs(g.main.right-g.form.right)<=1,`Call header and composer must align: ${JSON.stringify(g)}`);
 assert.ok(Math.abs(g.call.top+g.call.height/2-g.settings.top-g.settings.height/2)<=1,`Settings must stay beside the call: ${JSON.stringify(g)}`);
 const sideRail = g.nav.left===0 && g.nav.top===0 && g.nav.bottom===g.viewportHeight;
 if(sideRail)assert.ok(g.dock.left>=g.nav.right+3,`Dock must clear the side navigation: ${JSON.stringify(g)}`);
 else assert.ok(g.dock.bottom<=g.nav.top-3,`Dock must clear the bottom navigation: ${JSON.stringify(g)}`);
 assert.ok(g.input.width>=60&&g.input.left>=g.form.left&&g.input.right<=g.form.right,`Composer must remain usable: ${JSON.stringify(g)}`);
 for(let i=0;i<g.controls.length;i++)for(let j=i+1;j<g.controls.length;j++){
  const a=g.controls[i],b=g.controls[j];assert.ok(Math.min(a.right,b.right)-Math.max(a.left,b.left)<=1||Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)<=1,`Call controls overlap: ${JSON.stringify(g)}`);
 }
 if(idle)assert.ok(g.dock.height<=132,`Idle caller must not grow into a tall wrapped panel: ${JSON.stringify(g)}`);
 // ⚙ ends the row whether or not 「텍스트로만」 is beside the call (text mode drops it): no empty column after it.
 if(idle)assert.ok(Math.abs(g.settings.right-g.main.right)<=1,`Settings must end the idle row: ${JSON.stringify(g)}`);
}
try{
 for(const [name,engine] of Object.entries({chromium,webkit})){
  if(selectedEngine&&name!==selectedEngine)continue;
  const browser=await engine.launch();try{
   for(const width of startupOnly?[390]:[1280,390,320]){
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
    try{
     await context.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort());
     await context.addInitScript(()=>{
      const layout=new URLSearchParams(location.search).has('idle-layout');
      localStorage.setItem('agentstoz-voice-dock-folded',layout?'0':'1');
      localStorage.setItem('portmanager-lang',layout?new URLSearchParams(location.search).get('lang')??'ko':'ko');
      if(layout)localStorage.setItem('portmanager-voice-preferences',JSON.stringify({interactionMode:'text'}));else localStorage.removeItem('portmanager-voice-preferences');
      window.audioPlays=0;HTMLMediaElement.prototype.play=function(){window.audioPlays++;return Promise.reject(Error('Audio must remain silent'));};
     });
     if(width===390)await checkStartup(context,name);
     if(startupOnly)continue;
     if(width===1280){
       await checkHandsAfterRouteChange(context,name);
       await checkStandbyStop(context,name);
       await checkKakaoReview(context,name);
       const direct=await context.newPage();
       try{
         await direct.goto(server.url.toString()+'?idle-layout=1');
         const box=direct.getByTestId('voice-dock-type').locator('input');
         await box.waitFor();
         const ready=direct.getByTestId('voice-dock-status').filter({hasText:'대기 중 · AI 연결 꺼짐'});
         await ready.waitFor();
         assert.equal(await direct.getByTestId('hands-pending').count(),0);
         assert.deepEqual(await direct.evaluate(()=>window.requests.filter(r=>['hands','prepare','say','connect'].includes(r.action))),[]);
         const commands=['점프투데스크탑 열어','Sample Reader에서 “Wrap” 체크박스 체크해 줘','Sample Reader 앱을 열고 “Option” 드롭다운에서 “Beta” 골라 줘','계산기 열어서 7 눌러 줘','사전 열어서 검색창에 “오늘  일정” 입력해 줘','카톡 켜줘','아젠투지, 사파리 띄워줘','Sample Reader에서 Next 버튼 눌러 줘',
           '계산기에서 7 눌러','계산기에서 7 버튼 눌러 줘','Hands, open ego lite browser','핸즈,브라우저열어','핸즈,에고라이트열어','브라우저열어','에고라이트열어','메모장 열어','메모장 앱을 열어 주세요.','카톡열어','카톡열어서 cs에게 메시지보내','사파리열어','Open Visual Studio Code',
           '파인더 검색창에 사진 입력해','메모장에 “오늘  할 일”이라고 써 줘','Type “Jane Doe” into the Full Name field in My App','에고라이트 열어','사진 윈도우열린거 다 닫아'];
         for(const command of commands){
           await box.fill(command);
           await direct.getByTestId('voice-dock-status').filter({hasText:'핸즈 ·'}).waitFor({timeout:3000});
           if(['에고라이트 열어','점프투데스크탑 열어','사전 열어서 검색창에 “오늘  일정” 입력해 줘','사진 윈도우열린거 다 닫아','계산기에서 7 버튼 눌러 줘'].includes(command)){
             const submitTarget=command==='점프투데스크탑 열어'?
               direct.getByRole('button',{name:'입력한 글 보내기',exact:true}):box;
             await submitTarget.focus();
             await direct.keyboard.down('Enter');
             try{
               assert.equal(await direct.evaluate(text=>window.requests.filter(r=>r.action==='hands'&&r.text===text).length,command),0,
                 'the held Enter key must not start a Hands action');
               await direct.keyboard.down('Enter');
             }finally{
               await direct.keyboard.up('Enter');
             }
           }else await box.press('Enter');
           await direct.waitForFunction(text=>window.requests.some(r=>r.action==='hands'&&r.text===text),command);
           await direct.getByTestId('hands-pending').waitFor({state:'detached',timeout:3000});
         }
         assert.deepEqual(await direct.evaluate(()=>window.requests.filter(r=>['hands','prepare','say','connect'].includes(r.action)).map(r=>[r.action,r.text])),commands.map(text=>['hands',text]));
         await box.fill('크롬열어');
         await box.focus();
         await direct.keyboard.down('Enter');
         try{await box.fill('앱스토어 열어');}finally{await direct.keyboard.up('Enter');}
         assert.equal(await direct.evaluate(()=>window.requests.filter(r=>r.action==='hands').length),commands.length,
           'editing the draft while Enter is held cancels that launch');
         assert.equal(await direct.evaluate(()=>window.captureRequests),0);
         await box.fill('카톡열어서 cs-assistant에 테스트 라고 보내');
         assert.equal(await direct.getByTestId('voice-dock-status').innerText(),'핸즈 · 카카오톡 전송');
         await box.fill('3호 사파리 앱 켜 줘');
         await ready.waitFor({timeout:3000});
         await direct.evaluate(()=>{window.holdHands=true;});
         await box.fill('핸즈, 계산기에서 8 버튼 눌러 줘');
         await box.press('Enter');
         const pending=direct.getByTestId('hands-pending');
         await pending.waitFor({timeout:3000});
         assert.equal(await pending.innerText(),'핸즈 실행 중');
         await direct.getByTestId('hands-stop').click({timeout:3000});
         await direct.getByTestId('hands-notice').filter({hasText:'중단'}).waitFor({timeout:3000});
         await pending.waitFor({state:'detached',timeout:3000});
         assert.equal(await direct.evaluate(()=>window.requests.filter(r=>r.action==='hands'&&r.text==='핸즈 멈춰').length),1);
         await direct.evaluate(()=>{window.delayStop=true;});
         await box.fill('시계 켜줘');
         await box.press('Enter');
         await pending.waitFor({timeout:3000});
         await direct.keyboard.press('Escape');
         await direct.waitForFunction(()=>typeof window.releaseStop==='function');
         await direct.keyboard.press('Escape');
         assert.equal(await box.isDisabled(),true);
         await direct.evaluate(()=>window.releaseStop());
         await pending.waitFor({state:'detached',timeout:3000});
         assert.equal(await direct.evaluate(()=>window.requests.filter(r=>r.action==='hands'&&r.text==='핸즈 멈춰').length),2);
         assert.equal(await direct.evaluate(()=>window.requests.filter(r=>['prepare','say','connect'].includes(r.action)).length),0);
         await direct.evaluate(()=>{
           window.deny=false;
           localStorage.setItem('portmanager-voice-preferences',JSON.stringify({interactionMode:'text',consent:{openai:true}}));
         });
         await direct.getByTestId('voice-dock-voice-start').click();
         await direct.waitForFunction(()=>window.client.snapshot().microphone===true);
         const off=direct.getByRole('button',{name:'음성 끄기',exact:true});
         await off.click();
         await ready.waitFor();
         assert.equal(await direct.evaluate(()=>window.requests.filter(r=>r.action==='stop').length),1);
         assert.equal(await direct.evaluate(()=>window.trackStops),1);
         console.log(name+' idle Hands text bypassed audio and Realtime. Stop interrupted a pending call.');
       }finally{await direct.close();}
     }
     const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
     if(width<600){
      const idle=await context.newPage();
      try{
       for(const lang of ['ko','en','de']){
        await idle.goto(server.url.toString()+`?remote=1&idle-layout=1&lang=${lang}`);await idle.getByTestId('voice-dock-type').waitFor();
        // Text is the saved mode here: 「아젠투지 호출」 starts text, so no second 「텍스트로만」 beside it (phone audit 2026-11-08).
        assert.equal(await idle.getByTestId('voice-dock-text-start').count(),0,'text mode draws no second text start');
        await idle.locator('nav.workspace-navigation').waitFor();await idle.waitForFunction(()=>[...document.styleSheets].some(s=>s.href?.endsWith('/remote-theme.css')));
        await phoneDockGeometry(idle,{idle:true});
        if(shots)await idle.screenshot({path:join(shots,`${name}-${width}-${lang}-idle.png`)});
       }
       if(width===390){await idle.setViewportSize({width:844,height:390});await idle.goto(server.url.toString()+'?remote=1&idle-layout=1');await idle.getByTestId('voice-dock-type').waitFor();await phoneDockGeometry(idle,{idle:true});}
      }finally{await idle.close();}
     }
     if(width===320){
      const live=await context.newPage();
      try{
       await live.goto(server.url.toString()+'?remote=1&live=1&keep-live-dock=1');
       const devices=live.getByTestId('voice-dock-live-device');
       const call=live.getByTestId('voice-dock-call');
       const chat=live.getByTestId('voice-dock-text-start');
       const work=live.getByTestId('voice-dock-live-work');
       await devices.waitFor();
       assert.ok((await work.boundingBox()).height>=44);
       assert.ok((await devices.boundingBox()).height>=44);
       assert.equal(await live.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
       assert.equal(await devices.locator('option[value=offline]').evaluate(option=>option.disabled),true);
       assert.match(await call.innerText(),/아젠투지 라이브.*아젠투지 1호/s);
       await devices.selectOption('three');
       await live.getByTestId('voice-dock-status').filter({hasText:'아젠투지 3호'}).waitFor();
       await work.click();
       assert.equal(await live.evaluate(()=>window.workHost),'three');
       assert.equal(await live.evaluate(()=>window.captureRequests),0);
       await chat.click();
       const livePanel=live.getByTestId('voice-panel');
       await livePanel.getByRole('checkbox').last().check();
       await livePanel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
       await live.waitForFunction(()=>window.client.snapshot().textOnly&&window.client.snapshot().phase==='review');
       assert.deepEqual(await live.evaluate(()=>window.deviceRequests.filter(r=>r.action==='prepare').map(r=>r.device)),['three']);
       assert.equal(await live.evaluate(()=>window.captureRequests),0);
       assert.equal(await live.evaluate(()=>window.audioPlays),0);
       assert.equal(await devices.count(),0);
       await livePanel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
       await live.evaluate(()=>{window.workHost=null;});
       await live.getByTestId('voice-dock-settings').click();
       await work.click();
       assert.equal(await live.evaluate(()=>window.workHost),'three');
       assert.equal(await live.evaluate(()=>window.client.snapshot().phase),'review');
       await live.evaluate(()=>window.client.stop());
       await devices.waitFor();
       await live.evaluate(()=>{
        window.holdCapabilities=true;window.firstConnectionFeedbackMs=null;
        const status=document.querySelector('[data-testid="voice-dock-status"]');
        const button=document.querySelector('[data-testid="voice-dock-text-start"]');
        let clicked=null;
        button.addEventListener('click',()=>{clicked=performance.now();},{capture:true,once:true});
        const observe=new MutationObserver(()=>{
         if(clicked===null||!status.textContent.includes('설정 확인 중'))return;
         observe.disconnect();
         requestAnimationFrame(()=>requestAnimationFrame(()=>{window.firstConnectionFeedbackMs=performance.now()-clicked;}));
        });
        observe.observe(status,{subtree:true,childList:true,characterData:true});
       });
       await chat.click();
       await live.waitForFunction(()=>typeof window.releaseCapabilities==='function');
       const connectionCheck=live.getByTestId('voice-dock-status').filter({hasText:'아젠투지 3호 · 설정 확인 중'});
       await connectionCheck.waitFor({timeout:1500});
       await live.waitForFunction(()=>Number.isFinite(window.firstConnectionFeedbackMs));
       const firstConnectionFeedbackMs=await live.evaluate(()=>window.firstConnectionFeedbackMs);
       assert.deepEqual(await live.evaluate(()=>window.deviceRequests.filter(r=>r.action==='prepare').map(r=>r.device)),['three'],'Feedback precedes admission while capability recovery is gated');
       assert.equal(await devices.isDisabled(),true);
       await live.evaluate(()=>window.selectDevice('one'));
       const newHostStatus=live.getByTestId('voice-dock-status').filter({hasText:'아젠투지 1호'});
       await newHostStatus.waitFor();
       assert.doesNotMatch(await newHostStatus.innerText(),/설정 확인 중/);
       await live.evaluate(()=>window.releaseCapabilities());
       await livePanel.waitFor({state:'hidden'});
       await live.waitForFunction(()=>document.querySelector('[data-testid="voice-dock-text-start"]')?.disabled===false);
       assert.deepEqual(await live.evaluate(()=>window.deviceRequests.filter(r=>r.action==='prepare').map(r=>r.device)),['three'],'A delayed old-host check cannot start it after a target switch');
       console.log(`${name}: held connection check acknowledged in ${firstConnectionFeedbackMs.toFixed(1)}ms before host capability release`);
       await call.click();
       await livePanel.getByRole('checkbox').last().check();
       await livePanel.getByRole('button',{name:'마이크 켜고 시작',exact:true}).click();
       await live.waitForFunction(()=>window.client.snapshot().phase==='listening');
       assert.deepEqual(await live.evaluate(()=>window.deviceRequests.filter(r=>r.action==='prepare').map(r=>r.device)),['three','one']);
       assert.equal(await live.evaluate(()=>window.captureRequests),1);
       await livePanel.getByRole('button',{name:'음성 창 내리기',exact:true}).click();
       await phoneDockGeometry(live);
       await live.evaluate(()=>window.client.stop());
       console.log(`${name} mobile live device selection, chat, voice, and stale connection passed`);
      }finally{await live.close();}
     }
     await page.goto(server.url.toString()+(width<600?'?remote=1':''));await page.evaluate(()=>window.deny=true);
     assert.equal(await page.getByTestId('voice-dock-text-start').count(),1,'voice mode keeps 「텍스트로만」 beside the call');
     await page.getByTestId('voice-dock-text-start').click();
     const panel=page.getByTestId('voice-panel');await panel.waitFor();
     assert.equal(await page.evaluate(()=>window.captureRequests),0,'Text start never asks for microphone permission');
     await panel.getByRole('checkbox').last().check();await panel.getByRole('button',{name:'텍스트로 대화 시작',exact:true}).click();
     await page.waitForFunction(()=>window.client.snapshot().textOnly&&window.client.snapshot().phase==='review');
     assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('portmanager-voice-preferences')).consent?.openai===true),false,'Text consent never grants voice consent');
     await panel.getByRole('button',{name:'대화 창 내리기',exact:true}).click();
     const dockSettings=page.getByTestId('voice-dock-settings'),settingsMenu=page.getByTestId('voice-dock-menu');
     await dockSettings.click();await settingsMenu.waitFor({state:'visible'});
     const input=page.getByRole('textbox',{name:'아젠투지에게 입력',exact:true});await input.fill('조용히 입력하는 요청');
     await input.dispatchEvent('compositionstart');await page.getByTestId('voice-dock-type').evaluate(form=>form.requestSubmit());
     assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length),0,'IME confirmation is not submission');
     assert.equal(await settingsMenu.isVisible(),true,'Composing does not close settings');
     await input.dispatchEvent('compositionend');await page.getByTestId('voice-dock-type').evaluate(form=>{form.requestSubmit();form.requestSubmit();});
     await page.waitForFunction(()=>window.requests.filter(r=>r.action==='say').length===1);assert.equal(await input.inputValue(),'');
     assert.equal(await settingsMenu.isVisible(),false,'A submitted message brings the conversation back into view');
     await page.evaluate(()=>{window.client.setCaptionMode('off');window.emit({type:'response.output_audio_transcript.done',item_id:'silent-answer',transcript:'소리 없이 글로 답했습니다.'});window.peer.ontrack({streams:[new MediaStream()]});});
     await page.getByTestId('voice-dock-captions').getByText('소리 없이 글로 답했습니다.').waitFor();
     assert.equal(await page.getByTestId('voice-dock-mic').count(),0);assert.equal(await page.getByTestId('voice-dock-speaker').count(),0);
     assert.equal(await page.evaluate(()=>window.captureRequests),0);assert.equal(await page.evaluate(()=>window.audioPlays),0);
     await input.fill('전체 화면에 유지할 초안');await page.getByTestId('voice-dock-fullscreen-open').click();
     const full=page.getByTestId('voice-dock-fullscreen');assert.equal(await full.getByRole('textbox',{name:'아젠투지에게 입력',exact:true}).inputValue(),'전체 화면에 유지할 초안');
     await full.getByRole('textbox',{name:'아젠투지에게 입력',exact:true}).press('Enter');await page.waitForFunction(()=>window.requests.filter(r=>r.action==='say').length===2);
     await page.getByTestId('voice-dock-fullscreen-close').click();
     await input.fill('@다른');await page.getByRole('option').filter({hasText:'다른 프로젝트'}).waitFor();
     await page.evaluate(()=>{window.holdProjectQuery='테스트';});
     await input.fill('이 프로젝트에 요청 @테스트');
     await page.waitForFunction(()=>typeof window.releaseProjectQuery==='function');
     await input.press('Enter');
     assert.equal(await page.getByTestId('voice-dock-route').count(),0,'Enter must never choose a previous project while the new search waits');
     assert.equal(await input.inputValue(),'이 프로젝트에 요청 @테스트');
     await page.getByTestId('voice-dock-error').filter({hasText:'호출 대상 검색 중'}).waitFor();
     await page.getByTestId('voice-dock-type').evaluate(form=>form.requestSubmit());
     assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length),2,'Neither Enter nor submit passes an unfinished call to OPS');
     await page.evaluate(()=>window.releaseProjectQuery());
     await page.getByRole('option').filter({hasText:'테스트 프로젝트'}).waitFor();
     await page.keyboard.down('Enter');
     await page.getByTestId('voice-dock-route').filter({hasText:'테스트 프로젝트'}).waitFor();
     await page.keyboard.down('Enter');
     await page.keyboard.up('Enter');
     assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length),2,'Selecting the correct project or holding Enter only prepares the draft');
     await page.getByTestId('voice-dock-type').locator('input').fill('이 프로젝트에 요청');
     if(width<600)await phoneDockGeometry(page);
     await page.getByRole('button',{name:'입력한 글 보내기',exact:true}).click();
     await page.waitForFunction(()=>window.requests.filter(r=>r.action==='say').length===3);
     assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').at(-1).route),'project_fixture');
     if(width>=600){
      // `@봇이름` on this Mac: a bot joins the @ menu; the message goes to it as a new conversation, never to the voice AI.
      botCalls.length=0;const says=await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length);
      const box=page.getByTestId('voice-dock-type').locator('input');await box.fill('@봇');
      await page.getByTestId('voice-dock-bot-option').filter({hasText:'리서치봇'}).waitFor();
      assert.equal(await page.getByTestId('voice-dock-bot-option').filter({hasText:'점검봇'}).isDisabled(),true,'A bot that cannot start is shown but not chosen');
      assert.equal(await page.getByTestId('voice-dock-bot-option').filter({hasText:'꺼둔봇'}).count(),0,'A bot that is off is not offered');
      await box.press('Enter');await page.getByTestId('voice-dock-bot-route').waitFor();
      assert.equal(await box.inputValue(),'','Choosing the bot takes its @name out of the words');
      await box.fill('이 자료를 정리해 줘');await page.getByRole('button',{name:'입력한 글 보내기',exact:true}).click();
      await page.getByTestId('voice-dock-error').filter({hasText:'같은 요청으로 다시 확인합니다'}).waitFor();
      assert.equal(await box.inputValue(),'이 자료를 정리해 줘','An unknown outcome keeps the words');
      await page.getByTestId('voice-dock-bot-route').waitFor();
      await page.getByRole('button',{name:'입력한 글 보내기',exact:true}).click();await page.getByTestId('voice-dock-bot-receipt').waitFor();
      const sends=botCalls.filter(c=>c.method==='POST').map(c=>c.body);
      assert.equal(sends.length,2);assert.equal(sends[0].action,'send');assert.equal(sends[0].bot.botId,BOT_ON);assert.equal(sends[0].bot.text,'이 자료를 정리해 줘');
      assert.equal(sends[1].bot.requestId,sends[0].bot.requestId,'Pressing again asks about the same request instead of a second job');
      assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='say').length),says,'A bot message never reaches the voice AI');
      assert.equal(await box.inputValue(),'');assert.equal(await page.getByTestId('voice-dock-bot-route').count(),0);
      const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByTestId('voice-dock-bot-open').click()]);
      assert.match(popup.url(),new RegExp(`\\?agentstoz-rooms=1&room=${BOT_ON}$`));await popup.close();
     }else{
      botCalls.length=0;const box=page.getByTestId('voice-dock-type').locator('input');await box.fill('@봇');await page.waitForTimeout(400);
      assert.equal(await page.getByTestId('voice-dock-bot-option').count(),0,'A phone has no bot API of its own');
      assert.equal(botCalls.length,0,'The phone surface never reads this Mac bot API');await box.fill('');
     }
     const geometry=await page.getByTestId('voice-dock').evaluate(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth};});
     assert.ok(geometry.left>=-1&&geometry.right<=geometry.width+1,JSON.stringify(geometry));
     if(width<600)await phoneDockGeometry(page);
     if(shots)await page.screenshot({path:join(shots,`${name}-${width}-text-only.png`),fullPage:true});
     const id=await page.evaluate(()=>window.client.snapshot().session.id);
     await page.evaluate(()=>window.bothProviders=true);await page.getByTestId('voice-dock-settings').click();await page.getByTestId('voice-dock-provider').selectOption('gemini');await page.getByRole('combobox',{name:'대화 방식',exact:true}).selectOption('voice');
     await panel.waitFor();assert.equal(await page.evaluate(()=>window.captureRequests),0,'Switching mode waits for separate voice consent');
     assert.equal(await panel.getByText('마이크 음성과 필요한 대화 문맥을', {exact:false}).locator('input').isChecked(),false,'Text consent never appears checked as voice consent during the mode transition');
     await panel.getByText('마이크 음성과 필요한 대화 문맥을', {exact:false}).locator('input').check();
     await panel.getByRole('button',{name:'음성으로 전환',exact:true}).click();
     await page.waitForFunction(()=>window.captureRequests===1&&window.client.snapshot().textOnly);
     assert.equal(await page.evaluate(()=>window.client.snapshot().session.id),id,'Microphone refusal keeps the existing text conversation');
     assert.equal(await page.evaluate(()=>window.audioPlays),0);assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='prepare').length),1);
     assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('portmanager-voice-preferences')).consent.openai),true,'Consent belongs to the active OpenAI session despite the next-provider picker');
     assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('portmanager-voice-preferences')).consent.gemini),undefined);
     assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('portmanager-voice-preferences')).interactionMode),'text','Denied microphone leaves the working text mode selected');
     assert.deepEqual(errors,[]);await page.evaluate(()=>window.client.stop());
     console.log(`${name} ${width}: text start, consent separation, IME, replies, @ route, @ bot and denied microphone passed`);
    }finally{await context.close();}
   }
  }finally{await browser.close();}
 }
}finally{await server.stop(true);}
