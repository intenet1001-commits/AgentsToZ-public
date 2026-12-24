import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
const built=await Bun.build({entrypoints:['tests/fixtures/voice/popout.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"production"'}});
if(!built.success)throw Error(built.logs.join('\n'));
const js=built.outputs.find(f=>f.path.endsWith('.js')),css=built.outputs.find(f=>f.path.endsWith('.css'));
const reviewStyles=(await postcss([tailwindcss({content:['src/ControlProfilePanel.tsx','src/ControlProfileSections.tsx']})]).process('@tailwind utilities',{from:undefined})).css;
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:r=>{const p=new URL(r.url).pathname;return p==='/app.js'?new Response(js,{headers:{'Content-Type':'text/javascript'}}):p==='/app.css'?new Response(css,{headers:{'Content-Type':'text/css'}}):p==='/review-layer.css'?new Response(reviewStyles,{headers:{'Content-Type':'text/css'}}):new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;--bg:#0a0a0b;--surface:#18181b;--ink:#fafafa;--line:#3f3f46}</style><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>',{headers:{'Content-Type':'text/html'}});}});
mkdirSync('.agentstoz/maintainer/rebuild-20261014/voice-ui',{recursive:true});
async function checkOpsMemoryReview(browser,name){
 let voiceAction;
 for(const primary of [false,true]){
  const page=await browser.newPage({viewport:{width:280,height:700}});
  try{
   await page.goto(server.url+`?ops-review=1${primary?'&primary=1':''}`);
   if(primary){
    await page.waitForFunction(()=>window.creations===1);
    await page.evaluate(()=>window.closeVoiceWindow());
    await page.getByTestId('voice-dock-reopen').waitFor();
    await page.evaluate(action=>window.nativeEvent('voice-dock:action',{...action,key:'candidate-fixture'}),voiceAction);
    assert.equal(await page.evaluate(()=>window.opsMemoryReviewOpens),0,'the main listener rejects a candidate payload');
    await page.evaluate(action=>window.nativeEvent('voice-dock:action',action),voiceAction);
    assert.equal(await page.evaluate(()=>window.opsMemoryReviewOpens),1,'the voice command reaches main navigation');
   }
   await page.getByTestId('dock-unsaved-save-all').click();
   const card=page.getByTestId('dock-save-run');
   await card.getByText('기억 저장 확인 필요',{exact:true}).waitFor();
   const ops=card.getByRole('listitem').filter({hasText:'AgentsToZ-OPS'});
   const ordinary=card.getByRole('listitem').filter({hasText:'Regular'});
   assert.match(await ops.innerText(),/검토 필요.*후보를 만들기 전에 중단됐습니다/);
   assert.doesNotMatch(await ops.innerText(),/예상하지 못한|확인·해결|진단/);
   assert.equal(await ops.getByTestId('memory-save-recovery').count(),0);
   const review=ops.getByRole('button',{name:'운영 기억 후보 보기',exact:true});
   await review.scrollIntoViewIfNeeded();
   const box=await review.boundingBox();
   assert.ok(box&&box.x>=0&&box.x+box.width<=280,'review button fits the narrow window');
   if(process.env.ATZ_OPS_REVIEW_SHOTS)await page.screenshot({path:`${process.env.ATZ_OPS_REVIEW_SHOTS}/ops-review-${name}-${primary?'floating':'dock'}.png`});
   await review.click();
   if(primary){
    assert.equal(await page.evaluate(()=>window.opsMemoryReviewOpens),2,'the floating notice reaches main locally');
   }else{
    const events=await page.evaluate(()=>window.nativeCalls.filter(call=>call.command==='voice_dock_action'));
    assert.deepEqual(events,[{command:'voice_dock_action',args:{kind:'ops-memory-review',key:null}}]);
    voiceAction=events[0].args;
   }
   await ordinary.getByRole('button',{name:'Regular 확인·해결'}).click();
   assert.equal(await ordinary.getByTestId('memory-save-recovery-start').isEnabled(),true,'ordinary failures can still start diagnosis explicitly');
   assert.deepEqual(await page.evaluate(()=>window.savedFolders),['/fixture/AgentsToZ-OPS','/fixture/Regular']);
   assert.deepEqual(await page.evaluate(()=>window.localApiReads.filter(path=>/\/control-profile\/|memory-save-recovery|resolve-project/.test(path))),[]);
   assert.deepEqual(await page.evaluate(()=>window.nativeCalls.filter(call=>/memory-save-recovery|control-profile/.test(call.args?.path??''))),[]);
  }finally{await page.close();}
 }
 console.log(`PASS ${name}: 280px OPS review navigation from voice and floating notices; no candidate write or diagnostic launch`);
}
async function checkOpsMemoryReviewLayer(browser,name){
 const page=await browser.newPage({viewport:{width:800,height:700}});
 try{
  await page.goto(server.url+'?primary=1&ops-review=1&ops-review-layer=1');
  await page.addStyleTag({url:new URL('review-layer.css',server.url).href});
  await page.waitForFunction(()=>window.creations===1);
  await page.evaluate(()=>window.closeVoiceWindow());
  await page.getByTestId('dock-unsaved-save-all').click();
  const warning=page.getByTestId('dock-save-run');
  await warning.getByRole('button',{name:'운영 기억 후보 보기',exact:true}).click();
  const dialog=page.getByTestId('control-profile-panel');
  await dialog.getByRole('heading',{name:'운영 기억 저장 후보',exact:true}).waitFor();
  await dialog.getByText('운영 기억 후보를 불러오는 중…',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.activeElement.id==='control-profile-pending-title');
  await page.evaluate(()=>window.releaseOpsReviewPending());
  await dialog.getByRole('heading',{name:'운영 기억 저장 후보 · 0',exact:true}).waitFor();
  const overlap=await dialog.evaluate(panel=>{
   const warning=document.querySelector('[data-testid="dock-save-run"]').getBoundingClientRect();
   const box=panel.getBoundingClientRect();
   const left=Math.max(box.left,warning.left),right=Math.min(box.right,warning.right);
   const top=Math.max(box.top,warning.top),bottom=Math.min(box.bottom,warning.bottom);
   const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
   return {width:Math.round(right-left),height:Math.round(bottom-top),hitsPanel:panel.contains(hit),
     panelLayer:getComputedStyle(panel.parentElement).zIndex,warningLayer:getComputedStyle(document.querySelector('.az-notices--floating')).zIndex};
  });
  console.log(`${name} OPS review layer ${JSON.stringify(overlap)}`);
  assert.ok(overlap.width>0&&overlap.height>0&&overlap.hitsPanel,'an overlapping save notice must not intercept pointer input inside the review dialog');
  assert.equal(await warning.count(),1,'the warning stays mounted while the review dialog is open');
  const reads=await page.evaluate(()=>window.opsReviewProfileRequests);
  assert.ok(reads.some(request=>request.path.endsWith('/pending')));
  assert.ok(reads.every(request=>request.method==='GET'&&!request.path.endsWith('/review')));
  if(process.env.ATZ_OPS_REVIEW_SHOTS)await page.screenshot({path:`${process.env.ATZ_OPS_REVIEW_SHOTS}/ops-review-${name}-layer.png`});
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal(await warning.getByRole('button',{name:'운영 기억 후보 보기',exact:true}).isEnabled(),true);
 }finally{await page.close();}
}
async function checkCommunityPicker(browser,name){
 const page=await browser.newPage({viewport:{width:280,height:700}});
 try{
  await page.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort());
  await page.goto(server.url+'?community=1');
  await page.getByTestId('voice-dock-settings').click();
  await page.getByTestId('voice-dock-open-rooms').click();
  assert.equal(await page.evaluate(()=>window.nativeCalls.filter(call=>call.command==='open_agentstoz_rooms_window').length),1);
  assert.equal(await page.evaluate(()=>window.mediaStarts),0);
  assert.deepEqual(await page.evaluate(()=>window.requests.filter(request=>request.action!=='capabilities')),[]);

  await page.getByTestId('voice-dock-call').click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'마이크 켜고 시작',exact:true}).click();
  const partner=page.getByTestId('voice-dock-partner-ops');
  await partner.waitFor();
  assert.equal(await partner.innerText(),'✓ 총괄(시험 Mac)');
  await page.getByRole('button',{name:'이 기기 프로젝트 담당자 또는 다른 기기 OPS 고르기',exact:true}).click();
  const picker=page.getByTestId('voice-dock-picker');
  const devices=picker.getByRole('list',{name:'다른 기기 OPS'});
  assert.deepEqual(await devices.getByRole('button').allTextContents(),['아젠투지2호 · 작업 맡기기','아젠투지3호-회사 · 작업 맡기기']);
  await picker.getByRole('searchbox',{name:'이 기기 프로젝트 검색'}).waitFor();
  await picker.getByRole('button',{name:'시험 프로젝트 · 시험 Mac'}).waitFor();
  await devices.getByRole('button',{name:'아젠투지3호-회사 · 작업 맡기기'}).click();
  await picker.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>window.nativeCalls.filter(call=>call.command==='voice_dock_action')),[{command:'voice_dock_action',args:{kind:'device',key:'ops-mac-3'}}]);
  assert.deepEqual(await page.evaluate(()=>window.requests.filter(request=>!['capabilities','prepare','connect','state','partners','relay','projects.page'].includes(request.action))),[]);
  assert.equal(await partner.getAttribute('aria-pressed'),'true');
 }finally{await page.close();}
 console.log(`PASS ${name}: Call partner picker opens the selected community task composer, with local partner and room navigation intact`);
}
try{for(const [name,engine] of Object.entries({chromium,webkit})){
 const browser=await engine.launch();try{
  if(process.argv.includes('--community-picker-only')){await checkCommunityPicker(browser,name);continue;}
  await checkOpsMemoryReview(browser,name);
  await checkOpsMemoryReviewLayer(browser,name);
  if(process.argv.includes('--ops-review-only'))continue;
  await checkCommunityPicker(browser,name);
  const main=await browser.newPage();main.on('pageerror',e=>console.error('primary',e.message));await main.goto(server.url+'?primary=1');await main.waitForFunction(()=>window.creations===1);console.log(name+': launcher ready');
  assert.equal(await main.getByTestId('voice-dock').count(),0);assert.equal(await main.evaluate(()=>window.mediaStarts),0);await main.evaluate(()=>window.nativeEvent('voice-dock:action',{kind:'helpdesk',key:null}));assert.equal(await main.evaluate(()=>window.helpdeskOpens),1,'main receives the fixed helpdesk action');
  await main.evaluate(()=>window.dispatchEvent(new Event('agentstoz:open-ops-voice')));await main.waitForFunction(()=>window.nativeCalls.some(c=>c.command==='open_voice_window'&&c.args.panel));assert.equal(await main.evaluate(()=>window.creations),1);console.log(name+': launcher panel event ready');
  // VOC 2026-10-15: a closed 「아젠투지 호출」 window must be reopenable without quitting the app.
  assert.equal(await main.getByTestId('voice-dock-reopen').count(),0,'no reopen button while the voice window is open');
  await main.evaluate(()=>window.closeVoiceWindow());await main.getByTestId('voice-dock-reopen').waitFor();
  // Reopen DOM commits before the launcher's passive effect applies the shared toast offset.
  await main.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--voice-dock-offset').trim()==='52px',null,{timeout:3000});
  assert.equal(await main.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--voice-dock-offset').trim()),'52px','toasts are lifted above the reopen button');
  assert.equal(await main.evaluate(()=>{const scrim=document.createElement('div');scrim.style.cssText='position:fixed;inset:0;z-index:50;background:#0006';document.body.append(scrim);const box=document.querySelector('[data-testid="voice-dock-reopen"]').getBoundingClientRect();const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);scrim.remove();return hit===scrim;}),true,'a modal scrim (lowest z-50) covers the reopen button');
  const opensBefore=await main.evaluate(()=>window.nativeCalls.filter(c=>c.command==='open_voice_window').length);
  await main.getByTestId('voice-dock-reopen').click();await main.getByTestId('voice-dock-reopen').waitFor({state:'detached'});
  const reopenCall=await main.evaluate(n=>window.nativeCalls.filter(c=>c.command==='open_voice_window')[n],opensBefore);
  assert.deepEqual(reopenCall.args,{panel:false},'the reopen button brings back the compact dock, not the full panel');
  assert.equal(await main.evaluate(()=>window.creations),2);
  await main.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--voice-dock-offset').trim()==='',null,{timeout:3000});
  assert.equal(await main.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--voice-dock-offset').trim()),'','offset is released once the dock is back');
  await main.evaluate(()=>window.closeVoiceWindow(true));await main.evaluate(()=>window.dispatchEvent(new Event('focus')));await main.getByTestId('voice-dock-reopen').waitFor();
  await main.evaluate(()=>window.dispatchEvent(new Event('agentstoz:open-voice-dock')));await main.getByTestId('voice-dock-reopen').waitFor({state:'detached'});
  assert.equal(await main.evaluate(()=>window.creations),3);console.log(name+': closed dock reopens from the floating button and from 「도구 및 설정」');
  // A native content inset must not hide the initial text field or send button.
  for(const width of [280,320,420]){
   const initial=await browser.newPage({viewport:{width,height:116}});let nativeInnerHeight=148;
   await initial.exposeFunction('resizeNativeContent',async args=>{
    nativeInnerHeight=Math.min(760,args.height+Math.max(0,nativeInnerHeight-(args.viewportHeight??nativeInnerHeight)));
    await initial.setViewportSize({width,height:Math.max(94,Math.round(nativeInnerHeight-32))});
   });
   await initial.goto(server.url.toString());await initial.getByTestId('voice-dock-type').waitFor();
   await initial.waitForFunction(()=>window.nativeCalls.some(c=>c.command==='resize_voice_window'));
   const visible=await initial.evaluate(()=>{const form=document.querySelector('[data-testid="voice-dock-type"]').getBoundingClientRect();const submit=document.querySelector('[data-testid="voice-dock-type"] button[type="submit"]').getBoundingClientRect();return {height:innerHeight,formBottom:form.bottom,submitBottom:submit.bottom,width:innerWidth,submitRight:submit.right};});
   assert.ok(visible.formBottom<=visible.height&&visible.submitBottom<=visible.height,`${name} ${width}: initial composer fits the actual native viewport: ${JSON.stringify(visible)}`);
   assert.ok(visible.submitRight<=visible.width,'initial send button fits horizontally');
   const help=await initial.getByTestId('voice-helpdesk-open').boundingBox();
   const keyboard=await initial.getByRole('button',{name:'원격 키보드 열기'}).boundingBox();
   const desktops=await initial.getByRole('button',{name:'다른 Mac 열기'}).boundingBox();
   const work=await initial.getByTestId('work-mode-open').boundingBox();
   assert.ok(help.x>=65&&help.x+help.width<=width&&help.y>=0&&help.y+help.height<=38,'helpdesk stays in title area clear of native traffic lights');
   assert.ok(work.x>=65&&work.x+work.width<=desktops.x&&desktops.x+desktops.width<=keyboard.x&&keyboard.x+keyboard.width<=help.x&&keyboard.y+keyboard.height<=38,'desktop and keyboard controls stay next to work mode at every supported width');
   await initial.getByRole('button',{name:'다른 Mac 열기'}).click();
   assert.equal(await initial.evaluate(()=>window.nativeCalls.filter(c=>c.command==='voice_dock_action'&&c.args.kind==='remote-desktops'&&c.args.key===null).length),1);
   await initial.getByRole('button',{name:'원격 키보드 열기'}).click();
   assert.equal(await initial.evaluate(()=>window.nativeCalls.filter(c=>c.command==='voice_dock_action'&&c.args.kind==='remote-keyboard'&&c.args.key===null).length),1);
   assert.equal(await initial.evaluate(()=>window.mediaStarts),0,'the keyboard shortcut opens without starting voice');
   await initial.close();
  }
  const windows=await browser.newPage({viewport:{width:420,height:240}});
  await windows.goto(server.url+'?windows=1');
  const windowsKeyboard=windows.getByRole('button',{name:'Windows 원격 키보드는 준비 중'});
  await windowsKeyboard.waitFor();
  assert.ok(await windowsKeyboard.isDisabled(),'Windows does not offer the macOS keyboard bridge');
  assert.equal(await windows.getByTestId('voice-remote-keyboard-open').count(),0);
  await windows.close();
  const page=await browser.newPage({viewport:{width:420,height:720}});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url.toString());
  await page.getByTestId('voice-dock-call').waitFor();await page.getByTestId('voice-helpdesk-open').click();assert.equal(await page.evaluate(()=>window.nativeCalls.filter(c=>c.command==='voice_dock_action'&&c.args.kind==='helpdesk'&&c.args.key===null).length),1);assert.equal(await page.evaluate(()=>window.mediaStarts),0,'helpdesk opens without starting voice');await page.setViewportSize({width:320,height:116});await page.screenshot({path:`.agentstoz/maintainer/rebuild-20261014/voice-ui/${name}-collapsed.png`});await page.setViewportSize({width:420,height:720});
  await page.getByTestId('voice-dock-call').click();await page.getByRole('checkbox').check();await page.getByRole('button',{name:'마이크 켜고 시작',exact:true}).click();await page.getByRole('meter').waitFor();console.log(name+': microphone active');
  assert.equal(await page.evaluate(()=>window.mediaStarts),1);
  await page.getByRole('button',{name:'음성 창 내리기',exact:true}).click();assert.equal(await page.evaluate(()=>window.trackStops),0);
  await page.getByTestId('voice-dock-call').click();assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='prepare').length),1);
  const bounds=await page.getByTestId('voice-panel').boundingBox();assert.ok(bounds.x>=0&&bounds.width<=420);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await page.setViewportSize({width:280,height:720});for(const button of await page.locator('.az-voice-dock__controls button').all()){const box=await button.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=280,'every dock control stays inside the minimum native width');}await page.setViewportSize({width:420,height:720});
  const target={kind:'workroom',targetId:'target_12345',sessionId:'session_12345',agent:'codex',label:'시험 프로젝트'};
  await page.evaluate(t=>{window.dispatchEvent(new CustomEvent('agentstoz:voice-workroom-opened',{detail:t}));window.dispatchEvent(new CustomEvent('agentstoz:voice-target-change',{detail:t}));},target);
  await page.waitForFunction(()=>window.nativeCalls.some(c=>c.command==='open_workroom_window'));assert.equal(await page.evaluate(()=>window.nativeCalls.filter(c=>c.command==='open_workroom_window').length),1);console.log(name+': workroom opened');
  await page.screenshot({path:`.agentstoz/maintainer/rebuild-20261014/voice-ui/${name}.png`,fullPage:true});
  await page.evaluate(()=>window.nativeEvent('tauri://close-requested',null));await page.waitForFunction(()=>window.voiceClosed===true);
  assert.equal(await page.evaluate(()=>window.trackStops),1);assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.action==='stop').length),1);assert.deepEqual(errors,[]);
  console.log(name+': independent voice owner, same-session panel, bounded layout, deduplicated workroom event, media cleanup passed');
 }finally{await browser.close();}
}}finally{server.stop(true);}
