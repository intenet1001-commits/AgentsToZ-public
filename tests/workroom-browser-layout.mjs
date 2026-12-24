import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {createServer as createHttpServer} from 'node:http';
import {realpathSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {fixtureWorkspaceAnswer} from './fixtures/workroom-rail-fixture.mjs';
/** The production Workroom in its session dialog with the embedded browser opened beside the terminal. Tauri and the
 * workroom APIs are stubs; what is real is the layout, the native-view rectangle the page sends, and the divider.
 * The user's complaint (2026-10-24): a short terminal beside a tall panel, a small page under its controls, and a
 * dialog that scrolls — which also made the native page vanish whenever part of its slot left the window. */
const http=createHttpServer(),serverPending=new Map();
const scratch=await mkdtemp(join(tmpdir(),'atz-workroom-browser-layout-'));
// Managed worktrees may link node_modules from the primary checkout. Only the two actual font package roots
// need asset access outside this fixture's repository; never allow the entire primary checkout or filesystem.
const fontPackages=['@fontsource-variable/manrope','@fontsource-variable/jetbrains-mono'];
const fontRoots=fontPackages.map(name=>realpathSync(dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)))));
const vite=await createServer({envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),
 server:{middlewareMode:true,hmr:{server:http},watch:null,fs:{strict:true,allow:[realpathSync(fileURLToPath(new URL('..',import.meta.url))),realpathSync(scratch),...fontRoots]}},
 configFile:new URL('../vite.config.ts',import.meta.url).pathname});
http.on('request',(request,response)=>{
 const pathname=new URL(request.url,'http://127.0.0.1').pathname;
 if(!pathname.startsWith('/api/'))return vite.middlewares(request,response);
 const pending=replyApi(pathname,request,response).finally(()=>serverPending.delete(pending));
 serverPending.set(pending,pathname);
});
await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve);});
const origin=`http://127.0.0.1:${http.address().port}`,checks=[];
const source=await fetch(`${origin}/src/AiTerminalPanel.tsx`).then(r=>r.text()),main=await fetch(`${origin}/src/main.tsx`).then(r=>r.text());
const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1],reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert(react&&reactDom);
const session={id:'session_layout',targetId:'project_layout',agent:'codex',state:'running',createdAt:'2026-10-24T00:00:00Z',exitCode:null,cols:100,rows:28};
// The native QA's second running Workroom (tests/workroom-browser-native.mjs starts a sibling for profile isolation).
const sibling={...session,id:'session_layout_sibling',createdAt:'2026-10-24T00:01:00Z'};
// While set, the stubs answer as the native QA host does: two running sessions, an empty team ledger, its project
// label, and an AiTerminalService without an account manager (whose refusal the head shows as an update notice).
let nativeMirror=false;
// r5 fix: while set, the session list also has the sibling, and the person-only `spaces` operation answers with these
// summaries (the rail learns other sessions' browser waits only from there).
let r5Sibling=false,r5Spaces=[];
const spaceOf=(id,waiting)=>({id:`owned_${id}`,sessionId:id,targetId:'project_layout',source:'owned',profileName:'Chromium',owner:'agent',connection:'connected',title:'Example',url:'https://www.example.com/',tabs:1,waiting});
const NATIVE_LABEL='임시 실제 PTY 워크룸',NATIVE_ACCOUNT_REFUSAL='이 호스트는 계정 선택을 지원하지 않습니다. 호스트 앱을 업데이트하세요.';
const page_html=(popout=false,label='배치 검증')=>`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
// These stubs return bounded JSON, including terminal reads and activity polls. Read a cloned body in
// the document so both transfer completion and failure are visible before replacing it. The app keeps
// its original fetch promise and response. WebKit can omit a Playwright request event during teardown.
const originalFetch=window.fetch.bind(window),layoutPending=new Map(),layoutFailed=[];
let layoutStarted=0;
window.fetch=(input,options)=>{
 const url=new URL(input instanceof Request?input.url:input,location.href);
 const response=originalFetch(input,options);
 if(url.origin!==location.origin||!url.pathname.startsWith('/api/'))return response;
 const id=++layoutStarted,request=(options?.method??(input instanceof Request?input.method:'GET'))+' '+url.pathname;
 layoutPending.set(id,request);
 void response.then(reply=>reply.clone().arrayBuffer()).then(
  ()=>layoutPending.delete(id),
  error=>{layoutPending.delete(id);layoutFailed.push({request,error:String(error)});});
 return response;
};
window.layoutApiState=()=>({started:layoutStarted,pending:[...layoutPending.values()],failed:layoutFailed});
// Tauri: runtime requests go to the stubbed routes below; the embedded browser opens at once and records every
// rectangle and hide the page asks for.
window.nativeOps=[];window.isTauri=true;window.layoutPopout=${popout};window.nativeOpened=false;
// What the page last asked the native view to do; status reads in between do not count.
window.lastView=()=>window.nativeOps.filter(o=>o.operation==='frame'||o.operation==='hide').at(-1);
window.__TAURI_INTERNALS__={transformCallback:()=>0,invoke:async(cmd,args)=>{
 if(cmd==='load_ports')return [{id:'project_layout',name:'배치 검증',folderPath:'/tmp/workroom-layout-fixture'}];
 if(cmd==='load_portal')return {};
 if(cmd==='agent_runtime_request'){const r=await fetch(args.path,{method:args.method,headers:{'Content-Type':'application/json'},body:args.body==null?undefined:JSON.stringify(args.body)});return {status:r.status,body:await r.json().catch(()=>null)};}
 if(cmd!=='workroom_browser_native')throw new Error('Not in this fixture: '+cmd);
 window.nativeOps.push({operation:args.operation,rect:args.rect});
 if(args.operation==='open')window.nativeOpened=true;
 if(window.layoutPopout&&!window.nativeOpened&&args.operation!=='availability')return {available:true,closed:true,preparing:false,url:'',profileKey:args.sessionId};
 const page={available:true,closed:false,preparing:false,url:'https://www.example.com/',targetId:'native_page',profileKey:args.sessionId,...(window.nativeTabs?{tabs:window.nativeTabs.map(t=>({profileKey:args.sessionId,...t})),tab:window.nativeActive||'main'}:{})};
 // Like native, every tab names its profile: without it an open read the six tabs as another profile's, closed them all and
 // waited on tabs this stub never drops, so 「이전 브라우저 창을 닫는 중」 replaced the owner line ~5 s later (seen in the r4+ux merge).
 return args.operation==='availability'?{available:true}:page;}};
import '/src/index.css';import '/src/workspaceDesign.css';import '/src/WorkroomSessionDirectory.css';
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
function Dialog(){const ref=React.useRef(null);React.useEffect(()=>{ref.current.showModal();},[]);
 return React.createElement('dialog',{ref,className:'workroom-session-dialog','aria-label':'워크룸'},
  React.createElement('header',{className:'workroom-session-dialog-header'},'이렇게만들었어요 · codex'),
  // The same wrapper as WorkroomSessionDirectory and the native QA: the panel is not the content's direct child.
  React.createElement('div',{className:'workroom-session-dialog-content'},React.createElement('fieldset',{className:'session-directory-view-controls'},
   React.createElement(AiTerminalPanel,{popout:true,projects:[{targetId:'project_layout',label:${JSON.stringify(label)}}],entry:{nonce:1,targetId:'project_layout',sessionId:'session_layout'},sessionScope:'browser-layout'}))));}
const layoutRoot=ReactDOM.createRoot(document.getElementById('root'));
window.unmountLayout=()=>layoutRoot.unmount();
${popout?`const {WorkroomPopoutApp}=await import('/src/WorkroomPopoutApp.tsx');
layoutRoot.render(React.createElement(WorkroomPopoutApp,{route:{sessionId:'session_layout',targetId:'project_layout',agent:'codex',bypassPermissions:false}}));`
:`layoutRoot.render(React.createElement(Dialog));`}
</script>`;
let workspace={id:'owned_layout',sessionId:session.id,targetId:session.targetId,profileId:'owned:session_layout',profileName:'Chromium',source:'owned',page:{id:'native_page',url:'https://www.example.com/',title:'Example'},owner:'human',epoch:1,observation:null,connection:'connected',profileVerification:'verified'};
let apiErrors=[];
// Serve synthetic API responses on the fixture's real origin. Fulfilling a polled
// fetch through DevTools during document replacement can produce a false WebKit CORS error.
async function replyApi(path,request,response){
 const send=(json,status=200)=>{
  if(!response.destroyed)response.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(json));
 };
 try{
  if(path==='/api/ports')return send([]);
  if(nativeMirror&&path==='/api/agent-runtime/workroom-teams')return send({teams:[]});
  if(path==='/api/agent-dialogue/control')return send({success:true,inside:false,deviceId:'layout-device',devices:[],unread:0,lastMessageAt:null});
  if(path==='/api/agent-runtime/terminals/history')return send({protocolVersion:'workroom-history-v1',storeInstanceId:'layout-history-store-001',restart:null});
  if(path==='/api/agent-runtime/terminals/images'){
   const parts=[];for await(const part of request)parts.push(part);
   const r=JSON.parse(Buffer.concat(parts).toString('utf8'));
   if(r.operation==='save-file'&&r.name==='layout-fixture.txt'&&r.data==='Zml4dHVyZQ=='){
    return send({kind:'file',path:'/tmp/atz-layout-fixture.txt',name:r.name,bytes:7});
   }
   if(r.operation==='save-file'&&r.name==='layout-rejected.txt'&&r.data==='Zml4dHVyZQ==')return send({error:'첨부를 저장하지 못했습니다.'},409);
   apiErrors.push('unexpected layout attachment request');return send({error:'Unexpected fixture request'},400);
  }
  if(path.endsWith('/targets'))return send({targets:[{targetId:'project_layout',label:nativeMirror?NATIVE_LABEL:'배치 검증'}],complete:true,protocolVersion:'agentstoz-tasks-v2'});
  if(path==='/api/agent-runtime/workroom-browser'||path.endsWith('/terminals')){
   const parts=[];
   for await(const part of request)parts.push(part);
   const r=JSON.parse(Buffer.concat(parts).toString('utf8'));
   if(path==='/api/agent-runtime/workroom-browser'){
    if(r.operation==='recoveries')return send({success:true,recoveries:[]});
    if(r.operation==='spaces')return send({success:true,spaces:r5Spaces});
    if(r.operation==='resume')workspace={...workspace,owner:'agent',observation:{id:'obs_layout',text:Array.from({length:60},(_,i)=>`[${i}] textbox draft`).join('\n')}};
    if(r.operation==='grant')return send({success:true,grant:'grant_layout',workspace});
    return send({success:true,workspace});
   }
   if(r.operation==='activity'){await new Promise(resolve=>setTimeout(resolve,300));return send({activity:{bootId:'00000000-0000-4000-8000-000000000001',cursor:1,reset:!r.after,sessions:[],events:[]}});}
   if(r.operation==='list')return send({sessions:nativeMirror||r5Sibling?[session,sibling]:[session]});
   const asked=r5Sibling&&r.sessionId===sibling.id?sibling:session;
   if(r.operation==='read')return send({session:asked,chunks:r.after===0?[{seq:1,text:'\x1b[H\x1b[2JWORKROOM_LAYOUT_TERMINAL_OK\r\n'}]:[],nextCursor:1,hasMore:false,truncated:false});
   if(r.operation==='accounts'&&nativeMirror)return send({success:false,error:NATIVE_ACCOUNT_REFUSAL},400);
   if(r.operation==='accounts')return send({accounts:{agent:'codex',selectedAccountId:'host-default',items:[{id:'host-default',agent:'codex',label:'Test CLI',authState:'unknown',checkedAt:null,loginState:'idle'}]}});
   if(r.operation==='workspace'){const answer=fixtureWorkspaceAnswer(r.workspace);if(answer.unexpected)apiErrors.push(`unmodelled workspace action ${answer.unexpected}`);return send(answer.body,answer.status);}
   return send({session:asked});
  }
  return send({connections:[],jobs:[],rateLimits:null});
 }catch(error){
  if(request.destroyed&&error?.code==='ECONNRESET')return;
  apiErrors.push(`fixture API ${path}: ${error.message}`);
  send({error:'Fixture API handler failed'},500);
 }
}
// Everything about the layout a person sees, measured in one go.
const measure=page=>page.evaluate(()=>{
 const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,width:r.width,height:r.height};};
 const content=document.querySelector('.workroom-session-dialog-content'),panel=document.querySelector('.workroom-session-dialog-content .ai-terminal-panel');
 const overflow=[content,panel].filter(Boolean).map(e=>e.scrollHeight-e.clientHeight);
 return {overflow:Math.max(0,...overflow),wide:document.documentElement.scrollWidth-innerWidth,viewport:innerHeight,
  surface:box('.workroom-browser-terminal .ai-terminal-surface'),stack:box('.workroom-browser-terminal'),browser:box('[data-testid=workroom-browser-panel]'),column:box('.workroom-browser-column'),slot:box('[data-testid=owned-browser-slot]'),
  panes:box('.workroom-browser-panes'),composer:box('[data-testid=workroom-command-composer]'),divider:box('[data-testid=workroom-browser-divider]'),
  share:Number(document.querySelector('[data-testid=workroom-browser-divider]')?.getAttribute('aria-valuenow')),
  views:[...document.querySelectorAll('.workroom-browser-tabs button')].map(b=>b.getAttribute('data-testid')),
  viewLabels:[...document.querySelectorAll('.workroom-browser-tabs button')].map(b=>b.textContent),last:window.lastView()};});
// The native view follows its slot a frame or more after a layout change; measure once it has caught up (it must).
const settled=async page=>{await page.waitForFunction(()=>{const l=window.lastView(),r=document.querySelector('[data-testid=owned-browser-slot]')?.getBoundingClientRect();
 return l?.operation==='frame'&&r&&[r.x,r.y,r.width,r.height].every((n,i)=>Math.abs(n-l.rect[i])<1);},undefined,{timeout:5000});return measure(page);};
const fontsLoaded=async page=>assert.deepEqual(await page.evaluate(async()=>Promise.all(['Manrope Variable','JetBrains Mono Variable'].map(async family=>{
 const faces=await document.fonts.load(`13px "${family}"`,'WORKROOM_LAYOUT_TERMINAL_OK');return faces.length>0&&faces.every(face=>face.status==='loaded');
}))),[true,true],'the actual packaged sans and mono fonts load before measuring layout');
try{for(const [name,engine] of Object.entries({chromium,webkit})){
 const browser=await engine.launch({headless:true});try{
  const page=await browser.newPage({viewport:{width:1512,height:982}}),errors=[];apiErrors=errors;page.on('pageerror',e=>errors.push(e.message));
  const gotoLayout=async url=>{
   if(page.url().startsWith(`${origin}/__layout`)){
    // Stop timers before navigating. Keep collecting page errors through cleanup and the next mount.
    await page.evaluate(()=>window.unmountLayout());
    let timer;
    const drain=async()=>{
     for(;;){
      const settled=await page.waitForFunction(()=>!window.layoutApiState().pending.length);
      await settled.dispose();
      const before=await page.evaluate(()=>window.layoutApiState());
      await Promise.all(serverPending.keys());
      const after=await page.evaluate(()=>window.layoutApiState());
      assert.deepEqual(after.failed,[],'Layout fixture API transfer failed');
      if(!after.pending.length&&!serverPending.size&&before.started===after.started)return;
     }
    };
    try{
     await Promise.race([drain(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Layout fixture requests did not drain')),5000);})]);
    }catch(error){
     const browser=await page.evaluate(()=>window.layoutApiState()).catch(()=>null);
     throw new Error(error.message+': '+JSON.stringify({server:[...serverPending.values()],browser}),{cause:error});
    }finally{clearTimeout(timer);}
   }
   return page.goto(url);
  };
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/__layout')return route.fulfill({contentType:'text/html',body:page_html(url.searchParams.get('shell')==='popout',nativeMirror?NATIVE_LABEL:undefined)});
   return route.continue();
  });
  try{
  await gotoLayout(`${origin}/__layout`);await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));
  await fontsLoaded(page);
  const base=await measure(page);
  // Controls are found by data-testid and state is read from data attributes; the Korean view labels get one smoke check.
  await page.getByTestId('workroom-browser-toggle').click();await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
  // A workspace is attached (any owner: the second engine starts from the first one's last, AI-held workspace).
  await page.locator('[data-testid=workroom-browser-panel]:not([data-owner=""])').waitFor();
  let m=await settled(page);
  assert.deepEqual(m.views,['workroom-browser-view-terminal','workroom-browser-toggle','workroom-browser-only'],'one switch, no duplicate browser view and no separate collapse');
  assert.deepEqual(m.viewLabels,['터미널','나란히','브라우저'],'smoke: the three views keep their Korean labels');
  // A short window already scrolls for the terminal's key rows; the browser must not add to it.
  assert(m.overflow<=base.overflow+2,`${name}: the split view scrolls no further than the terminal view (${m.overflow}px, terminal ${base.overflow}px)`);
  assert(m.slot.top>=0&&m.slot.bottom<=m.viewport,`${name}: the whole page slot is on screen, so the native page shows`);
  assert(Math.abs(m.stack.top-m.browser.top)<=2&&Math.abs(m.stack.bottom-m.column.bottom)<=2&&m.surface.height>=160,`${name}: the page column including its height handle stands beside the whole terminal stack (terminal ${Math.round(m.surface.height)}px, stack ${Math.round(m.stack.top)}–${Math.round(m.stack.bottom)}, column ${Math.round(m.column.top)}–${Math.round(m.column.bottom)})`);
  assert(m.composer.left<m.browser.left&&m.composer.right<=m.browser.left,`${name}: the composer sits in the terminal column`);
  assert(m.slot.height>=m.browser.height*0.5,`${name}: the page gets most of the panel (page ${Math.round(m.slot.height)} of ${Math.round(m.browser.height)}px)`);
  assert(m.composer.top+120<=m.viewport,`${name}: the composer's input stays on screen`);
  assert.deepEqual(m.last.rect.map(Math.round),[m.slot.left,m.slot.top,m.slot.width,m.slot.height].map(Math.round),`${name}: the native page is placed exactly on its slot`);
  const split=m;
  const assertDividerRange=async(handle,label)=>{
   const values=await handle.evaluate(node=>['aria-valuemin','aria-valuenow','aria-valuemax'].map(key=>Number(node.getAttribute(key))));
   assert(values.every(Number.isFinite)&&values[0]<=values[1]&&values[1]<=values[2],`${name}: ${label} exposes a current value within its accessible range (${values.join(', ')})`);
  };
  checks.push(`${name}: split view fits the dialog, terminal ${Math.round(m.surface.height)}px beside a ${Math.round(m.slot.height)}px page, composer visible`);
  // The divider: the native page hides while dragging (it would take the pointer) and returns on its new slot.
  const divider=await page.getByTestId('workroom-browser-divider').boundingBox(),y=divider.y+divider.height/2;
  await page.mouse.move(divider.x+divider.width/2,y);await page.mouse.down();await page.mouse.move(m.panes.left+m.panes.width*0.35,y,{steps:6});
  await page.waitForFunction(()=>window.lastView()?.operation==='hide');
  await page.mouse.up();
  const dragged=await settled(page),share=dragged.stack.width/dragged.panes.width;
  assert(share>0.3&&share<0.4,`${name}: dragging the divider gives the terminal about 35% (got ${Math.round(share*100)}%)`);
  const middle=box=>box.left+box.width/2,pointer=m.panes.left+m.panes.width*0.35;
  assert(Math.abs(middle(dragged.divider)-pointer)<=2,`${name}: the divider stays under the pointer (divider ${Math.round(middle(dragged.divider))}px, pointer ${Math.round(pointer)}px)`);
  assert.deepEqual(dragged.last.rect.map(Math.round),[dragged.slot.left,dragged.slot.top,dragged.slot.width,dragged.slot.height].map(Math.round));
  assert.equal(Math.round(await page.evaluate(()=>JSON.parse(localStorage.getItem('agentstoz.workroomBrowserSplit')??'{}').session_layout)),dragged.share,`${name}: the width is remembered`);
  // Either side can be dragged down to its floor (terminal min(160px,25%), page min(220px,30%)), and no further: the
  // divider stops where the columns stop instead of running ahead of them, and its value is the width shown.
  const drag=async x=>{const d=await page.getByTestId('workroom-browser-divider').boundingBox();await page.mouse.move(middle({left:d.x,width:d.width}),y);await page.mouse.down();await page.mouse.move(x,y,{steps:6});await page.mouse.up();return settled(page);};
  const narrow=await drag(m.panes.left+10),terminalFloor=Math.max(narrow.panes.width*.15,Math.min(160,narrow.panes.width*0.25));
  assert(Math.abs(narrow.stack.width-terminalFloor)<=2,`${name}: dragged far left, the terminal shrinks to its ${Math.round(terminalFloor)}px floor (got ${Math.round(narrow.stack.width)}px)`);
  assert(Math.abs(narrow.share-narrow.stack.width/narrow.panes.width*100)<=1,`${name}: the divider's value is the terminal's real share (${narrow.share}%)`);
  const wide=await drag(m.panes.right-10),pageFloor=Math.min(220,wide.panes.width*0.3);
  assert(Math.abs(wide.browser.width-pageFloor)<=2,`${name}: dragged far right, the page shrinks to its ${Math.round(pageFloor)}px floor (got ${Math.round(wide.browser.width)}px)`);
  assert(Math.abs(wide.share-wide.stack.width/wide.panes.width*100)<=1&&middle(wide.divider)<wide.browser.left,`${name}: the divider stops at the page's floor (${wide.share}%)`);
  assert.deepEqual(wide.last.rect.map(Math.round),[wide.slot.left,wide.slot.top,wide.slot.width,wide.slot.height].map(Math.round),`${name}: the native page follows the narrowest page`);
  await page.getByTestId('workroom-browser-divider').focus();await page.keyboard.press('Home');
  assert.equal(await page.getByTestId('workroom-browser-divider').getAttribute('aria-valuenow'),String(narrow.share),`${name}: Home gives the terminal its narrowest width`);
  await assertDividerRange(page.getByTestId('workroom-browser-divider'),'width Home');
  await page.keyboard.press('End');
  assert.equal(await page.getByTestId('workroom-browser-divider').getAttribute('aria-valuenow'),String(wide.share),`${name}: End gives the page its narrowest width`);
  await assertDividerRange(page.getByTestId('workroom-browser-divider'),'width End');
  await page.getByTestId('workroom-browser-divider').dblclick();assert.equal(await page.getByTestId('workroom-browser-divider').getAttribute('aria-valuenow'),'50');
  checks.push(`${name}: the divider follows the pointer to each side's floor (terminal ${Math.round(narrow.stack.width)}px, page ${Math.round(wide.browser.width)}px), hides the native page while dragging and remembers the width`);
  // Resizing the window keeps the chosen share, and the native page follows its slot to the new size.
  for(const viewport of [{width:1180,height:760},{width:1512,height:982}]){
   await page.setViewportSize(viewport);
   const resized=await settled(page);
   assert(Math.abs(resized.stack.width/resized.panes.width-0.5)<=0.01,`${name}: at ${viewport.width}x${viewport.height} the split stays half and half`);
   assert(resized.slot.top>=0&&resized.slot.bottom<=resized.viewport&&resized.slot.right<=viewport.width,`${name}: at ${viewport.width}x${viewport.height} the whole page is on screen`);
   assert.deepEqual(resized.last.rect.map(Math.round),[resized.slot.left,resized.slot.top,resized.slot.width,resized.slot.height].map(Math.round),`${name}: at ${viewport.width}x${viewport.height} the native page sits on its slot`);
  }
  checks.push(`${name}: resizing the window keeps the split and moves the native page with its slot`);
  await page.getByTestId('workroom-browser-only').click();await page.waitForFunction(()=>window.lastView()?.operation==='frame'&&window.lastView().rect[2]>900);
  m=await settled(page);
  assert(m.overflow<=base.overflow+2&&m.composer.top<m.viewport,`${name}: the browser view scrolls no further than the terminal view (${m.overflow}px)`);
  assert(m.slot.width>=split.slot.width*1.8&&m.slot.top>=0&&m.slot.bottom<=m.viewport,`${name}: the browser view gives the page the full width, all of it on screen (${Math.round(m.slot.width)}px wide)`);
  assert(m.composer.top>=m.browser.bottom&&m.composer.bottom<=m.viewport,`${name}: the composer stays under the page`);
  assert(m.slot.height>=m.browser.height*0.5,`${name}: the browser view gives the page most of the panel (page ${Math.round(m.slot.height)} of ${Math.round(m.browser.height)}px)`);
  assert.equal(await page.locator('.xterm').count(),1,'the hidden terminal stays mounted');
  await page.setViewportSize({width:1180,height:760});m=await settled(page);
  assert(m.slot.top>=0&&m.slot.bottom<=m.viewport&&m.slot.width>=m.panes.width*0.9,`${name}: a smaller window still gives the browser view the full width, on screen (${Math.round(m.slot.width)}px)`);
  await page.setViewportSize({width:1512,height:982});await settled(page);
  checks.push(`${name}: browser-only view fills the dialog with the terminal still mounted, and follows a window resize`);
  await page.setViewportSize({width:800,height:900});await page.getByTestId('workroom-browser-toggle').click();await page.waitForTimeout(300);
  m=await measure(page);assert(m.wide<=0,`${name}: no sideways page scroll at 800px (${m.wide}px)`);
  checks.push(`${name}: no sideways page scroll at 800px`);
  // The actual 800px user complaint: both axes must move by a useful amount, not a ~22px range. Pointer input goes
  // through the real browser; synthetic dispatch cannot establish pointer capture or prove native-view shielding.
  const smallStart=await settled(page),dragSmall=async x=>{const d=await page.getByTestId('workroom-browser-divider').boundingBox();await page.mouse.move(d.x+d.width/2,d.y+d.height/2);await page.mouse.down();await page.mouse.move(x,d.y+d.height/2,{steps:6});await page.mouse.up();return settled(page);};
  const smallLeft=await dragSmall(smallStart.panes.left+50),smallRight=await dragSmall(smallStart.panes.right-50);
  assert(smallRight.divider.left-smallLeft.divider.left>=80,`${name}: at 800px horizontal drag travels at least 80px, not a nearly fixed split`);
  await page.getByTestId('workroom-browser-divider').dblclick();await settled(page);
  const heightHandle=page.getByTestId('workroom-browser-height-divider');await heightHandle.waitFor();
  const beforeHeight=await settled(page),h=await heightHandle.boundingBox();
  await page.mouse.move(h.x+h.width/2,h.y+h.height/2);await page.mouse.down();await page.mouse.move(h.x+h.width/2,h.y-120,{steps:6});
  await page.waitForFunction(()=>window.lastView()?.operation==='hide');await page.mouse.up();
  const manualHeight=await settled(page);assert(beforeHeight.slot.height-manualHeight.slot.height>=60,`${name}: vertical drag visibly shortens the page by at least 60px`);
  assert(manualHeight.slot.height>=200&&manualHeight.slot.bottom<=manualHeight.viewport,`${name}: manually resized page stays at least 200px and inside the window`);
  assert.deepEqual(manualHeight.last.rect.map(Math.round),[manualHeight.slot.left,manualHeight.slot.top,manualHeight.slot.width,manualHeight.slot.height].map(Math.round),`${name}: the native rectangle follows manual height`);
  await page.getByTestId('workroom-browser-view-terminal').click();await page.getByTestId('owned-browser-slot').waitFor({state:'detached'});await page.getByTestId('workroom-browser-toggle').click();
  assert(Math.abs((await settled(page)).slot.height-manualHeight.slot.height)<=2,`${name}: collapsing and reopening preserves the chosen browser height`);
  for(const key of ['Home','End']){await heightHandle.focus();await page.keyboard.press(key);await settled(page);await assertDividerRange(heightHandle,`height ${key}`);}
  await heightHandle.dblclick();const automatic=await settled(page);assert(Math.abs(automatic.slot.height-beforeHeight.slot.height)<=2,`${name}: double-click restores the default page height`);
  await assertDividerRange(heightHandle,'automatic height');
  assert.equal(await page.locator('.xterm').count(),1,`${name}: two-axis resize never remounts the retained terminal`);
  checks.push(`${name}: an 800px window supports useful horizontal and vertical pointer resize, preserves manual height across collapse and restores automatic sizing`);
  // K1: Escape in the address field belongs to the field. It restores the address and leaves, and the Workroom dialog
  // around it stays open.
  {const address=page.getByTestId('owned-browser-address'),before=await address.inputValue();
   await address.click();if(await address.isEditable())await page.keyboard.type('never opened');await page.keyboard.press('Escape');await page.waitForTimeout(100);
   assert.equal(await page.locator('dialog.workroom-session-dialog[open]').count(),1,`${name}: Escape in the address field leaves the Workroom dialog open`);
   assert.equal(await address.inputValue(),before,`${name}: Escape restores the address`);
   assert.equal(await address.evaluate(e=>document.activeElement===e),false,`${name}: Escape leaves the address field`);}
  checks.push(`${name}: Escape in the address field restores it and leaves the Workroom dialog open`);
  // The native QA's calibrated 800x814 CSS viewport: AI control with a page observation and the access grant added
  // to the composer. The composer grows; the page must stay whole on screen rather than stretch with the stack.
  await page.setViewportSize({width:800,height:814});await page.evaluate(()=>localStorage.setItem('portmanager-workroom-font-size','16'));
  workspace={...workspace,owner:'human',observation:null};
  await page.getByTestId('workroom-browser-handoff').waitFor();await page.getByTestId('workroom-browser-handoff').click();
  await page.getByTestId('workroom-browser-handoff-chip').waitFor();
  assert.equal(await page.locator('textarea').evaluateAll(nodes=>nodes.some(node=>/grant=|workspaceId=/.test(node.value))),false,`${name}: access remains in the composer chip`);
  await page.getByTestId('workroom-command-composer').locator('textarea').fill(Array.from({length:30},()=> '화면을 확인한 뒤 변경 내용을 설명해 주세요.').join('\n'));
  m=await settled(page).catch(()=>measure(page));
  // Not by luck of where the draft scrolled the Workroom: the Workroom does not scroll at all, the terminal column does.
  assert(m.overflow<=2,`${name}: the Workroom itself does not scroll in the native QA window (${m.overflow}px)`);
  assert(m.slot.top>=0&&m.slot.bottom<=m.viewport,`${name}: with AI control, an observation and the grant draft, the whole slot stays on screen (slot ${Math.round(m.slot.top)}–${Math.round(m.slot.bottom)} of ${m.viewport})`);
  assert(m.composer.top>=m.stack.top-1&&m.slot.height>=200,`${name}: the page keeps a usable height (${Math.round(m.slot.height)}px)`);
  assert(m.last.operation==='frame',`${name}: the native page is shown, not hidden`);
  assert.deepEqual(m.last.rect.map(Math.round),[m.slot.left,m.slot.top,m.slot.width,m.slot.height].map(Math.round),`${name}: the native page is placed exactly on its slot`);
  checks.push(`${name}: in the native QA window the page stays whole on screen through AI control and a long draft (${Math.round(m.slot.height)}px page)`);
  if(process.env.LAYOUT_DEBUG)console.error(name,JSON.stringify({slot:m.slot,panes:m.panes,stack:m.stack,browser:m.browser,composer:m.composer,overflow:m.overflow,viewport:m.viewport,scroll:await page.evaluate(()=>document.querySelector('.workroom-session-dialog-content').scrollTop),frameTop:await page.evaluate(()=>document.querySelector('.workroom-browser-frame').getBoundingClientRect().top),body:await page.evaluate(()=>[...document.querySelector('.ai-terminal-body').children].map(e=>e.className+':'+Math.round(e.getBoundingClientRect().height))),chain:await page.evaluate(()=>{const out=[];for(let e=document.querySelector('.workroom-browser-frame');e;e=e.parentElement){const r=e.getBoundingClientRect();out.push(`${e.tagName}.${String(e.className).split(' ')[0]} top=${Math.round(r.top)} h=${Math.round(r.height)} sh=${e.scrollHeight} ch=${e.clientHeight} st=${e.scrollTop}`);}return out;})}));
  // The native QA's own chrome at its calibrated 800x814, mounted the way it mounts: a 16px font before the first paint,
  // two running Workrooms, its project label, no team, the host's account refusal in the head, the person's draft and the
  // composer's grant chip. The native page cannot scroll with the Workroom, so every box that clips it must hold the
  // frame without scrolling; before 2026-10-28 this chrome overflowed the body by 31px and the restored native window
  // left the page 29px over the trusted UI.
  nativeMirror=true;workspace={...workspace,owner:'human',observation:null};
  await page.evaluate(()=>{localStorage.removeItem('agentstoz.workroomBrowserHeight');localStorage.removeItem('agentstoz.workroomBrowserSplit');localStorage.setItem('portmanager-workroom-font-size','16');});
  await page.setViewportSize({width:800,height:814});await gotoLayout(`${origin}/__layout`);
  await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));await fontsLoaded(page);
  await page.locator('[data-testid=cli-account-picker] [role=status]').first().waitFor();
  assert.equal(await page.locator('[data-session-id]').count()>=2,true,`${name}: the native mirror lists both running Workrooms`);
  await page.getByTestId('workroom-browser-toggle').click();await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
  await page.getByTestId('workroom-command-composer').locator('textarea').fill('이 페이지에서 확인한 내용을 정리해 주세요. 아직 보내지 않은 사람의 초안');
  await page.getByTestId('workroom-browser-handoff').click();await page.getByTestId('workroom-browser-handoff-chip').waitFor();
  // Each part is checked against its own clipping ancestors' padding boxes and the viewport, and every scroller's excess.
  const nativeChrome=async label=>{const m=await settled(page),state=await page.evaluate(()=>{
   const box=e=>{const r=e.getBoundingClientRect();return {top:r.top,left:r.left,bottom:r.bottom,right:r.right};};
   const parts={frame:'.workroom-browser-frame',panel:'[data-testid=workroom-browser-panel]',slot:'[data-testid=owned-browser-slot]',heightHandle:'[data-testid=workroom-browser-height-divider]'},outside=[];
   for(const [part,selector] of Object.entries(parts)){const node=document.querySelector(selector);if(!node){outside.push(`${part} missing`);continue;}const r=box(node),clips=[{name:'viewport',top:0,left:0,bottom:innerHeight,right:innerWidth}];
    for(let e=node.parentElement;e;e=e.parentElement){const s=getComputedStyle(e);if(s.display==='contents'||(s.overflowX==='visible'&&s.overflowY==='visible'))continue;const b=e.getBoundingClientRect(),top=b.top+e.clientTop,left=b.left+e.clientLeft;clips.push({name:`${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}`,top,left,bottom:top+e.clientHeight,right:left+e.clientWidth});}
    for(const c of clips)if(r.top<c.top-.5||r.left<c.left-.5||r.bottom>c.bottom+.5||r.right>c.right+.5)outside.push(`${part} ${JSON.stringify(r)} outside ${c.name} ${JSON.stringify(c)}`);}
   const scrollers=Object.fromEntries(['.workroom-session-dialog-content','.ai-terminal-panel','.ai-terminal-workspace','.ai-terminal-body'].map(s=>{const e=document.querySelector(s);return [s,e?{excess:e.scrollHeight-e.clientHeight,scrollTop:e.scrollTop}:null];}));
   // One row: every visible header control overlaps every other one vertically.
   const header=document.querySelector('.ai-terminal-body > .ai-terminal-current'),controls=[...(header?.querySelectorAll(':scope > *, :scope > .ai-terminal-view-controls > *')??[])].filter(e=>e.getClientRects().length&&!e.classList.contains('ai-terminal-view-controls')).map(e=>e.getBoundingClientRect());
   return {outside,scrollers,headerRows:controls.length&&Math.max(...controls.map(r=>r.top))<Math.min(...controls.map(r=>r.bottom))?1:controls.length?2:0};});
   assert(Object.values(state.scrollers).every(s=>s&&s.excess<=2),`${name}: ${label}: no Workroom box scrolls around the native page ${JSON.stringify(state.scrollers)}`);
   assert.deepEqual(state.outside,[],`${name}: ${label}: the frame, page panel, slot and height handle stay inside every clipping box`);
   assert(m.slot.height>=200,`${name}: ${label}: the page keeps its 200px floor (${Math.round(m.slot.height)}px)`);
   assert.deepEqual(m.last.rect.map(Math.round),[m.slot.left,m.slot.top,m.slot.width,m.slot.height].map(Math.round),`${name}: ${label}: the native page is placed exactly on its slot`);
   assert.equal(state.headerRows,1,`${name}: ${label}: with the page open the session header keeps one row`);
   await assertDividerRange(page.getByTestId('workroom-browser-divider'),`${label} width`);await assertDividerRange(page.getByTestId('workroom-browser-height-divider'),`${label} height`);
   return m;};
  const nativeDefault=await nativeChrome('native QA default');
  // The automatic height is the panel's unrounded height and its maximum a floor, so a fraction at or above .5 once put
  // aria-valuenow one above aria-valuemax (965 > 964 in the native probe). A few window heights land on such fractions.
  for(const height of [817,821,826,830,843]){await page.setViewportSize({width:800,height});await settled(page);await assertDividerRange(page.getByTestId('workroom-browser-height-divider'),`automatic height at 800x${height}`);}
  await page.setViewportSize({width:800,height:814});await settled(page);
  // The native fixture's resize round trip: a taller window, both keyboard axes, both double-click resets, then back.
  await page.setViewportSize({width:800,height:1214});await nativeChrome('native QA expanded');
  await page.getByTestId('workroom-browser-divider').focus();await page.keyboard.press('Home');
  await page.getByTestId('workroom-browser-height-divider').focus();await page.keyboard.press('Home');await nativeChrome('native QA minimum manual height');
  await page.keyboard.press('End');await nativeChrome('native QA maximum manual height');
  await page.getByTestId('workroom-browser-divider').dblclick();await page.getByTestId('workroom-browser-height-divider').dblclick();
  await page.setViewportSize({width:800,height:814});const nativeRestored=await nativeChrome('native QA restored');
  assert(['top','left','width','height'].every(k=>Math.abs(nativeRestored.slot[k]-nativeDefault.slot[k])<=2),`${name}: the restored native QA window puts the page back where it was (${JSON.stringify({before:nativeDefault.slot,after:nativeRestored.slot})})`);
  if(process.env.LAYOUT_DEBUG)console.error(name,'native mirror',JSON.stringify({slot:nativeDefault.slot,body:await page.evaluate(()=>[...document.querySelector('.ai-terminal-body').children].map(e=>e.className.split(' ')[0]+':'+Math.round(e.getBoundingClientRect().height)))}));
  checks.push(`${name}: the native QA chrome at 800x814 (two Workrooms, account refusal, grant chip) fits every clipping box with a ${Math.round(nativeDefault.slot.height)}px page through the resize round trip`);
  nativeMirror=false;
  // Installed standalone windows use WorkroomPopoutApp -> WorkroomDeviceSwitch -> its visible content div -> panel.
  // A direct dialog/fieldset panel cannot catch a missing flex-height link in this actual production wrapper stack.
  await page.setViewportSize({width:1120,height:780});
  await page.evaluate(()=>{localStorage.removeItem('agentstoz.workroomBrowserHeight');localStorage.removeItem('agentstoz.workroomBrowserSplit');});
  workspace={...workspace,owner:'human',observation:null};
  await gotoLayout(`${origin}/__layout?shell=popout`);
  await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));
  await fontsLoaded(page);
  const inspectPopout=()=>page.evaluate(()=>{
   const rect=selector=>{const node=document.querySelector(selector),r=node?.getBoundingClientRect();return r?{top:r.top,bottom:r.bottom,width:r.width,height:r.height}:null;};
   const shell=document.querySelector('[data-testid=workroom-popout-window]'),wrapper=shell?.querySelector(':scope > .workroom-device-content:not([hidden])'),panel=wrapper?.querySelector(':scope > .ai-terminal-panel');
   const maxOverflow=Math.max(0,document.documentElement.scrollHeight-innerHeight,...[shell,wrapper,panel].filter(Boolean).map(node=>node.scrollHeight-node.clientHeight));
   return {viewport:innerHeight,shell:rect('[data-testid=workroom-popout-window]'),wrapper:rect('.workroom-popout > .workroom-device-content:not([hidden])'),panel:rect('.workroom-popout > .workroom-device-content:not([hidden]) > .ai-terminal-panel'),
    slot:rect('[data-testid=owned-browser-slot]'),composer:rect('[data-testid=workroom-command-composer]'),overflow:maxOverflow,
    hiddenBranch:!!shell?.querySelector(':scope > .workroom-device-content[hidden]')&&getComputedStyle(shell.querySelector(':scope > .workroom-device-content[hidden]')).display==='none',
    height:document.querySelector('[data-testid=workroom-browser-height-divider]')?.getAttribute('aria-disabled')};
  });
  const assertPopout=async(label)=>{
   const layout=await inspectPopout();
   assert(layout.wrapper&&layout.panel&&layout.hiddenBranch,`${name}: ${label} uses the real visible DeviceSwitch wrapper and keeps the other branch hidden`);
   assert(layout.shell.height===layout.viewport&&layout.wrapper.height>=layout.shell.height-18&&Math.abs(layout.panel.height-layout.wrapper.height)<=1,`${name}: ${label} passes the viewport height through every standalone wrapper ${JSON.stringify(layout)}`);
   assert(layout.overflow<=2,`${name}: ${label} has no outer/panel scroll that could hide the composer or native page ${JSON.stringify(layout)}`);
   assert(layout.slot.height>=200&&layout.slot.top>=0&&layout.slot.bottom<=layout.viewport,`${name}: ${label} preserves the 200px page floor fully inside the window ${JSON.stringify(layout)}`);
   assert(layout.composer.top>=layout.slot.bottom&&layout.composer.bottom<=layout.viewport,`${name}: ${label} keeps the whole composer below the page and on screen ${JSON.stringify(layout)}`);
   return layout;
  };
  await page.getByTestId('workroom-browser-only').click();await page.getByTestId('owned-browser-slot').waitFor();
  // No existing page: even the address/empty state must fill the bounded standalone layout, not an intrinsic 200px block.
  await page.waitForFunction(()=>document.querySelector('[data-testid=workroom-browser-height-divider]')?.hasAttribute('aria-valuemax'));
  await assertPopout('1120x780 empty browser');
  // ux-c (2026-12-01): the first view leads with this task's page. Back, forward and reload are already in the bar
  // (disabled, saying why), the source is a quiet 「내 Chrome으로 열기」 link instead of a two-button switch, and the body
  // does not ask to pick from below when nothing is listed below.
  {const empty=page.getByTestId('workroom-browser-empty');await empty.waitFor();
   for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload']){
    assert.equal(await page.getByTestId(id).count(),1,`${name}: the empty browser's bar has ${id}`);
    assert.equal(await page.getByTestId(id).isDisabled(),true,`${name}: ${id} is disabled before the first page`);
    assert.equal(await page.getByTestId(id).getAttribute('title'),'페이지를 연 뒤 쓸 수 있습니다',`${name}: ${id} says why it is off`);}
   for(const id of ['workroom-browser-source-owned','workroom-browser-source-chrome'])assert.equal(await page.getByTestId(id).count(),0,`${name}: the first view has no ${id} switch button`);
   assert.equal(await page.getByTestId('workroom-browser-open-my-chrome').isVisible(),true,`${name}: switching to My Chrome stays one press away`);
   const chips=await empty.locator('[data-testid=workroom-browser-suggestion],[data-testid=workroom-browser-recent]').count(),text=await empty.innerText();
   if(!chips)assert.equal(text.includes('아래에서 고르세요'),false,`${name}: with nothing listed the body does not say 「아래에서 고르세요」`);
   if(process.env.UX_SHOTS)await page.screenshot({path:`${process.env.UX_SHOTS}/${name}-popout-empty-1120x780.png`});}
  checks.push(`${name}: the empty browser keeps back/forward/reload (disabled with a reason), offers My Chrome as a link and drops 「아래에서 고르세요」 with nothing below`);
  checks.push(`${name}: actual standalone popout wrapper stack fits the empty browser and whole composer at 1120x780`);
  await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
  await settled(page);const laptopPopout=await assertPopout('1120x780 connected browser');
  await page.setViewportSize({width:3440,height:1440});await settled(page);
  const largePopout=await assertPopout('3440x1440 connected browser');
  assert(largePopout.slot.height>=laptopPopout.slot.height+300,`${name}: enlarging the actual popout grows page height, not just width (${laptopPopout.slot.height} -> ${largePopout.slot.height})`);
  // An enabled separator omits aria-disabled; only an exhausted range emits aria-disabled="true".
  assert([null,'false'].includes(largePopout.height),`${name}: the enlarged standalone popout does not disable vertical resizing`);
  const popoutHandle=page.getByTestId('workroom-browser-height-divider'),handleBox=await popoutHandle.boundingBox();
  await popoutHandle.focus();assert.equal(await popoutHandle.evaluate(node=>document.activeElement===node),true,`${name}: the enabled standalone height separator receives focus`);
  await assertDividerRange(popoutHandle,'standalone height');
  await page.mouse.move(handleBox.x+handleBox.width/2,handleBox.y+handleBox.height/2);await page.mouse.down();await page.mouse.move(handleBox.x+handleBox.width/2,handleBox.y-100,{steps:6});await page.mouse.up();await settled(page);
  const resizedPopout=await assertPopout('manually resized standalone browser');
  assert(largePopout.slot.height-resizedPopout.slot.height>=60,`${name}: the actual standalone height handle visibly resizes the page`);
  await popoutHandle.dblclick();await settled(page);
  assert(Math.abs((await assertPopout('restored automatic standalone browser')).slot.height-largePopout.slot.height)<=2,`${name}: double-click restores automatic height in the actual popout`);
  await page.setViewportSize({width:1120,height:780});await settled(page);await assertPopout('restored laptop standalone browser');
  assert.equal(await page.locator('.xterm').count(),1,`${name}: standalone window and browser resize keep one terminal mounted`);
  checks.push(`${name}: actual standalone popout grows vertically from laptop to 3440x1440, supports height drag/reset and returns with its native slot/composer on screen`);
  // Keyboard focus through the view switch and the one-row session header. The person's own Chrome has no address
  // field to receive focus, so the pressed view button must keep it across layout changes.
  await page.setViewportSize({width:1280,height:900});
  await page.evaluate(()=>{localStorage.removeItem('agentstoz.workroomBrowserHeight');localStorage.removeItem('agentstoz.workroomBrowserSplit');localStorage.removeItem('portmanager-workroom-font-size');});
  workspace={...workspace,owner:'human',observation:null};
  await gotoLayout(`${origin}/__layout`);await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));await fontsLoaded(page);
  await page.getByTestId('workroom-browser-toggle').click();await page.getByTestId('workroom-browser-open-my-chrome').click();
  await page.locator('[data-testid=workroom-browser-panel][data-source=chrome]').waitFor();
  const viewButton={terminal:'workroom-browser-view-terminal',split:'workroom-browser-toggle',browser:'workroom-browser-only'};
  const focusedId=()=>page.evaluate(()=>document.activeElement?.getAttribute('data-testid')??document.activeElement?.tagName??null);
  const chooseByKeyboard=async view=>{await page.getByTestId(viewButton[view]).focus();await page.keyboard.press('Enter');
   await page.waitForFunction(view=>document.querySelector('[data-testid=workroom-browser-frame]')?.getAttribute('data-layout')===view,view);
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));return focusedId();};
  let from='split';
  for(const view of ['browser','split','terminal','browser','terminal','split']){
   assert.equal(await chooseByKeyboard(view),viewButton[view],`${name}: with the person's Chrome, Enter on the ${view} view from the ${from} view keeps keyboard focus on that button`);from=view;}
  // The built-in browser still hands focus to its address field when a page view opens.
  await page.getByTestId('workroom-browser-source-owned').click();await page.getByTestId('owned-browser-address').waitFor();
  assert.equal(await chooseByKeyboard('browser'),'owned-browser-address',`${name}: the built-in browser's full-page view focuses its address field`);
  assert.equal(await chooseByKeyboard('terminal'),viewButton.terminal,`${name}: leaving the full-page view keeps focus on the terminal view's button`);
  assert.equal(await chooseByKeyboard('split'),'owned-browser-address',`${name}: the built-in browser's split view focuses its address field`);
  await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
  await page.locator('[data-testid=workroom-browser-panel]:not([data-owner=""])').waitFor();
  // Each header control reached by keyboard (WebKit tabs to buttons with Option) shows its whole 2px ring and 2px
  // offset inside the header's scrollport, both when the controls fit and when the 800px header scrolls sideways.
  // ux-a (2026-12-01): a pop-out at least 880px wide is the desk rail, whose header holds 「다시 시작」 and 「⋯」
  // (.ai-terminal-rail-head) in place of the view controls; a narrower one keeps the view controls. Both get the ring check.
  const headerRings=async()=>{const {rail,ids}=await page.evaluate(()=>({rail:!!document.querySelector('.ai-terminal-panel[data-desk-chrome=on]'),
    ids:[...document.querySelectorAll('.ai-terminal-body > .ai-terminal-current :is(.ai-terminal-view-controls, .ai-terminal-rail-head) button')].filter(e=>e.getClientRects().length&&!e.disabled&&e.getAttribute('data-testid')).map(e=>e.getAttribute('data-testid'))}));
   if(rail)assert.deepEqual(ids,['workroom-restart','workroom-header-menu'],`${name}: the desk rail's session header shows 다시 시작 and ⋯ (${ids.join(', ')})`);
   else assert(ids.length>=3,`${name}: the session header shows its view controls (${ids.join(', ')})`);
   const tab=name==='webkit'?'Alt+Tab':'Tab',back=name==='webkit'?'Alt+Shift+Tab':'Shift+Tab',out=[];
   for(const id of ids){await page.getByTestId(id).focus();await page.keyboard.press(back);await page.evaluate(()=>{document.querySelector('.ai-terminal-body > .ai-terminal-current').scrollLeft=0;});await page.keyboard.press(tab);
    out.push(await page.evaluate(id=>{const header=document.querySelector('.ai-terminal-body > .ai-terminal-current'),e=document.activeElement,b=header.getBoundingClientRect(),r=e.getBoundingClientRect(),s=getComputedStyle(e),ring=parseFloat(s.outlineWidth)+parseFloat(s.outlineOffset),left=b.left+header.clientLeft,top=b.top+header.clientTop;
     return {id,active:e.getAttribute('data-testid'),keyboard:e.matches(':focus-visible'),ring,clip:[r.left-ring-left,left+header.clientWidth-r.right-ring,r.top-ring-top,top+header.clientHeight-r.bottom-ring].map(n=>Math.round(n*100)/100)};},id));}
   return out;};
  for(const viewport of [{width:1280,height:900},{width:800,height:814}]){
   await page.setViewportSize(viewport);await settled(page);
   for(const ring of await headerRings()){
    assert(ring.active===ring.id&&ring.keyboard&&ring.ring>=4,`${name}: at ${viewport.width}px the keyboard reaches ${ring.id} with its focus ring ${JSON.stringify(ring)}`);
    assert(ring.clip.every(n=>n>=-.5),`${name}: at ${viewport.width}px ${ring.id}'s whole focus ring shows inside the session header ${JSON.stringify(ring)}`);}
  }
  checks.push(`${name}: keyboard focus stays on the pressed view button across all six view changes, and every session header control shows its whole focus ring at 1280px and 800px`);
  // ux-c (2026-12-01), the person's side of the browser at the audit's two laptop sizes: one owner line, a toolbar that
  // keeps its shape with no empty band over it, every tab reachable, an occupancy badge that covers nothing, and the
  // full-page view without hidden rows under the composer.
  for(const viewport of [{width:1280,height:800},{width:1000,height:700}]){
   const at=`${name} ${viewport.width}x${viewport.height}`,shot=async label=>{if(process.env.UX_SHOTS)await page.screenshot({path:`${process.env.UX_SHOTS}/${name}-${viewport.width}x${viewport.height}-${label}.png`});};
   await page.setViewportSize(viewport);
   await page.evaluate(()=>{window.nativeTabs=undefined;localStorage.removeItem('agentstoz.workroomBrowserHeight');localStorage.removeItem('agentstoz.workroomBrowserSplit');});
   workspace={...workspace,owner:'human',observation:null};
   // WebKit reports the previous mount's in-flight polls, cut off by this reload, as access-control page errors.
   await gotoLayout(`${origin}/__layout`);await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));await fontsLoaded(page);
   await page.getByTestId('workroom-browser-toggle').click();await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
   await page.locator('[data-testid=workroom-browser-panel][data-owner=human]').waitFor();const split=await settled(page);
   // On screen: screen-reader-only words (`.wb-sr-only`, or any 1px clipped text such as the compact badge's sentence) are
   // not a second owner label a person sees, so the count leaves them out.
   const ownerLines=()=>page.evaluate(()=>{const frame=document.querySelector('[data-testid=workroom-browser-frame]'),walk=document.createTreeWalker(frame,NodeFilter.SHOW_TEXT);let text='';
    for(let node=walk.nextNode();node;node=walk.nextNode()){const e=node.parentElement;const box=e?.getBoundingClientRect();if(!e||e.closest('.wb-sr-only')||box.width<=1||box.height<=1||!e.checkVisibility({visibilityProperty:true,opacityProperty:true}))continue;text+=node.textContent+'\n';}
    return (text.match(/사용 중/g)??[]).length;});
   // By meaning, not by exact words: any visible 「… 사용 중」 sentence (내가 / AI가 / AgentsToZ AI) names an owner.
   assert.equal(await ownerLines(),1,`${at}: one visible owner sentence (「내가 사용 중」) in the browser frame`);
   assert.equal(await page.getByTestId('workroom-browser-owner-pill').count(),0,`${at}: the toolbar no longer repeats the owner`);
   for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload'])assert.equal(await page.getByTestId(id).count(),1,`${at}: ${id} is in the bar`);
   // The fixture's native layer reports no history, so they are there and disabled, with the reason as their tooltip.
   assert.equal(await page.getByTestId('workroom-browser-back').isDisabled(),true,`${at}: back is disabled while native navigation is unsupported`);
   // A page is open, so the reason is the browser version, not 「open a page first」, and reload still works (it reopens the address).
   assert.equal(await page.getByTestId('workroom-browser-back').getAttribute('title'),'이 브라우저 버전에서는 뒤로·앞으로를 쓸 수 없습니다',`${at}: back says the version lacks history, not 「open a page first」`);
   assert.equal(await page.getByTestId('workroom-browser-reload').isDisabled(),false,`${at}: reload stays usable with a page open while history is unsupported`);
   const band=await page.evaluate(()=>{const panel=document.querySelector('[data-testid=workroom-browser-panel]').getBoundingClientRect(),bar=document.querySelector('[data-testid=workroom-browser-omnibox]').getBoundingClientRect();return {gap:bar.top-panel.top,tabs:!!document.querySelector('[data-testid=owned-browser-tabs]')};});
   assert(!band.tabs&&band.gap<=8,`${at}: without a tab strip the omnibox row starts within 8px of the frame top (${Math.round(band.gap)}px)`);
   await shot('split-human');
   // Browser-only: nothing invisible under the composer, and the page gets the rest.
   await page.getByTestId('workroom-browser-only').click();await page.waitForFunction(()=>window.lastView()?.operation==='frame'&&window.lastView().rect[2]>600);
   const only=await settled(page),hidden=await page.evaluate(()=>{const t=document.querySelector('.workroom-browser-terminal');return {clipped:t.scrollHeight-t.clientHeight,rows:[...t.querySelectorAll(':scope > .ai-terminal-toolstrip, .ai-terminal-hint')].filter(e=>e.getClientRects().length).length};});
   assert(hidden.rows===0&&hidden.clipped<=2,`${at}: the full-page view keeps no hidden toolstrip or key-legend row under the composer ${JSON.stringify(hidden)}`);
   assert(only.slot.top>=0&&only.slot.bottom<=only.viewport&&only.composer.top>=only.browser.bottom,`${at}: the page is whole on screen above the composer`);
   const share=only.slot.height/viewport.height;
   assert(share>=.55,`${at}: the default full-page view gives the browser at least 55% of the window (${Math.round(share*100)}%)`);
   checks.push(`${at}: page slot ${Math.round(split.slot.width)}x${Math.round(split.slot.height)}px beside the terminal, ${Math.round(only.slot.width)}x${Math.round(only.slot.height)}px in the full-page view (${Math.round(share*100)}% of the window height)${only.slot.height<split.slot.height?' — KNOWN GAP: shorter than the split view':''}`);
   if(viewport.width===1280){
    const menu=page.getByTestId('workroom-header-menu');
    assert.equal(await page.getByRole('button',{name:'기기 권한 관리'}).count(),0,`${at}: device permissions do not take a dedicated row`);
    await menu.click({timeout:5000});
    await page.getByRole('menuitem',{name:'기기 권한 관리'}).click({timeout:5000});
    const permissions=page.getByRole('dialog',{name:'워크룸 기기 권한'});
    await permissions.getByText('연결한 기기가 없습니다.',{exact:false}).waitFor({timeout:5000});
    assert.equal(await menu.getAttribute('aria-expanded'),'false',`${at}: the menu closes before the permission dialog`);
    await page.waitForFunction(()=>window.lastView()?.operation==='hide',undefined,{timeout:5000});
    await permissions.getByRole('button',{name:'기기 권한 닫기'}).click();
    await permissions.waitFor({state:'detached',timeout:5000});
    await page.waitForFunction(()=>window.lastView()?.operation==='frame',undefined,{timeout:5000});
    checks.push(`${at}: device permissions open from the session menu, suspend the native page, and restore the page on close`);
   }
   const help=page.getByTestId('workroom-inline-command-help'),field=page.getByRole('textbox',{name:'워크룸 입력'});
   const showHelp=page.getByTestId('workroom-inline-ime-hint');
   const send=page.getByRole('button',{name:'현재 세션에 전송'});
   const hits=await page.evaluate(()=>{
    const ids=['[data-testid=workroom-browser-only]','[data-testid=workroom-inline-command-help]','textarea[aria-label="워크룸 입력"]'];
    return ids.map(selector=>{const node=document.querySelector(selector),box=node.getBoundingClientRect();
     return node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));});
   });
   assert.deepEqual(hits,[true,true,true],`${at}: the switch, help and field receive pointer hits without auto-scroll`);
   await help.press('Enter');await showHelp.waitFor();
   assert.equal(await help.getAttribute('aria-controls'),await showHelp.getAttribute('id'),`${at}: the keyboard help control identifies the visible text`);
   await shot('browser-only-help');
   await help.press('Enter');await showHelp.waitFor({state:'detached'});
   await field.fill('보내지 않는 레이아웃 검증 초안');assert.equal(await send.isEnabled(),true);
   await send.click({trial:true});await field.fill('');
   const height=page.getByTestId('workroom-browser-height-divider');
   await height.press('Home');const minimum=await settled(page);
   assert(minimum.slot.height>=200&&minimum.slot.height<only.slot.height&&minimum.composer.bottom<=minimum.viewport,`${at}: keyboard resizing keeps the minimum page and whole composer in view`);
   await height.press('End');const maximum=await settled(page);
   assert(maximum.slot.height>minimum.slot.height&&maximum.composer.bottom<=maximum.viewport,`${at}: keyboard resizing leaves the whole composer in view at maximum`);
   await height.dblclick();assert(Math.abs((await settled(page)).slot.height-only.slot.height)<=2,`${at}: resetting the height restores the measured default`);
   if(viewport.width===1000){
    const input=page.getByTestId('workroom-attach-input');
    await input.setInputFiles({name:'layout-fixture.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')});
    const chip=page.getByTestId('workroom-file-chip');await chip.waitFor();
    await chip.getByRole('button',{name:'layout-fixture.txt 빼기'}).press('Enter');
    await chip.waitFor({state:'detached'});
    await input.setInputFiles({name:'layout-rejected.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')});
    const alert=page.getByTestId('workroom-composer-error');
    await alert.waitFor();await alert.getByRole('button',{name:'오류 닫기'}).click();
    await alert.waitFor({state:'detached'});
    await page.getByTestId('workroom-browser-handoff').click();
    const handoff=page.getByTestId('workroom-browser-handoff-chip');await handoff.waitFor();
    assert.equal(await field.evaluate(node=>node.value.includes('grant=')),false,`${at}: the handoff remains in its visible chip`);
    await handoff.press('Enter');await handoff.waitFor({state:'detached'});
    const readyNotice=page.getByTestId('workroom-browser-dismiss');
    // The transient handoff notice owns the control bar until dismissed or expired.
    if(await readyNotice.isVisible())await readyNotice.click({timeout:1000}).catch(async error=>{if(await readyNotice.count())throw error;});
    await readyNotice.waitFor({state:'hidden'});
    workspace={...workspace,owner:'human',observation:null};
    await page.locator('[data-testid=workroom-browser-panel][data-owner=human]').waitFor();
   }
   await shot('browser-only');
   // The full-page view trades height for width: the page is wider than beside the terminal and never smaller in area.
   assert(only.slot.width*only.slot.height>=split.slot.width*split.slot.height,`${at}: the full-page view gives the page at least the split view's area`);
   // Six tabs, two of them opened by the AI, at this width: every one is on the strip or in its ›N menu.
   await page.getByTestId('workroom-browser-toggle').click();
   await page.evaluate(()=>{window.nativeTabs=[['main','native_page','https://www.example.com/','Example'],['t1','p2','https://github.com/','GitHub'],['t2','p5','https://developer.mozilla.org/','MDN Web Docs'],['ai1','p3','https://docs.google.com/','Docs'],['ai2','p4','https://news.ycombinator.com/','Hacker News'],['t3','p6','https://vercel.com/','Vercel']].map(([tab,targetId,url,title])=>({tab,targetId,url,title}));});
   await page.getByTestId('owned-browser-address').fill('https://www.example.com/tabs');await page.getByTestId('owned-browser-address').press('Enter');
   await page.waitForFunction(()=>document.querySelector('[data-testid=owned-browser-tabs]'),undefined,{timeout:8000});await settled(page);
   const strip=await page.evaluate(()=>{const s=document.querySelector('[data-testid=owned-browser-tabs]'),r=s.getBoundingClientRect();
    return {keys:[...s.querySelectorAll('[data-testid=owned-browser-tab]')].map(b=>b.getAttribute('data-tab')),overflow:Number(s.dataset.overflow||0),
     clipped:[...s.querySelectorAll('[data-testid=owned-browser-tab-item]')].filter(t=>{const b=t.getBoundingClientRect();return b.left<r.left-1||b.right>r.right+1;}).length,
     agent:[...s.querySelectorAll('[data-testid=owned-browser-tab-item][data-agent-tab]')].map(t=>({chip:!!t.querySelector('.wb-tab-agent'),bot:!!t.querySelector('.lucide-bot'),bg:getComputedStyle(t).backgroundColor}))};});
   const all=['main','t1','t2','ai1','ai2','t3'];
   assert.equal(strip.clipped,0,`${at}: no tab is cut off at the strip's edge`);
   let reachable=[...strip.keys];
   if(strip.overflow){
    const more=page.getByTestId('owned-browser-tab-overflow');assert.equal(await more.isVisible(),true,`${at}: the ›N control is visible`);
    assert.equal((await more.innerText()).replace(/\s/g,''),String(strip.overflow),`${at}: ›N names how many are folded`);
    await more.click();const menu=page.getByTestId('owned-browser-tab-overflow-menu');await menu.waitFor();
    reachable.push(...await menu.locator('[data-testid=owned-browser-tab-overflow-item]').evaluateAll(items=>items.map(i=>i.getAttribute('data-tab-key'))));
    await page.keyboard.press('Escape');await menu.waitFor({state:'detached'});
    assert.equal(await page.locator('dialog.workroom-session-dialog[open]').count(),1,`${at}: Escape closes the ›N menu, not the Workroom`);
    // Reachable means one press selects it: once the load settles the items are enabled, and choosing the last folded
    // tab makes it the tab on screen.
    await page.waitForFunction(()=>!document.querySelector('[data-testid=owned-browser-tabs].wb-tabs--held'),undefined,{timeout:8000});
    await more.click();await menu.waitFor();await shot('tabs-overflow-menu');
    const item=menu.locator('[data-testid=owned-browser-tab-overflow-item]').last(),folded=await item.getAttribute('data-tab-key');
    assert.equal(await item.isDisabled(),false,`${at}: a folded tab is enabled in the ›N menu once nothing is loading`);
    await item.click();
    await page.waitForFunction(key=>document.querySelector('[data-testid=owned-browser-slot]')?.getAttribute('data-tab')===key,folded,{timeout:8000});
    assert.equal(await page.locator(`[data-testid=owned-browser-tabs] [data-testid=owned-browser-tab][data-tab="${folded}"]`).getAttribute('aria-selected'),'true',`${at}: the chosen folded tab ${folded} is now the selected tab on the strip`);
    await settled(page);
    await more.focus();
    await page.keyboard.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('End');
    const choice=await menu.locator('[role=menuitem]:focus').getAttribute('data-tab-key');
    assert(choice,`${at}: End focuses a folded tab`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(key=>{
     const focused=document.activeElement;
     return focused?.getAttribute('data-tab')===key&&focused.getAttribute('aria-selected')==='true';
    },choice,{timeout:8000});
    await settled(page);
   }
   assert.deepEqual(reachable.sort(),[...all].sort(),`${at}: every tab is reachable (strip ${strip.keys.join(',')}, ›${strip.overflow})`);
   for(const tab of strip.agent)assert(!tab.chip&&tab.bot&&tab.bg!=='rgba(0, 0, 0, 0)',`${at}: an AI tab is tinted with a bot glyph, no trailing 「AI」 chip ${JSON.stringify(tab)}`);
   await shot('tabs');
   // The AI holds the page: the occupancy badge says so in Korean and stays clear of the strip and its +.
   const humanShown=(await page.locator('[data-testid=owned-browser-tabs] [data-testid=owned-browser-tab]').count()),plusBox=await page.getByTestId('owned-browser-new-tab').boundingBox();
   workspace={...workspace,owner:'agent'};const badge=page.getByTestId('agent-occupancy-badge');await badge.waitFor({timeout:8000});
   await page.locator('[data-testid=workroom-browser-panel][data-owner=agent]').waitFor();
   const text=await badge.textContent(),label=await badge.getAttribute('aria-label');
   assert(!text.includes('AZ use')&&text.includes('AgentsToZ AI 사용 중')&&label==='AgentsToZ AI 사용 중',`${at}: the badge says 「AgentsToZ AI 사용 중」 to screen readers and its tooltip (${text})`);
   const overlap=(a,b)=>a&&b&&a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
   const badgeBox=await badge.boundingBox(),scrollBox=await page.locator('[data-testid=owned-browser-tabs] .wb-tabs-scroll').boundingBox(),moreBox=await page.getByTestId('owned-browser-tab-overflow').boundingBox().catch(()=>null);
   assert(!overlap(badgeBox,scrollBox)&&!overlap(badgeBox,moreBox),`${at}: the badge covers no tab or ›N ${JSON.stringify({badgeBox,scrollBox,moreBox})}`);
   // It sits in the locked +'s place with the +'s footprint, so the AI's turn folds no extra tab.
   assert(badgeBox.width<=plusBox.width+2&&Math.abs(badgeBox.x-plusBox.x)<=8,`${at}: the badge takes the +'s place and width ${JSON.stringify({badgeBox,plusBox})}`);
   const agentShown=await page.locator('[data-testid=owned-browser-tabs] [data-testid=owned-browser-tab]').count();
   assert(agentShown>=humanShown,`${at}: the AI's turn shows at least as many tabs as the person's (${agentShown} < ${humanShown})`);
   assert.equal(await ownerLines(),1,`${at}: with the AI in control one visible owner sentence remains (the control bar's)`);
   // r4 + ux-c merge: while the AI's request runs, the one owner line also names the step and turns its glyph
   // (agent-ux 'AI is acting'); the toolbar still repeats no owner.
   workspace={...workspace,acting:{operation:'click',at:Date.now(),from:'agent',target:{role:'button',name:'결제하기'}}};
   const step=page.getByTestId('workroom-browser-step');await step.waitFor({timeout:8000});
   assert.equal(await step.textContent(),'「결제하기」 누르는 중',`${at}: the control bar names the AI's step`);
   assert.equal(await page.locator('[data-testid=workroom-browser-owner][data-acting] .wb-spin').count(),1,`${at}: the owner line turns its glyph while the AI acts`);
   assert.equal(await page.getByTestId('workroom-browser-owner-pill').count(),0,`${at}: the toolbar repeats no owner while the AI acts`);
   assert.equal(await ownerLines(),1,`${at}: one visible owner sentence while the AI acts`);
   await shot('agent-acting');
   workspace={...workspace,acting:undefined};await page.locator('[data-testid=workroom-browser-step]').waitFor({state:'detached',timeout:8000}).catch(()=>{});
   await shot('agent');
   workspace={...workspace,owner:'human'};await page.evaluate(()=>{window.nativeTabs=undefined;});
   checks.push(`${at}: one owner line, a fixed nav group with no band above it, ${strip.keys.length} tabs on the strip + ›${strip.overflow} (all six reachable, a folded one selected through ›N), and a compact badge in the +'s place that folds no extra tab`);
  }
  // r5 (2026-12-01), waits and handoff on the person's side, at the same two laptop sizes. R5_BEFORE=1 only takes the
  // screenshots (for the pre-change build); otherwise every step is asserted.
  for(const viewport of [{width:1280,height:800},{width:1000,height:700}]){
   const at=`${name} r5 ${viewport.width}x${viewport.height}`,before=!!process.env.R5_BEFORE,check=(ok,message)=>{if(!before)assert(ok,message);};
   const shot=async label=>{if(process.env.UX_SHOTS)await page.screenshot({path:`${process.env.UX_SHOTS}/${name}-${viewport.width}x${viewport.height}-r5-${label}${before?'-before':''}.png`});};
   await page.setViewportSize(viewport);
   await page.evaluate(()=>{window.nativeTabs=undefined;localStorage.removeItem('agentstoz.workroomBrowserHeight');localStorage.removeItem('agentstoz.workroomBrowserSplit');});
   r5Sibling=true;r5Spaces=[];
   workspace={...workspace,owner:'human',observation:null,waiting:undefined,dialog:undefined,activity:undefined,receipt:undefined,epoch:1};
   await gotoLayout(`${origin}/__layout`);await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent?.includes('WORKROOM_LAYOUT_TERMINAL_OK'));await fontsLoaded(page);
   await page.getByTestId('workroom-browser-toggle').click();await page.getByTestId('owned-browser-address').fill('https://www.example.com/');await page.getByTestId('owned-browser-address').press('Enter');
   await page.locator('[data-testid=workroom-browser-panel][data-owner=human]').waitFor();await settled(page);
   // (4) The built-in browser's bar has no plug icon; 「연결 해제」 is in the toolbar's 「⋯」 menu.
   check(await page.getByTestId('workroom-browser-detach').count()===0,`${at}: the control bar carries no detach plug icon`);
   await page.getByTestId('workroom-browser-menu').click();
   check(await page.getByTestId('workroom-browser-menu-detach').isVisible().catch(()=>false),`${at}: 「연결 해제」 is in the 「⋯」 menu`);
   await page.keyboard.press('Escape');
   // (3) 「AI에게 넘기기」: the composer takes focus with one short editable line selected, and nothing is sent.
   const sent=()=>page.evaluate(()=>window.__r5Sent??0);
   await page.evaluate(()=>{window.__r5Sent=0;const original=window.__TAURI_INTERNALS__.invoke;window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{if(cmd==='agent_runtime_request'&&/terminals/.test(args.path)&&['input','submit','write'].includes(args.body?.operation))window.__r5Sent++;return original(cmd,args);};});
   const handoffButton=page.getByTestId('workroom-browser-handoff');
   if(await handoffButton.count()){
    await handoffButton.click();
    await page.getByTestId('workroom-browser-handoff-chip').waitFor({timeout:8000});
    await page.waitForTimeout(150);
    const composer=await page.evaluate(()=>{const f=document.querySelector('textarea[aria-label="워크룸 입력"]');return {value:f?.value??'',focused:document.activeElement===f&&f?.tagName==='TEXTAREA',selected:f?.selectionStart===0&&f?.selectionEnd===(f?.value??'').length};});
    check(composer.value==='브라우저에서 이어서 해 주세요.'&&composer.focused&&composer.selected,`${at}: the composer is focused with the default line selected ${JSON.stringify(composer)}`);
    check(await sent()===0,`${at}: the default line is never sent by itself`);
    await shot('handoff-composer');
    // An expired handoff chip stays and keeps send blocked until the person acts (r5 fix: it no longer clears itself, which
    // left the untouched default line sendable with no access). Removing it also takes that untouched line out.
    workspace={...workspace,epoch:2};
    await page.locator('[data-testid=workroom-browser-handoff-chip][data-state=expired]').waitFor({timeout:8000}).catch(()=>{});
    await shot('handoff-expired');
    const sendButton=page.locator('[data-testid=workroom-command-composer] button.ai-terminal-start');
    if(!before){
     check(await sendButton.isDisabled(),`${at}: send is blocked while the expired chip is there`);
     await page.waitForTimeout(5000);
     check(await page.locator('[data-testid=workroom-browser-handoff-chip][data-state=expired]').count()===1,`${at}: the expired chip is still there 5 s later — it never clears itself`);
     check(await sendButton.isDisabled(),`${at}: send is still blocked 5 s later`);
     await page.keyboard.press('Enter');await page.waitForTimeout(200);
     check(await sent()===0,`${at}: Enter on the default line sends nothing while the grant is expired`);
     await page.getByTestId('workroom-browser-handoff-chip').click();
     await page.getByTestId('workroom-browser-handoff-chip').waitFor({state:'detached',timeout:3000});
     const left=await page.evaluate(()=>document.querySelector('textarea[aria-label="워크룸 입력"]')?.value??null);
     check(left==='',`${at}: removing the chip takes the untouched default line out of the composer (${JSON.stringify(left)})`);
     check(await page.getByText('접근 권한이 만료되었습니다').count()===0,`${at}: the expired refusal goes with the removed chip`);
    }
    check(await sent()===0,`${at}: the expired chip and its removal send nothing`);
    await shot('handoff-cleared');
   }else check(false,`${at}: 「AI에게 넘기기」 is offered to a person holding the page`);
   // (1a) A login wait asks no question: its verb is 「직접 하기」, and its note shows even beside an empty leave dialog.
   workspace={...workspace,owner:'agent',observation:null,receipt:undefined,activity:undefined,
    waiting:{reason:'login',note:'회사 SSO로 로그인해 주세요',at:Date.now()},dialog:{type:'beforeunload',message:'',at:Date.now(),untrusted:true}};
   if(!before){
    const wait=page.getByTestId('workroom-browser-wait');await wait.waitFor({timeout:8000});
    await page.waitForFunction(()=>document.querySelector('[data-testid=workroom-browser-wait]')?.textContent?.includes('회사 SSO로 로그인해 주세요'),undefined,{timeout:8000}).catch(()=>{});
    check((await wait.innerText()).includes('회사 SSO로 로그인해 주세요'),`${at}: the AI's login note stays beside an empty leave dialog`);
    // With the leave dialog open the wait is a question; without it the login verb is 「직접 하기」.
    workspace={...workspace,dialog:undefined};
    const takeVerb=page.locator('[data-testid=workroom-browser-control] button',{hasText:'직접 하기'});
    await takeVerb.first().waitFor({timeout:8000});
    check(await page.locator('[data-testid=workroom-browser-control] button',{hasText:'직접 답하기'}).count()===0,`${at}: a login wait never says 「직접 답하기」`);
   }
   await shot('wait-login');
   // (0, r8) A file the AI asks to attach: the exact (long) path, site and size above the bar, 「허용」 first with one
   // 「직접 하기」, and nothing spills sideways.
   if(!before){
    const longPath='/Users/person/product_2026/some-project/docs/2026/분기 보고서/아주-긴-이름의-첨부-파일-최종-수정본-v12 (검토 완료).pdf';
    workspace={...workspace,owner:'agent',observation:null,receipt:undefined,activity:undefined,dialog:undefined,
     waiting:{reason:'file',note:'첨부-파일.pdf',file:{requestId:'layout_upload_0001',kind:'upload',name:'첨부-파일.pdf',origin:'https://files.example.com',path:longPath,bytes:3*1024*1024},at:Date.now()}};
    const file=page.getByTestId('workroom-browser-wait-file');await file.waitFor({timeout:8000});
    check((await page.getByTestId('workroom-browser-wait-file-path').innerText()).trim()===longPath,`${at}: the upload approval shows the exact path`);
    check((await page.getByTestId('workroom-browser-wait-file-site').innerText()).trim()==='https://files.example.com'&&(await page.getByTestId('workroom-browser-wait-file-size').innerText()).trim()==='3.0 MB',`${at}: the upload approval shows the site and the size`);
    check((await page.getByTestId('workroom-browser-control').innerText()).includes('AI가 「첨부-파일.pdf」 파일을 이 페이지에 첨부하게 허용해 달라고 합니다'),`${at}: the bar names the file the AI wants to attach`);
    const allow=page.getByTestId('workroom-browser-approve'),takeFile=page.locator('[data-testid=workroom-browser-control] button[data-action=take]',{hasText:'직접 하기'});
    check(await allow.isVisible()&&await takeFile.count()===1&&await takeFile.isVisible(),`${at}: 「허용」 with exactly one 「직접 하기」 beside it`);
    const fits=await page.evaluate(()=>{const w=document.querySelector('[data-testid=workroom-browser-wait]'),c=document.querySelector('[data-testid=workroom-browser-control]');return w.scrollWidth<=w.clientWidth+1&&c.scrollWidth<=c.clientWidth+1;});
    check(fits,`${at}: a long path wraps inside the wait; nothing scrolls sideways`);
    const fbox=await page.getByTestId('workroom-browser-wait').boundingBox(),fbar=await page.locator('.wb-control-bar').boundingBox(),fslot=await page.getByTestId('owned-browser-slot').boundingBox();
    check(fbox.y+fbox.height<=fbar.y+1&&fslot.y+fslot.height<=fbox.y+1,`${at}: the file approval sits between the page and the bar ${JSON.stringify({fbox,fbar,fslot})}`);
    await shot('wait-file');
    workspace={...workspace,waiting:{reason:'file',note:'report.csv',file:{requestId:'layout_download_0001',kind:'download',name:'report.csv',origin:'https://files.example.com'},at:Date.now()}};
    await page.waitForFunction(()=>document.querySelector('[data-testid=workroom-browser-wait-file]')?.getAttribute('data-kind')==='download',undefined,{timeout:8000});
    check((await page.getByTestId('workroom-browser-wait-file-size').innerText()).trim()==='크기 모름'&&await page.getByTestId('workroom-browser-wait-file-path').count()===0&&(await file.innerText()).includes('자동으로 열거나 실행하지 않습니다'),`${at}: the download approval says the size is unknown and that the file is never opened`);
   }
   // (1) The AI waits: its note and the page's real confirm text above the bar, and one clear 「직접 답하기」.
   workspace={...workspace,owner:'agent',observation:null,receipt:undefined,activity:undefined,
    waiting:{reason:'confirm',note:'주문 취소 전에 확인이 필요합니다',at:Date.now()},dialog:{type:'confirm',message:'정말 이 주문을 취소할까요? 취소하면 되돌릴 수 없습니다.',at:Date.now(),untrusted:true}};
   await page.locator('[data-testid=workroom-browser-panel][data-owner=agent]').waitFor({timeout:8000});
   if(!before){
    const wait=page.getByTestId('workroom-browser-wait');await wait.waitFor({timeout:8000});
    await page.waitForFunction(()=>document.querySelector('[data-testid=workroom-browser-wait]')?.textContent?.includes('정말 이 주문을'),undefined,{timeout:8000}).catch(()=>{});
    const waitText=await wait.innerText();
    check(waitText.includes('정말 이 주문을 취소할까요?')&&waitText.includes('페이지의 확인 창')&&waitText.includes('주문 취소 전에 확인이 필요합니다'),`${at}: the wait shows the page's confirm text and the AI's note (${waitText})`);
    const answer=page.locator('[data-testid=workroom-browser-control] button',{hasText:'직접 답하기'});
    check(await answer.count()===1&&await answer.isVisible(),`${at}: exactly one visible 「직접 답하기」`);
    const box=await wait.boundingBox(),bar=await page.locator('.wb-control-bar').boundingBox(),slot=await page.getByTestId('owned-browser-slot').boundingBox();
    check(box.y+box.height<=bar.y+1&&slot.y+slot.height<=box.y+1,`${at}: the wait sits between the page and the bar, covering neither ${JSON.stringify({box,bar,slot})}`);
   }
   await settled(page);await shot('wait-split');
   // (2) The switch shows the wait in every view; the terminal view keeps it (and the rail row too, when the rail is shown).
   const badge=page.getByTestId('workroom-browser-waiting-badge');
   if(!before)await badge.waitFor({timeout:8000});
   check(await badge.isVisible().catch(()=>false),`${at}: the view switch shows the waiting badge beside the page`);
   await page.getByTestId('workroom-browser-view-terminal').click();await page.waitForTimeout(400);
   check(await badge.isVisible().catch(()=>false),`${at}: the waiting badge stays in the terminal view`);
   const rail=await page.locator('.ai-terminal-panel--rail').count();
   if(rail)check(await page.getByTestId('workroom-rail-browser-waiting').isVisible().catch(()=>false),`${at}: the rail row shows the browser wait`);
   await shot('wait-terminal');
   workspace={...workspace,waiting:undefined,dialog:undefined};
   if(!before){await badge.waitFor({state:'detached',timeout:5000});if(rail)await page.getByTestId('workroom-rail-browser-waiting').waitFor({state:'detached',timeout:5000});}
   check(await badge.count()===0,`${at}: the badge clears when the wait ends, with the page folded away`);
   // (4) An empty drawer does not stay open: opened while the AI had looked, it closes when nothing is left to show.
   await page.getByTestId('workroom-browser-toggle').click();
   workspace={...workspace,observation:{id:'obs_r5',text:'[0] button "주문 취소"'}};
   const toggle=page.getByTestId('workroom-browser-activity-toggle');
   if(!before){await toggle.waitFor({timeout:8000});await toggle.click();check(await page.getByTestId('workroom-browser-activity').isVisible(),`${at}: the drawer opens`);}
   workspace={...workspace,observation:null};
   if(!before){await toggle.waitFor({state:'detached',timeout:8000});await page.waitForTimeout(200);}
   check(!(await page.getByTestId('workroom-browser-activity').isVisible().catch(()=>false)),`${at}: the drawer with nothing to show is not left open`);
   await settled(page);await shot('drawer-emptied');
   // (5) Other sessions' rows come from the person-only `spaces` list (r5 fix: this was untested). The shown session's own
   // frame overrides its entry; a row left behind follows `spaces` once it is no longer shown.
   if(rail&&!before){
    const siblingChip=page.locator(`[data-session-id=${sibling.id}] [data-testid=workroom-rail-browser-waiting]`);
    const shownChip=page.locator(`[data-session-id=${session.id}] [data-testid=workroom-rail-browser-waiting]`);
    await page.getByTestId('workroom-browser-view-terminal').click();
    await page.locator(`[data-session-id=${sibling.id}]`).waitFor({timeout:8000});
    r5Spaces=[spaceOf(sibling.id,'login'),spaceOf(session.id,'captcha')];
    await siblingChip.waitFor({timeout:6000});
    check(await siblingChip.innerText().then(t=>t.includes('브라우저 대기')),`${at}: a non-shown session's row says 「브라우저 대기」 from spaces`);
    await page.waitForTimeout(500);
    check(await shownChip.count()===0,`${at}: the shown session follows its own frame (no wait), not a stale spaces entry`);
    await shot('rail-sibling-wait');
    r5Spaces=[];
    await siblingChip.waitFor({state:'detached',timeout:6000});
    check(await siblingChip.count()===0,`${at}: the sibling's row clears when spaces no longer lists its wait`);
    // Switching away: the left session's row then follows spaces.
    r5Spaces=[spaceOf(session.id,'captcha')];
    await page.locator(`[data-session-id=${sibling.id}]`).click();
    await page.locator(`[data-session-id=${sibling.id}][aria-selected=true]`).waitFor({timeout:6000});
    await shownChip.waitFor({timeout:6000});
    check(await shownChip.isVisible(),`${at}: after switching away, the waiting session's row keeps its chip from spaces`);
    r5Spaces=[];
    await shownChip.waitFor({state:'detached',timeout:6000});
    await page.locator(`[data-session-id=${session.id}]`).click();
    await page.locator(`[data-session-id=${session.id}][aria-selected=true]`).waitFor({timeout:6000});
    checks.push(`${at}: a sibling row shows and clears 「브라우저 대기」 from spaces, the shown row follows its frame, and a row switched away from keeps then drops its chip`);
   }
   r5Spaces=[];
   workspace={...workspace,owner:'human'};
   if(!before)checks.push(`${at}: no plug icon on the bar (in ⋯), handoff focuses the composer with a selected unsent default line and an expired chip stays with send blocked until removed (which also drops the untouched line), a login wait says 「직접 하기」 and keeps its note beside an empty leave dialog, the wait shows the page's confirm text and the AI note with one 「직접 답하기」, the switch${rail?' and rail row':''} badge shows in every view and clears when the wait ends, and an emptied drawer closes`);
  }
  r5Sibling=false;r5Spaces=[];
  {const text=await page.locator('body').innerText();for(const phrase of ['워크룸 저장 상태 응답 오류','요청을 처리하지 못했어요','응답 형식 오류'])assert(!text.includes(phrase),`${name}: the fixture made the page show 「${phrase}」`);}
  assert.deepEqual(errors,[]);
  }catch(e){if(process.env.LAYOUT_SHOT)await page.screenshot({path:`${process.env.LAYOUT_SHOT}-${name}.png`}).catch(()=>{});console.error(errors,await page.evaluate(()=>window.nativeOps?.slice(-5)).catch(()=>null));throw e;}
 }finally{await browser.close();}
}}finally{await vite.close();http.close();await rm(scratch,{recursive:true,force:true});}
console.log(JSON.stringify({ok:true,checks},null,1));
