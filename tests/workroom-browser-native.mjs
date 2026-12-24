import assert from 'node:assert/strict';import{mkdtemp,mkdir,writeFile,chmod,rm,copyFile,readFile}from'node:fs/promises';import{tmpdir}from'node:os';import{join,resolve}from'node:path';import{spawn}from'node:child_process';import{createServer}from'node:net';import{build}from'vite';import react from'@vitejs/plugin-react';
import{AiTerminalService}from'../src/aiTerminalService.ts';import{WorkroomBrowserHost}from'../src/workroomBrowserHost.ts';import{handleWorkroomBrowser}from'../src/workroomBrowserApi.ts';
import{NativeDevToolsLink,NativeDevToolsTransport}from'../src/workroomNativeDevTools.ts';import{WorkroomBrowserError}from'../src/workroomBrowserErrorCodes.ts';import{WorkroomBrowserRecovery}from'../src/workroomBrowserRecovery.ts';
import{browserHubRunningSession,isBrowserHubSession}from'../src/browserHub.ts';
import{createHash}from'node:crypto';
import{benchRoute,freshBenchState,BENCH_TABLE_B_QTY}from'./fixtures/workroom-browser-bench-sites.mjs';
import{HelpdeskToolSetupHost}from'../src/helpdeskToolSetupHost';
import{parseToolSetupRequest,TOOL_SETUP_PATH}from'../src/helpdeskToolSetup';
import{parseAgentsToZUseActionRequest}from'../src/agentstozUseControl';
import{WORKROOM_TEAM_PANEL_PATH,parseTeamPanelRequest}from'../src/workroomTeamPanel.ts';
import{acquireForegroundScreenLease,FOREGROUND_SCREEN_LEASE_PATH}from'../src/foregroundScreenLease.ts';
const root=resolve(import.meta.dir,'..'),out=join(root,'output/workroom-browser-native-qa'),qa=join(root,'native/workroom-browser/qa');await mkdir(out,{recursive:true});
const executable=join(out,'bundle/app.app/Contents/MacOS/app'),sourceStamp=join(out,'native-source.json');
const buildOnly=process.argv.includes('--build-only');
const personalOnly=process.argv.includes('--personal-hub-only');
// --perf-agent-tabs=N (F14, N<=4): the person's tab plus N AI background tabs opened over the private link, sent raw evaluates at once (link cost, not the agent read path).
const perfAgentTabs=Math.min(4,Math.max(0,Number(process.argv.find(arg=>arg.startsWith('--perf-agent-tabs='))?.split('=')[1]??0)||0));
// F13: the scripted operation-coverage suite (tests/fixtures/workroom-browser-bench-sites.mjs) in its own launch.
const benchOnly=process.argv.includes('--bench');
const toggleOnly=process.argv.includes('--toggle-only');
// 2026-12-01: the Workroom sign-in with a saved login, in its own launch. The QA app's fill command uses an injected fixture
// credential (native `qa-signin-fill`): never the keychain, never LocalAuthentication.
const signInOnly=process.argv.includes('--signin');
const receiptArchiveOnly=process.argv.includes('--receipt-archive');
const perfTabs=perfAgentTabs?1:Number(process.argv.find(arg=>arg.startsWith('--perf-tabs='))?.split('=')[1]??0);
const reportPath=join(out,buildOnly?'build-report.json':receiptArchiveOnly?'receipt-archive-report.json':perfAgentTabs?'perf-agent-report.json':perfTabs?'perf-report.json':benchOnly?'bench-report.json':toggleOnly?'toggle-report.json':signInOnly?'signin-report.json':personalOnly?'personal-hub-report.json':'report.json');
// The bundled UI contains the fixture and its production import graph. Hash every source file (including new,
// untracked sources), native/QA inputs and dependency manifests, rather than trusting an existing output directory.
async function nativeSourceFingerprint(){
 const listed=Bun.spawnSync(['git','ls-files','--cached','--others','--exclude-standard','-z','--','src','native/workroom-browser','src-tauri/src/workroom_browser.rs','src-tauri/src/browser_open_request.rs','src-tauri/src/helpdesk_tool_setup.rs','src-tauri/icons/icon.png','tests/fixtures/helpdesk/tool-setup-native.tsx','agentstoz-use-mcp-server.ts','tests/fixtures/workroom-browser-native.tsx','tests/fixtures/workroom-browser-native.html','tests/fixtures/workroom-browser-bench-sites.mjs','tests/workroom-browser-native.mjs','package.json','bun.lock','bun.lockb','tsconfig.json'],{cwd:root,stdout:'pipe',stderr:'pipe'});
 assert.equal(listed.exitCode,0,'Native QA could not enumerate its source inputs');const files=[...new Set(listed.stdout.toString().split('\0').filter(Boolean))].sort();assert(files.includes('tests/fixtures/workroom-browser-native.tsx'),'Native QA fixture is missing from its source fingerprint');
 const hash=createHash('sha256');for(const file of files){const bytes=await readFile(join(root,file));hash.update(file+'\0'+bytes.length+'\0');hash.update(bytes);}return {hash:hash.digest('hex'),files:files.length};
}
const executableFingerprint=async()=>createHash('sha256').update(await readFile(executable)).digest('hex');
const sourceAtStart=await nativeSourceFingerprint();
const restoreDelayMs=Number(process.argv.find(arg=>arg.startsWith('--restore-delay-ms='))?.split('=')[1]??0);assert(Number.isInteger(restoreDelayMs)&&restoreDelayMs>=0&&restoreDelayMs<=20000,'restore-delay-ms must be0..20000');
const coldRuns=Number(process.argv.find(arg=>arg.startsWith('--cold-runs='))?.split('=')[1]??1);assert(Number.isInteger(coldRuns)&&coldRuns>=1&&coldRuns<=10,'cold-runs must be1..10');
// Each later launch is a fresh app process restoring the saved profile. `slow` delays every /restore by SLOW_MS to drive
// recovery while the document loads (modal, Workroom switch, collapse, close and reopen); `lost` drops the native
// target discovery replies until the fixture lets them through again.
const SLOW_MS=5000,QA_JOURNEY_MS=180000,QA_SHUTDOWN_MS=15000,EXPECTED_CHECKS={main:93,cold:3,slow:4,lost:2,personal:10,perf:2,bench:34,toggle:1,signin:8,'receipt-archive':7};
const freshStats=()=>({signin:{go:false,reveal:false,revealed:false,posts:0,user:null,pass:null,homeHits:0,waitingObservations:0},heldDialogGo:false,restoreHits:0,connects:0,navHits:0,postHits:0,teamPanelReads:0,crossOriginHits:0,coopHits:0,vaultEscapeHits:0,inspectorDetached:0,rendererGone:0,targetClosed:0,otherInspectorDetached:0,cdpClosed:0,frameRequested:0,hubOpenOrder:[],downloadEvents:0,downloadNotices:0,requestedPaths:{},trace:[],bench:freshBenchState()});
let coldLaunches=0,launchDelay=0,stats=freshStats();const processReports=[];await writeFile(reportPath,JSON.stringify({passed:false,state:'running',restoreDelayMs}));
async function command(command,args,options={}){const p=Bun.spawn([command,...args],{cwd:root,env:{...process.env,...options.env},stdout:'inherit',stderr:'inherit'});assert.equal(await p.exited,0,`${command} failed`);}
if(buildOnly||process.argv.includes('--build')){
 await rm(sourceStamp,{force:true});
 await build({configFile:false,plugins:[react()],build:{target:'esnext',outDir:join(out,'ui'),emptyOutDir:true,rollupOptions:{input:join(root,'tests/fixtures/workroom-browser-native.html')}}});
 // Rollup preserves the project-relative HTML path; Tauri serves the resulting entry as index.html.
 await copyFile(join(out,'ui/tests/fixtures/workroom-browser-native.html'),join(out,'ui/index.html'));
 await mkdir(join(qa,'icons'),{recursive:true});await copyFile(join(root,'src-tauri/icons/icon.png'),join(qa,'icons/icon.png'));
 assert(process.env.CEF_PATH,'Set CEF_PATH to the downloaded CEF SDK cache before --build');const env={PATH:process.env.PATH,CEF_PATH:process.env.CEF_PATH};
 await command('cargo',['build','--locked','--manifest-path','native/workroom-browser/Cargo.toml','--bins'],{env});
 // The DevTools bridge's pure router and link codec (allowlist, session sets, ids, limits) gate the bundle it runs in.
 await command('cargo',['test','--locked','--manifest-path','native/workroom-browser/Cargo.toml','--lib'],{env});
 await command('cargo',['build','--locked','--manifest-path','native/workroom-browser/qa/Cargo.toml','--target-dir','experiments/owned-browser-native/target'],{env});
 await command(join(root,'native/workroom-browser/target/debug/bundle-workroom-browser'),['--qa'],{env:{...env,ATZ_WORKROOM_BROWSER_BUNDLE_ROOT:root}});
 const builtSource=await nativeSourceFingerprint();assert.deepEqual(builtSource,sourceAtStart,'Native QA source changed during --build; freeze the source and rebuild');
 await writeFile(sourceStamp,JSON.stringify({schema:1,source:builtSource,executable:await executableFingerprint()}));
}
let stamp;
try{
 stamp=JSON.parse(await readFile(sourceStamp,'utf8'));
 assert(stamp.schema===1&&stamp.source?.hash===sourceAtStart.hash&&stamp.source?.files===sourceAtStart.files,'Native QA source does not match the cached bundle; run bun tests/workroom-browser-native.mjs --build after source freeze');
 assert.equal(stamp.executable,await executableFingerprint(),'Native QA executable does not match its build receipt; run bun tests/workroom-browser-native.mjs --build');
}catch(error){const message=error?.code==='ENOENT'?'Native QA build receipt or executable is missing; run bun tests/workroom-browser-native.mjs --build':error.message;await writeFile(reportPath,JSON.stringify({passed:false,state:'blocked',error:message}));throw Error(message);}
if(buildOnly){
 const receipt={state:'built',journey:'not-run',source:stamp.source,executable:stamp.executable};
 await writeFile(reportPath,JSON.stringify(receipt,null,2)+'\n');
 console.log(JSON.stringify(receipt));
 process.exit(0);
}
const refused=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response()});const refusedUrl=`http://127.0.0.1:${refused.port}/`;refused.stop(true);
const temp=await mkdtemp(join(tmpdir(),'atz-workroom-native-')),cli=join(temp,'fake-cli');await writeFile(cli,'#!/bin/sh\nstty -echo\nprintf "REAL_PTY_READY\\n"\nwhile IFS= read -r line; do printf "PTY_INPUT:%s\\n" "$line"; done\n');await chmod(cli,0o700);
const targetId='native_fixture_project',terminal=new AiTerminalService({resolveTarget:async id=>{assert.equal(id,targetId);return{cwd:temp};},executable:()=>cli,codexHookTrustSupported:async()=>false});
const started=await terminal.perform({operation:'start',targetId,agent:'codex',cols:90,rows:25,requestId:'native_fixture_launch'});const session=started.session;assert(session);
const sibling=(await terminal.perform({operation:'start',targetId,agent:'codex',cols:90,rows:25,requestId:'native_fixture_sibling'})).session;assert(sibling);
const recovery=new WorkroomBrowserRecovery(join(temp,'recovery.sqlite'));
// The engine has no debugging port. Its DevTools reach this host only over one private Unix socket: the real app hands
// the sidecar an inherited socket pair; the QA app instead connects once, after initialize, to this socket in a 0700
// directory. Each launch is a new app process and so a new link; nothing else may connect.
const devtoolsDir=await mkdtemp(join(tmpdir(),'atz-wbn-'));await chmod(devtoolsDir,0o700);const devtoolsSocket=join(devtoolsDir,'devtools.sock');
assert(Buffer.byteLength(devtoolsSocket)<104,'The private DevTools socket path exceeds the macOS limit');
const devtools={link:null,accepted:0,unexpected:0,expecting:false};
const devtoolsServer=createServer(socket=>{if(!devtools.expecting||devtools.link){devtools.unexpected++;socket.destroy();return;}devtools.accepted++;devtools.link=new NativeDevToolsLink(socket);});
await new Promise((resolve,reject)=>{devtoolsServer.once('error',reject);devtoolsServer.listen(devtoolsSocket,()=>{devtoolsServer.off('error',reject);resolve();});});
const browserProfiles=[
 {id:'chrome:Profile 1',browserId:'chrome',browserName:'Chrome',profileDirectory:'Profile 1',profileName:'QA fixture',accountLabel:null},
 {id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'QA second profile',accountLabel:null},
];
// r8 files: a disposable project folder (the only place the AI may name a file to attach) and a disposable app-data
// folder (where an approved download lands). Both live under this run's temp folder and go with it.
const {realpath:qaRealpath,readdir:qaReaddir,stat:qaStat}=await import('node:fs/promises');
const filesProject=join(await qaRealpath(temp),'project'),filesData=join(await qaRealpath(temp),'app-data'),FILES_UPLOAD='r8-upload-proof 한글\n',FILES_DOWNLOAD='name,qty\nr8-download-proof,1\n',FILES_DOWNLOAD_2='name,qty\nr9-second-download,2\n';let agentFileHits=0,filePicks=0;
await mkdir(filesProject,{recursive:true});await mkdir(filesData,{recursive:true});await writeFile(join(filesProject,'upload-proof.txt'),FILES_UPLOAD);await writeFile(join(await qaRealpath(temp),'outside-proof.txt'),'outside');
const browser=new WorkroomBrowserHost({signInFill:()=>signInOnly,signInLoopbackFixture:signInOnly,runningSession:id=>browserHubRunningSession(id,id=>terminal.runningSession(id)),personal:isBrowserHubSession,profiles:()=>browserProfiles,recovery,files:{downloads:filesData,project:id=>id===targetId?filesProject:null,
 // r9: the bar's 「파일 고르기」 runs the host's chooser; in QA the person "chooses" the disposable file outside the project.
 pick:async()=>{filePicks++;return join(await qaRealpath(temp),'outside-proof.txt');}},get native(){return devtools.link;},connect:async endpoint=>{
 // The production connect-owned transport over the same link, wrapped only for the passive counters below. This run
 // never reaches another browser (a person's Chrome) through any other endpoint.
 const sessionId=/^native:([A-Za-z0-9_-]{8,160})$/.exec(endpoint)?.[1];assert(sessionId,'Native QA connects only its embedded browser');
 if(!devtools.link?.available)throw new WorkroomBrowserError('target-lost','Embedded browser link unavailable.');
 const cdp=new NativeDevToolsTransport(devtools.link,sessionId);
 // Passive QA evidence only: the installed disconnect's cause is not established. A real cross-site/COOP run
 // records fixed lifecycle counters, never CDP payloads, private addresses, access, or document contents.
 // Also counts the renderer's Page.frameRequestedNavigation, which decides whether an AI's link click keeps its lease.
 const sessions=new Map(),TRACE=new Set(['Page.frameRequestedNavigation','Page.frameNavigated','Page.navigatedWithinDocument','Runtime.executionContextsCleared','Runtime.bindingCalled','Target.attachedToTarget','Target.detachedFromTarget','Runtime.executionContextCreated']);
 // The last 160 lifecycle events (method, session ordinal, frame level, path) for the AI-action checks' failure reports. No
 // payload but the takeover listener's own fixed 'take'/'key:<name>' signal.
 cdp.onEvent((method,params,sid)=>{if(TRACE.has(method)){if(sid&&!sessions.has(sid))sessions.set(sid,sessions.size+1);const url=params?.frame?.url??params?.url??params?.targetInfo?.url;stats.trace.push([Date.now()%1000000,method.split('.')[1],sid?sessions.get(sid):0,params?.frame?.parentId?'child':'',url?String(url).replace(/^https?:\/\/[^/]+/,'').slice(0,40):'',method==='Runtime.bindingCalled'?String(params?.payload??'').slice(0,12):method==='Runtime.executionContextCreated'?String(params?.context?.auxData?.type??''):'']);if(stats.trace.length>160)stats.trace.shift();}});
 cdp.onEvent((method,params)=>{if(method==='Page.frameRequestedNavigation'){stats.frameRequested++;try{const path=new URL(params.url).pathname.slice(0,64);if(path in stats.requestedPaths||Object.keys(stats.requestedPaths).length<64)stats.requestedPaths[path]=(stats.requestedPaths[path]??0)+1;}catch{}}if(method==='Page.downloadWillBegin'||method==='Browser.downloadWillBegin')stats.downloadEvents++;if(method==='AgentsToZ.downloadRefused')stats.downloadNotices++;if(method==='Inspector.detached'){stats.inspectorDetached++;if(params.reason==='Render process gone.')stats.rendererGone++;else if(params.reason==='target_closed')stats.targetClosed++;else stats.otherInspectorDetached++;}});
 cdp.onClose(()=>{stats.cdpClosed++;});return cdp;
}});
// Observe the real UI's grant response only in this disposable host's private memory. The fixture never invents a
// grant, writes it into a textarea/storage, or reports it. One bounded entry follows the currently launched QA app.
let qaSessionId=session.id,qaBrowser={workspaceId:null,access:null,resume:0,grant:0};
const redact=value=>String(value).replace(/\b[a-f0-9]{64}\b/gi,'[redacted browser grant]');
// The fixture's geometry probes (qa_log) from an already redacted log: the last 24 lines, each bounded by the host.
const probesFrom=text=>[...text.matchAll(/ATZ_NATIVE_QA_PROBE:([^\n]+)/g)].slice(-24).map(([,line])=>{try{return JSON.parse(line);}catch{return {unparsed:line.slice(0,2000)};}});
// Hard proof that no debugging port exists: once a page is connected, no process of the QA app (CEF helpers included)
// and nothing else in this process group holds a TCP LISTEN socket. The same lsof call lists this runner, whose fixture
// server is the positive control that the listing itself worked.
let listenProbe=null;
async function tcpListenProbe(pid){
 const ps=Bun.spawn(['ps','-A','-o','pid=,ppid=,pgid='],{stdout:'pipe',stderr:'ignore'});const rows=(await new Response(ps.stdout).text()).trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number));await ps.exited;
 const group=rows.find(([p])=>p===process.pid)?.[2],app=new Set([pid]);
 for(let grew=true;grew;){grew=false;for(const [p,pp] of rows)if(app.has(pp)&&!app.has(p)){app.add(p);grew=true;}}
 const pids=[...new Set([...app,...rows.filter(([p,,g])=>g===group&&p!==process.pid).map(([p])=>p)])];
 const lsof=Bun.spawn(['lsof','-nP','-a','-p',[process.pid,...pids].join(','),'-iTCP','-sTCP:LISTEN'],{stdout:'pipe',stderr:'ignore'});const lines=(await new Response(lsof.stdout).text()).trim().split('\n').slice(1).filter(Boolean);await lsof.exited;
 const owner=line=>Number(line.trim().split(/\s+/)[1]);
 return {appProcesses:app.size,groupProcesses:pids.length,control:lines.some(l=>owner(l)===process.pid&&l.includes(`127.0.0.1:${server.port} (LISTEN)`)),listening:lines.filter(l=>owner(l)!==process.pid).map(l=>l.slice(0,300))};
}
let keyStored=false,localSetupId;
const fixtureMcpId='native-fixture-mcp-tool-setup';
const keyStatus=()=>({supported:true,configured:keyStored,model:'gemini-fixture',checkedAt:null,checkedModel:null});
const toolSetup=new HelpdeskToolSetupHost({status:keyStatus,perform:async({apiKey})=>{
 assert.match(apiKey,/^isolated-native-key-for-(helpdesk|mcp)$/);
 keyStored=true;return keyStatus();
}});
async function callToolSetupMcp(operation,origin){
 const message={jsonrpc:'2.0',id:71,method:'tools/call',params:{name:'agentstoz_use_helpdesk_tool_setup',arguments:{operation,requestId:fixtureMcpId}}};
 const child=Bun.spawn([process.execPath,'agentstoz-use-mcp-server.ts'],{
  env:{...process.env,AGENTSTOZ_CONTROLLER_PORT_ID:'fixture-controller',AGENTSTOZ_USE_ENDPOINT:new URL('/api/agentstoz-use/action',origin).href},
  stdin:'pipe',stdout:'pipe',stderr:'pipe',
 });
 child.stdin.write(JSON.stringify(message)+'\n');child.stdin.end();
 const output=await new Response(child.stdout).text();
 assert.equal(await child.exited,0);
 assert(!output.includes('isolated-native-key-for-'),'MCP returned a fixture credential');
 const {result}=JSON.parse(output);
 assert.equal(result.isError,false);
 return result.structuredContent.setup;
}
// A page standing in for a busy site: a 50ms timer doing ~3ms of script work and a canvas redrawn every frame.
const PERF_PAGE=`<!doctype html><meta charset="utf-8"><title>perf</title><canvas id=c width=400 height=300></canvas><div style="height:6000px"></div><script>
const t=__TAB__;let timers=0,frames=0,busy=0;const doc=Math.random().toString(36).slice(2);
// ~30 MB a real page might hold, and a scroll position set once per tab: after a sleep and wake, Chromium's history
// restore must bring the position back by itself (sessionStorage outlives the page within the tab).
window.keep=Array.from({length:150000},(_,i)=>({i,s:'x'.repeat(120)+i}));
addEventListener('load',()=>{if(!sessionStorage.getItem('scrolled')){sessionStorage.setItem('scrolled','1');scrollTo(0,1234);}});const c=document.getElementById('c').getContext('2d');
setInterval(()=>{timers++;const e=performance.now()+3;let x=0;while(performance.now()<e)x+=Math.sqrt(x+1);busy+=x>0;},50);
const f=()=>{frames++;c.fillStyle='hsl('+(frames%360)+',60%,50%)';c.fillRect(0,0,400,300);requestAnimationFrame(f);};requestAnimationFrame(f);
setInterval(()=>{fetch('/perf-beacon',{method:'POST',body:JSON.stringify({t,doc,scrollY:Math.round(scrollY),timers,frames,visibility:document.visibilityState,hidden:document.hidden})}).catch(()=>{});},1000);
</script>`;
const perfBeacons={};
// The app and every CEF helper it started: resident memory and accumulated CPU seconds, by process type.
// Physical footprint (what Activity Monitor calls Memory): RSS also counts the shared Chromium framework in every helper.
// Run in parallel: one vmmap per process in a row outlasts the sidecar request timeout at 16 tabs (os error 35).
async function footprintMB(pid){const t=await new Response(Bun.spawn(['vmmap','-summary',String(pid)],{stdout:'pipe',stderr:'ignore'}).stdout).text();const m=t.match(/Physical footprint:\s+([\d.]+)([KMG])/);return m?Math.round(Number(m[1])*({K:1/1024,M:1,G:1024}[m[2]])):null;}
/** F14: AI background tabs under load. Over the same private link the sidecar uses, open `count` hidden tabs of the
 * Workroom (Target.createTarget → native agent_open), load the perf page in each, then send raw evaluates to all of them at
 * once (every 200ms per tab, plus one screenshot each). This is raw link/renderer cost per hidden view, not the agent's
 * read path: it bypasses WorkroomBrowserHost, whose queue() serializes a Workroom's actions on its active tab. Sampling the app's process tree
 * before, idle, busy and after closing. Numbers only; nothing here decides a verdict. */
/** The QA app's request to the runner times out long before the measurement ends: it asks again until it is done. */
let perfAgentRun=null;
async function perfAgent(sessionId,count){
 const link=devtools.link;assert(link?.available,'The QA app has no private DevTools link');
 const sample=async(label,ms)=>{const start=await perfProcesses();await Bun.sleep(ms);const end=await perfProcesses(true);return{label,ms,start,end};};
 const timed=async(p,ms)=>{const t=performance.now();try{await Promise.race([p,new Promise((_,j)=>setTimeout(()=>j(new Error('timeout')),ms))]);return{ok:true,ms:Math.round(performance.now()-t)};}catch(e){return{ok:false,ms:Math.round(performance.now()-t),error:String(e?.message??e).slice(0,120)};}};
 const phases=[await sample('person-tab-only',5000)];
 const root=new NativeDevToolsTransport(link,sessionId),tabs=[],opens=[];
 try{
  for(let i=0;i<count;i++){const t=performance.now();const {targetId}=await root.send('Target.createTarget',{url:'about:blank',background:true});opens.push(Math.round(performance.now()-t));const {sessionId:session}=await root.send('Target.attachToTarget',{targetId,flatten:true});tabs.push({targetId,session,reads:[],failed:0});}
  const loads=[];for(const [i,tab] of tabs.entries()){const t=performance.now();await root.send('Page.navigate',{url:`http://127.0.0.1:${server.port}/perf-page?t=ai${i+1}`},tab.session);for(let k=0;k<100;k++){const r=await root.send('Runtime.evaluate',{expression:'document.readyState',returnByValue:true},tab.session).catch(()=>null);if(r?.result?.value==='complete')break;await Bun.sleep(50);}loads.push(Math.round(performance.now()-t));}
  phases.push(await sample('agent-tabs-idle',6000));
  const busyMs=8000,until=Date.now()+busyMs;
  const busy=sample('agent-tabs-busy',busyMs-500);
  await Promise.all(tabs.map(async tab=>{while(Date.now()<until){const r=await timed(root.send('Runtime.evaluate',{expression:'document.body.innerText.length+document.querySelectorAll("*").length',returnByValue:true},tab.session),3000);if(r.ok)tab.reads.push(r.ms);else tab.failed++;await Bun.sleep(200);}}));
  phases.push(await busy);
  const screenshots=[];for(const tab of tabs)screenshots.push(await timed(root.send('Page.captureScreenshot',{format:'png'},tab.session),5000));
  const closes=[];for(const tab of tabs){const t=performance.now();await root.send('Target.closeTarget',{targetId:tab.targetId});closes.push(Math.round(performance.now()-t));}
  await Bun.sleep(1500);phases.push(await sample('after-close',5000));
  const left=(await root.send('Target.getTargets',{})).targetInfos?.length??null;
  return{tabs:count,opens,loads,reads:tabs.map(t=>t.reads),readFailures:tabs.map(t=>t.failed),screenshots,closes,targetsAfterClose:left,phases};
 }finally{root.close();}
}
async function perfProcesses(footprint=false){
 const out=Bun.spawnSync(['ps','-axo','pid=,ppid=,rss=,time=,command='],{stdout:'pipe'}).stdout.toString().trim().split('\n').map(l=>{const m=l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);if(!m)return null;const [mm,ss]=m[4].includes(':')?m[4].split(':').slice(-2):['0',m[4]];const h=m[4].split(':').length===3?Number(m[4].split(':')[0]):0;return{pid:+m[1],ppid:+m[2],rssKb:+m[3],cpuS:h*3600+Number(mm)*60+Number(ss),type:(m[5].match(/--type=(\S+)/)||[,'browser'])[1]};}).filter(Boolean);
 const ids=new Set([child?.pid]);let grew=true;while(grew){grew=false;for(const p of out)if(!ids.has(p.pid)&&ids.has(p.ppid)){ids.add(p.pid);grew=true;}}
 const mine=out.filter(p=>ids.has(p.pid)),by={};for(const p of mine){const k=p.type;by[k]??={count:0,rssMB:0,cpuS:0};by[k].count++;by[k].rssMB+=p.rssKb/1024;by[k].cpuS+=p.cpuS;}
 return{at:Date.now(),processes:mine.length,rssMB:Math.round(mine.reduce((a,p)=>a+p.rssKb,0)/1024),byType:by,...(footprint?{footprint:Object.fromEntries(await Promise.all(mine.map(async p=>[`${p.type}:${p.pid}`,await footprintMB(p.pid)])))}:{}),renderers:mine.filter(p=>p.type==='renderer').map(p=>`${p.pid}:${Math.round(p.rssKb/1024)}`),pages:structuredClone(perfBeacons)};
}
const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){const path=new URL(req.url).pathname;
 {const bench=await benchRoute(req,stats.bench);if(bench)return bench;}
 // Sign-in fixture (2026-12-01): a real form. The page submits only when the runner says the person pressed sign in; the
 // server records whether the posted values were the injected fixture pair (booleans only) and answers with a plain page.
 if(path==='/signin')return new Response('<!doctype html><title>Fixture sign-in</title><h1>Sign in</h1><form id="f" method="post" action="/signin-done"><label>Email <input id="email" name="email" type="email" autocomplete="username" autofocus></label><label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label><button id="go" type="submit">Sign in</button></form><script>let sent=false,shown=false;setInterval(async()=>{if(sent)return;try{const r=await (await fetch("/signin-go")).json();if(r.reveal&&!shown){shown=true;document.querySelector("#password").type="text";await fetch("/signin-revealed",{method:"POST"});}if(r.go){sent=true;document.querySelector("#f").requestSubmit();}}catch{}},250);</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(path==='/signin-go')return Response.json({go:stats.signin.go,reveal:stats.signin.reveal});
 // r10: the page's 「show password」 toggle ran (the filled field is now type=text).
 if(path==='/signin-revealed'&&req.method==='POST'){stats.signin.revealed=true;return new Response('ok');}
 if(path==='/signin-done'&&req.method==='POST'){const form=await req.formData();stats.signin.posts++;stats.signin.user=form.get('email')==='qa-user@example.test';stats.signin.pass=form.get('password')==='AtzFixture123';return new Response(null,{status:303,headers:{Location:'/signin-home'}});}
 if(path==='/signin-home'){stats.signin.homeHits++;return new Response('<!doctype html><title>Signed in</title><h1>Welcome back</h1><p>Your dashboard</p><a href="/signin-home#next" id="next">Next</a>',{headers:{'Content-Type':'text/html; charset=utf-8'}});}
 // 「탭 빌려주기」 stage 0: a page that asks one confirm once the runner says go — the QA app sends it after lending the tab,
 // so the confirm is asked while the tab is hidden and lent (held), never earlier on a timer while it is still the person's.
 if(path==='/qa-held-dialog')return new Response('<!doctype html><title>Held dialog</title><h1>Held dialog</h1><script>let asked=false;setInterval(async()=>{if(asked)return;try{const g=await (await fetch("/qa-held-dialog-go")).json();if(!g.go||asked)return;asked=true;document.title="asked";const r=confirm("ATZ held confirm");document.title="answered:"+r;}catch{}},250);</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(path==='/qa-held-dialog-go')return Response.json({go:stats.heldDialogGo});
 if(path==='/perf-page'){const t=new URL(req.url).searchParams.get('t')??'?';return new Response(PERF_PAGE.replace('__TAB__',JSON.stringify(t)),{headers:{'Content-Type':'text/html; charset=utf-8'}});}
 if(path==='/perf-beacon'){const b=await req.json().catch(()=>null);if(b&&typeof b.t==='string')perfBeacons[b.t]={...b,at:Date.now()};return new Response('ok');}
 if(path===TOOL_SETUP_PATH){
  const body=await req.json();
  let setup;
  if(body.operation==='start'){
   const intent=parseToolSetupRequest(body);localSetupId=intent.requestId;
   setup=toolSetup.request(intent,'helpdesk','helpdesk');
  }else if(body.operation==='pending')setup=toolSetup.pending();
  else setup=await toolSetup.window(body);
  return Response.json({setup});
 }
 if(path==='/api/agentstoz-use/action'){
  const input=parseAgentsToZUseActionRequest(await req.json());
  assert.equal(input.action,'helpdesk-tool-setup');
  return Response.json({success:true,performed:true,setup:toolSetup.request(input.toolSetup,'mcp','fixture')});
 }
 if(path==='/qa-helpdesk'){
  const {operation}=await req.json();
  if(operation==='helpdesk-status')return Response.json({setup:localSetupId?toolSetup.request({operation:'status',requestId:localSetupId},'helpdesk','helpdesk'):null});
  if(operation==='mcp-start'||operation==='mcp-status')return Response.json({setup:await callToolSetupMcp(operation.slice(4),req.url)});
  return new Response('Unknown Helpdesk fixture command',{status:400});
 }
 // This isolated browser host creates no teams. Serve the real read contract instead of manufacturing an unrelated
 // route-refused error strip in the production Workroom, whose height is part of the native geometry assertions.
 if(path===WORKROOM_TEAM_PANEL_PATH){
  try{assert.equal(req.method,'POST');const request=parseTeamPanelRequest(await req.json());assert(terminal.runningSession(request.sessionId));stats.teamPanelReads++;return Response.json({teams:[]});}
  catch{return Response.json({error:'Invalid isolated team-panel read'},{status:400});}
 }
 // A same-tab navigation keeps this document's counters in the disposable CEF session.
 if(receiptArchiveOnly&&path==='/receipt-archive')return new Response(`<!doctype html><title>Receipt archive</title>
  <button id="old">Count earlier click</button><button id="fresh">Count fresh click</button><p id="counts"></p>
  <script>
   const keys=['old','fresh'],count=key=>Number(sessionStorage.getItem('receipt-'+key)||0);
   const show=()=>document.getElementById('counts').textContent='old='+count('old')+' fresh='+count('fresh');
   for(const key of keys)document.getElementById(key).onclick=()=>{sessionStorage.setItem('receipt-'+key,String(count(key)+1));show();};
   show();
  </script>`,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
 if(path==='/fixture')return new Response('<!doctype html><title>Native fixture</title><h1>Native Workroom</h1><p id="ipc"></p><p id="state"></p><input id="draft"><output>Ready</output><input type="password" id="qa-password"><input type="text" id="qa-visible"><p id="qa-password-result">waiting</p><button id="popup">Login popup</button><p id="popup-state"></p><input type="file" id="upload"><p id="upload-state"></p><a id="download" href="/download">Download</a><open-native></open-native><iframe id="native-frame" src="http://localhost:'+new URL(req.url).port+'/native-frame" width="260" height="90"></iframe><script>customElements.define("open-native",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML=\'<input id="shadow-field" aria-label="Shadow field">\';}});document.querySelector("#ipc").textContent=window.__TAURI_INTERNALS__?"BAD_TAURI_IPC":"NO_TAURI_IPC";const role=new URL(location.href).searchParams.get("role")||"one";document.cookie="atz-role="+role+";path=/";localStorage.setItem("atz-role",role);setInterval(()=>document.querySelector("#state").textContent="cookie="+document.cookie+" storage="+localStorage.getItem("atz-role"),100);document.querySelector("#popup").onclick=()=>window.open("/popup","fixture-login");addEventListener("message",e=>{if(e.origin===location.origin)document.querySelector("#popup-state").textContent=e.data});document.querySelector("#upload").onchange=async e=>{document.querySelector("#upload-state").textContent=await e.target.files[0].text()};document.querySelector("#draft").oninput=()=>document.querySelector("output").textContent=document.querySelector("#draft").value;document.querySelector("#qa-password").onbeforeinput=()=>{if(window.qaMoveAtBeforeInput){window.qaMoved=true;document.querySelector("#qa-visible").focus();}};document.querySelector("#qa-password").onkeydown=()=>{if(window.qaMoveAtKeyDown){window.qaMoved=true;document.querySelector("#qa-visible").focus();}};document.querySelector("#qa-password").oninput=e=>{document.querySelector("#qa-password-result").textContent=e.target.value==="AtzFixture123"?"matched":"waiting";if(window.qaAtomicMove){if(window.qaAtomicLog)console.error("ATZ-SECRET-PROBE-"+e.target.value);window.qaMoved=true;document.querySelector("#qa-visible").focus();}else if(window.qaMoveFocus&&e.target.value.length===1)document.querySelector("#qa-visible").focus();};</script>',{headers:{'Content-Type':'text/html','Content-Security-Policy':`default-src 'self'; script-src 'unsafe-inline'; frame-src http://localhost:${new URL(req.url).port}`}});
 // A second tab's page: nothing on it touches the profile's cookies or storage, which later checks read.
 if(path==='/nav-a'||path==='/nav-b'){stats.navHits++;return new Response('<!doctype html><title>'+path+'</title><h1>'+path+'</h1><button id="popup" onclick="window.open(\'/popup\',\'native-nav-popup\')">Popup</button><form method="POST" action="/nav-post"><button>Submit disposable form</button></form>',{headers:{'Content-Type':'text/html'}});}
 // Top-level sites, not just an OOP iframe. Both names resolve only to this disposable server; no Google,
 // personal profile or real account is used. COOP is an actual response policy, not a synthetic CDP event.
 if(path==='/nav-cross-origin'||path==='/nav-coop'){
  const coop=path==='/nav-coop';if(coop)stats.coopHits++;else stats.crossOriginHits++;
  const title=coop?'Native COOP fixture':'Native cross-origin fixture';
  return new Response('<!doctype html><meta charset="utf-8"><title>'+title+'</title><h1>'+title+'</h1><p>Disposable top-level navigation</p>',{headers:{'Content-Type':'text/html; charset=utf-8',...(coop?{'Cross-Origin-Opener-Policy':'same-origin'}:{})}});
 }
 if(path==='/nav-post'){stats.postHits++;return new Response('<!doctype html><title>POST result</title><h1>POST result</h1>',{headers:{'Content-Type':'text/html'}});}
 if(path==='/nav-slow'){await Bun.sleep(5000);return new Response('<title>Slow navigation</title>',{headers:{'Content-Type':'text/html'}});}
 if(path==='/qa-vault-link')return new Response('<!doctype html><title>Protected link</title><script>document.title=location.href;console.error(location.href)</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(path==='/qa-vault-redirect')return new Response(null,{status:302,headers:{Location:`http://localhost:${new URL(req.url).port}/qa-vault-escape?token=ATZ-LINK-SECRET-246810`}});
 if(path==='/qa-vault-escape'){stats.vaultEscapeHits++;return new Response('unexpected');}
 // AI browser actions (type, press, navigate, attribution, takeover listeners, sensitive gate). 127.0.0.1 is the handed-over
 // origin; the iframe and the refused address use localhost, another site on the same disposable server.
 // r8: a file the page offers as an attachment, and a page with that link and a file field that echoes what it was given.
 // r9: a second file the server names report.csv too: it lands as «report (2).csv» beside the first.
 if(path==='/agent-file-2.csv'){agentFileHits++;return new Response(FILES_DOWNLOAD_2,{headers:{'Content-Disposition':'attachment; filename="report.csv"','Content-Type':'text/csv; charset=utf-8'}});}
 if(path==='/agent-file.csv'){agentFileHits++;return new Response(FILES_DOWNLOAD,{headers:{'Content-Disposition':'attachment; filename="report.csv"','Content-Type':'text/csv; charset=utf-8'}});}
 if(path==='/agent-files')return new Response('<!doctype html><meta charset="utf-8"><title>Agent files</title><h1>Agent files</h1><a id="get-file" href="/agent-file.csv">Report CSV</a> <a id="get-file-2" href="/agent-file-2.csv">Second CSV</a><p><label for="attach">첨부 파일</label> <input type="file" id="attach"></p><output id="attached">none</output><script>document.getElementById("attach").addEventListener("change",async e=>{const f=e.target.files[0];document.getElementById("attached").textContent=f?f.name+":"+f.size+":"+await f.text():"none";});</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(path==='/agent-a'||path==='/agent-b'||path==='/agent-redirect'||path==='/agent-frame'||path==='/agent-rich'){
  const port=new URL(req.url).port,html=body=>new Response('<!doctype html><meta charset="utf-8">'+body,{headers:{'Content-Type':'text/html; charset=utf-8'}});
  const frame='<iframe id="agent-frame" src="http://localhost:'+port+'/agent-frame" width="280" height="60"></iframe>',keys='<script>window.qaKeys=[];addEventListener("keydown",e=>{window.qaKeys.push(e.key)},true);</script>';
  if(path==='/agent-rich'){
   // F6-F10: a rich editor (contenteditable, echoing input events), a role=textbox that is not editable, buttons that open
   // an alert, a confirm and a popup, a small form, and 300 buttons that overflow the 80-element observation.
   const buttons=Array.from({length:300},(_,i)=>'<button id="btn-'+i+'" onclick="window.qaPicked='+i+'" style="display:block">항목 '+i+'</button>').join('');
   return html('<title>Agent rich</title><h1>Agent rich</h1><div id="rich-editor" contenteditable="true" aria-label="Rich editor" style="min-height:24px;border:1px solid #888">초기 내용</div><output id="rich-echo">echo:none</output>'+frame+'<div id="rich-fake" role="textbox" aria-label="Fake textbox">읽기 전용</div><button id="rich-noop">아무것도 안 함</button><button id="rich-popup" onclick="window.qaPopup=String(window.open(\'/agent-b?from=popup\',\'_blank\'))">새 창</button><button id="rich-alert" onclick="alert(\'알림 확인\');window.qaAlertDone=(window.qaAlertDone||0)+1">알림</button><button id="rich-confirm" onclick="window.qaConfirmed=String(confirm(\'정말 진행할까요?\'))">확인 요청</button><form id="rich-form" onsubmit="event.preventDefault()"><input id="rich-form-name" aria-label="Name"><button id="rich-form-send">보내기</button></form><input type="password" id="rich-secret" aria-label="항목 250 비밀번호">'+buttons+'<script>document.getElementById("rich-editor").addEventListener("input",e=>{document.getElementById("rich-echo").textContent="echo:"+e.target.textContent;});addEventListener("message",e=>{if(e.data&&typeof e.data.qaFrameMarker==="boolean"){window.qaFrameMarker=e.data.qaFrameMarker;if(!e.data.qaFrameMarker)window.qaFrameHeldMs=e.data.heldMs;}});</script>');
  }
  // The frame tells its parent when the AI marker is added to or removed from its document root, and how long it stayed
  // (a removal well before the marker's own 1.6 s timer is the host's screenshot cleanup).
  if(path==='/agent-frame')return html('<input id="agent-frame-field" aria-label="Agent frame field"><output id="agent-frame-out">frame:none</output><script>document.getElementById("agent-frame-field").oninput=e=>{document.getElementById("agent-frame-out").textContent="frame:"+e.target.value;};let qaMarkAt=0;new MutationObserver(list=>{for(const m of list){for(const n of m.addedNodes)if(n.localName==="agentstoz-ai-marker"){qaMarkAt=performance.now();parent.postMessage({qaFrameMarker:true},"*");}for(const n of m.removedNodes)if(n.localName==="agentstoz-ai-marker")parent.postMessage({qaFrameMarker:false,heldMs:Math.round(performance.now()-qaMarkAt)},"*");}}).observe(document.documentElement,{childList:true});</script>');
  if(path==='/agent-redirect'){const after=Math.min(20000,Math.max(0,Number(new URL(req.url).searchParams.get('after'))||0));return html('<title>Agent redirect</title><h1>Agent redirect</h1><script>setTimeout(()=>{location.href="/agent-b?from=script"},'+after+')</script>');}
  if(path==='/agent-b')return html('<title>Agent page B</title><h1>Agent page B</h1><input id="b-field" aria-label="B field">'+frame+keys);
  return html('<title>Agent page A</title><h1>Agent page A</h1><input id="ai-input" aria-label="AI input"><textarea id="ai-area" aria-label="AI area"></textarea><div id="ai-editable" contenteditable="true" aria-label="AI editable" style="min-height:24px;border:1px solid #888"></div><a id="ai-link" href="/agent-b">Next page</a> <button id="ai-pay" onclick="window.qaPaid=(window.qaPaid||0)+1">결제하기</button><form id="ai-post" onsubmit="event.preventDefault();window.qaPosted=(window.qaPosted||0)+1"><input id="ai-post-text" aria-label="Post text"><input type="submit" id="ai-post-submit" value="게시하기"></form>'+frame+keys);
 }
 if(path==='/native-tab')return new Response('<!doctype html><meta charset="utf-8"><title>Native tab two</title><h1>Native tab two</h1><input id="tab-field" aria-label="Tab field"><p id="tab-echo"></p><script>document.getElementById("tab-field").addEventListener("input",e=>{document.getElementById("tab-echo").textContent="echo:"+e.target.value})</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(/^\/hub-open-(first|second|third|fourth)$/.test(path)){
  stats.hubOpenOrder.push(path);
  if(path==='/hub-open-first')await Bun.sleep(1800);
  return new Response(`<!doctype html><title>${path}</title><p>${path}</p>`,{headers:{'Content-Type':'text/html'}});
 }
 // A cross-origin frame for the fixture page: localhost is another site than 127.0.0.1, so it runs out of process.
 if(path==='/native-frame')return new Response('<!doctype html><meta charset="utf-8"><p>Native cross frame</p><input id="frame-field" aria-label="Frame field"><output id="frame-out">frame:none</output><script>document.getElementById("frame-field").oninput=e=>{document.getElementById("frame-out").textContent="frame:"+e.target.value;};</script>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
 if(path==='/api/agent-runtime/workroom-browser'){
  const body=await req.clone().json().catch(()=>null);if(body?.operation==='connect-owned')stats.connects++;
  const response=await handleWorkroomBrowser(req,browser),result=await response.clone().json().catch(()=>null),workspace=result?.workspace;
  // The embedded browser is open and connected: from now on its processes are checked for TCP listeners.
  if(body?.operation==='connect-owned'&&response.ok&&workspace&&child){
   // Keep the QA client alive until ps and lsof have sampled this connected launch, including short cold restores.
   listenProbe ??= tcpListenProbe(child.pid);
   await listenProbe;
  }
  if(workspace?.sessionId===qaSessionId||body?.workspaceId===qaBrowser.workspaceId){
   if(body.operation==='resume'||body.operation==='grant')qaBrowser[body.operation]++;
   if(workspace?.sessionId===qaSessionId)qaBrowser.workspaceId=workspace.id;
   if(body.operation==='grant'&&response.ok&&workspace?.sessionId===qaSessionId&&/^[a-f0-9]{64}$/.test(result.grant??''))qaBrowser.access={workspaceId:workspace.id,grant:result.grant,epoch:workspace.epoch};
   else if(response.ok&&(body.operation==='take'||body.operation==='detach'||workspace&&workspace.owner!=='agent'))qaBrowser.access=null;
  }
  return response;
 }
 if(path==='/qa-end-workroom'){await terminal.perform({operation:'close',sessionId:session.id,requestId:'native_fixture_close',memoryPolicy:'skip'});browser.reap();return Response.json({success:true});}
 if(path==='/popup')return new Response('<!doctype html><title>Fixture login popup</title><script>if(window.opener&&document.cookie.includes("atz-role=one"))window.opener.postMessage("popup-login-ok",location.origin)</script>',{headers:{'Content-Type':'text/html'}});
 if(path==='/restore'){stats.restoreHits++;if(launchDelay)await Bun.sleep(launchDelay);return new Response('<!doctype html><title>Restored fixture</title><h1>Read-only profile restore probe</h1>',{headers:{'Content-Type':'text/html'}});}
 if(path==='/download')return new Response('disposable-download-proof',{headers:{'Content-Disposition':'attachment; filename="download-probe.txt"','Content-Type':'application/octet-stream'}});
 if(path==='/qa-human'){
  const body=await req.json();
  if(body.operation==='toggle-state-change'&&['check','mixed','radio','switch','pressed','unrelated'].includes(body.kind)){
   stats.bench.toggleState.next=body.kind;return Response.json({success:true});
  }
  if(body.operation==='click-reuse-change'&&['name','link','row','unrelated'].includes(body.kind)){
   stats.bench.clickReuse.next=body.kind;return Response.json({success:true});
  }
  if(body.operation==='stats')return Response.json({...stats,benchTableB:BENCH_TABLE_B_QTY});if(body.operation==='signin-go'){stats.signin.go=true;return Response.json({success:true});}if(body.operation==='held-dialog-go'){stats.heldDialogGo=true;return Response.json({success:true});}if(body.operation==='signin-reveal'){stats.signin.reveal=true;return Response.json({success:true});}if(body.operation==='signin-reset'){Object.assign(stats.signin,{go:false,reveal:false,revealed:false});return Response.json({success:true});}if(body.operation==='perf-stats'&&perfTabs)return Response.json(await perfProcesses(body.footprint===true));if(body.operation==='perf-agent'&&perfAgentTabs){perfAgentRun??=perfAgent(String(body.sessionId),perfAgentTabs).then(value=>({value}),e=>({error:redact(e?.message??e).slice(0,500)}));const done=await Promise.race([perfAgentRun,Bun.sleep(2000).then(()=>null)]);if(!done)return Response.json({pending:true});return done.error?Response.json({success:false,error:done.error},{status:400}):Response.json(done.value);}if(body.operation==='file-proof'){
   // What is really on disk: every file under the download folder (path, content, mode) and the two upload candidates.
   const root=join(filesData,'workroom-browser-downloads'),saved=[];
   for(const session of await qaReaddir(root).catch(()=>[]))for(const name of await qaReaddir(join(root,session)).catch(()=>[])){const path=join(root,session,name),st=await qaStat(path);saved.push({path,content:(await readFile(path,'utf8')).slice(0,200),mode:st.mode&0o777,folderMode:(await qaStat(join(root,session))).mode&0o777});}
   return Response.json({saved,hits:agentFileHits,picks:filePicks,download2:FILES_DOWNLOAD_2,uploadPath:join(filesProject,'upload-proof.txt'),outsidePath:join(await qaRealpath(temp),'outside-proof.txt'),upload:FILES_UPLOAD,download:FILES_DOWNLOAD});
  }
  if(body.operation==='download-status'){try{return Response.json({ready:(await readFile(join(temp,'cef/download-probe.txt'),'utf8'))==='disposable-download-proof'});}catch{return Response.json({ready:false});}}
  // Trusted QA IPC reads a response already issued to the production onHandoff callback. This route neither resumes
  // nor grants and is not exposed as browser page content. Reports below contain counts only, never this access.
  if(body.operation==='browser-access'||body.operation==='browser-state'){
   assert(req.method==='POST'&&!new URL(req.url).search&&!req.headers.has('origin')&&!req.headers.has('sec-fetch-site'),'Private response inspection requires native QA IPC');
   assert(body.sessionId===qaSessionId,'Only the current trusted QA session can inspect its private browser response');assert.deepEqual(Object.keys(body).sort(),['operation','sessionId']);
   let connected=false;if(qaBrowser.workspaceId){try{connected=(await browser.perform({operation:'status',workspaceId:qaBrowser.workspaceId})).workspace?.connection==='connected';}catch(e){assert.equal(e.code,'workspace-not-found');}}
   return Response.json({connected,resume:qaBrowser.resume,grant:qaBrowser.grant,...(body.operation==='browser-access'?{access:qaBrowser.access}:{})},{headers:{'Cache-Control':'private, no-store'}});
  }
  const allowed={'files-values':'String(document.querySelector("#attached")?.textContent??"")','rich-values':'JSON.stringify({editor:document.querySelector("#rich-editor")?.textContent??null,echo:document.querySelector("#rich-echo")?.textContent??null,marker:!!document.querySelector("agentstoz-ai-marker"),alertDone:window.qaAlertDone||0,confirmed:window.qaConfirmed??null,popup:window.qaPopup??null,frameMarker:window.qaFrameMarker??null,frameHeldMs:window.qaFrameHeldMs??null})','rich-picked':'String(window.qaPicked??"")','password-native-probe-setup':'(window.qaAtomicLog=true,window.qaMoveFocus=false,window.qaMoveAtKeyDown=true,window.qaMoveAtBeforeInput=true,window.qaAtomicMove=true,window.qaMoved=false,document.querySelector("#qa-password").value="",document.querySelector("#qa-visible").value="",document.querySelector("#qa-password").focus(),document.hasFocus()&&document.activeElement===document.querySelector("#qa-password"))', 'password-atomic-setup':'(window.qaMoveFocus=false,window.qaMoveAtKeyDown=true,window.qaMoveAtBeforeInput=true,window.qaAtomicMove=true,window.qaMoved=false,document.querySelector("#qa-password").value="",document.querySelector("#qa-visible").value="",document.querySelector("#qa-password").focus())', 'password-visible-focus':'document.querySelector("#qa-visible").focus()', 'password-beforeinput-setup':'(window.qaMoveFocus=false,window.qaMoveAtKeyDown=false,window.qaMoveAtBeforeInput=true,window.qaMoved=false,document.querySelector("#qa-password").value="",document.querySelector("#qa-visible").value="",document.querySelector("#qa-password").focus())', 'password-keydown-setup':'(window.qaMoveFocus=false,window.qaMoveAtKeyDown=true,window.qaMoved=false,document.querySelector("#qa-password").value="",document.querySelector("#qa-visible").value="",document.querySelector("#qa-password").focus())', 'password-race-setup':'(window.qaMoveFocus=true,document.querySelector("#qa-password").value="",document.querySelector("#qa-visible").value="",document.querySelector("#qa-password").focus())', 'password-race-result':'JSON.stringify({passwordLength:document.querySelector("#qa-password").value.length,visibleLength:document.querySelector("#qa-visible").value.length,active:document.activeElement?.id,moved:window.qaMoved===true})', 'password-clear':'document.querySelector("#qa-password").value=""', 'password-focus':'document.querySelector("#qa-password").focus()', 'password-result':'document.querySelector("#qa-password-result").textContent', 'password-diagnostics':'JSON.stringify({active:document.activeElement?.id,focused:document.hasFocus(),length:document.querySelector("#qa-password").value.length,result:document.querySelector("#qa-password-result").textContent})',post:'document.querySelector("form").requestSubmit()',popup:'document.querySelector("#popup").click()',upload:'document.querySelector("#upload").click()',download:'document.querySelector("#download").click()','agent-values':'JSON.stringify({input:document.querySelector("#ai-input")?.value??null,area:document.querySelector("#ai-area")?.value??null,editable:document.querySelector("#ai-editable")?.textContent??null,keys:window.qaKeys??null,active:document.activeElement?.id||document.activeElement?.localName||null,paid:window.qaPaid||0,posted:window.qaPosted||0,hasFocus:document.hasFocus(),path:location.pathname+location.search})',state:'JSON.stringify({popup:document.querySelector("#popup-state")?.textContent,upload:document.querySelector("#upload-state")?.textContent,cookie:document.cookie,storage:localStorage.getItem("atz-role")})'};
  // The person's gesture reaches a page only through its own Workroom's channel on the private link: the fixture names
  // the Workroom its native status reported, native attaches a session only if that Workroom's view is this page, and
  // closing detaches it again.
  assert(Object.hasOwn(allowed,body.operation)||['atomic-good','atomic-wrong-origin','atomic-wrong-field','frame-id','trusted-key','dialog-answer-prompt','dialog-answer-accept'].includes(body.operation));assert.deepEqual(Object.keys(body).sort(),['operation','pageId','sessionId']);assert(devtools.link?.available,'The QA app has no private DevTools link');
  const cdp=new NativeDevToolsTransport(devtools.link,body.sessionId);
  try{const attached=await cdp.send('Target.attachToTarget',{targetId:body.pageId,flatten:true});
   // A trusted key from a channel that is not the host's: it stands in for the person's own key press (the native lock
   // stops a real one while the AI holds the page). It goes to whatever frame has focus, a cross-site iframe included.
   if(body.operation==='trusted-key'){const key={key:'x',code:'KeyX',windowsVirtualKeyCode:88,nativeVirtualKeyCode:88};await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',...key,text:'x',unmodifiedText:'x'},attached.sessionId);await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',...key},attached.sessionId);return Response.json({value:true});}
   // Another channel on the private link answers the page's dialog directly: the native bridge itself must refuse
   // anything but {accept:true}, and that only while the view holds an alert for the AI.
   if(body.operation.startsWith('dialog-answer-')){await cdp.send('Page.handleJavaScriptDialog',body.operation==='dialog-answer-prompt'?{accept:true,promptText:'native-qa'}:{accept:true},attached.sessionId);return Response.json({value:'sent'});}
   if(body.operation==='frame-id'){const tree=await cdp.send('Page.getFrameTree',{},attached.sessionId);return Response.json({value:tree.frameTree.frame.id});}
   if(body.operation.startsWith('atomic-')){
    const tree=await cdp.send('Page.getFrameTree',{},attached.sessionId);
    const world=await cdp.send('Page.createIsolatedWorld',{frameId:tree.frameTree.frame.id,worldName:'fixture-atomic',grantUniveralAccess:false},attached.sessionId);
    const origin=body.operation==='atomic-wrong-origin'?'https://wrong.invalid':new URL(req.url).origin;
    const expression=`(()=>{if(location.origin!==${JSON.stringify(origin)})return 'wrong-origin';const e=document.activeElement;if(!(e instanceof HTMLInputElement)||e.type!=='password'||e.disabled||e.readOnly||!e.isConnected)return 'not-secure-field';const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(e,'AtzFixture123');e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return 'filled';})()`;
    const r=await cdp.send('Runtime.evaluate',{expression,contextId:world.executionContextId,returnByValue:true},attached.sessionId);return Response.json({value:r.result?.value??null});
   }
   if(body.operation==='state'){
    // Across COOP, the implicit default world can lag behind the tab. Read the exact fixture document instead.
    let retried=false;
    const read=(method,params)=>cdp.send(method,params,attached.sessionId,{read:{timeoutMs:5000}}).catch(error=>{
     if(retried||error?.message!=='The page did not answer in time.')throw error;
     retried=true;
     return cdp.send(method,params,attached.sessionId,{read:{timeoutMs:2000}});
    });
    const {frameTree:{frame}}=await read('Page.getFrameTree',{});
    const {executionContextId}=await cdp.send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'fixture-profile-state',grantUniveralAccess:false},attached.sessionId);
    const expression=`location.href===${JSON.stringify(frame.url)}?(${allowed.state}):null`;
    const result=await read('Runtime.evaluate',{expression,contextId:executionContextId,returnByValue:true});
    assert.equal(typeof result.result?.value,'string','Fixture profile state was unavailable in the selected document');
    return Response.json({value:result.result.value});
   }
   const r=await cdp.send('Runtime.evaluate',{expression:allowed[body.operation],returnByValue:true,userGesture:true},attached.sessionId);return Response.json({value:r.result?.value??null});}
  catch(e){return Response.json({success:false,error:redact(e?.message??e).slice(0,500)},{status:400});}finally{cdp.close();}
 }
 try{
  const body=await req.json();
  const pending=path==='/qa-agent'?browser.agent(body,req.signal):terminal.perform(body);
  if(signInOnly&&path==='/qa-agent'&&body.operation==='observe'&&body.timeoutMs===10000)stats.signin.waitingObservations++;
  const result=await pending;const text=JSON.stringify(result);return new Response(text,{headers:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(text))}});}catch(e){return Response.json({success:false,error:e.message,...(typeof e?.code==='string'?{code:e.code}:{}),...(path==='/qa-agent'&&e?.workspace?{workspace:e.workspace}:{})},{status:400});}
}});
let child,log='',timer;
// This app has to take the front (an occluded WKWebView stops producing frames). Never do that over someone else's
// live screen work: whoever drives real apps holds the lease (bun src/foregroundScreenLease.ts hold <label>).
const screenLease=acquireForegroundScreenLease('workroom-browser-native QA');
if(!screenLease.ok){console.error(`Not started: the foreground screen is held by "${screenLease.holder}" (pid ${screenLease.pid}, ${FOREGROUND_SCREEN_LEASE_PATH}). This QA app takes the front every launch.`);await terminal.shutdown();server.stop(true);await rm(temp,{recursive:true,force:true});await rm(devtoolsDir,{recursive:true,force:true});process.exit(3);}
process.once('exit',()=>screenLease.release());
try{
 await mkdir(join(temp,'cef'),{mode:0o700});await writeFile(join(temp,'cef/upload-probe.txt'),'disposable-upload-proof');
 // Stay in the tester's process group so cancellation also contains CEF helpers.
 async function launch(mode){
  const restoreOnly=!['main','personal','bench','toggle','signin','receipt-archive'].includes(mode),activeSession=restoreOnly?(await terminal.perform({operation:'start',targetId,agent:'codex',cols:90,rows:25,requestId:`native_fixture_cold_launch_${++coldLaunches}`})).session
   // The bench gets its own PTY: after the main journey its session has been closed.
   :mode==='bench'||mode==='toggle'?(await terminal.perform({operation:'start',targetId,agent:'codex',cols:90,rows:25,requestId:'native_fixture_'+mode+'_launch'})).session:session;assert(activeSession);
  qaSessionId=activeSession.id;qaBrowser={workspaceId:null,access:null,resume:0,grant:0};
  launchDelay=mode==='cold'?restoreDelayMs:mode==='slow'?SLOW_MS:0;stats=freshStats();const started=Date.now();
  // A new app process opens a new private link; the previous one ended with its process.
  devtools.link?.close();Object.assign(devtools,{link:null,accepted:0,unexpected:0,expecting:true});listenProbe=null;
  log='';child=spawn(executable,[],{detached:false,env:{...process.env,ATZ_QA_ROOT:join(temp,'cef'),ATZ_QA_PORT:String(server.port),ATZ_QA_DEVTOOLS_SOCKET:devtoolsSocket,...(mode==='lost'?{ATZ_QA_DROP_TARGET_SESSION:activeSession.id}:{}),ATZ_QA_CONTEXT:JSON.stringify({session:activeSession,sibling,fixtureUrl:`http://127.0.0.1:${server.port}/fixture`,refusedUrl,restoreOnly,mode,restoreDelayMs:launchDelay,restoreProfileKey:session.id,perfTabs,perfAgentTabs})},stdio:['ignore','pipe','pipe']});
  let reportReceivedAt=null;
  let qaReport;
  const deadline=new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Native Workroom QA journey timed out')),QA_JOURNEY_MS);
   child.stdout.on('data',chunk=>{
    log=(log+chunk).slice(-256000);
    if(qaReport)return;
    const match=log.match(/^ATZ_WORKROOM_NATIVE_QA:(\{[^\n]+\})$/m);
    if(!match)return;
    try{qaReport=JSON.parse(match[1]);}catch{return;}
    reportReceivedAt=Date.now();
    clearTimeout(timer);
    timer=setTimeout(()=>reject(Error('Native Workroom QA app did not shut down')),QA_SHUTDOWN_MS);
   });
  });
  child.stderr.on('data',chunk=>{log=(log+chunk).slice(-256000);});
  let exitCode=null,exitSignal=null,exitedAt=null,failedExitDrain;
  const finished=new Promise((resolve,reject)=>{
   child.once('close',resolve);child.once('error',reject);
   child.once('exit',(code,signal)=>{
    exitCode=code;exitSignal=signal;exitedAt=Date.now();
    // A failed parent can leave a helper holding inherited pipes. Give the last output time to
    // drain and report the known failure promptly. A successful run still requires pipe closure.
    if(code!==0)failedExitDrain=setTimeout(resolve,500);
   });
  });
  const exitEvidence=()=>({
    pid:child.pid??null,exitCode,exitSignal,exitElapsedMs:exitedAt===null?null:exitedAt-started,
    journeyElapsedMs:reportReceivedAt===null?null:reportReceivedAt-started,
    shutdownElapsedMs:reportReceivedAt===null||exitedAt===null?null:exitedAt-reportReceivedAt,
    exitPhases:Array.from(log.matchAll(/^ATZ_WORKROOM_NATIVE_EXIT_PHASE ([a-z-]+) pid=(\d+) ms=(\d+)$/gm),([,phase,pid,ms])=>({phase,pid:Number(pid),ms:Number(ms)}))
  });
  // The private link and the TCP listener check of this launch, recorded whether it passes or fails.
  const linkEvidence=async()=>({devtoolsLink:{accepted:devtools.accepted,unexpected:devtools.unexpected,linked:log.includes('ATZ_NATIVE_QA_DEVTOOLS_LINKED')},tcpListen:listenProbe?await listenProbe.catch(e=>({error:String(e)})):null});
  try{await Promise.race([finished,deadline]);}
  catch(error){
   log=redact(log);await writeFile(join(out,restoreOnly?`${mode}-restart-${coldLaunches}.log`:'last-run.log'),log);
   const checks=Array.isArray(qaReport?.checks)?qaReport.checks.map(redact):[];
   processReports.push({mode,checks,elapsedMs:Date.now()-started,stats:structuredClone(stats),...await linkEvidence(),...exitEvidence(),passed:false,journeyPassed:qaReport?.passed??null,error:redact(error),probes:probesFrom(log),logTail:log.slice(-6000)});
   throw error;
  }
  finally{
   clearTimeout(timer);clearTimeout(failedExitDrain);devtools.expecting=false;
   if(exitedAt!==null&&exitCode!==0){child.stdout.destroy();child.stderr.destroy();}
  }
  const evidence=await linkEvidence();
  log=redact(log);await writeFile(join(out,restoreOnly?`${mode}-restart-${coldLaunches}.log`:'last-run.log'),log);if(mode==='cold')await writeFile(join(out,'cold-restart.log'),log);
  const runEvidence={mode,coldLaunch:restoreOnly?coldLaunches:0,elapsedMs:Date.now()-started,stats:structuredClone(stats),...evidence,...exitEvidence(),probes:probesFrom(log)};
  if(!qaReport)processReports.push({...runEvidence,error:'The QA app exited without a report',logTail:log.slice(-6000)});
  assert(qaReport,log.slice(-6000));const report=JSON.parse(redact(JSON.stringify(qaReport)));
  processReports.push({...structuredClone(report),...runEvidence,journeyPassed:report.passed,passed:report.passed===true&&exitCode===0,...(exitCode!==0?{logTail:log.slice(-6000)}:{})});
  assert.equal(exitCode,0,log.slice(-5000));assert.equal(report.passed,true,report.error??`Native QA ${mode} journey failed`);if(mode==='main')assert(stats.teamPanelReads>0,'The production team strip did not reach its strict empty-ledger fixture');assert.equal(report.checks.length,EXPECTED_CHECKS[mode]);assert(log.includes('ATZ_WORKROOM_NATIVE_CLEAN_EXIT:0'),'CEF shutdown not confirmed');assert(!log.includes('Cannot create profile'),'CEF profile was not created');assert(log.includes('ATZ_BROWSER_CLOSE_PENDING:0'),'CEF views remained alive at shutdown');
  if(mode==='perf')return report;const {devtoolsLink,tcpListen}=evidence;assert(devtoolsLink.linked&&devtoolsLink.accepted===1&&devtoolsLink.unexpected===0,`The QA app did not use exactly one private DevTools link: ${JSON.stringify(devtoolsLink)}`);
  assert(tcpListen&&!tcpListen.error,`The connected embedded browser was never checked for TCP listeners: ${JSON.stringify(tcpListen)}`);assert(tcpListen.control,'lsof did not list the runner\'s own fixture listener; the TCP check proves nothing');
  assert(tcpListen.appProcesses>1,'The QA app process tree did not include its CEF helpers');assert.deepEqual(tcpListen.listening,[],'A QA app process holds a TCP LISTEN socket');
  if(restoreOnly){
   // Closing the app process preserves the saved profile, but does not close the sidecar's isolated PTY or release its browser slot.
   await terminal.perform({operation:'close',sessionId:activeSession.id,requestId:`native_fixture_cold_close_${coldLaunches}`,memoryPolicy:'skip'});
   assert.equal(terminal.runningSession(activeSession.id),null,'The completed restore journey still owns its Workroom');
   browser.reap();
  }
  return report;
 }
 // The F13 coverage outcomes this code reaches in real CEF 156 (2026-11-30, round 4 2026-12-01). hover-menu passes since the hover
// operation (round 8, 2026-12-01: one button-less pointer move to an observed element); login, download and upload are the person's by design.
const BENCH_EXPECTED={login:'handoff','search-enter':'pass','spa-routing':'pass',checkout:'pass','rich-editor':'pass',download:'handoff',table:'pass','wide-list':'pass','tab-search':'pass','infinite-scroll':'pass',iframes:'pass',alert:'pass','hover-menu':'pass',upload:'handoff','new-tab-link':'pass',
 // Round 4 (2026-12-01). stale-element stays a fail: an observed element is never re-queried (F6), so an agent that takes
 // longer than the page's re-render is refused every time — the host never re-aims an action at a look-alike on its own.
 // Round 8: stale-recover is the same page with the recovery an agent has: the refusal says nothing was sent and carries
 // the fresh look, and the act from it lands once. hover-gate: what a hover reveals is still paused by the safety gate.
 'shadow-dom':'pass','nested-frames':'pass',combobox:'pass','date-picker':'pass','editor-toolbar':'pass','virtual-list':'pass','scroll-axes':'pass','scroll-chain':'pass','sticky-header':'pass','stale-element':'fail','slow-button':'pass','cookie-banner':'pass',
 'hover-gate':'pass','stale-recover':'pass','click-reused-control':'pass'};
/** Fix-stage probes (2026-12-01): a click in the unfocused CEF view blurs the field that had focus, and a scroll whose
 * handler opens an alert answers at once with the alert, the workspace still connected. */
function assertProbes(bench){const ids=(bench.probes??[]).map(p=>p.id);assert.deepEqual(ids,['focus-pair','scroll-alert'],'bench probes did not run');for(const p of bench.probes)assert(p.passed,`probe ${p.id}: ${p.note}`);}
function assertBench(bench){
 const expectedIds=Object.keys(BENCH_EXPECTED).sort();
 const actualIds=bench.results.map(result=>result.id).sort();
 assert.deepEqual(actualIds,expectedIds,'F13 coverage cases changed');
 const moved=bench.results.filter(result=>BENCH_EXPECTED[result.id]!==result.outcome)
  .map(result=>`${result.id}: expected ${BENCH_EXPECTED[result.id]}, got ${result.outcome} (${result.note})`);
 assert.deepEqual(moved,[],`F13 coverage outcomes changed:\n${moved.join('\n')}`);
 assertProbes(bench);
}
async function recordBench(report){
 const last=processReports.at(-1)?.stats;
 const bench={...report.bench,stats:{downloadEvents:last?.downloadEvents??null,downloadNotices:last?.downloadNotices??null},runAt:new Date().toISOString(),commit:Bun.spawnSync(['git','rev-parse','HEAD'],{cwd:root}).stdout.toString().trim()};
 await mkdir(join(root,'tests/results'),{recursive:true});await writeFile(join(root,'tests/results/workroom-browser-bench.json'),JSON.stringify(bench,null,2));return bench;
}
if(receiptArchiveOnly){
 const report=await launch('receipt-archive'),taskId=report.archive.taskId;
 const active=recovery.receipts(taskId);
 assert.deepEqual(active.map(r=>[r.id,r.state]),[['qa_archive_fresh','completed']]);
 for(let n=1;n<=128;n++)assert.equal(recovery.receipt(taskId,`qa_archive_old_${n}`)?.state,'completed');
 const durable={originalCompleted:128,activeCompleted:active.length};
 await writeFile(reportPath,JSON.stringify({...report,durable,processReports},null,2));
 console.log(JSON.stringify({passed:report.passed,checks:report.checks.length,durable}));
}
 else if(signInOnly){const report=await launch('signin');await writeFile(reportPath,JSON.stringify({...report,processReports,realKeychain:false,localAuthentication:false},null,2));console.log(JSON.stringify(report));}
 else if(toggleOnly){
  const report=await launch('toggle');
  assert.deepEqual(await nativeSourceFingerprint(),sourceAtStart,'Native QA source changed during the toggle check');
  await writeFile(reportPath,JSON.stringify({...report,processReports},null,2));
  console.log(JSON.stringify({passed:report.passed,check:report.checks[0]}));
 }
 else if(benchOnly){
  const report=await launch('bench');const bench=await recordBench(report);
  assertBench(bench);
  assert.deepEqual(await nativeSourceFingerprint(),sourceAtStart,'Native QA source changed during the benchmark');
  await writeFile(reportPath,JSON.stringify({...report,bench,processReports},null,2));
  console.log(JSON.stringify(bench,null,1));
 }
 else{if(perfTabs){const report=await launch('perf');await writeFile(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify(report.perf,null,1));process.exit(0);}
 const report=await launch(personalOnly?'personal':'main');
 if(!personalOnly)for(const mode of [...Array(coldRuns).fill('cold'),'slow','lost']){const next=await launch(mode);report.checks.push(...next.checks);}
 // F13 folded into the default run: every task must keep its recorded outcome (a regression, or an improvement that has
 // to be written down in BENCH_EXPECTED and docs/claude/workroom.md).
 if(!personalOnly){const next=await launch('bench');const bench=await recordBench(next);assertBench(bench);report.checks.push(...next.checks,...(await launch('toggle')).checks);}
 assert.deepEqual(await nativeSourceFingerprint(),sourceAtStart,'Native QA source changed during execution; cached success cannot verify the changed source');
 assert(!log.includes('ATZ-LINK-SECRET-246810'),'Protected link reached app output');
 try{const cefLog=await readFile(join(temp,'cef/cef.log'),'utf8');assert(!cefLog.includes('ATZ-SECRET-PROBE-')&&!cefLog.includes('ATZ-LINK-SECRET-246810'),'Protected data reached the CEF log');await writeFile(join(out,'cef-last.log'),redact(cefLog));}catch(error){if(error?.code!=='ENOENT')throw error;/* CEF logging is disabled. */}
 await writeFile(reportPath,JSON.stringify({...report,coldRestart:!personalOnly,coldRuns:personalOnly?0:coldRuns,restoreDelayMs,processReports,noTcpListen:true,privateDevToolsLink:true,cleanExit:true,sourceVerified:true,installedAppChanged:false,realProviderInvoked:false},null,2));console.log(JSON.stringify(report));}
}catch(error){await writeFile(reportPath,JSON.stringify({passed:false,state:'failed',restoreDelayMs,processReports,error:redact(error).slice(0,2000)},null,2));throw Error(redact(error));}
finally{screenLease.release();clearTimeout(timer);qaBrowser.access=null;if(child&&child.exitCode===null){child.kill('SIGTERM');}browser.dispose();devtools.link?.close();devtoolsServer.close();recovery.close();await terminal.shutdown();server.stop(true);await rm(temp,{recursive:true,force:true});await rm(devtoolsDir,{recursive:true,force:true});}
