/** Real React dialog; all management and terminal APIs are fixture-only.
 * INTERNET_APPROVAL_TEST_ORIGIN=http://127.0.0.1:9017 node tests/internet-workroom-approval.e2e.mjs */
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const origin=process.env.INTERNET_APPROVAL_TEST_ORIGIN||'http://127.0.0.1:9017';
assert.equal(new URL(origin).hostname,'127.0.0.1');assert.notEqual(new URL(origin).port,'3001');
const read=async path=>{const r=await fetch(origin+path);assert.equal(r.status,200);return r.text();};
const [source,main]=await Promise.all([read('/src/InternetQrRemoteControlDialog.tsx'),read('/src/main.tsx')]);
const react=source.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert.ok(react&&reactDom);
const html=`<!doctype html><html data-app-theme="gray"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const React=(await import(${JSON.stringify(react)})).default;const {createRoot}=(await import(${JSON.stringify(reactDom)})).default;
await import('/src/index.css');
const {AgentRuntimeClient}=await import('/src/agentRuntimeClient.ts');
AgentRuntimeClient.prototype.targets=async()=>({targets:[{targetId:'target-fixture',label:'Fixture project'},{targetId:'second-fixture',label:'Second project'}],complete:!location.search.includes('incomplete')});
const {InternetQrRemoteControlDialog}=await import('/src/InternetQrRemoteControlDialog.tsx');
const expiresAt=new Date(Date.now()+30*86400000).toISOString();
const legacyConversation=location.search.includes('legacy-conversation');
const initiallyApproved=location.search.includes('persisted-independent')||legacyConversation;
const session={sessionId:'session-fixture',pairingId:null,controllerId:'controller-fixture',controllerName:'Fixture iPhone',controllerKeyFingerprint:'fixture-key',approvalState:initiallyApproved?'approved':'pending',sasCode:initiallyApproved?null:'123456',createdAt:new Date().toISOString(),expiresAt,approvedAt:initiallyApproved?new Date().toISOString():null,taskScopeGranted:false,conversationScopeGranted:legacyConversation};
window.fixture={approvals:[],status:{enabled:true,state:initiallyApproved?'online':'approval-required',controllerUrl:'https://fixture.invalid/remote/',hostExpiresAt:expiresAt,pairingExpiresAt:expiresAt,lastRelayContactAt:null,sessions:[session],error:null}};
const api={status:async()=>({status:structuredClone(fixture.status),suggestedControllerOrigin:null}),approveSession:async(...args)=>{fixture.approvals.push(args);fixture.status={...fixture.status,state:'online',sessions:[{...session,approvalState:'approved',sasCode:null,approvedAt:new Date().toISOString()}]};return structuredClone(fixture.status)},scopeUpdates:[],updateSessionScopes:async(...args)=>{api.scopeUpdates.push(args);window.fixture.scopeUpdates=api.scopeUpdates;fixture.status={...fixture.status,sessions:fixture.status.sessions.map(item=>({...item,taskScopeGranted:args[1],conversationScopeGranted:args[2]}))};return structuredClone(fixture.status)}};
createRoot(document.getElementById('root')).render(React.createElement(InternetQrRemoteControlDialog,{open:true,onClose(){},onOpenWorkroom(){fixture.openedWorkroom=true;},api}));
</script></html>`;
const browser=await chromium.launch({headless:true}),output=new URL('../output/playwright/',import.meta.url);await mkdir(output,{recursive:true});const results=[];
try{
 // 800×840 at 1.25 reproduces the installed 1000×1050 window at its saved 125% zoom.
 for(const width of (process.env.INTERNET_APPROVAL_QUICK_EXTERNAL?[375]:[375,1024,800,500]))for(const scope of (process.env.INTERNET_APPROVAL_QUICK_EXTERNAL?['target','root']:process.env.INTERNET_APPROVAL_TEST_PERSISTED_ONLY?['persisted-independent','legacy-conversation']:['target','root','all','all-incomplete','persisted-independent','legacy-conversation'])){
  const context=await browser.newContext({viewport:{width,height:width===800?840:width===500?525:900},deviceScaleFactor:width===800?1.25:width===500?2:1,serviceWorkers:'block'}),requests=[],unexpected=[],errors=[];let failGrant=scope==='root',grantAllowed=scope==='persisted-independent',grantedScopes=scope==='persisted-independent'?['meta-memory.manage','common-memory.manage','projects.add']:[],externalSessionsTargetId=null,externalSessionsFocusTargetId=null,grantScope=null,grantRevision=0,raceNextGeneral=false;
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());if(url.origin!==origin){unexpected.push(url.href);return route.abort();}
   if(url.pathname==='/__internet-approval-fixture')return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/api/agent-runtime/terminals/access'){
    const body=route.request().postDataJSON();if(body.owner){requests.push(body);if(failGrant)return route.fulfill({status:500,json:{error:'fixture grant disk failure'}});if(raceNextGeneral&&body.externalSessionsRead===undefined){raceNextGeneral=false;externalSessionsTargetId='target-fixture';grantedScopes.push('external-sessions.read');grantRevision++;}if(body.expectedGrantRevision!==undefined&&body.expectedGrantRevision!==grantRevision)return route.fulfill({status:409,json:{error:'권한이 변경되었습니다.'}});grantAllowed=true;if(body.externalSessionsRead!==undefined){externalSessionsTargetId=body.externalSessionsRead?body.expectedTargetId:null;grantedScopes=grantedScopes.filter(x=>x!=='external-sessions.read');if(body.externalSessionsRead)grantedScopes.push('external-sessions.read');if(!externalSessionsTargetId||body.externalSessionsFocus===false)externalSessionsFocusTargetId=null;else if(body.externalSessionsFocus===true)externalSessionsFocusTargetId=externalSessionsTargetId;}else{grantedScopes=body.workspaceScopes??[];grantScope=body.targetIds?{targetIds:body.targetIds}:{workspaceRootIds:body.workspaceRootIds};externalSessionsTargetId=grantedScopes.includes('external-sessions.read')&&body.targetIds?.length===1?body.targetIds[0]:null;}grantRevision++;}
    return route.fulfill({json:{connections:grantAllowed?[{id:'internet:session-fixture',allowed:true,durable:true,expiresAt:new Date(Date.now()+29*86400000).toISOString(),workspaceScopes:grantedScopes,externalSessionsTargetId,externalSessionsFocusTargetId,grantScope,grantRevision}]:[],workspaceRoots:[{workspaceRootId:'root-fixture',name:'Fixture root'}]}});
   }
   if(url.pathname.startsWith('/api/')){unexpected.push(url.pathname);return route.abort();}return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/__internet-approval-fixture'+(scope==='all-incomplete'?'?incomplete':scope==='persisted-independent'?'?persisted-independent':scope==='legacy-conversation'?'?legacy-conversation':''));
  if(scope==='legacy-conversation'){
   // A phone approved before 2026-11-08 with the stored-Codex-conversation scope: the box stays so the person can turn it
   // off, says it is an earlier grant, and once it is off nothing on this card can turn it back on.
   const box=page.getByTestId('update-internet-remote-conversation-scope');await box.waitFor();assert.equal(await box.isChecked(),true);
   await page.getByText('과거 승인 권한 · 지금 휴대폰 화면은 쓰지 않음 · 해제만 가능',{exact:true}).waitFor();
   await box.uncheck();await page.getByTestId('save-internet-remote-session-scopes').click();
   await page.getByText(/Codex 권한을 저장했습니다/).waitFor();
   assert.deepEqual(await page.evaluate(()=>fixture.scopeUpdates),[['session-fixture',false,false]],'turning it off sends the revoke once');
   assert.equal(await box.count(),0,'once off, the box is gone: the card cannot grant the scope again');
   assert.equal(await page.getByTestId('save-internet-remote-session-scopes').count(),0,'no save button without a Codex box');
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   results.push({width,scope,passed:true,checks:['legacy-conversation-grant-shown','revoke-only','not-offered-again']});await context.close();continue;
  }
  if(scope==='persisted-independent'){
   const editor=page.getByTestId('approved-internet-workroom-permissions');await editor.locator('summary').click();
   const labels=['메타 공통 기억 전체 조회·관리 (이 Mac 전체)','클라우드 공통기억 전체 조회·관리','공통기억의 프로젝트 Clone·등록'];
   for(const label of labels)assert.equal(await editor.getByLabel(label,{exact:true}).isChecked(),true);
   await editor.getByRole('combobox').selectOption('root:root-fixture');
   await editor.getByTestId('grant-all-approved-internet-workroom-features').click();
   await page.getByText(/모바일 기능 5개를 한 번에 허용하고 저장했습니다/).waitFor();
   const expected=['meta-memory.manage','common-memory.manage','projects.add','voice.use','records.read','memory.save','duty.manage','worktree.manage'];
   assert.deepEqual([...requests.at(-1).workspaceScopes].sort(),[...expected].sort(),'saving five keeps separately granted cloud and project permissions');
   assert.deepEqual(requests.at(-1).workspaceRootIds,['root-fixture']);
   assert.equal(await editor.locator('input:checked').count(),8,'the saved draft matches all persisted permissions');
   await editor.getByRole('button',{name:/기능 전체 선택 해제$/}).click();
   assert.equal(await editor.locator('input:checked').count(),3,'deselecting five retains the independent scopes');
   await editor.getByTestId('save-approved-internet-workroom-permissions').click();
   await page.getByText(/모바일 음성·기록 권한을 저장했습니다/).waitFor();
   assert.deepEqual([...requests.at(-1).workspaceScopes].sort(),['meta-memory.manage','common-memory.manage','projects.add'].sort());
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   results.push({width,scope,passed:true,checks:['persisted-independent-scopes','one-click-keeps-cloud-memory-and-project-grants','draft-matches-saved-scopes','deselect-five-keeps-independent-scopes']});await context.close();continue;
  }
  const checkbox=page.getByTestId('grant-internet-workroom'),approve=page.getByTestId('approve-internet-remote-session'),sas=page.getByTestId('internet-remote-sas-input');
  await checkbox.waitFor();assert.equal(await page.getByTestId('grant-internet-remote-conversation-scope').count(),0,'a new phone is not offered the stored-Codex-conversation scope');assert.equal(await checkbox.isEnabled(),true);assert.equal(await checkbox.isChecked(),false);assert.equal(await page.getByTestId('grant-internet-remote-task-scope').count(),0,'blocked managed checkbox is not the primary choice');
  await sas.fill('123450');assert.equal(await approve.isDisabled(),true);await checkbox.check();assert.equal(await checkbox.isChecked(),true);
  const features=page.getByTestId('grant-internet-workroom-features');
  const externalLabel='선택한 프로젝트의 외부 AI 세션 목록 보기';
  assert.equal(await features.getByLabel(externalLabel,{exact:true}).count(),0,'external sessions use a separate device-specific consent');
  assert.equal(await features.locator('input:checked').count(),0);
  await features.getByRole('button',{name:/기능 전체 선택$/}).click();
  assert.equal(await features.locator('input:checked').count(),5);
  assert.deepEqual(requests,[],'select all edits the draft only');
  await features.getByRole('button',{name:/기능 전체 선택 해제$/}).click();
  assert.equal(await features.locator('input:checked').count(),0);
  await features.getByLabel('음성 입력·실시간 대화',{exact:true}).check();await features.getByLabel('내가 한 말 조회',{exact:true}).check();await features.getByLabel('세션 기억 저장',{exact:true}).check();
  await sas.fill('123456');await approve.click();
  await page.getByText('워크룸 작업을 허용할 프로젝트 또는 작업 폴더를 선택하세요.',{exact:true}).waitFor();assert.deepEqual(await page.evaluate(()=>fixture.approvals),[]);assert.deepEqual(requests,[]);
  const selector=page.getByLabel('워크룸 허용 범위');await selector.selectOption(scope.startsWith('all')?'all-targets':scope+':'+scope+'-fixture');
  if(scope.startsWith('all'))await page.getByText(/이후 추가되는 프로젝트는 포함되지 않습니다/).waitFor();
  if(scope==='all-incomplete'){
    await page.getByText(/현재 확인된 2개만 승인할 수 있으며/).waitFor();
    assert.equal(await selector.locator('option:checked').innerText(),'현재 확인된 전체 프로젝트·워크트리 (2개)');
  }
  for(const theme of ['gray','dark']){
   await page.evaluate(theme=>document.documentElement.dataset.appTheme=theme,theme);await checkbox.scrollIntoViewIfNeeded();
   const geometry=await page.locator('.internet-workroom-consent,.internet-workroom-scope select').evaluateAll(elements=>elements.map(e=>{const r=e.getBoundingClientRect();return{height:r.height,left:r.left,right:r.right};}));assert.ok(geometry.every(r=>r.height>=44&&r.left>=0&&r.right<=width),JSON.stringify(geometry));
   if(width===800){
    const approvalShare=await page.getByTestId('internet-remote-sas-approval').evaluate(element=>element.getBoundingClientRect().width/element.parentElement.parentElement.getBoundingClientRect().width);
    assert.ok(approvalShare>=0.75,`approval form is squeezed beside an off-screen QR panel: ${approvalShare}`);
   }
   assert.equal(await selector.evaluate(e=>getComputedStyle(e).color),await page.locator('.internet-workroom-consent').evaluate(e=>getComputedStyle(e).color),'shared foreground token');
   assert.equal(await approve.evaluate(e=>getComputedStyle(e).color),await approve.evaluate(e=>{const span=document.createElement('span');span.style.color='var(--on-accent)';e.append(span);const color=getComputedStyle(span).color;span.remove();return color;}),'approval uses readable on-accent token');
   await page.screenshot({path:new URL('internet-approval-'+width+'-'+scope+'-'+theme+'.png',output).pathname});
  }
  await approve.click();await page.waitForFunction(()=>fixture.approvals.length===1);
  if(scope==='root'){
   const retry=page.getByRole('button',{name:/권한 저장 다시 시도$/});await retry.waitFor();assert.equal(requests.length,1);assert.equal(await checkbox.count(),0,'successful approval remains approved even when grant fails');
   assert.ok((await retry.boundingBox()).height>=44);await retry.scrollIntoViewIfNeeded();await page.screenshot({path:new URL('internet-approval-'+width+'-grant-pending.png',output).pathname});
   failGrant=false;await retry.click();await retry.waitFor({state:'hidden'});assert.equal(requests.length,2);assert.equal((await page.evaluate(()=>fixture.approvals)).length,1,'grant-only retry never repeats SAS approval');
  }else{await page.getByText(/워크룸 권한도 최대 30일 유지됩니다/).waitFor();assert.equal(requests.length,1);}
  const workroomStatus=page.getByTestId('approved-internet-workroom-status');
  await workroomStatus.getByText(/허용됨.*앱 업데이트 후에도 유지/).waitFor();
  await workroomStatus.getByText('음성 허용 · 기록 허용 · 기억 저장 허용',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('update-internet-remote-task-scope').count(),0,'unavailable managed tasks do not look like a pending Workroom setup');
  assert.equal(await page.getByText('안전 격리 준비 중',{exact:true}).count(),0);
  assert.equal(await page.getByTestId('update-internet-remote-conversation-scope').count(),0,'no conversation box for a phone that never had that scope');
  assert.equal(await page.getByTestId('save-internet-remote-session-scopes').count(),0,'no Codex save button when there is no Codex box');
  const permissionEditor=page.getByTestId('approved-internet-workroom-permissions');await permissionEditor.locator('summary').click();
  const savedRequestCount=requests.length;
  await permissionEditor.getByRole('button',{name:/기능 전체 선택$/}).click();
  assert.equal(await permissionEditor.locator('input:checked').count(),5);
  assert.equal(requests.length,savedRequestCount,'approved permissions are not saved by select all');
  await permissionEditor.getByRole('button',{name:/기능 전체 선택 해제$/}).click();
  assert.equal(await permissionEditor.locator('input:checked').count(),0);
  await permissionEditor.getByLabel('음성 입력·실시간 대화',{exact:true}).check();
  await permissionEditor.getByLabel('세션 기억 저장',{exact:true}).check();
  const beforeUpdate=requests.length;
  await permissionEditor.getByTestId('save-approved-internet-workroom-permissions').click();await page.waitForFunction(count=>fixture!==undefined&&document.body.textContent.includes('모바일 음성·기록 권한을 저장했습니다')&&count>=0,beforeUpdate);
  await page.getByText(/모바일 음성·기록 권한을 저장했습니다/).waitFor();assert.equal(requests.length,beforeUpdate+1);
  assert.deepEqual(requests.at(-1).workspaceScopes,['voice.use','memory.save']);
  const beforeOneClick=requests.length;
  await permissionEditor.getByTestId('grant-all-approved-internet-workroom-features').click();
  await page.getByText(/모바일 기능 5개를 한 번에 허용하고 저장했습니다/).waitFor();
  assert.equal(requests.length,beforeOneClick+1,'one click saves all five without the separate apply button');
  assert.deepEqual(requests.at(-1).workspaceScopes,['voice.use','records.read','memory.save','duty.manage','worktree.manage']);
  await permissionEditor.getByTestId('saved-internet-workroom-feature-count').getByText('현재 저장된 기능 5/5개', {exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'전체 워크룸 열기',exact:true}).count(),1,'one global Workroom button for all approved devices');
  await page.getByRole('button',{name:'전체 워크룸 열기',exact:true}).click();
  assert.equal(await page.evaluate(()=>fixture.openedWorkroom),true);
  const expected={owner:'internet:session-fixture',enabled:true,rememberDevice:true,workspaceScopes:['voice.use','records.read','memory.save'],...(scope==='root'?{workspaceRootIds:['root-fixture']}:{targetIds:scope.startsWith('all')?['target-fixture','second-fixture']:['target-fixture']})};for(const request of requests.slice(0,beforeUpdate))assert.deepEqual(request,expected);
  assert.deepEqual(requests.at(-1),{...expected,expectedGrantRevision:2,workspaceScopes:['voice.use','records.read','memory.save','duty.manage','worktree.manage']});
  if(width===375&&scope==='target'){
   const external=permissionEditor.getByLabel(externalLabel,{exact:true});
   assert.equal(await external.isChecked(),false,'grant five never enables the external list');
   await external.check();const savedExternal=page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&!!r.request().postDataJSON()?.owner);
   await permissionEditor.getByRole('button',{name:'외부 AI 세션 권한 저장'}).click();await savedExternal;
   assert.deepEqual(requests.at(-1),{owner:'internet:session-fixture',externalSessionsRead:true,expectedGrantRevision:grantRevision-1,expectedTargetId:'target-fixture'});
   const focus=permissionEditor.getByLabel('이 기기에서 외부 AI 세션 창을 앞으로 가져오기');
   assert.equal(await focus.isChecked(),false,'the list alone cannot grant window focus');
   // The window consent needs the list: turning the list off turns the window off, turning the window on keeps the list on.
   await external.uncheck();assert.equal(await focus.isChecked(),false);await focus.check();
   assert.equal(await external.isChecked(),true,'checking the window consent also checks the list it needs');
   await external.uncheck();assert.equal(await focus.isChecked(),false,'unchecking the list unchecks the window consent');
   await focus.check();
   const savedFocus=page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&r.request().postDataJSON()?.externalSessionsFocus===true);
   await permissionEditor.getByRole('button',{name:'외부 AI 세션 권한 저장'}).click();await savedFocus;
   assert.equal(externalSessionsFocusTargetId,'target-fixture');
   assert.equal(requests.at(-1).expectedGrantRevision,grantRevision-1);
   externalSessionsFocusTargetId=null;
   externalSessionsTargetId=null;grantedScopes=grantedScopes.filter(x=>x!=='external-sessions.read');grantRevision++;
   const savedGeneral=page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&!!r.request().postDataJSON()?.owner);
   await permissionEditor.getByTestId('grant-all-approved-internet-workroom-features').click();await savedGeneral;
   assert.equal(requests.at(-1).workspaceScopes.includes('external-sessions.read'),false,'a stale screen must not regrant a remotely revoked permission');
   raceNextGeneral=true;const raceResult=page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&!!r.request().postDataJSON()?.owner);
   await permissionEditor.getByTestId('grant-all-approved-internet-workroom-features').click();await raceResult;
   await page.getByText(/권한이 변경되었습니다/).first().waitFor();assert.equal(externalSessionsTargetId,'target-fixture','a concurrent new grant cannot be deleted by an old save');
   await permissionEditor.getByRole('combobox').selectOption('target:second-fixture');
   assert.equal(await permissionEditor.getByLabel(externalLabel,{exact:true}).isChecked(),false,'switching projects cannot carry external session access');
   const savedOther=page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&!!r.request().postDataJSON()?.owner);
   await permissionEditor.getByTestId('save-approved-internet-workroom-permissions').click();await savedOther;
   assert.equal(requests.at(-1).workspaceScopes.includes('external-sessions.read'),false);
   await permissionEditor.getByRole('combobox').selectOption('root:root-fixture');
   assert.equal(await permissionEditor.getByLabel(externalLabel,{exact:true}).isDisabled(),true,'a folder grant cannot enable external session access');
  }
  assert.deepEqual(await page.evaluate(()=>fixture.approvals),[['session-fixture','123456',false,false]]);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  results.push({width,scope,passed:true,checks:['clickable-default-off','exact-SAS','required-scope','explicit-voice-record-memory-grants','select-all-draft-only','one-click-save-all-five','select-none','saved-125-percent-and-200-percent-layout','explicit-durable-grant','44px','shared-light-dark',...(scope==='root'?['partial-success-grant-only-retry']:[])]});await context.close();
 }
 await writeFile(new URL('internet-workroom-approval-results.json',output),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.length,failed:0,results},null,2));
}finally{await browser.close();}
