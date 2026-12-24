/** Rendered UI + real local support host. Browser SDK, official OAuth and provider CLI are synthetic boundaries;
 * these results are not native computer-use, real Google sign-in or installed-CEF evidence. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium, webkit} from 'playwright';
import {createAssistScreenFixture} from './fixtures/helpdesk-assist-server.ts';

const output = join(import.meta.dir, '../output/playwright/helpdesk-assist');
mkdirSync(output, {recursive: true});
const results = [];
const resultFile = join(output, 'results.json');
const source = 'real-support-host-real-components-synthetic-browser-OAuth-CLI';
writeFileSync(resultFile, JSON.stringify({source, state: 'running', passed: false, results}, null, 2));
process.on('exit', code => writeFileSync(resultFile, JSON.stringify({source, state: code === 0 ? 'completed' : 'failed', passed: code === 0, results}, null, 2)));
const state = async fixture => (await fetch(fixture.url + 'fixture/state')).json();
async function waitState(fixture, predicate, timeout = 15_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const current = await state(fixture);
    if (predicate(current)) return current;
    await new Promise(r => setTimeout(r, 80));
  }
  throw Error('Fixture state did not reach the expected observable result');
}
async function begin(page, fixture, service = 'github', project = 'existing') {
  await page.goto(fixture.url + '?service=' + service);
  const start = page.getByRole('button', {name: '이 범위로 함께 진행', exact: true});
  await start.waitFor();
  assert.equal(await start.isDisabled(), true, 'scope confirmation is required');
  assert.equal((await state(fixture)).actions.length, 0, 'opening never moves a browser');
  assert.equal((await state(fixture)).operations.some(o => o.startsWith('platform:login-')), false, 'opening never signs in');
  if (service === 'google-workspace') {
    await page.getByLabel('연결할 Google 이메일', {exact:true}).fill('Fixture@example.test');
    if(project==='existing'){
      await page.getByText('Drive 외에 준비할 Workspace API',{exact:true}).click();
      await page.getByRole('checkbox',{name:'Gmail',exact:true}).check();
      await page.getByRole('checkbox',{name:'Sheets',exact:true}).check();
    }
    if (project === 'new') await page.getByRole('radio', {name: '새 프로젝트', exact: true}).check();
    else {
      await page.getByLabel('프로젝트 ID', {exact: true}).fill('invalid project');
      assert.equal(await start.isDisabled(), true);
      await page.getByLabel('프로젝트 ID', {exact: true}).fill('fixture-project-123');
    }
  }
  await page.getByRole('checkbox', {name: /이 범위에서 허용된 화면 이동/}).check();
  assert.equal(await start.isEnabled(), true);
  await start.click();
}
async function currentStep(page, title) {
  await page.locator('.assist-steps li[aria-current="step"]').filter({hasText: title}).waitFor();
}
async function confirmHuman(page) {
  await page.getByRole('button', {name: '직접 마쳤어요 · 이어서 진행', exact: true}).click();
}
async function finishLogin(page, fixture) {
  const connect = page.getByRole('button', {name: '브라우저로 계정 연결', exact: true});
  await connect.waitFor();
  assert.equal(await connect.getAttribute('data-assist-action'), 'true', 'the exact app login button is marked');
  await page.getByTestId('assist-human-cue').locator('svg').waitFor();
  await connect.click();
  await waitState(fixture, s => s.operations.some(o => ['platform:login-start', 'platform:login-add-start', 'platform:login-onboarding-start'].includes(o)));
  await page.getByRole('button', {name: '공식 로그인 완료 (시험 응답)', exact: true}).click();
  const finished = await waitState(fixture, s => s.run?.state === 'completed');
  assert.equal(finished.run.checks.find(c => c.id === 'connection')?.state, 'ok');
  await page.getByText('실제 연결 확인됨', {exact: true}).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'successful linking must not send an invalid human-done');
  assert.equal(finished.operations.filter(o => ['platform:login-start', 'platform:login-add-start', 'platform:login-onboarding-start'].includes(o)).length, 1);
}

for (const [engineName, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  try {
    for (const width of [390, 1120]) {
      const context = await browser.newContext({viewport: {width, height: 1000}});
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(20_000); page.on('pageerror', e => errors.push(e.message));
      let fixture;
      try {
        fixture = await createAssistScreenFixture({holdCheck: true});
        await begin(page, fixture);
        await waitState(fixture, s => s.waitingCheck);
        const stop = page.getByRole('button', {name: '도움 끝내기', exact: true});
        assert.equal(await stop.isEnabled(), true, 'cancel stays available while a provider check is pending');
        const cancelStarted = performance.now();
        await stop.click();
        await waitState(fixture, s => s.run?.state === 'cancelled', 5000);
        const cancelMs = Math.round(performance.now() - cancelStarted);
        await page.getByRole('button', {name: '대기 중인 검사 응답 보내기', exact: true}).click();
        await page.getByRole('button', {name: '원래 화면으로', exact: true}).waitFor();
        assert.equal((await state(fixture)).run.state, 'cancelled');
        assert.equal(await page.getByRole('alert').count(), 0, 'a late progress reply must not replace cancellation');
        await page.screenshot({path: join(output, `${engineName}-${width}-cancel.png`), fullPage: true});
        await fixture.close(); fixture = null;

        fixture = await createAssistScreenFixture();
        await page.addInitScript(() => {
          window.fixtureOnboardingHidden = true;
          Object.defineProperty(document, 'hidden', {get: () => window.fixtureOnboardingHidden});
        });
        await begin(page, fixture);
        await waitState(fixture, s => s.run?.state === 'assisting');
        await page.waitForTimeout(400);
        assert.equal((await state(fixture)).operations.filter(o => o === 'assist-advance').length, 0, 'no delegated step runs in the hidden window');
        const resumedAt = performance.now();
        await page.evaluate(() => { window.fixtureOnboardingHidden = false; document.dispatchEvent(new Event('visibilitychange')); });
        await waitState(fixture, s => s.run?.state === 'waiting-human', 6000);
        const resumeToHandoffMs = Math.round(performance.now() - resumedAt);
        await page.getByTestId('assist-human-cue').getByText('에고라이트 창에서 확인').waitFor();
        await confirmHuman(page); // Official signup is a separate human step.
        await currentStep(page, '공식 CLI 로그인');
        await finishLogin(page, fixture);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'no horizontal overflow');
        await page.screenshot({path: join(output, `${engineName}-${width}-connected.png`), fullPage: true});
        await page.getByRole('button', {name: '원래 화면으로', exact: true}).click();
        await page.getByText('원래 화면으로 돌아왔습니다.', {exact: true}).waitFor();
        assert.deepEqual(errors, []);
        results.push({engine: engineName, width, passed: true, fixtureTimingsMs:{cancelMs,resumeToHandoffMs}, journeys: ['visibility-resume','human-action-marker','explicit-scope', 'cancel-during-pending-check', 'late-reply-after-cancel', 'signup-human-handoff', 'official-login-single-request', 'link-to-verify', 'return-to-origin', 'no-overflow']});
        console.log(`${engineName}-${width}: support control and login journeys passed`);
      } catch (error) {
        await page.screenshot({path: join(output, `${engineName}-${width}-failure.png`), fullPage: true}).catch(() => {});
        throw error;
      } finally { await fixture?.close(); await context.close(); }
    }

    // GWS's longer preparation route is rendered once per engine; both narrow and wide layouts above use the same UI.
    const context = await browser.newContext({viewport: {width: 1120, height: 1000}});
    const page = await context.newPage(); page.setDefaultTimeout(25_000);
    const fixture = await createAssistScreenFixture();
    try {
      await begin(page, fixture, 'google-workspace');
      await currentStep(page, '동의 화면 · 앱 이름과 이메일');
      await confirmHuman(page);
      await currentStep(page, '동의 화면 · 테스트 사용자');
      await page.getByTestId('assist-human-cue').getByText(/테스트 사용자\(Test users\).*「저장」/).waitFor();
      await confirmHuman(page);
      await currentStep(page, '데스크톱 앱 클라이언트 입력 준비');
      await confirmHuman(page);
      await currentStep(page, 'JSON을 앱에 직접 첨부');
      await page.locator('[data-assist-action="true"]').getByText('파일 선택', {exact:true}).waitFor();
      const client = JSON.stringify({installed: {project_id: 'fixture-project-123', client_id: 'fixture.apps.googleusercontent.com', client_secret: 'GOCSPX_fixture_test_only',
        auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: 'https://oauth2.googleapis.com/token', redirect_uris: ['http://localhost']}});
      await page.locator('input[type=file]').setInputFiles({name: 'fixture-desktop.json', mimeType: 'application/json', buffer: Buffer.from(client)});
      await currentStep(page, '공식 Google 인증');
      assert.equal((await page.content()).includes('GOCSPX_fixture_test_only'), false, 'client secret never becomes rendered content');
      await finishLogin(page, fixture);
      const complete = await state(fixture);
      assert.ok(complete.actions.some(a => a.kind === 'click' && a.label === '사용'), 'delegated API enable is done without user clicks');
      assert.deepEqual(complete.actions.filter(a=>a.kind==='navigate'&&a.label.startsWith('/apis/library/')).map(a=>a.label),
        ['/apis/library/drive.googleapis.com','/apis/library/sheets.googleapis.com','/apis/library/gmail.googleapis.com']);
      assert.equal(complete.run.decisions.email,'fixture@example.test');
      assert.ok(complete.actions.some(a => a.kind === 'fill'), 'delegated fields are filled without user input');
      assert.equal(complete.actions.some(a => a.label === '만들기' || a.label === '저장'), false, 'create/save confirmations stay human');
      for (const id of ['console', 'client', 'login', 'connection']) assert.equal(complete.run.checks.find(c => c.id === id)?.state, 'ok', id);
      await page.screenshot({path: join(output, `${engineName}-gws-connected.png`), fullPage: true});
      results.push({engine: engineName, width: 1120, passed: true, journeys: ['gws-reviewed-preparation', 'create-save-human-only', 'client-json-direct-attachment', 'no-secret-in-rendered-page', 'official-login', 'separate-connection-proof']});
      console.log(`${engineName}: GWS preparation/attachment/login journey passed`);
    } catch (error) {
      await page.screenshot({path: join(output, `${engineName}-gws-failure.png`), fullPage: true}).catch(() => {});
      throw error;
    } finally { await fixture.close(); await context.close(); }

    const signinContext = await browser.newContext({viewport: {width: 390, height: 900}});
    const signinPage = await signinContext.newPage();
    const cloudflareContext = await browser.newContext({viewport:{width:390,height:1000}});
    const cloudflareFixture = await createAssistScreenFixture();
    try {
      const page = await cloudflareContext.newPage();
      await begin(page,cloudflareFixture,'cloudflare');
      await currentStep(page,'Cloudflare 공식 가입');
      await page.getByText(/확인 이메일까지 마치거나 기존 계정에 로그인했다면/).waitFor();
      await confirmHuman(page);
      await currentStep(page,'Cloudflare One에서 Zero Trust 조직 확인');
      await page.getByText(/Free 플랜도 결제정보 입력 화면이 표시될 수 있습니다/).waitFor();
      await confirmHuman(page);
      await page.getByText('안내를 마쳤습니다 · 실제 연결은 확인하지 않았습니다',{exact:true}).waitFor();
      const finished=await state(cloudflareFixture);
      assert.deepEqual(finished.actions,[{kind:'navigate',label:'/sign-up'},{kind:'navigate',label:'/'}]);
      await page.getByRole('button',{name:'원래 화면으로',exact:true}).click();
      await page.getByText('원래 화면으로 돌아왔습니다.',{exact:true}).waitFor();
      results.push({engine:engineName,width:390,passed:true,journeys:['cloudflare-official-page-handoff','cloudflare-leaves-connection-unverified']});
    }finally{await cloudflareFixture.close();await cloudflareContext.close();}

    const signinFixture = await createAssistScreenFixture({unverifiedSignup:true});
    try {
      await begin(signinPage, signinFixture);
      const checkAgain = signinPage.getByRole('button', {name:'현재 화면 다시 확인',exact:true});
      await checkAgain.waitFor();
      assert.equal((await state(signinFixture)).run.waiting.reason, 'unverified-page');
      await signinPage.getByTestId('assist-human-cue').getByText(/계정 정보를 입력하지 마세요/).waitFor();
      const finishedSignup = signinPage.getByRole('button', {name:'직접 마쳤어요 · 이어서 진행',exact:true});
      assert.equal(await finishedSignup.count(), 0);
      assert.equal((await state(signinFixture)).actions.some(a=>a.kind==='click'||a.kind==='fill'), false);
      await signinPage.request.post(signinFixture.url + 'fixture', {data:{operation:'restore-sign-in'}});
      await checkAgain.click();
      await finishedSignup.waitFor();
      assert.equal((await state(signinFixture)).run.waiting.reason, 'sign-in');
      results.push({engine:engineName,width:390,passed:true,journeys:['unverified-sign-in-recheck']});
      console.log(`${engineName}: unverified sign-in and trusted-page recovery passed`);
    } finally { await signinFixture.close(); await signinContext.close(); }

    const openingContext = await browser.newContext({viewport: {width: 390, height: 1000}});
    const openingPage = await openingContext.newPage();
    const openingFixture = await createAssistScreenFixture({ownedBrowser:true});
    try {
      await openingPage.addInitScript(() => {
        window.isTauri = true;
        window.fixtureOwnedOpenCount = 0;
        window.__TAURI_INTERNALS__ = {invoke: async (command, args) => {
          if(command!=='workroom_browser_native')throw Error('Unexpected native fixture command');
          if(args.operation==='open'){
            window.fixtureOwnedOpenCount++;
            // Simulate Chromium still starting after the first open request.
            return await new Promise(() => {});
          }
          return {available:true,tabs:[]};
        }};
      });
      await begin(openingPage, openingFixture, 'google-workspace');
      await openingPage.waitForFunction(() => window.fixtureOwnedOpenCount === 1, null, {timeout:10_000});
      await openingPage.waitForTimeout(450);
      const opening = await state(openingFixture);
      assert.equal(opening.run.step, 'project');
      assert.equal(opening.run.state, 'assisting');
      assert.equal(opening.operations.filter(o => o === 'assist-advance').length, 1, 'only the local check may advance before Chromium connects');
      assert.equal(opening.actions.length, 0, 'no delegated browser action may run while the view is opening');
      assert.equal(await openingPage.evaluate(() => window.fixtureOwnedOpenCount), 1, 'the reviewed page receives one open request');
      await openingPage.getByText('아젠투지브라우저 연결을 기다리고 있어요.',{exact:true}).waitFor();
      await openingPage.getByRole('button',{name:'도움 끝내기',exact:true}).click();
      await waitState(openingFixture, s => s.run?.state === 'cancelled');
      results.push({engine:engineName,width:390,passed:true,journeys:['owned-browser-auto-open','wait-for-native-connection','cancel-during-native-open']});
    } finally {await openingFixture.close();await openingContext.close();}

    const projectContext = await browser.newContext({viewport: {width: 390, height: 1000}});
    const projectPage = await projectContext.newPage(); projectPage.setDefaultTimeout(15_000);
    const projectFixture = await createAssistScreenFixture({ownedBrowser:true});
    try {
      await begin(projectPage, projectFixture, 'google-workspace', 'new');
      await waitState(projectFixture, s => s.run?.step === 'project' && s.run.waiting?.reason === 'approval');
      const approve=projectPage.getByRole('button', {name: '「AgentsToZ CLI」 만들기 승인', exact: true});
      assert.equal((await state(projectFixture)).actions.some(a => a.label === '만들기'), false);
      await approve.click();
      await projectPage.getByTestId('assist-human-cue').getByText(/새 프로젝트 생성 완료 알림/).waitFor();
      await projectPage.getByRole('button', {name: '새 프로젝트 생성 완료 (시험 응답)', exact: true}).click();
      await confirmHuman(projectPage);
      const resumed = await waitState(projectFixture, s => s.run?.links.projectId === 'fixture-project-123' && s.run.step !== 'project', 8_000);
      assert.equal(resumed.run.links.projectId, 'fixture-project-123', 'read the new project URL only after explicit takeback');
      assert.equal(resumed.actions.filter(a => a.label === '만들기').length, 1);
      await projectPage.screenshot({path: join(output, `${engineName}-390-new-project.png`), fullPage: true});
      results.push({engine: engineName, width: 390, passed: true, journeys: ['new-project-click-after-approval', 'takeback-before-SDK-URL-read', 'validated-project-before-api-preparation']});
      console.log(`${engineName}: new-project handoff and continuation passed`);
    } catch (error) {
      await projectPage.screenshot({path: join(output, `${engineName}-new-project-failure.png`), fullPage: true}).catch(() => {});
      throw error;
    } finally { await projectFixture.close(); await projectContext.close(); }
  } finally { await browser.close(); }
}
writeFileSync(resultFile, JSON.stringify({source, state: 'completed', passed: true, results}, null, 2));
