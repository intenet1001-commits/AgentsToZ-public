/** 「에포트 자동」 on the Workroom screens (w16 Build B): the Mac panel (main window and pop-out use the same panel), the phone's
 * 「새 작업」 sheet and full-screen session view, an older Mac, and a panel driving another community Mac.
 * Run: node tests/workroom-effort-auto.e2e.mjs (owns an isolated Vite server; no installed app or live API).
 * Every request is synthetic; no PTY, no sidecar, no other Mac.
 */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-effort-screen-'));
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
let vite;
try {
  vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',
    plugins:[{name:'deny-live-api',configureServer(server){server.middlewares.use((request,response,next)=>{if(!request.url?.startsWith('/api/'))return next();response.statusCode=503;response.end('Unmocked fixture API rejected');});}}],
    server:{host:'127.0.0.1',port:0,strictPort:false,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},watch:{ignored:['**/.agentstoz/**']}}});
  await vite.listen();
  const address=vite.httpServer.address();assert.ok(address&&typeof address!=='string'&&address.port!==3001);
  const origin=`http://127.0.0.1:${address.port}`;
// Optional: a folder for screenshots of each state (EFFORT_E2E_SHOTS=<dir>).
const shots=process.env.EFFORT_E2E_SHOTS||'';
const shot=async(p,name)=>{if(shots)await p.screenshot({path:`${shots}/${p.context().browser().browserType().name()}-${name}.png`,fullPage:false});};
assert.equal(new URL(origin).hostname,'127.0.0.1');
const source=await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r=>{assert.equal(r.status,200,'Start isolated Vite first');return r.text();});
assert.ok(source.includes('useWorkroomEffort'),'Vite serves an older AiTerminalPanel — restart it (linked worktrees are not watched)');
const main=await fetch(`${origin}/src/main.tsx`).then(r=>r.text());
const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react&&reactDom,'Use the actual Vite dependency versions');
const TARGET='project-effort-aaaa';
const PROJECTS=[{targetId:TARGET,label:'블로그 앱'}];
const SESSION={id:'session-effort-0001',targetId:TARGET,agent:'claude',state:'running',createdAt:'2026-10-16T05:00:00Z',exitCode:null,cols:100,rows:28};
const RECORD={agent:'claude',tier:'medium',reason:'standard',level:'medium',origin:'launch',manual:false,advice:{tier:'high',reason:'design-review'}};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,message,timeout=8000){const end=Date.now()+timeout;while(Date.now()<end){if(await predicate())return;await sleep(40);}assert.fail(message);}

const page=(mode)=>`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
document.documentElement.dataset.appTheme='gray';
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
const {WORKROOM_EFFORT_ELSEWHERE}=await import('/src/workroomEffortView.ts');
const {useWorkroomEffort}=await import('/src/WorkroomEffortControls.tsx');
const mode=${JSON.stringify(mode)};
window.__effort=[];window.__auto=true;window.__effortMode="auto";window.__nextRequestWritten=false;window.__raise='on';window.__raiseUnreadable=false;
const session=${JSON.stringify(SESSION)};
const transport=async request=>{
  if(request.operation==='list')return {sessions:[session],...(request.capabilities?{features:[]}:{})};
  if(request.operation==='read')return {session,chunks:[],nextCursor:Math.max(1,request.after??0),truncated:false,hasMore:false};
  if(request.operation==='accounts')throw new Error('fixture: no accounts');
  return {session};
};
const workspaceTransport=async request=>{
  const w=request.workspace;
  if(w.action==='workroom.status')return {kind:'workspace',action:'workroom.status',workroom:{sessionId:w.sessionId,initialized:true,lastSavedAt:null,context:{usedPercent:null,observedAt:null,source:'unavailable'},save:{requestId:null,state:'idle',localSaved:false,backupSaved:false,message:''}}};
  if(w.action==='workroom.effort'){
    window.__effort.push({targetId:request.targetId,...w});
    if(mode==='old')throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
    // A Mac one release back: it knows everything but 「더 올리기」, and refuses the unknown flag like any unknown key.
    if(mode==='recent'&&(w.effortRaise!==undefined||w.raise!==undefined))throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
    if(w.raise!==undefined){window.__raise=w.raise;window.__raiseUnreadable=false;}
    if(w.set!==undefined){window.__auto=w.set;window.__effortMode=w.set?"auto":"off";}
    if(w.mode!==undefined){window.__effortMode=w.mode;window.__auto=w.mode==="auto";}
    const transition=mode==='phone-transition'&&w.effortTransition?{
      previousModel:'Sonnet 5.5',previousEffort:'medium',model:'Opus 5.5',effort:'high',
      appliesFrom:'next-request',verification:'cli-screen',...(window.__nextRequestWritten?{nextRequestWritten:true}:{})
    }:undefined;
    // 「더 올리기」 only for a request that asked with the flag, like the real host.
    const raise=w.effortRaise?{raise:{mode:window.__raiseUnreadable?'off':window.__raise,...(window.__raiseUnreadable?{unreadable:true}:{})}}:{};
    return {kind:'workspace',action:'workroom.effort',effort:{auto:window.__auto,...(w.effortModes?{mode:window.__effortMode}:{}),...raise,...(w.sessionId?{session:{...${JSON.stringify(RECORD)},...(w.effortModes?{mode:window.__effortMode}:{}),...(transition?{transition}:{})}}:{})}};
  }
  throw new Error('fixture: unexpected workspace '+w.action);
};
const phone=mode==='phone'||mode==='phone-transition';
const remote=phone||mode==='community';
const props={projects:${JSON.stringify(PROJECTS)},transport,workspaceTransport,sessionScope:'effort-'+mode,deviceName:'MacBook Pro',
  entry:{nonce:1,targetId:${JSON.stringify(TARGET)},sessionId:session.id},remote,
  ...(phone?{sessionFullscreen:true,onScreen:true}:{}),
  ...(mode==='community'?{effortReadOnly:WORKROOM_EFFORT_ELSEWHERE,bypassUnavailable:'다른 Mac'}:{})};
const root=ReactDOM.createRoot(document.getElementById('root'));
if(mode==='launch-tools'){
  const {LaunchEffortControls}=await import('/src/LaunchEffortControls.tsx');
  const {WorkspaceTools}=await import('/src/components/WorkspaceTools.tsx');
  window.__launchCalls=[];window.__launchFail=false;window.__desktopMode='auto';window.__desktopFail=false;window.__modelMode='off';window.__writes=[];
  const request=async next=>{window.__launchCalls.push(next??null);if(window.__launchFail)throw Error('저장 실패');if(next){window.__writes.push('cli:'+next);window.__effortMode=next;}return window.__effortMode;};
  window.__desktopBlocked=null;
  const requestDesktop=async next=>{if(window.__desktopFail)throw Error('앱 추천 저장 실패');if(next){window.__writes.push('desktop:'+next);window.__desktopMode=next;}return window.__desktopBlocked?{mode:window.__desktopMode,blocked:window.__desktopBlocked}:window.__desktopMode;};
  const requestModel=async next=>{if(next){window.__writes.push('model:'+next);window.__modelMode=next;}return window.__modelMode;};
  window.__raiseMode='on';window.__raiseFail=false;window.__raiseOffered=true;
  const requestRaise=async next=>{if(!window.__raiseOffered)return null;if(next){if(window.__raiseFail)throw Error('더 올리기 저장 실패');window.__writes.push('raise:'+next);window.__raiseMode=next;}return {mode:window.__raiseMode,unreadable:false};};
  const render=()=>root.render(React.createElement(React.StrictMode,null,React.createElement('div',{className:'workspace-shell','data-mobile':String(innerWidth<600),style:{height:880}},React.createElement('header',{'data-testid':'project-main-header',style:{position:'relative',width:'100%',alignSelf:'flex-start',whiteSpace:'nowrap'}},React.createElement('div',{'data-testid':'project-main-actions'},React.createElement(WorkspaceTools,{label:'실행 도구'},React.createElement('div',{className:'workspace-launch-group','data-testid':'launch-options-group'},React.createElement(LaunchEffortControls,{request,requestDesktop,requestModel,requestRaise}))))))));
  window.__remountLaunch=()=>{root.render(null);setTimeout(render,50);};render();
}else if(mode==='reader-switch'){
  window.__oldReplies=[];
  const oldTransport=async()=>new Promise(resolve=>window.__oldReplies.push(()=>resolve({kind:'workspace',action:'workroom.effort',effort:{auto:true}})));
  const newTransport=async()=>({kind:'workspace',action:'workroom.effort',effort:{auto:false}});
  function Harness(){
    const [current,setCurrent]=React.useState(false);window.__switchMac=()=>setCurrent(true);
    const {state}=useWorkroomEffort({transport:current?newTransport:oldTransport,targetId:'project-effort-aaaa',visible:true,readOnly:false});
    return React.createElement('output',{'data-testid':'effort-reader'},JSON.stringify(state));
  }
  root.render(React.createElement(React.StrictMode,null,React.createElement(Harness)));
}else root.render(React.createElement(AiTerminalPanel,props));
</script>`;

for(const [engineName,engine] of Object.entries({chromium,webkit})){
const browser=await engine.launch({headless:true});
const results=[];
async function run(name,mode,viewport,body){
  const context=await browser.newContext({viewport,serviceWorkers:'block',...(mode.startsWith('phone')?{hasTouch:true,isMobile:true}:{})});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort('blockedbyclient');
    if(url.pathname==='/__effort')return route.fulfill({contentType:'text/html',body:page(mode)});
    if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{error:'fixture: not here'}});
    return route.continue();
  });
  const p=await context.newPage();
  const errors=[];p.on('pageerror',error=>errors.push(String(error)));
  try{
    await p.goto(`${origin}/__effort`);
    await p.waitForSelector(mode==='launch-tools'?'.workspace-tools':mode==='reader-switch'?'[data-testid="effort-reader"]':'[data-testid="ai-terminal-panel"]');
    await body(p);
    assert.deepEqual(errors,[]);
    results.push(`${name}: ok`);
  }finally{await context.close();}
}
const effortCalls=p=>p.evaluate(()=>window.__effort);
const reads=async p=>(await effortCalls(p)).filter(c=>c.set===undefined&&c.mode===undefined&&c.raise===undefined).length;

try{
  await run('phone-local-model-effort-transition','phone-transition',{width:390,height:844},async p=>{
    const receipt=p.getByTestId('workroom-selection-transition');
    await receipt.waitFor({state:'attached'});
    assert.match(await receipt.innerText(),/Sonnet 5\.5.*보통.*Opus 5\.5.*높음.*다음 요청부터.*CLI 화면 확인/);
    assert.ok((await effortCalls(p)).some(c=>c.sessionId===SESSION.id&&c.effortTransition===true));
    await p.evaluate(()=>{window.__nextRequestWritten=true;window.dispatchEvent(new Event('focus'));});
    await until(async()=>/다음 요청 Mac에 전달됨/.test(await receipt.innerText()),'local input receipt did not refresh');
    await receipt.scrollIntoViewIfNeeded();await shot(p,'phone-local-model-effort-transition');
  });
  await run('mac-option-default-on-badge-advice-and-one-change','mac',{width:1000,height:900},async p=>{
    const badge=p.getByTestId('workroom-effort-badge');
    await badge.waitFor();
    assert.equal(await badge.innerText(),'에포트 자동 · 이번 요청은 변경 안 함');
    assert.equal(await badge.getAttribute('data-help-key'),'workroom-effort-badge');
    assert.equal(await p.getByTestId('workroom-effort-advice').innerText(),'에포트는 지금 보통 그대로입니다 · 이번 요청의 권장 높음 (설계·리뷰)으로 바꾸지 않았습니다 · 바꾸려면 「에포트 변경」');
    // A read names the project, and — once the session is listed and selected — that session.
    assert.ok((await effortCalls(p)).some(c=>c.targetId==='project-effort-aaaa'&&c.sessionId==='session-effort-0001'&&c.set===undefined));
    assert.ok((await reads(p))<=3,'A handful of reads on load, not a stream');
    const options=p.getByTestId('workroom-launch-options');
    await until(async()=>(await options.getAttribute('data-effort-auto'))==='on','The options button says auto is on once the Mac answered');
    assert.match(await options.innerText(),/승인 없이 실행/);
    await p.getByTestId('workroom-settings').locator('summary').click();
    const box=p.getByTestId('workroom-effort-mode');
    await box.waitFor();assert.equal(await box.inputValue(),'auto');
    assert.deepEqual(await box.locator('option').allTextContents(),['자동선택 (기본)','추천제공','미선택']);
    await shot(p,'mac-settings-and-footer');
    for(const value of ['off','recommend','auto']){
      await box.selectOption(value);await until(async()=>(await box.inputValue())===value&&await box.isEnabled(),'The shared mode is saved');
      if(value==='recommend'){assert.equal(await badge.innerText(),'에포트 추천제공');assert.equal(await p.getByTestId('workroom-effort-advice').innerText(),'이번 요청은 높음이 맞아 보입니다 (설계·리뷰) · 지금 보통 · 바꾸려면 「에포트 변경」');}
    }
    const sets=(await effortCalls(p)).filter(c=>c.mode!==undefined);
    assert.deepEqual(sets,['off','recommend','auto'].map(mode=>({effortModes:true,effortExtended:true,targetId:'project-effort-aaaa',action:'workroom.effort',sessionId:'session-effort-0001',mode})),'Exactly one request per mode, using the negotiated extended Mac contract');
    // 「더 올리기」 (2026-12-12): a checkbox under the mode, on by default; a read asks with the flag, a mode write never carries it.
    assert.ok((await effortCalls(p)).filter(c=>c.mode===undefined&&c.set===undefined).every(c=>c.effortRaise===true),'Every read asks for the option');
    assert.ok(sets.every(c=>c.effortRaise===undefined&&c.raise===undefined));
    const raise=p.getByTestId('workroom-effort-raise');
    await raise.waitFor();
    assert.equal(await raise.isChecked(),true,'On by default');assert.equal(await raise.isEnabled(),true);
    const raiseRow=p.locator('label.ai-terminal-effort-raise');
    assert.match(await raiseRow.innerText(),/어려운 작업은 '높음'보다 더 올리기/);
    assert.match(await p.getByTestId('workroom-settings').innerText(),/켜 두면 어려운 작업은 '높음'보다 높은 xhigh·max까지 올립니다\(사용량이 더 듭니다\)\. 이 Mac의 워크룸 대화에만, 모델이 그 강도를 지원한다고 확인될 때만 적용됩니다\. 꺼 두면 '높음'까지만 올립니다\./);
    assert.equal(await raiseRow.getAttribute('data-help-key'),'workroom-effort-raise');
    assert.ok(await box.evaluate((select,row)=>!!(select.compareDocumentPosition(row)&Node.DOCUMENT_POSITION_FOLLOWING),await raiseRow.elementHandle()),'Under the mode choice');
    await shot(p,'mac-settings-raise-option');
    await raiseRow.click();
    await until(async()=>!(await raise.isChecked())&&await raise.isEnabled(),'Off is saved by the Mac');
    assert.equal(await p.evaluate(()=>window.__raise),'off');
    assert.deepEqual((await effortCalls(p)).filter(c=>c.raise!==undefined),[{targetId:'project-effort-aaaa',action:'workroom.effort',effortModes:true,effortExtended:true,sessionId:'session-effort-0001',effortRaise:true,raise:'off'}],'One write, with its flag, no mode beside it');
    // 추천제공 keeps it usable; 미선택 decides nothing, so it is shown but disabled.
    await box.selectOption('recommend');await until(async()=>(await box.inputValue())==='recommend'&&await box.isEnabled(),'recommend');
    assert.equal(await raise.isEnabled(),true);
    await box.selectOption('off');await until(async()=>(await box.inputValue())==='off'&&await box.isEnabled(),'off');
    assert.equal(await raise.isDisabled(),true);assert.equal(await raise.isChecked(),false,'A mode change keeps what the Mac last said about the option');
    await box.selectOption('auto');await until(async()=>(await box.inputValue())==='auto'&&await box.isEnabled(),'auto again');
    await raise.check();
    await until(async()=>await raise.isChecked()&&await raise.isEnabled()&&await p.evaluate(()=>window.__raise==='on'),'On again');
    assert.equal((await effortCalls(p)).filter(c=>c.raise!==undefined).length,2,'Each change is sent once');
    // A file the Mac could not read: off, and said so.
    await p.evaluate(()=>{window.__raiseUnreadable=true;window.dispatchEvent(new Event('focus'));});
    await p.getByTestId('workroom-effort-raise-unreadable').waitFor();
    assert.equal(await raise.isChecked(),false);
    await p.evaluate(()=>{window.__raiseUnreadable=false;window.dispatchEvent(new Event('focus'));});
    await until(async()=>await raise.isChecked(),'Readable again');
    await sleep(300);
    await p.keyboard.press('Escape');assert.equal(await p.getByTestId('workroom-settings').getAttribute('open'),null);
    // No timer: an idle panel asks nothing more; a window coming back asks once.
    const before=await reads(p);
    await sleep(2500);
    assert.equal(await reads(p),before,'No polling while idle');
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await until(async()=>(await reads(p))===before+1,'A window coming back asks once');
  });

  await run('older-mac-hides-option-and-receipt-and-never-asks-again','old',{width:1000,height:900},async p=>{
    await until(async()=>(await reads(p))>=1,'The panel asked once');
    await sleep(400);
    assert.equal(await p.getByTestId('workroom-effort-badge').count(),0);
    assert.equal(await p.getByTestId('workroom-effort-advice').count(),0);
    const options=p.getByTestId('workroom-launch-options');
    assert.equal(await options.getAttribute('data-effort-auto'),null);
    assert.doesNotMatch(await options.innerText(),/에포트/);
    await options.click();
    await sleep(300);
    assert.equal(await p.getByTestId('workroom-effort-mode').count(),0);
    const after=await reads(p);
    for(let i=0;i<4;i++){await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await sleep(100);}
    assert.equal(await reads(p),after,'An older Mac is not asked again');
    const oldReads=(await effortCalls(p)).filter(c=>c.set===undefined&&c.mode===undefined);
    // Newest part first, each dropped once: 「더 올리기」, then the wider enum; the last, plain read establishes that this Mac
    // does not know the action at all. (No session is named before the list answers, so no transition is asked.)
    assert.deepEqual(oldReads.map(c=>[c.effortRaise===true,c.effortExtended===true]),[[true,true],[false,true],[false,false]],'Three reads, then never again');
    assert.ok(oldReads.every(c=>c.raise===undefined));
    assert.equal(await p.getByTestId('workroom-effort-raise').count(),0);
  });

  await run('a-mac-one-release-back-keeps-the-mode-and-hides-only-the-raise-option','recent',{width:1000,height:900},async p=>{
    const options=p.getByTestId('workroom-launch-options');
    await until(async()=>(await options.getAttribute('data-effort-auto'))==='on','The mode still works on a Mac that refuses only the new flag');
    await p.getByTestId('workroom-settings').locator('summary').click();
    const box=p.getByTestId('workroom-effort-mode');
    await box.waitFor();assert.equal(await box.inputValue(),'auto');
    assert.equal(await p.getByTestId('workroom-effort-raise').count(),0,'The option is not shown for a Mac that did not answer it');
    await box.selectOption('recommend');await until(async()=>(await box.inputValue())==='recommend'&&await box.isEnabled(),'The mode is saved as before');
    for(let i=0;i<3;i++){await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await sleep(120);}
    const calls=await effortCalls(p);
    assert.equal(calls.filter(c=>c.effortRaise!==undefined).length,1,'The flag is tried on one read, refused, and never sent again');
    assert.equal(calls[0].effortRaise,true);
    assert.deepEqual(calls.filter(c=>c.raise!==undefined),[],'No write is ever sent to find out');
    assert.equal(await p.getByTestId('workroom-effort-raise').count(),0);
    await p.getByTestId('workroom-effort-badge').waitFor();
  });

  for(const width of [320,390]){
    await run(`phone-${width}-session-view-receipt-and-sheet-option`,'phone',{width,height:844},async p=>{
      // The entry names the session, so the phone opens it over the whole screen: the receipt is in its footer.
      const view=p.getByTestId('workroom-session-view');
      await view.waitFor();
      const badge=view.getByTestId('workroom-effort-badge');
      await badge.waitFor({state:'attached'});
      assert.equal(await badge.innerText(),'에포트 자동 · 이번 요청은 변경 안 함');
      assert.match(await view.getByTestId('workroom-effort-advice').innerText(),/이번 요청의 권장 높음.*바꾸지 않았습니다/);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      await badge.scrollIntoViewIfNeeded();await shot(p,`phone-${width}-session-view`);
      await p.getByTestId('workroom-session-view-back').click();
      await view.waitFor({state:'detached'});
      // The 「새 작업」 sheet carries the option beside bypass.
      await p.getByTestId('workroom-new-task').click();
      const sheet=p.getByTestId('workroom-new-task-sheet');
      await sheet.waitFor();
      await sheet.getByTestId('workroom-settings').locator('summary').click();
      const box=sheet.getByTestId('workroom-effort-mode');
      await box.waitFor();assert.equal(await box.inputValue(),'auto');
      const geometry=await box.evaluate(node=>{const r=node.getBoundingClientRect();return {height:r.height,fits:r.left>=0&&r.right<=innerWidth+1,overflow:document.documentElement.scrollWidth>innerWidth+1};});
      assert.ok(geometry.height>=44&&geometry.fits&&!geometry.overflow,JSON.stringify(geometry));
      assert.match(await sheet.innerText(),/MacBook Pro의 프로젝트 워크룸에 적용됩니다\(Mac이면 연동된 외부 CLI에도 적용되고, Windows PC는 워크룸만\)/);
      await shot(p,`phone-${width}-shared-workroom-settings`);
      await box.selectOption('recommend');await until(async()=>(await box.inputValue())==='recommend'&&await box.isEnabled(),'Phone saved recommendations');
      assert.equal((await effortCalls(p)).filter(c=>c.mode==='recommend').length,1);
      // 「더 올리기」 on the phone: the same checkbox, a whole-row touch target that fits the sheet; one write to this Mac.
      const raise=sheet.getByTestId('workroom-effort-raise'),raiseRow=sheet.locator('label.ai-terminal-effort-raise');
      await raise.waitFor();assert.equal(await raise.isChecked(),true);
      const row=await raiseRow.evaluate(node=>{const r=node.getBoundingClientRect();return {height:r.height,fits:r.left>=0&&r.right<=innerWidth+1,overflow:document.documentElement.scrollWidth>innerWidth+1};});
      assert.ok(row.height>=44&&row.fits&&!row.overflow,JSON.stringify(row));
      await raiseRow.scrollIntoViewIfNeeded();await shot(p,`phone-${width}-raise-option`);
      await raiseRow.tap();
      await until(async()=>!(await raise.isChecked())&&await raise.isEnabled()&&await p.evaluate(()=>window.__raise==='off'),'Phone turned it off on the Mac');
      const writes=(await effortCalls(p)).filter(c=>c.raise!==undefined);
      assert.equal(writes.length,1);assert.equal(writes[0].effortRaise,true);assert.equal(writes[0].mode,undefined);assert.equal(writes[0].set,undefined);
      // A phone never asks for the wider level enum; the raise rides its own flag.
      assert.ok((await effortCalls(p)).every(c=>c.effortExtended===undefined));
    });
  }

  await run('community-device-panel-reads-but-never-changes','community',{width:1000,height:900},async p=>{
    const options=p.getByTestId('workroom-launch-options');
    await until(async()=>(await options.getAttribute('data-effort-auto'))==='on','The other Mac answered');
    await p.getByTestId('workroom-settings').locator('summary').click();
    const line=p.getByTestId('workroom-effort-auto-readonly');
    await line.waitFor();
    assert.match(await line.innerText(),/에포트 자동선택 — 다른 Mac의 설정입니다/);
    assert.equal(await p.getByTestId('workroom-effort-mode').count(),0);
    assert.deepEqual((await effortCalls(p)).filter(c=>c.set!==undefined||c.mode!==undefined||c.raise!==undefined),[]);
    assert.equal(await p.getByTestId('workroom-effort-raise').count(),0,'Another Mac’s option is not offered here');
  });
  await run('strict-mode-and-a-late-old-mac-response','reader-switch',{width:1000,height:900},async p=>{
    await until(()=>p.evaluate(()=>window.__oldReplies.length===2),'StrictMode starts a fresh reader after cleanup');
    await p.evaluate(()=>window.__switchMac());
    const value=()=>p.getByTestId('effort-reader').innerText().then(JSON.parse);
    await until(async()=>(await value()).auto===false,'The new Mac answers off');
    await p.evaluate(()=>window.__oldReplies.forEach(reply=>reply()));
    await sleep(100);
    assert.equal((await value()).auto,false,'Late responses from both retired readers cannot overwrite the new Mac');
  });
  for(const width of [390,1000])await run('launch-tools-'+width,'launch-tools',{width,height:900},async p=>{
    await p.locator('details.workspace-tools > summary').click();
    const toggle=p.getByTestId('launch-effort-toggle');
    await until(async()=>await toggle.getAttribute('aria-pressed')==='true','Auto is the host default');
    const desktop=p.getByTestId('desktop-effort-controls');
    assert.equal(await desktop.getByRole('button').count(),4,'Desktop apps have the same four scopes (끔·추천만·에포트만·모델+에포트)');
    await until(async()=>await p.getByTestId('desktop-effort-auto').getAttribute('aria-pressed')==='true','Desktop defaults to auto');
    await p.getByTestId('desktop-effort-off').click();
    await until(async()=>await p.getByTestId('desktop-effort-off').getAttribute('aria-pressed')==='true','Desktop off is confirmed');
    assert.equal(await toggle.getAttribute('aria-pressed'),'true','Desktop off never turns CLI auto off');
    await p.evaluate(()=>{window.__desktopFail=true;});
    await p.getByTestId('desktop-effort-recommend').click();
    await desktop.getByRole('alert').waitFor();
    assert.equal(await p.getByTestId('desktop-effort-off').getAttribute('aria-pressed'),'true','Rejected desktop writes preserve confirmed choice');
    await p.evaluate(()=>{window.__desktopFail=false;});
    await p.getByTestId('desktop-effort-recommend').click();
    await until(async()=>await p.getByTestId('desktop-effort-recommend').getAttribute('aria-pressed')==='true','Desktop advice restores independently');
    await p.getByTestId('launch-effort-off').click();
    await until(async()=>await toggle.getAttribute('aria-pressed')==='false','Off is confirmed by the host');
    assert.equal(await p.evaluate(()=>window.__effortMode),'off');
    await p.evaluate(()=>window.__remountLaunch());
    await p.locator('details.workspace-tools > summary').click();
    await until(async()=>await p.getByTestId('launch-effort-off').getAttribute('aria-pressed')==='true','Off survives reopening');
    await p.evaluate(()=>{window.__launchFail=true;});
    await toggle.click();
    await p.getByTestId('launch-effort-controls').getByRole('alert').filter({hasText:'저장 실패'}).waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'),'false','A rejected write never shows ON');
    await p.evaluate(()=>{window.__launchFail=false;});
    await toggle.click();
    await until(async()=>await toggle.getAttribute('aria-pressed')==='true','Auto can be enabled again');
    await p.getByTestId('launch-effort-recommend').click();
    await until(async()=>await p.getByTestId('launch-effort-recommend').getAttribute('aria-pressed')==='true','Advice is distinct from auto');
    // 모델+에포트 moves the Mac-wide model switch: with the desktop surface in auto it asks first, and a cancel writes nothing.
    await p.getByTestId('desktop-effort-auto').click();
    await until(async()=>await p.getByTestId('desktop-effort-auto').getAttribute('aria-pressed')==='true','Desktop effort only');
    await p.evaluate(()=>{window.__writes=[];});
    await p.getByTestId('launch-effort-model').click();
    const ask=p.getByTestId('launch-effort-scope-confirm-box');
    await ask.waitFor();
    assert.match(await ask.innerText(),/모델 범위는 이 Mac 전체라서 외부 앱 에포트도 「모델\+에포트」로 바뀝니다/);
    await p.getByTestId('launch-effort-scope-cancel').click();
    assert.equal(await ask.count(),0);
    assert.deepEqual(await p.evaluate(()=>window.__writes),[],'A cancelled scope change writes nothing');
    await p.getByTestId('launch-effort-model').click();
    await p.getByTestId('launch-effort-scope-confirm').click();
    await until(async()=>await p.getByTestId('launch-effort-model').getAttribute('aria-pressed')==='true','CLI model+effort is confirmed');
    assert.equal(await p.getByTestId('desktop-effort-model').getAttribute('aria-pressed'),'true','The desktop surface in auto shows model+effort too');
    assert.deepEqual(await p.evaluate(()=>window.__writes),['cli:auto','model:on'],'Widening writes the mode first, then the model switch, each once');
    // Back to 에포트만 from the desktop surface: the model switch is written first (narrowing), the mode is already auto.
    await p.evaluate(()=>{window.__writes=[];});
    await p.getByTestId('desktop-effort-auto').click();
    await p.getByTestId('desktop-effort-scope-confirm').click();
    await until(async()=>await toggle.getAttribute('aria-pressed')==='true','CLI follows the Mac-wide switch back to effort only');
    assert.deepEqual(await p.evaluate(()=>window.__writes),['model:off']);
    // 「더 올리기」 under the CLI surface (not the desktop one): on by default, one write per change, a failed write keeps the value.
    const raise=p.getByTestId('launch-effort-raise');
    await raise.waitFor();assert.equal(await raise.isChecked(),true);assert.equal(await raise.isEnabled(),true);
    assert.match(await p.getByTestId('launch-effort-raise-row').innerText(),/어려운 작업은 '높음'보다 더 올리기/);
    assert.match(await p.getByTestId('launch-effort-raise-help').innerText(),/켜 두면 어려운 작업은 '높음'보다 높은 xhigh·max까지 올립니다.*이 Mac의 워크룸 대화에만.*꺼 두면 '높음'까지만 올립니다/);
    assert.equal(await desktop.getByTestId('launch-effort-raise').count(),0);
    await p.evaluate(()=>{window.__writes=[];});
    await p.getByTestId('launch-effort-raise-row').click();
    await until(async()=>!(await raise.isChecked())&&await raise.isEnabled(),'Off is confirmed by the host');
    assert.deepEqual(await p.evaluate(()=>window.__writes),['raise:off']);
    await p.evaluate(()=>{window.__raiseFail=true;});
    await p.getByTestId('launch-effort-raise-row').click();
    await p.getByTestId('launch-effort-raise-error').waitFor();
    assert.equal(await raise.isChecked(),false,'A rejected write never shows ON');
    assert.deepEqual(await p.evaluate(()=>window.__writes),['raise:off'],'A failed write is not retried');
    await p.evaluate(()=>{window.__raiseFail=false;});
    await p.getByTestId('launch-effort-raise-row').click();
    await until(async()=>await raise.isChecked()&&await raise.isEnabled(),'On again');
    // CLI 끔 decides nothing: the box stays visible, disabled; the model switch and the mode were not touched by any of it.
    await p.getByTestId('launch-effort-off').click();
    await until(async()=>await p.getByTestId('launch-effort-off').getAttribute('aria-pressed')==='true','CLI off');
    assert.equal(await raise.isDisabled(),true);
    await toggle.click();
    await until(async()=>await toggle.getAttribute('aria-pressed')==='true'&&await raise.isEnabled(),'CLI effort only again');
    assert.deepEqual((await p.evaluate(()=>window.__writes)).filter(w=>w.startsWith('raise:')),['raise:off','raise:on']);
    const raiseBox=await p.getByTestId('launch-effort-raise-row').boundingBox();assert.ok(raiseBox.x>=0&&raiseBox.x+raiseBox.width<=width+1,JSON.stringify(raiseBox));
    // A host that does not offer it: nothing is shown after a remount.
    await p.evaluate(()=>{window.__raiseOffered=false;window.__remountLaunch();});
    await p.locator('details.workspace-tools > summary').click();
    await until(async()=>await toggle.getAttribute('aria-pressed')==='true','Remounted');
    await sleep(150);
    assert.equal(await p.getByTestId('launch-effort-raise').count(),0);
    const box=await toggle.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);
    const overflow=await p.getByTestId('launch-effort-controls').evaluate(node=>[...node.querySelectorAll('p')].map(p=>({content:p.scrollWidth,available:p.clientWidth})));
    assert.ok(overflow.every(p=>p.content<=p.available+1),'Effort help wraps inside the real toolbar even when its header inherits nowrap');
    await shot(p,'launch-tools-'+width);
    // 2026-12-12: desktop auto is on but cannot act (the Main link closed after an update) — the desktop row says so and what to
    // do; no chip without a block, and none once the desktop surface is not auto.
    assert.equal(await p.getByTestId('desktop-effort-blocked-chip').count(),0,'No warning while desktop effort auto can act');
    await p.evaluate(()=>{window.__desktopMode='auto';window.__desktopBlocked='restart-required';window.__remountLaunch();});
    await p.locator('details.workspace-tools > summary').click();
    const chip=p.getByTestId('desktop-effort-controls').getByTestId('desktop-effort-blocked-chip');
    await chip.waitFor();
    assert.equal(await chip.getAttribute('data-blocked'),'restart-required');
    assert.match(await chip.innerText(),/멈춤 — 앱 다시 열기 필요.*⌘Q로 완전히 종료한 뒤 다시 열면/s);
    const chipBox=await chip.boundingBox();assert.ok(chipBox.x>=0&&chipBox.x+chipBox.width<=width+1,JSON.stringify(chipBox));
    assert.ok(await chip.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'The chip wraps inside the toolbar');
    await shot(p,'launch-tools-blocked-'+width);
    await p.getByTestId('desktop-effort-recommend').click();
    await until(async()=>await p.getByTestId('desktop-effort-recommend').getAttribute('aria-pressed')==='true','Desktop advice');
    assert.equal(await p.getByTestId('desktop-effort-blocked-chip').count(),0,'Advice mode has nothing to warn about');
  });
  console.log(`${engineName} workroom effort auto e2e passed: ${results.join(' · ')}`);
}finally{await browser.close();}
}

} finally { await vite?.close(); await rm(scratch,{recursive:true,force:true}); }
