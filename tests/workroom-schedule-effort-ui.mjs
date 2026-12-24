/** Real components, owned HTTP fixture and fresh Chromium/WebKit contexts. No app, AI, native grant or user profile. */
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
const origin=process.argv[2];if(!origin||new URL(origin).hostname!=='127.0.0.1'||new URL(origin).port==='3001')throw Error('Owned fixture origin required');
const moduleSource=async path=>{
 const response=await fetch(origin+path+'?import',{headers:{'Sec-Fetch-Dest':'script',Accept:'application/javascript'}});
 assert.equal(response.ok,true,`Vite failed to transform ${path}`);
 return response.text();
};
const [source,main]=await Promise.all([moduleSource('/src/WorkroomScheduleCard.tsx'),moduleSource('/src/main.tsx')]);
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert(react&&dom);
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owned schedule and effort fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};import '/src/index.css';
const{WorkroomScheduleCard}=await import('/src/WorkroomScheduleCard.tsx'),{DesktopEffortPanel}=await import('/src/DesktopEffortPanel.tsx'),{WorkspaceTools}=await import('/src/components/WorkspaceTools.tsx');
window.calls=[];window.failCreate=false;let schedules=[],runs=[],manualRequest=null;const kind=new URLSearchParams(location.search).get('kind');window.canRestore=kind!=='no-restore';
const recoveringManual=kind==='lost-run'||kind==='not-admitted-run';
const binding={sessionId:'session_fixture',targetId:'project_fixture',agent:'codex',model:'gpt-fixture',accountId:'host-default',identity:'a'.repeat(64),bypass:false};
if(recoveringManual||kind==='refresh')schedules=[{id:'schedule_lost_run',sessionId:binding.sessionId,binding,title:'같은 실행 확인',prompt:'현황을 확인해 주세요.',mode:'continue',state:'active',revision:1,consentRevision:1,runCount:0,maxRuns:4,nextAt:Date.now()+3600000,expiresAt:Date.now()+86400000,intervalMs:300000,reason:'다음 시각을 기다립니다.'}];
let heldRead=null;
window.holdNextList=()=>{heldRead=new Promise(resolve=>{window.releaseList=resolve;});};
window.reviseSchedule=()=>{const row=schedules[0];schedules=[{...row,title:'다른 기기에서 바꾼 이름',prompt:'다른 기기에서 바꾼 작업',revision:row.revision+1}];};
const request=async body=>{window.calls.push(body);
if(body.operation==='list'&&heldRead){const wait=heldRead;heldRead=null;window.listHeld=true;await wait;window.listHeld=false;}if(body.operation==='create'&&window.failCreate)throw Error('fixture create unavailable');if(body.operation==='create'&&!schedules.some(s=>s.id===body.id))schedules=[{...body,binding,...(body.autoRestore?{currentSessionId:'restored_fixture'}:{}),state:'active',revision:1,consentRevision:1,runCount:0,reason:'다음 시각을 기다립니다.'}];
if(body.operation==='edit'){if(schedules[0].revision!==body.expectedRevision)throw Error('stale edit');Object.assign(schedules[0],{title:body.title,prompt:body.prompt,revision:schedules[0].revision+1});}
if(body.operation==='remove'){if(schedules[0].revision!==body.expectedRevision||!body.confirmed)throw Error('stale removal');schedules=[];}
if(body.operation==='pause'){schedules[0].state='paused';schedules[0].revision++;}if(body.operation==='resume'){schedules[0].state='active';schedules[0].revision++;}
if(body.operation==='run-status')return{success:true,run:manualRequest?.id===body.id&&manualRequest.requestId===body.requestId&&binding.sessionId===body.sessionId?runs[0]:null};
if(body.operation==='run-now'){
if(kind==='not-admitted-run'&&!window.calls.some(c=>c.operation==='run-status'))throw Error('호스트에 도달하기 전에 연결이 끊겼습니다.');
manualRequest=body;runs=[{id:'run_fixture',scheduleId:schedules[0].id,sessionId:binding.sessionId,state:kind==='lost-run'?'completed':'unknown',startedAt:Date.now(),reason:'결과를 확인해야 합니다.'}];
schedules[0].revision++;if(kind==='lost-run')throw Error('첫 실행의 응답이 끊겼습니다.');schedules[0].state='needs-human';return{success:true,run:runs[0]};}
if(body.operation==='review'){runs[0].state='reviewed';runs[0].reason='사용자가 실제 결과를 확인했습니다. 이 실행은 다시 보내지 않습니다.';}return{success:true,enabled:kind!=='host-off',snapshot:kind==='no-session'?null:{binding:{...binding,sessionId:body.sessionId||binding.sessionId},ready:true,canStartNew:true,canRestore:window.canRestore,inputRevision:0,outputCursor:0},problem:kind==='no-session'?'워크룸 상태를 확인할 수 없습니다.':'',schedules:structuredClone(schedules),runs:structuredClone(runs)};};
let automatic={enabled:false,revision:0};const effort=async body=>{window.calls.push(body);if(body.operation==='effort-switch')automatic={enabled:body.enabled,revision:automatic.revision+1};return{success:true,automatic,connections:kind==='empty'?[]:[{id:'controller_fixture',label:'제어 워크룸',code:'fixture-code'}],policies:automatic.enabled&&kind!=='empty'?[{connectionId:'controller_fixture',enabled:true,bundleId:'com.anthropic.claudefordesktop',conversation:'이 프로젝트의 대화',last:{phase:'implementation',requested:'medium',state:'screen-observed'}}]:[]};};
function App(){const[show,setShow]=React.useState(false),[showCard,setShowCard]=React.useState(true),[session,setSession]=React.useState(binding.sessionId),opener=React.useRef(null);return React.createElement(React.Fragment,null,showCard&&React.createElement(WorkroomScheduleCard,{sessionId:session,visible:true,request,onClose:()=>setShowCard(false),onOpen:id=>window.calls.push({open:id})}),React.createElement('button',{id:'show-schedule',onClick:()=>setShowCard(value=>!value)},'예약 카드 열기 또는 닫기'),React.createElement('button',{id:'change-session',onClick:()=>setSession('another_fixture')},'테스트 세션 전환'),React.createElement(WorkspaceTools,{label:'도구 및 설정'},React.createElement('button',{id:'opener',ref:opener,onClick:()=>setShow(true)},'외부 앱 에포트')),show&&React.createElement(DesktopEffortPanel,{request:effort,onClose:()=>setShow(false),returnFocusTo:opener.current}));}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(App)));</script>`;
const evidence=process.env.SCHEDULE_EFFORT_UI_OUT??'/tmp/agentstoz-schedule-effort-ui-20261027';mkdirSync(evidence,{recursive:true});
for(const[name,engine]of[['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch({headless:true});
 try{for(const width of[1100,390]){
  const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin||url.pathname.startsWith('/api/'))return route.abort();return route.continue();});
  await page.route('**/__schedule_effort_fixture__*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
  await page.goto(origin+'/__schedule_effort_fixture__?kind=ready');
  const card=page.getByTestId('workroom-schedule-card');await page.getByRole('button',{name:'예약 만들기'}).click();
  const create=page.getByRole('button',{name:'예약 켜기',exact:true});assert.equal(await create.isEnabled(),false);
  await page.getByLabel('예약 이름',{exact:true}).fill('프로젝트 상태 확인');await page.getByLabel('예약할 작업',{exact:true}).fill('프로젝트 상태를 확인하고 한글로 보고해 줘.');
  await page.getByLabel('반복 간격', {exact:false}).fill('5');await page.getByLabel('최대 실행 횟수',{exact:true}).fill('3');
  const restore=page.getByRole('checkbox',{name:'종료된 이 대화의 자동 복원을 허용합니다.'}),allow=page.getByRole('checkbox',{name:'이 대상과 작업을 지정한 시각·횟수 안에서 실행하도록 허용합니다.'});
  assert.equal(await restore.isChecked(),false);await page.getByText('호스트를 다시 시작한 뒤 원래 대화를 증명할 수 없으면 예약이 중단될 수 있습니다.').waitFor();await allow.check();await restore.check();
  await page.evaluate(()=>{window.canRestore=false});await page.getByRole('button',{name:'새로 고침'}).click();await restore.waitFor({state:'detached'});
  await page.evaluate(()=>{window.canRestore=true});await page.getByRole('button',{name:'새로 고침'}).click();await restore.waitFor({state:'visible'});assert.equal(await restore.isChecked(),false);await restore.check();
  await page.evaluate(()=>{window.failCreate=true});await create.click();await page.waitForFunction(()=>window.calls.filter(c=>c.operation==='create').length===1);
  await page.getByLabel('실행 위치').selectOption('new-conversation');assert.equal(await restore.count(),0);await create.click();await page.waitForFunction(()=>window.calls.filter(c=>c.operation==='create').length===2);
  await page.getByLabel('실행 위치').selectOption('continue');assert.equal(await restore.isChecked(),false);await create.click();await page.waitForFunction(()=>window.calls.filter(c=>c.operation==='create').length===3);
  await restore.check();await page.locator('#change-session').click();await page.getByRole('button',{name:'예약 만들기'}).click();assert.equal(await restore.isChecked(),false);assert.equal(await allow.isChecked(),false);
  await allow.check();await restore.check();await page.evaluate(()=>{window.failCreate=false});await create.click();
  const summary=card.locator('details > summary');await summary.waitFor();await summary.click();await page.getByRole('button',{name:'대화 열기',exact:true}).click();assert.equal(await page.evaluate(()=>window.calls.find(c=>c.open)?.open),'restored_fixture');
  await page.getByRole('button',{name:'일시정지',exact:true}).click();await page.getByRole('button',{name:'확인 후 다시 켜기'}).click();
  await page.getByRole('button',{name:'지금 실행',exact:true}).click();await page.getByText('결과를 확인해야 합니다.',{exact:true}).waitFor();
  await card.getByRole('button',{name:'수정',exact:true}).click();
  await page.getByLabel('예약 이름',{exact:true}).fill('수정한 예약');await page.getByLabel('예약할 작업',{exact:true}).fill('새 작업 확인');
  const save=card.getByRole('button',{name:'수정 저장',exact:true});assert.equal(await save.isEnabled(),false);await allow.check();await save.click();
  await summary.filter({hasText:'수정한 예약'}).waitFor();
  await card.getByRole('button',{name:'예약 제거',exact:true}).click();await card.getByRole('button',{name:'취소',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.calls.some(c=>c.operation==='remove')),false);
  await card.getByRole('button',{name:'예약 제거',exact:true}).click();await card.getByRole('button',{name:'제거 확인',exact:true}).click();
  const archived=card.locator('details > summary').filter({hasText:'제거한 예약의 실행 기록'});await archived.click();
  assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='edit').length),1);assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='remove').length),1);
  const review=page.getByRole('button',{name:'결과 확인 완료',exact:true});assert.equal(await review.isEnabled(),false);await page.getByRole('checkbox',{name:'실제 작업 결과를 확인했습니다.',exact:false}).check();await review.click();
  await page.waitForFunction(()=>window.calls.some(c=>c.operation==='review'));assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='run-now').length),1);
  const attempts=await page.evaluate(()=>window.calls.filter(c=>c.operation==='create'));assert.equal(attempts.length,4);assert.equal(new Set(attempts.map(c=>c.id)).size,4);assert.equal(attempts[0].autoRestore,true);assert.equal('autoRestore'in attempts[1],false);assert.equal('autoRestore'in attempts[2],false);const created=attempts[3];assert.equal(created.consent,true);assert.equal(created.autoRestore,true);assert.equal(created.sessionId,'another_fixture');assert.equal(created.intervalMs,300000);assert.equal(created.mode,'continue');assert.equal(created.maxRuns,3);
  await page.screenshot({path:evidence+'/'+name+'-'+width+'-schedule.png',fullPage:true});assert.equal(await card.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
  await page.locator('.workspace-tools > summary').click();await page.locator('#opener').click();const dialog=page.getByRole('dialog');
  // 2026-11-06: one switch for every connected AI — no connection, app, conversation or consent box to fill.
  const toggle=page.getByRole('switch',{name:'앱 에포트 자동 조절',exact:true});await page.getByTestId('desktop-effort-line').getByText('꺼짐',{exact:true}).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'),'false');assert.equal(await dialog.getByRole('combobox').count(),0);assert.equal(await dialog.getByRole('checkbox').count(),0);
  await toggle.click();await page.getByTestId('desktop-effort-line').getByText('켜짐 · AI 연결 1개가 사용 중',{exact:true}).waitFor();
  await page.getByTestId('desktop-effort-last').getByText('최근: Claude · 구현 · 보통 · 화면에서 확인함',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.operation==='effort-switch')),[{operation:'effort-switch',enabled:true,expectedRevision:0}]);
  await toggle.click();await page.getByTestId('desktop-effort-line').getByText('꺼짐',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.operation==='effort-switch').map(c=>[c.enabled,c.expectedRevision])),[[true,0],[false,1]]);
  assert.equal(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);await page.screenshot({path:evidence+'/'+name+'-'+width+'-effort.png',fullPage:true});
  await dialog.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});assert.equal(await dialog.count(),1);await page.keyboard.press('Escape');assert.equal(await dialog.count(),0);assert.equal(await page.locator('#opener').evaluate(e=>e===document.activeElement),true,'the visible opener regains focus while the tools menu stays open');
  await page.locator('#opener').click();await page.getByTestId('desktop-effort-switch').waitFor();
  await page.locator('.workspace-tools').evaluate(e=>{e.open=false});
  await page.keyboard.press('Escape');assert.equal(await dialog.count(),0);assert.equal(await page.locator('.workspace-tools > summary').evaluate(e=>e===document.activeElement),true,'a closed disclosure returns focus to its visible summary');
  await page.goto(origin+'/__schedule_effort_fixture__?kind=no-restore');await page.getByRole('button',{name:'예약 만들기'}).click();assert.equal(await page.getByRole('checkbox',{name:'종료된 이 대화의 자동 복원을 허용합니다.'}).count(),0);
  await page.getByLabel('예약 이름',{exact:true}).fill('지원되지 않는 복원');await page.getByLabel('예약할 작업',{exact:true}).fill('현재 대화 상태 확인');await page.getByRole('checkbox',{name:'이 대상과 작업을 지정한 시각·횟수 안에서 실행하도록 허용합니다.'}).check();await page.getByRole('button',{name:'예약 켜기'}).click();await page.waitForFunction(()=>window.calls.some(c=>c.operation==='create'));assert.equal(await page.evaluate(()=>('autoRestore'in window.calls.find(c=>c.operation==='create'))),false);await page.getByTestId('workroom-schedule-card').locator('details > summary').click();await page.getByRole('button',{name:'대화 열기',exact:true}).click();assert.equal(await page.evaluate(()=>window.calls.find(c=>c.open)?.open),'session_fixture');
  await page.goto(origin+'/__schedule_effort_fixture__?kind=empty');await page.locator('.workspace-tools > summary').click();await page.locator('#opener').click();
  // No AI connected yet: the switch still works — it is one choice for whichever AI connects later.
  await page.getByTestId('desktop-effort-line').getByText('꺼짐',{exact:true}).waitFor();assert.equal(await page.getByTestId('desktop-effort-switch').isEnabled(),true);
  if(width===1100){
   const refresh=card.getByRole('button',{name:'새로 고침',exact:true});
   const waitText=card.getByRole('status').filter({hasText:'예약 목록을 확인한 뒤 요청을 처리합니다.'});
   for(const action of ['edit','remove']){
    for(const newer of [false,true]){
     await page.goto(origin+'/__schedule_effort_fixture__?kind=refresh');
     await card.locator('summary').click();
     const choose=card.getByRole('button',{name:action==='edit'?'수정':'예약 제거',exact:true});
     const commit=card.getByRole('button',{name:action==='edit'?'수정 저장':'제거 확인',exact:true});
     await choose.click();
     if(action==='edit'){
      await page.getByLabel('예약할 작업').fill('보존할 한글 초안');
      await allow.check();
     }
     await page.evaluate(()=>window.holdNextList());await refresh.click();
     await page.waitForFunction(()=>window.listHeld);
     await commit.click();
     await waitText.waitFor({timeout:3000});
     assert.equal(await commit.isDisabled(),true,'admitted request cannot be submitted twice');
     assert.equal(await page.evaluate(op=>window.calls.filter(c=>c.operation===op).length,action),0);
     await page.evaluate(changed=>{if(changed)window.reviseSchedule();window.releaseList();},newer);
     if(newer){
      await card.getByRole('status').filter({hasText:'예약이 변경되었습니다.'}).waitFor();
      assert.deepEqual(await page.evaluate(op=>window.calls.filter(c=>c.operation===op).map(c=>c.expectedRevision),action),[1]);
      await card.getByText('다른 기기에서 바꾼 작업',{exact:true}).waitFor();
      if(action==='edit'){
       assert.equal(await commit.isDisabled(),true);
       assert.equal(await page.getByLabel('예약할 작업').inputValue(),'보존할 한글 초안');
      }else assert.equal(await commit.count(),0);
      await choose.click();
      if(action==='edit'){
       assert.equal(await page.getByLabel('예약 이름',{exact:true}).inputValue(),'다른 기기에서 바꾼 이름');
       assert.equal(await page.getByLabel('예약할 작업').inputValue(),'보존할 한글 초안');
       assert.equal(await allow.isChecked(),false);
       await allow.check();
      }
      await commit.click();
     }
     if(action==='edit')await card.getByText('보존할 한글 초안',{exact:true}).waitFor();
     else await card.locator('summary').waitFor({state:'detached'});
     const attempts=await page.evaluate(op=>window.calls.filter(c=>c.operation===op),action);
     assert.deepEqual(attempts.map(c=>c.expectedRevision),newer?[1,2]:[1]);
     if(action==='edit'&&newer)assert.equal(attempts[1].title,'다른 기기에서 바꾼 이름');
    }
   }
   // Leaving the reviewed session while a write waits on the list cancels admission.
   await page.goto(origin+'/__schedule_effort_fixture__?kind=refresh');
   await card.locator('summary').click();
   await card.getByRole('button',{name:'예약 제거',exact:true}).click();
   await page.evaluate(()=>window.holdNextList());await refresh.click();
   await page.waitForFunction(()=>window.listHeld);
   await card.getByRole('button',{name:'제거 확인',exact:true}).click();await waitText.waitFor();
   await page.locator('#change-session').click();
   await page.waitForFunction(()=>window.calls.some(c=>c.operation==='list'&&c.sessionId==='another_fixture'));
   await page.evaluate(()=>window.releaseList());await page.waitForFunction(()=>window.listHeld===false);
   assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='remove').length),0);
   console.log(name+': refresh-time edits and removals use the reviewed revision, preserve the draft and cancel on session change');
   await page.goto(origin+'/__schedule_effort_fixture__?kind=lost-run');
   const original=card.locator('details > summary').filter({hasText:'같은 실행 확인'});
   await original.click();
   const runNow=card.getByRole('button',{name:'지금 실행',exact:true});
   await runNow.click();
   await card.getByText('첫 실행의 응답이 끊겼습니다.').waitFor();
   await page.locator('#show-schedule').click();
   await card.waitFor({state:'hidden'});
   await page.locator('#show-schedule').click();
   await original.click();
   const read=card.getByRole('button',{name:'같은 실행 결과 확인',exact:true});
   await read.waitFor({timeout:5000});
   assert.equal(await runNow.isDisabled(),true,'the same schedule cannot get a fresh manual ID before its original receipt is known');
   await page.evaluate(()=>window.holdNextList());await refresh.click();
   await page.waitForFunction(()=>window.listHeld);
   await read.click();await waitText.waitFor();
   assert.equal(await page.evaluate(()=>window.calls.filter(c=>c.operation==='run-status').length),0);
   await page.evaluate(()=>window.releaseList());
   await card.getByText('원래 실행 기록 · 응답 완료',{exact:true}).waitFor();
   const requests=await page.evaluate(()=>window.calls.filter(c=>c.operation==='run-now'||c.operation==='run-status'));
   assert.deepEqual(requests.map(c=>c.operation),['run-now','run-status']);
   assert.equal(requests[1].requestId,requests[0].requestId);
   assert.equal(requests[1].id,requests[0].id);
   console.log(name+': lost Run Now receipt survives reopening; no second execution');
   await page.goto(origin+'/__schedule_effort_fixture__?kind=not-admitted-run');
   await original.click();
   await runNow.click();
   await card.getByText('호스트에 도달하기 전에 연결이 끊겼습니다.').waitFor();
   const retry=card.getByRole('button',{name:'같은 실행 다시 요청',exact:true});
   assert.equal(await retry.count(),0,'the user must check the receipt before retrying');
   await read.click();
   await retry.click();
   await card.getByText('결과를 확인해야 합니다.',{exact:true}).waitFor();
   const retryRequests=await page.evaluate(()=>window.calls.filter(c=>c.operation==='run-now'||c.operation==='run-status'));
   assert.deepEqual(retryRequests.map(c=>c.operation),['run-now','run-status','run-now']);
   assert.deepEqual(retryRequests[2],retryRequests[0]);
   console.log(name+': verified missing receipt permits only an explicit retry of the original request');
  }
  // Q7 (2026-12-12): a disabled 「예약 만들기」 looks disabled and says why; 「예약 켜기」 says what is missing; the card has its own 닫기.
  for(const [kind,reason] of [['host-off','예약은 설치된 AgentsToZ 실행 호스트에서만 만들 수 있습니다.'],['no-session','이 세션의 상태를 확인하지 못해 예약을 만들 수 없습니다.']]){
   await page.goto(origin+'/__schedule_effort_fixture__?kind='+kind);
   const make=page.getByRole('button',{name:'예약 만들기'}),why=page.getByTestId('workroom-schedule-create-blocked');
   await why.filter({hasText:reason}).waitFor();
   assert.equal(await make.isDisabled(),true);
   assert.ok(Number(await make.evaluate(e=>getComputedStyle(e).opacity))<0.75,`${kind}: a disabled button looks disabled`);
   assert.equal(await make.evaluate(e=>document.getElementById(e.getAttribute('aria-describedby')??'')?.textContent),reason,`${kind}: the button points at its reason`);
   await page.screenshot({path:evidence+'/'+name+'-'+width+'-schedule-'+kind+'.png'});
  }
  await page.goto(origin+'/__schedule_effort_fixture__?kind=ready');await page.getByRole('button',{name:'예약 만들기'}).click();
  assert.equal(await page.getByTestId('workroom-schedule-create-blocked').count(),0,'nothing to explain once the list says the card can create');
  assert.equal((await page.getByTestId('workroom-schedule-submit-blocked').textContent()).trim(),'위 허용에 체크하면 켤 수 있습니다.');
  await page.screenshot({path:evidence+'/'+name+'-'+width+'-schedule-submit-reason.png'});
  await page.getByRole('checkbox',{name:'이 대상과 작업을 지정한 시각·횟수 안에서 실행하도록 허용합니다.'}).check();
  assert.equal(await page.getByTestId('workroom-schedule-submit-blocked').count(),0);
  await page.getByTestId('workroom-schedule-close').click();assert.equal(await page.getByTestId('workroom-schedule-card').count(),0,'닫기 folds the card away');
  assert.deepEqual(errors,[]);await page.close();console.log(name+' '+width+': schedule/consent/pause/review/phase-automation-switch/on-off/no-connection/IME/focus PASS');
 }}finally{await browser.close();}
}
