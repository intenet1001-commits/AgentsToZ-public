// The actual desktop shell, with an isolated host. No live API, AI or cloud writes.
import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {t,workspaceToolsCopy} from '../src/i18n.ts';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';
const origin=process.argv[2];
if(!origin||new URL(origin).hostname!=='127.0.0.1'||new URL(origin).port==='3001')throw Error('Expected an owned fixture origin');
const project={id:'language-project',name:'Language fixture',folderPath:'/fixture/projects/languages',role:'managed',isRunning:false,port:9310};
const footerLabels=footer=>footer.evaluate(element=>{
 const controls=[
  ['tools',element.querySelector('.workspace-tools > summary')],
  ['settings',element.querySelector('[data-testid="appearance-settings"]')],
  ['phone report',element.querySelector('[data-testid="portal-errors-badge"]')],
 ];
 return controls.flatMap(([name,control])=>{
  if(!control)return [];
  const box=control.getBoundingClientRect(),range=document.createRange();
  range.selectNodeContents(control.querySelector(':scope > span'));
  const clipped=[...range.getClientRects()].some(rect=>rect.left<box.left-1||rect.right>box.right+1||rect.top<box.top-1||rect.bottom>box.bottom+1);
  const hit=control.contains(document.elementFromPoint((box.left+box.right)/2,(box.top+box.bottom)/2));
  return [{name,clipped,hit,height:Math.round(box.height)}];
 });
});

for(const [name,engine] of Object.entries({chromium,webkit})){
 const browser=await engine.launch();
 try{
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  await context.addInitScript(()=>{
   localStorage.setItem('portmanager-setup-wizard-seen-v1','1');
   localStorage.setItem('agentstoz-voice-dock-folded','1');
  });
  const page=await context.newPage();page.setDefaultTimeout(15000);const errors=[],unexpected=[];
  let reports=[];
  page.on('pageerror',e=>errors.push(e.message));
  const fixtureRoute=route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin){unexpected.push(url.origin);return route.abort();}
   if(!url.pathname.startsWith('/api/'))return route.continue();
   const values={
    '/api/ports':[project],'/api/portal':{},'/api/workspace-roots':[],
    '/api/portal/safety-lease/acquire':{success:true,token:'a'.repeat(64),metadata:{},fingerprint:portalLocalMetadataFingerprint({}),expiresInMs:30000},
    '/api/portal/safety-lease/release':{released:true},'/api/health':{status:'ok'},
    '/api/onboarding/status':{stage:'ready'},'/api/check-port-status':{isRunning:false},
    '/api/agentstoz-use/workroom-navigation':{success:true,navigation:null},
    '/api/control-profile/status':{success:true,profile:{state:'unprepared',pendingCount:0}},
    '/api/agent-runtime/terminals':{sessions:[]},
    '/api/agent-runtime/platform-cli':{accounts:[],deviceDefaults:{}},
    '/api/browser-profiles':[],
    '/api/client-errors':{ok:true,items:reports},
   };
   return route.fulfill({status:Object.hasOwn(values,url.pathname)?200:503,json:values[url.pathname]??{error:'Fixture blocked'}});
  };
  await context.route('**/*',fixtureRoute);
  await page.goto(origin);
  const search=page.getByTestId('project-search-input');await search.waitFor();
  const sidebar=page.locator('.workspace-project-sidebar');
  await sidebar.getByTestId('sidebar-filters-toggle').click();
  await sidebar.getByRole('button',{name:new RegExp('^'+t('ko','filterStarred'))}).click();
  await sidebar.getByTestId('sidebar-filters-toggle').click();
  await search.fill(project.name);
  await page.getByTestId('sidebar-search-all-projects').click();
  assert.equal(await search.inputValue(),project.name);
  await page.getByTestId('sidebar-project-row').filter({hasText:project.name}).waitFor();
  await page.getByTestId('clear-project-search').click();
  await page.getByTestId('appearance-settings').click();
  const dialog=page.getByRole('dialog');
  for(const [lang,tab,role,empty,clear] of [
   ['en','Projects','General project','No project matches “missing-language-project”.','Clear search'],
   ['ja','プロジェクト','一般プロジェクト','「missing-language-project」に一致するプロジェクトはありません。','検索をクリア'],
   ['zh-CN','项目','普通项目','没有与“missing-language-project”匹配的项目。','清除搜索'],
   ['es','Proyectos','Proyecto general','Ningún proyecto coincide con «missing-language-project».','Borrar búsqueda'],
   ['fr','Projets','Projet général','Aucun projet ne correspond à « missing-language-project ».','Effacer la recherche'],
   ['de','Projekte','Allgemeines Projekt','Kein Projekt entspricht „missing-language-project“.','Suche löschen'],
   ['ko','프로젝트·폴더','일반 프로젝트','“missing-language-project”와 일치하는 프로젝트가 없습니다.','검색 지우기'],
  ]){
   if(!await dialog.isVisible())await page.getByTestId('appearance-settings').click();
   await dialog.getByTestId('app-language').selectOption(lang);
   await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
   await page.getByRole('tab',{name:new RegExp('^'+tab)}).waitFor();
   const tabs=page.locator('.workspace-navigation [role="tablist"]');
   for(const [width,height] of [[1024,768],[1280,800]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    const clipped=await tabs.evaluate(nav=>[...nav.querySelectorAll('[role="tab"]')].flatMap(button=>{
     const label=button.querySelector('.workspace-nav-label');
     if(!label)return [`${button.dataset.topLevelTab}: missing label`];
     const range=document.createRange();
     range.selectNodeContents(label);
     const box=button.getBoundingClientRect();
     const overflows=[...range.getClientRects()].some(rect=>rect.left<box.left-1||rect.right>box.right+1||rect.top<box.top-1||rect.bottom>box.bottom+1);
     return overflows?[button.dataset.topLevelTab]:[];
    }));
    assert.deepEqual(clipped,[],`${name} ${lang} ${width}×${height}: navigation labels fit their desktop tabs`);
    const footer=await footerLabels(page.locator('.workspace-sidebar-footer'));
    assert.deepEqual(footer.filter(control=>control.clipped||!control.hit),[],
     `${name} ${lang} ${width}×${height}: footer labels fit and their controls are reachable`);
   }
   await page.setViewportSize({width:1280,height:900});
   const filters=page.getByTestId('sidebar-filters-toggle');
   assert.equal((await filters.innerText()).trim(),t(lang,'projectFilters'));
   await filters.click();
   await page.getByTestId('project-role-filter-managed').filter({hasText:role}).waitFor();
   await filters.click();
   assert.equal(await page.locator('html').getAttribute('lang'),lang);
   assert.equal(await page.getByTestId('launch-effort-toggle').getAttribute('aria-label'),t(lang,'automaticEffort'));
   await search.fill('missing-language-project');
   await page.getByTestId('sidebar-empty-state').getByText(empty,{exact:true}).waitFor();
   assert.equal(await page.getByTestId('clear-project-search').getAttribute('aria-label'),clear);
   await page.getByTestId('sidebar-empty-clear-search').click();
   assert.equal(await search.inputValue(),'');
   const tools=page.locator('.workspace-sidebar-footer > details.workspace-tools');
   if(!await tools.evaluate(node=>node.open))await tools.locator(':scope > summary').click();
   const devices=page.getByTestId('workspace-tools-devices');
   const deviceSummary=devices.locator(':scope > summary');
   assert.equal(await deviceSummary.locator('.workspace-tool-group__title').innerText(),workspaceToolsCopy(lang).devices);
   if(!await devices.evaluate(node=>node.open))await deviceSummary.click();
   const legacyQr=page.getByTestId('legacy-qr-group');
   if(!await legacyQr.evaluate(node=>node.open))await legacyQr.locator(':scope > summary').click();
   const internet=page.getByTestId('open-internet-qr-remote-control');
   assert.equal((await tools.locator('.workspace-tools-advanced > summary').textContent())?.trim(),workspaceToolsCopy(lang).advanced);
   await internet.waitFor({state:'visible'});
   assert.equal(await internet.innerText(),t(lang,'internetRemoteBeta'));
   assert.equal(await page.getByTestId('open-qr-remote-control').count(),1,'LAN and internet controls remain separate');
   if(lang==='ko'){
    await internet.click();
    const remoteDialog=page.getByTestId('internet-qr-remote-control-dialog');
    await remoteDialog.waitFor();
    assert.equal(await page.getByTestId('qr-remote-control-dialog').count(),0);
    await page.keyboard.press('Escape');await remoteDialog.waitFor({state:'hidden'});
   }
   await tools.locator(':scope > summary').click();

  }
  reports=[{id:'fixture-phone-report',resolved:false}];
  for(const theme of ['gray','dark']){
   await page.evaluate(theme=>{
    localStorage.setItem('portmanager-lang','de');
    localStorage.setItem('agentstoz-appearance-theme',theme);
   },theme);
   await page.reload();
   await page.getByTestId('portal-errors-badge').waitFor();
   for(const [width,height] of [[1024,768],[1280,800]]){
    await page.setViewportSize({width,height});
    await page.locator('.workspace-shell[data-mobile="false"]').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const footer=page.locator('.workspace-sidebar-footer');
    const labels=await footerLabels(footer);
    assert.deepEqual(labels.map(control=>control.name),['tools','settings','phone report']);
    assert.deepEqual(labels.filter(control=>control.clipped||!control.hit),[],`${name} ${theme} ${width}: every footer control stays reachable with a report`);
    assert.ok(labels.every(control=>control.height<=64),`${name} ${theme} ${width}: a pending report must not compress buttons into tall stacks: ${JSON.stringify(labels)}`);
    const summary=footer.locator('details.workspace-tools > summary');
    const panel=footer.locator('details.workspace-tools > .workspace-tools-panel');
    await summary.press('Enter');
    await panel.waitFor({state:'visible'});
    const popupBox=await panel.boundingBox(),triggerBox=await summary.boundingBox();
    assert.ok(popupBox&&triggerBox&&popupBox.y+popupBox.height<=triggerBox.y,
     'the tool list opens above the translated footer');
    await summary.press('Escape');
    await panel.waitFor({state:'hidden'});
   }
  }
  const mobile=await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
  await mobile.addInitScript(()=>{
   localStorage.setItem('portmanager-setup-wizard-seen-v1','1');
   localStorage.setItem('agentstoz-voice-dock-folded','1');
   localStorage.setItem('portmanager-lang','de');
  });
  await mobile.route('**/*',fixtureRoute);
  const phone=await mobile.newPage();
  phone.on('pageerror',error=>errors.push(error.message));
  await phone.goto(origin);
  await phone.getByTestId('portal-errors-badge').waitFor();
  await phone.evaluate(()=>document.fonts.ready);
  const phoneFooter=phone.locator('.workspace-sidebar-footer');
  for(const button of [phoneFooter.locator('details.workspace-tools > summary'),phoneFooter.getByTestId('appearance-settings'),phoneFooter.getByTestId('portal-errors-badge')]){
   await button.tap({trial:true});
  }
  const phoneLabels=await footerLabels(phoneFooter);
  assert.ok(phoneLabels.every(control=>!control.clipped&&control.height>=44),'touch footer keeps clear labels and touch target sizes');
  await mobile.close();
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log(`${name}: seven languages update actual shell tabs, project roles, search states and accessibility labels`);
  await context.close();
 }finally{await browser.close();}
}
