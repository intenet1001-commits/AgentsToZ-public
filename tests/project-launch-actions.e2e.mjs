/** Real React, fixture-only callbacks. No host API, project, CLI or AI is accessed.
 * PROJECT_LAUNCH_TEST_ORIGIN=http://127.0.0.1:9017 node tests/project-launch-actions.e2e.mjs [chromium|webkit]
 * WebKit (2026-12-06, first run there): WebKit draws the native <select> menulist at its own height and ignores min-height
 * (23px here), so in WebKit only the <select> is left out of the 44px height rule and its height is written to the results.
 * Every button keeps the rule in both engines. That select height predates this script's WebKit run; it is not fixed here.
 */
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
const origin=process.env.PROJECT_LAUNCH_TEST_ORIGIN||'http://127.0.0.1:9017';
assert.equal(new URL(origin).hostname,'127.0.0.1');
assert.notEqual(new URL(origin).port,'3001','Never run against the installed sidecar');
const read=async path=>{const response=await fetch(origin+path);assert.equal(response.status,200);return response.text();};
const [source,main]=await Promise.all([read('/src/ProjectLaunchActions.tsx'),read('/src/main.tsx')]);
const react=source.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom=main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react&&reactDom);
const html=`<!doctype html><html data-app-theme="gray"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:12px;font:14px var(--font-sans,system-ui);background:var(--bg-base);color:var(--text-primary)}#root{max-width:800px;margin:0 auto}button:disabled{cursor:default;opacity:.55}</style><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const React=(await import(${JSON.stringify(react)})).default;
const {createRoot}=(await import(${JSON.stringify(reactDom)})).default;
await import('/src/appearanceTokens.css');
const {ProjectLaunchActions}=await import('/src/ProjectLaunchActions.tsx');
const root=createRoot(document.getElementById('root'));
// The measured 3호 state (src/desktopAppFreshness.ts): the running Codex app predates the update it already downloaded.
const STALE={agent:'codex',state:'stale',label:'Codex 앱',pid:47721,runningSinceMs:1793744397000,reasons:['update-pending'],runningVersion:'24141',
 installedVersion:'26.1027.61615',pendingVersion:'26.1029.61003',pendingSinceMs:1793918221000,restartable:true,
 notice:'Codex 앱이 11월 4일부터 켜져 있어 11월 6일에 받아 둔 새 버전(26.1029.61003)이 아직 적용되지 않았습니다. 앱을 다시 시작하기 전에는 새 버전·새 모델이 보이지 않을 수 있습니다.'};
window.fixture={loads:[],workroom:[],codex:[],codexNew:[],newResult:null,restarts:[],confirms:[],confirmAnswer:false,failWorkroom:false,hold:false,release:null,holdWorkroom:false,releaseWorkroom:null,windowsRegistrationRequired:false,mount(project,state='none',appAvailable=true,stale=false,options={}){
const current=this;root.render(React.createElement(ProjectLaunchActions,{projectKey:project,testId:'launch',...options,
loadCodex:async()=>{current.loads.push({project,state});return{recentState:state,appAvailable,manualProjectRegistrationRequired:current.windowsRegistrationRequired,...(stale?{appFreshness:STALE}:{})};},
onCodexNew:async()=>{current.codexNew.push({project});return current.newResult??{mode:'new',projectApplied:true};},
onRestartApp:async target=>{current.restarts.push({project,pid:target.pid});return{status:'unknown',message:'Codex 앱을 다시 열었지만 새 버전 적용은 확인하지 못했습니다 · fixture'};},
confirm:async message=>{current.confirms.push(message);return current.confirmAnswer;},
onWorkroom:async agent=>{current.workroom.push({project,agent});if(current.failWorkroom)throw Error('CLI 설치를 확인하세요 · fixture');if(current.holdWorkroom)await new Promise(resolve=>{current.releaseWorkroom=resolve;});},
onCodex:async()=>{current.codex.push({project});if(current.hold)await new Promise(resolve=>{current.release=resolve;});return{mode:state==='found'?'reopened':'prepared',projectConfirmed:true,deliveryRequested:true,selectionVerified:false};}}));
}};window.fixture.mount('project-A');
</script></html>`;
const engine=process.argv[2]??'chromium';
assert.ok(['chromium','webkit'].includes(engine),`unknown engine ${engine}`);
const browser=await (engine==='webkit'?webkit:chromium).launch({headless:true});
const suffix=engine==='chromium'?'':'-'+engine;
const selectHeights=[];
const output=new URL('../output/playwright/',import.meta.url);await mkdir(output,{recursive:true});
const results=[];
try{
for(const width of [375,1024]){
  const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
  const unexpected=[],errors=[];
  let hermesClaude=true;
  await context.route('**/*',route=>{const url=new URL(route.request().url());
    // 「Hermes · Claude」/「Hermes · Codex」 (src/hermesVariants.ts): this Mac's own items, read from the local sidecar.
    // Claude has a credential here and Codex does not, so the dropdown must show one offered and one refused.
    if(url.pathname==='/api/agent-runtime/hermes-variants')return route.fulfill({json:{checked:true,sessions:[],items:[
     {variant:'claude',provider:'anthropic',model:'claude-opus-5-5',available:hermesClaude},
     {variant:'codex',provider:'openai-codex',model:'gpt-6.1-sol',available:!hermesClaude}]}});
    if(url.origin!==origin||url.pathname.startsWith('/api/')){unexpected.push(url.pathname);return route.abort();}
    if(url.pathname==='/__project-launch-fixture')return route.fulfill({contentType:'text/html',body:html});
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',error=>{errors.push(error.message);console.error('Fixture browser error:',error.message);});
  await page.goto(origin+'/__project-launch-fixture');
  const codex=page.getByTestId('launch-codex'),workroom=page.getByTestId('launch-workroom');
  await page.getByRole('button',{name:'Mac의 Codex 앱에서 처음 열기',exact:true}).waitFor({timeout:10000});
  assert.deepEqual(await page.evaluate(()=>[fixture.workroom.length,fixture.codex.length]),[0,0],'mount never launches');
  assert.match(await page.getByTestId('launch').textContent(),/고정 안내문을 1회/);
  await page.getByRole('combobox').selectOption('claude');
  await page.evaluate(()=>{fixture.failWorkroom=true;});await workroom.click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.workroom),[{project:'project-A',agent:'claude'}]);
  await page.getByRole('combobox').selectOption('hermes');
  assert.match(await page.getByRole('alert').textContent(),/CLI 설치/,'error survives rerender');
  await page.evaluate(()=>{fixture.failWorkroom=false;});await workroom.click();
  await page.getByRole('alert').waitFor({state:'hidden'});
  await codex.click();await page.getByRole('button',{name:'Mac의 Codex 앱에서 이어 열기',exact:true}).waitFor();
  assert.match(await page.getByRole('status').textContent(),/열기 요청을 보냈습니다/);
  assert.deepEqual(await page.evaluate(()=>fixture.codex),[{project:'project-A'}]);
  await page.evaluate(()=>fixture.mount('project-B','found'));await page.getByRole('button',{name:'Mac의 Codex 앱에서 이어 열기',exact:true}).waitFor();
  await codex.click();await page.getByRole('status').waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.codex.at(-1)),{project:'project-B'});
  await page.evaluate(()=>fixture.mount('project-C','unavailable'));await page.getByRole('button',{name:'Codex 연결 다시 확인',exact:true}).waitFor();
  const before=await page.evaluate(()=>({loads:fixture.loads.length,codex:fixture.codex.length}));await codex.click();
  await page.waitForFunction(count=>fixture.loads.length>count,before.loads);
  assert.equal(await page.evaluate(()=>fixture.codex.length),before.codex,'unknown only rechecks metadata');
  await page.evaluate(()=>{fixture.windowsRegistrationRequired=true;fixture.mount('windows-ops');});
  const registrationCheck=page.getByRole('button',{name:'Codex에 폴더 추가 후 확인',exact:true});
  await registrationCheck.waitFor();
  assert.match(await page.getByTestId('launch').textContent(),/프로젝트 추가에서 이 프로젝트의 기존 폴더/);
  assert.equal(await workroom.isEnabled(),true);
  const beforeRegistration=await page.evaluate(()=>[fixture.codex.length,fixture.codexNew.length]);
  await page.evaluate(()=>{fixture.windowsRegistrationRequired=false;});
  await registrationCheck.click();
  await page.getByRole('button',{name:'Mac의 Codex 앱에서 처음 열기',exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>[fixture.codex.length,fixture.codexNew.length]),beforeRegistration,'registration check never launches Codex');
  await page.evaluate(()=>{fixture.hold=true;fixture.mount('project-D','none');});await page.getByRole('button',{name:'Mac의 Codex 앱에서 처음 열기',exact:true}).waitFor();
  await codex.evaluate(button=>{button.click();button.click();});await page.waitForFunction(()=>fixture.release!==null);
  assert.equal(await page.evaluate(()=>fixture.codex.filter(c=>c.project==='project-D').length),1,'rapid duplicate dispatch coalesces');
  await page.evaluate(()=>fixture.mount('project-E','found'));await page.getByRole('button',{name:'Mac의 Codex 앱에서 이어 열기',exact:true}).waitFor();
  await page.evaluate(()=>{fixture.hold=false;fixture.release();});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('status').count(),0,'late project-D response cannot claim project-E ready');
  await page.evaluate(()=>fixture.mount('project-F','none',false));await page.getByRole('button',{name:'Mac의 Codex 앱 준비',exact:true}).waitFor();
  assert.equal(await codex.isDisabled(),true);assert.equal(await workroom.isEnabled(),true,'missing Codex app does not block Workroom');
  await page.evaluate(()=>fixture.mount('project-G','none'));await page.getByRole('button',{name:'Mac의 Codex 앱에서 처음 열기',exact:true}).waitFor();
  assert.equal(await page.getByTestId('launch-codex-new').count(),0,'first open has no separate new-chat button');
  // 「이어 열기」 continues the latest thread; 「새 대화」 is the separate mode-new path, and its result says new.
  await page.evaluate(()=>fixture.mount('project-H','found'));await page.getByRole('button',{name:'Mac의 Codex 앱에서 이어 열기',exact:true}).waitFor();
  assert.match(await codex.getAttribute('title'),/새 대화가 아닙니다/);
  const codexBefore=await page.evaluate(()=>fixture.codex.length);
  await page.getByRole('button',{name:'Codex 앱에서 새 대화',exact:true}).click();await page.getByRole('status').waitFor();
  assert.match(await page.getByRole('status').textContent(),/새 Codex 대화를 Mac 앱에 열도록 요청했습니다/);
  assert.deepEqual(await page.evaluate(()=>fixture.codexNew),[{project:'project-H'}]);
  assert.equal(await page.evaluate(()=>fixture.codex.length),codexBefore,'new chat never reopens the latest thread');
  await codex.click();await page.getByText('이어서 열도록',{exact:false}).waitFor();
  assert.match(await page.getByRole('status').textContent(),/새 대화가 아니라 이 프로젝트의 기존/);
  // An unconfirmed new chat reports the server's projectNote as is — one sentence, never 「…않았습니다..」.
  const newNote='등록된 프로젝트 선택은 확인했지만, 새 채팅의 프로젝트 소속과 작업 폴더는 아직 확인되지 않았습니다.';
  await page.evaluate(note=>{fixture.newResult={mode:'new',projectApplied:false,projectNote:note};},newNote);
  await page.getByRole('button',{name:'Codex 앱에서 새 대화',exact:true}).click();await page.getByText('새 채팅의 프로젝트 소속',{exact:false}).waitFor();
  assert.equal((await page.getByRole('status').textContent()).trim(),newNote);
  await page.evaluate(()=>{fixture.newResult=null;});
  // Stale app: said plainly; the restart asks first, a declined question sends nothing, a yes sends exactly one request.
  await page.evaluate(()=>{fixture.confirmAnswer=false;fixture.mount('project-I','found',true,true);});
  const notice=page.getByTestId('launch-app-freshness');await notice.waitFor();
  assert.match(await notice.textContent(),/Codex 앱이 11월 4일부터 켜져 있어 11월 6일에 받아 둔 새 버전\(26\.1029\.61003\)이 아직 적용되지 않았습니다/);
  const restart=page.getByRole('button',{name:'Codex 앱 다시 시작',exact:true});
  assert.deepEqual(await page.evaluate(()=>[fixture.restarts.length,fixture.confirms.length]),[0,0],'mount never restarts or asks');
  await restart.click();await page.waitForFunction(()=>fixture.confirms.length===1);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(()=>fixture.restarts.length),0,'declined confirmation sends nothing');
  assert.match(await page.evaluate(()=>fixture.confirms[0]),/Codex 앱을 종료한 뒤 다시 열까요\?/);
  await page.evaluate(()=>{fixture.confirmAnswer=true;});await restart.click();
  await page.getByTestId('launch-app-freshness-result').waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.restarts),[{project:'project-I',pid:47721}]);
  assert.equal(await page.getByTestId('launch-app-freshness-result').getAttribute('data-restart-status'),'unknown');
  assert.match(await page.getByTestId('launch-app-freshness-result').textContent(),/새 버전 적용은 확인하지 못했습니다/);
  await page.evaluate(()=>{fixture.confirmAnswer=false;fixture.mount('project-J','found',true,true);});await page.getByRole('button',{name:'Codex 앱 다시 시작',exact:true}).waitFor();
  await page.waitForFunction(()=>fixture.loads.some(load=>load.project==='project-J'));await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByTestId('launch-app-freshness-result').count(),0,'a restart result never carries over to another project');
  for(const theme of ['gray','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.appTheme=theme,theme);await page.evaluate(()=>document.fonts.ready);
    const rects=await page.locator('#root button,#root select').evaluateAll(elements=>elements.map(element=>{const r=element.getBoundingClientRect();return{tag:element.tagName.toLowerCase(),x:r.x,right:r.right,height:r.height};}));
    const nativeSelect=r=>engine==='webkit'&&r.tag==='select';
    assert.ok(rects.every(r=>(r.height>=44||nativeSelect(r))&&r.x>=0&&r.right<=innerWidthForTest(width)),JSON.stringify(rects));
    for(const r of rects)if(nativeSelect(r))selectHeights.push({width,theme,height:r.height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow');
    assert.ok(await page.locator('#root button').evaluateAll(buttons=>buttons.every(button=>{const style=getComputedStyle(button);return parseFloat(style.borderTopWidth)>0&&style.fontFamily===getComputedStyle(document.body).fontFamily;})),'shared token borders and inherited font resolve');
    await page.screenshot({path:new URL(`project-launch-${width}-${theme}${suffix}.png`,output).pathname,fullPage:true});
  }
  // M4 ⑤: the AI starts as the 「워크룸 새 세션 AI」 setting and follows it until picked here; a worktree row (oneClick)
  // has one button per AI — the default first under the primary test ID — and one press starts exactly that AI.
  const setDefault=choice=>page.evaluate(choice=>{localStorage.setItem('agentstoz-workroom-default-agent',choice);window.dispatchEvent(new CustomEvent('agentstoz-workroom-default-agent',{detail:choice}));},choice);
  await setDefault('claude');
  await page.evaluate(()=>fixture.mount('project-K','none',true,false,{key:'K'}));await page.getByRole('combobox').waitFor();
  assert.equal(await page.getByRole('combobox').inputValue(),'claude','the default AI is chosen');
  await setDefault('agy');await page.waitForFunction(()=>document.querySelector('select').value==='agy');
  await page.getByRole('combobox').selectOption('hermes');await setDefault('codex');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('combobox').inputValue(),'hermes','a pick here is not overridden by the setting');
  await setDefault('claude');
  await page.evaluate(()=>fixture.mount('project-L','none',true,false,{key:'L',oneClick:true,shown:choice=>choice!=='agy'}));
  await page.locator('[data-choice]').first().waitFor();
  assert.equal(await page.getByRole('combobox').count(),0,'oneClick has no AI list');
  assert.deepEqual(await page.locator('[data-choice]').evaluateAll(buttons=>buttons.map(button=>[button.dataset.choice,button.dataset.testid])),
    [['claude','launch-workroom'],['codex','launch-workroom-codex'],['hermes','launch-workroom-hermes']]);
  // Review 2026-12-05: each button is named by its visible text (label in name), and only the pressed one says it connects.
  for(const name of ['워크룸 · Claude Code','워크룸 · Codex CLI','워크룸 · Hermes'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),1,`no button named 「${name}」`);
  await page.evaluate(()=>{fixture.holdWorkroom=true;});
  await page.getByTestId('launch-workroom-codex').click();
  await page.waitForFunction(()=>typeof fixture.releaseWorkroom==='function');
  assert.equal((await page.getByTestId('launch-workroom-codex').textContent()).trim(),'워크룸 · Codex CLI 연결 중…');
  assert.equal(await page.getByTestId('launch-workroom-codex').getAttribute('aria-busy'),'true');
  assert.equal((await page.getByTestId('launch-workroom').textContent()).trim(),'워크룸 · Claude Code','an AI that was not pressed said it was connecting');
  assert.equal(await page.getByTestId('launch-workroom').getAttribute('aria-busy'),null);
  await page.evaluate(()=>{fixture.holdWorkroom=false;fixture.releaseWorkroom();fixture.releaseWorkroom=null;});
  await page.waitForFunction(()=>!document.querySelector('[aria-busy="true"]'));
  assert.equal(await page.getByTestId('launch-hermes-variant').count(),0,'no unavailable AI is shown yet');
  // 「⋯」 goes away when pressed: the first AI it revealed takes the focus, not <body>.
  await page.getByTestId('launch-workroom-more').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.activeElement?.dataset?.choice==='hermes:claude');
  assert.deepEqual(await page.locator('[data-choice]').evaluateAll(buttons=>buttons.map(button=>button.dataset.choice)),
    ['claude','codex','hermes','hermes:claude','hermes:codex'],'a hidden AI stays hidden');
  // An AI this Mac cannot start says why, as the AI list does (here: Hermes has no Codex credential).
  assert.equal(await page.getByTestId('launch-workroom-hermes-codex').isDisabled(),true);
  assert.match(await page.getByTestId('launch-hermes-variant').textContent(),/^Hermes · Codex: .*openai-codex/);
  const workroomBefore=await page.evaluate(()=>fixture.workroom.length);
  await page.getByTestId('launch-workroom-codex').click();await page.waitForFunction(count=>fixture.workroom.length>count,workroomBefore);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(count=>fixture.workroom.slice(count),workroomBefore),[{project:'project-L',agent:'codex'}],'one press, one start, that AI');
  const oneClickRects=await page.locator('#root button').evaluateAll(elements=>elements.map(element=>{const r=element.getBoundingClientRect();return{x:r.x,right:r.right,height:r.height};}));
  assert.ok(oneClickRects.every(r=>r.height>=44&&r.x>=0&&r.right<=innerWidthForTest(width)),JSON.stringify(oneClickRects));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'oneClick: no horizontal overflow');
  await page.screenshot({path:new URL(`project-launch-${width}-one-click${suffix}.png`,output).pathname,fullPage:true});
  // Every AI hidden: the default stays as the one button and one line says where to turn them back on.
  await page.evaluate(()=>fixture.mount('project-M','none',true,false,{key:'M',oneClick:true,shown:()=>false}));
  await page.getByTestId('launch-all-hidden').waitFor();
  assert.deepEqual(await page.locator('[data-choice]').evaluateAll(buttons=>buttons.map(button=>[button.dataset.choice,button.dataset.testid])),[['claude','launch-workroom']]);
  assert.equal(await page.getByTestId('launch-workroom-more').count(),0);
  assert.match(await page.getByTestId('launch-all-hidden').textContent(),/표시할 AI 고르기/);
  // Re-review 2026-12-06: 「⋯」 handed the focus to its first revealed AI even when that AI was off (no credential), so the
  // keyboard fell to <body>. A second window reads this Mac's items afresh: here Hermes has only a Codex credential.
  hermesClaude=false;
  const second=await context.newPage();second.on('pageerror',error=>{errors.push(error.message);console.error('Fixture browser error:',error.message);});
  const itemsRead=second.waitForResponse(response=>new URL(response.url()).pathname==='/api/agent-runtime/hermes-variants');
  await second.goto(origin+'/__project-launch-fixture');await itemsRead;
  await second.evaluate(()=>fixture.mount('project-N','none',true,false,{key:'N',oneClick:true}));
  await second.getByTestId('launch-workroom-more').focus();await second.keyboard.press('Enter');
  await second.getByTestId('launch-workroom-hermes-claude').waitFor();
  assert.equal(await second.getByTestId('launch-workroom-hermes-claude').isDisabled(),true,'Hermes · Claude has no credential here');
  await second.waitForFunction(()=>document.activeElement?.dataset?.choice==='hermes:codex',null,{timeout:5000});
  // Every revealed AI off: the first AI that can start takes the focus instead.
  await second.evaluate(()=>fixture.mount('project-O','none',true,false,{key:'O',oneClick:true,shown:choice=>choice!=='agy'&&choice!=='hermes:codex'}));
  await second.getByTestId('launch-workroom-more').focus();await second.keyboard.press('Enter');
  await second.getByTestId('launch-workroom-hermes-claude').waitFor();
  await second.waitForFunction(()=>document.activeElement?.dataset?.choice==='claude',null,{timeout:5000});
  await second.close();hermesClaude=true;
  await page.evaluate(()=>localStorage.clear());
  assert.deepEqual(unexpected,[],'no host API or external requests');assert.deepEqual(errors,[],'no React errors');
  results.push({width,...(engine==='webkit'?{selectHeights:selectHeights.filter(item=>item.width===width).map(({theme,height})=>({theme,height}))}:{}),checks:['mount-readonly','first','continue','unknown-recheck','selected-agent-target','persistent-error','double-click','late-response','missing-app-independent','new-chat-mode-new','continue-says-continued','new-chat-one-sentence','stale-notice','restart-confirm-gate','restart-unknown-result','44px','no-overflow','light-dark','default-ai','pick-kept','one-click','label-in-name','pressed-only-busy','more-focus','unavailable-reason','all-hidden','more-skips-unavailable','more-fallback'],passed:true});
  await context.close();
}
await writeFile(new URL(`project-launch-actions-results${suffix}.json`,output),JSON.stringify(results,null,2));
console.log(JSON.stringify({engine,passed:results.length,failed:0,results},null,2));
}finally{await browser.close();}
function innerWidthForTest(width){return width;}
