// 「에이전트」 (src/RemoteAgentsList.tsx) with the Workroom states of terminal-activity-v1 laid over its rows (2026-11-30), in
// Chromium and WebKit at 390×844 and 926×428, against a scripted Mac (tests/fixtures/remote-agents-activity.tsx):
//   - a Mac with the feature: the Workroom rows read the feed's labels (응답 필요 · 완료 · …), 활동 중 is ordered 응답 필요 first,
//     a finished turn the Mac lists as idle reads 완료 in 활동 중, and the accessible name carries the state;
//   - seeing a finished Workroom on this phone acknowledges it here only: it reads 대기 under 대기 중 (nothing is sent);
//   - a 「응답 필요」 Workroom opened from the list asks the Workroom to land on the answer keys (`answer: true`);
//   - the poll budget: one request at a time, none sooner than 5 s while hot, none in 7 s once nothing is hot;
//   - a failed look keeps the states and says so;
//   - a Mac without the feature, and one that predates `capabilities`, get 0 activity requests and read as before.
// Run: bun tests/remote-agents-activity-ui.mjs
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const dir=await mkdtemp(join(tmpdir(),'remote-agents-activity-'));
const build=await Bun.build({entrypoints:[join(import.meta.dir,'fixtures/remote-agents-activity.tsx')],outdir:dir,target:'browser'});
if(!build.success)throw Error('fixture build failed: '+build.logs.join('\n'));
const js=build.outputs.find(o=>o.kind==='entry-point'),css=build.outputs.find(o=>o.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const path=new URL(req.url).pathname;
 if(path==='/app.js')return new Response(Bun.file(js.path),{headers:{'content-type':'text/javascript'}});
 if(path==='/app.css')return new Response(Bun.file(css.path),{headers:{'content-type':'text/css'}});
 return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script>',{headers:{'content-type':'text/html'}});
}});
const WR1='55555555-5555-4555-8555-555555555501',WR2='55555555-5555-4555-8555-555555555502',WR3='55555555-5555-4555-8555-555555555503',EXT='ag_'+'a'.repeat(32);
const sizes=(process.env.AGENTS_ACTIVITY_SIZES||'390x844,926x428').split(',').map(s=>{const [width,height]=s.split('x').map(Number);return {width,height};});
const results=[];
try{for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch();
 try{for(const size of sizes){
  const where=`${name} ${size.width}x${size.height}`;
  const open=async(search)=>{
   const page=await browser.newPage({viewport:size}),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(`http://127.0.0.1:${server.port}/?${search}`);
   await page.getByTestId('remote-agents-list').waitFor();
   return {page,errors,state:()=>page.evaluate(()=>{const s=window.agentsActivity.state;return {ops:[...s.ops],times:[...s.times],maxInFlight:s.maxInFlight};})};
  };
  const activeOrder=page=>page.evaluate(()=>[...document.querySelectorAll('[data-testid="remote-agents-active"] .workspace-agents__row')].map(b=>b.getAttribute('data-testid').slice('remote-agent-'.length)));
  const idleRefs=page=>page.evaluate(()=>[...document.querySelectorAll('.workspace-agents__group:not([data-testid="remote-agents-active"]) .workspace-agents__row')].map(b=>b.getAttribute('data-testid').slice('remote-agent-'.length)));

  // 1. A Mac with the feature: labels, order, accessible name, acknowledgment on this phone only.
  {const {page,errors,state}=await open('mac=activity');
   await page.getByTestId(`remote-agent-activity-${WR2}`).waitFor({timeout:8000});
   assert.deepEqual(await activeOrder(page),[WR1,EXT,WR2],`${where}: 활동 중 is 응답 필요 → 작업 중 → 완료`);
   assert.equal(await page.getByTestId(`remote-agent-activity-${WR1}`).innerText(),'응답 필요');
   assert.equal(await page.getByTestId(`remote-agent-activity-${WR2}`).innerText(),'완료');
   assert.match(await page.getByTestId(`remote-agent-${WR1}`).getAttribute('aria-label'),/응답 필요/,'the accessible name carries the state');
   assert.match(await page.getByTestId(`remote-agent-${WR2}`).getAttribute('aria-label'),/완료/);
   assert.deepEqual(await idleRefs(page),[WR3],'a Workroom the Mac lists idle and the snapshot says idle stays in 대기 중');
   // Another app's agent keeps the Mac's own label.
   assert.match(await page.getByTestId(`remote-agent-${EXT}`).getAttribute('aria-label'),/최근 활동/);
   // The row's state chip stays on one line inside the row.
   const chip=await page.getByTestId(`remote-agent-activity-${WR2}`).boundingBox(),rowBox=await page.getByTestId(`remote-agent-${WR2}`).boundingBox();
   assert.ok(chip.x>=rowBox.x&&chip.x+chip.width<=rowBox.x+rowBox.width+0.5,`${where}: the state chip leaves its row`);
   // Seeing the finished Workroom's screen acknowledges it on this phone.
   await page.getByTestId(`remote-agent-more-${WR2}`).click();
   await page.getByTestId(`remote-agent-menu-${WR2}`).getByRole('button',{name:'화면 미리보기'}).click();
   await page.getByTestId('remote-agent-screen').waitFor();
   await page.getByTestId('remote-agent-screen-back').click();
   await page.getByTestId('remote-agent-screen').waitFor({state:'detached'});
   await page.waitForFunction(id=>!document.querySelector(`[data-testid="remote-agent-activity-${id}"]`),WR2,{timeout:8000});
   assert.deepEqual(await idleRefs(page),[WR2,WR3],`${where}: an acknowledged finished turn reads 대기 under 대기 중`);
   assert.match(await page.getByTestId(`remote-agent-${WR2}`).getAttribute('aria-label'),/대기/);
   const stored=await page.evaluate(()=>localStorage.getItem('agentstoz.remoteWorkroomAck.v1'));
   assert.match(stored??'',new RegExp(WR2),'the acknowledgment is kept on this phone');
   const ops=(await state()).ops;
   assert.ok(!ops.includes('seen'),'nothing was sent as seen');
   assert.equal(ops.filter(op=>op==='list:capabilities').length,1,'the feature is asked once');
   assert.deepEqual(errors,[]);await page.close();}

  // 2. The primary tap on an 응답 필요 row lands directly on the answer keys, even on a Mac that offers previews.
  {const {page,errors}=await open('mac=activity');
   await page.getByTestId(`remote-agent-activity-${WR1}`).waitFor({timeout:8000});
   await page.getByTestId(`remote-agent-${WR1}`).click();
   await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid="opened"]').textContent).length>0,null,{timeout:8000});
   const entry=JSON.parse(JSON.parse(await page.getByTestId('opened').innerText())[0]);
   assert.equal(entry.sessionId,WR1);assert.equal(entry.answer,true,`${where}: a 응답 필요 row opens on the answer keys`);
   assert.equal(await page.getByTestId('remote-agent-screen').count(),0);
   assert.deepEqual(errors,[]);await page.close();}

  // 3. The budget: hot → about every 5 s, never two at once; cold → nothing in 7 s. A failed look keeps the states and says so.
  if(size===sizes[0]){const {page,errors,state}=await open('mac=activity');
   await page.getByTestId(`remote-agent-activity-${WR1}`).waitFor({timeout:8000});
   await page.waitForTimeout(11_500);
   let s=await state();
   assert.ok(s.times.length>=3&&s.times.length<=4,`${where}: hot looks in ~11.5 s: ${s.times.length}`);
   for(let i=1;i<s.times.length;i++)assert.ok(s.times[i]-s.times[i-1]>=4_700,`${where}: looks ${s.times[i]-s.times[i-1]} ms apart`);
   assert.equal(s.maxInFlight,1,'one look at a time');
   // Nothing hot any more (the question was answered, the turn acknowledged elsewhere): back to the idle pace.
   await page.evaluate(()=>{window.agentsActivity.state.activity=[];});
   await page.waitForTimeout(5_500);
   const cold=(await state()).times.length;
   await page.waitForTimeout(7_000);
   assert.equal((await state()).times.length,cold,`${where}: a look within 7 s while nothing is hot`);
   // A held look is never doubled.
   await page.evaluate(()=>{const st=window.agentsActivity.state;st.activity=[{sessionId:'55555555-5555-4555-8555-555555555501',state:'needs-answer',since:3000,exact:true}];});
   await page.evaluate(()=>{window.agentsActivity.state.holdActivity=true;});
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await page.waitForTimeout(6_000);
   s=await state();assert.equal(s.maxInFlight,1,'a held look is never doubled');
   // The held look fails: the list keeps the last states and says it could not check.
   await page.evaluate(()=>{const st=window.agentsActivity.state;st.failActivity=true;st.holdActivity=false;st.held.splice(0).forEach(r=>r());});
   await page.getByTestId('remote-agents-activity-stale').waitFor({timeout:40_000});
   assert.match(await page.getByTestId('remote-agents-activity-stale').innerText(),/워크룸 상태를 확인하지 못했습니다\..*확인한 상태입니다/);
   assert.ok(await page.getByTestId(`remote-agent-activity-${WR1}`).isVisible(),'the last states stay');
   assert.deepEqual(errors,[]);await page.close();}

  // 5. (2026-12-07) The count line under 「활동 중」, and 「안 읽음만」: only 응답 필요 · 완료 · 응답 멈춤, 대기 중 hidden, the hidden
  //    rows counted, remembered on this phone, 「모두 보기」 turns it off; nothing is acknowledged or sent by it.
  {const {page,errors,state}=await open('mac=activity');
   await page.getByTestId(`remote-agent-activity-${WR2}`).waitFor({timeout:8000});
   assert.equal(await page.getByTestId('remote-agents-counts').innerText(),'응답 필요 1 · 작업 중 1 · 완료 1',`${where}: the count line`);
   const toggle=page.getByTestId('remote-agents-unread-only');
   assert.equal(await toggle.getAttribute('aria-pressed'),'false','안 읽음만 is off by default');
   assert.equal(await toggle.getAttribute('title'),'이 휴대폰에서 아직 열지 않은 응답 필요·완료·응답 멈춤만 봅니다');
   const box=await toggle.boundingBox();assert.ok(box.height>=43.5,`${where}: 안 읽음만 is ${box.height}px tall`);
   await toggle.click();
   assert.equal(await toggle.getAttribute('aria-pressed'),'true');
   assert.deepEqual(await activeOrder(page),[WR1,WR2],`${where}: only unread rows, in the list's order`);
   assert.deepEqual(await idleRefs(page),[],`${where}: 대기 중 is hidden`);
   assert.match(await page.getByTestId('remote-agents-unread-note').innerText(),/^안 읽은 것만 보는 중 · 나머지 2개 숨김\s*모두 보기$/);
   assert.equal(await page.getByTestId('remote-agents-counts').innerText(),'응답 필요 1 · 완료 1','the count line is of the rows shown');
   const wide=await page.evaluate(()=>document.documentElement.scrollWidth);assert.ok(wide<=size.width,`${where}: page ${wide}px wide`);
   // Remembered on this phone: a reload keeps it.
   await page.reload();await page.getByTestId(`remote-agent-activity-${WR2}`).waitFor({timeout:8000});
   assert.equal(await toggle.getAttribute('aria-pressed'),'true');assert.deepEqual(await activeOrder(page),[WR1,WR2]);
   // Nothing waits any more: the empty line.
   await page.evaluate(()=>{window.agentsActivity.state.activity=[];});
   await page.getByTestId('remote-agents-unread-empty').waitFor({timeout:12_000});
   assert.equal(await page.getByTestId('remote-agents-unread-empty').innerText(),'확인할 응답·완료가 없습니다.');
   await page.getByTestId('remote-agents-unread-all').click();
   assert.equal(await toggle.getAttribute('aria-pressed'),'false');
   assert.equal(await page.getByTestId('remote-agents-unread-note').count(),0);
   assert.ok((await activeOrder(page)).length>0,'모두 보기 brings the rows back');
   const ops=(await state()).ops;assert.ok(!ops.includes('seen'),'the filter sent nothing as seen');
   assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz.remoteWorkroomAck.v1')),null,'the filter acknowledged nothing');
   assert.deepEqual(errors,[]);await page.close();}

  // 4. Older Macs read exactly as before and get no activity request.
  for(const kind of ['plain','legacy']){const {page,errors,state}=await open(`mac=${kind}`);
   await page.getByTestId(`remote-agent-${WR1}`).waitFor({timeout:8000});
   await page.waitForTimeout(1_500);
   const s=await state();
   assert.ok(!s.ops.includes('activity'),`${where} ${kind}: an activity request reached a Mac without the feature`);
   assert.equal(await page.locator('[data-testid^="remote-agent-activity-"]').count(),0,`${where} ${kind}: a state chip without the feature`);
   assert.deepEqual(await activeOrder(page),[EXT,WR1],`${where} ${kind}: the Mac's own grouping`);
   assert.match(await page.getByTestId(`remote-agent-${WR1}`).getAttribute('aria-label'),/작업 중/);
   assert.deepEqual(await idleRefs(page),[WR2,WR3]);
   assert.deepEqual(errors,[]);await page.close();}
  results.push(`${where}: ok`);console.log(`${where}: ok`);
 }}finally{await browser.close();}
}}finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
console.log(results.join('\n'));
