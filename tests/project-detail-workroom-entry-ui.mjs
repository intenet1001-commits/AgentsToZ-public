/**
 * Served-surface verification for the removal of the duplicated
 * 「프로젝트 대화 기록 · AgentsToZ에서 대화」 card from the project detail panel.
 *
 * Owned Vite build + synthetic API only — never the live sidecar on 3001.
 * Renders the real project detail surface at a desktop and a mobile width,
 * asserts the duplicate is gone, asserts the surviving Workroom entry point
 * still works, and writes screenshots for human inspection.
 *
 * Usage: bun tests/project-detail-workroom-entry-ui.mjs <viteDistDir> [screenshotDir]
 */
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';
import {AI_TERMINAL_PREFIX} from '../src/aiTerminalProtocol.ts';

const dist = process.argv[2];
if (!dist) throw new Error('Pass an isolated Vite build directory');
const shotDir = process.argv[3] ?? join(process.cwd(), '.agentstoz', 'maintainer', 'ui-evidence');
mkdirSync(shotDir, {recursive: true});

const PROJECT = {
  id: 'fixture-project-id',
  name: 'agent-framework-config',
  port: 9310,
  folderPath: '/fixture/projects/agent-framework-config',
  deployUrl: 'https://first-preview.example.test/',
  isRunning: false,
  favorite: false,
};
const SECOND_PREVIEW = {
  id: 'fixture-preview-2', name: 'second-preview', port: 9311,
  folderPath: '/fixture/projects/second-preview', deployUrl: 'https://second-preview.example.test/',
  isRunning: false, favorite: false,
};

const viewportHeader = 'x-agents-to-z-fixture-viewport';
const terminalFixtures = new Map();
const unattributedTerminalRequests = [];
const isTerminalPath = path => path === AI_TERMINAL_PREFIX || path.startsWith(AI_TERMINAL_PREFIX + '/');

async function terminalResponse(req, path) {
  const viewport = req.headers.get(viewportHeader);
  if (!terminalFixtures.has(viewport) || req.method !== 'POST') {
    unattributedTerminalRequests.push({viewport, path, method:req.method});
    return Response.json({error:'unexpected terminal fixture request'}, {status:400});
  }
  const fixture = terminalFixtures.get(viewport);
  const body = await req.json().catch(() => null);
  if (path === AI_TERMINAL_PREFIX && (!body || typeof body.operation !== 'string')) {
    fixture.invalid.push({path, body});
    return Response.json({error:'invalid terminal fixture request'}, {status:400});
  }
  const operation = body?.operation;
  if (operation === 'start' || operation === 'close') {
    fixture.transitions.push({path, operation:body.operation, targetId:body.targetId, sessionId:body.sessionId});
    if (body.operation === 'close' || fixture.session || body.targetId !== PROJECT.id || path !== AI_TERMINAL_PREFIX) {
      return Response.json({error:'unexpected terminal lifecycle change'}, {status:409});
    }
    fixture.session = {
      id:'fixture-session-0001',
      targetId:body.targetId,
      agent:body.agent,
      state:'running',
      createdAt:new Date().toISOString(),
      exitCode:null,
      cols:80,
      rows:24,
    };
    return Response.json({session:fixture.session});
  }
  if (operation === 'read') {
    return Response.json({session:fixture.session, chunks:[], nextCursor:0, truncated:false, hasMore:false});
  }
  if (operation === 'resize') {
    return Response.json({session:fixture.session});
  }
  return Response.json({sessions:fixture.session ? [fixture.session] : []});
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: req => {
    const path = new URL(req.url).pathname;
    if (isTerminalPath(path)) return terminalResponse(req, path);
    if (path === '/api/last-git-activity' && req.method === 'POST') return Response.json({});
    return new Response(Bun.file(join(dist, path === '/' ? 'index.html' : path)));
  },
});
const origin = `http://127.0.0.1:${server.port}`;

let browser;
const results = [];

const VIEWPORTS = [
  {label: 'desktop-1440x900', width: 1440, height: 900, isMobile: false},
  {label: 'desktop-1100x850', width: 1100, height: 850, isMobile: false},
  {label: 'mobile-390x844', width: 390, height: 844, isMobile: true},
];

try {
  browser = await chromium.launch();

  for (const vp of VIEWPORTS) {
    let savedPorts = vp.isMobile ? [PROJECT] : [PROJECT, SECOND_PREVIEW];
    const terminal = {transitions:[], invalid:[], session:null};
    terminalFixtures.set(vp.label, terminal);
    const paseoOpens = [];
    const browserOpens = [];
    const browserOpenFailures = new Map();
    let initialBrowserOpenGate;
    const retryChat = {serverId:"srv_fixtureChat",agentId:"12345678-0000-4000-8000-0000000000aa"};
    const recentReceipt = {serverId:retryChat.serverId,agentId:"12345678-0000-4000-8000-0000000000bb"};
    let missingReceipt = false;
    let hermesChecks = 0;
    let pendingHermesSetup;
    let recentUnverified = false;
    let recentAvailable = false;
    let recentReplayAttempts = 0;
    const context = await browser.newContext({
      viewport: {width: vp.width, height: vp.height},
      deviceScaleFactor: 2,
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      extraHTTPHeaders:{[viewportHeader]:vp.label},
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));

    // Apply the same synthetic host to newly opened popups too.
    await context.route('**/*', async route => {
      const req = route.request();
      const u = new URL(req.url());
      if (!u.pathname.startsWith('/api/') && u.hostname === '127.0.0.1') return route.continue();

      if (u.pathname === '/api/paseo-project-options') {
        assert.equal(req.method(), 'POST');
        assert.deepEqual(JSON.parse(req.postData()), {portId: PROJECT.id});
        return route.fulfill({status: 200, contentType: 'application/json',
          body: JSON.stringify({success:true, recent:recentAvailable, ...(recentUnverified?{recentCheck:'unverified'}:{}), hermesSetup:true,
            providers:[{id:'claude',label:'Claude'},{id:'codex',label:'Codex'}]})});
      }
      if (u.pathname === '/api/open-paseo-project') {
        assert.equal(req.method(), 'POST');
        const request=JSON.parse(req.postData());
        paseoOpens.push(request);
        if(request.choice==='new'&&missingReceipt)return route.abort('failed');
        if(request.choice==='new')return route.fulfill({status:503,json:{success:false,outcome:'unknown',retryChat,
          error:'Paseo 대화는 시작됐습니다. 창 열기를 확인하지 못했습니다.'}});
        if(request.choice==='recent'&&recentAvailable)return route.fulfill({status:409,json:{success:false,outcome:'not-opened',retryChat:recentReceipt,
          error:'Paseo의 최근 대화 창을 열지 못했습니다.'}});
        if(request.choice==='reopen-chat'&&request.retryChat.agentId===recentReceipt.agentId&&++recentReplayAttempts===1)
          return route.fulfill({status:503,json:{success:false,outcome:'unknown',error:'Paseo의 창 열기 응답을 확인하지 못했습니다.'}});
        if(request.choice==='enable-hermes'){
          hermesChecks++;
          if(hermesChecks===1 && pendingHermesSetup) await pendingHermesSetup;
          return hermesChecks===1
            ? route.fulfill({status:503,json:{success:false,hermesConfigured:true,error:'Hermes 설정을 확인한 뒤 다시 시도하세요.'}})
            : route.fulfill({status:200,json:{success:true,recent:false,providers:[{id:'hermes',label:'Hermes'}]}});
        }
        return route.fulfill({status: 200, contentType: 'application/json', body: '{"success":true}'});
      }

      if (u.pathname === '/api/ports/merge') {
        savedPorts = JSON.parse(req.postData()).ports;
        return route.fulfill({status: 200, contentType: 'application/json', body: '{"success":true}'});
      }
      if (u.pathname === '/api/open-browser') {
        const request = JSON.parse(req.postData());
        browserOpens.push(request);
        if (initialBrowserOpenGate) await initialBrowserOpenGate;
        const failures = browserOpenFailures.get(request.url) ?? 0;
        if (failures > 0) {
          browserOpenFailures.set(request.url, failures - 1);
          return route.fulfill({status:503,json:{success:false,error:'선택한 브라우저를 열지 못했습니다.'}});
        }
        return route.fulfill({json:{success:true}});
      }
      // A request can reach the loopback server while Chromium tears down routing.
      // Give the terminal one recorder so even those late requests reach our assertions.
      if (u.origin === origin && isTerminalPath(u.pathname)) return route.continue();
      if (u.pathname === '/api/agent-runtime/targets') {
        // Shape is enforced by normalizeAgentRuntimeTargetsResponse in
        // src/agentRuntimeApiContract.ts — hasExactKeys rejects extra or missing
        // keys, so this fixture mirrors the contract exactly.
        return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({
          protocolVersion: 'agentstoz-tasks-v2',
          targets: [{
            targetId: PROJECT.id,
            projectTargetId: PROJECT.id,
            label: PROJECT.name,
            scope: 'main',
            branch: null,
            locked: false,
            worktreeCapable: false,
          }],
          complete: true,
        })});
      }
      if (u.pathname === '/api/agentstoz-use/workroom-navigation') {
        return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({success: true, navigation: null})});
      }
      if (u.pathname === '/api/code-app-launch-options') {
        return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({success: true, options: []})});
      }
      const values = {
        '/api/ports': savedPorts,
        '/api/portal': {},
        '/api/workspace-roots': [{id: 'fixture-root', name: '테스트 작업 폴더', path: '/fixture/projects'}],
        '/api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
        '/api/portal/safety-lease/release': {released: true},
        '/api/health': {status: 'ok'},
        '/api/last-git-activity': {},
        '/api/onboarding/status': {stage: 'ready'},
        '/api/check-port-status': {isRunning: false},
      };
      return route.fulfill({
        status: Object.hasOwn(values, u.pathname) ? 200 : 503,
        contentType: 'application/json',
        body: JSON.stringify(values[u.pathname] ?? {error: 'fixture blocked'}),
      });
    });

    await page.goto(origin);

    // Open the project detail surface that this change edits.
    // The sidebar row wraps the name with sibling text ("관리 프로젝트", ":9310"),
    // so match the name node itself rather than an exact full-row string.
    const row = page.getByText(PROJECT.name, {exact: false}).first();
    await row.waitFor({timeout: 20000});
    await row.click();

    // The surviving Workroom entry point must render.
    // testId comes from App.tsx: <ProjectLaunchActions testId="detail-project-launch" ...>
    // and the component renders `${testId}-workroom` on the Workroom button.
    const launch = page.getByTestId('detail-project-launch-workroom').first();
    await launch.waitFor({timeout: 15000});

    // The duplicate must be gone from the served DOM, not just from source.
    const duplicatePanel = await page.locator('[data-testid="desktop-project-app-panel"]').count();
    const duplicateButton = await page.locator('[data-testid="detail-agentstoz-conversation"]').count();
    const duplicateText = await page.getByText('AgentsToZ에서 대화', {exact: false}).count();
    const duplicateHeading = await page.getByText('프로젝트 대화 기록', {exact: false}).count();

    assert.equal(duplicatePanel, 0, `${vp.label}: duplicate panel still rendered`);
    assert.equal(duplicateButton, 0, `${vp.label}: duplicate button still rendered`);
    assert.equal(duplicateText, 0, `${vp.label}: duplicate label text still rendered`);
    assert.equal(duplicateHeading, 0, `${vp.label}: duplicate heading still rendered`);

    // Text layout: the surviving control must be visible, not clipped, and tappable.
    const box = await launch.boundingBox();
    assert.ok(box, `${vp.label}: Workroom control has no box`);
    assert.ok(box.width > 40, `${vp.label}: Workroom control too narrow (${box.width})`);
    assert.ok(box.height >= 24, `${vp.label}: Workroom control too short (${box.height})`);
    assert.ok(box.x >= 0 && box.x + box.width <= vp.width + 1,
      `${vp.label}: Workroom control overflows horizontally (x=${box.x} w=${box.width} vp=${vp.width})`);

    const label = (await launch.innerText()).replace(/\s+/g, ' ').trim();
    const clipped = await launch.evaluate(el => el.scrollWidth > el.clientWidth + 1);
    assert.equal(clipped, false, `${vp.label}: Workroom control label is clipped ("${label}")`);

    // Evidence BEFORE the click: this is the surface the change edits.
    const beforeShot = join(shotDir, `project-detail-${vp.label}.png`);
    await page.screenshot({path: beforeShot, fullPage: false});
    const detailShot = join(shotDir, `project-detail-${vp.label}-panel.png`);
    await page.locator('[data-testid="detail-project-launch"]').first()
      .screenshot({path: detailShot}).catch(() => {});

    const providerApps = page.getByTestId('detail-provider-apps');
    await providerApps.locator('summary').click();
    const paseo = providerApps.getByRole('button', {name:'Paseo 앱에서 열기'});
    await paseo.click();
    // No recent Paseo conversation here: the chooser offers only a new one, which needs a first message.
    const paseoDialog = page.getByTestId('paseo-open-dialog');
    await paseoDialog.getByTestId('paseo-open-task').waitFor();
    assert.equal(await paseoDialog.getByTestId('paseo-open-recent').count(), 0);
    assert.equal(await paseoDialog.getByTestId('paseo-open-new').isDisabled(), true);
    await paseoDialog.getByTestId('paseo-open-provider').selectOption('codex');
    await paseoDialog.getByTestId('paseo-open-task').fill('README 읽고 요약해줘');
    await paseoDialog.getByTestId('paseo-open-new').click();
    await paseoDialog.getByRole('alert').getByText('Paseo 대화는 시작됐습니다. 창 열기를 확인하지 못했습니다.').waitFor({timeout:7000});
    assert.equal(await paseoDialog.getByTestId('paseo-open-new').count(), 0, 'a started chat cannot submit the first message again from this screen');
    const reopen = paseoDialog.getByRole('button', {name:'같은 Paseo 대화 열기'});
    await paseoDialog.locator('> div').screenshot({path:join(shotDir, `project-detail-${vp.label}-paseo-recovery.png`)});
    await reopen.click();
    await page.getByText('Paseo에 같은 대화 열기를 요청했습니다. 첫 메시지는 앱에서 확인하세요.', {exact:true}).waitFor();
    assert.deepEqual(paseoOpens, [
      {portId: PROJECT.id, choice:'new', provider:'codex', task:'README 읽고 요약해줘'},
      {portId: PROJECT.id, choice:'reopen-chat', retryChat},
    ]);
    assert.equal(await paseoDialog.count(), 0);
    recentUnverified = true;
    await paseo.click();
    await paseoDialog.getByText('최신 대화를 확인하지 못했습니다.', {exact:false}).waitFor();
    const recentRetry = paseoDialog.getByRole('button', {name:'최근 Paseo 대화 다시 확인'});
    await recentRetry.click();
    await page.getByText('Paseo에 이 프로젝트의 최근 대화 열기를 요청했습니다.', {exact:true}).waitFor();
    assert.deepEqual(paseoOpens.at(-1), {portId:PROJECT.id,choice:'recent'});
    assert.equal(paseoOpens.length, 3);

    // A lost HTTP response may follow a committed send. Keep the user in this dialog until they check Paseo.
    missingReceipt = true;
    await paseo.click();
    await paseoDialog.getByTestId('paseo-open-task').fill('접수 확인 전 메시지');
    await paseoDialog.getByTestId('paseo-open-new').click();
    await paseoDialog.getByRole('alert').getByText('Paseo에서 같은 프로젝트의 대화와 첫 메시지를 확인하세요.', {exact:true}).waitFor();
    assert.equal(await paseoDialog.getByTestId('paseo-open-new').count(), 0);
    assert.equal(await reopen.count(), 0);
    assert.equal(paseoOpens.length, 4);
    await paseoDialog.getByRole('button',{name:'닫기'}).click();
    missingReceipt = false;

    await paseo.click();
    const addHermes=paseoDialog.getByRole('button',{name:'Paseo에 Hermes 추가'});
    await paseoDialog.getByTestId('paseo-open-task').fill('작성 중인 첫 메시지');
    const hermesSetup = Promise.withResolvers();
    pendingHermesSetup = hermesSetup.promise;
    try {
      await addHermes.click();
      const connecting=paseoDialog.getByRole('button',{name:'Hermes 연결 확인 중…'});
      await connecting.waitFor();
      assert.equal(await connecting.isDisabled(),true);
    } finally {
      hermesSetup.resolve();
    }
    await paseoDialog.getByRole('alert').getByText('Hermes 설정을 확인한 뒤 다시 시도하세요.').waitFor();
    assert.equal(await addHermes.count(),0);
    await paseoDialog.getByRole('button',{name:'Hermes 다시 확인'}).click();
    await paseoDialog.getByTestId('paseo-open-provider').locator('option[value="hermes"]').waitFor({state:'attached'});
    assert.equal(await paseoDialog.getByTestId('paseo-open-task').inputValue(),'작성 중인 첫 메시지');
    assert.deepEqual(paseoOpens.slice(4),[
      {portId:PROJECT.id,choice:'enable-hermes'},{portId:PROJECT.id,choice:'enable-hermes'},
    ]);
    await paseoDialog.getByRole('button',{name:'닫기'}).click();
    const beforeRecentRecovery = paseoOpens.length;
    recentAvailable = true;
    recentUnverified = false;
    await paseo.click();
    await paseoDialog.getByRole('button',{name:'최근 Paseo 대화 열기',exact:true}).click();
    await paseoDialog.getByRole('alert').getByText('Paseo의 최근 대화 창을 열지 못했습니다.').waitFor({timeout:5000});
    assert.equal(await paseoDialog.getByTestId('paseo-open-new').count(),0);
    await reopen.click();
    await paseoDialog.getByRole('alert').getByText('Paseo의 창 열기 응답을 확인하지 못했습니다.').waitFor();
    await reopen.click();
    await page.getByText('Paseo에 같은 대화 열기를 요청했습니다.',{exact:true}).waitFor();
    assert.deepEqual(paseoOpens.slice(beforeRecentRecovery),[
      {portId:PROJECT.id,choice:'recent'},
      {portId:PROJECT.id,choice:'reopen-chat',retryChat:recentReceipt},
      {portId:PROJECT.id,choice:'reopen-chat',retryChat:recentReceipt},
    ]);
    await providerApps.evaluate(el=>el.scrollIntoView({block:'center'}));
    await providerApps.screenshot({path:join(shotDir, `project-detail-${vp.label}-paseo.png`)});

    if (!vp.isMobile) {
      const selectProject = async name => {
        await page.getByText(name,{exact:true}).first().click();
        if (!(await providerApps.evaluate(node=>node.open))) await providerApps.locator('summary').click();
      };
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'userAgent', {configurable:true, value:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'});
        localStorage.setItem('agentstoz-default-browser', 'ego-lite');
      });
      const deployment = page.getByTestId('meta-open-deploy');
      const browserRequest = () => page.waitForRequest(request => new URL(request.url()).pathname === '/api/open-browser');
      let releaseInitialBrowserOpens;
      initialBrowserOpenGate = new Promise(resolve => {releaseInitialBrowserOpens = resolve;});
      const firstBrowserRequest = browserRequest();
      await deployment.click();
      await firstBrowserRequest;
      await selectProject(SECOND_PREVIEW.name);
      const secondBrowserRequest = browserRequest();
      await deployment.click();
      await secondBrowserRequest;
      releaseInitialBrowserOpens();
      initialBrowserOpenGate = undefined;

      const retry = name => page.getByRole('status').filter({hasText:name})
        .getByRole('button',{name:'같은 주소 다시 열기'});
      const retryFirst = retry(PROJECT.name);
      const retrySecond = retry(SECOND_PREVIEW.name);
      await retryFirst.waitFor({timeout:5000});
      await retrySecond.waitFor({timeout:5000});
      assert.equal(browserOpens.length, 2, 'Acknowledging the initial requests must not reopen either address');
      const recoveryStack = await page.getByTestId('workspace-toast-recovery-stack').boundingBox();
      assert.ok(recoveryStack && recoveryStack.height < vp.height / 2, 'Recovery notices leave room for the project panel');
      await page.screenshot({path:join(shotDir, `project-detail-${vp.label}-ego-recovery.png`)});

      await page.evaluate(() => localStorage.setItem('agentstoz-default-browser', 'chrome'));
      const waitForOpen = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/open-browser');
      const firstRecovery = waitForOpen();
      await retryFirst.click();
      assert.equal((await firstRecovery).status(),200);
      await retryFirst.waitFor({state:'detached'});

      browserOpenFailures.set(SECOND_PREVIEW.deployUrl, 1);
      const refusedRecovery = waitForOpen();
      await retrySecond.click();
      assert.equal((await refusedRecovery).status(),503);
      await retrySecond.waitFor();
      const secondRecovery = waitForOpen();
      await retrySecond.click();
      assert.equal((await secondRecovery).status(),200);
      await retrySecond.waitFor({state:'detached'});
      assert.deepEqual(browserOpens, [
        {url:PROJECT.deployUrl,browser:'ego-lite',profileId:null},
        {url:SECOND_PREVIEW.deployUrl,browser:'ego-lite',profileId:null},
        {url:PROJECT.deployUrl,browser:'ego-lite',profileId:null},
        {url:SECOND_PREVIEW.deployUrl,browser:'ego-lite',profileId:null},
        {url:SECOND_PREVIEW.deployUrl,browser:'ego-lite',profileId:null},
      ]);

      await page.evaluate(() => {
        window.fixtureAsideCalls = [];
        window.fixtureAsideReplies = new Map();
        window.__TAURI_INTERNALS__ = {
          transformCallback: () => 0,
          invoke: async (command,args) => {
            if (command === 'plugin:event|listen') return new Promise(() => {});
            if (command !== 'open_preferred_browser' || args.browser !== 'aside') return null;
            window.fixtureAsideCalls.push(args.url);
            return new Promise(resolve => window.fixtureAsideReplies.set(args.url,resolve));
          },
        };
      });
      const openAside = page.getByTestId('detail-aside-app');
      await selectProject(SECOND_PREVIEW.name);
      await openAside.click();
      assert.equal(await openAside.isDisabled(),true,'the pending project must not send a duplicate');
      await selectProject(PROJECT.name);
      assert.equal(await openAside.isEnabled(),true,'another project must be able to send while the first is pending');
      await openAside.click();
      assert.deepEqual(await page.evaluate(()=>window.fixtureAsideCalls), [SECOND_PREVIEW.deployUrl,PROJECT.deployUrl]);
      await page.evaluate(url=>window.fixtureAsideReplies.get(url)(),SECOND_PREVIEW.deployUrl);
      assert.equal(await openAside.isDisabled(),true,'finishing one request must not unlock the other request');
      await page.evaluate(url=>window.fixtureAsideReplies.get(url)(),PROJECT.deployUrl);
      await page.waitForFunction(()=>document.querySelector('[data-testid="detail-aside-app"]')?.disabled===false);
      await page.evaluate(() => {
        delete window.__TAURI_INTERNALS__;
        delete navigator.userAgent;
        localStorage.removeItem('agentstoz-default-browser');
      });
    }

    // Project launch opens the exact session outside the narrow project detail.
    const popupPromise = page.waitForEvent('popup');
    await launch.click();
    const popup = await popupPromise;
    await popup.waitForURL(url => url.searchParams.get('session') === 'fixture-session-0001');
    assert.equal(new URL(popup.url()).searchParams.get('target'), PROJECT.id);
    await popup.getByTestId('workroom-popout-window').waitFor({timeout: 15000});
    await popup.locator('.ai-terminal-current-label').waitFor({timeout: 15000});
    assert.match(await popup.locator('.ai-terminal-current-label').innerText(), /agent-framework-config/);
    assert.equal(terminal.transitions.filter(r => r.operation === 'start').length, 1);
    assert.equal(await page.locator('[data-top-level-tab="ports"]').getAttribute('aria-selected'), 'true');
    await popup.close();
    assert.equal(terminal.transitions.filter(r => r.operation === 'close').length, 0, 'closing popup must not terminate CLI');

    // Popup rejection still opens the same live session in the large directory dialog.
    await page.evaluate(() => { window.open = () => null; });
    await launch.click();
    await page.getByTestId('session-directory-dialog').waitFor({timeout: 15000});
    assert.equal(terminal.transitions.filter(r => r.operation === 'start').length, 1, 'fallback must reuse confirmed CLI');
    const onWorkroom = await page.evaluate(() => {
      const panel = document.getElementById('top-level-terminal-panel');
      return !!panel && !panel.hidden;
    });
    assert.equal(onWorkroom, true, `${vp.label}: Workroom tab did not open`);

    const shot = join(shotDir, `project-detail-${vp.label}-after-click.png`);
    await page.screenshot({path: shot, fullPage: false});

    assert.deepEqual(errors, [], `${vp.label}: page errors ${errors.join(' | ')}`);

    results.push({viewport: vp.label, label, box: {w: Math.round(box.width), h: Math.round(box.height)}, onWorkroom, shot: beforeShot, detailShot});
    await context.close();
  }

} finally {
  await browser?.close();
  await server.stop();
}

assert.deepEqual(unattributedTerminalRequests, [], 'each terminal request must come from a known test viewport');
for (const [viewport, terminal] of terminalFixtures) {
  assert.deepEqual(terminal.invalid, [], `${viewport}: malformed terminal requests`);
  assert.deepEqual(terminal.transitions, [{path:AI_TERMINAL_PREFIX, operation:'start', targetId:PROJECT.id, sessionId:undefined}],
    `${viewport}: the Workroom must start exactly one bound CLI and never close it, including during teardown`);
}
for (const r of results) {
  console.log(`ok ${r.viewport} · "${r.label}" ${r.box.w}x${r.box.h} · workroom=${r.onWorkroom} · ${r.shot}`);
}
console.log(`project-detail-workroom-entry: ${results.length} viewports verified, exact popup and blocked-popup fallback`);
