/** Real queue + real components; only external installers/processes are replaced. */
import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MacSetupHost} from '../src/macSetupHost.ts';
import {MAC_SETUP_TURNS} from '../src/macSetupCatalog.ts';
const root=mkdtempSync(join(tmpdir(),'atz-mac-journey-')),output=join(import.meta.dir,'../output/playwright/mac-setup');mkdirSync(output,{recursive:true});
const build=await Bun.build({entrypoints:['tests/fixtures/mac-setup/panel.tsx'],target:'browser',format:'esm'});assert.equal(build.success,true,build.logs.join('\n'));const js=await build.outputs[0].text();
const cssFile=join(root,'app.css'),cssBuild=Bun.spawn(['./node_modules/.bin/tailwindcss','-i','src/index.css','-o',cssFile],{stdout:'ignore',stderr:'pipe'});assert.equal(await cssBuild.exited,0,await new Response(cssBuild.stderr).text());const css=readFileSync(cssFile,'utf8');
const results=[];let browser;
try{
for(const [engineName,engine]of [['chromium',chromium],['webkit',webkit]])for(const width of [390,1120]){
 const dir=join(root,engineName+'-'+width),states=new Map(),calls=[],errors=[];let hold=false,reportProgress,installerAborted=false;
 const effects={
   probe:async id=>({id,state:states.get(id)??'missing',message:'격리된 실행 확인'}),
   install:async(id,signal,turn)=>{
     calls.push(id);
     if(hold){
       reportProgress=turn;
       await new Promise((_,reject)=>{
         const abort=()=>{installerAborted=true;reject(Error('cancelled'));};
         if(signal.aborted)abort();
         else signal.addEventListener('abort',abort,{once:true});
       });
     }
     states.set(id,'installed');
   },
   launch:async id=>{states.set(id,'running');},
 };
 const host=new MacSetupHost(dir,effects,true),server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:async req=>{
   const path=new URL(req.url).pathname;
   if(path==='/setup'){
     const body=await req.json();
     if(body.operation==='cancel'){
       const active=host.status().view;
       assert.equal(body.requestId,active.requestId);
       assert.equal(active.active,true,'cancel arrives while the fixture installer is still running');
       reportProgress(null);
       assert.ok(host.status().view.revision>body.expectedRevision,'progress advances before cancel reaches the host');
     }
     try{return Response.json({success:true,...(body.operation==='status'?host.status():body.operation==='inventory'?{inventory:await host.inventory(body.tool)}:await host.act(body))});}catch{return Response.json({error:'다시 검사한 뒤 이어가세요.'},{status:409});}
   }
   if(path==='/app.js')return new Response(js,{headers:{'Content-Type':'text/javascript'}});
   return new Response(`<html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body class="bg-[var(--bg)] text-[var(--ink)]"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,{headers:{'Content-Type':'text/html'}});
 }});
 try{
   states.set('codex-app','running');states.set('claude-app','installed');states.set('git','installed');
   browser=await engine.launch();const page=await browser.newPage({viewport:{width,height:950}});page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url.href);
   const panel=page.getByTestId('mac-setup-panel'),start=panel.getByRole('button',{name:'선택한 프로그램 준비 · 이어하기',exact:true});await start.waitFor();
   await panel.locator('label').filter({hasText:'Codex 앱'}).getByText('앱 실행 확인됨',{exact:true}).waitFor();
   await panel.locator('label').filter({hasText:'Claude 앱'}).getByText('설치됨 · 실행 확인 필요',{exact:true}).waitFor();
   await panel.locator('label').filter({has:page.getByText('Git',{exact:true})}).getByText('실행 확인됨',{exact:true}).waitFor();
   await panel.locator('label').filter({hasText:'Vercel CLI'}).getByText('설치 필요',{exact:true}).waitFor();
   assert.equal(calls.length,0);assert.equal(host.status().view.revision,0);
   assert.equal(await panel.getByRole('button',{name:'같은 요청 결과 보기',exact:true}).count(),0);
   states.clear();
   await start.click();await panel.getByText('프로그램 실행을 확인했습니다.',{exact:true}).waitFor();assert.equal(calls.length,14);assert.equal(new Set(calls).size,14);
   // Reopen/reload: completed installers do not run again, and no account is silently authenticated.
   await page.reload();await start.click();await page.waitForFunction(()=>document.querySelector('[data-testid=mac-setup-panel]')?.textContent.includes('프로그램 실행을 확인했습니다.'));assert.equal(calls.length,14);
   const data=page.getByTestId('app-data-connection');assert.equal(await panel.locator('[data-testid=app-data-connection]').count(),0);await data.getByRole('button',{name:'앱 데이터 저장소·기기 동기화 설정',exact:true}).click();await page.getByText('앱 데이터 연결 화면 열림',{exact:true}).waitFor();
   // Interrupted network/installer: the UI keeps one queue, disables another start, survives reload and cancels it.
   states.delete('vercel');
   hold=true;
   await start.click();
   await page.waitForFunction(()=>document.querySelector('[data-testid=mac-setup-panel]')?.textContent.includes('AI가 공식 설치 파일로 설치하는 중'));
   assert.equal(await start.isDisabled(),true);
   await page.reload();
   await panel.getByRole('button',{name:'중지 요청',exact:true}).click();
   await panel.getByText(/중지했습니다\. 설치된 것은 보존합니다/).waitFor();
   assert.equal(installerAborted,true);
   // A tool repaired outside the queue has a new status, while the original request still reports cancellation.
   states.set('vercel','installed');await page.reload();
   const vercel=panel.locator('label').filter({hasText:'Vercel CLI'});
   await vercel.getByText('실행 확인됨',{exact:true}).waitFor();
   await panel.getByRole('button',{name:'같은 요청 결과 보기',exact:true}).click();
   await vercel.getByText('중지됨',{exact:true}).waitFor();
   states.delete('vercel');
   // Retry only the remaining executable; already installed applications keep their running state.
   hold=false;await panel.getByRole('button',{name:'설치·실행 다시 검사',exact:true}).click();await start.waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('[data-testid=mac-setup-panel] button:nth-of-type(2)')?.disabled);await start.click();await panel.getByText('프로그램 실행을 확인했습니다.',{exact:true}).waitFor();assert.equal(calls.filter(x=>x==='vercel').length,3);assert.equal(calls.filter(x=>x==='codex-app').length,1);
   // Person's turn: the plan is told before the press, the one sentence appears at the top, 나중에 하기 lets the rest finish.
   states.clear();await page.reload();
   const plan=panel.getByTestId('mac-setup-plan');await plan.waitFor();
   assert.match(await plan.textContent(),/선택한 항목에 필요한 프로그램 14개를 준비해요 · 직접 할 일: Mac 암호 창 1번, Hermes 설치 창 넘기기/);
   const before=calls.length;
   effects.installSystem=(ids,signal,turn)=>new Promise((resolve,reject)=>{turn(MAC_SETUP_TURNS.developerToolsWindow);signal.addEventListener('abort',()=>reject(Error('later')),{once:true});});
   await start.click();
   const card=panel.getByTestId('mac-setup-turn');
   await card.getByText(MAC_SETUP_TURNS.developerToolsWindow.what,{exact:true}).waitFor();
   await card.getByText('Mac 화면',{exact:true}).waitFor();
   await page.waitForFunction(()=>document.querySelector('[data-testid=mac-setup-panel]')?.textContent.includes('GitHub CLI'));
   await card.screenshot({path:join(output,engineName+'-'+width+'-turn.png')});
   await card.getByRole('button',{name:'나중에 하기',exact:true}).click();
   await card.waitFor({state:'detached'});
   await panel.locator('label').filter({has:page.getByText('Git',{exact:true})}).getByText(/나중에 하기로 했어요/).waitFor();
   await panel.locator('label').filter({hasText:'Hermes CLI'}).getByText(/Git 준비가 끝나면 설치해요/).waitFor();
   assert.equal(states.get('github'),'installed');assert.equal(calls.includes('hermes')&&calls.lastIndexOf('hermes')>=before,false);
   effects.installSystem=async ids=>{for(const id of ids){calls.push(id);states.set(id,'installed');}};
   await start.click();await panel.getByText('프로그램 실행을 확인했습니다.',{exact:true}).waitFor();
   delete effects.installSystem;

   // The Helpdesk reopens with only Codex checked. Its existing request still owns all six rows.
   const aiTools=['codex','claude','hermes','agy'];
   for(const id of aiTools)states.delete(id);
   const beforeBatch=calls.length;
   let releaseFirst,releaseHermes;
   const firstBatch=new Promise(resolve=>{releaseFirst=resolve;});
   const hermes=new Promise(resolve=>{releaseHermes=resolve;});
   effects.install=async(tool)=>{
     calls.push(tool);
     await (tool==='hermes'?hermes:firstBatch);
     states.set(tool,'installed');
   };
   try{
     await page.goto(new URL('?compact',server.url).href);
     await panel.getByRole('button',{name:'AI 도구 한 번에 준비',exact:true}).click();
     await card.getByText(/6개 중 2개 끝남/).waitFor();
     const {requestId}=host.status().view;
     assert(requestId);
     const rows=panel.getByRole('list',{name:'프로그램 준비 진행상황'});
     await rows.getByText(/Hermes CLI · 대기 중/).waitFor();
     await page.reload();
     await card.getByText(/6개 중 2개 끝남/).waitFor();
     await rows.getByText(/Hermes CLI · 대기 중/).waitFor();
     assert.equal(host.status().view.requestId,requestId);
     releaseFirst();
     await card.getByText(/6개 중 5개 끝남 · 지금 Hermes CLI/).waitFor();
     releaseHermes();
     await card.waitFor({state:'detached'});
     await rows.getByText(/Hermes CLI · 실행 확인됨/).waitFor();
     assert.equal(host.status().view.requestId,requestId);
     assert.deepEqual(calls.slice(beforeBatch).sort(),[...aiTools].sort());
   }finally{releaseFirst();releaseHermes();}
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);assert.deepEqual(errors,[]);await page.screenshot({path:join(output,engineName+'-'+width+'.png'),fullPage:true});results.push({engine:engineName,width,passed:true,journeys:['fresh-mac-no-ai','partial-preserves-tools','installed-versus-running','reload-no-replay','cancel-in-flight','retry-remaining-only','separate-app-data','plan-before-press','person-turn-one-sentence','later-keeps-rest-going','same-progress-after-helpdesk-reopen']});
   console.log(engineName+'-'+width+': Mac preparation journeys passed');
 }finally{await browser?.close();browser=null;server.stop(true);}
}
}finally{await browser?.close();writeFileSync(join(output,'results.json'),JSON.stringify({source:'real-queue-real-ui-synthetic-installers',results},null,2));rmSync(root,{recursive:true,force:true});}
