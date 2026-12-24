/** Real account picker + owned API + fake login CLIs. Never touch host credentials or live sessions. */
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
import {join} from 'node:path';

const output=new URL('../output/playwright/cli-accounts-personas/',import.meta.url);
await mkdir(output,{recursive:true});
const results=[];
try {
 for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]) {
  for(const viewport of [{width:390,height:844},{width:1120,height:780}]) {
   const id=`${name}-${viewport.width}`,started=Date.now();
   if(process.env.CLI_ACCOUNTS_UI_ONLY&&process.env.CLI_ACCOUNTS_UI_ONLY!==id)continue;
   const child=Bun.spawn([process.execPath,join(import.meta.dir,'fixtures/cli-accounts-ui-server.ts')],{stdin:'ignore',stdout:'pipe',stderr:'pipe'});
   let browser,page;
   try {
    const reader=child.stdout.getReader();let buffer='';const decoder=new TextDecoder();
    while(!buffer.includes('\n')){const chunk=await reader.read();if(chunk.done)throw Error('Account UI fixture stopped');buffer+=decoder.decode(chunk.value);}
    const {url}=JSON.parse(buffer.split('\n')[0]);reader.releaseLock();
    browser=await engine.launch();page=await browser.newPage({viewport});const errors=[],external=[];
    page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(url).origin?route.continue():(external.push(route.request().url()),route.abort('blockedbyclient')));
    await page.goto(url);const picker=page.getByTestId('cli-account-picker'),select=picker.getByLabel('새 작업의 CLI 계정');
    const row=label=>picker.locator('.cli-account-row').filter({has:page.getByText(label,{exact:true})});
    const manage=async()=>{if(await picker.getByRole('button',{name:'계정 관리',exact:true}).getAttribute('aria-expanded')==='false')await picker.getByRole('button',{name:'계정 관리',exact:true}).click();};
    const create=async label=>{
     await manage();
     const field=picker.getByLabel('추가할 CLI 계정 이름');
     await field.click();
     await field.fill(label);
     assert.equal(await field.inputValue(),label,`${id}: account name was not entered`);
     await picker.getByRole('button',{name:'계정 추가',exact:true}).click();
     await picker.locator('.cli-account-row').getByText(label,{exact:true}).waitFor();
     await row(label).getByRole('button',{name:'공식 로그인',exact:true}).click();
     await row(label).filter({hasText:'로그인됨'}).waitFor();
     // The started text gives way to the result once the sign-in ended (2026-11-23: 「로그인됨」 under 「…로그인하세요」).
     await picker.getByText(`✓ 「${label}」 로그인을 확인했습니다.`,{exact:true}).waitFor();
     // A new account shares this Mac's setup from the start (its login stays its own).
     assert.match(await row(label).getByTestId('cli-account-setup-state').innerText(),/이 Mac과 함께/);
     const account=await select.locator('option').filter({hasText:label}).getAttribute('value');assert.ok(account);
     await select.selectOption(account);await picker.getByText(`새 작업부터 「${label}」 계정을 씁니다.`,{exact:true}).waitFor();
     assert.equal(await select.inputValue(),account);
     // The list says which account new tasks use (2026-11-08: 「지금 어떤게 선택되게하는지」).
     await row(label).getByTestId('cli-account-badge-selected').waitFor();
     assert.equal(await picker.getByTestId('cli-account-badge-selected').count(),1);return account;
    };
    const codex=await create('시험 Codex 업무 계정');
    // Choose from the list itself: this Mac's own login, then the added account again.
    await row('이 Mac 원래 로그인').getByRole('button',{name:'새 작업에 사용',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value==='host-default');
    await row('이 Mac 원래 로그인').getByTestId('cli-account-badge-selected').waitFor();
    await row('시험 Codex 업무 계정').getByRole('button',{name:'새 작업에 사용',exact:true}).click();
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    // Setup can go back to the account's own and return; the toggle says which it is.
    await row('시험 Codex 업무 계정').getByRole('button',{name:'설정 따로 쓰기',exact:true}).click();
    await picker.getByRole('status').filter({hasText:'이 계정 전용 설정으로 되돌렸습니다'}).waitFor();
    assert.match(await row('시험 Codex 업무 계정').getByTestId('cli-account-setup-state').innerText(),/이 계정 전용/);
    await row('시험 Codex 업무 계정').getByRole('button',{name:'이 Mac 설정 함께 쓰기',exact:true}).click();
    await picker.getByRole('status').filter({hasText:'함께 씁니다'}).waitFor();
    await page.getByLabel('검사할 프로젝트').selectOption('account-project-other');
    await page.waitForFunction(()=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value==='host-default');
    await page.getByLabel('검사할 프로젝트').selectOption('account-project');
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    await page.getByLabel('검사할 AI').selectOption('claude');
    await page.waitForFunction(()=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value==='host-default');
    assert.equal(await select.locator('option').filter({hasText:'시험 Codex 업무 계정'}).count(),0,'Claude cannot inherit a Codex account');
    const claude=await create('시험 Claude 업무 계정');
    await page.getByLabel('검사할 AI').selectOption('codex');
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    // 앱 설정 → AI 로그인 계정 (2026-11-13): this Mac's default reaches a project with no own choice; the project screen
    // can follow it or choose its own, and the Workroom shows what a new task will use.
    await page.getByRole('button',{name:'앱 설정 보기',exact:true}).click();
    const settings=page.getByTestId('ai-login-accounts'),macDefault=settings.getByTestId('ai-login-mac-default-codex');
    await macDefault.locator('option').filter({hasText:'시험 Codex 업무 계정'}).waitFor({state:'attached'});
    assert.equal(await macDefault.inputValue(),'host-default');
    // The real settings component switches linked Hermes sessions without changing the native CLI default.
    const hermesPath='**/api/agent-runtime/hermes-sign-in', linked=new Set(), opened=[];
    await page.route(hermesPath,async route=>{
      const request=route.request().postDataJSON();
      if(request.operation==='status')return route.fulfill({json:{hermesSignIn:{items:[],terminal:true,checked:false}}});
      if(request.operation==='registered-list')return route.fulfill({json:{accounts:[{id:codex,label:'시험 Codex 업무 계정'},{id:'host-default',label:'이 Mac 원래 로그인'}]}});
      const account=request.accountId;
      if(request.operation==='registered-sign-in'){linked.add(account);return route.fulfill({json:{opened:true,state:'missing',awaiting:true}});}
      if(request.operation==='registered-open'){assert.ok(linked.has(account));opened.push(account);return route.fulfill({json:{opened:true,state:'usable'}});}
      assert.equal(request.operation,'registered-status');
      return route.fulfill({json:{state:linked.has(account)?'usable':'missing'}});
    });
    const hermes=settings.getByTestId('hermes-sign-in');
    await hermes.getByTestId('hermes-sign-in-recheck').click();
    const registered=hermes.getByTestId('hermes-registered-codex');await registered.locator('summary').click();
    const accountSelect=registered.getByLabel('Hermes Codex 등록 계정');
    await accountSelect.locator('option').filter({hasText:'시험 Codex 업무 계정'}).waitFor({state:'attached'});
    await accountSelect.selectOption(codex);
    await registered.getByRole('button',{name:'Hermes OAuth 연결',exact:true}).click();
    await registered.getByText(/브라우저 승인 기다리는 중/).waitFor();
    await registered.getByRole('button',{name:'상태 확인',exact:true}).click();
    await registered.getByRole('button',{name:'이 계정으로 Hermes 열기'}).click();
    await registered.getByText('이 계정의 Hermes를 새 터미널에서 열었습니다.').waitFor();
    assert.deepEqual(opened,[codex]);
    await accountSelect.selectOption('host-default');
    await registered.getByText(/이 Mac 원래 로그인 · 로그인 필요/).waitFor();
    assert.equal(await registered.getByRole('button',{name:'이 계정으로 Hermes 열기'}).count(),0);
    assert.equal(await hermes.getByTestId('hermes-sign-in-state-antigravity').textContent(),'Hermes에서 지원 안 함');
    assert.equal(await macDefault.inputValue(),'host-default','Hermes selection never changes the Codex CLI default');
    assert.equal(await settings.getByTestId('ai-login-mac-default-claude').locator('option').filter({hasText:'시험 Codex 업무 계정'}).count(),0,'Claude never lists a Codex account');
    // Antigravity accounts (2026-11-14, macOS): its own row beside Codex·Claude, never another CLI's account, no 「이 Mac 로그인만」 line.
    const agyDefault=settings.getByTestId('ai-login-mac-default-agy');await agyDefault.waitFor();
    assert.equal(await agyDefault.inputValue(),'host-default');
    assert.equal(await agyDefault.locator('option').filter({hasText:'시험'}).count(),0,'Antigravity never lists a Codex or Claude account');
    assert.equal(await settings.getByTestId('ai-login-single').locator('li').filter({hasText:'Windows에서는 이 PC의 로그인만 씁니다.'}).count(),0,
      'On a Mac Antigravity is no longer this-Mac-login only');
    // 「이 Mac 기본으로」 on the account itself (2026-11-14, 「디폴트를 설정하는 기능」): same request as the dropdown.
    const codexRow=settings.getByTestId('ai-login-row-codex');await codexRow.locator('summary').click();
    await codexRow.getByTestId('ai-login-make-default-'+codex).click();
    await codexRow.getByTestId('ai-login-is-default-'+codex).waitFor();
    assert.equal(await macDefault.inputValue(),codex);
    assert.equal(await codexRow.getByTestId('ai-login-make-default-'+codex).count(),0,'The default account offers no second 이 Mac 기본으로');
    // A card's result appears in that card, not above a long list where it can be off screen.
    await codexRow.getByTestId('ai-login-account-note-'+codex).getByText('✓ 이 Mac 기본: 「시험 Codex 업무 계정」 — 따로 고르지 않은 모든 프로젝트의 새 작업에 씁니다.',{exact:true}).waitFor();
    // 「이름 바꾸기」 (2026-12-07): only the name changes — the default stays on the same account.
    const renameTo=async(from,to)=>{
     await codexRow.getByTestId('ai-login-rename-'+codex).click();
     const field=codexRow.getByLabel(`「${from}」의 새 이름`,{exact:true});assert.equal(await field.inputValue(),from);
     await field.fill(to);await codexRow.getByRole('button',{name:'이름 저장',exact:true}).click();
     await codexRow.getByTestId('ai-login-account-note-'+codex).getByText('이름을 바꿨습니다. 로그인과 선택은 그대로입니다.',{exact:true}).waitFor();
     await macDefault.locator('option').filter({hasText:to}).waitFor({state:'attached'});
     assert.equal(await macDefault.inputValue(),codex,'Renaming keeps this Mac\'s default on the same account');
    };
    await renameTo('시험 Codex 업무 계정','시험 Codex 새 이름');
    await renameTo('시험 Codex 새 이름','시험 Codex 업무 계정');
    // Changed elsewhere (an applied account set, 2026-11-23): the section reads again in place. It used to be remounted,
    // which closed this open fold and jumped the page; the old card result, no longer true, goes.
    const macDefaultElsewhere=async accountId=>{const r=await page.request.post(url+'api/agent-runtime/terminals/accounts',{data:{operation:'mac-default',agent:'codex',accountId,requestId:crypto.randomUUID()}});assert.equal(r.ok(),true,await r.text());await page.getByRole('button',{name:'다른 곳에서 바뀜',exact:true}).click();await page.waitForFunction(v=>document.querySelector('[data-testid="ai-login-mac-default-codex"]')?.value===v,accountId);};
    await macDefaultElsewhere('host-default');
    assert.equal(await codexRow.locator('details').first().evaluate(d=>d.open),true,'The open fold stays open');
    assert.equal(await codexRow.getByTestId('ai-login-account-note-'+codex).count(),0,'The card result that is no longer true is gone');
    await macDefaultElsewhere(codex);
    await page.getByLabel('검사할 프로젝트').selectOption('account-project-other');
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    const projectAi=page.getByTestId('project-ai-accounts');await projectAi.locator('summary').click();
    const projectCodex=projectAi.getByLabel('Codex 프로젝트 계정',{exact:true});
    await projectAi.getByTestId('project-ai-row-agy').waitFor();
    await projectCodex.locator('option').filter({hasText:'이 Mac 기본 따르기 (기본 변경 시 적용)'}).waitFor({state:'attached'});
    assert.equal(await projectCodex.inputValue(),'follow');
    assert.equal(await projectCodex.locator('option[value="host-default"]').textContent(),'항상 이 Mac 원래 로그인 사용');
    const effective=projectAi.getByTestId('project-ai-effective-codex');
    await effective.getByText('시험 Codex 업무 계정',{exact:true}).waitFor();
    await projectCodex.selectOption('host-default');
    await projectAi.getByText('✓ 이 프로젝트의 새 작업: 「이 Mac 원래 로그인」',{exact:true}).waitFor();
    await effective.getByText('이 Mac 원래 로그인',{exact:true}).waitFor();
    await picker.getByRole('button',{name:'계정 새로고침',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value==='host-default');
    await projectCodex.selectOption('follow');
    await projectAi.getByText('✓ 이 Mac 기본(시험 Codex 업무 계정)을 따릅니다.',{exact:true}).waitFor();
    await effective.getByText('시험 Codex 업무 계정',{exact:true}).waitFor();
    await picker.getByRole('button',{name:'계정 새로고침',exact:true}).click();
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    await macDefault.selectOption('host-default');
    await settings.getByText('✓ 이 Mac 기본: 「이 Mac 원래 로그인」 — 따로 고르지 않은 모든 프로젝트의 새 작업에 씁니다.',{exact:true}).waitFor();
    // 「＋ 계정 추가…」 puts the cursor in the name field, and the card then gives the sign-in's result, not the started text.
    const claudeRow=settings.getByTestId('ai-login-row-claude');
    await settings.getByTestId('ai-login-mac-default-claude').selectOption('__add');
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='추가할 Claude Code 계정 이름');
    await claudeRow.getByLabel('추가할 Claude Code 계정 이름').fill('시험 Claude 개인 계정');
    await claudeRow.getByRole('button',{name:'계정 추가',exact:true}).click();
    const personal=claudeRow.locator('[data-testid^="ai-login-account-"]:not([data-testid^="ai-login-account-note-"])').filter({hasText:'시험 Claude 개인 계정'});
    await personal.getByRole('button',{name:'공식 로그인',exact:true}).click();
    await personal.getByText('✓ 「시험 Claude 개인 계정」 로그인을 확인했습니다.',{exact:true}).waitFor();
    assert.equal(await personal.getByText(/자동으로 확인합니다/).count(),0,'The started text is gone once the sign-in ended');
    await page.getByRole('button',{name:'앱 설정 보기',exact:true}).click();
    await page.getByLabel('검사할 프로젝트').selectOption('account-project');
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    await manage();
    // 2026-12-12: in WebKit a name typed while the picker's account reads were landing reached the field without React's
    // onChange, the next render wrote the empty state back and 「계정 추가」 stayed disabled (persona run, webkit-390).
    // Deliver the name the same way React cannot see (the tracked value setter + a native input event), re-render with
    // 「계정 새로고침」, and the name must still be there and be what 「계정 추가」 sends.
    const nameField=picker.getByLabel('추가할 CLI 계정 이름');
    await nameField.evaluate((field,value)=>{field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));},'시험 Codex 업무 계정');
    await picker.getByRole('button',{name:'계정 새로고침',exact:true}).click();
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,codex);
    assert.equal(await nameField.inputValue(),'시험 Codex 업무 계정','A re-render keeps a name React did not see typed');
    await picker.getByRole('button',{name:'계정 추가',exact:true}).click();
    await picker.getByRole('status').filter({hasText:'계정 이름'}).waitFor();
    assert.equal(await row('시험 Codex 업무 계정').count(),1,'A duplicate label cannot replace an account identity');
    assert.equal(await select.inputValue(),codex);
    const post=(body)=>page.evaluate(async body=>{
     const response=await fetch('/api/agent-runtime/terminals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,requestId:crypto.randomUUID()})});
     return {status:response.status,body:await response.json()};
    },body);
    const startedSession=await post({operation:'start',targetId:'account-project',agent:'codex',accountId:codex,cols:80,rows:24});
    assert.equal(startedSession.status,200);const session=startedSession.body.session;
    assert.equal(session.accountId,codex,'The owned fake terminal starts under its selected account');
    await row('시험 Codex 업무 계정').getByRole('button',{name:'목록에서 제외',exact:true}).click();
    await picker.getByRole('status').filter({hasText:'실행 중'}).waitFor();
    assert.equal(await row('시험 Codex 업무 계정').count(),1,'An in-use account remains registered');
    await row('시험 Codex 업무 계정').getByRole('button',{name:'공식 로그인',exact:true}).click();
    await picker.getByRole('status').filter({hasText:'실행 중인 작업'}).waitFor();
    const listed=await post({operation:'list'});assert.ok(listed.body.sessions.some(current=>current.id===session.id&&current.state==='running'),'The refused account changes leave the owned terminal running');
    await page.screenshot({path:new URL(`${id}-in-use-account.png`,output).pathname,fullPage:true});
    // Only the fixture's synthetic terminal is closed; the installed app is never contacted.
    assert.equal((await post({operation:'close',sessionId:session.id})).status,200);
    await row('시험 Codex 업무 계정').getByRole('button',{name:'목록에서 제외',exact:true}).click();
    await picker.getByText('목록에서 제외했습니다. 로그인 파일은 이 기기에 보존됩니다.',{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value==='host-default');
    assert.equal(await select.locator('option').filter({hasText:'시험 Codex 업무 계정'}).count(),0);
    await page.getByLabel('검사할 AI').selectOption('claude');
    await page.waitForFunction(account=>document.querySelector('[aria-label="새 작업의 CLI 계정"]')?.value===account,claude);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'The account manager fits the viewport');
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    await page.screenshot({path:new URL(`${id}-claude-preserved.png`,output).pathname,fullPage:true});
    results.push({id,passed:true,viewport,durationMs:Date.now()-started,checks:['typed-name-survives-rerender','reload-in-place-keeps-folds','mac-default-and-project-follow','rename-keeps-default','selected-badge','select-from-list','setup-toggle','codex-create-fake-login','claude-create-fake-login','login-result-replaces-started-text','project-selection-isolation','provider-selection-isolation','duplicate-label-rejected','in-use-archive-rejected','in-use-login-rejected','existing-session-preserved','archive-after-fixture-close','other-provider-selection-preserved','no-horizontal-overflow','no-external-traffic']});
    console.log(`${id}: 18 account/runtime persona checks passed`);
   } catch(error) {
    results.push({id,passed:false,viewport,error:String(error)});
    await page?.screenshot({path:new URL(`${id}-failure.png`,output).pathname,fullPage:true}).catch(()=>{});
    throw error;
   } finally {if(browser)await browser.close();child.kill();await child.exited;}
  }
 }
} finally {
 await writeFile(new URL('results.json',output),JSON.stringify({generatedAt:new Date().toISOString(),source:'isolated-owned-api-fake-provider-logins',results},null,2)+'\n');
}
await import('./account-vault-ui.mjs');
await import('./account-vault-login-ui.mjs');
await import('./mail-accounts-ui.mjs');
