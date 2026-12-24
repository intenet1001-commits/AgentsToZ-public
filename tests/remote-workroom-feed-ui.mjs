/** Isolated React feed fixture only; no actual relay, project, account or device is contacted.
 * Also terminal-activity-v1 (2026-11-30): states in the desktop's order, a per-phone acknowledgment, the 5 s look only while
 * hot, an old Mac that gets no activity request, and honest copy for a failed look — at 390×844 and 926×428. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const dir=await mkdtemp(join(tmpdir(),'remote-feed-ui-'));
const build=await Bun.build({entrypoints:[join(import.meta.dir,'fixtures/remote-workroom-feed-ui.tsx')],outdir:dir,target:'browser'});
if(!build.success)throw Error('feed fixture build failed');
const js=build.outputs.find(o=>o.kind==='entry-point'),css=build.outputs.find(o=>o.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){
 const path=new URL(req.url).pathname;
 if(path==='/app.js')return new Response(Bun.file(js.path),{headers:{'content-type':'text/javascript'}});
 if(path==='/app.css')return new Response(Bun.file(css.path),{headers:{'content-type':'text/css'}});
 return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>',{headers:{'content-type':'text/html'}});
}});
const session=(id,targetId,state)=>({id,targetId,agent:'codex',state,createdAt:'2026-11-16T00:00:00.000Z',exitCode:state==='running'?null:0,cols:80,rows:24});
const runningA=session('running-a','project-a','running'),runningB=session('running-b','project-b','running'),stopped=session('stopped','project-a','exited');
const FEATURES=['terminal-submission-v1','terminal-start-submission-v1','terminal-submission-recent-v1','terminal-activity-v1'];
const entry=(sessionId,state,since,exact=true)=>({sessionId,state,since,exact});
async function activityCase(browser,name,viewport){
 const tag=`${name} ${viewport.width}x${viewport.height}`;
 const context=await browser.newContext({viewport}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const fx=(fn,arg)=>page.evaluate(fn,arg);
 const count=()=>fx(()=>window.feedFixture.pending.length);
 const ops=()=>fx(()=>window.feedFixture.pending.map(p=>p.request.operation+(p.request.capabilities?'+cap':'')));
 const finished=session('finished-a','project-a','running'),asking=session('asking-b','project-b','running'),idle=session('idle-a','project-a','running');
 const listed={sessions:[finished,idle,asking],features:FEATURES};
 const states=(finishedSince=1_000,askState='needs-answer')=>({activity:[entry('finished-a','turn-finished',finishedSince),entry('asking-b',askState,1_500),entry('idle-a','some-future-state',900,false)]});
 const boot=async()=>{
  await page.goto(server.url.toString());const feed=page.getByTestId('remote-workroom-feed');await feed.waitFor();
  await fx(()=>window.feedFixture.setReady(true));await page.waitForFunction(()=>window.feedFixture.pending.length===1);
  assert.deepEqual(await ops(),['list+cap'],`${tag}: the first list probes the features`);
  await fx(value=>window.feedFixture.resolve(0,value),listed);
  await page.waitForFunction(()=>window.feedFixture.pending.length===2);
  assert.equal((await ops())[1],'activity',`${tag}: the first look follows the list`);
  assert.equal(await fx(()=>window.feedFixture.pending[1].request.waitMs),0,`${tag}: a snapshot, never a long-poll`);
  return feed;
 };
 let feed=await boot();
 await fx(value=>window.feedFixture.resolve(1,value),states());
 await page.locator('[data-testid="remote-workroom-feed"][data-activity]').waitFor();
 const rows=feed.locator('.workspace-workroom-feed__row');
 await page.waitForFunction(()=>document.querySelector('.workspace-workroom-feed__row')?.getAttribute('data-session-id')==='asking-b');
 assert.deepEqual(await rows.evaluateAll(list=>list.map(r=>r.getAttribute('data-session-id'))),['asking-b','finished-a','idle-a'],`${tag}: 응답 필요 → 완료 → 실행 중`);
 assert.match(await rows.nth(0).getAttribute('aria-label'),/Project B · codex, 응답 필요, /,`${tag}: the accessible name carries the state`);
 assert.match(await rows.nth(1).innerText(),/완료/);
 assert.match(await rows.nth(2).innerText(),/실행 중/,`${tag}: a state this phone does not know reads 실행 중`);
 for(const index of [0,1,2]){const box=await rows.nth(index).boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=viewport.width+0.5,`${tag}: row ${index} inside the viewport`);}
 // Hot (a question waits): the 30 s look and the 5 s look are both activity snapshots, never the list.
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===3);
 await fx(value=>window.feedFixture.resolve(2,value),states());await page.waitForTimeout(30);
 await fx(()=>window.feedFixture.tickHot());await page.waitForFunction(()=>window.feedFixture.pending.length===4);
 assert.deepEqual((await ops()).slice(2),['activity','activity'],`${tag}: the snapshot replaces the list poll`);
 // The question is answered: no 5 s look any more; idle reads per minute = the old list poll's (2).
 await fx(value=>window.feedFixture.resolve(3,value),states(1_000,'idle'));await page.waitForTimeout(30);
 const before=await count();
 for(let i=0;i<6;i++)await fx(()=>window.feedFixture.tickHot());
 assert.equal(await count(),before,`${tag}: no hot look while idle`);
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(n=>window.feedFixture.pending.length===n+1,before);
 await fx(([index,value])=>window.feedFixture.resolve(index,value),[before,states(1_000,'idle')]);await page.waitForTimeout(30);
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(n=>window.feedFixture.pending.length===n+2,before);
 // The fixture fires the captured 30 s timer twice by hand: this shows that the 5 s timer stays quiet while idle and the
 // 30 s tick is one look, not the real wall-clock rate (that is the 30 s interval itself).
 assert.equal(await count()-before,2,`${tag}: each 30 s tick is one look while idle`);
 // The finished row opened on this phone leaves 「완료」 here — after a reload too — and nothing is sent to the Mac.
 feed=await boot();
 await fx(value=>window.feedFixture.resolve(1,value),states());
 await page.waitForFunction(()=>document.querySelector('[data-session-id="finished-a"]')?.textContent?.includes('완료'));
 const sent=await count();
 assert.equal(await page.getByTestId('acks-mirror').innerText(),'{}',`${tag}: nothing acknowledged yet`);
 await feed.locator('[data-session-id="finished-a"]').click();
 assert.equal(await page.getByTestId('opened').innerText(),'finished-a');
 assert.equal(await count(),sent,`${tag}: the acknowledgment is never sent`);
 await page.waitForFunction(()=>document.querySelector('[data-session-id="finished-a"]')?.textContent?.includes('대기'));
 // The other surface of the page (the overview, mounted beside it) reads the same acknowledgment without remounting.
 assert.deepEqual(JSON.parse(await page.getByTestId('acks-mirror').innerText()),{'finished-a':1_000},`${tag}: one store for the page`);
 // Another tab of this phone acknowledges: the storage event reaches this page too.
 await fx(()=>{const raw=JSON.parse(localStorage.getItem('agentstoz.remoteWorkroomAck.v1')??'{}');raw['host-a']={...raw['host-a'],'asking-b':7};localStorage.setItem('agentstoz.remoteWorkroomAck.v1',JSON.stringify(raw));
  window.dispatchEvent(new StorageEvent('storage',{key:'agentstoz.remoteWorkroomAck.v1'}));});
 await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid="acks-mirror"]').textContent)['asking-b']===7);
 // A 「응답 필요」 row tells the Workroom to land on the answer keys.
 await feed.locator('[data-session-id="asking-b"]').click();
 assert.equal(await page.getByTestId('opened').innerText(),'asking-b:answer',`${tag}: the answer hint goes with a 응답 필요 row`);
 feed=await boot();
 await fx(value=>window.feedFixture.resolve(1,value),states());
 await page.waitForFunction(()=>document.querySelector('[data-session-id="finished-a"]')?.textContent?.includes('대기'));
 // A later turn is new again.
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===3);
 await fx(value=>window.feedFixture.resolve(2,value),states(2_000));
 await page.waitForFunction(()=>document.querySelector('[data-session-id="finished-a"]')?.textContent?.includes('완료'));
 // A finger on the list holds the order: a look that would move the aimed row waits until the finger lifts (and a moment).
 const order=()=>rows.evaluateAll(list=>list.map(r=>r.getAttribute('data-session-id')));
 const shownOrder=await order();
 const aimed=await feed.locator('[data-session-id="idle-a"]').boundingBox();
 await page.mouse.move(aimed.x+aimed.width/2,aimed.y+aimed.height/2);await page.mouse.down();
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===4);
 await fx(value=>window.feedFixture.resolve(3,value),{activity:[entry('finished-a','turn-finished',2_000),entry('asking-b','idle',1_500),entry('idle-a','needs-answer',3_000)]});
 await page.waitForFunction(()=>/응답 필요/.test(document.querySelector('[data-session-id="idle-a"]')?.textContent??''));
 assert.deepEqual(await order(),shownOrder,`${tag}: rows do not move under a finger`);
 await page.mouse.up();
 assert.deepEqual(await order(),shownOrder,`${tag}: nor right after it lifts`);
 await page.waitForFunction(()=>document.querySelector('.workspace-workroom-feed__row')?.getAttribute('data-session-id')==='idle-a',null,{timeout:3_000});
 // A failed look says so and keeps the last states, marked with when they were read.
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===5);
 await fx(()=>window.feedFixture.reject(4,'릴레이 응답 없음'));
 await feed.getByText(/작업 세션 상태를 확인하지 못했습니다/).waitFor();
 assert.match(await feed.innerText(),/확인한 상태입니다/,`${tag}: stale states are labeled`);
 assert.equal(await feed.locator('[data-session-id="asking-b"]').count(),1,`${tag}: last known rows kept`);
 // A Mac that predates `capabilities` refuses the probe: one plain list follows, and it never gets an activity request.
 await page.goto(server.url.toString());await page.getByTestId('remote-workroom-feed').waitFor();
 await fx(()=>window.feedFixture.setReady(true));await page.waitForFunction(()=>window.feedFixture.pending.length===1);
 await fx(()=>window.feedFixture.reject(0,'허용되지 않은 터미널 요청입니다.'));
 await page.waitForFunction(()=>window.feedFixture.pending.length===2);
 assert.deepEqual(await ops(),['list+cap','list'],`${tag}: legacy fallback`);
 await fx(value=>window.feedFixture.resolve(1,value),{sessions:[asking]});
 await page.getByRole('button',{name:/Project B · codex, 실행 중/}).waitFor();
 await fx(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===3);
 assert.deepEqual(await ops(),['list+cap','list','list'],`${tag}: an old Mac is polled with the list only`);
 assert.deepEqual(errors,[]);await context.close();console.log(`${tag}: activity passed`);
}
try{
 for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await engine.launch(),page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url.toString());
  const feed=page.getByTestId('remote-workroom-feed');await feed.waitFor();
  await feed.getByRole('button',{name:'Mac 화면 보기'}).click();assert.equal(await page.getByTestId('opened').innerText(),'screen-picker');
  await page.waitForFunction(()=>window.feedFixture?.activeTimers()===1);
  await page.evaluate(()=>window.feedFixture.tick());
  assert.equal(await page.evaluate(()=>window.feedFixture.pending.length),0,`${name}: no reads before projects ready`);
  await page.evaluate(()=>window.feedFixture.setReady(true));await page.waitForFunction(()=>window.feedFixture.pending.length===1);
  assert.equal(await page.evaluate(()=>window.feedFixture.pending[0].host),'host-a');
  await page.evaluate(()=>{window.feedFixture.setHost('host-b');window.feedFixture.setController('controller-b');});
  await page.waitForFunction(()=>window.feedFixture.pending.length===2);
  assert.equal(await page.evaluate(()=>window.feedFixture.pending[1].controller),'controller-b');
  await page.evaluate(data=>window.feedFixture.resolve(1,{sessions:[data.runningB,data.stopped]}),{runningB,stopped});
  await feed.getByRole('button',{name:/Project B · codex/}).waitFor();
  assert.equal(await feed.locator('.workspace-workroom-feed__row').count(),1,`${name}: running only`);
  await page.evaluate(data=>window.feedFixture.resolve(0,{sessions:[data]}),runningA);
  await page.waitForTimeout(50);
  assert.equal(await feed.getByText(/Project A · codex/).count(),0,`${name}: late host result`);
  await page.evaluate(()=>window.feedFixture.tick());await page.waitForFunction(()=>window.feedFixture.pending.length===3);
  await page.evaluate(()=>window.feedFixture.setController('controller-c'));await page.waitForFunction(()=>window.feedFixture.pending.length===4);
  await page.evaluate(data=>window.feedFixture.resolve(3,{sessions:[data]}),runningB);
  await feed.getByRole('button',{name:/Project B · codex/}).waitFor();
  await page.evaluate(data=>window.feedFixture.resolve(2,{sessions:[data]}),runningA);await page.waitForTimeout(50);
  assert.equal(await feed.getByText(/Project A · codex/).count(),0,`${name}: late controller result for same host`);
  await feed.getByRole('button',{name:/Project B · codex/}).click();assert.equal(await page.getByTestId('opened').innerText(),'running-b');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));window.feedFixture.tick();});
  assert.equal(await page.evaluate(()=>window.feedFixture.pending.length),4,`${name}: hidden tab no read`);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForFunction(()=>window.feedFixture.pending.length===5);await page.evaluate(data=>window.feedFixture.resolve(4,{sessions:[data]}),runningB);
  await feed.getByRole('button',{name:/Project B · codex/}).waitFor();
  await feed.getByRole('button',{name:'작업 세션 새로고침'}).click();await page.waitForFunction(()=>window.feedFixture.pending.length===6);
  await page.evaluate(()=>window.feedFixture.resolve(5,{}));
  await feed.getByText(/작업 세션을 확인하지 못했습니다/).waitFor();
  assert.equal(await feed.getByText('확인된 실행 중인 작업 세션이 없습니다.').count(),0,`${name}: malformed answer is not an empty list`);
  assert.equal(await feed.getByRole('button',{name:/Project B · codex/}).count(),1,`${name}: last known sessions retained on malformed response`);
  await page.evaluate(()=>window.feedFixture.setOnline(false));
  await feed.getByText(/연결이 끊겼습니다/).waitFor();assert.match(await feed.innerText(),/확인한 목록입니다/);
  assert.equal(await feed.getByRole('button',{name:/Project B · codex/}).isDisabled(),true);assert.equal(await feed.getByRole('button',{name:'작업 세션 새로고침'}).isDisabled(),true);
  const before=await page.evaluate(()=>window.feedFixture.pending.length);await page.evaluate(()=>window.feedFixture.tick());assert.equal(await page.evaluate(()=>window.feedFixture.pending.length),before,`${name}: offline no read`);
  await page.evaluate(()=>window.feedFixture.setShown(false));await page.waitForFunction(()=>window.feedFixture.activeTimers()===0);
  await page.evaluate(()=>window.feedFixture.tick());assert.equal(await page.evaluate(()=>window.feedFixture.pending.length),before,`${name}: unmounted no timer`);
  assert.equal(await page.evaluate(()=>window.feedFixture.pending.filter(p=>p.request.operation==='activity').length),0,`${name}: an old Mac gets no activity request`);
  assert.deepEqual(errors,[]);await page.close();
  for(const viewport of [{width:390,height:844},{width:926,height:428}])await activityCase(browser,name,viewport);
  await browser.close();console.log(`${name}: passed`);
 }
}finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
