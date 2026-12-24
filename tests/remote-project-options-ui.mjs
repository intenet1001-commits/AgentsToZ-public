// 기록 › 내가 한 말 offers the remembered project list at once and follows the Mac's own list when it arrives
// (QA 2026-11-10, M2). Isolated fixture: no dev server, no 3001, no Mac. Run: bun tests/remote-project-options-ui.mjs
import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {RECORD_PROJECTS_FROM_CACHE} from '../src/remoteProjectOptionsCache.ts';
const built=await Bun.build({entrypoints:['tests/fixtures/mobile-workspace/records-cache.tsx'],target:'browser',format:'esm',minify:true,define:{'process.env.NODE_ENV':'"production"'}});
if(!built.success)throw new Error(built.logs.join('\n'));
const js=await built.outputs[0].text();
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:r=>new URL(r.url).pathname==='/panel.js'?new Response(js,{headers:{'Content-Type':'text/javascript'}}):new Response('<div id="root"></div><script type="module" src="/panel.js"></script>',{headers:{'Content-Type':'text/html'}})});
try{for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch();try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.port}`);
  const picker=page.getByLabel('발언 프로젝트');
  // Before the Mac answers: the remembered projects, and the note saying so.
  assert.deepEqual(await picker.locator('option').allTextContents(),['프로젝트 선택','검증 프로젝트','지워진 프로젝트']);
  await page.getByText(RECORD_PROJECTS_FROM_CACHE,{exact:true}).waitFor();
  await picker.selectOption('old_main');
  await page.getByRole('button',{name:'검색·새로고침'}).click();
  await page.waitForFunction(()=>window.requests.length===1);
  assert.equal(await page.evaluate(()=>window.requests[0].targetId),'old_main');
  // The Mac's list arrives with new ids: the choice follows the name, and the note goes away.
  await page.evaluate(()=>window.arrive([{controlId:'new_main',name:'검증 프로젝트'},{controlId:'new_other',name:'다른 프로젝트'}]));
  await page.waitForFunction(()=>document.querySelector('select')?.value==='new_main');
  assert.equal(await page.getByTestId('mobile-workspace-projects-note').count(),0);
  assert.deepEqual(await picker.locator('option').allTextContents(),['프로젝트 선택','검증 프로젝트','다른 프로젝트']);
  await page.getByRole('button',{name:'검색·새로고침'}).click();
  await page.waitForFunction(()=>window.requests.length===2);
  assert.equal(await page.evaluate(()=>window.requests[1].targetId),'new_main');
  // A project the Mac no longer lists does not stay chosen.
  await page.reload();
  await picker.selectOption('old_gone');
  await page.evaluate(()=>window.arrive([{controlId:'new_main',name:'검증 프로젝트'}]));
  await page.waitForFunction(()=>document.querySelector('select')?.value==='');
  assert.equal(await page.getByRole('button',{name:'검색·새로고침'}).isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log(`${name}: remembered list at once / choice follows the name / gone project cleared PASS`);
 }finally{await browser.close()}
}}finally{server.stop(true)}
