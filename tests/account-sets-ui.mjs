/** 계정 세트 as a person clicks it: save this Mac's accounts as a set, switch the whole Mac to another set and back, apply a
 * set to one project and let it follow this Mac again. Real handlers, fake CLIs and Keychain, no live credentials. */
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const output=new URL('../output/playwright/account-sets/',import.meta.url);await mkdir(output,{recursive:true});const results=[];
const engines=[['chromium',chromium],['webkit',webkit]].filter(([name])=>!process.env.ACCOUNT_SETS_ENGINE||process.env.ACCOUNT_SETS_ENGINE===name);

for(const [engineName,engine]of engines)for(const viewport of [{width:390,height:844},{width:1120,height:900}]){
  const id=engineName+'-'+viewport.width,child=Bun.spawn([process.execPath,join(import.meta.dir,'fixtures/platform-account-switcher-server.ts')],{stdout:'pipe',stderr:'pipe'});let browser,page;
  try{
    const reader=child.stdout.getReader();let buffer='';while(!buffer.includes('\n')){const r=await reader.read();if(r.done)throw Error('Fixture stopped: '+await new Response(child.stderr).text());buffer+=new TextDecoder().decode(r.value);}reader.releaseLock();const {url}=JSON.parse(buffer.split('\n')[0]);
    browser=await engine.launch();page=await browser.newPage({viewport});page.setDefaultTimeout(15_000);const errors=[],external=[],writes=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.method()==='POST'){const body=r.postDataJSON();if(body&&!['defaults','sets','list','native-status','project'].includes(body.operation))writes.push(body.operation);}});
    await page.route('**/*',r=>new URL(r.request().url()).origin===new URL(url).origin?r.continue():(external.push(r.request().url()),r.abort()));
    const state=()=>page.request.get(url+'test/state').then(r=>r.json());
    await page.goto(url+'?view=sets');
    const sets=page.getByTestId('fixture-sets'),initial=await state();

    // Nothing is written by opening the screen; the first set is this Mac's accounts as they are.
    await sets.getByText('아직 세트가 없습니다.',{exact:false}).waitFor();
    await sets.getByText('늘 같은 계정을 쓰면 건너뛰어도 됩니다.',{exact:false}).waitFor();
    await sets.getByText('이 Mac에 적용',{exact:false}).waitFor();
    await sets.getByText('프로젝트 화면',{exact:false}).waitFor();
    assert.deepEqual(writes,[],'Opening the sets screen only reads');
    await sets.getByRole('button',{name:'현재 계정으로 세트 만들기',exact:true}).click();
    const editor=sets.getByTestId('account-set-editor');
    const setName=editor.getByLabel('세트 이름',{exact:true});
    await setName.and(page.locator(':focus')).waitFor();
    assert.equal(await editor.getByLabel('세트의 GitHub 계정',{exact:true}).inputValue(),'pcli_gh_personal','The new set starts from this Mac’s GitHub login');
    assert.equal(await editor.getByLabel('세트의 Claude Code 계정',{exact:true}).inputValue(),'host-default');
    assert.deepEqual(writes,[],'Opening the editor does not change accounts');
    await setName.fill('개인');
    await editor.getByRole('button',{name:'세트 저장',exact:true}).click();
    await sets.getByText('✓ 「개인」 세트를 저장했습니다.',{exact:true}).waitFor();
    await sets.getByTestId('account-sets-mac-current').getByText('개인',{exact:true}).waitFor();
    assert.deepEqual(writes,['set-save'],'Saving a set does not apply it');

    // A second set: the company GitHub login and the added Claude account.
    await sets.getByTestId('account-set-new').click();
    await editor.getByLabel('세트 이름',{exact:true}).fill('회사');
    await editor.getByLabel('세트의 GitHub 계정',{exact:true}).selectOption('pcli_gh_company');
    await editor.getByLabel('세트의 Claude Code 계정',{exact:true}).selectOption(initial.aiWork);
    await editor.getByLabel('세트의 Supabase 계정',{exact:true}).selectOption('');
    await editor.getByRole('button',{name:'세트 저장',exact:true}).click();
    await sets.getByText('✓ 「회사」 세트를 저장했습니다.',{exact:true}).waitFor();
    assert.deepEqual(writes,['set-save','set-save'],'Saving different accounts still does not switch to them');
    // A duplicate name is refused by the store and said in words.
    await sets.getByTestId('account-set-new').click();
    await editor.getByLabel('세트 이름',{exact:true}).fill('회사');
    await editor.getByRole('button',{name:'세트 저장',exact:true}).click();
    await sets.getByText('같은 이름의 세트가 있습니다. 다른 이름을 적으세요.',{exact:true}).waitFor();
    await editor.getByRole('button',{name:'취소',exact:true}).click();
    await page.screenshot({path:new URL(id+'-1-sets.png',output).pathname,fullPage:true});

    // The whole Mac switches in one step, and back.
    const row=name=>sets.getByTestId('account-set-row').filter({has:page.getByText(name,{exact:true})});
    await row('회사').getByTestId('account-set-apply-mac').click();
    await sets.getByTestId('account-set-result').getByText(/^✓ 2개 바꿈/).waitFor();
    let s=await state();
    assert.deepEqual(s.logins.filter(l=>l.active).map(l=>l.login),['company']);
    assert.equal(s.aiDefaults.mac,initial.aiWork);
    await sets.getByTestId('account-sets-mac-current').getByText('회사',{exact:true}).waitFor();
    await row('개인').getByTestId('account-set-apply-mac').click();
    await sets.getByTestId('account-set-result').getByText(/^✓ 2개 바꿈/).waitFor();
    s=await state();
    assert.deepEqual(s.logins.filter(l=>l.active).map(l=>l.login),['personal']);
    assert.equal(s.aiDefaults.mac,null,'This Mac’s own login is stored as no default');
    // Applying the set already in use changes nothing.
    await row('개인').getByTestId('account-set-apply-mac').click();
    const result = sets.getByTestId('account-set-result');
    await result.getByText(/^(?:바꿀 계정이 없습니다\.|\d+개는 이미 같음(?: · \d+개는 이 Mac 로그인 그대로)?)$/).waitFor();
    assert.ok(!(await result.innerText()).includes('바꿈'),'Nothing is switched again');

    // One project: the set applies there only; 이 Mac 따르기 puts every account back.
    const project=page.getByTestId('fixture-project-accounts'),fold=project.getByTestId('project-account-set');
    await fold.locator('summary').first().getByText('이 Mac 따르기',{exact:false}).waitFor();
    if(!(await fold.evaluate(el=>el.open)))await fold.locator('summary').first().click();
    await fold.getByText('이 프로젝트의 새 작업에 적용됩니다.',{exact:false}).waitFor();
    await fold.getByTestId('project-account-set-select').selectOption({label:'회사'});
    // Codex·Claude·Antigravity·GitHub change; Google Workspace already follows this Mac.
    await fold.getByTestId('project-account-set-result').getByText('✓ 4개 바꿈 · 1개는 이미 같음',{exact:true}).waitFor();
    s=await state();
    assert.equal(s.bindings.github.accountId,'pcli_gh_company');
    assert.equal(s.aiDefaults.projects['project-one'],initial.aiWork);
    assert.deepEqual(s.logins.filter(l=>l.active).map(l=>l.login),['personal'],'A project set leaves this Mac alone');
    await fold.locator('summary').first().getByText('회사',{exact:false}).waitFor();
    await project.getByTestId('project-cli-accounts').locator('summary').first().getByText(/GitHub company/).waitFor();
    await page.screenshot({path:new URL(id+'-2-project.png',output).pathname,fullPage:true});
    await fold.getByTestId('project-account-set-select').selectOption({label:'이 Mac 따르기 · 모든 계정을 이 Mac 기본으로'});
    await fold.getByTestId('project-account-set-result').getByText(/^✓ 4개 바꿈/).waitFor();
    s=await state();
    assert.ok(!s.bindings.github||s.bindings.github.accountId==='pcli_default','GitHub follows this Mac again (no binding of its own)');
    assert.equal(s.aiDefaults.projects['project-one'],null);
    await fold.locator('summary').first().getByText('이 Mac 따르기',{exact:false}).waitFor();

    // Deleting asks twice and leaves the accounts as they are.
    await row('회사').getByRole('button',{name:'지우기',exact:true}).click();
    await row('회사').getByRole('button',{name:'한 번 더 눌러 지우기',exact:true}).click();
    await sets.getByText('「회사」 세트를 지웠습니다. 계정과 지금 고른 계정은 그대로입니다.',{exact:true}).waitFor();
    s=await state();
    assert.deepEqual(s.sets.map(x=>x.name),['개인']);
    assert.equal((await page.request.post(url+'api/agent-runtime/terminals/accounts',{data:{operation:'defaults',agent:'claude',targetIds:[]}}).then(r=>r.json())).accounts.some(a=>a.id===initial.aiWork),true,'The account itself stays');

    // Phone width: nothing is wider than the screen.
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,`horizontal overflow ${overflow}px`);
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
    results.push({id,ok:true});
  }catch(error){if(page)await page.screenshot({path:new URL(id+'-failure.png',output).pathname,fullPage:true}).catch(()=>{});throw error;}
  finally{await browser?.close();child.kill();await child.exited;}
}
console.log(JSON.stringify({results}));
