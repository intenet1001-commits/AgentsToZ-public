/** Render and operate the production setup coordinator; no installed app, real grant, live API or AI call. */
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
const origin=process.argv[2],evidence=process.env.TEAMS_EFFORT_UI_OUT??'/tmp/atz-teams-effort-flow';
if(!origin||new URL(origin).hostname!=='127.0.0.1'||new URL(origin).port==='3001')throw Error('Owned fixture origin required');
mkdirSync(evidence,{recursive:true});
const source=await fetch(origin+'/src/TeamsEffortSetupPanel.tsx').then(r=>r.text()),main=await fetch(origin+'/src/main.tsx').then(r=>r.text());
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert(react&&dom);
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teams effort connected setup fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};import '/src/index.css';
const{TeamsEffortSetupPanel}=await import('/src/TeamsEffortSetupPanel.tsx');
window.calls=[];const kind=new URLSearchParams(location.search).get('kind');let automatic={enabled:kind==='restart'||kind==='paused',revision:0};
let stoppedTargets=kind==='paused'?[
 {bundleId:'com.openai.codex',conversation:'수정 요청',at:Date.UTC(2026,11,18,1,2),reason:'manual-change',stopId:'a'.repeat(32)},
 {bundleId:'com.stablyai.orca',conversation:'수정 요청',at:Date.UTC(2026,11,18,1,3),reason:'scope-changed',cause:'restored',stopId:'b'.repeat(32)},
 {bundleId:'com.anthropic.claudefordesktop',conversation:'긴대화이름'.repeat(30),at:Date.UTC(2026,11,18,1,4),reason:'scope-changed',cause:'unread',stopId:'c'.repeat(32)}
]:[];
let teams={configured:true,revision:0,projects:[{projectId:'project-a',name:'첫 프로젝트',allowed:false},{projectId:'project-b',name:'둘째 프로젝트',allowed:false}]};
const teamsRequest=async body=>{window.calls.push({channel:'teams',...structuredClone(body)});if(body.operation==='set-permissions'){teams={...teams,revision:teams.revision+1,projects:teams.projects.map(p=>({...p,allowed:body.projectIds.includes(p.projectId)}))};if(kind==='unknown')throw Error('저장 결과를 확인하지 못했습니다. 현재 상태를 다시 읽으세요.');}return structuredClone(teams);};
const effortRequest=async body=>{window.calls.push({channel:'effort',...structuredClone(body)});if(body.operation==='effort-switch'){if(body.expectedRevision!==automatic.revision)throw Error('설정이 바뀌었습니다.');automatic={enabled:body.enabled,revision:automatic.revision+1};}// 2026-12-12: the Main link closed after an update — the panel says to reopen the app and lists the held phases (never a request's text).
const restart=kind==='restart'?{readiness:{platform:'supported',control:'available',access:'on',grantedConnections:1,restartRequired:true,blocked:'restart-required',helper:'unavailable'},
  attention:[{code:'delivery-unknown',source:'boundary',bundleId:'com.openai.codex',conversation:'결제 화면 정리',phase:'implementation',at:Date.UTC(2026,11,12,1,0),firstAt:Date.UTC(2026,11,12,1,0),count:1},
    {code:'restart-required',source:'boundary',bundleId:'com.anthropic.claudefordesktop',conversation:'릴리스 노트',phase:'verification',at:Date.UTC(2026,11,12,1,5),firstAt:Date.UTC(2026,11,12,1,1),count:3},
    // Slice 2 (2026-12-13): AgentsToZ saw an ended request but could not prove the chat's name — a row without a conversation.
    {code:'conversation-unconfirmed',source:'host',bundleId:'com.stablyai.orca',phase:'implementation',at:Date.UTC(2026,11,12,1,9),firstAt:Date.UTC(2026,11,12,1,7),count:2},
    // Paseo (2026-12-13): its local daemon could not be read for a request, and a pick whose provider (an icon only) was not confirmed.
    {code:'record-unreadable',source:'host',bundleId:'sh.paseo.desktop',phase:'implementation',at:Date.UTC(2026,11,12,1,10),firstAt:Date.UTC(2026,11,12,1,10),count:1},
    {code:'provider-unconfirmed',source:'boundary',bundleId:'sh.paseo.desktop',conversation:'Aside·Ego Lite 브라우저 벤치마크',phase:'implementation',at:Date.UTC(2026,11,12,1,11),firstAt:Date.UTC(2026,11,12,1,11),count:1}]}:{};
if(body.operation==='effort-resume'){
 if(body.stopId!=='a'.repeat(32))throw Error('멈춘 대화가 바뀌었습니다. 목록을 다시 확인하세요.');
 stoppedTargets=stoppedTargets.filter(t=>t.stopId!==body.stopId);
 return {success:true,resumed:true};
}
return {success:true,automatic,stoppedTargets,policies:[],connections:[{id:'controller_fixture',label:'제어 워크룸',code:'fixture-code'}],...restart};};
const computerRequest=async body=>{window.calls.push({channel:'computer',...body});return {success:true,native:{success:false},connections:[],pending:[],grants:[],recovery:[]};};
const native=async operation=>{window.calls.push({channel:'native',operation});return {success:false};};
function App(){const[open,setOpen]=React.useState(null),opener=React.useRef(null);return React.createElement(React.Fragment,null,
React.createElement('button',{id:'teams-opener',ref:opener,onClick:()=>setOpen('teams')},'Teams 프로젝트부터 연결'),
React.createElement('button',{id:'effort-opener',onClick:()=>setOpen('effort')},'에포트 연결 이어하기'),
open&&React.createElement(TeamsEffortSetupPanel,{initialStep:open,onClose:()=>setOpen(null),returnFocusTo:opener.current,teamsRequest,effortRequest,computerRequest,native}));}
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(App)));</script>`;
for(const[name,engine]of[['chromium',chromium],['webkit',webkit]]){
 const browser=await engine.launch({headless:true});
 try{for(const width of[1100,390]){
  const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{const url=new URL(route.request().url());return url.origin!==origin||url.pathname.startsWith('/api/')?route.abort():route.continue();});
  await page.route('**/__teams_effort_fixture__*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
  const open=async(kind='ready')=>{await page.goto(origin+'/__teams_effort_fixture__?kind='+kind);await page.locator('#teams-opener').click();await page.getByRole('checkbox',{name:'첫 프로젝트',exact:true}).waitFor();};
  await open();assert.equal(await page.getByRole('button',{name:'에포트 연결로 계속',exact:true}).isDisabled(),true);
  await page.getByRole('checkbox',{name:'첫 프로젝트',exact:true}).check();await page.getByRole('button',{name:'저장하고 에포트 연결',exact:true}).click();
  await page.getByLabel('Teams와 에포트 연결').getByText('Teams 허용 프로젝트 1개',{exact:false}).waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c.operation==='set-permissions').map(({channel,...c})=>c)),[{operation:'set-permissions',expectedRevision:0,projectIds:['project-a']}]);
  // 2026-11-06: one switch. Opening the step and moving between steps never turns it on.
  const toggle=page.getByRole('switch',{name:'앱 에포트 자동 조절',exact:true});await page.getByTestId('desktop-effort-line').getByText('꺼짐',{exact:true}).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'),'false');assert.equal(await page.getByRole('combobox').count(),0,'no connection or app list');assert.equal(await page.getByRole('textbox').count(),0,'no conversation field');
  await page.getByRole('button',{name:'Teams 프로젝트 확인·변경',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[role="dialog"]')?.contains(document.activeElement));assert.equal(await page.getByRole('checkbox',{name:'첫 프로젝트',exact:true}).isChecked(),true);
  await page.getByRole('checkbox',{name:'둘째 프로젝트',exact:true}).check();await page.getByRole('button',{name:'저장하고 에포트 연결',exact:true}).click();await page.getByLabel('Teams와 에포트 연결').getByText('Teams 허용 프로젝트 2개',{exact:false}).waitFor();
  assert.equal(await page.evaluate(()=>calls.some(c=>c.operation==='effort-switch'||c.operation==='set-access'||c.operation==='request-approval')),false,'navigation never approves or enables a control');
  await toggle.click();await page.getByTestId('desktop-effort-line').getByText('켜짐 · 아직 요청한 AI 없음',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c.operation==='effort-switch').map(({channel,...c})=>c)),[{operation:'effort-switch',enabled:true,expectedRevision:0}]);
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  await page.getByRole('button',{name:'컴퓨터 유즈 허용 보기',exact:true}).click();await page.getByTestId('computer-use-panel').waitFor();await page.waitForFunction(()=>document.querySelector('[role="dialog"]')?.contains(document.activeElement));await page.getByRole('button',{name:'에포트 연결로 돌아가기',exact:true}).click();
  await page.getByTestId('desktop-effort-line').getByText('켜짐',{exact:false}).waitFor();assert.equal(await page.getByRole('switch',{name:'앱 에포트 자동 조절',exact:true}).getAttribute('aria-checked'),'true','the switch is read back from the backend');
  assert.equal(await page.evaluate(()=>calls.filter(c=>c.operation==='effort-switch').length),1,'returning never toggles it again');
  assert.equal(await page.getByRole('dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);await page.screenshot({path:evidence+'/'+name+'-'+width+'-connected.png',fullPage:true});
  await page.getByRole('dialog').dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});assert.equal(await page.getByRole('dialog').count(),1);await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
  // Reopen-needed state: the line and advice say ⌘Q and reopen, the recent list shows both held phases newest first, and the
  // Computer Use button (which cannot help while the link is closed) is not offered.
  await page.goto(origin+'/__teams_effort_fixture__?kind=restart');await page.locator('#effort-opener').click();
  await page.getByTestId('desktop-effort-line').getByText('켜짐 · 멈춤 — 앱 다시 열기 필요',{exact:true}).waitFor();
  assert.match(await page.getByTestId('desktop-effort-next').innerText(),/⌘Q로 완전히 종료한 뒤 다시 여세요/);
  assert.doesNotMatch(await page.getByTestId('desktop-effort-line').getAttribute('class'),/--ok/,'A stopped switch is not shown in the working colour');
  const held=await page.getByTestId('desktop-effort-attention').locator('li').allInnerTexts();
  assert.equal(held.length,5);assert.match(held[0],/Paseo.*「Aside·Ego Lite 브라우저 벤치마크」 · 구현 · 공급사를 확인하지 못함$/);assert.match(held[1],/Paseo · 요청 · 앱 기록을 읽지 못함$/);
  assert.match(held[2],/Orca · 요청 · 대화 이름을 확인하지 못함 ×2$/);assert.match(held[3],/Claude.*「릴리스 노트」 · 검증 · .*×3/);assert.match(held[4],/Codex.*「결제 화면 정리」 · 구현 · /);
  assert.equal(await page.getByRole('button',{name:'컴퓨터 유즈 허용 보기',exact:true}).count(),0);
  assert.equal(await page.getByRole('dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);await page.screenshot({path:evidence+'/'+name+'-'+width+'-reopen.png',fullPage:true});
  await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.goto(origin+'/__teams_effort_fixture__?kind=paused');await page.locator('#effort-opener').click();
  const paused=page.getByRole('region',{name:'멈춘 대화',exact:true});
  await paused.waitFor();
  assert.equal(await paused.getByRole('button').count(),3);
  assert.match(await paused.locator('li').first().innerText(),/설정을 다시 확인하지 못해/);
  assert.match(await paused.locator('li').nth(1).innerText(),/이유는 남기지 않음/);
  assert.equal(await page.getByRole('dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
  assert.equal(await paused.locator('ul').evaluate(e=>e.scrollWidth<=e.clientWidth+1),true);
  await paused.getByRole('button',{name:'Codex · 수정 요청 · 이 대화 재개',exact:true}).click();
  await page.getByTestId('desktop-effort-line').getByText('켜짐 · 대화 2개가 멈춤',{exact:true}).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c.channel==='effort'&&c.operation!=='effort-status')),
    [{channel:'effort',operation:'effort-resume',stopId:'a'.repeat(32),expectedRevision:0}]);
  await paused.getByRole('button',{name:'Orca · 수정 요청 · 이 대화 재개',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'멈춘 대화가 바뀌었습니다. 목록을 다시 확인하세요.'}).waitFor();
  assert.equal(await paused.getByRole('button').count(),2);
  assert.equal(await page.evaluate(()=>calls.filter(c=>c.operation==='effort-switch').length),0);
  await open('unknown');await page.getByRole('checkbox',{name:'첫 프로젝트',exact:true}).check();await page.getByRole('button',{name:'저장하고 에포트 연결',exact:true}).click();await page.getByRole('alert').waitFor();assert.equal(await page.getByTestId('remote-teams-permissions').count(),1);assert.equal(await page.getByTestId('desktop-effort-panel').count(),0);assert.equal(await page.getByRole('button',{name:'저장하고 에포트 연결',exact:true}).isDisabled(),true);assert.equal(await page.evaluate(()=>calls.filter(c=>c.operation==='set-permissions').length),1);
  assert.deepEqual(errors,[]);await page.close();console.log(name+' '+width+': connected Teams save → effort switch → native permissions → return / failed-save guard PASS');
 }}finally{await browser.close();}
}
