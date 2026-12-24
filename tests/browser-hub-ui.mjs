/** Isolated UI fixture only: no installed app, native browser, user profile, registry, sidecar or real Workroom start. */
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
const origin=process.argv[2],evidence=process.argv[3];
if(!origin||new URL(origin).hostname!=='127.0.0.1'||new URL(origin).port==='3001'||!evidence)throw Error('Owned fixture origin and evidence directory required');
mkdirSync(evidence,{recursive:true});
const module=await fetch(origin+'/src/BrowserHubPanel.tsx').then(result=>result.text()),main=await fetch(origin+'/src/main.tsx').then(result=>result.text());
const react=module.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert(react&&dom,'fixture resolves the actual React modules');
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}</style><title>Browser hub fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {default:React}=await import(${JSON.stringify(react)});const {default:ReactDOM}=await import(${JSON.stringify(dom)});await import('/src/index.css');
const {BrowserHubPanel}=await import('/src/BrowserHubPanel.tsx');
const params=new URLSearchParams(location.search),kind=params.get('kind');window.calls=[];window.started=[];window.terminalCalls=[];window.sentReplies=[];window.sessionExited=params.get('exited')==='1';
const projects=[{targetId:'project-a',projectTargetId:'project-a',label:'첫 프로젝트',scope:'main',worktreeCapable:true},{targetId:'project-b',projectTargetId:'project-b',label:'둘째 프로젝트',scope:'main',worktreeCapable:true}];
const ports=[{id:'project-a',port:5173},{id:'project-b'}];
let request=async body=>{window.calls.push(structuredClone(body));if(body.operation==='status')return {success:true,workspace:null};return {success:true};};
// kind=native: a scripted built-in browser (one view per tab, like native/workroom-browser) and a broker that connects
// its pages, so the sidebar's own browser opens pages and tabs. Still no real browser, profile or host.
if(kind==='native'||kind==='unavailable-win'||kind==='unavailable-mac'){
 if(kind==='unavailable-win')Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'});
 const views=new Map(),spaces=new Map(),clone=value=>structuredClone(value);let targets=0;window.native={ops:[],access:[],shown:[],pending:null,finished:[],takes:0};
 const mine=sessionId=>[...views.values()].filter(v=>v.sessionId===sessionId);
 const tabsOf=sessionId=>mine(sessionId).map(v=>({tab:v.tab,targetId:v.targetId,url:v.url,closed:v.closed,closing:!!v.closing,loading:false,profileKey:v.profileKey,popupCount:0}));
 const status=v=>({available:true,sessionId:v.sessionId,tab:v.tab,tabs:tabsOf(v.sessionId),closed:v.closed,profileKey:v.profileKey,url:v.url,targetId:v.targetId,loading:false,loadError:v.url==='https://github.com/sessions/two-factor'?{code:-2,text:'ERR_FAILED',url:v.url}:null,readiness:{targetProbes:1,targetResults:1,navigations:v.navigations}});
 window.isTauri=true;window.fixtureBookmarks=[];window.bookmarkCalls=[];window.fixtureBookmark={name:'Fixture',category:''};window.fixtureCategories=[{id:'cat-ai',name:'AI 도구'},{id:'cat-study',name:'공부'}];
 window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>0,invoke:async(cmd,args)=>{
  if(cmd==='show_workroom_browser_owner'){window.native.shown.push(args);return args.sessionId==='agentstoz-browser-hub'?'agentstoz-browser':window.ownerMissing?'':'workroom-fixture';}
  if(cmd==='browser_open_request'){window.native.pending={id:91,url:args.url,sessionId:args.sessionId};return new Promise((resolve,reject)=>{window.native.reply=success=>success?resolve():reject(Error('browser refused'));});}
  if(cmd==='browser_open_take'){
   window.native.takes++;
   const item=window.native.pending;
   if(!item||!item.sessionId||item.sessionId!==args.sessionId)return null;
   window.native.pending=null;
   return {id:item.id,url:item.url};
  }
  if(cmd==='browser_open_finish'){window.native.finished.push(args);window.native.reply?.(args.success);return;}
  if(cmd==='portal_bookmark_status'){const saved=window.fixtureBookmarks.includes(args.url);return {bookmarkable:true,bookmarked:saved,categories:window.fixtureCategories,...saved?{item:{id:'bookmark-1',...window.fixtureBookmark}}:{}};}
  if(cmd==='portal_add_bookmark'){window.bookmarkCalls.push({cmd,args});if(!window.fixtureBookmarks.includes(args.url))window.fixtureBookmarks.push(args.url);return {status:'added',item:{id:'bookmark-1',...window.fixtureBookmark},categories:window.fixtureCategories};}
  if(cmd==='portal_update_bookmark'){window.bookmarkCalls.push({cmd,args});if(args.name)window.fixtureBookmark.name=args.name;if(args.category!=null)window.fixtureBookmark.category=args.category;return {status:'updated',item:{id:args.id,...window.fixtureBookmark},categories:window.fixtureCategories};}
  if(cmd==='portal_remove_bookmark'){window.bookmarkCalls.push({cmd,args});window.fixtureBookmarks=window.fixtureBookmarks.filter(url=>url!==args.url);return {status:'removed',item:{id:args.id,...window.fixtureBookmark},categories:window.fixtureCategories};}
  if(cmd==='portal_refresh_chrome_bookmarks'){
   window.bookmarkCalls.push({cmd,args});
   if(window.chromeRefreshRefused)throw 'Chrome 프로필을 읽지 못했습니다.';
   return {added:1,duplicates:2,checkedAt:'2026-12-03T08:00:00.000Z'};
  }
  if(cmd==='list_browser_profiles')return [{id:'chrome:Profile 1',browserId:'chrome',browserName:'Chrome',profileDirectory:'Profile 1',profileName:'개인',accountLabel:null},{id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'업무',accountLabel:null}];
  if(cmd==='open_in_chrome'||cmd==='browser_keychain'){window.native.access.push({cmd,args});if(cmd==='browser_keychain'){await new Promise(resolve=>setTimeout(resolve,80));
   // 2026-12-12 per-profile keychain: a scripted list of saved logins (addresses and profile keys only) and its unlink.
   if(args.operation==='list')return JSON.stringify({state:'listed',more:false,logins:window.fixtureKeychain??[]});
   if(args.operation==='unlink'){let updated=0,emptied=0;for(const login of window.fixtureKeychain??[]){if(!login.profiles?.includes(args.profileKey))continue;login.profiles=login.profiles.filter(key=>key!==args.profileKey);updated++;if(!login.profiles.length)emptied++;}return JSON.stringify({state:'confirmed',updated,emptied,failed:0});}
   return 'saved';}return undefined;}
  // 2026-12-12 review: the built-in browser lets go of a deleted profile before its folder is removed (window.holdProfile: it cannot).
  if(cmd==='workroom_browser_release_profile'){window.native.released=[...(window.native.released??[]),args.profileKey];return window.holdProfile?{released:false,views:1}:{released:true,views:0};}
  if(cmd!=='workroom_browser_native')throw Error('Not in this fixture: '+cmd);
  const {sessionId,operation}=args,tab=args.tab??'main';window.native.ops.push({operation,tab:args.tab,url:args.url,profileKey:args.profileKey});
  if(operation==='availability')return {available:kind==='native'};
  if(operation==='tabs')return {available:true,sessionId,tabs:tabsOf(sessionId)};
  let view=views.get(sessionId+'~'+tab);
  if(operation==='open'){if(mine(sessionId).some(v=>!v.closed&&(v.closing||v.profileKey!==args.profileKey)))throw Error('Current profile is still open');if(!view||view.closed){view={sessionId,tab,profileKey:args.profileKey,closed:false,url:'about:blank',navigations:0,targetId:'native_'+(++targets)};views.set(sessionId+'~'+tab,view);}return status(view);}
  if(!args.tab&&operation==='close'){for(const v of mine(sessionId)){if(v.closed)continue;v.closing=true;setTimeout(()=>{v.closed=true;v.closing=false;},180);}}
  view??=mine(sessionId)[0];if(!view)throw Error('Open the embedded browser first');
  if(operation==='navigate'){view.navigations++;view.url=args.url;}
  if(args.tab&&operation==='close')view.closed=true;
  if(operation==='close-recent'){
   view.closed=true;
   return {...status(view),closedPage:{url:view.url}};
  }
  return status(view);}};
 // The profile list file in app data (src/browserHubProfileStore.ts), kept under a fixture key so it outlives a reload.
 // 'fixture:hub-profile-file' = 'unreadable' stands for a damaged file; 'fixture:hub-orphans' lists leftover profile folders.
 const hubProfiles=body=>{
  const raw=localStorage.getItem('fixture:hub-profile-file');if(raw==='unreadable')return {state:'unreadable'};
  const file=raw?JSON.parse(raw):null;
  const orphansOf=layout=>JSON.parse(localStorage.getItem('fixture:hub-orphans')??'[]').filter(key=>!layout.profiles.some(p=>p.profileKey===key)).map(profileKey=>({profileKey,modifiedAt:Date.UTC(2026,11,1)}));
  const current=file?{state:'ok',revision:file.revision,layout:file.layout,orphans:orphansOf(file.layout)}:{state:'missing'};
  if(body.operation==='hub-profiles')return current;
  if(body.baseRevision===null?file:!file||file.revision!==body.baseRevision)return {state:'conflict',current};
  const layout={...structuredClone(body.layout),defaultProfileKey:file?.layout.defaultProfileKey??body.layout.defaultProfileKey??'agentstoz-browser-hub'};
  if(!layout.profiles.some(p=>p.profileKey===layout.defaultProfileKey))return {state:'rejected',reason:'default-profile-required'};
  const next={revision:(file?.revision??0)+1,layout};localStorage.setItem('fixture:hub-profile-file',JSON.stringify(next));
  return {state:'saved',revision:next.revision,layout,orphans:orphansOf(layout)};
 };
 request=async body=>{window.calls.push(structuredClone(body));
  // 'fixture:hub-down' stands for a sidecar that is not up yet: the list cannot be read or written.
  if((body.operation==='hub-profiles'||body.operation==='hub-profiles-save')&&localStorage.getItem('fixture:hub-down'))throw Error('sidecar not up');
  if(body.operation==='hub-profiles'||body.operation==='hub-profiles-save')return {success:true,hubProfiles:hubProfiles(body)};
  if(body.operation==='hub-profile-data-remove'){window.removedFolders=[...(window.removedFolders??[]),body.profileKey];return {success:true,hubProfileData:{state:'removed'}};}
  if(body.operation==='spaces'){
   const snapshot=structuredClone(window.sampleSpaces??[...spaces.values()].map(w=>({...w,tabs:Array.isArray(w.tabs)?w.tabs.length:w.tabs})));
   if(window.delayNextSpace){window.delayNextSpace=false;await new Promise(resolve=>{window.releaseSpace=resolve;});}
   return {success:true,spaces:snapshot};
  }
  if(body.operation==='personal-preview'){
   if(window.delayPreview)await new Promise(resolve=>{window.releasePreview=resolve;});
   const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
   const paint=canvas.getContext('2d');paint.fillStyle='#e9edf8';paint.fillRect(0,0,320,180);
   paint.fillStyle='#2d405b';paint.fillRect(20,24,280,22);paint.fillStyle='#a1b0c8';paint.fillRect(20,62,186,8);
   return {success:true,screenshot:{mimeType:'image/jpeg',data:canvas.toDataURL('image/jpeg').split(',')[1],width:320,height:180}};
  }
  if(body.operation==='connect-owned'){const v=[...views.values()].find(v=>v.targetId===body.pageId),page={id:body.pageId,url:v?.url??'',title:''},id='hub_owned_'+body.sessionId,existing=spaces.get(id);
   if(existing){if(!existing.tabs.some(p=>p.id===page.id))existing.tabs.push(page);existing.page=existing.tabs.find(p=>p.id===page.id);return {success:true,workspace:clone(existing)};}
   const w={id,sessionId:body.sessionId,targetId:body.targetId,profileId:'owned:'+(body.profileKey??body.sessionId),profileName:'Chromium',source:'owned',page,tabs:[page],owner:'human',epoch:1,observation:null,connection:'connected',profileVerification:'user-confirmed'};
   spaces.set(w.id,w);return {success:true,workspace:clone(w)};}
  const w=spaces.get(body.workspaceId);if(w&&window.native.forceOwner)w.owner=window.native.forceOwner;
  if(w&&window.probeHandoff&&body.operation==='resume'){
   w.owner='agent';w.epoch++;w.observation={id:'observed',url:w.page.url,text:'Fixture',elements:[],untrusted:true};
  }
  if(w&&window.probeHandoff&&body.operation==='grant'){
   await new Promise(resolve=>{window.finishGrant=resolve;});
   if(window.probeHandoff==='reject')throw Error('Fixture grant refused');
   return {success:true,workspace:clone(w),grant:'a'.repeat(64)};
  }
  if(w&&body.operation==='approve')window.native.forceWaiting=null;
  if(w&&window.native.forceWaiting!==undefined){if(window.native.forceWaiting)w.waiting=window.native.forceWaiting;else delete w.waiting;}
  if(body.operation==='detach'){spaces.delete(body.workspaceId);return {success:true};}
  if(w&&window.inlineLaunchProbe&&body.operation==='resume'){w.owner='agent';w.epoch++;w.observation={id:'fixture-observation'};}
  if(w&&window.inlineLaunchProbe&&body.operation==='take'){w.owner='human';w.epoch++;w.observation=null;}
  if(w&&window.inlineLaunchProbe&&body.operation==='grant')return {success:true,workspace:clone(w),grant:'fixture-explicit-grant'};
  return {success:true,workspace:w?clone(w):null};};
}
// kind=elsewhere: another window (the 「브라우저」 window) holds this browser's pages. Native refuses every page operation
// here with its exact sentence until that window lets them go (window.ownerGone).
if(kind==='elsewhere'){
 const refusal='This browser belongs to another Workroom window.';window.native={ops:[],shown:[]};window.isTauri=true;
 window.__TAURI_INTERNALS__={transformCallback:()=>0,invoke:async(cmd,args)=>{
  if(cmd==='browser_open_take')return null;
  if(cmd==='show_workroom_browser_owner'){window.native.shown.push(args.sessionId);return window.ownerGone?'':'agentstoz-browser';}
  if(cmd!=='workroom_browser_native')throw Error('Not in this fixture: '+cmd);
  const {sessionId,operation}=args;window.native.ops.push({operation,tab:args.tab});
  if(operation==='availability')return {available:true};
  if(operation==='tabs'&&window.ownerGone)return {available:true,sessionId,tabs:[]};
  throw refusal;}};
}
const start=async (projectId,agent,prompt)=>{
 const started={...session,id:'new-inline-room',targetId:projectId,agent};
 window.started.push({projectId,agent,prompt});window.startedSession=started;
 return started;
};
// This Mac's running Workrooms: one of 첫 프로젝트 with Codex, one of 둘째 프로젝트, one Claude session.
const session={id:'existing-room',targetId:'project-a',agent:'codex',state:'running',createdAt:'2026-11-20T00:01:00Z',exitCode:null,cols:100,rows:28};
const terminal=async body=>{
 window.terminalCalls.push(body.operation);
 if(body.operation==='read'){
  const started=body.sessionId===window.startedSession?.id;
  return {session:started?window.startedSession:session, chunks:body.after?[]:[{seq:1,text:started?'새 워크룸 응답':'응답 예시'}],nextCursor:1};
 }
 if(body.operation==='submission'&&body.submission.phase==='single'){
  const text=new TextDecoder().decode(Uint8Array.from(atob(body.submission.data),value=>value.charCodeAt(0)));
  window.sentReplies.push({sessionId:body.sessionId,text});
  return {submission:{id:body.submission.id,state:'written',revision:0,storeId:'store-001',epoch:'epoch-001'}};
 }
 return {features:['terminal-submission-v1'],sessions:[
  {...session,state:window.sessionExited?'exited':'running'},
  {...session,id:'second-room',targetId:'project-b'},
  {...session,id:'claude-room',agent:'claude'},
  ...(window.startedSession?[window.startedSession]:[]),
 ]};
};
const root=ReactDOM.createRoot(document.getElementById('root'));
function Fixture({visible,projectContext}){React.useLayoutEffect(()=>{document.getElementById('root').style.visibility=visible?'':'hidden';},[visible]);
return React.createElement(BrowserHubPanel,{visible,projectContext,projects:kind==='no-projects'?[]:projects,ports,request,startWorkroom:start,terminal,openWorkroom:session=>{window.openedWorkroom=session?.id??true;},onMemoryDraft:(projectId,title,prompt)=>{window.memoryDraft={projectId,title,prompt};},placementMenu:kind==='elsewhere'});}
window.setHubProject=projectId=>{window.projectContext={spaceId:'agentstoz-browser-hub',projectId};window.showHub(true);};
window.showHub=visible=>root.render(React.createElement(Fixture,{visible,projectContext:window.projectContext}));window.showHub(true);</script>`;
const focusOnly=process.argv.includes('--handoff-focus-only');
for(const browserType of (focusOnly?[webkit]:[chromium,webkit]))for(const width of (focusOnly?[1100]:[1100,390])){
  const browser=await browserType.launch(),page=await browser.newPage({viewport:{width,height:820},userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
    await page.route(origin+'/browser-hub-fixture.html*',route=>route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html}));
    const open=async kind=>{await page.goto(origin+'/browser-hub-fixture.html'+(kind?'?kind='+kind:''));await page.getByTestId('browser-hub-panel').waitFor({timeout:10_000}).catch(error=>{if(errors.length)throw Error(errors.join('\n'));throw error;});};
    if(!focusOnly&&width===1100){
      await open('native');
      await page.getByTestId('browser-hub-settings-toggle').click();
      await page.getByTestId('browser-hub-picker-toggle').click();
      const chrome=page.getByTestId('browser-hub-chrome');
      const profile=chrome.getByLabel('Chrome 프로필 선택');
      const refresh=chrome.getByTestId('browser-hub-chrome-refresh');
      await profile.selectOption('chrome:Profile 1');
      await refresh.click();
      await chrome.getByRole('status').filter({hasText:'새 북마크 1개 추가'}).waitFor();
      assert.match(await refresh.textContent(),/다시 가져오기/);
      assert.equal(await chrome.locator('time').getAttribute('datetime'),'2026-12-03T08:00:00.000Z');
      await profile.selectOption('chrome:Default');
      assert.equal(await chrome.locator('time').count(),0,'refresh history is per Chrome profile');
      await page.evaluate(()=>{window.chromeRefreshRefused=true;});
      await refresh.click();
      await chrome.getByRole('alert').waitFor();
      assert.equal(await chrome.locator('time').count(),0,'a failed import does not record a success');
      await page.evaluate(()=>{window.chromeRefreshRefused=false;});
      await refresh.click();
      await chrome.getByRole('status').filter({hasText:'새 북마크 1개 추가'}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.bookmarkCalls.map(call=>call.args.profileId)),
        ['chrome:Profile 1','chrome:Default','chrome:Default']);
      await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('agentstoz.browser.chrome-bookmark-refresh.')).forEach(key=>localStorage.removeItem(key)));
      for(const kind of ['unavailable-win','unavailable-mac']){
        await open(kind);
        await page.getByTestId('owned-browser-unavailable').waitFor();
        await page.getByTestId('browser-hub-settings-toggle').click();
        const settings=page.getByTestId('browser-hub-settings');
        assert.equal(await settings.getByTestId('browser-hub-picker-toggle').count(),0,'a Chrome profile cannot open an embedded page when the native engine is unavailable');
        const keychain=settings.getByRole('button',{name:'아젠투지 브라우저 키체인',exact:true});
        assert.equal(await keychain.count(),kind==='unavailable-mac'?1:0,'the independent native Keychain remains available to Mac');
        if(kind==='unavailable-mac'){
          await keychain.click();
          await settings.getByTestId('browser-hub-keychain').waitFor();
        }
        assert.equal(await page.evaluate(()=>window.native.ops.some(op=>op.operation==='open')),false);
      }
    }
    if(browserType===webkit&&width===1100){
      for(const outcome of ['success','reject','leave','other-control']){
        await open('native');
        const assist=page.getByTestId('browser-hub-assist'),task=page.getByTestId('browser-hub-task');
        const address=page.getByTestId('owned-browser-address');
        await address.fill('https://example.test/focus');await page.getByTestId('owned-browser-open').click();
        const direct=page.getByTestId('workroom-browser-handoff');await direct.waitFor();
        await page.getByTestId('browser-hub-assist-toggle').click();
        await task.fill('Keep this draft');await page.getByTestId('browser-hub-assist-toggle').click();
        assert.equal(await assist.isHidden(),true);
        await page.evaluate(outcome=>{window.probeHandoff=outcome;},outcome);
        await direct.click();
        await page.waitForFunction(()=>typeof window.finishGrant==='function');
        if(outcome==='leave'){
          await page.evaluate(()=>window.showHub(false));await assist.waitFor({state:'hidden'});
          await page.evaluate(()=>window.showHub(true));await assist.waitFor({state:'visible'});
        }
        if(outcome==='other-control')await page.getByTestId('browser-hub-assist-toggle').focus();
        await page.evaluate(()=>window.finishGrant());
        await page.waitForFunction(()=>!document.querySelector('[data-testid=browser-hub-task]').disabled);
        assert.equal(await task.inputValue(),'Keep this draft');
        assert.equal(await task.evaluate(node=>node===document.activeElement),outcome==='success','handoff focus: '+outcome);
        if(outcome==='other-control')assert.equal(await page.getByTestId('browser-hub-assist-toggle').evaluate(node=>node===document.activeElement),true);
        if(outcome==='success'){
          const visible=await task.evaluate(node=>{
            const r=node.getBoundingClientRect(),sheet=node.closest('[data-testid=browser-hub-assist]').getBoundingClientRect();
            return r.bottom>Math.max(0,sheet.top)&&r.top<Math.min(innerHeight,sheet.bottom);
          });
          assert.equal(visible,true,'task input scrolls into view');
        }
        const effects=await page.evaluate(()=>({actions:window.calls.filter(c=>['resume','grant'].includes(c.operation)).map(c=>c.operation),
          locked:window.native.ops.some(op=>op.operation==='lock'),started:window.started.length,submitted:window.terminalCalls.filter(op=>op==='submit').length}));
        assert.deepEqual(effects,{actions:['resume','grant'],locked:true,started:0,submitted:0});
      }
      console.log('PASS direct handoff focus, rejection, browser exit and later focus choice');
    }
    if(focusOnly)continue;
    await open();
    const panel=page.getByTestId('browser-hub-panel');
    // The person's own browser: a heading, a plain explanation, and the built-in browser (unavailable here: no Tauri).
    assert.equal(await panel.getByRole('heading',{name:'브라우저',exact:true}).count(),1);
    await page.getByTestId('owned-browser-unavailable').waitFor();
    assert.equal(await page.getByTestId('browser-hub-settings').isHidden(),true,'settings start closed');
    assert.equal(await page.getByTestId('browser-hub-assist').isHidden(),true,'AI tools start closed');
    assert.equal(await page.getByTestId('browser-hub-spaces-menu').isHidden(),true,'Spaces start closed');
    const initialStage=await page.getByTestId('browser-hub-stage').boundingBox();
    const initialPanel=await panel.boundingBox();
    // Without the Mac Space bar the tools take one row of their own; closed panels take nothing else from the page.
    const initialTools=await page.getByTestId('browser-hub-tools').boundingBox();
    assert(initialStage&&initialPanel&&initialTools&&initialStage.height>=initialPanel.height-initialTools.height-48,'the browser fills the window below the one toolbar row and the web build one-line note');
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-browser-default.png`});
    // The project, its localhost page and its Workroom are in 「AI에게 맡기기」: the project is where AI work goes (2026-11-27).
    await page.getByTestId('browser-hub-assist-toggle').click();
    // The project's registered localhost page is offered; a project without a port offers nothing.
    const chip=page.getByTestId('browser-hub-localhost');
    assert.equal(await chip.count(),1);assert.equal(await chip.getAttribute('data-url'),'http://localhost:5173');
    await page.getByTestId('browser-hub-project').selectOption('project-b');assert.equal(await chip.count(),0);
    await page.getByTestId('browser-hub-project').selectOption('project-a');
    // The toolbar never moves when a panel opens: every toggle keeps its place (persona review: "where did my buttons go?").
    const toggles=async()=>Promise.all(['browser-hub-settings','browser-hub-spaces-menu','browser-hub-assist'].map(id=>page.getByTestId(id+'-toggle').boundingBox()));
    const openToggles=await toggles();
    await page.getByTestId('browser-hub-settings-toggle').click();
    assert.equal(await page.getByTestId('browser-hub-assist').isHidden(),true,'one panel at a time');
    for(const [index,box] of (await toggles()).entries())assert.ok(Math.abs(box.x-openToggles[index].x)<1&&Math.abs(box.y-openToggles[index].y)<1,'a toggle stays where it was');
    // The open Settings panel has its own bottom edge: it shares the height with the page, and the choice is kept on this Mac.
    const settingsEdge=page.getByRole('separator',{name:'설정 높이'}),settingsBox=page.getByTestId('browser-hub-settings');
    await settingsEdge.waitFor();
    const edgeBox=await settingsEdge.boundingBox(),panelBox=await settingsBox.boundingBox();
    assert.ok(Math.abs(edgeBox.y-(panelBox.y+panelBox.height))<8,'the height divider sits right under the Settings panel');
    await settingsEdge.press('Home');
    assert.equal(Number(await settingsEdge.getAttribute('aria-valuenow')),80,'Home shrinks Settings to its minimum');
    assert.ok(Math.abs((await settingsBox.boundingBox()).height-80)<2,'the Settings panel follows the divider');
    await settingsEdge.press('ArrowDown');
    assert.equal(Number(await settingsEdge.getAttribute('aria-valuenow')),104,'the keyboard grows Settings one step');
    const stageBefore=(await page.getByTestId('browser-hub-stage').boundingBox()).height;
    if(browserType===chromium){
      const bar=await settingsEdge.boundingBox();
      await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);
      await page.mouse.down();await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2+60,{steps:4});await page.mouse.up();
      assert.ok(Number(await settingsEdge.getAttribute('aria-valuenow'))>=150,'dragging the edge down makes Settings taller');
      assert.ok((await page.getByTestId('browser-hub-stage').boundingBox()).height<stageBefore,'the page gives up the height Settings takes');
    }
    await settingsEdge.press('End');
    const tallest=Number(await settingsEdge.getAttribute('aria-valuenow'));
    assert.ok((await page.getByTestId('browser-hub-stage').boundingBox()).height>=238,'the tallest Settings still leaves the page its 240px');
    assert.equal(JSON.parse(await page.evaluate(()=>localStorage.getItem('agentstoz.browserHubPanelHeights'))).settings,tallest,'the chosen height is kept on this Mac');
    await settingsEdge.dblclick();
    assert.equal(await settingsEdge.getAttribute('aria-valuenow'),null,'double-click returns Settings to its content height');
    // Handing the page to an AI waits for a page that the person handed over; nothing starts by itself.
    await page.getByTestId('browser-hub-assist-toggle').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-settings]').hidden);
    assert.equal(await page.getByRole('separator',{name:'설정 높이'}).count(),0,'a closed panel has no divider');
    const pageBox=await page.getByTestId('browser-hub-stage').boundingBox();
    const chatBox=await page.getByTestId('browser-hub-ai').boundingBox();
    assert(pageBox&&chatBox);
    if(width>730)assert(chatBox.x>=pageBox.x+pageBox.width,'chat opens beside the page');
    else assert(chatBox.y>=pageBox.y+pageBox.height,'chat opens below the page in a narrow window');
    if(browserType===chromium&&width>730){
      await page.getByText('웹 작업을 프로젝트에 기억하기',{exact:true}).click();
      const draftButton=page.getByRole('button',{name:'워크룸에 저장 초안 열기'});
      assert.equal(await draftButton.isDisabled(),true,'a site never chooses the memory destination');
      await page.getByLabel('저장할 프로젝트',{exact:true}).selectOption('project-b');
      await page.getByLabel('남길 결과와 절차',{exact:true}).fill('Studio에서 지난 28일 조회를 검증했습니다.');
      const previousStarts=await page.evaluate(()=>window.started.length);
      await draftButton.click();
      const draft=await page.evaluate(()=>window.memoryDraft);
      assert.equal(draft?.projectId,'project-b');
      assert.match(draft?.prompt,/지난 28일/);
      assert.equal(await page.evaluate(()=>window.started.length),previousStarts,'memory preview starts no agent');
      await page.getByText('웹 작업을 프로젝트에 기억하기',{exact:true}).click();
    }
    const send=page.getByTestId('browser-hub-send');
    assert.equal(await send.isDisabled(),true);
    assert.match(await page.getByTestId('browser-hub-send-reason').innerText(),/①「이 페이지 넘기기」/);
    assert.equal(await send.evaluate(button=>{
      const rect=button.getBoundingClientRect();
      const topElement=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return button.contains(topElement);
    }),true,'the chat composer keeps Send visible without scrolling its setup controls');
    assert.deepEqual(await page.evaluate(()=>window.started),[]);
    // Only the AIs that keep the page are offered.
    assert.deepEqual(await page.getByTestId('browser-hub-agent').locator('option').evaluateAll(options=>options.map(o=>o.value)),['codex','claude']);
    // The browser never runs an operation on its own: at most status and Space-overview reads, no connect, grant or agent action.
    await page.getByTestId('browser-hub-spaces-menu-toggle').click();
    await page.getByTestId('browser-hub-spaces-empty').waitFor();
    const resize=page.getByRole('separator',{name:'작업 현황 높이'});
    await resize.waitFor();
    const original=Number(await resize.getAttribute('aria-valuenow'));
    await resize.press('Home');
    const compact=Number(await resize.getAttribute('aria-valuenow'));
    assert.ok(compact<original,'Space height can be reduced to give the webpage room');
    await resize.press('ArrowDown');
    assert.ok(Number(await resize.getAttribute('aria-valuenow'))>compact,'keyboard increases the panel height');
    if(browserType===chromium){
      const before=Number(await resize.getAttribute('aria-valuenow')),bar=await resize.boundingBox();
      await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2);
      await page.mouse.down();await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height/2+35,{steps:4});await page.mouse.up();
      assert.ok(Number(await resize.getAttribute('aria-valuenow'))>before,'dragging the bottom edge increases the panel height');
    }

    const calls=await page.evaluate(()=>window.calls);
    // The profile list read (hub-profiles) is the panel's own list, not a browser operation.
    assert.deepEqual(calls.filter(call=>call.operation!=='status'&&call.operation!=='spaces'&&call.operation!=='hub-profiles'),[]);
    assert.ok(calls.some(call=>call.operation==='spaces'&&Object.keys(call).length===1),'the Space overview reads the list with no arguments');
    await page.getByTestId('browser-hub-assist-toggle').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-spaces-menu]').hidden);
    await page.getByTestId('browser-hub-open-workroom').click();assert.equal(await page.evaluate(()=>window.openedWorkroom),true);
    // An existing Workroom of this project and AI can be the destination; others are not offered.
    const assist=page.getByTestId('browser-hub-assist'),settings=page.getByTestId('browser-hub-settings');
    // Opening one menu closes the other in its toggle event: wait for both before the next step.
    const only=async(id,other)=>page.waitForFunction(([id,other])=>document.querySelector(`[data-testid=${id}]`)?.hidden===false&&document.querySelector(`[data-testid=${other}]`)?.hidden!==false,[id,other]);
    const showAssist=async()=>{if(await assist.evaluate(node=>node.hidden))await page.getByTestId('browser-hub-assist-toggle').click();await only('browser-hub-assist','browser-hub-settings');};
    const showSettings=async()=>{if(await settings.evaluate(node=>node.hidden))await page.getByTestId('browser-hub-settings-toggle').click();await only('browser-hub-settings','browser-hub-assist');};
    const destination=page.getByTestId('browser-hub-destination');
    await showAssist();
    await destination.locator('option[value="existing-room"]').waitFor({state:'attached'});
    assert.deepEqual(await destination.locator('option').evaluateAll(options=>options.map(option=>option.value)),['','existing-room']);
    assert.equal(await destination.inputValue(),'','nothing is chosen before the person chooses');
    await destination.selectOption('existing-room');
    await page.getByTestId('browser-hub-chat-output').getByText('응답 예시',{exact:true}).waitFor();
    const draft=page.getByTestId('browser-hub-task');
    await draft.fill('후속 질문 초안');
    await page.getByRole('button',{name:'워크룸 채팅 닫기'}).click();
    await page.getByTestId('browser-hub-ai').waitFor({state:'hidden'});
    await showAssist();
    assert.equal(await draft.inputValue(),'후속 질문 초안');
    await page.getByTestId('browser-hub-send').click();
    await page.getByTestId('browser-hub-delivery').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sentReplies),[{sessionId:'existing-room',text:'후속 질문 초안\r'}]);
    assert.equal(await draft.inputValue(),'');
    await page.getByTestId('browser-hub-open-workroom').click();
    assert.equal(await page.evaluate(()=>window.openedWorkroom),'existing-room');
    // Coming back: the last Workroom chosen for this project is chosen again while it still runs, and says so.
    await open();await showAssist();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-destination]')?.value==='existing-room');
    assert.match(await destination.locator('option[value="existing-room"]').innerText(),/지난번/);
    assert.match(await page.getByTestId('browser-hub-send').innerText(),/답장 보내기/);
    // It belongs to that project: another project starts with 「새 워크룸」, and the first gets its choice back.
    await page.getByTestId('browser-hub-project').selectOption('project-b');await showAssist();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-destination]')?.value==='');
    assert.equal(await destination.locator('option[value="existing-room"]').count(),0);
    await page.getByTestId('browser-hub-project').selectOption('project-a');await showAssist();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-destination]')?.value==='existing-room');
    // A remembered Workroom that has ended is not offered, and no stale warning stands in for it.
    await page.goto(origin+'/browser-hub-fixture.html?exited=1');await page.getByTestId('browser-hub-panel').waitFor();await showAssist();
    await page.waitForFunction(()=>window.terminalCalls.length>0);
    assert.equal(await destination.inputValue(),'');
    assert.equal(await destination.locator('option[value="existing-room"]').count(),0);
    assert.equal(await page.getByTestId('browser-hub-send-reason').innerText().then(text=>/사용할 수 없습니다/.test(text)),false);
    // One ending while chosen: the choice stays visible as unavailable and nothing can be sent to it.
    await open();await showAssist();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-destination]')?.value==='existing-room');
    await page.evaluate(()=>{window.sessionExited=true;});
    await page.getByTestId('browser-hub-refresh').click();
    await destination.locator('option[value="existing-room"]:disabled').waitFor({state:'attached'});
    assert.equal(await page.getByTestId('browser-hub-send').isDisabled(),true);
    // Choosing 「새 워크룸」 forgets the project's choice.
    await destination.selectOption('');await open();await showAssist();
    await page.waitForFunction(()=>window.terminalCalls.length>0);
    assert.equal(await destination.inputValue(),'');
    const box=await panel.boundingBox();assert(box&&box.width<=width+1,'the panel fits the window');
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-hub.png`});
    await open('native');
    const picker=page.getByTestId('browser-space-picker');
    const search=page.getByTestId('browser-hub-start-search');
    await search.click();
    assert(await page.getByTestId('owned-browser-address').evaluate(input=>input===document.activeElement),'the empty tab focuses the actual address field');
    await page.getByTestId('owned-browser-address').blur();
    for(const theme of ['gray','dark']){
      await page.evaluate(theme=>{
        document.documentElement.dataset.desktopAppearance='';
        document.documentElement.dataset.appTheme=theme;
      },theme);
      const appearance=await picker.evaluate(node=>{
        const bar=getComputedStyle(node).backgroundColor;
        const surface=getComputedStyle(node.closest('html')).getPropertyValue('--surface').trim();
        const sample=document.createElement('span');sample.style.color=surface;node.append(sample);
        const expected=getComputedStyle(sample).color;sample.remove();
        const luminance=rgb=>rgb.match(/[\d.]+/g).slice(0,3).map(n=>{
          const c=Number(n)/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;
        }).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
        const labels=[...node.querySelectorAll('label,select,button')];
        const contrast=Math.min(...labels.map(label=>{
          const style=getComputedStyle(label);
          const background=style.backgroundColor==='rgba(0, 0, 0, 0)'?bar:style.backgroundColor;
          const a=luminance(style.color),b=luminance(background);
          return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        }));
        const bounds=node.getBoundingClientRect();
        return {bar,expected,contrast,overflow:labels.some(label=>{
          const box=label.getBoundingClientRect();return box.left<bounds.left||box.right>bounds.right;
        })};
      });
      assert.equal(appearance.bar,appearance.expected,`${theme} picker follows the desktop surface`);
      assert(appearance.contrast>=4.5,`${theme} picker text contrast: ${appearance.contrast}`);
      assert(!appearance.overflow,`${theme} picker fits ${width}px`);
      const bar=await picker.boundingBox(),browser=await panel.boundingBox();
      assert(bar&&browser&&bar.y+bar.height<=browser.y+1&&bar.width===browser.width,'the picker sits above the browser at full width');
      await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-browser-${theme}.png`});
    }
    const newSpace=page.getByTestId('browser-space-add'),manage=page.getByTestId('browser-profile-manage');
    const name=page.getByTestId('browser-profile-name'),saveProfile=page.getByTestId('browser-profile-save');
    const profiles=picker.getByTestId('browser-space-profile');
    const selectedSpace=picker.locator('[data-testid="browser-space-select"][aria-pressed=true]');
    const originalSpaceId=await panel.getAttribute('data-space');
    await newSpace.click();
    assert.equal(await name.count(),0,'a new Space opens without asking for a name');
    assert.equal(await selectedSpace.textContent(),'스페이스 1');
    const secondDefaultSpaceId=await panel.getAttribute('data-space');
    assert.notEqual(secondDefaultSpaceId,originalSpaceId);
    await manage.click();await page.getByTestId('browser-profile-add').click();
    assert.equal(await name.inputValue(),'');
    assert(await saveProfile.isDisabled(),'only a profile needs a name');
    await name.fill('테스트 프로필');await saveProfile.click();
    await name.waitFor({state:'detached'});
    assert.equal(await profiles.locator('option:checked').textContent(),'테스트 프로필');
    assert.equal(await selectedSpace.textContent(),'스페이스 2');
    await newSpace.click();
    assert.equal(await selectedSpace.textContent(),'스페이스 3');
    const personalSpaceId=await panel.getAttribute('data-space');
    await manage.click();await page.getByTestId('browser-profile-rename').click();
    await name.fill('개인 프로필');await saveProfile.click();
    await name.waitFor({state:'detached'});
    assert.equal(await panel.getAttribute('data-space'),personalSpaceId,'renaming a profile preserves the Space identity');
    await open('native');
    assert.equal(await profiles.locator('option:checked').textContent(),'개인 프로필');
    assert.equal(await panel.getAttribute('data-space'),personalSpaceId,'reopening restores the profile’s last Space');
    const showShortcut=id=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('agentstoz-browser:show-space-local',{detail})),id);
    await showShortcut('missing-space');
    assert.equal(await panel.getAttribute('data-space'),personalSpaceId,'a stale profile shortcut is ignored');
    await showShortcut(secondDefaultSpaceId);
    await page.waitForFunction(id=>document.querySelector('[data-testid=browser-hub-panel]')?.getAttribute('data-space')===id,secondDefaultSpaceId);
    assert.equal(await profiles.locator('option:checked').textContent(),'기본');
    await showShortcut(personalSpaceId);
    await page.waitForFunction(id=>document.querySelector('[data-testid=browser-hub-panel]')?.getAttribute('data-space')===id,personalSpaceId);
    const overviewOpen=picker.getByTestId('browser-space-overview-open');
    const overview=page.getByTestId('browser-space-overview');
    const card=id=>overview.locator('[data-testid=browser-space-overview-card][data-space="'+id+'"]');
    await page.evaluate(({current,first,second})=>{
     const sample=(sessionId,id,title,owner='human')=>({id,sessionId,targetId:'agentstoz-browser-hub-target',source:'owned',owner,connection:'connected',title,url:'https://example.test/',tabs:2,waiting:null});
     window.sampleSpaces=[{...sample(first,'overview-1','주간 리포트'),preview:{pageId:'page-1',epoch:2}},
      {...sample(current,'overview-2','업무 대시보드'),preview:{pageId:'page-2',epoch:3}},sample(second,'overview-3','작업 목록','agent'),
      {...sample(current,'overview-workroom','Other Workroom'),targetId:'project-a',preview:{pageId:'other',epoch:1}}];
    },{current:personalSpaceId,first:originalSpaceId,second:secondDefaultSpaceId});
    await overviewOpen.click();
    await overview.getByRole('heading',{name:'모든 스페이스'}).waitFor();
    assert.equal(await overview.getByTestId('browser-space-overview-card').count(),4,'all saved Spaces appear across profiles');
    assert.equal(await overview.getByTestId('browser-space-overview-card').first().getAttribute('data-space'),personalSpaceId,'the active Space is visible first even on a narrow window');
    assert.equal(await card(personalSpaceId).getAttribute('aria-current'),'true');
    assert(await card(personalSpaceId).evaluate(button=>button===document.activeElement),'the active Space receives focus');
    await card(originalSpaceId).locator('img').waitFor();
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid=browser-space-overview] img')].filter(img=>img.naturalWidth>0).length===2);
    assert.match(await card(secondDefaultSpaceId).textContent(),/AI가 사용 중/);
    assert.equal(await overview.getByText('Other Workroom').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.operation==='personal-preview').map(c=>c.workspaceId)),['overview-1','overview-2']);
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-space-overview.png`});
    await page.keyboard.press('Escape');
    await overview.waitFor({state:'detached'});
    assert(await overviewOpen.evaluate(button=>button===document.activeElement),'closing returns focus to the launcher');
    assert.equal(await panel.getAttribute('data-space'),personalSpaceId);
    await page.evaluate(()=>{window.delayPreview=true;window.releasePreview=null;});
    await overviewOpen.click();
    await page.waitForFunction(()=>!!window.releasePreview);
    await page.keyboard.press('Escape');
    await overview.waitFor({state:'detached'});
    await page.evaluate(()=>{window.delayPreview=false;window.releasePreview();});
    assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='personal-preview').length),3,'closing stops the remaining queued previews');
    await overviewOpen.click();
    await card(secondDefaultSpaceId).press('Enter');
    await overview.waitFor({state:'detached'});
    assert.equal(await panel.getAttribute('data-space'),secondDefaultSpaceId,'the overview switches to the exact selected Space across profiles');
    await overviewOpen.click();
    const createProfile=overview.getByLabel('새 스페이스의 프로필');
    await createProfile.selectOption('chrome-linked-default');
    await overview.getByRole('button',{name:'새 스페이스',exact:true}).click();
    await overview.waitFor({state:'detached'});
    assert.match(await panel.getAttribute('data-space'),/--chrome-linked-default--/);
    assert.equal(await profiles.locator('option:checked').textContent(),'업무');
    await manage.click();await page.getByTestId('browser-profile-delete').click();
    await page.getByTestId('browser-profile-confirm-delete').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.options.length===2);
    await page.evaluate(()=>{window.sampleSpaces=null;});
    await profiles.selectOption({label:'기본'});
    assert.equal(await panel.getAttribute('data-space'),secondDefaultSpaceId);
    await picker.getByRole('button',{name:'스페이스 닫기 · 기본 스페이스',exact:true}).click();
    await picker.getByRole('button',{name:'기본 스페이스',exact:true}).waitFor({state:'detached'});
    assert.equal(await panel.getAttribute('data-space'),secondDefaultSpaceId,'closing the other Space preserves the current one');
    await profiles.selectOption({label:'개인 프로필'});
    assert.equal(await panel.getAttribute('data-space'),personalSpaceId);
    await manage.click();await page.getByTestId('browser-profile-delete').click();
    assert.equal(await profiles.locator('option:checked').textContent(),'개인 프로필','deletion waits for confirmation');
    await page.getByTestId('browser-profile-confirm-delete').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.options.length===1);
    assert.equal(await profiles.locator('option:checked').textContent(),'기본');
    assert.equal(await panel.getAttribute('data-space'),secondDefaultSpaceId,'deleting one profile preserves the other');
    await open('native');
    assert.equal(await profiles.locator('option').count(),1,'the deleted profile does not return on reload');
    // 2026-12-12: the list lives in a file in app data; this WebView's storage is only its cache.
    await manage.click();
    assert(await page.getByTestId('browser-profile-delete').isDisabled(),'the default profile cannot be deleted');
    await page.getByTestId('browser-profile-default-note').waitFor();
    await page.getByTestId('browser-profile-add').click();await name.fill('복구 확인');await saveProfile.click();await name.waitFor({state:'detached'});
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')??'null')?.layout.profiles.some(p=>p.profileName==='복구 확인'));
    await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('agentstoz:browser-'))localStorage.removeItem(key);});
    await open('native');
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.options.length===2);
    assert.deepEqual(await profiles.locator('option').allTextContents(),['기본','복구 확인'],'clearing WebView storage does not lose the profile list');
    // A leftover profile folder no profile names: listed under 프로필 관리, and 「다시 연결」 adds it back as a profile.
    const leftover='hub-profile-'+'ab12cd'.padEnd(32,'0');
    await page.evaluate(key=>localStorage.setItem('fixture:hub-orphans',JSON.stringify([key])),leftover);
    await manage.click();
    const leftovers=page.getByTestId('browser-profile-leftovers');await leftovers.waitFor();
    assert.match(await leftovers.textContent(),/이 Mac에 남은 프로필 데이터/);
    await leftovers.getByTestId('browser-profile-reconnect').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.options.length===3);
    assert.equal(await profiles.locator('option:checked').textContent(),'이전 프로필 ab12cd');
    assert.ok((await panel.getAttribute('data-space')).includes('--'+leftover+'--'),'the reconnected profile opens in its own data folder');
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).layout.profiles.some(p=>p.profileKey===key),leftover);
    // A damaged file is said out loud and left as it is.
    await page.evaluate(()=>localStorage.setItem('fixture:hub-profile-file','unreadable'));
    await open('native');
    await page.getByTestId('browser-profile-file-error').waitFor();
    await newSpace.click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('fixture:hub-profile-file')),'unreadable','an unreadable file is never replaced');
    assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='hub-profiles-save').length),0);
    await page.evaluate(()=>localStorage.clear());
    // 2026-12-12 review: a window whose first read failed says so quietly, keeps the person's change as pending, reads again,
    // and writes it when the file has not moved; when the file moved on it asks instead of dropping the change.
    await open('native');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')??'null')?.revision===1);
    await page.evaluate(()=>localStorage.setItem('fixture:hub-down','1'));
    await open('native');
    const unsynced=page.getByTestId('browser-profile-file-unsynced');await unsynced.waitFor();
    assert.equal(await unsynced.getAttribute('role'),'status','the unsynced notice is quiet');
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('오프라인 추가');await saveProfile.click();await name.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).revision),1,'nothing is written while the file cannot be read');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('agentstoz:browser-spaces:pending'))),{base:1});
    // Still down at the first timed retry (2 s); the next one (5 s later) reads it — no focus needed.
    await page.waitForFunction(()=>window.calls.filter(c=>c.operation==='hub-profiles').length>=2,undefined,{timeout:10_000});
    await page.evaluate(()=>localStorage.removeItem('fixture:hub-down'));
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).layout.profiles.some(p=>p.profileName==='오프라인 추가'),undefined,{timeout:15_000});
    await unsynced.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).revision),2);
    assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz:browser-spaces:pending')),null);
    // The file moves on (another window renamed a profile) while this window holds a pending change.
    await page.evaluate(()=>localStorage.setItem('fixture:hub-down','1'));
    await open('native');await unsynced.waitFor();
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('충돌 추가');await saveProfile.click();await name.waitFor({state:'detached'});
    await page.evaluate(()=>{const file=JSON.parse(localStorage.getItem('fixture:hub-profile-file'));file.revision++;file.layout.profiles=file.layout.profiles.map(p=>p.profileName==='오프라인 추가'?{...p,profileName:'다른 창 이름'}:p);localStorage.setItem('fixture:hub-profile-file',JSON.stringify(file));localStorage.removeItem('fixture:hub-down');window.dispatchEvent(new Event('focus'));});
    const diverged=page.getByTestId('browser-profile-file-diverged');await diverged.waitFor({timeout:15_000});
    assert.match(await diverged.textContent(),/이 창에서 바꾼 프로필 목록을 저장하지 못했습니다/);
    assert.ok((await profiles.locator('option').allTextContents()).includes('충돌 추가'),'the person\'s change stays on screen');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).revision),3,'the moved file is not written by itself');
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-profile-file-diverged.png`});
    await page.getByTestId('browser-profile-file-keep-local').click();
    await diverged.waitFor({state:'detached'});
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).layout.profiles.some(p=>p.profileName==='충돌 추가'));
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).revision),4,'「다시 저장」 writes once, against the file as it is now');
    // 2026-12-12 second review: a cleared WebView edited before the file was read cannot put its defaults over the saved list —
    // the choice is 「합쳐서 저장」, which only adds this window's profile.
    await page.evaluate(()=>{for(const key of ['agentstoz:browser-spaces:v2','agentstoz:browser-spaces:file-revision','agentstoz:browser-spaces:pending'])localStorage.removeItem(key);localStorage.setItem('fixture:hub-down','1');});
    await open('native');await unsynced.waitFor();
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('지운 뒤 추가');await saveProfile.click();await name.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('agentstoz:browser-spaces:pending'))),{base:null});
    await page.evaluate(()=>{localStorage.removeItem('fixture:hub-down');window.dispatchEvent(new Event('focus'));});
    await diverged.waitFor({timeout:15_000});
    await page.getByTestId('browser-profile-file-merge-note').waitFor();
    const merge=page.getByTestId('browser-profile-file-keep-local');
    assert.equal(await merge.textContent(),'합쳐서 저장');
    await merge.click();await diverged.waitFor({state:'detached'});
    const mergedNames=await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture:hub-profile-file')).layout.profiles.map(p=>p.profileName));
    // (「다시 저장」 above kept this window's name 「오프라인 추가」 over the other window's rename.)
    assert.ok(mergedNames.includes('오프라인 추가')&&mergedNames.includes('충돌 추가')&&mergedNames.includes('지운 뒤 추가'),'the saved profiles stay and this window\'s profile is added: '+mergedNames.join(','));
    assert.ok((await profiles.locator('option').allTextContents()).includes('충돌 추가'),'the window now shows the merged list');
    await page.evaluate(()=>localStorage.clear());
    // 2026-12-12: each profile has its keychain. Its own page shows the count once the list is unlocked and opens the keychain
    // filtered to it; a save goes to the current profile unless the person shares it; deleting a profile removes its data on
    // this Mac only when the person ticks the box.
    await open('native');
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('업무 키');await saveProfile.click();await name.waitFor({state:'detached'});
    const workKey=(await panel.getAttribute('data-space')).split('--')[1];
    assert.match(workKey,/^hub-profile-[a-f0-9]{32}$/);
    await page.evaluate(key=>{window.fixtureKeychain=[{origin:'https://home.example',profiles:['agentstoz-browser-hub']},{origin:'https://legacy.example',profiles:null},{origin:'https://shared.example',profiles:['*']},{origin:'https://work.example',profiles:[key]}];},workKey);
    await manage.click();
    const keychainCount=page.getByTestId('browser-profile-keychain-count');
    assert.match(await keychainCount.textContent(),/Mac 인증/,'the count waits for the keychain to be unlocked');
    await page.getByTestId('browser-profile-keychain-open').click();
    const keychainGroups=page.getByTestId('browser-hub-keychain-groups');await keychainGroups.waitFor();
    assert.match(await keychainGroups.textContent(),/「업무 키」 프로필의 키체인/);
    const shownGroups=()=>keychainGroups.getByTestId('browser-hub-keychain-group').evaluateAll(nodes=>nodes.map(node=>node.dataset.kind+':'+[...node.querySelectorAll('li > span')].map(span=>span.textContent).join(',')));
    await keychainGroups.getByTestId('browser-hub-keychain-list').click();
    await keychainGroups.getByTestId('browser-hub-keychain-group').first().waitFor();
    assert.deepEqual(await shownGroups(),['profile:https://work.example','shared:https://shared.example'],'filtered to the profile and the shared logins it can use');
    await keychainGroups.getByTestId('browser-hub-keychain-filter-clear').click();
    assert.deepEqual(await shownGroups(),['profile:https://work.example','shared:https://shared.example','profile:https://home.example','unlinked:https://legacy.example'],
     'the current profile first, then 「모든 프로필 공용」, then the other profile and the login no profile uses');
    assert.match(await keychainGroups.getByTestId('browser-hub-keychain-group').first().textContent(),/「업무 키」 프로필 · 지금 프로필/);
    const saveTo=page.getByTestId('browser-hub-keychain-save-to'),keychainBox=page.getByTestId('browser-hub-keychain');
    assert.equal(await saveTo.inputValue(),workKey,'a save defaults to the current profile');
    await keychainBox.getByLabel('사이트 주소').fill('https://new.example');
    await keychainBox.getByRole('button',{name:'로그인 저장·수정'}).click();
    await keychainBox.getByText('이 사이트의 로그인을 저장했습니다.').waitFor();
    assert.equal(await keychainGroups.getByTestId('browser-hub-keychain-group').count(),0,'a change forgets the list read before it');
    await saveTo.selectOption('*');
    await keychainBox.getByRole('button',{name:'로그인 저장·수정'}).click();
    await page.waitForFunction(()=>window.native.access.filter(call=>call.args.operation==='save').length===2);
    assert.deepEqual(await page.evaluate(()=>window.native.access.filter(call=>call.args.operation==='save').map(call=>call.args.profileScope)),[[workKey],['*']]);
    await keychainGroups.getByTestId('browser-hub-keychain-list').click();
    await keychainGroups.getByTestId('browser-hub-keychain-group').first().waitFor();
    await manage.click();
    assert.match(await keychainCount.textContent(),/저장한 로그인 1개 · 모든 프로필 공용 1개/);
    // Deleting without the box: the profile leaves the list; nothing on this Mac is removed.
    await page.getByTestId('browser-profile-delete').click();
    assert.equal(await page.getByTestId('browser-profile-remove-data').isChecked(),false,'removing data is off by default');
    await page.getByTestId('browser-profile-confirm-delete').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.options.length===1);
    assert.equal(await page.evaluate(()=>(window.removedFolders??[]).length),0);
    assert.equal(await page.evaluate(()=>window.native.access.filter(call=>call.args.operation==='unlink').length),0);
    assert.deepEqual(await page.evaluate(()=>window.fixtureKeychain.find(login=>login.origin==='https://work.example').profiles),[workKey]);
    // With the box: its folder and its place in saved logins go; a login only it used stays, linked to no profile.
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('임시');await saveProfile.click();await name.waitFor({state:'detached'});
    const tempKey=(await panel.getAttribute('data-space')).split('--')[1];
    await page.evaluate(key=>{window.fixtureKeychain.push({origin:'https://temp.example',profiles:[key]},{origin:'https://pair.example',profiles:[key,'agentstoz-browser-hub']});},tempKey);
    await manage.click();await page.getByTestId('browser-profile-delete').click();
    await page.getByTestId('browser-profile-remove-data').check();
    await page.getByTestId('browser-profile-confirm-delete').click();
    const dataResult=page.getByTestId('browser-profile-data-result');await dataResult.waitFor();
    assert.match(await dataResult.textContent(),/프로필 데이터 폴더를 지웠습니다/);
    assert.match(await dataResult.textContent(),/저장한 로그인 2개에서 이 프로필 연결을 뗐습니다\. 그중 1개는 「연결된 프로필 없음」으로 남았습니다/);
    assert.deepEqual(await page.evaluate(()=>window.removedFolders),[tempKey]);
    assert.deepEqual(await page.evaluate(()=>window.native.access.filter(call=>call.args.operation==='unlink').map(call=>call.args)),[{operation:'unlink',address:'',profileKey:tempKey}]);
    assert.deepEqual(await page.evaluate(()=>window.fixtureKeychain.filter(login=>/temp|pair/.test(login.origin)).map(login=>login.profiles)),[[],['agentstoz-browser-hub']],'no login is deleted');
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-profile-keychain-delete.png`});
    assert.deepEqual(await page.evaluate(()=>window.native.released),[tempKey],'the folder goes only after the browser let go of the profile');
    // The browser cannot confirm it let go (a view still open): nothing is deleted, and the screen says so.
    await manage.click();await page.getByTestId('browser-profile-add').click();await name.fill('붙잡힌');await saveProfile.click();await name.waitFor({state:'detached'});
    const heldKey=(await panel.getAttribute('data-space')).split('--')[1];
    await page.evaluate(()=>{window.holdProfile=true;});
    await manage.click();await page.getByTestId('browser-profile-delete').click();
    await page.getByTestId('browser-profile-remove-data').check();
    await page.getByTestId('browser-profile-confirm-delete').click();
    await page.waitForFunction(()=>/놓았는지 확인하지 못해/.test(document.querySelector('[data-testid=browser-profile-data-result]')?.textContent??''),undefined,{timeout:10_000});
    assert.deepEqual(await page.evaluate(()=>window.removedFolders),[tempKey],'no folder is removed while the browser holds the profile');
    assert.ok((await page.evaluate(()=>window.native.released)).filter(key=>key===heldKey).length>=2,'it asked again, bounded');
    await page.evaluate(()=>{window.holdProfile=false;});
    await page.evaluate(()=>localStorage.clear());
    // ⌘T in the sidebar's own browser: from its address bar it opens a second tab of that browser; typed in the AI task
    // field next to it, it opens nothing.
    await open('native');
    const address=page.getByTestId('owned-browser-address');await address.fill('https://example.com/hub-first');await page.getByTestId('owned-browser-open').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-stage]')?.getAttribute('data-owner')==='human'&&!document.querySelector('[data-testid=owned-browser-stage]'),undefined,{timeout:8000});
    await page.getByTestId('owned-browser-tabs').waitFor();assert.equal(await page.getByTestId('owned-browser-tab').count(),1);
    if(browserType===webkit&&width===1100){
      // A stationary press changes only the existing divider's shield. Moving it would also trigger a resize.
      await page.getByTestId('browser-hub-settings-toggle').click();
      const divider=page.getByTestId('browser-hub-settings-height'),bounds=await divider.boundingBox();
      assert(bounds);
      await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      const frameOps=()=>page.evaluate(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return window.native.ops.filter(op=>op.operation==='frame'||op.operation==='hide').map(op=>op.operation);
      });
      const beforePress=await frameOps();
      assert.equal(beforePress.at(-1),'frame');
      await page.mouse.down();
      try{
        assert.equal(await divider.getAttribute('data-native-browser-shield'),'true');
        assert.deepEqual((await frameOps()).slice(beforePress.length),['hide'],'holding the divider hides the native page');
      }finally{await page.mouse.up();}
      assert.deepEqual((await frameOps()).slice(beforePress.length),['hide','frame'],'releasing in place restores the page once');
      const settings=page.getByTestId('browser-hub-settings');
      await settings.evaluate(node=>node.setAttribute('role','menu'));
      assert.deepEqual((await frameOps()).slice(beforePress.length+2),['hide'],'an existing element becoming a menu hides the page');
      await settings.evaluate(node=>node.setAttribute('role','region'));
      assert.deepEqual((await frameOps()).slice(beforePress.length+2),['hide','frame'],'leaving the menu restores the page once');
      await page.getByTestId('browser-hub-settings-toggle').click();
    }
    await page.evaluate(()=>window.addEventListener('agentstoz-main:show-tab-local',event=>{window.bookmarksDestination=event.detail;}));
    await page.getByRole('button',{name:'북마크 목록 열기',exact:true}).click();
    await page.waitForFunction(()=>window.bookmarksDestination==='portal');
    // The star saves at once and opens its panel (2026-11-23): a new page goes into 「미분류」, not the first category.
    const star=page.getByTestId('workroom-browser-bookmark');
    await star.click();
    const bookmarkPanel=page.getByTestId('workroom-browser-bookmark-panel');
    await bookmarkPanel.waitFor();
    assert.equal(await bookmarkPanel.getAttribute('aria-modal'),'true','the panel hides the native page like the menu');
    assert(await bookmarkPanel.getByText('북마크에 추가했습니다').isVisible());
    assert.equal(await page.getByTestId('workroom-browser-bookmark-category').inputValue(),'');
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-testid')),'workroom-browser-bookmark-name');
    // Rename and file it under 공부; Enter in the name field is 「완료」.
    await page.getByTestId('workroom-browser-bookmark-category').selectOption('cat-study');
    await page.getByTestId('workroom-browser-bookmark-name').fill('첫 페이지');
    await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-bookmark-panel.png`});
    await page.getByTestId('workroom-browser-bookmark-name').press('Enter');
    await bookmarkPanel.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>window.bookmarkCalls.map(c=>[c.cmd,c.args.name??null,c.args.category??null])),[['portal_add_bookmark',null,null],['portal_update_bookmark','첫 페이지','cat-study']]);
    assert.equal(await star.getAttribute('aria-pressed'),'true');
    // The filled star reopens the panel with what was saved; the next page lands in the category chosen last.
    await star.click();await bookmarkPanel.waitFor();
    assert.equal(await page.getByTestId('workroom-browser-bookmark-name').inputValue(),'첫 페이지');
    assert.equal(await page.getByTestId('workroom-browser-bookmark-category').inputValue(),'cat-study');
    assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz.browser.bookmark-category')),'cat-study');
    // Escape closes without a change; the star again, then 「삭제」, removes it.
    await page.keyboard.press('Escape');await bookmarkPanel.waitFor({state:'detached'});
    await star.click();await bookmarkPanel.waitFor();
    await page.getByTestId('workroom-browser-bookmark-remove').click();
    await bookmarkPanel.waitFor({state:'detached'});
    await page.getByText('북마크에서 삭제했습니다').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.fixtureBookmarks),[]);
    assert.equal(await page.evaluate(()=>window.bookmarkCalls.filter(c=>c.cmd==='portal_update_bookmark').length),1,'Escape changed nothing');
    await page.waitForFunction(()=>document.querySelector('[data-testid=workroom-browser-bookmark]')?.getAttribute('aria-pressed')==='false');
    // Added again, the star press while the panel is open just closes it.
    await star.click();await bookmarkPanel.waitFor();
    assert.equal(await page.evaluate(()=>window.bookmarkCalls.at(-1).args.category),'cat-study');
    await star.click();await bookmarkPanel.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>window.fixtureBookmarks),['https://example.com/hub-first']);
    if(width===1100){
      await page.evaluate(()=>{window.inlineLaunchProbe=true;window.openedWorkroom=undefined;});
      await page.getByTestId('workroom-browser-handoff').click();
      await showAssist();
      await page.getByTestId('browser-hub-handoff').waitFor();
      await page.getByTestId('browser-hub-destination').selectOption('');
      await page.getByTestId('browser-hub-task').fill('이 페이지를 요약해 줘');
      await page.getByTestId('browser-hub-send').click();
      await page.getByTestId('browser-hub-chat-output').getByText('새 워크룸 응답',{exact:true}).waitFor();
      const starts=await page.evaluate(()=>window.started);
      assert.equal(starts.length,1,'the explicit handoff launches exactly one Workroom');
      assert.match(starts[0].prompt,/fixture-explicit-grant/);
      assert.equal(await page.evaluate(()=>window.openedWorkroom),undefined,'the reply stays beside the page');
      await page.screenshot({path:`${evidence}/${browserType.name()}-${width}-workroom-chat.png`});
      await page.getByRole('button',{name:'워크룸 채팅 닫기'}).click();
      await page.getByTestId('workroom-browser-take').click();
      await page.getByTestId('workroom-browser-handoff').waitFor();
      await page.evaluate(()=>{window.inlineLaunchProbe=false;});
    }
    // The tools live in the Space bar, so the tab row keeps its whole width and nothing is drawn over a tab (390px review).
    const tabBar=await page.getByTestId('owned-browser-tabs').boundingBox(),tools=await page.getByTestId('browser-hub-tools').boundingBox(),bar=await page.getByTestId('browser-space-picker').boundingBox();
    assert(tabBar&&tools&&bar&&tools.y>=bar.y-1&&tools.y+tools.height<=bar.y+bar.height+1,'the browser tools sit in the Space bar');
    assert(tools.y+tools.height<=tabBar.y+1,'the tools never cover the tab row');
    await page.waitForFunction(()=>window.native.takes>0);
    await page.evaluate(()=>{window.fakeHidden=true;Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.fakeHidden});document.dispatchEvent(new Event('visibilitychange'));});
    const takesWhileHidden=await page.evaluate(()=>window.native.takes);await page.waitForTimeout(1800);
    assert.equal(await page.evaluate(()=>window.native.takes),takesWhileHidden,'hidden browser stops request polling');
    await page.evaluate(()=>{window.fakeHidden=false;document.dispatchEvent(new Event('visibilitychange'));});
    await page.waitForFunction(previous=>window.native.takes>previous,takesWhileHidden);
    await page.evaluate(()=>{window.sampleSpaces=[{id:'space-hub',sessionId:'agentstoz-browser-hub',targetId:'agentstoz-browser-hub-target',source:'owned',profileName:'Chromium',owner:'human',connection:'connected',title:'Personal',url:'https://example.com',tabs:1,waiting:null},{id:'space-fixture',sessionId:'session-fixture',targetId:'project-a',source:'owned',profileName:'Chromium',owner:'human',connection:'connected',title:'Fixture',url:'https://example.com',tabs:1,waiting:null}];});
    await page.getByTestId('browser-hub-spaces-menu-toggle').click();
    const personalSpace=page.getByTestId('browser-hub-space').filter({hasText:'내 브라우저'});
    await personalSpace.waitFor();
    const spaceSearch=page.getByRole('searchbox',{name:'스페이스 검색'});
    await spaceSearch.fill('첫 프로젝트');assert.equal(await page.getByTestId('browser-hub-space').count(),1);
    await spaceSearch.fill('no-such-space');await page.getByText('검색 결과가 없습니다.').waitFor();
    await spaceSearch.fill('example.com');assert.equal(await page.getByTestId('browser-hub-space').count(),2);
    await spaceSearch.fill('');
    assert.equal(await personalSpace.getByRole('button',{name:'AI에게 돌려주기'}).count(),0,'the personal browser requires an explicit handoff');
    const fixtureSpace=page.getByTestId('browser-hub-space').filter({hasText:'첫 프로젝트'});
    // A late older poll cannot replace a newer explicit refresh, and returning from a hidden window refreshes at once.
    await page.evaluate(()=>{window.delayNextSpace=true;window.releaseSpace=null;});
    await page.getByRole('button',{name:'작업 현황 새로고침',exact:true}).click();
    await page.waitForFunction(()=>typeof window.releaseSpace==='function');
    await page.evaluate(()=>{window.sampleSpaces=window.sampleSpaces.map(s=>s.id==='space-fixture'?{...s,title:'Fresh page'}:s);});
    await page.getByRole('button',{name:'작업 현황 새로고침',exact:true}).click();
    await fixtureSpace.getByText('Fresh page', {exact:false}).waitFor();
    await page.evaluate(()=>window.releaseSpace());
    await page.waitForTimeout(100);
    assert.equal(await fixtureSpace.getByText('Fresh page', {exact:false}).count(),1,'late older response cannot replace the latest Space state');
    await page.evaluate(()=>{window.fakeHidden=true;document.dispatchEvent(new Event('visibilitychange'));window.sampleSpaces=window.sampleSpaces.map(s=>s.id==='space-fixture'?{...s,title:'Returned page'}:s);window.fakeHidden=false;document.dispatchEvent(new Event('visibilitychange'));});
    await fixtureSpace.getByText('Returned page', {exact:false}).waitFor({timeout:2000});
    await fixtureSpace.getByRole('button',{name:'워크룸 열기'}).click();
    await page.waitForFunction(()=>window.native.shown.length===1);
    assert.deepEqual(await page.evaluate(()=>window.native.shown),[{sessionId:'session-fixture',targetId:'project-a'}]);
    await page.evaluate(()=>{window.ownerMissing=true;});
    await fixtureSpace.getByRole('button',{name:'워크룸 열기'}).click();
    await page.getByText('이 스페이스가 열린 창을 찾지 못했습니다. 워크룸에서 다시 확인하세요.').waitFor();
    await page.getByTestId('browser-hub-settings-toggle').click();
    await page.getByRole('button',{name:'Chrome 프로필',exact:true}).click();
    const chrome=page.getByTestId('browser-hub-chrome');
    await chrome.getByLabel('Chrome 프로필 선택').selectOption('chrome:Profile 1');
    await chrome.getByRole('button',{name:'아젠투지 브라우저에서 열기',exact:true}).waitFor();
    assert.equal(await page.getByTestId('owned-browser-tab').count(),1,'selecting a profile alone leaves the current page open');
    await page.getByRole('button',{name:'아젠투지 브라우저 키체인',exact:true}).click();
    const keychain=page.getByTestId('browser-hub-keychain'),site=keychain.getByLabel('사이트 주소');
    assert.equal(await site.inputValue(),'https://example.com');
    await site.fill('http://example.com');
    assert.ok(await keychain.getByRole('button',{name:'로그인 저장·수정'}).isDisabled());
    await site.fill('https://user:pass@example.com');
    assert.ok(await keychain.getByRole('button',{name:'로그인 저장·수정'}).isDisabled());
    await site.fill('https://login.example.test:8443/sign-in?session=discard');
    await keychain.getByRole('button',{name:'로그인 저장·수정'}).evaluate(button=>{button.click();button.click();});
    await keychain.getByText('이 사이트의 로그인을 저장했습니다.').waitFor();
    // A login saved from a profile goes to that profile's keychain (here the default profile) — 2026-12-12.
    assert.deepEqual(await page.evaluate(()=>window.native.access),[
      {cmd:'browser_keychain',args:{operation:'save',address:'https://login.example.test:8443',profileScope:['agentstoz-browser-hub']}},
    ]);
    assert.equal(await keychain.locator('input[type=password]').count(),0,'credential fields belong to the native dialog');
    // Mail accounts and website logins are two separate choices; only the chosen form shows (2026-11-18).
    assert.equal(await keychain.getByTestId('browser-hub-kind-site').getAttribute('aria-pressed'),'true');
    assert.equal(await keychain.getByTestId('mail-accounts-panel').count(),0,'the mail form stays hidden while website login is chosen');
    await keychain.screenshot({path:`${evidence}/${browserType.name()}-${width}-keychain-site.png`});
    await keychain.getByTestId('browser-hub-kind-mail').click();
    await keychain.getByTestId('mail-accounts-panel').waitFor();
    assert.equal(await keychain.getByLabel('사이트 주소').count(),0,'the site address field leaves when mail account is chosen');
    assert.equal(await keychain.getByTestId('browser-hub-kind-mail').getAttribute('aria-pressed'),'true');
    await keychain.screenshot({path:`${evidence}/${browserType.name()}-${width}-keychain-mail.png`});
    await keychain.getByTestId('browser-hub-kind-site').click();
    await keychain.getByLabel('사이트 주소').waitFor();
    await page.getByRole('button',{name:'아젠투지 브라우저 키체인',exact:true}).click();
    await page.getByTestId('browser-hub-assist-toggle').click();
    await page.getByTestId('browser-hub-task').focus();await page.keyboard.press('Meta+T');await page.waitForTimeout(300);
    assert.equal(await page.getByTestId('owned-browser-tab').count(),1,'⌘T in the AI task field opens no tab');
    await address.focus();await page.keyboard.press('Meta+T');
    await page.waitForFunction(()=>(document.querySelectorAll('[data-testid=owned-browser-tab]').length+Number(document.querySelector('[data-testid=owned-browser-tabs]')?.dataset.overflow||0))===2&&!document.querySelector('[data-testid=owned-browser-stage]'),undefined,{timeout:5000}).catch(()=>{throw Error('⌘T from the sidebar browser address bar opened no tab');});
    await page.locator('[data-testid=owned-browser-slot] .wb-state-card').waitFor();
    await page.waitForFunction(()=>document.activeElement===document.querySelector('[data-testid=owned-browser-address]'));
    assert.deepEqual(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='open').map(o=>o.tab==='main'||!o.tab?'main':'new')),['main','new']);
    // A bookmark opens a third tab in the same profile without replacing either existing tab.
    await page.evaluate(async()=>{localStorage.setItem('agentstoz-default-browser','agentstoz');const {openPreferredBrowser}=await import('/src/openPreferredBrowser.ts');await openPreferredBrowser('https://example.com/bookmark');});
    await page.waitForFunction(()=>window.native.finished.length===1,undefined,{timeout:15000});
    assert.deepEqual(await page.evaluate(()=>window.native.finished),[{id:91,success:true}]);
    assert.equal(await page.getByTestId('owned-browser-tab').count(),3);
    assert.deepEqual(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='navigate').map(o=>o.url)),['https://example.com/hub-first','https://example.com/bookmark']);
    // AI ownership refuses the request without changing any existing tab or navigating.
    await page.evaluate(()=>{window.native.forceOwner='agent';});
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-hub-stage]')?.getAttribute('data-owner')==='agent',undefined,{timeout:8000});
    const refusal=await page.evaluate(async()=>{const {openPreferredBrowser}=await import('/src/openPreferredBrowser.ts');try{await openPreferredBrowser('https://example.com/refused');return false;}catch{return true;}});
    assert.equal(refusal,true);
    assert.equal(await page.getByTestId('owned-browser-tab').count(),3);
    assert.equal(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='navigate').length),2);
    // r8: an AI's file waits for the person here too. The hub bar shows the file's facts and a working 「허용」 — without
    // it the only way out was taking the page.
    await page.evaluate(()=>{window.native.forceWaiting={reason:'file',note:'report.csv',file:{requestId:'download_hub_01',kind:'download',name:'report.csv',origin:'https://example.com'},at:Date.now()};});
    await page.getByTestId('workroom-browser-wait-file').waitFor({timeout:8000});
    assert.equal(await page.getByTestId('workroom-browser-wait-file-site').innerText(),'https://example.com');
    const allow=page.locator('[data-testid=workroom-browser-control] button[data-action=approve]');
    assert.equal(await allow.count(),1,'the hub bar offers 허용 for a paused file');
    await allow.click();
    await page.waitForFunction(()=>window.calls.some(c=>c.operation==='approve'),undefined,{timeout:8000});
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.operation==='approve').map(c=>c.requestId)),['download_hub_01']);
    await page.getByTestId('workroom-browser-wait-file').waitFor({state:'detached',timeout:8000});
    // Select a real Chrome-profile ID with an empty hub. Later navigation uses the linked profile's cache key.
    await open('native');
    await page.getByTestId('browser-hub-settings-toggle').click();
    await page.getByRole('button',{name:'Chrome 프로필',exact:true}).click();
    await chrome.getByLabel('Chrome 프로필 선택').selectOption('chrome:Profile 1');
    await chrome.getByRole('button',{name:'아젠투지 브라우저에서 열기'}).click();
    await page.waitForFunction(()=>document.querySelector('[data-testid=browser-space-profile]')?.value==='chrome-linked-1');
    await address.fill('https://example.com/linked');await address.press('Enter');
    await page.waitForFunction(()=>window.calls.some(call=>call.operation==='connect-owned'&&call.profileKey==='chrome-linked-1'));
    await page.getByTestId('browser-hub-settings-toggle').click();
    await page.getByRole('button',{name:'Chrome 프로필',exact:true}).click();
    await chrome.getByLabel('Chrome 프로필 선택').selectOption('chrome:Profile 1');
    await chrome.getByRole('button',{name:'이 사이트를 선택한 프로필에서 열기'}).click();
    await page.waitForFunction(()=>(document.querySelectorAll('[data-testid=owned-browser-tab]').length+Number(document.querySelector('[data-testid=owned-browser-tabs]')?.dataset.overflow||0))===2);
    await page.waitForFunction(()=>window.calls.filter(call=>call.operation==='connect-owned'&&call.profileKey==='chrome-linked-1').length===2);
    assert.ok(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='open').every(o=>o.profileKey==='chrome-linked-1')));
    assert.deepEqual(await page.evaluate(()=>window.native.access),[]);
    // Opening the site in a second profile retains the original profile's tabs.
    await chrome.getByLabel('Chrome 프로필 선택').selectOption('chrome:Default');
    assert.equal(await page.getByTestId('owned-browser-tab').count(),2);
    await chrome.getByRole('button',{name:'이 사이트를 선택한 프로필에서 열기'}).click();
    await page.waitForFunction(()=>window.calls.some(call=>call.operation==='connect-owned'&&call.profileKey==='chrome-linked-default'));
    assert.equal(await page.getByTestId('owned-browser-tab').count(),1);
    assert.equal(await address.inputValue(),'https://example.com/');
    const finalTab=page.getByTestId('owned-browser-tab-close');
    await finalTab.click();
    await finalTab.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement===document.querySelector('[data-testid=owned-browser-address]'));
    await page.getByTestId('browser-space-profile').selectOption('chrome-linked-1');
    await page.waitForFunction(()=>(document.querySelectorAll('[data-testid=owned-browser-tab]').length+Number(document.querySelector('[data-testid=owned-browser-tabs]')?.dataset.overflow||0))===2);
    assert.deepEqual(await page.evaluate(()=>window.native.access),[]);
    await page.evaluate(()=>localStorage.clear());

    // An authentication error can open the stable GitHub home without resending the failed sign-in URL.
    await open('native');
    await address.fill('https://github.com/sessions/two-factor');
    await address.press('Enter');
    await page.getByTestId('workroom-browser-page-error').waitFor();
    await page.getByTestId('workroom-browser-github-home').click();
    await page.waitForFunction(()=>window.native.ops.some(op=>op.operation==='navigate'&&op.url==='https://github.com/'));
    await page.getByTestId('workroom-browser-page-error').waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='navigate').map(o=>o.url)),['https://github.com/sessions/two-factor','https://github.com/']);
    // Pages another window holds: this window says where they are and offers that window instead of the refusal, frames
    // nothing and opens nothing; once that window lets them go, it starts fresh here.
    await open('elsewhere');
    await page.getByTestId('workroom-browser-elsewhere').waitFor();
    assert.match(await page.getByTestId('workroom-browser-elsewhere').innerText(),/다른 창에서 보는 중/);
    assert.equal(await page.getByTestId('owned-browser-error').count(),0,'no repeated other-window error');
    await page.getByTestId('owned-browser-address').fill('https://example.com/not-here');await page.getByTestId('owned-browser-address').press('Enter');await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(()=>window.native.ops.filter(o=>o.operation==='open'||o.operation==='frame').length),0,'nothing opens or is framed here');
    await page.getByTestId('workroom-browser-elsewhere-show').click();
    await page.waitForFunction(()=>window.native.shown.length===1);
    assert.deepEqual(await page.evaluate(()=>window.native.shown),['agentstoz-browser-hub']);
    assert.equal(await page.getByTestId('workroom-browser-elsewhere').count(),1,'still elsewhere while that window holds them');
    // The same 「브라우저 열기」 choice as 앱 설정, among the browser's own settings (Q7) — no longer in a page's 「⋯」 menu.
    const menuButton=page.getByTestId('workroom-browser-menu');
    if(await menuButton.count()){await menuButton.click();assert.equal(await page.locator('[data-testid^=workroom-browser-placement],[role=menuitemradio]').count(),0,'the page menu holds no browser setting');await page.keyboard.press('Escape');}
    await page.getByTestId('browser-hub-settings-toggle').click();
    const placementSelect=page.getByTestId('browser-hub-settings').getByTestId('browser-hub-placement-select');
    assert.equal(await placementSelect.inputValue(),'embedded');
    await placementSelect.selectOption('window');
    assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz-workroom-browser-placement')),'window');
    assert.equal(await placementSelect.inputValue(),'window');
    await placementSelect.selectOption('embedded');
    assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz-workroom-browser-placement')),null);
    assert.equal(await page.getByTestId('browser-hub-placement-failed').count(),0);
    await page.getByTestId('browser-hub-settings-toggle').click();
    await page.evaluate(()=>{window.ownerGone=true;});await page.getByTestId('workroom-browser-elsewhere-show').click();
    await page.getByTestId('workroom-browser-elsewhere').waitFor({state:'detached'});
    await open('no-projects');
    await page.getByTestId('browser-hub-assist-toggle').click();
    assert.match(await page.getByTestId('browser-hub-send-reason').innerText(),/등록된 프로젝트가 없습니다/);
    if(browserType===chromium&&width>730){
      await page.evaluate(()=>localStorage.clear());
      await open();
      await page.evaluate(()=>window.setHubProject('project-b'));
      await page.getByTestId('browser-hub-assist-toggle').click();
      await page.getByText('웹 작업을 프로젝트에 기억하기',{exact:true}).click();
      const destination=page.getByLabel('저장할 프로젝트',{exact:true});
      assert.equal(await destination.inputValue(),'project-b','a browser opened from a project defaults to that project');
      await page.getByLabel('남길 결과와 절차',{exact:true}).fill('검증한 작업 기록');
      await page.evaluate(()=>window.setHubProject('project-a'));
      assert.equal(await destination.inputValue(),'project-b','a later browser launch preserves the destination of the drafted work');
      await page.getByRole('button',{name:'워크룸에 저장 초안 열기'}).click();
      assert.equal(await page.evaluate(()=>window.memoryDraft.projectId),'project-b');
    }
    assert.deepEqual(errors,[]);
    console.log(`${browserType.name()} ${width}: PASS`);
  }finally{await browser.close();}
}
