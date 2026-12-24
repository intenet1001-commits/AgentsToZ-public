/**
 * 「자동화 · 이 Mac」 (src/AutomationsPanel.tsx): the real component on an owned Vite origin with synthetic requesters.
 * No app, API server, AI, schedule store or user profile. Chromium and WebKit at 1100 and 390 px.
 * Usage: bun tests/automations-panel.e2e.mjs http://127.0.0.1:<owned vite port>
 */
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
const origin=process.argv[2];
// 5173 is allowed: the umbrella runners own a Vite server started with port:0, which Vite turns into 5173 (vite.config.ts).
// 9000 stays refused — that is the person's fixed dev server.
if(!origin||new URL(origin).hostname!=='127.0.0.1'||['3001','9000'].includes(new URL(origin).port))throw Error('Owned fixture origin required');
const moduleSource=async path=>{
  const response=await fetch(origin+path+'?import',{headers:{'Sec-Fetch-Dest':'script',Accept:'application/javascript'}});
  assert.equal(response.ok,true,`Vite failed to transform ${path}`);
  return response.text();
};
const [source,main]=await Promise.all([moduleSource('/src/AutomationsPanel.tsx'),moduleSource('/src/main.tsx')]);
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert(react&&dom,'React dependency URLs');

const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owned automations fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};import '/src/index.css';
const {AutomationsPanel}=await import('/src/AutomationsPanel.tsx');
const kind=new URLSearchParams(location.search).get('kind');
const now=Date.now(),H=3600000;
const base={agent:null,everyMinutes:60,nextAt:null,retryAt:null,expiresAt:now+20*24*H,runs:0,maxRuns:20,lastRun:null,reason:'',sessionId:null,sessionLive:false,
  autoRestore:false,targetId:null,targetLabel:null,botId:null,botLabel:null,unknownRuns:0};
const ws=(id,extra)=>({...base,kind:'workroom',id,revision:1,agent:'codex',sessionId:'session_'+id,sessionLive:true,targetId:'target_one',targetLabel:'포트관리기',...extra});
let rows=kind==='empty'?[]:[
  ws('live_one',{title:'정기 검사',state:'active',nextAt:now+H,runs:2,lastRun:{id:'run_last',state:'completed',startedAt:now-H,updatedAt:now-H,reason:'응답 완료',reviewable:false},reason:'사용자가 지정한 실행 시각을 기다립니다.'}),
  ws('gone_one',{title:'끝난 세션 예약',state:'active',nextAt:now+2*H,sessionLive:false,sessionId:'session_gone',reason:'사용자가 지정한 실행 시각을 기다립니다.'}),
  ws('paused_one',{title:'일시정지 예약',state:'paused',reason:'다음 실행을 일시정지했습니다.'}),
  ws('stopped_one',{title:'끝난 예약',state:'stopped',reason:'예약을 종료했습니다.'}),
  {...base,kind:'bot',id:'routine-morning-1',revision:4,title:'아침 정리',state:'active',everyMinutes:1440,nextAt:now+5*H,botId:'bot_'+'a'.repeat(24),botLabel:'아침 봇',reason:'정한 때를 기다립니다.'},
  {...base,kind:'hall',id:'hall',revision:0,title:'전체방 정기 업무보고',state:'active',everyMinutes:360,nextAt:now+3*H,expiresAt:null,maxRuns:null,lastRun:{id:'report-last',state:'unknown',startedAt:now-H,updatedAt:now,reviewable:false,reason:''},reason:'다른 Mac 1/2 응답 · 수집 종료 · 마지막 집계 · 아젠투지 대화 › 전체방'},
];
window.calls=[];window.confirms=[];window.confirmAnswer=true;window.listCount=0;window.failList=kind==='error';
window.conflictNext=false;window.loseRunNow=true;
const find=id=>rows.find(r=>r.id===id);
const requesters={
  list:async()=>{window.listCount++;if(window.failList)throw Error('fixture list unavailable');
    return {automations:structuredClone(rows),unread:kind==='partial'?['bot']:[],problems:kind==='empty'?[]:[{source:'bot',message:'봇 루틴 파일을 읽지 못했습니다.',since:now-2*H,lastAt:now,count:480}],hostEnabled:true,now:Date.now()};},
  runs:async(k,id)=>{window.calls.push({runs:id});return id==='live_one'?[{id:'run_unknown',state:'unknown',startedAt:now-2*H,updatedAt:now-2*H,reason:'원래 전송의 결과를 확인해야 합니다.',reviewable:true}]:[];},
  schedule:async body=>{window.calls.push(body);
    if(window.conflictNext){window.conflictNext=false;find(body.id).revision++;throw Error('예약이 변경되었습니다. 다시 확인하세요.');}
    const row=body.id?find(body.id):null;
    if(body.operation==='pause'){assert(row.revision===body.expectedRevision);row.state='paused';row.revision++;return {success:true};}
    if(body.operation==='resume'){row.state='active';row.revision++;return {success:true};}
    if(body.operation==='stop'){row.state='stopped';row.revision++;return {success:true};}
    if(body.operation==='remove'){rows=rows.filter(r=>r.id!==body.id);return {success:true};}
    if(body.operation==='run-now'){if(window.loseRunNow)throw Error('응답을 받지 못했습니다.');return {success:true,run:{id:'run_new',scheduleId:body.id,state:'submitted'}};}
    if(body.operation==='run-status')return {success:true,run:null};
    if(body.operation==='review')return {success:true};
    throw Error('unexpected '+body.operation);},
  bot:async input=>{window.calls.push({bot:input});const row=find(input.id);if(input.change==='pause'){row.state='paused';row.revision++;}return {};},
};
function assert(v){if(!v)throw Error('fixture assertion');}
const confirm=async message=>{window.confirms.push(message);return window.confirmAnswer;};
function App(){const [open,setOpen]=React.useState(true);
  return open?React.createElement(AutomationsPanel,{requesters,confirm,onClose:()=>{window.calls.push({closed:true});setOpen(false);},
    onEditWorkroom:target=>window.calls.push({edit:target}),onEditBot:botId=>window.calls.push({editBot:botId})}):null;}
let mount=document.getElementById('root');
if(kind==='in-dialog'){
  // A session's 예약 관리 card opens the panel inside that session's modal <dialog>, portalled into [data-workroom-local-escape]
  // (src/App.tsx); this cancel handler is WorkroomSessionDirectory's own.
  const session=document.createElement('dialog');session.id='session-dialog';session.setAttribute('aria-label','세션 대화 창');
  session.innerHTML='<p>세션</p><div id="dialog-root" data-workroom-local-escape=""></div>';document.body.append(session);
  window.sessionClosed=0;
  session.addEventListener('cancel',event=>{if(event.target!==event.currentTarget)return;event.preventDefault();
    if(document.activeElement&&document.activeElement.closest('[data-workroom-local-escape]'))return;window.sessionClosed++;session.close();});
  session.showModal();mount=session.querySelector('#dialog-root');
}
ReactDOM.createRoot(mount).render(React.createElement(App));</script>`;

const evidence=process.env.AUTOMATIONS_PANEL_OUT??'/tmp/agentstoz-automations-panel-20261206';mkdirSync(evidence,{recursive:true});
const calls=page=>page.evaluate(()=>window.calls);
const ops=async(page,operation)=>(await calls(page)).filter(c=>c.operation===operation);
async function open(page,kind='ready'){
  await page.goto(origin+'/__automations_fixture__?kind='+kind);
  await page.getByRole('dialog',{name:'자동화 · 이 Mac'}).waitFor();
}
const rowOf=(page,title)=>page.getByTestId('automation-row').filter({has:page.getByText(title,{exact:true})});

for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await engine.launch({headless:true});
  try{for(const width of [1100,390]){
    const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin||url.pathname.startsWith('/api/'))return route.abort();return route.continue();});
    await page.route('**/__automations_fixture__*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
    await open(page);
    const dialog=page.getByRole('dialog',{name:'자동화 · 이 Mac'});
    assert.equal(await dialog.getAttribute('aria-modal'),'true');
    // Every kind in one list, the stopped step on top, and the row's own reason.
    await page.getByTestId('automation-problem').getByText('아젠투지봇 루틴 자동 실행이',{exact:false}).waitFor();
    assert.equal(await page.getByTestId('automation-row').count(),6);
    await rowOf(page,'전체방 정기 업무보고').getByText('선임 자리',{exact:false}).first().waitFor();
    const hall=rowOf(page,'전체방 정기 업무보고');
    await hall.getByText('일부 응답',{exact:false}).waitFor();
    await hall.getByText('다른 Mac 1/2 응답',{exact:false}).waitFor();
    assert.equal(await hall.getByRole('button').count(),0);
    const gone=rowOf(page,'끝난 세션 예약');
    await gone.getByTestId('automation-why').getByText('연결된 세션이 끝나 다음 실행 때 멈춥니다',{exact:false}).waitFor();
    // An ended session: 편집 and 지금 실행 are off, with the reason on the row.
    assert.equal(await gone.getByTestId('automation-edit').isDisabled(),true);
    assert.equal(await gone.getByTestId('automation-run-now').isDisabled(),true);
    await gone.getByTestId('automation-disabled-reason').getByText('연결된 세션이 끝났습니다 — 세션을 다시 연 뒤 편집하세요').waitFor();
    // 편집 of a live one hands the bound session to the App.
    await rowOf(page,'정기 검사').getByTestId('automation-edit').click();
    assert.deepEqual((await calls(page)).find(c=>c.edit)?.edit,{sessionId:'session_live_one',targetId:'target_one',scheduleId:'live_one'});

    // Pause: immediate, with the revision the row showed; the list is read again.
    const listsBefore=await page.evaluate(()=>window.listCount);
    await rowOf(page,'정기 검사').getByTestId('automation-pause').click();
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid="automation-row"]')].some(r=>r.querySelector('p')?.textContent==='정기 검사'&&r.dataset.state==='paused'));
    assert.deepEqual((await ops(page,'pause')).map(c=>c.expectedRevision),[1]);
    assert.ok(await page.evaluate(()=>window.listCount)>listsBefore);
    assert.equal((await page.evaluate(()=>window.confirms)).length,0);

    // Resume asks first: declined sends nothing, accepted sends consent.
    await page.evaluate(()=>{window.confirmAnswer=false;});
    await rowOf(page,'일시정지 예약').getByTestId('automation-resume').click();
    await page.waitForFunction(()=>window.confirms.length===1);
    assert.equal((await ops(page,'resume')).length,0);
    assert.match((await page.evaluate(()=>window.confirms))[0],/AI 작업이 시작됩니다/);
    await page.evaluate(()=>{window.confirmAnswer=true;});
    await rowOf(page,'일시정지 예약').getByTestId('automation-resume').click();
    await page.waitForFunction(()=>window.calls.some(c=>c.operation==='resume'));
    assert.equal((await ops(page,'resume'))[0].consent,true);

    // Delete asks first and names the stored session.
    await rowOf(page,'끝난 예약').getByTestId('automation-remove').click();
    await page.waitForFunction(()=>window.calls.some(c=>c.operation==='remove'));
    assert.deepEqual((await ops(page,'remove'))[0],{operation:'remove',id:'stopped_one',sessionId:'session_stopped_one',expectedRevision:1,confirmed:true});
    await rowOf(page,'끝난 예약').waitFor({state:'detached'});

    // 지금 실행 with an unknown answer: saved receipt, never sent again, only run-status.
    await rowOf(page,'일시정지 예약').getByTestId('automation-run-now').click();
    await page.getByTestId('automation-receipt').waitFor();
    assert.equal((await ops(page,'run-now')).length,1);
    const pending=await page.evaluate(()=>localStorage.getItem('agentstoz.manual-workroom-run.v1.session_paused_one'));
    assert.ok(pending&&JSON.parse(pending).operation==='run-now');
    assert.equal(await rowOf(page,'일시정지 예약').getByTestId('automation-run-now').isDisabled(),true);
    const receiptBox=page.getByTestId('automation-receipt');
    await page.getByTestId('automation-receipt-check').click();
    await receiptBox.getByText('원래 요청의 실행 기록이 없습니다 · 실행되지 않았습니다',{exact:true}).waitFor();
    assert.equal((await ops(page,'run-status')).length,1);
    assert.equal((await ops(page,'run-now')).length,1);
    // While the same run can still be requested again, the receipt cannot be closed: closing it would let 지금 실행 send a new requestId.
    assert.equal(await page.getByTestId('automation-receipt-dismiss').count(),0);
    // 「같은 실행 다시 요청」 whose answer is lost too: the same requestId, and the row is back to 확인 중 — not 「실행되지 않았습니다」.
    await page.getByTestId('automation-receipt-retry').click();
    await page.waitForFunction(()=>window.calls.filter(c=>c.operation==='run-now').length===2);
    const [firstRun,retriedRun]=await ops(page,'run-now');
    assert.equal(retriedRun.requestId,firstRun.requestId);
    await receiptBox.getByText('지금 실행을 보냈는지 확인 중입니다 · 다시 보내지 않습니다',{exact:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('[data-testid="automation-row"][aria-busy="true"]'));
    assert.equal(await receiptBox.getByText('실행되지 않았습니다',{exact:false}).count(),0);
    assert.equal(await page.getByTestId('automation-receipt-dismiss').count(),0);
    assert.equal(await page.getByTestId('automation-receipt-retry').count(),0);
    assert.equal(await rowOf(page,'일시정지 예약').getByTestId('automation-run-now').isDisabled(),true);
    await page.getByTestId('automation-receipt-check').click();
    await receiptBox.getByText('원래 요청의 실행 기록이 없습니다 · 실행되지 않았습니다',{exact:true}).waitFor();
    assert.equal((await ops(page,'run-now')).length,2);

    // A moved revision re-reads the list and says so. The same run can no longer be requested, so only then is 확인 닫기 offered.
    await page.evaluate(()=>{window.conflictNext=true;});
    const before=await page.evaluate(()=>window.listCount);
    await rowOf(page,'일시정지 예약').getByTestId('automation-pause').click();
    await page.getByTestId('automation-notice').getByText('다른 곳에서 바뀌어 목록을 새로 읽었습니다').waitFor();
    assert.ok(await page.evaluate(()=>window.listCount)>before);
    assert.equal(await page.getByTestId('automation-receipt-retry').count(),0);
    await page.getByTestId('automation-receipt-dismiss').click();
    await receiptBox.waitFor({state:'detached'});

    // Run history and 「확인함」 (review) after a confirm.
    await rowOf(page,'정기 검사').getByTestId('automation-runs-toggle').click();
    await page.getByTestId('automation-runs').getByText('원래 전송의 결과를 확인해야 합니다.').waitFor();
    await page.getByTestId('automation-review').click();
    await page.waitForFunction(()=>window.calls.some(c=>c.operation==='review'));
    assert.deepEqual((await ops(page,'review'))[0],{operation:'review',runId:'run_unknown',confirmed:true});

    // Bot routine: pause goes to routine-change; 편집 opens its bot.
    await rowOf(page,'아침 정리').getByTestId('automation-pause').click();
    await page.waitForFunction(()=>window.calls.some(c=>c.bot?.change==='pause'));
    assert.deepEqual((await calls(page)).find(c=>c.bot)?.bot,{id:'routine-morning-1',expectedRevision:4,change:'pause'});
    await rowOf(page,'아침 정리').getByTestId('automation-edit').click();
    assert.equal((await calls(page)).find(c=>c.editBot)?.editBot,'bot_'+'a'.repeat(24));

    // Filters and search.
    await page.getByTestId('automation-filter-ended').click();
    assert.equal(await page.getByTestId('automation-row').count(),0);
    await page.getByTestId('automation-filter-held').click();
    assert.ok(await page.getByTestId('automation-row').count()>=2);
    await page.getByTestId('automation-filter-all').click();
    await page.getByTestId('automation-search').fill('포트관리기');
    assert.equal(await page.getByTestId('automation-row').filter({has:page.getByText('아침 정리',{exact:true})}).count(),0);
    const fontSize=await page.getByTestId('automation-search').evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
    if(width<=640)assert.ok(fontSize>=16,'phone-width search input is at least 16px');
    await page.getByTestId('automation-search').fill('');

    assert.equal(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true,'no horizontal overflow');
    await page.screenshot({path:`${evidence}/${name}-${width}-automations.png`,fullPage:true});
    // Escape closes.
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});

    // Empty, error and partial states.
    await open(page,'empty');
    await page.getByTestId('automation-empty').getByText('예약이 없습니다. 워크룸 세션 메뉴 › 「예약 관리」에서 만들 수 있습니다').waitFor();
    // Escape also closes once focus has fallen to the page (a button that disabled itself during its request drops it there).
    await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
    assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog',{name:'자동화 · 이 Mac'}).waitFor({state:'detached'});
    await page.goto(origin+'/__automations_fixture__?kind=error');
    await page.getByRole('alert').getByText('자동화 목록을 읽지 못했습니다').waitFor();
    await page.evaluate(()=>{window.failList=false;});
    await page.getByTestId('automation-retry').click();
    await page.getByTestId('automation-list').waitFor();
    await open(page,'partial');
    await page.getByTestId('automation-partial').getByText('일부를 읽지 못했습니다(아젠투지봇 루틴)').waitFor();
    // Inside a session's modal dialog one Escape closes the panel only — focus in the panel, or fallen to the page (review F6).
    for(const fallen of [false,true]){
      await open(page,'in-dialog');
      if(fallen){
        await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
        assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
      }
      await page.keyboard.press('Escape');
      await page.getByRole('dialog',{name:'자동화 · 이 Mac'}).waitFor({state:'detached'});
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(()=>window.sessionClosed),0,`${name} ${width}: the session dialog took the same Escape (focus ${fallen?'on the page':'in the panel'})`);
      assert.equal(await page.evaluate(()=>document.getElementById('session-dialog').open),true);
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }}finally{await browser.close();}
}
console.log('automations panel e2e: pass');
