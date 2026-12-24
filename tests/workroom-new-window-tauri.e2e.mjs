/**
 * 「작업 하나 더 · 새 창」 under the one-window rule (ux-b review, 2026-12-01). The button names another window, so it must
 * call `open_workroom_window` even while a Workroom window exists — never `focus_workroom_window`, which prefers the
 * asking pop-out and only re-selected the new session in the same window. A recording `window.__TAURI_INTERNALS__`
 * answers like a Mac with one pop-out open (`workroom-1`); nothing native runs.
 *
 *   bun tests/workroom-new-window-tauri.e2e.mjs        (NEW_WINDOW_VITE_PORT, default 9752)
 */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-new-window-'));
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
const port=Number(process.env.NEW_WINDOW_VITE_PORT||9752);
const A='fixture-project-alpha',SA='fixture-session-alpha',SB='fixture-session-fresh';
const projects=[{targetId:A,projectTargetId:A,label:'새창테스트',scope:'main',branch:'main',locked:false,worktreeCapable:false}];
const session=id=>({id,targetId:A,agent:'codex',state:'running',createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28});

/** Installed before any page script: a pop-out (`workroom-1`) whose Rust side would pick itself for a focus request. */
const bridge=()=>{
  const callbacks=new Map();let next=1;
  window.__bridge={commands:[],unmocked:[]};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  window.__TAURI_INTERNALS__={
    metadata:{currentWindow:{label:'workroom-1'},currentWebview:{windowLabel:'workroom-1',label:'workroom-1'}},
    transformCallback(callback){const id=next++;callbacks.set(id,callback);return id;},
    unregisterCallback(id){callbacks.delete(id);},
    convertFileSrc(path){return path;},
    async invoke(cmd,args){
      window.__bridge.commands.push({cmd,query:args?.query});
      if(cmd==='agent_runtime_request'){
        const response=await fetch(args.path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args.body)});
        return {status:response.status,body:await response.json()};
      }
      if(cmd==='plugin:event|listen')return next++;
      if(cmd==='plugin:event|unlisten')return null;
      if(cmd==='plugin:window|inner_size')return {width:window.innerWidth*2,height:window.innerHeight*2};
      if(cmd==='plugin:window|scale_factor')return 2;
      if(cmd==='plugin:window|set_title')return null;
      if(cmd==='focus_workroom_window')return 'workroom-1'; // the asking window is a Workroom window
      if(cmd==='open_workroom_window')return 'workroom-2';
      if(cmd==='load_ports')return [];
      window.__bridge.unmocked.push(cmd);throw new Error(`unmocked command ${cmd}`);
    },
  };
};

let vite,browser;
try{
  vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},watch:{ignored:['**/.agentstoz/**']}}});
  await vite.listen();const origin=`http://127.0.0.1:${port}`;
  const source=await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r=>r.text());
  const main=await fetch(`${origin}/src/main.tsx`).then(r=>r.text());
  const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
  const reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
  assert.ok(react&&reactDom,'Use the actual Vite dependency versions');
  const html=`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement('main',{style:{padding:'16px'}},
  React.createElement(AiTerminalPanel,{projects:${JSON.stringify(projects)},visible:true,popout:true,sessionScope:'popout',entry:{nonce:1,targetId:${JSON.stringify(A)},sessionId:${JSON.stringify(SA)}},workspaceTransport:request=>fetch('/api/agent-runtime/terminals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)}).then(r=>r.json())})));
</script>`;
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
  await context.addInitScript(bridge);
  const state={sessions:[session(SA)],starts:0,errors:[],blocked:[]};
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){if(url.pathname!=='/api/ai-usage/codex')state.blocked.push(url.origin+url.pathname);return route.abort('blockedbyclient');}
    if(url.pathname==='/__workroom-new-window')return route.fulfill({contentType:'text/html',body:html});
    if(!url.pathname.startsWith('/api/'))return route.continue();
    const body=request.postDataJSON?.()??{};
    const respond=(json,status=200)=>route.fulfill({json,status}).catch(()=>{});
    if(url.pathname==='/api/agent-runtime/targets')return respond({protocolVersion:'agentstoz-tasks-v2',targets:projects,complete:true});
    if(url.pathname==='/api/agent-runtime/terminals/access')return respond({connections:[]});
    if(url.pathname==='/api/agent-runtime/terminals/memory')return respond({jobs:[]});
    if(url.pathname==='/api/agent-runtime/terminals'){
      if(body.operation==='workspace')return respond({kind:'workspace',action:body.workspace.action,workroom:{sessionId:body.workspace.sessionId,initialized:true,lastSavedAt:null,context:{usedPercent:null,observedAt:null,source:'unavailable'},save:{requestId:null,state:'idle',localSaved:false,backupSaved:false,message:''}}});
      if(body.operation==='list')return respond({sessions:state.sessions});
      if(body.operation==='activity')return respond({activity:{bootId:'00000000-0000-4000-8000-0000000000c2',cursor:1,reset:!body.after,sessions:[],events:[]}});
      if(body.operation==='accounts')return respond({accounts:{agent:body.agent,selectedAccountId:'host-default',items:[{id:'host-default',agent:body.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}});
      if(body.operation==='start'){state.starts++;const fresh=session(SB);state.sessions=[...state.sessions,fresh];return respond({session:fresh});}
      const selected=state.sessions.find(item=>item.id===body.sessionId);
      if(selected&&body.operation==='read')return respond({session:selected,chunks:body.after<1?[{seq:1,text:'> 준비됨\r\n'}]:[],nextCursor:Math.max(1,body.after??0),truncated:false,hasMore:false});
      if(selected)return respond({session:selected});
    }
    return respond({error:'Unmocked API is forbidden'},503);
  });
  const page=await context.newPage();page.on('pageerror',error=>state.errors.push(error.message));
  page.on('dialog',dialog=>void dialog.accept());
  await page.goto(`${origin}/__workroom-new-window`);
  const button=page.getByTestId('workroom-new-window');await button.waitFor({timeout:20_000});
  assert.match(await button.getAttribute('title'),/별도 창에 하나 더/,'the label promises another window');
  await button.click();
  await page.waitForFunction(()=>window.__bridge.commands.some(c=>c.cmd==='open_workroom_window'),undefined,{timeout:10_000})
    .catch(async error=>{throw new Error(`${error.message} commands=${JSON.stringify(await page.evaluate(()=>window.__bridge.commands.map(c=>c.cmd)))} errors=${JSON.stringify(state.errors)}`);});
  const commands=await page.evaluate(()=>window.__bridge.commands);
  assert.equal(state.starts,1,'one session start');
  assert.equal(commands.filter(c=>c.cmd==='focus_workroom_window').length,0,'「새 창」 never asks to focus the existing window');
  const opened=commands.filter(c=>c.cmd==='open_workroom_window');
  assert.equal(opened.length,1,'exactly one new window');
  assert.match(opened[0].query,new RegExp(`session=${SB}`),'the new window shows the fresh session');
  assert.deepEqual(await page.evaluate(()=>window.__bridge.unmocked),[]);
  assert.deepEqual(state.errors,[]);
  console.log(JSON.stringify({passed:1,failed:0,checks:['new-window-button-opens-window','no-focus-request','fresh-session-route']}));
  await context.close();
}catch(error){console.error(error);process.exitCode=1;}
finally{await browser?.close();await vite?.close();await rm(scratch,{recursive:true,force:true});}
