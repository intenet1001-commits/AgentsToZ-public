/**
 * Workroom session footer, settings and ⌘K finder (ux-b, 2026-12-01), on the real pop-out page with a synthetic host:
 *  - the footer is one line (also at a ~380px split width), with exactly one memory entry point whose popover holds
 *    지금 기억하기 / 상태 확인 (workroom-save-check) / 설정, and no service names or raw transport errors in the page text;
 *  - the close dialog focuses 「저장하고 종료」 and 「저장 없이 종료」 has the danger style;
 *  - 워크룸 설정 shows 「불러오는 중」 while the effort state is pending and 「다시 시도」 when it failed;
 *  - ⌘K lists 「지난 대화」, preselects the first row, and ↓ + Enter resumes a past conversation with exactly one execute.
 * No CLI, AI, port 3001 or installed app.
 *
 *   bun tests/workroom-footer-memory-chip.e2e.mjs        (FOOTER_EVIDENCE_DIR=<dir> keeps the screenshots)
 */
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'agentstoz-footer-chip-'));
const shots=process.env.FOOTER_EVIDENCE_DIR||join(scratch,'evidence');await mkdir(shots,{recursive:true});
for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
const port=Number(process.env.FOOTER_VITE_PORT||9751);
const projects=[['proj-alpha-001','알파 서비스'],['proj-bravo-001','브라보 앱']].map(([targetId,label])=>({targetId,projectTargetId:targetId,label,scope:'main'}));
const at=new Date(Date.now()-3600_000).toISOString();
const session=(id,targetId,agent='codex')=>({id,targetId,agent,state:'running',createdAt:at,exitCode:null,cols:100,rows:28});
const live=[session('session-alpha-01','proj-alpha-001'),session('session-bravo-01','proj-bravo-001','claude')];
const record=(id,targetId,title,sessionId)=>({id,targetId,agent:'codex',accountId:'host-default',accountLabel:'현재 CLI 계정',title,createdAt:at,updatedAt:at,revision:1,archived:false,state:'ended',sessionId,binding:'verified'});
const saved=[record('conversation-pay-001','proj-alpha-001','결제 화면 정리','old-session-pay-01'),record('conversation-doc-001','proj-bravo-001','','old-session-doc-01')];
const resumed={...session('resumed-session-01','proj-alpha-001'),createdAt:new Date().toISOString()};
let vite,browser;const results=[];

function routeFor(origin,options,state){
  return async route=>{
    const url=new URL(route.request().url());if(url.origin!==origin){state.external.push(url.origin);return route.abort();}
    if(!url.pathname.startsWith('/api/'))return route.continue();
    const body=route.request().postDataJSON()??{};
    if(url.pathname==='/api/ports')return route.fulfill({json:projects.map((project,index)=>({id:project.targetId,name:project.label,folderPath:'/Users/fixture/project-'+index}))});
    if(url.pathname==='/api/agent-runtime/targets')return route.fulfill({json:{protocolVersion:'agentstoz-tasks-v2',complete:true,targets:projects.map(project=>({...project,branch:null,locked:false,worktreeCapable:false}))}});
    if(url.pathname==='/api/agent-dialogue/control')return route.fulfill({json:{success:true,inside:false,deviceId:'local-device-one',devices:[],unread:0,lastMessageAt:null}});
    if(url.pathname==='/api/agent-runtime/terminals/history'){
      state.history.push(body.operation);
      const base={protocolVersion:'workroom-history-v1',storeInstanceId:'history-store-instance-001'};
      if(body.operation==='list')return route.fulfill({json:{...base,records:body.archived?[]:saved,nextBefore:null}});
      if(body.operation==='resume.review')return route.fulfill({json:{...base,review:{id:'valid-review-id-001',available:true,reason:'',expiresAt:Date.now()+60000,revision:1}}});
      if(body.operation==='resume.execute'){state.executes.push(body.conversationId);state.sessions=[...state.sessions,resumed];return route.fulfill({json:{...base,resume:{state:'completed',session:resumed}}});}
      return route.fulfill({status:400,json:{error:'Unexpected history operation'}});
    }
    if(url.pathname!=='/api/agent-runtime/terminals')return route.fulfill({status:503,json:{error:'Fixture API blocked'}});
    if(body.operation==='activity')return route.fulfill({json:{activity:{bootId:'00000000-0000-4000-8000-0000000000c1',cursor:1,reset:!body.after,sessions:[],events:[]}}});
    if(body.operation==='seen')return route.fulfill({json:{seen:true}});
    if(body.operation==='list')return route.fulfill({json:{sessions:state.sessions}});
    if(body.operation==='workspace'){
      const action=body.workspace?.action;
      if(action==='workroom.effort'){
        state.effort++;
        if(options.effort==='pending')return; // never answered: the menu says it is loading
        return route.abort('failed');         // a network failure: the menu offers 「다시 시도」
      }
      if(options.save==='recovery'&&(action==='workroom.status'||action==='workroom.save')){
        // The host could not confirm the save: recovery-required for that request (review finding, 2026-12-01).
        const requestId=action==='workroom.save'?body.requestId:body.workspace.saveRequestId??null;state.saves+=action==='workroom.save'?1:0;
        return route.fulfill({json:{kind:'workspace',action,workroom:{sessionId:body.workspace.sessionId,initialized:true,lastSavedAt:new Date(Date.now()-210_000).toISOString(),
          context:{usedPercent:null,observedAt:null,source:'unavailable'},save:{requestId,state:requestId?'recovery-required':'idle',localSaved:false,backupSaved:false,message:requestId?'저장 완료를 확인하지 못했습니다. 복구 안내를 확인하세요.':''}}}});
      }
      if(options.save==='fail'&&action==='workroom.save'){state.saves++;return route.fulfill({status:503,json:{error:'Fixture workspace unsupported'}});}
      if(action==='workroom.status'||action==='workroom.save'){
        if(options.statusError)return route.fulfill({status:503,json:{error:options.statusError}});
        return route.fulfill({json:{kind:'workspace',action,workroom:{sessionId:body.workspace.sessionId,initialized:true,lastSavedAt:new Date(Date.now()-210_000).toISOString(),
          context:{usedPercent:null,observedAt:null,source:'unavailable'},save:{requestId:null,state:'idle',localSaved:false,backupSaved:false,message:'Supabase 백업 대기'}}}});
      }
      return route.fulfill({status:503,json:{error:'Fixture workspace unsupported'}});
    }
    const selected=state.sessions.find(item=>item.id===body.sessionId);
    if(body.operation==='read'&&selected)return route.fulfill({json:{session:selected,chunks:body.after?[]:[{seq:1,text:options.screen==='codex'?'Fixture terminal\r\n› \r\n\r\n  gpt-5.4 high · ~/fixture\r\n  42% context left\r\n':'Fixture terminal\r\n› '}],nextCursor:1,truncated:false,hasMore:false}});
    if(selected)return route.fulfill({json:{session:selected}});
    if(body.operation==='accounts')return route.fulfill({json:{accounts:{agent:body.agent,selectedAccountId:'host-default',items:[{id:'host-default',agent:body.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}]}}});
    return route.fulfill({status:400,json:{error:'Unexpected terminal request'}});
  };
}

// ux-a (2026-12-01): on the desk rail (a pop-out >= 880px wide) 워크룸 설정 sits in the header's 「⋯」 menu; open it first.
async function openSettings(page){
  const menu=page.getByTestId('workroom-header-menu');
  if(await menu.count()&&!await page.getByTestId('workroom-settings').locator('summary').isVisible().catch(()=>false)){await menu.click();await page.getByTestId('workroom-settings').waitFor();}
  await page.getByTestId('workroom-settings').locator('summary').click();
}
async function openPopout(viewport,options){
  const context=await browser.newContext({viewport,serviceWorkers:'block'});
  const state={external:[],errors:[],history:[],executes:[],effort:0,saves:0,sessions:[...live]};
  await context.addInitScript(()=>{
    const now=Date.now();
    try{localStorage.setItem('agentstoz-workroom-request-preview',JSON.stringify({'old-session-pay-01':{first:'결제 화면의 버튼 순서를 정리해 줘',last:'결제 버튼 색만 바꿔 줘',at:now-2},'old-session-doc-01':{first:'README 설치 절차를 다시 써 줘',last:'README 설치 절차를 다시 써 줘',at:now-1}}));}catch{}
    window.open=()=>{window.__opened=(window.__opened||0)+1;return null;};
  });
  await context.route('**/*',routeFor(origin,options,state));
  const page=await context.newPage();page.on('pageerror',error=>state.errors.push(error.message));
  await page.goto(origin+'/?workroom-popout=1&session=session-alpha-01&target=proj-alpha-001&agent=codex&bypass=0');
  await page.getByTestId('workroom-session-footer').waitFor({timeout:20_000}).catch(async error=>{throw new Error(`${error.message} errors=${JSON.stringify(state.errors)}\n${(await page.locator('body').innerText()).slice(0,1200)}`);});
  return {context,page,state};
}

async function assertOneLine(page,label){
  const box=await page.evaluate(()=>{
    const footer=document.querySelector('[data-testid="workroom-session-footer"]');
    const height=selector=>footer.querySelector(selector)?.getBoundingClientRect().height??0;
    return {footer:footer.getBoundingClientRect().height,line:height('.workroom-footer-line'),chip:height('[data-testid="workroom-memory-chip"]'),
      alert:height('[data-testid="workroom-memory-alert"]')};
  });
  assert.ok(box.line<=box.chip+8,`${label}: the footer line is one row (line ${box.line}px, chip ${box.chip}px)`);
  assert.ok(box.footer<=box.line+box.alert+24,`${label}: only the memory notice may sit below the controls (footer ${box.footer}px)`);
  return box;
}

let origin;
try{
  vite=await createServer({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',plugins:[{name:'deny-live-api',configureServer(server){server.middlewares.use((request,response,next)=>{if(!request.url?.startsWith('/api/'))return next();response.statusCode=503;response.end('Unmocked fixture API rejected');});}}],server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},watch:null,hmr:false,ws:false}});
  await vite.listen();origin=`http://127.0.0.1:${port}`;
  browser=await chromium.launch({headless:true});

  // A. 1280x800: a raw transport error, effort pending.
  {
    const {context,page,state}=await openPopout({width:1280,height:800},{statusError:'Fixture workspace unsupported',effort:'pending'});
    const footer=page.getByTestId('workroom-session-footer');
    await page.waitForFunction(()=>document.querySelector('[data-testid="workroom-memory-chip"]')?.dataset.state==='error',undefined,{timeout:10_000}).catch(async error=>{await page.screenshot({path:join(shots,'debug-a.png')});throw new Error(`${error.message} chip=${await page.getByTestId('workroom-memory-chip').evaluate(e=>e.dataset.state+' '+e.textContent).catch(()=>'none')} errors=${JSON.stringify(state.errors)}`);});
    await assertOneLine(page,'1280 error');
    const memoryAlert=footer.getByTestId('workroom-memory-alert');
    assert.match(await memoryAlert.innerText(),/이 화면에서는 기억 상태를 확인할 수 없습니다/);
    assert.equal(await footer.getByTestId('workroom-memory-chip').count(),1,'one memory entry point');
    assert.equal(await footer.locator('button:visible').filter({hasText:'기억'}).count(),1,'no other memory button in the footer');
    assert.equal(await footer.getByText('확인 불가').count(),0,'unknown values show nothing');
    await footer.getByTestId('workroom-memory-chip').click();
    const popover=page.getByTestId('workroom-memory-popover');await popover.waitFor();
    assert.equal(await memoryAlert.isVisible(),false,'the open popover replaces the collapsed notice');
    await popover.getByRole('button',{name:'지금 기억하기',exact:true}).waitFor();
    await popover.getByTestId('workroom-save-check').waitFor();
    await popover.getByRole('button',{name:'설정',exact:true}).waitFor();
    assert.match(await popover.innerText(),/이 화면에서는 기억 상태를 확인할 수 없습니다/);
    assert.match(await page.getByTestId('workroom-save-blocked').innerText(),/확인한 뒤/,'a disabled action says why in visible text');
    const text=await page.locator('body').innerText();
    assert.ok(!/Supabase/i.test(text),'no service name in the page text');
    assert.ok(!text.includes('Fixture workspace unsupported'),'the raw error stays behind 자세히');
    await page.screenshot({path:join(shots,'footer-1280-memory-popover.png')});
    await page.keyboard.press('Escape');
    await openSettings(page);
    await page.getByTestId('workroom-effort-loading').waitFor();
    assert.match(await page.getByTestId('workroom-settings').innerText(),/불러오는 중/);
    // Inside ux-a's 「⋯」 menu too, the settings body is placed under its own summary (not the window's corner).
    await page.waitForFunction(()=>{const d=document.querySelector('[data-testid="workroom-settings"]'),b=d?.querySelector('.workroom-settings-body');return !!b&&b.getBoundingClientRect().top>=d.querySelector('summary').getBoundingClientRect().bottom;},undefined,{timeout:5_000});
    await page.screenshot({path:join(shots,'settings-1280-loading.png')});
    await page.keyboard.press('Escape');

    // ⌘K: live sessions, then 「지난 대화」; the first row is preselected; ↓ to a past one, Enter resumes it once.
    await page.locator('body').click({position:{x:5,y:5}});
    await page.keyboard.press('Meta+K');
    const finder=page.locator('dialog.ai-terminal-session-finder[open]');await finder.waitFor();
    await finder.getByTestId('workroom-finder-past-heading').waitFor();
    assert.equal(await finder.getByTestId('workroom-finder-past').count(),2,'two past conversations');
    const input=finder.getByRole('combobox');
    // wr-actions (2026-12-01): the rail's finder also lists the session's actions between live sessions and 지난 대화.
    assert.equal(await input.getAttribute('aria-label'),'세션·동작·지난 대화 찾기');
    const options=finder.getByRole('option');
    assert.equal(await options.first().getAttribute('aria-selected'),'true','the first row is preselected');
    assert.equal(await input.getAttribute('aria-activedescendant'),await options.first().getAttribute('id'));
    assert.match(await finder.getByTestId('workroom-finder-past').first().innerText(),/결제 화면의 버튼 순서를 정리해 줘/,'the first line of the request');
    await page.screenshot({path:join(shots,'finder-1280-past.png')});
    // M5-5 (D2): with no query the past conversations come right after the running sessions, before the actions, and the
    // first one is in the dialog's visible area: ⌘K → click (or ↓ … Enter) = 2 steps to resume.
    const kinds=await options.evaluateAll(els=>els.map(el=>el.getAttribute('data-kind')));
    assert.ok(kinds.lastIndexOf('past')>=0&&kinds.lastIndexOf('past')<kinds.indexOf('action'),`order ${kinds.join(',')}`);
    const firstPast=await finder.getByTestId('workroom-finder-past').first().boundingBox(),dialogBox=await finder.boundingBox();
    assert.ok(firstPast&&dialogBox&&firstPast.y>=dialogBox.y&&firstPast.y+firstPast.height<=dialogBox.y+dialogBox.height,'the first past conversation is on screen');
    const liveCount=await finder.locator('[role="option"][data-kind="live"]').count();
    for(let step=0;step<liveCount;step++)await input.press('ArrowDown');
    const activeId=await input.getAttribute('aria-activedescendant');
    assert.equal(await page.locator(`[id="${activeId}"]`).getAttribute('data-kind'),'past','↓ reaches the first past conversation');
    await input.press('Enter');
    await finder.waitFor({state:'hidden',timeout:10_000});
    assert.deepEqual(state.executes,['conversation-pay-001'],'exactly one resume execute');
    assert.equal(state.history.filter(op=>op==='resume.review').length,1);
    await page.waitForFunction(()=>document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-session-id')==='resumed-session-01',undefined,{timeout:10_000});
    assert.equal(await page.evaluate(()=>window.__opened||0),0,'resuming never leaves the Workroom window');
    await page.screenshot({path:join(shots,'finder-1280-resumed.png')});
    assert.deepEqual(state.errors,[]);assert.deepEqual(state.external,[]);
    results.push({viewport:'1280x800',checks:['one-line','one-memory-entry','popover-actions','plain-copy','disabled-reason','settings-loading','finder-past-group','finder-preselect','finder-resume-once']});
    await context.close();
  }
  // B. 1000x700: saved 3 minutes ago, a host message naming a service, effort failed; the close dialog.
  {
    const {context,page,state}=await openPopout({width:1000,height:700},{effort:'fail'});
    const chip=page.getByTestId('workroom-memory-chip');
    await page.waitForFunction(()=>/저장됨 · 3분 전/.test(document.querySelector('[data-testid="workroom-memory-chip"]')?.textContent??''),undefined,{timeout:10_000}).catch(async error=>{await page.screenshot({path:join(shots,'debug-b.png')});throw new Error(`${error.message} chip=${await chip.evaluate(e=>e.dataset.state+' '+e.textContent).catch(()=>'none')} popover=${await page.getByTestId('workroom-memory-popover').textContent()} errors=${JSON.stringify(state.errors)}`);});
    await assertOneLine(page,'1000 saved');
    await chip.click();await page.getByTestId('workroom-memory-popover').waitFor();
    assert.match(await page.getByTestId('workroom-memory-popover').innerText(),/원격 백업 대기/);
    assert.ok(!/Supabase/i.test(await page.locator('body').innerText()),'no service name in the page text');
    await page.screenshot({path:join(shots,'footer-1000-saved.png')});
    await page.keyboard.press('Escape');
    // A split pane about 380px wide: still one line.
    await page.evaluate(()=>{const footer=document.querySelector('[data-testid="workroom-session-footer"]');footer.style.width='380px';footer.style.maxWidth='380px';});
    await assertOneLine(page,'380 split');
    await page.evaluate(()=>{const footer=document.querySelector('[data-testid="workroom-session-footer"]');footer.style.width='';footer.style.maxWidth='';});
    await openSettings(page);
    await page.getByTestId('workroom-effort-load-failed').waitFor({timeout:12_000});
    assert.match(await page.getByTestId('workroom-settings').innerText(),/다시 시도/);
    // The menu sits under its button (placed again when its content changes size).
    await page.waitForFunction(()=>{const d=document.querySelector('[data-testid="workroom-settings"]'),b=d?.querySelector('.workroom-settings-body');return !!b&&b.getBoundingClientRect().top>=d.querySelector('summary').getBoundingClientRect().bottom;},undefined,{timeout:5_000});
    await page.screenshot({path:join(shots,'settings-1000-failed.png')});
    await page.keyboard.press('Escape');
    await page.getByTestId('workroom-session-close').click();
    const dialog=page.locator('dialog.workroom-exit-dialog[open]');await dialog.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'저장하고 종료','the close dialog opens on 저장하고 종료');
    assert.ok((await dialog.getByRole('button',{name:'저장 없이 종료',exact:true}).getAttribute('class')).includes('ai-terminal-btn--danger'));
    const title=await dialog.locator('h3').evaluate(element=>({size:parseFloat(getComputedStyle(element).fontSize),weight:Number(getComputedStyle(element).fontWeight)}));
    assert.ok(title.size>=15&&title.size<=16&&title.weight>=700,`title 15–16px bold: ${JSON.stringify(title)}`);
    await page.screenshot({path:join(shots,'close-dialog-1000.png')});
    await dialog.getByRole('button',{name:'취소',exact:true}).click();
    assert.deepEqual(state.errors,[]);assert.deepEqual(state.external,[]);
    results.push({viewport:'1000x700',checks:['saved-ago','one-line','plain-copy','one-line-380','settings-retry','close-focus','close-danger','close-title']});
    await context.close();
  }
  // D. Review finding: a save the host could not confirm (recovery-required) is 「확인 필요」, never 「저장 중…」 or a green 「저장됨」.
  {
    const {context,page,state}=await openPopout({width:1280,height:800},{save:'recovery',effort:'fail'});
    const chip=page.getByTestId('workroom-memory-chip');
    await page.waitForFunction(()=>/저장됨/.test(document.querySelector('[data-testid="workroom-memory-chip"]')?.textContent??''),undefined,{timeout:10_000});
    await chip.click();await page.getByTestId('workroom-save-now').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid="workroom-memory-chip"]')?.dataset.state==='check',undefined,{timeout:10_000})
      .catch(async error=>{throw new Error(`${error.message} chip=${await chip.evaluate(e=>e.dataset.state+' '+e.textContent)}`);});
    assert.equal(state.saves,1,'one save request');
    const popover=page.getByTestId('workroom-memory-popover');
    assert.match(await popover.innerText(),/저장 완료를 확인하지 못했습니다/,'the host message is in the popover');
    assert.ok(!/기다리는 중/.test(await page.getByTestId('workroom-save-blocked').innerText()),'not 「기다리는 중」 for a recovery state');
    assert.equal(await page.getByTestId('workroom-save-now').isDisabled(),true,'no new attempt over an unconfirmed one');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(3500); // a status poll later the chip still asks to check
    assert.equal(await chip.getAttribute('data-state'),'check');
    assert.match(await chip.innerText(),/기억: 확인 필요/);
    assert.ok(!/저장 중|저장됨/.test(await chip.innerText()),'neither 「저장 중…」 nor a green 「저장됨」');
    await page.screenshot({path:join(shots,'footer-1280-recovery.png')});
    assert.deepEqual(state.errors,[]);
    results.push({viewport:'1280x800',checks:['recovery-chip-check','recovery-message-in-popover','recovery-no-waiting-hint','recovery-stays-after-poll']});
    await context.close();
  }
  // E. Review finding: a save whose transport failed maps the raw error to Korean (raw behind 자세히) and is not 「저장 중…」.
  {
    const {context,page,state}=await openPopout({width:1280,height:800},{save:'fail',effort:'fail'});
    const chip=page.getByTestId('workroom-memory-chip');
    await page.waitForFunction(()=>/저장됨/.test(document.querySelector('[data-testid="workroom-memory-chip"]')?.textContent??''),undefined,{timeout:10_000});
    await chip.click();await page.getByTestId('workroom-save-now').click();
    const alert=page.getByTestId('workroom-memory-popover').getByRole('alert');await alert.waitFor({timeout:10_000});
    assert.match(await alert.innerText(),/이 화면에서는 기억 상태를 확인할 수 없습니다\. 결과를 확인하기 전에는 다시 보내지 않습니다\./);
    assert.ok(!(await page.locator('body').innerText()).includes('Fixture workspace unsupported'),'the raw error stays behind 자세히');
    await alert.locator('details summary').click();
    assert.match(await alert.locator('details code').innerText(),/Fixture workspace unsupported/,'the raw text is kept behind 자세히');
    assert.equal(await chip.getAttribute('data-state'),'check');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(3500); // the status poll answers without naming the request: still unknown, never 「저장 중…」
    assert.equal(await chip.getAttribute('data-state'),'check');
    assert.equal(state.saves,1,'the unknown save is never sent again');
    await page.screenshot({path:join(shots,'footer-1280-save-failed.png')});
    assert.deepEqual(state.errors,[]);
    results.push({viewport:'1280x800',checks:['save-error-mapped','save-raw-behind-detail','save-unknown-chip-check','no-resend']});
    await context.close();
  }
  // F. Review finding: a realistic Codex footer (context, model/effort, 모델·에포트 변경) stays one line at ~380px.
  {
    const {context,page,state}=await openPopout({width:1000,height:700},{screen:'codex',effort:'fail'});
    await page.getByTestId('workroom-context-usage').waitFor({timeout:10_000});
    await page.getByTestId('workroom-cli-info').waitFor({timeout:10_000});
    await page.waitForFunction(()=>/저장됨/.test(document.querySelector('[data-testid="workroom-memory-chip"]')?.textContent??''),undefined,{timeout:10_000});
    const command=page.locator('[data-testid^="workroom-model-command-"]');
    assert.ok(await command.count()>=1,'the model command is present');
    await assertOneLine(page,'1000 codex');
    await page.evaluate(()=>{const footer=document.querySelector('[data-testid="workroom-session-footer"]');footer.style.width='380px';footer.style.maxWidth='380px';});
    const narrow=await assertOneLine(page,'380 codex');
    console.log(`380px Codex footer: ${JSON.stringify(narrow)}`);
    for(const id of ['workroom-context-usage','workroom-memory-chip','workroom-session-close'])assert.ok(await page.getByTestId(id).isVisible(),`${id} stays visible at 380px`);
    assert.ok(await command.first().isVisible(),'the model command stays visible at 380px');
    const clipped=await page.evaluate(()=>{const footer=document.querySelector('[data-testid="workroom-session-footer"]').getBoundingClientRect();return [...document.querySelectorAll('[data-testid="workroom-session-footer"] .workroom-footer-line button')].filter(b=>b.offsetParent).map(b=>b.getBoundingClientRect()).some(r=>r.right>footer.right+1||r.left<footer.left-1);});
    assert.equal(clipped,false,'no footer control is cut off at 380px');
    await page.screenshot({path:join(shots,'footer-380-codex.png')});
    assert.deepEqual(state.errors,[]);
    results.push({viewport:'1000x700@380',checks:['codex-one-line-1000','codex-one-line-380','controls-visible-380']});
    await context.close();
  }
  // C. 1280x800 for the before/after comparison.
  {
    const {context,page}=await openPopout({width:1280,height:800},{effort:'fail'});
    await page.waitForFunction(()=>/저장됨/.test(document.querySelector('[data-testid="workroom-memory-chip"]')?.textContent??''),undefined,{timeout:10_000});
    await page.screenshot({path:join(shots,'popout-1280-after.png')});
    await context.close();
  }
  await writeFile(join(shots,'footer-memory-chip-results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({passed:results.length,failed:0,results,evidence:shots},null,2));
}catch(error){console.error(error);process.exitCode=1;}
finally{await browser?.close();await vite?.close();if(!process.env.FOOTER_EVIDENCE_DIR)await rm(scratch,{recursive:true,force:true});}
