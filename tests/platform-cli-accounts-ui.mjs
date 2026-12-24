/** Real settings, shared account host and reviewed push UI; fake provider processes, no live credentials. */
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
const output=new URL('../output/playwright/platform-cli-accounts/',import.meta.url);await mkdir(output,{recursive:true});const results=[];
async function dropFiles(page,zone,items){
  const transfer=await page.evaluateHandle(items=>{const data=new DataTransfer();for(const item of items)data.items.add(new File([item.text],item.name,{type:'application/json'}));return data;},items);
  try{await zone.dispatchEvent('dragover',{dataTransfer:transfer});await zone.dispatchEvent('drop',{dataTransfer:transfer});}finally{await transfer.dispose();}
}
const consoleJson=project=>JSON.stringify({installed:{client_id:'synthetic-client',client_secret:'synthetic-client-secret',project_id:project,auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token'}});

try{
  for(const [engineName,engine]of [['chromium',chromium],['webkit',webkit]])for(const viewport of [{width:390,height:844},{width:1120,height:780}]){
    const id=engineName+'-'+viewport.width,child=Bun.spawn([process.execPath,join(import.meta.dir,'fixtures/platform-cli-ui-server.ts')],{stdout:'pipe',stderr:'pipe'});let browser,page;
    try{
      const reader=child.stdout.getReader();let buffer='';while(!buffer.includes('\n')){const r=await reader.read();if(r.done)throw Error('Platform CLI screen fixture stopped: '+await new Response(child.stderr).text());buffer+=new TextDecoder().decode(r.value);}reader.releaseLock();const {url}=JSON.parse(buffer.split('\n')[0]);
      browser=await engine.launch();page=await browser.newPage({viewport});page.setDefaultTimeout(15_000);const errors=[],external=[];page.on('pageerror',e=>errors.push(e.message));
      await page.context().route('**/*',r=>new URL(r.request().url()).origin===new URL(url).origin?r.continue():(external.push(r.request().url()),r.abort()));
      await page.goto(url);const panel=page.getByTestId('platform-cli-settings');await panel.locator(':scope > summary').click();
      await panel.getByText('설치 확인됨. 아래에서 이메일을 입력하고 기존 로그인 또는 브라우저 연결을 선택하세요.',{exact:true}).waitFor();
      await panel.getByRole('button',{name:'기존 GitHub 로그인 찾기',exact:true}).click();await panel.getByText('연결 가능한 GitHub 로그인 2개',{exact:true}).waitFor();
      await page.getByRole('button',{name:'프로젝트 푸시',exact:true}).click();let dialog=page.getByRole('dialog');await dialog.getByLabel('전송할 저장소').locator('option[value=origin]').waitFor({state:'attached'});assert.equal(await dialog.getByLabel('GitHub 계정').inputValue(),'pcli_default');assert.equal(await dialog.getByLabel('전송할 저장소').inputValue(),'origin');await dialog.getByRole('button',{name:'대상 확인',exact:true}).click();await dialog.getByText('personal/repo',{exact:true}).waitFor();await dialog.getByRole('button',{name:'닫기',exact:true}).click();assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).accounts.length,0,'Native login selection needs no copied credentials');
      // The connected personal account and gh's existing personal login are one visible choice.
      const imported=await page.request.post(url+'api/agent-runtime/platform-cli',{data:{operation:'connect-github',login:'personal',requestId:crypto.randomUUID()}}).then(r=>r.json());
      assert.equal(imported.account.identity,'personal');
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');await panel.getByLabel('사용할 계정').locator('option').filter({hasText:'company'}).waitFor({state:'attached'});
      const picker=panel.getByLabel('사용할 계정');
      assert.equal(await picker.locator('option').count(),3,'Default plus two distinct GitHub accounts, no duplicate existing personal login');
      assert.equal(await picker.locator('option').filter({hasText:'personal · 기존 로그인'}).count(),0);
      assert.equal(await picker.locator(`option[value="${imported.account.id}"]`).count(),1);
      const company=await panel.getByLabel('사용할 계정').locator('option').filter({hasText:'company'}).getAttribute('value');await panel.getByLabel('사용할 계정').selectOption(company);await panel.getByLabel('기본 저장소 · owner/repo (선택)').fill('company/repo');await panel.getByRole('button',{name:'프로젝트에 연결',exact:true}).click();await panel.getByText('이 프로젝트의 모든 연결 에이전트가 같은 계정 설정을 사용합니다.',{exact:true}).waitFor();
      const agentState=await page.request.post(url+'test/agent',{data:{operation:'project',targetId:'project-one'}}).then(r=>r.json());assert.equal(agentState.bindings.github.accountId,company,'Agent and app use the same binding');
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-two');await panel.getByLabel('사용할 계정').locator('option[value=pcli_default]').waitFor({state:'attached'});assert.equal(await panel.getByLabel('사용할 계정').inputValue(),'pcli_default');
      await page.request.post(url+'test/agent',{data:{operation:'bind',targetId:'project-two',provider:'github',binding:{accountId:company,scope:'',resourceId:''},requestId:crypto.randomUUID()}}).then(async r=>assert.equal(r.ok(),true,await r.text()));
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');await page.waitForFunction(id=>Array.from(document.querySelectorAll('select')).some(s=>s.value===id),company);
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-two');await page.waitForFunction(id=>Array.from(document.querySelectorAll('fieldset select')).some(s=>s.value===id),company);
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');await page.waitForFunction(id=>Array.from(document.querySelectorAll('fieldset select')).some(s=>s.value===id),company);
      await page.getByRole('button',{name:'프로젝트 푸시',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByLabel('GitHub 계정').locator('option').filter({hasText:'company'}).waitFor({state:'attached'});assert.equal(await dialog.getByLabel('GitHub 계정').inputValue(),company);assert.equal(await dialog.getByLabel('전송할 저장소').inputValue(),'company');await dialog.getByRole('button',{name:'대상 확인',exact:true}).click();await dialog.getByText('company/repo',{exact:true}).waitFor();assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).pushes.length,0,'Preparing a plan must not push');
      await page.screenshot({path:new URL(id+'-review-push.png',output).pathname,fullPage:true});await dialog.getByRole('button',{name:'이 계정으로 푸시',exact:true}).click();await page.getByTestId('push-result').getByText('company → company/repo · main',{exact:true}).waitFor();const state=await page.request.get(url+'test/state').then(r=>r.json());assert.deepEqual(state.pushes,[{account:'company',repository:'https://github.com/company/repo.git'}]);
      await panel.getByLabel('CLI',{exact:true}).selectOption('supabase');await panel.getByText('로컬 프로젝트의 Supabase 계정·배포 연결입니다. 아젠투지 자체 데이터 저장·동기화용 DB 설정과 별개입니다.',{exact:true}).waitFor();await panel.getByText('고급 · Supabase 작업 계정 직접 등록',{exact:true}).click();await panel.getByLabel('계정 이름',{exact:true}).fill('업무 데이터');await panel.getByLabel('액세스 토큰',{exact:true}).fill('sbp_'+'e'.repeat(40));assert.equal(await panel.getByLabel('계정 이름',{exact:true}).inputValue(),'업무 데이터');await panel.getByRole('button',{name:'계정 추가',exact:true}).click();await panel.getByText('계정을 저장했습니다. 연결 확인 후 프로젝트에 지정하세요.',{exact:true}).waitFor();assert.equal(await panel.getByLabel('액세스 토큰').inputValue(),'','Credentials clear after submit');
      await panel.getByRole('button',{name:'연결 확인',exact:true}).click();await panel.getByRole('status').filter({hasText:'연결 확인:'}).waitFor();
      await panel.getByLabel('CLI',{exact:true}).selectOption('vercel');await panel.getByLabel('계정 이름',{exact:true}).fill('업무 배포');await panel.getByLabel('액세스 토큰',{exact:true}).fill('vercel_'+'f'.repeat(30));await panel.getByRole('button',{name:'계정 추가',exact:true}).click();await panel.getByText('계정을 저장했습니다. 연결 확인 후 프로젝트에 지정하세요.',{exact:true}).waitFor();await panel.getByRole('button',{name:'연결 확인',exact:true}).click();await panel.getByRole('status').filter({hasText:'연결 확인:'}).waitFor();
      await panel.getByLabel('CLI',{exact:true}).selectOption('google-workspace');
      const google=panel.getByRole('region',{name:'브라우저 로그인',exact:true}),client=panel.getByRole('region',{name:'Google 클라이언트 준비',exact:true});
      await google.getByText(/이 연결에는 커뮤니티 CLI gws를 사용합니다.*Google의 공식 CLI는 별도 프로그램인 gwscli입니다/).waitFor();
      await client.getByText('클라이언트 파일 필요',{exact:true}).waitFor();await google.getByLabel('연결할 이메일',{exact:true}).fill('intenet1001@gmail.com');assert.equal(await google.getByRole('button',{name:'브라우저로 계정 연결',exact:true}).isDisabled(),true);
      const beforeUpload=(await page.request.get(url+'test/state').then(r=>r.json())).accounts.length;
      const setupHelp=client.getByRole('group',{name:'Google 설정부터 도움받기',exact:true});assert.equal(new URL(await setupHelp.getByRole('link',{name:'Google 계정 한 개 · 빠른 설정',exact:true}).getAttribute('href')).pathname,'/auth/overview/personal');await setupHelp.getByRole('button',{name:'대안 · Codex 컴퓨터 사용 안내 복사',exact:true}).click();
      const computerGuide=await setupHelp.getByLabel('Google 설정 컴퓨터 사용 인계문',{exact:true}).inputValue();
      assert.ok(computerGuide.includes('Desktop app'));assert.ok(computerGuide.includes('JSON을 열거나 파일·클립보드 내용을 읽지 마세요'));assert.ok(computerGuide.includes('Drive·Docs·Sheets·Slides·Gmail·Calendar·Forms·Tasks·People·Chat'));assert.ok(computerGuide.includes('사용자가 선택한 서비스만'));assert.ok(!computerGuide.includes('synthetic-client-secret'));assert.ok(!computerGuide.includes('intenet1001@gmail.com'),'Handoff contains no account data');
      assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).accounts.length,beforeUpload,'Copying instructions neither authenticates nor creates an account');
      assert.equal(external.length,0,'Copying a guide does not launch an external browser');
      await client.getByLabel('Google Console 클라이언트 JSON',{exact:true}).setInputFiles({name:'wrong-service-account.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({type:'service_account',private_key:'synthetic'}))});await client.getByRole('status').filter({hasText:'데스크톱 앱 유형'}).waitFor();assert.equal(await google.getByRole('button',{name:'브라우저로 계정 연결',exact:true}).isDisabled(),true);
      const dropZone=client.getByRole('group',{name:'Google JSON 파일 첨부 영역',exact:true});
      await dropFiles(page,dropZone,[{name:'first.json',text:consoleJson('synthetic-project')},{name:'second.json',text:consoleJson('other-project')}]);await client.getByText('JSON 파일을 한 번에 하나만 넣어 주세요.',{exact:true}).waitFor();
      await dropFiles(page,dropZone,[{name:'client_secret_console.json',text:consoleJson('synthetic-project')}]);await client.getByText('클라이언트 파일을 준비했습니다. 아래에서 Google 로그인을 완료하세요.',{exact:true}).waitFor();assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).accounts.length,beforeUpload,'Attaching a Console client is not account authentication');assert.equal(await client.getByLabel('Google Console 클라이언트 JSON',{exact:true}).inputValue(),'');assert.ok(!(await page.content()).includes('synthetic-client-secret'));
      await client.getByText('첨부 완료: client_secret_console.json',{exact:true}).waitFor();
      await client.getByLabel('Google Console 클라이언트 JSON',{exact:true}).setInputFiles({name:'picked-client.json',mimeType:'application/json',buffer:Buffer.from(consoleJson('synthetic-picker'))});await client.getByRole('status').filter({hasText:'synthetic-picker'}).waitFor();
      await client.getByText('첨부 완료: picked-client.json',{exact:true}).waitFor();
      await dropFiles(page,dropZone,[{name:'oversized.json',text:' '.repeat(16_385)}]);await client.getByText('16KB 이하의 Google 클라이언트 JSON을 선택하세요.',{exact:true}).waitFor();await client.getByRole('status').filter({hasText:'synthetic-picker'}).waitFor();
      await panel.getByLabel('계정 이메일',{exact:true}).fill('intenet1001@gmail.com');await panel.getByRole('button',{name:'기기 기본값 저장',exact:true}).click();await panel.getByText('이 기기의 기본 계정을 저장했습니다. 프로젝트에서 지정한 계정은 유지됩니다.',{exact:true}).waitFor();
      let openedGoogleLogins=0;
      for(const email of ['intenet1001@gmail.com','intenet1002@gmail.com','intenet8821@gmail.com']){
        await google.getByLabel('연결할 이메일',{exact:true}).fill(email);await google.getByRole('button',{name:'브라우저로 계정 연결',exact:true}).click();await google.getByText(email+' · 사용자 승인 대기',{exact:true}).waitFor();await google.getByRole('link',{name:'로그인 페이지 열기',exact:true}).waitFor();openedGoogleLogins++;await page.waitForFunction(async count=>(await fetch('/test/state').then(r=>r.json())).browserOpens.filter(url=>new URL(url).hostname==='accounts.google.com').length===count,openedGoogleLogins);await page.request.post(url+'test/approve-login');await google.getByText(email+' · 이메일 인증 완료',{exact:true}).waitFor();
      }
      const connected=(await page.request.get(url+'test/state').then(r=>r.json())).accounts.filter(a=>a.provider==='google-workspace');assert.equal(connected.length,3);assert.deepEqual(connected.map(a=>a.verifiedEmail).sort(),['intenet1001@gmail.com','intenet1002@gmail.com','intenet8821@gmail.com']);
      await panel.getByLabel('인증된 기본 계정',{exact:true}).locator('option').filter({hasText:'intenet1001@gmail.com'}).waitFor({state:'attached'});assert.equal(await panel.getByLabel('인증된 기본 계정',{exact:true}).inputValue(),connected.find(a=>a.verifiedEmail==='intenet1001@gmail.com').id);
      await google.getByText(connected.find(a=>a.verifiedEmail==='intenet8821@gmail.com').label,{exact:true}).waitFor();
      const secondGoogle=connected.find(a=>a.verifiedEmail==='intenet1002@gmail.com').id;await panel.getByLabel('사용할 계정',{exact:true}).selectOption(secondGoogle);await panel.getByRole('button',{name:'프로젝트에 연결',exact:true}).click();await panel.getByText('이 프로젝트의 모든 연결 에이전트가 같은 계정 설정을 사용합니다.',{exact:true}).waitFor();const googleBinding=await page.request.post(url+'test/agent',{data:{operation:'project',targetId:'project-one'}}).then(r=>r.json());assert.equal(googleBinding.bindings['google-workspace'].accountId,secondGoogle);
      await panel.getByRole('button',{name:'프로젝트 Drive 읽기 확인',exact:true}).click();
      await panel.getByText('이 프로젝트에 연결된 계정으로 Drive 읽기를 확인했습니다.',{exact:true}).waitFor();
      for(const service of ['Gmail','Forms']){
        await panel.getByLabel('읽기를 확인할 Google 서비스',{exact:true}).selectOption(service);
        await panel.getByRole('button',{name:'프로젝트 '+service+' 읽기 확인',exact:true}).click();
        await panel.getByText('이 프로젝트에 연결된 계정으로 '+service+' 읽기를 확인했습니다.',{exact:true}).waitFor();
        assert.equal(await panel.getByText('qa_form_1',{exact:true}).count(),0);
      }
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-two');
      await panel.getByText('확인 요청 당시 선택한 프로젝트와 계정으로 Forms 읽기를 확인했습니다.',{exact:true}).waitFor();
      assert.equal(await panel.getByText('이 프로젝트에 연결된 계정으로 Forms 읽기를 확인했습니다.',{exact:true}).count(),0);
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');
      await panel.getByText('이 프로젝트에 연결된 계정으로 Forms 읽기를 확인했습니다.',{exact:true}).waitFor();
      const thirdGoogle=connected.find(a=>a.verifiedEmail==='intenet8821@gmail.com');
      const thirdCard=panel.getByText(thirdGoogle.label,{exact:true}).locator('..');await thirdCard.getByRole('button',{name:'기본 계정으로 사용',exact:true}).click();await thirdCard.getByRole('button',{name:'현재 기본 계정',exact:true}).waitFor();assert.equal(await panel.getByLabel('계정 이메일',{exact:true}).inputValue(),'intenet8821@gmail.com');assert.equal(await panel.getByLabel('사용할 계정',{exact:true}).inputValue(),secondGoogle,'Switching the device default preserves project overrides');
      await page.screenshot({path:new URL(id+'-google-multiple-accounts.png',output).pathname,fullPage:true});
      await panel.getByLabel('계정 이름',{exact:true}).fill('업무 문서');await panel.getByLabel('기존 사용자 인증 JSON (고급)',{exact:true}).setInputFiles({name:'synthetic-oauth.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({type:'authorized_user',client_id:'fake-client',client_secret:'fake-secret',refresh_token:'fake-refresh'}))});await panel.getByRole('button',{name:'계정 추가',exact:true}).click();await panel.getByText('계정을 저장했습니다. 연결 확인 후 프로젝트에 지정하세요.',{exact:true}).waitFor();await panel.getByText('업무 문서',{exact:true}).locator('..').getByRole('button',{name:'연결 확인',exact:true}).click();await panel.getByRole('status').filter({hasText:'연결 확인: intenet8821@gmail.com'}).waitFor();
      await page.request.post(url+'test/google-missing-gmail',{data:{accountId:secondGoogle}});
      await panel.getByLabel('읽기를 확인할 Google 서비스',{exact:true}).selectOption('Gmail');
      await panel.getByRole('button',{name:'프로젝트 Gmail 읽기 확인',exact:true}).click();
      const addRead=panel.getByText('Gmail 읽기 권한 추가',{exact:true});
      await addRead.waitFor();
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-two');
      await addRead.waitFor({state:'detached'});
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');
      await addRead.click();
      const recovery=addRead.locator('..').getByRole('region',{name:'브라우저 로그인',exact:true});
      const recoveryEmail=recovery.getByLabel('연결할 이메일',{exact:true});
      assert.equal(await recoveryEmail.inputValue(),'intenet1002@gmail.com');
      assert.equal(await recoveryEmail.getAttribute('readonly'),'');
      const gmailScope=recovery.getByRole('checkbox',{name:/^Gmail ·/});
      const formsScope=recovery.getByRole('checkbox',{name:/^Forms ·/});
      assert.equal(await gmailScope.isChecked(),true);
      assert.equal(await formsScope.isChecked(),false);
      const approveRead=recovery.getByRole('button',{name:'같은 Google 계정으로 승인하기',exact:true});
      await gmailScope.uncheck();
      assert.equal(await approveRead.isDisabled(),true);
      await gmailScope.check();
      await formsScope.check();
      const beforeRecovery=await page.request.get(url+'test/state').then(r=>r.json());
      assert.equal(beforeRecovery.googleLoginScopes.length,openedGoogleLogins,'Opening recovery does not open Google or start authorization');
      await approveRead.click();
      await recovery.getByRole('link',{name:'로그인 페이지 열기',exact:true}).waitFor();
      await page.request.post(url+'test/approve-login',{data:{googleEmail:'other@example.test'}});
      await recovery.getByText(/로그인 실패/).waitFor();
      const afterMismatch=await page.request.get(url+'test/state').then(r=>r.json());
      assert.equal(afterMismatch.accounts.length,beforeRecovery.accounts.length);
      await approveRead.click();
      await recovery.getByRole('link',{name:'로그인 페이지 열기',exact:true}).waitFor();
      await page.request.post(url+'test/approve-login');
      await recovery.getByText('intenet1002@gmail.com · 이메일 인증 완료',{exact:true}).waitFor();
      const reauthorized=await page.request.get(url+'test/state').then(r=>r.json());
      const newAccount=reauthorized.accounts.find(account=>account.verifiedEmail==='intenet1002@gmail.com'&&account.id!==secondGoogle);
      assert.ok(newAccount);
      assert.deepEqual(reauthorized.googleLoginScopes.at(-1).split(','),['drive.readonly','gmail.metadata','forms.body.readonly'].map(scope=>'https://www.googleapis.com/auth/'+scope));
      assert.equal(reauthorized.deviceDefaults['google-workspace'].accountId,thirdGoogle.id);
      assert.equal(await panel.getByLabel('사용할 계정',{exact:true}).inputValue(),secondGoogle);
      const savedBeforeRebind=await page.request.post(url+'test/agent',{data:{operation:'project',targetId:'project-one'}}).then(r=>r.json());
      assert.equal(savedBeforeRebind.bindings['google-workspace'].accountId,secondGoogle);
      await panel.getByLabel('사용할 계정',{exact:true}).selectOption(newAccount.id);
      await panel.getByRole('button',{name:'프로젝트에 연결',exact:true}).click();
      await panel.getByText('이 프로젝트의 모든 연결 에이전트가 같은 계정 설정을 사용합니다.',{exact:true}).waitFor();
      await panel.getByRole('button',{name:'프로젝트 Gmail 읽기 확인',exact:true}).click();
      await panel.getByText('이 프로젝트에 연결된 계정으로 Gmail 읽기를 확인했습니다.',{exact:true}).waitFor();
      await panel.getByLabel('CLI',{exact:true}).selectOption('github');await panel.getByLabel('계정 이메일',{exact:true}).fill('intenet1001@gmail.com');await panel.getByRole('button',{name:'기기 기본값 저장',exact:true}).click();await panel.getByText('이 기기의 기본 계정을 저장했습니다. 프로젝트에서 지정한 계정은 유지됩니다.',{exact:true}).waitFor();
      assert.equal(await panel.getByLabel('사용할 계정').inputValue(),company,'Saving a device default preserves the current project override');
      await page.request.post(url+'test/agent',{data:{operation:'bind',targetId:'project-two',provider:'github',binding:{accountId:'pcli_default',scope:'',resourceId:''},requestId:crypto.randomUUID()}});
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-two');await panel.getByText('기기 기본값을 따름',{exact:true}).waitFor();assert.match(await panel.getByLabel('사용할 계정').locator('option[value=pcli_default]').innerText(),/로그인 필요/);
      const blocked=await page.request.post(url+'test/agent',{data:{operation:'prepare-push',targetId:'project-two'}}).then(r=>r.json());assert.match(blocked.error,/로그인 필요/);assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).pushes.length,1);
      await panel.getByRole('button',{name:'브라우저로 계정 연결',exact:true}).click();await panel.getByText('브라우저 입력 코드: ABCD-1234',{exact:true}).waitFor();assert.equal(await panel.getByRole('link',{name:'로그인 페이지 열기',exact:true}).getAttribute('href'),'https://github.com/login/device');
      await page.request.post(url+'test/approve-login');await panel.getByText('intenet1001@gmail.com · 이메일 인증 완료',{exact:true}).waitFor();await page.waitForFunction(()=>Array.from(document.querySelectorAll('option')).some(o=>o.value==='pcli_default'&&o.textContent.includes('intenet1001@gmail.com')&&!o.textContent.includes('로그인 필요')));
      await panel.getByLabel('프로젝트',{exact:true}).selectOption('project-one');await page.waitForFunction(id=>Array.from(document.querySelectorAll('fieldset select')).some(s=>s.value===id),company);
      const quickPage=await browser.newPage({viewport});
      try{
        const oldLogin='a-different-google-login';
        const readOld=[];
        await quickPage.addInitScript(id=>localStorage.setItem('agentstoz-cli-login:project-cli:google-workspace',id),oldLogin);
        quickPage.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/agent-runtime/platform-cli'&&request.postDataJSON()?.loginId===oldLogin)readOld.push(true);});
        await quickPage.goto(url+'?google-quick');
        const picker=quickPage.getByLabel('Google Workspace 이 Mac 계정',{exact:true});
        await picker.locator('option[value="__add"]').waitFor({state:'attached'});
        const oldDefault=await picker.inputValue();
        assert.ok(oldDefault);
        await picker.selectOption('__add');
        const quick=quickPage.getByTestId('cli-quick-login');
        assert.equal(await quick.getByLabel('연결할 이메일',{exact:true}).count(),0);
        await quick.getByRole('button',{name:'공식 화면에서 로그인·인증',exact:true}).click();
        await quick.getByRole('link',{name:'로그인 페이지 열기',exact:true}).waitFor();
        await quickPage.waitForFunction(async count=>(await fetch('/test/state').then(r=>r.json())).browserOpens.filter(url=>new URL(url).hostname==='accounts.google.com').length===count,openedGoogleLogins+1);
        await quickPage.request.post(url+'test/approve-login',{data:{googleEmail:'chooser@example.test'}});
        await picker.locator('option').filter({hasText:'chooser@example.test'}).waitFor({state:'attached'});
        assert.equal(await picker.inputValue(),oldDefault);
        assert.equal((await quickPage.request.get(url+'test/state').then(r=>r.json())).deviceDefaults['google-workspace'].accountId,oldDefault);
        await quick.waitFor({state:'detached'});
        assert.deepEqual(readOld,[],'Quick adding cannot claim a receipt started in another screen');
        await quickPage.screenshot({path:new URL(id+'-google-quick-added.png',output).pathname,fullPage:true});
      }finally{await quickPage.close();}
      const nativePage=await browser.newPage({viewport});
      try{
        await nativePage.goto(url+'?native-drop&native-modal');const nativePanel=nativePage.getByTestId('platform-cli-settings');await nativePanel.locator(':scope > summary').click();await nativePanel.getByLabel('CLI',{exact:true}).selectOption('google-workspace');
        const nativeClient=nativePanel.getByRole('region',{name:'Google 클라이언트 준비',exact:true}),nativeZone=nativeClient.getByRole('group',{name:'Google JSON 파일 첨부 영역',exact:true});
        await nativeClient.getByRole('status').filter({hasText:'synthetic-picker'}).waitFor();assert.equal(await nativeZone.count(),0,'A prepared client offers the direct login first');await nativeClient.getByRole('button',{name:'클라이언트 설정 관리',exact:true}).click();await nativeZone.scrollIntoViewIfNeeded();await nativePage.waitForFunction(()=>window.__TAURI_INTERNALS__?.callbacks?.size>=4);
        const box=await nativeZone.boundingBox(),position={x:box.x+10,y:box.y+10};
        const nativeDrop=async(path,file)=>nativePage.evaluate(async({path,file,position})=>{const h=window.__nativeGoogleDrop;h.files[path]=file;await h.emit('tauri://drag-enter',{paths:[path],position});await h.emit('tauri://drag-drop',{paths:[path],position});},{path,file,position});
        assert.equal(await nativePage.evaluate(p=>window.__nativeGoogleDrop.owns(p),position),true,'Native JSON area owns the drop instead of a project or Workroom');
        await nativeDrop('/synthetic/oversized.json',{size:16_385,text:'unread'});await nativeClient.getByText('16KB 이하의 Google 클라이언트 JSON을 선택하세요.',{exact:true}).waitFor();assert.deepEqual(await nativePage.evaluate(()=>window.__nativeGoogleDrop.reads),[],'Oversized native files are not read');
        await nativeDrop('/synthetic/console-client.json',{text:consoleJson('synthetic-native')});await nativeClient.getByRole('status').filter({hasText:'synthetic-native'}).waitFor();assert.deepEqual(await nativePage.evaluate(()=>window.__nativeGoogleDrop.reads),['/synthetic/console-client.json']);
        await nativeClient.getByText('첨부 완료: console-client.json',{exact:true}).waitFor();
        await nativePage.screenshot({path:new URL(id+'-native-json-drop.png',output).pathname,fullPage:true});
      }finally{await nativePage.close();}
      // App settings (2026-11-23): the switcher above already signs in, finds GitHub logins and removes (asking twice); this panel
      // offered the same accounts again, removing on one click. A check's result sits under the cards and says nothing stale.
      const inAppPage=await browser.newPage({viewport});
      try{
        inAppPage.on('pageerror',e=>errors.push(e.message));await inAppPage.goto(url+'?in-app');const inApp=inAppPage.getByTestId('platform-cli-settings');await inApp.locator(':scope > summary').click();
        await inApp.getByLabel('CLI',{exact:true}).selectOption('supabase');await inApp.getByRole('button',{name:'연결 확인',exact:true}).first().waitFor();
        await inApp.getByText('설치 확인됨. 「서비스 계정」의 「Supabase 이 Mac 계정」에서 사용할 계정을 고르거나 「＋ 다른 계정 로그인해서 추가…」를 선택하세요.',{exact:true}).waitFor();
        for(const name of ['브라우저로 계정 연결','기존 로그인 확인·연결','기존 GitHub 로그인 찾기','목록에서 제외','기기 기본값 저장'])assert.equal(await inApp.getByRole('button',{name,exact:true}).count(),0,name+' belongs to the switcher above');
        await inApp.getByRole('button',{name:'연결 확인',exact:true}).first().click();const checked=inApp.getByRole('status').filter({hasText:'연결 확인:'});await checked.waitFor();
        assert.equal(await inApp.getByText('이 계정의 실제 연결을 확인하고 있습니다',{exact:false}).count(),0,'No second, stale "checking" line');
        assert.equal(await inAppPage.evaluate(()=>{const box=[...document.querySelectorAll('[role=status]')].find(e=>e.textContent.includes('연결 확인:'));const project=document.querySelector('fieldset');return !!box&&!!project&&!!(box.compareDocumentPosition(project)&Node.DOCUMENT_POSITION_FOLLOWING);}),true,'The result sits above the project form, under the cards');
        await inAppPage.screenshot({path:new URL(id+'-in-app-settings.png',output).pathname,fullPage:true});
        await inAppPage.evaluate(()=>{
          localStorage.setItem('portmanager-lang','en');
          window.dispatchEvent(new CustomEvent('agentstoz:language',{detail:'en'}));
        });
        await inApp.getByText('Installed. In “Service accounts,” use “Supabase account for this Mac” to choose an account or select “＋ Sign in to add another account…”.',{exact:true}).waitFor();
      }finally{await inAppPage.close();}
      await page.getByRole('button',{name:'English',exact:true}).click();await panel.getByText('Project CLI accounts',{exact:true}).waitFor();await panel.getByLabel('Project',{exact:true}).waitFor();await page.getByRole('button',{name:'프로젝트 푸시',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByLabel('GitHub account').waitFor();await dialog.getByRole('button',{name:'Review destination',exact:true}).click();await dialog.getByText('Existing login · company',{exact:true}).waitFor();await page.screenshot({path:new URL(id+'-english-push.png',output).pathname,fullPage:true});await dialog.getByRole('button',{name:'Close',exact:true}).click();assert.equal((await page.request.get(url+'test/state').then(r=>r.json())).pushes.length,1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Account manager fits viewport');assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await page.screenshot({path:new URL(id+'-settings.png',output).pathname,fullPage:true});
      results.push({id,passed:true,checks:['in-app-no-duplicate-account-controls','in-app-check-result-under-cards','device-default-pending-no-fallback','browser-approval-email-proof','project-override-preserved','inherit-device-default','native-default-origin','native-logins-without-import','per-project-binding','app-agent-two-way-binding','review-does-not-push','selected-account-and-repository','one-push','credential-input-cleared','app-supabase-separation','supabase-check','vercel-check','google-user-oauth-import-check','google-console-desktop-upload','browser-json-drop','single-file-drop-limit','oversized-drop-preserves-config','tauri-native-json-drop','native-drop-single-owner','wrong-file-refused','client-upload-is-not-login','three-google-accounts-one-client','google-account-choice-keeps-default','google-project-account-selection','google-project-drive-verification','google-missing-scope-recovery','one-click-verified-default-switch','client-secret-not-rendered','english-settings-and-review','no-overflow','no-external-traffic']});console.log(id+': platform CLI account journeys passed');
    }catch(error){await page?.screenshot({path:new URL(id+'-failure.png',output).pathname,fullPage:true}).catch(()=>{});results.push({id,passed:false,error:String(error)});throw error;}
    finally{await browser?.close();child.kill();await child.exited;}
  }
}finally{await writeFile(new URL('results.json',output),JSON.stringify({source:'isolated-real-components-fake-providers',results},null,2));}
