// A Workroom window opened on a session that already started (openProjectTarget → popout route with sessionId) must not
// show the launcher — and a live 「작업 시작」 — while its first session list is still on its way (desk review 3921 ⑤a/⑤b:
// the launcher showed for ~1 s, one press away from a second CLI). The window says 「세션을 불러오는 중…」 instead, then
// shows the session. All transports are synthetic. Owns an ephemeral Vite server; never contacts an installed app.
//   bun tests/workroom-popout-entry-loading.e2e.mjs
//   WORKROOM_ENTRY_BASELINE=1 bun tests/workroom-popout-entry-loading.e2e.mjs   (runs HEAD's panel: expected to fail before the fix)
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {createServer} from 'vite';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'workroom-popout-entry-'));
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
const LIST_DELAY=1500;
let vite,failed=false;
try{
 const plugins=[{name:'deny-live-api',configureServer(server){server.middlewares.use((req,res,next)=>{if(!req.url?.startsWith('/api/'))return next();res.statusCode=503;res.end('Fixture only');});}}];
 if(process.env.WORKROOM_ENTRY_BASELINE==='1')plugins.push({name:'entry-baseline',enforce:'pre',load(id){if(id===join(root,'src/AiTerminalPanel.tsx'))return execFileSync('git',['show','HEAD:src/AiTerminalPanel.tsx'],{cwd:root,encoding:'utf8'});}});
 vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'error',plugins,
  server:{host:'127.0.0.1',port:0,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]}}});
 await vite.listen();const origin=`http://127.0.0.1:${vite.httpServer.address().port}`;
 const src=await fetch(origin+'/src/AiTerminalPanel.tsx').then(r=>r.text()),main=await fetch(origin+'/src/main.tsx').then(r=>r.text());
 const react=src.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
 assert.ok(react&&dom);
 const html=mode=>`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
 import R from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};
 R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
 import '/src/index.css';import '/src/workspaceDesign.css';const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
 const mode=${JSON.stringify(mode)},target='popout-entry-project',session={id:'popout-entry-session',targetId:target,agent:'claude',state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28};
 window.calls=[];window.listAnswered=false;
 // 'started': the session is in the host's list (it started before the window opened) — the list just answers late.
 // 'gone': the session ended before the window asked — the first list does not hold it, and the launcher is right then.
 const rows=mode==='gone'?[]:[session];
 const transport=async r=>{window.calls.push(r);if(r.operation==='list'){await new Promise(done=>setTimeout(done,${LIST_DELAY}));window.listAnswered=true;return {sessions:rows};}
  if(r.operation==='read')return {session:rows.find(row=>row.id===r.sessionId),chunks:[],nextCursor:r.after??0,truncated:false,hasMore:false};throw Error('fixture: unsupported '+r.operation);};
 ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(AiTerminalPanel,{projects:[{targetId:target,label:'m2-fixture · m2-base'}],transport,popout:true,
  entry:{nonce:1,targetId:target,sessionId:session.id,agent:'claude'},sessionScope:'popout-entry-'+mode,workspaceTransport:async()=>{throw Error('fixture: no memory');}}));</script>`;
 for(const [name,engine] of Object.entries({webkit,chromium})){
  const browser=await engine.launch();try{
   for(const mode of ['started','gone']){
    const context=await browser.newContext({viewport:{width:1120,height:780},serviceWorkers:'block'});
    try{
     await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();if(u.pathname==='/__popout-entry')return route.fulfill({contentType:'text/html',body:html(mode)});if(u.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{error:'fixture'}});return route.continue();});
     const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
     await page.goto(origin+'/__popout-entry',{waitUntil:'domcontentloaded'});
     await page.getByTestId('ai-terminal-panel').waitFor({timeout:15000});
     const start=page.locator('button.ai-terminal-start');
     // Every frame before the first list answers: no launcher button that could start a second CLI, and the placeholder says why.
     let samples=0,sawLoading=false;
     while(!(await page.evaluate(()=>window.listAnswered))){
      const live=await start.evaluateAll(buttons=>buttons.filter(b=>b.offsetParent!==null&&!b.disabled).map(b=>b.textContent));
      assert.deepEqual(live,[],`${name} ${mode}: a live 작업 시작 showed before the session list answered`);
      const loading=await page.getByTestId('workroom-entry-session-loading').textContent({timeout:200}).catch(()=>null);
      if(loading!==null){assert.equal(loading,'세션을 불러오는 중…');sawLoading=true;}
      samples++;await page.waitForTimeout(50);
     }
     assert.ok(samples>5,'the list delay was sampled');
     assert.ok(sawLoading,`${name} ${mode}: 「세션을 불러오는 중…」 stood in for the launcher`);
     if(mode==='started'){
      await page.getByTestId('workroom-session-view').waitFor({timeout:6000}).catch(async()=>{await page.getByTestId('workroom-command-composer').waitFor({timeout:6000});});
      assert.equal(await page.getByTestId('workroom-entry-session-loading').count(),0);
     }else{
      // The selected session is gone: the placeholder steps aside and the launcher is the right screen.
      await page.getByTestId('workroom-entry-session-loading').waitFor({state:'detached',timeout:6000});
      await start.first().waitFor({timeout:6000});
     }
     assert.equal(await page.evaluate(()=>window.calls.filter(r=>r.operation==='start').length),0,'Opening a window never starts an AI');
     assert.deepEqual(errors,[]);
     console.log(`${name} ${mode}: passed (${samples} frames sampled before the list answered)`);
    }catch(error){failed=true;console.error(`FAIL ${name} ${mode}: ${error.message}`);}finally{await context.close();}
   }
  }finally{await browser.close();}
 }
}finally{await vite?.close();await rm(scratch,{recursive:true,force:true});}
if(failed)process.exit(1);
