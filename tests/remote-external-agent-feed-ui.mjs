import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const dir=await mkdtemp(join(tmpdir(),'remote-external-feed-'));
const build=await Bun.build({entrypoints:[join(import.meta.dir,'fixtures/remote-external-agent-feed.tsx')],outdir:dir,target:'browser'});
if(!build.success)throw Error('external feed fixture build failed');
const js=build.outputs.find(o=>o.kind==='entry-point'),css=build.outputs.find(o=>o.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const path=new URL(req.url).pathname;
 if(path==='/app.js')return new Response(Bun.file(js.path),{headers:{'content-type':'text/javascript'}});
 if(path==='/app.css')return new Response(Bun.file(css.path),{headers:{'content-type':'text/css'}});
 return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>',{headers:{'content-type':'text/html'}});
}});
const list=(agent)=>({kind:'workspace',action:'external-sessions.list',externalSessions:{rows:[{agent,surface:'desktop-app',presence:'recent',ageSeconds:120}],captureInstalled:true,codexCaptureAvailable:true}});
const REF='xs_'+'a'.repeat(32);
// Row 0 can be opened exactly; row 1 is a background agent (no window) and only offers the Viewer.
const targets=(agent)=>({kind:'workspace',action:'external-sessions.targets',externalTargets:{rows:[
 {agent,surface:'cmux',presence:'live',ageSeconds:120,ref:REF,unavailable:null},
 {agent,surface:'claude-bg-agent',presence:'recent',ageSeconds:60,ref:null,unavailable:'no-window'}],captureInstalled:true,codexCaptureAvailable:true}});
const focus=(externalFocus)=>({kind:'workspace',action:'external-sessions.focus',externalFocus});
try{for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch(),page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url.toString());
 const feed=page.getByTestId('remote-external-agent-feed'),select=feed.getByLabel('프로젝트'),read=feed.getByRole('button',{name:'최근 세션 확인'});
 const pending=()=>page.evaluate(()=>window.externalFeedFixture.pending.length);
 const waitPending=n=>page.waitForFunction(k=>window.externalFeedFixture.pending.length===k,n);
 const req=i=>page.evaluate(k=>window.externalFeedFixture.pending[k].request,i);
 const resolve=(i,data)=>page.evaluate(([k,d])=>window.externalFeedFixture.pending[k].resolve(d),[i,data]);
 const reject=(i,message)=>page.evaluate(([k,m])=>window.externalFeedFixture.pending[k].reject(Error(m)),[i,message]);
 const opened=async()=>Number(await page.getByTestId('opened').innerText());
 assert.equal(await read.isDisabled(),true);assert.equal(await select.isDisabled(),true);assert.equal(await pending(),0);
 await feed.getByText('전체 프로젝트 목록을 확인하고 있습니다.').waitFor();await page.evaluate(()=>window.externalFeedFixture.setReady(true));
 // A late answer for a project no longer selected is ignored.
 await select.selectOption('project-a');await read.click();await waitPending(1);
 assert.equal((await req(0)).targetId,'project-a');assert.equal((await req(0)).workspace.action,'external-sessions.targets');
 await select.selectOption('project-b');await read.click();await waitPending(2);
 await resolve(1,targets('codex'));await feed.getByText('Codex · cmux').waitFor();
 await resolve(0,targets('claude'));await page.waitForTimeout(40);
 assert.equal(await feed.getByText('Claude · cmux').count(),0,`${name}: late other-project result rejected`);
 // A row without a provable window says why and offers only the Viewer picker.
 await feed.getByText('전용 창이 없는 세션입니다.').waitFor();
 assert.equal(await feed.getByTestId('remote-external-row-1').getByRole('button',{name:'이 창 열기'}).count(),0);
 await feed.getByTestId('remote-external-row-1').getByRole('button',{name:'Mac 화면 보기'}).click();assert.equal(await opened(),1);
 // Open: the request names only the ref; the Viewer opens only after the Mac confirms the exact window.
 await feed.getByTestId('remote-external-open-0').click();await waitPending(3);
 const press=await req(2);assert.deepEqual(press.workspace,{action:'external-sessions.focus',sessionRef:REF});assert.equal(press.targetId,'project-b');
 assert.equal(await feed.getByTestId('remote-external-open-0').isDisabled(),true);assert.equal(await read.isDisabled(),true);
 assert.equal(await opened(),1,`${name}: no Viewer before the Mac answers`);
 // No answer: the outcome is unknown. Nothing is resent on its own; 「결과 다시 확인」 asks for the same requestId's receipt.
 await reject(2,'relay timeout');await feed.getByText(/창이 이미 열렸을 수 있습니다/).waitFor();await page.waitForTimeout(40);
 assert.equal(await pending(),3,`${name}: no automatic resend`);assert.equal(await opened(),1);
 await feed.getByRole('button',{name:'결과 다시 확인'}).click();await waitPending(4);
 assert.equal((await req(3)).requestId,press.requestId,`${name}: same receipt`);
 await resolve(3,focus({status:'focused',agent:'codex',surface:'cmux'}));
 await feed.getByText(/Mac에서 이 세션의 창을 앞으로 가져왔습니다/).waitFor();assert.equal(await opened(),2,`${name}: Viewer after the confirmed open`);
 // A new press is a new request; a refusal shows its specific reason and opens nothing.
 await feed.getByTestId('remote-external-open-0').click();await waitPending(5);
 assert.notEqual((await req(4)).requestId,press.requestId);
 await resolve(4,focus({status:'refused',code:'not-exact'}));
 await feed.getByText(/정확한 창을 확인할 수 없어 열지 않았습니다/).waitFor();assert.equal(await opened(),2);
 await feed.getByTestId('remote-external-open-0').click();await waitPending(6);
 await resolve(5,focus({status:'refused',code:'session-ended'}));await feed.getByText(/더 이상 관측되지 않습니다/).waitFor();assert.equal(await opened(),2);
 // List errors.
 await read.click();await waitPending(7);await reject(6,'not granted');
 await feed.getByText(/연결을 확인하고 다시 시도/).waitFor();assert.equal(await feed.getByText('Codex · cmux').count(),0);
 await read.click();await waitPending(8);await reject(7,'Mac의 워크룸 연결 권한 설정에서 이 프로젝트의 ‘외부 AI 세션 목록 보기’를 따로 허용하세요.');
 await feed.getByText(/목록 보기’를 따로 허용/).waitFor();
 // An older Mac refuses the openable list: the phone falls back to the plain list, with no 「이 창 열기」.
 await read.click();await waitPending(9);await reject(8,'지원하지 않는 모바일 작업입니다.');await waitPending(10);
 assert.equal((await req(9)).workspace.action,'external-sessions.list');await resolve(9,list('claude'));
 await feed.getByText('Claude · 데스크톱 앱').waitFor();assert.equal(await feed.getByRole('button',{name:'이 창 열기'}).count(),0);
 assert.equal(await feed.getByText(/정확한 창을 확인할 수 없어/).count(),0,`${name}: an older list says nothing about openability`);
 // …and an even older Mac that knows neither still says to update.
 await read.click();await waitPending(11);await reject(10,'지원하지 않는 모바일 작업입니다.');await waitPending(12);await reject(11,'지원하지 않는 모바일 작업입니다.');
 await feed.getByText(/Mac의 AgentsToZ를 업데이트/).waitFor();
 await page.evaluate(()=>window.externalFeedFixture.setOnline(false));assert.equal(await read.isDisabled(),true);
 // New phone: an exact focus can open the native bridge with this host's pinned fingerprint.
 await page.goto(server.url.toString()+'?viewer=1');await page.evaluate(()=>window.externalFeedFixture.setReady(true));
 await select.selectOption('project-a');await read.click();await waitPending(1);await resolve(0,targets('codex'));
 const open=feed.getByTestId('remote-external-open-0');
 await open.evaluate(button=>{button.click();button.click();});
 assert.equal(await pending(),2,`${name}: two taps before React renders send one focus request`);
 const confirmedFocus=(await req(1)).requestId;
 await resolve(1,focus({status:'focused',agent:'codex',surface:'cmux'}));await waitPending(3);
 assert.deepEqual((await req(2)).workspace,{action:'external-sessions.viewer',focusRequestId:confirmedFocus});
 assert.equal(await open.isDisabled(),true,`${name}: no new focus while the Viewer lookup is pending`);
 assert.equal(await page.getByTestId('viewer').textContent(),'');
 const fingerprint='a'.repeat(64);
 await resolve(2,{kind:'workspace',action:'external-sessions.viewer',screenFingerprint:fingerprint});
 await page.waitForFunction(value=>document.querySelector('[data-testid=viewer]')?.textContent===value,fingerprint);
 assert.equal(await opened(),0);
 // Missing proof or an older host falls back to the native picker without re-focusing the Mac.
 await feed.getByTestId('remote-external-open-0').click();await waitPending(4);
 await resolve(3,focus({status:'focused',agent:'codex',surface:'cmux'}));await waitPending(5);
 await reject(4,'지원하지 않는 모바일 작업입니다.');
 await page.waitForFunction(()=>document.querySelector('[data-testid=opened]')?.textContent==='1');assert.equal(await pending(),5);
 // Switching projects during a Viewer lookup discards that result and leaves the new open in flight.
 await open.click();await waitPending(6);
 await resolve(5,focus({status:'focused',agent:'codex',surface:'cmux'}));await waitPending(7);
 await select.selectOption('project-b');await read.click();await waitPending(8);await resolve(7,targets('codex'));
 await open.click();await waitPending(9);assert.equal((await req(8)).targetId,'project-b');
 await resolve(6,{kind:'workspace',action:'external-sessions.viewer',screenFingerprint:'b'.repeat(64)});
 assert.equal(await page.getByTestId('viewer').textContent(),fingerprint);
 assert.equal(await open.isDisabled(),true);
 await resolve(8,focus({status:'focused',agent:'codex',surface:'cmux'}));await waitPending(10);
 await resolve(9,{kind:'workspace',action:'external-sessions.viewer',screenFingerprint:'c'.repeat(64)});
 await page.waitForFunction(value=>document.querySelector('[data-testid=viewer]')?.textContent===value,'c'.repeat(64));
 assert.deepEqual(errors,[]);await browser.close();console.log(`${name}: passed`);
}}finally{server.stop(true);await rm(dir,{recursive:true,force:true});}
