// Real project panel with synthetic LAN devices; no request reaches the installed app.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'vite';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'workroom-external-grant-'));
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
let vite;
try{
 vite=await createServer({configFile:join(root,'vite.config.ts'),root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'error',server:{host:'127.0.0.1',port:0,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]}}});
 await vite.listen();const origin=`http://127.0.0.1:${vite.httpServer.address().port}`;
 const src=await fetch(origin+'/src/AiTerminalPanel.tsx').then(r=>r.text()),main=await fetch(origin+'/src/main.tsx').then(r=>r.text());
 const react=src.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];assert.ok(react&&dom);
 const html=`<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
 import R from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};
 R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
 import '/src/index.css';const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
 const projects=[{targetId:'target-one',label:'첫 프로젝트'},{targetId:'target-two',label:'둘째 프로젝트'}];
 const transport=async r=>r.operation==='list'?{sessions:[]}:{sessions:[]};
 ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(AiTerminalPanel,{projects,transport,visible:true,sessionScope:'test-lan'}));</script>`;
 const browser=await chromium.launch();try{
  const page=await browser.newPage(),writes=[],errors=[];
  const rows=[{id:'lan:one',label:'첫 번째 iPhone',allowed:true,durable:true,workspaceScopes:['voice.use','records.read','files.read'],filesTargetId:'target-one',historyScopes:['history.read'],externalSessionsTargetId:null,grantScope:{targetIds:['target-one']},grantRevision:1},{id:'lan:two',label:'두 번째 iPhone',allowed:true,durable:true,workspaceScopes:['voice.use'],historyScopes:[],externalSessionsTargetId:null,grantScope:{targetIds:['target-one']},grantRevision:4},{id:'lan:new',label:'새 iPad',allowed:false,durable:false,workspaceScopes:[],historyScopes:[],grantScope:null,grantRevision:null}];let raceNext=false,holdRead=false,releaseRead,notifyRead;
  await page.route('**/*',async route=>{const request=route.request(),url=new URL(request.url());if(url.origin!==origin)return route.abort();
   if(url.pathname==='/__fixture')return route.fulfill({contentType:'text/html',body:html});
   if(url.pathname==='/api/agent-runtime/terminals/access'){
    const body=request.postDataJSON();if(!body?.owner&&holdRead){holdRead=false;notifyRead();await new Promise(resolve=>{releaseRead=resolve;});}if(body?.owner){writes.push(body);const row=rows.find(x=>x.id===body.owner);if(body.enabled===true){row.allowed=true;row.durable=body.rememberDevice;row.grantScope={targetIds:body.targetIds};row.workspaceScopes=body.workspaceScopes;row.grantRevision=1;return route.fulfill({json:{connections:rows}});}if(raceNext){row.grantRevision++;raceNext=false;}if(row.grantRevision!==body.expectedGrantRevision||row.grantScope?.targetIds?.[0]!==body.expectedTargetId)return route.fulfill({status:409,json:{error:'권한이 변경되었습니다.'}});row.externalSessionsFocusTargetId=body.externalSessionsRead&&(body.externalSessionsFocus??row.externalSessionsFocusTargetId===body.expectedTargetId)?body.expectedTargetId:null;row.externalSessionsTargetId=body.externalSessionsRead?body.expectedTargetId:null;row.grantRevision++;row.workspaceScopes=['voice.use','records.read','files.read',...(body.externalSessionsRead?['external-sessions.read']:[])];}
    return route.fulfill({json:{connections:rows,workspaceRoots:[{workspaceRootId:'root-one',name:'작업 폴더'}]}});
   }
   if(url.pathname.startsWith('/api/'))return route.fulfill({json:{}});return route.continue();});
  page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/__fixture');
  await page.getByRole('button',{name:'기기 권한 관리'}).click();
  const dialog=page.getByRole('dialog',{name:'워크룸 기기 권한'});
  const device=dialog.getByLabel('기기',{exact:true});
  await device.locator('option[value="lan:new"]').waitFor({state:'attached'});
  const project=dialog.getByLabel('워크룸 프로젝트');
  const external=dialog.locator('details').filter({hasText:'외부 AI 세션 권한'});
  const advanced=dialog.locator('details').filter({hasText:'프로젝트 범위와 추가 기능'});
  const list=dialog.getByTestId('workroom-external-sessions-grant');
  const focus=dialog.getByTestId('workroom-external-sessions-focus');
  const save=dialog.getByTestId('workroom-external-sessions-save');
  const savedBy=owner=>page.waitForResponse(r=>r.url().endsWith('/api/agent-runtime/terminals/access')&&r.request().postDataJSON()?.owner===owner);

  await device.selectOption('lan:new');
  assert.equal(await advanced.getAttribute('open'),null);
  assert.equal(await external.getAttribute('open'),null);
  let saved=savedBy('lan:new');
  await dialog.getByRole('button',{name:'선택한 프로젝트 허용'}).click();
  await saved;
  await dialog.getByText('워크룸 사용 허용됨',{exact:true}).waitFor();
  assert.deepEqual(writes.at(-1),{
    owner:'lan:new',enabled:true,rememberDevice:true,workspaceScopes:[],
    expectedGrantRevision:0,targetIds:['target-one'],
  },'the one-click grant enables only the named project and keeps advanced permissions off');

  await device.selectOption('lan:one');
  await external.locator('summary').click();
  assert.equal(await list.isChecked(),false);
  await list.check();
  await device.selectOption('lan:two');
  assert.equal(await list.isChecked(),false,'one device does not inherit another device draft');
  await device.selectOption('lan:one');
  assert.equal(await list.isChecked(),false,'switching devices discards an unsaved draft');
  await list.check();
  saved=savedBy('lan:one'); await save.click(); await saved;
  await dialog.getByText('외부 AI 세션 권한을 저장했습니다.').waitFor();
  assert.deepEqual(writes.at(-1),{owner:'lan:one',externalSessionsRead:true,expectedGrantRevision:1,expectedTargetId:'target-one'});
  assert.deepEqual(rows[0].workspaceScopes,['voice.use','records.read','files.read','external-sessions.read']);
  assert.deepEqual(rows[0].historyScopes,['history.read']);
  assert.equal(rows[0].filesTargetId,'target-one');
  assert.equal(rows[1].externalSessionsTargetId,null,'saving one device never grants another');

  await list.uncheck();
  const held=new Promise(resolve=>{notifyRead=resolve;}); holdRead=true;
  const writesBeforeSwitch=writes.length;
  await save.click(); await held;
  await project.selectOption('target-two'); releaseRead();
  await dialog.getByRole('alert').filter({hasText:'선택한 연결이나 프로젝트가 변경되었습니다'}).waitFor();
  assert.equal(writes.length,writesBeforeSwitch,'a target change while reading never sends the grant');

  await project.selectOption('target-one');
  await list.uncheck(); raceNext=true;
  await save.click();
  await dialog.getByRole('alert').filter({hasText:'권한이 변경되었습니다'}).waitFor();
  assert.equal(rows[0].externalSessionsTargetId,'target-one','a conflicting save leaves the prior grant intact');

  await project.selectOption('target-two');
  assert.equal(await list.isChecked(),false,'a project switch cannot carry the old grant');
  assert.equal(await list.isDisabled(),true,'another project is outside the existing single-project grant');
  await advanced.locator('summary').click();
  await dialog.getByLabel('허용 범위').selectOption('root-one');
  assert.equal(await list.isChecked(),false);
  assert.equal(await list.isDisabled(),true,'a folder grant cannot enable external session access');
  await dialog.getByLabel('허용 범위').selectOption('');
  assert.equal(await list.isChecked(),false,'a cleared draft does not return when changing scope back');

  await project.selectOption('target-one');
  await device.selectOption('lan:two');
  assert.equal(await focus.isChecked(),false);
  assert.equal(await focus.isDisabled(),false,'window permission remains an explicit choice');
  await focus.check();
  assert.equal(await list.isChecked(),true,'checking window permission checks the list it needs');
  await list.uncheck();
  assert.equal(await focus.isChecked(),false,'unchecking the list unchecks the window permission');
  await focus.check();
  saved=savedBy('lan:two'); await save.click(); await saved;
  await dialog.getByText('외부 AI 세션 권한을 저장했습니다.').waitFor();
  assert.equal(await focus.isChecked(),true,'the saved window consent comes from the Mac');
  assert.deepEqual(writes.at(-1),{owner:'lan:two',externalSessionsRead:true,externalSessionsFocus:true,expectedGrantRevision:4,expectedTargetId:'target-one'});
  assert.equal(rows[1].externalSessionsFocusTargetId,'target-one');
  assert.equal(rows[0].externalSessionsFocusTargetId??null,null,'the window consent of one device never reaches another');
  await list.uncheck();
  saved=savedBy('lan:two'); await save.click(); await saved;
  await dialog.getByText('외부 AI 세션 권한을 저장했습니다.').waitFor();
  assert.equal(await focus.isChecked(),false);
  assert.deepEqual(writes.at(-1),{owner:'lan:two',externalSessionsRead:false,externalSessionsFocus:false,expectedGrantRevision:5,expectedTargetId:'target-one'});
  assert.equal(rows[1].externalSessionsFocusTargetId,null,'withdrawing the list withdraws the window consent');
  assert.deepEqual(errors,[]);console.log('LAN per-device external grant UI: passed');
 }finally{await browser.close();}
}finally{await vite?.close();await rm(scratch,{recursive:true,force:true});}
