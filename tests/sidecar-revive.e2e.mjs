/**
 * Local API supervisor faults in the installed app (plan T5): the real LocalApiStatusBar next to a real Workroom terminal,
 * on an owned Vite server with a synthetic Tauri bridge. No installed app, no sidecar, no port 3001 (requests to it are
 * aborted), no CLI or AI.
 *
 *   bun tests/sidecar-revive.e2e.mjs
 *   SIDECAR_REVIVE_EVIDENCE_DIR=<dir> keeps the screenshots.
 *
 * The synthetic bridge answers `local_api_supervisor_state` / `retry_local_api_sidecar` and delivers the
 * `local-api-supervisor-state` event the Rust supervisor (src-tauri/src/sidecar_revive.rs) emits on each change.
 * Checks:
 *   - a plain browser (no bridge) never shows the bar and never asks for the state;
 *   - normal boot (starting → ready) and a crash loop while it is still reviving show nothing;
 *   - the sixth quick death (`gave_up`) shows one non-modal bar with the last log line and 다시 시도;
 *   - 다시 시도 calls `retry_local_api_sidecar` exactly once (a double click while pending sends nothing more) and the bar
 *     leaves once the supervisor is reviving again;
 *   - a held port (`blocked`) says so in Korean and never offers to stop the occupant;
 *   - an app opened after the supervisor already gave up shows the bar from the first read;
 *   - all along the Workroom input keeps focus and takes typing, and the bar covers no part of it.
 */
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-sidecar-revive-'));
const shots=process.env.SIDECAR_REVIVE_EVIDENCE_DIR||join(scratch,'evidence');await mkdir(shots,{recursive:true});
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://fixture.invalid';process.env.VITE_SUPABASE_ANON_KEY='fixture-public';
let vite,browser;const results=[];
const until=async(page,predicate,message,arg,timeout=10_000)=>page.waitForFunction(predicate,arg,{timeout}).catch(async error=>{
  throw new Error(`${message}: ${error.message}\n${(await page.locator('body').innerText()).slice(0,800)}`);});

try {
  vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'error',
    plugins:[{name:'deny-live-api',configureServer(server){server.middlewares.use((req,res,next)=>{if(!req.url?.startsWith('/api/'))return next();res.statusCode=503;res.end('Fixture only');});}}],
    server:{host:'127.0.0.1',port:0,strictPort:false,fs:{allow:[root,realpathSync(join(root,'node_modules')),dirname(dirname(realpathSync(join(root,'node_modules/@fontsource-variable/manrope')))),scratch]}}});
  await vite.listen();const origin=`http://127.0.0.1:${vite.httpServer.address().port}`;
  const [src,main]=await Promise.all(['/src/AiTerminalPanel.tsx','/src/main.tsx'].map(path=>fetch(origin+path).then(r=>r.text())));
  const react=src.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
  assert.ok(react&&dom,'Vite exposes the React dependency URLs');
  const html=`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
 import R from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};
 R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
 import '/src/index.css';import '/src/workspaceDesign.css';
 const params=new URLSearchParams(location.search),mode=params.get('mode')||'tauri';
 window.supervisor={state:JSON.parse(params.get('initial')||'{"state":"starting"}'),commands:[],retryAnswers:[],holdRetry:params.get('holdRetry')==='1'};
 window.unexpectedCommands=[];
 if(mode==='tauri'){
  const callbacks=new Map(),listeners=[];let next=1;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.__TAURI_INTERNALS__={
   transformCallback(callback){const id=next++;callbacks.set(id,callback);return id;},
   invoke:async(cmd,args)=>{
    if(cmd==='plugin:event|listen'){listeners.push({event:args.event,handler:args.handler});return listeners.length;}
    if(cmd==='plugin:event|unlisten')return null;
    if(cmd==='local_api_supervisor_state'){window.supervisor.commands.push(cmd);return structuredClone(window.supervisor.state);}
    if(cmd==='retry_local_api_sidecar'){window.supervisor.commands.push(cmd);
     if(window.supervisor.holdRetry)await new Promise(resolve=>window.supervisor.retryAnswers.push(resolve));
     if(window.supervisor.state.state==='gave_up')window.supervisor.state={state:'reviving'};
     return structuredClone(window.supervisor.state);}
    if(cmd==='load_ports')return [];
    window.unexpectedCommands.push(cmd);throw Error('Fixture: no command '+cmd);
   }};
  // What the Rust supervisor does on each state change: remember it and emit the event to every listener.
  window.emitSupervisor=state=>{window.supervisor.state=state;
   for(const l of listeners)if(l.event==='local-api-supervisor-state')callbacks.get(l.handler)?.({event:l.event,id:1,payload:structuredClone(state)});};
  window.listenerCount=()=>listeners.filter(l=>l.event==='local-api-supervisor-state').length;
 }
 const {LocalApiStatusBar}=await import('/src/LocalApiStatusBar.tsx');
 const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
 const target='revive-project',session={id:'revive-session',targetId:target,agent:'codex',state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28};
 window.calls=[];
 const transport=async r=>{window.calls.push(r);
  if(r.operation==='list')return {sessions:[structuredClone(session)]};
  if(r.operation==='accounts')return {accounts:{agent:'codex',selectedAccountId:'host-default',items:[{id:'host-default',agent:'codex',label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}};
  if(r.operation==='read')return {session:structuredClone(session),chunks:[],nextCursor:r.after??0};
  if(r.operation==='resize')return {session:structuredClone(session)};
  throw Error('Unmocked terminal operation: '+r.operation);
 };
 function Harness(){
  return React.createElement(React.Fragment,null,
   React.createElement(LocalApiStatusBar),
   React.createElement(AiTerminalPanel,{projects:[{targetId:target,label:'복구 검증 프로젝트'}],transport,workspaceTransport:async()=>{throw Error('Fixture: no workspace writes');},
    entry:{nonce:1,targetId:target,sessionId:'revive-session'},visible:true,sessionScope:'revive-fixture'}));
 }
 ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));
 window.harnessReady=true;</script>`;

  browser=await chromium.launch();
  const open=async(query='')=>{
    const context=await browser.newContext({viewport:{width:1200,height:820},serviceWorkers:'block'});
    const errors=[],blocked=[];
    await context.route('**/*',route=>{const u=new URL(route.request().url());
      if(u.origin!==origin){blocked.push(u.origin);return route.abort();}
      if(u.pathname==='/__revive')return route.fulfill({contentType:'text/html',body:html});
      if(u.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{error:'Fixture only'}});
      return route.continue();});
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`${origin}/__revive${query}`);
    await until(page,()=>window.harnessReady===true,'harness ready');
    const input=page.getByLabel('워크룸 입력',{exact:true});await input.waitFor();
    return {context,page,input,errors,blocked};
  };
  const bar=page=>page.getByTestId('local-api-status-bar');
  /** The bar never takes the Workroom input's place: its centre is still the input, and typing reaches it. */
  const assertInputTakesTyping=async(page,input,text,label)=>{
    await input.click();
    const before=await input.inputValue();
    await page.keyboard.type(text);
    assert.equal(await input.inputValue(),before+text,`${label}: the Workroom input takes typing`);
    const hit=await input.evaluate(node=>{const r=node.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===node;});
    assert.equal(hit,true,`${label}: nothing covers the Workroom input`);
  };
  const noBarFor=async(page,ms,label)=>{await page.waitForTimeout(ms);assert.equal(await bar(page).count(),0,`${label}: no bar`);};
  const finish=async({context,errors,blocked,page},label)=>{
    assert.deepEqual(errors,[],`${label}: no page errors`);
    assert.deepEqual(blocked.filter(o=>o!=='http://127.0.0.1:3001'),[],`${label}: nothing left the page`);
    const extra=await page.evaluate(()=>[...new Set(window.unexpectedCommands)]);
    if(extra.length)console.log(`${label}: unbridged commands (rejected by the fixture): ${JSON.stringify(extra)}`);
    await context.close();results.push(label);console.log(`${label}: passed`);
  };

  // 1. A plain browser (dev web) has no supervisor: no bar, no command.
  {
    const run=await open('?mode=browser');
    await noBarFor(run.page,300,'browser');
    assert.equal(await run.page.evaluate(()=>window.supervisor.commands.length),0,'browser: no supervisor command');
    await finish(run,'browser shows no bar');
  }

  // 2. Normal boot and a crash loop that is still reviving: silent. The sixth quick death shows the bar; Retry once.
  {
    const run=await open('?holdRetry=1');const {page,input}=run;
    await until(page,()=>window.listenerCount()===1&&window.supervisor.commands.includes('local_api_supervisor_state'),'the bar subscribes, then reads the state');
    await noBarFor(page,200,'boot starting');
    await page.evaluate(()=>window.emitSupervisor({state:'ready'}));
    await noBarFor(page,150,'boot ready');
    await input.click();await page.keyboard.type('초안 ');
    // A crash loop while the supervisor still revives (0.5/1/2/4/8 s) shows nothing and never steals focus.
    for(let death=1;death<=5;death++){
      await page.evaluate(()=>window.emitSupervisor({state:'reviving'}));
      await page.evaluate(()=>window.emitSupervisor({state:'reviving'}));
      await noBarFor(page,60,`reviving after quick death ${death}`);
    }
    await page.keyboard.type('계속');
    const modalBefore=await page.locator('[aria-modal="true"]').count();
    await page.evaluate(()=>window.emitSupervisor({state:'gave_up',reason:'exited with exit status: 1',line:'SyntaxError: Unexpected token in api-server.ts'}));
    await bar(page).waitFor();
    const text=await bar(page).innerText();
    assert.match(text,/로컬 API가 계속 종료됩니다/,'gave_up: Korean title');
    assert.match(text,/SyntaxError: Unexpected token in api-server\.ts/,'gave_up: the last log line');
    assert.equal(await bar(page).getAttribute('role'),'status','gave_up: a status bar, not a dialog');
    assert.equal(await page.locator('[aria-modal="true"]').count(),modalBefore,'gave_up: the bar adds nothing modal');
    assert.equal(await bar(page).locator('[role="dialog"],[role="alertdialog"]').count(),0,'gave_up: the bar is not a dialog');
    assert.equal(await input.evaluate(node=>document.activeElement===node),true,'gave_up: the bar does not take focus');
    await page.keyboard.type(' 그대로');
    assert.equal(await input.inputValue(),'초안 계속 그대로','gave_up: typing continued into the Workroom input');
    await assertInputTakesTyping(page,input,'!','gave_up');
    await page.screenshot({path:join(shots,'gave-up.png')});
    // 다시 시도: exactly one retry while pending, then the bar leaves when the supervisor is reviving again.
    const retry=page.getByTestId('local-api-status-retry');
    assert.equal(await retry.innerText(),'다시 시도');
    await retry.click();
    await until(page,()=>window.supervisor.retryAnswers.length===1,'retry reached the bridge');
    await retry.evaluate(node=>node.click());await page.waitForTimeout(60);
    assert.equal(await page.evaluate(()=>window.supervisor.commands.filter(c=>c==='retry_local_api_sidecar').length),1,'Retry sends one command while pending');
    assert.equal(await retry.isDisabled(),true,'Retry is disabled while pending');
    await page.evaluate(()=>window.supervisor.retryAnswers[0]());
    await until(page,()=>!document.querySelector('[data-testid="local-api-status-bar"]'),'the bar leaves after Retry');
    // The revived sidecar came up; a later crash loop gives up again and the bar returns.
    await page.evaluate(()=>window.emitSupervisor({state:'ready'}));
    await noBarFor(page,100,'after retry ready');
    await page.evaluate(()=>window.emitSupervisor({state:'gave_up',reason:'exited',line:null}));
    await bar(page).waitFor();
    assert.match(await bar(page).innerText(),/여러 번 다시 실행했지만/,'gave_up without a line explains plainly');
    // 닫기 hides this state only.
    await page.getByTestId('local-api-status-dismiss').click();
    await noBarFor(page,80,'dismissed');
    await page.evaluate(()=>window.emitSupervisor({state:'blocked',reason:'foreign'}));
    await bar(page).waitFor();
    await assertInputTakesTyping(page,input,'?','dismissed then blocked');
    await finish(run,'crash loop shows the bar only after give-up and Retry clears it');
  }

  // 3. A held port: Korean reason, Retry rechecks, nothing offers to stop the occupant.
  for(const [reason,title] of [['foreign','포트 3001을 다른 프로그램이 쓰고 있습니다'],['unresponsive','포트 3001을 다른 프로그램이 쓰고 있습니다'],['incompatible','포트 3001을 다른 버전의 아젠투지 API가 쓰고 있습니다']]){
    const run=await open();const {page,input}=run;
    await until(page,()=>window.listenerCount()===1,'subscribed');
    await noBarFor(page,100,`blocked ${reason} before`);
    await page.evaluate(reason=>window.emitSupervisor({state:'blocked',reason}),reason);
    await bar(page).waitFor();
    const text=await bar(page).innerText();
    assert.ok(text.includes(title),`blocked ${reason}: ${text}`);
    assert.doesNotMatch(text,/강제|종료하기|끄기/,`blocked ${reason}: never offers to stop the occupant`);
    await assertInputTakesTyping(page,input,'abc',`blocked ${reason}`);
    await page.getByTestId('local-api-status-retry').click();
    await until(page,()=>window.supervisor.commands.includes('retry_local_api_sidecar'),'blocked retry reached the bridge');
    // Still held: the supervisor keeps saying so and the bar stays.
    await page.waitForTimeout(80);
    assert.equal(await bar(page).count(),1,`blocked ${reason}: the bar stays while the port is still held`);
    await page.evaluate(()=>window.emitSupervisor({state:'starting'}));
    await until(page,()=>!document.querySelector('[data-testid="local-api-status-bar"]'),'the bar leaves when the port is free');
    if(reason==='foreign')await page.screenshot({path:join(shots,'blocked-cleared.png')});
    await finish(run,`blocked ${reason} says why and keeps the app usable`);
  }

  // 4. The app opened after the supervisor already gave up: the first read shows the bar.
  {
    const run=await open('?initial='+encodeURIComponent(JSON.stringify({state:'gave_up',reason:'could not start',line:'번들된 로컬 API 실행 실패'})));
    await bar(run.page).waitFor();
    assert.match(await bar(run.page).innerText(),/번들된 로컬 API 실행 실패/);
    await assertInputTakesTyping(run.page,run.input,'xyz','opened after give-up');
    await run.page.screenshot({path:join(shots,'opened-after-give-up.png')});
    await finish(run,'opened after give-up shows the bar from the first read');
  }

  // 5. An unknown payload is not a reason to show anything.
  {
    const run=await open();const {page}=run;
    await until(page,()=>window.listenerCount()===1,'subscribed');
    await page.evaluate(()=>window.emitSupervisor({state:'exploded'}));
    await page.evaluate(()=>window.emitSupervisor({state:'blocked',reason:'kill-it'}));
    await noBarFor(page,120,'unknown payload');
    await finish(run,'unknown payloads show no bar');
  }

  console.log(`sidecar-revive e2e: ${results.length} scenarios passed${process.env.SIDECAR_REVIVE_EVIDENCE_DIR?` (screenshots in ${shots})`:''}`);
} finally {
  await browser?.close();await vite?.close();
  await rm(scratch,{recursive:true,force:true});
}
