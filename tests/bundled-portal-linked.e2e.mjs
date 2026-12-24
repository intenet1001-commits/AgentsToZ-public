// 「폰 연결 링크」 state of the app's bundled portal: Supabase configured (as the link does), NO paired Mac.
// Email-code sign-in → synced data (프로젝트 현황) works; 원격 작업 shows a clear view-only state with how to
// pair, not an error. Fixture Supabase only; no real account, relay or Mac is touched.
// Build: bun mobile/ios/scripts/build-portal-web.ts   Run: bun tests/bundled-portal-linked.e2e.mjs [screenshotDir]
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { buildPhoneConnectLink, parsePhoneConnectLink } from '../src/phoneConnectLink.ts';
import { exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from '../src/remoteControlRelayCrypto.ts';
import { screenWorkroomHostId } from '../src/screenWorkroomDirectProtocol.ts';

const root = resolve(process.env.BUNDLED_PORTAL_DIST ?? 'mobile/ios/build/portal-web');
const shots = process.argv[2] || '';
const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url');
const anon = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon', iss: 'supabase' })}.c2lnbmF0dXJlc2lnbmF0dXJl`;
// Exactly what the app injects after applying a link (LANWorkroomSession(linked:) → BundledPortalConfig).
const link = parsePhoneConnectLink(buildPhoneConnectLink({ portalOrigin: 'https://portal.example', supabaseUrl: 'https://fixture-linked.supabase.co', anonKey: anon, hostName: 'Fixture Mac' }));
const config = { portalOrigin: link.portalOrigin, supabaseUrl: link.supabaseUrl, supabaseAnonKey: link.anonKey };
const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const session = () => ({ access_token: 'fixture-access-token', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'fixture-refresh-token', user });
const device = '11111111-2222-4333-8444-555555555555';

const engine = process.env.BUNDLED_PORTAL_ENGINE === 'chromium' ? chromium : webkit;
const browser = await engine.launch();
try {
  const context = await browser.newContext({ viewport: { width: 402, height: 874 } });
  const page = await context.newPage();
  const errors = [], supabaseHosts = new Set(), foreign = [], relay = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(value => { Object.defineProperty(window, 'agentstozBundledPortal', { value: Object.freeze(value), writable: false }); }, config);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'bundled.test') {
      const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      if (!path.startsWith(root + '/')) return route.abort();
      const file = Bun.file(path);
      return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname.endsWith('.supabase.co')) {
      supabaseHosts.add(url.hostname);
      if (url.pathname.includes('remote_control') || url.pathname.includes('relay')) relay.push(url.pathname);
      if (url.pathname === '/auth/v1/otp') return route.fulfill({ json: {} });
      if (url.pathname === '/auth/v1/verify') return route.fulfill({ json: session() });
      if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
      if (url.pathname === '/auth/v1/settings') return route.fulfill({ json: { external: { google: true, email: true } } });
      if (url.pathname === '/rest/v1/rpc/portmgr_is_member') return route.fulfill({ json: true });
      if (url.pathname === '/rest/v1/portmgr_devices') return route.fulfill({ json: [{ id: device, name: 'Fixture Mac', last_push_at: new Date().toISOString() }] });
      if (url.pathname === '/rest/v1/portmgr_ports') return route.fulfill({ json: [{ id: 'p1', device_id: device, name: 'Linked Fixture Project', port: 5173, favorite: false }] });
      return route.fulfill({ json: [] });
    }
    foreign.push(url.origin); return route.abort();
  });

  await page.goto('https://bundled.test/remote/');
  // 원격 작업: view-only state with the steps to pair — not an error, not a login wall.
  await page.locator('button[data-workspace-tab="workroom"]').click();
  const viewOnly = page.getByTestId('remote-view-only');
  await viewOnly.waitFor({ timeout: 15_000 });
  assert.match(await viewOnly.textContent(), /보기 전용 · Mac 제어는 Mac 앞에서 QR 승인 후/);
  assert.equal(await page.getByTestId('remote-view-only-steps').locator('li').count(), 3);
  assert.equal(await page.getByRole('alert').count(), 0, 'no error in the linked-not-paired state');
  if (shots) await page.screenshot({ path: `${shots}/bundled-linked-view-only.png` });

  // A native alternative is a candidate. The page never opens it; the user opens a native chooser.
  await page.addInitScript(() => {
    window.savedWorkspaceActions = [];
    window.savedWorkspaceProbes = [];
    window.communityOpens = 0;
    window.webkit = {messageHandlers:{agentstozRemoteWork:{postMessage(){}},
      agentstozCommunityEnrollment:{async postMessage(){window.communityOpens++;return false;}},agentstozSavedWorkspaces:{
      async postMessage(action) {
        window.savedWorkspaceActions.push(action);
        if (action === 'available') return new Promise((resolve, reject) => {
          window.resolveSavedWorkspaceAvailability = resolve;
          window.savedWorkspaceProbes.push({ resolve, reject });
        });
        return true;
      }
    }}};
  });
  await page.reload();
  await page.locator('button[data-workspace-tab="workroom"]').click();
  const alternative = page.getByTestId('remote-saved-workspaces');
  await viewOnly.getByRole('heading', {name: '저장된 작업 공간을 확인하고 있습니다'}).waitFor();
  assert.equal(await page.getByTestId('remote-view-only-scan').isVisible(), false, 'no QR while inspecting the saved workspace');
  await page.waitForFunction(() => typeof window.resolveSavedWorkspaceAvailability === 'function');
  await page.evaluate(() => window.resolveSavedWorkspaceAvailability(true));
  await alternative.waitFor();
  assert.equal(await page.getByTestId('remote-view-only-scan').isVisible(), false);
  assert.deepEqual((await viewOnly.getByRole('button').allTextContents()).map(text=>text.trim()),['다른 작업 공간으로 전환','내 커뮤니티 등록']);
  assert.deepEqual(await page.evaluate(() => window.savedWorkspaceActions), ['available']);
  await alternative.click();
  assert.deepEqual(await page.evaluate(() => window.savedWorkspaceActions), ['available','open']);
  assert.deepEqual(relay, []);

  // A slow or failed native lookup still leaves the earlier workspace unconfirmed.
  await page.reload();
  await page.locator('button[data-workspace-tab="workroom"]').click();
  const qr = page.getByTestId('remote-view-only-scan');
  const retry = viewOnly.getByRole('button', {name:'저장된 작업 공간 다시 확인'});
  await viewOnly.getByRole('heading', {name:'저장된 작업 공간을 확인하고 있습니다'}).waitFor();
  await retry.or(qr.and(page.locator(':visible'))).waitFor({timeout:5_000});
  assert.equal(await retry.isVisible(), true, 'a timed-out lookup offers recovery before requesting a new pairing');
  assert.equal(await qr.isVisible(), false);
  await retry.click();
  await page.waitForFunction(() => window.savedWorkspaceProbes.length === 2);
  await page.evaluate(() => window.savedWorkspaceProbes[0].resolve(true));
  assert.equal(await alternative.isVisible(), false, 'the old lookup cannot replace the retry');
  await page.evaluate(() => window.savedWorkspaceProbes[1].reject(new Error('native lookup unavailable')));
  await retry.waitFor();
  assert.equal(await qr.isVisible(), false, 'a rejected retry still does not prove the workspace is absent');
  await retry.click();
  await page.waitForFunction(() => window.savedWorkspaceProbes.length === 3);
  await page.evaluate(() => window.savedWorkspaceProbes[2].resolve(false));
  await qr.waitFor();
  assert.deepEqual(await page.evaluate(() => window.savedWorkspaceActions), ['available','available','available']);
  assert.deepEqual(relay, [], 'checking a saved workspace does not start a relay or claim a pairing');

  await page.getByRole('button',{name:'내 커뮤니티 등록',exact:true}).click();
  await page.getByTestId('remote-notice').filter({hasText:'이미 승인한 Mac'}).waitFor();
  assert.equal(await page.evaluate(() => window.communityOpens),0,'an unpaired workspace never opens a registration scanner');
  assert.equal(await page.evaluate(() => typeof window.agentstozReadCommunityRegistration),'undefined');

  // 프로젝트 현황: email-code sign-in, then the synced data.
  await page.locator('button[data-workspace-tab="projects"]').click();
  const box = page.getByTestId('portal-email-login');
  await box.waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole('button', { name: 'Google 계정으로 계속' }).count(), 0, 'a browser fixture without the native auth bridge cannot start native Google auth');
  await box.getByLabel('이메일 코드로 로그인').fill('owner@example.com');
  await box.getByRole('button', { name: '코드 받기', exact: true }).click();
  const code = box.getByLabel('owner@example.com로 보낸 코드');
  await code.waitFor();
  await code.fill('12345678');
  await box.getByRole('button', { name: '로그인', exact: true }).click();
  // The synced device list comes from the linked project; picking the Mac shows its synced projects.
  const deviceButton = page.locator('button:visible', { hasText: '프로젝트 1개' }).filter({ hasText: 'Fixture Mac' }).first();
  await deviceButton.waitFor({ timeout: 15_000 });
  await deviceButton.click();
  const project = page.getByText('Linked Fixture Project', { exact: true }).first();
  await project.waitFor({ timeout: 15_000 });
  const projectSearch = page.getByRole('textbox', { name: '프로젝트 검색', exact: true });
  await projectSearch.fill('no-matching-project');
  await project.waitFor({ state: 'hidden' });
  const noMatches = page.getByRole('status').filter({ hasText: '검색 결과가 없습니다' });
  await noMatches.waitFor({ timeout: 4_000 });
  assert.equal(await page.getByText('동기화된 프로젝트가 없습니다', { exact: true }).isVisible(), false);
  await page.getByRole('button', { name: '검색어 지우기', exact: true }).click();
  assert.equal(await projectSearch.inputValue(), '');
  await noMatches.waitFor({ state: 'hidden' });
  await project.waitFor();
  if (shots) await page.screenshot({ path: `${shots}/bundled-linked-projects.png` });

  // Still view-only for control after signing in; the same session is used, nothing reaches a relay.
  await page.locator('button[data-workspace-tab="workroom"]').click();
  await viewOnly.waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual([...supabaseHosts], ['fixture-linked.supabase.co'], 'only the linked Supabase project is contacted');
  assert.deepEqual(relay, [], 'no pairing or relay call without a QR');
  assert.deepEqual(foreign, []);
  assert.deepEqual(errors, []);
  // The real app injects this native bridge. A linked data-only workspace must
  // allow Google login before any QR is paired, keeping PKCE/state checks intact.
  const nativeContext=await browser.newContext({viewport:{width:402,height:874}}),nativePage=await nativeContext.newPage();
  let googleEnabled=false,nativeOtp=0,exchanges=0;
  await nativePage.addInitScript(value=>{
    Object.defineProperty(window,'agentstozBundledPortal',{value:Object.freeze(value),writable:false});
    window.agentstozNativeOAuth=true;window.__fixtureNativeStarts=[];
    window.webkit={messageHandlers:{agentstozOAuth:{postMessage(message){
      window.__fixtureNativeStarts.push(message);
      queueMicrotask(()=>{window.dispatchEvent(new CustomEvent('agentstoz-oauth-result',{detail:{state:'foreign-state',code:'wrong-code'}}));window.dispatchEvent(new CustomEvent('agentstoz-oauth-result',{detail:{state:message.state,code:'fixture-one-use-code'}}));});
    }}}};
  },config);
  await nativePage.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.hostname==='bundled.test'){const path=resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));if(!path.startsWith(root+'/'))return route.abort();const file=Bun.file(path);return await file.exists()?route.fulfill({body:Buffer.from(await file.arrayBuffer()),contentType:file.type}):route.fulfill({status:404,body:''});}
    if(url.hostname==='fixture-linked.supabase.co'){
      if(url.pathname==='/auth/v1/settings')return route.fulfill({json:{external:{google:googleEnabled,email:true}}});
      if(url.pathname==='/auth/v1/otp'){nativeOtp++;return route.fulfill({json:{}});}
      if(url.pathname==='/auth/v1/token'){exchanges++;assert.equal(url.searchParams.get('grant_type'),'pkce');const b=route.request().postDataJSON();assert.equal(b.auth_code,'fixture-one-use-code');assert.ok(b.code_verifier.length>=43);return route.fulfill({json:session()});}
      if(url.pathname==='/auth/v1/user')return route.fulfill({json:user});
      if(url.pathname==='/rest/v1/rpc/portmgr_is_member')return route.fulfill({json:true});
      if(url.pathname==='/rest/v1/portmgr_devices')return route.fulfill({json:[{id:device,name:'Fixture Mac'}]});
      if(url.pathname==='/rest/v1/portmgr_ports')return route.fulfill({json:[]});
      return route.fulfill({json:[]});
    }
    throw Error('Unexpected native fixture destination: '+url.origin);
  });
  await nativePage.goto('https://bundled.test/remote/');
  await nativePage.locator('button[data-workspace-tab="projects"]').click();
  const google=nativePage.getByRole('button',{name:'Google 계정으로 계속',exact:true});await google.waitFor();await google.click();await nativePage.getByText(/이 Supabase 프로젝트에서 Google 로그인이 꺼져 있습니다/).waitFor();assert.equal(await nativePage.evaluate(()=>window.__fixtureNativeStarts.length),0);assert.equal(exchanges,0);assert.equal(nativeOtp,0);
  googleEnabled=true;await google.click();await nativePage.locator('button:visible').filter({hasText:'Fixture Mac'}).filter({hasText:'프로젝트 0개'}).first().waitFor({timeout:15000});assert.equal(exchanges,1);assert.equal(nativeOtp,0);
  const starts=await nativePage.evaluate(()=>window.__fixtureNativeStarts);assert.equal(starts.length,1);const authorize=new URL(starts[0].authorizeURL);assert.equal(authorize.origin,'https://fixture-linked.supabase.co');assert.equal(authorize.searchParams.get('code_challenge_method').toLowerCase(),'s256');assert.equal(authorize.searchParams.get('redirect_to'),'agentstoz-mobile://auth/callback?state='+starts[0].state);
  await nativePage.locator('button[data-workspace-tab="workroom"]').click();await nativePage.getByTestId('remote-view-only').waitFor();assert.equal(nativeOtp,0);await nativeContext.close();
  // 화면 제어로 등록된 Mac (design §4.5, C8): the app's `agentstozScreenWorkroom` bridge lists it, the card replaces the
  // 「직접 연결된 Mac이 없습니다」 guide, a refusal reads as the Mac's reason, and an open runs the relay controller over the
  // bridge — claim with the very key bound into the Face ID authority, no 6자리, no member sign-in, nothing to Supabase.
  const macFp = 'ab'.repeat(32);
  const hostKeys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
  const screenFixture = { macFp, hostId: await screenWorkroomHostId(macFp), hostPublicKey, hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey) };
  const screenContext = await browser.newContext({ viewport: { width: 402, height: 874 } }), screenPage = await screenContext.newPage();
  const screenErrors = [], screenRelay = [];
  screenPage.on('pageerror', e => screenErrors.push(e.message));
  await screenPage.addInitScript(([value, fixture]) => {
    Object.defineProperty(window, 'agentstozBundledPortal', { value: Object.freeze(value), writable: false });
    window.__agentstozScreenWorkroomV1 = true;
    window.__screenCalls = [];
    window.__screenOpen = 'refuse';
    window.__screenRefusal = 'not-enabled';
    window.__screenReadOnly = false;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...keys) {
      if (window.__screenRejectKeyStorage && this.name === 'sealed-screen-direct'
          && (value instanceof CryptoKey || value?.key instanceof CryptoKey)) {
        throw new DOMException('Fixture cannot store a CryptoKey', 'DataCloneError');
      }
      return put.call(this, value, ...keys);
    };
    const sessionId = '33333333-3333-4333-8333-333333333333', controllerId = '44444444-4444-4444-8444-444444444444';
    const pairingSecret = btoa(String.fromCharCode(...new Uint8Array(32).fill(9))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    window.webkit = { messageHandlers: { agentstozScreenWorkroom: { async postMessage(message) {
      window.__screenCalls.push(JSON.parse(JSON.stringify(message)));
      if (message.op === 'list') return { v: 1, ok: true, macs: [{ macFp: fixture.macFp, name: 'Fixture Mac', discovery: 'workroom' },
        { macFp: 'cd'.repeat(32), name: 'Old Mac', discovery: 'screen-only' },
        ...(window.__screenLate ? [{ macFp: '12'.repeat(32), name: 'Late Mac', discovery: 'workroom' }] : [])] };
      if (message.op === 'peer-status') return { v: 1, ok: true, supported: false, enrolled: false, approvers: false };
      if (message.op === 'close') return { v: 1, ok: true };
      if (message.op === 'open') {
        if (window.__screenOpen === 'refuse') return { v: 1, ok: false, reason: window.__screenRefusal };
        if (window.__screenOpen === 'rebind') return { v: 1, ok: true, connectionId: 'conn_fixture_000000002', mode: 'rebind', pairing: null, sessionId,
          policy: { readOnly: false, idleMs: 3_600_000, absoluteMs: 40_000_000 } };
        return { v: 1, ok: true, connectionId: 'conn_fixture_000000001', mode: 'new', sessionId: null,
          policy: { readOnly: window.__screenReadOnly, idleMs: 3_600_000, absoluteMs: 43_200_000 },
          pairing: { hostId: fixture.hostId, pairingId: '22222222-2222-4222-8222-222222222222', pairingSecret,
            hostPublicKey: fixture.hostPublicKey, expiresAt: new Date(Date.now() + 110_000).toISOString() } };
      }
      if (window.__screenRpcError) return { v: 1, ok: false, error: { code: window.__screenRpcError } };
      const expiresAt = new Date(Date.now() + 43_200_000).toISOString();
      if (message.method === 'claim') return { v: 1, ok: true, result: { sessionId, controllerId, hostId: fixture.hostId, hostName: 'Fixture Mac',
        hostPublicKey: fixture.hostPublicKey, hostPublicKeyFingerprint: fixture.hostPublicKeyFingerprint, approvalState: 'pending', expiresAt } };
      if (message.method === 'status') return { v: 1, ok: true, result: { sessionId, controllerId, approvalState: 'approved', hostEnabled: true,
        hostExpiresAt: expiresAt, sessionExpiresAt: expiresAt, revokedAt: null, hostLastSeenAt: new Date().toISOString() } };
      if (message.method === 'receive') return { v: 1, ok: true, result: [] };
      return { v: 1, ok: true, result: null };
    } } } };
  }, [config, screenFixture]);
  await screenPage.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'bundled.test') { const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname)); if (!path.startsWith(root + '/')) return route.abort(); const file = Bun.file(path); return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' }); }
    if (url.hostname === 'fixture-linked.supabase.co') {
      if (url.pathname.includes('remote_control') || url.pathname.includes('relay')) screenRelay.push(url.pathname);
      if (url.pathname === '/auth/v1/settings') return route.fulfill({ json: { external: { google: false, email: true } } });
      return route.fulfill({ json: [] });
    }
    return route.abort();
  });
  await screenPage.goto('https://bundled.test/remote/');
  await screenPage.locator('button[data-workspace-tab="workroom"]').click();
  const screenCard = screenPage.getByTestId('remote-screen-workroom-open').filter({ hasText: 'Fixture Mac' });
  await screenCard.waitFor({ timeout: 15_000 });
  assert.equal((await screenCard.textContent()).trim(), '화면 제어로 등록된 Fixture Mac — 워크룸 열기');
  assert.equal(await screenPage.getByTestId('remote-view-only').count(), 0, 'the card replaces the no-direct-Mac guide');
  assert.equal(await screenPage.getByText('각각 관리됩니다').count(), 0);
  // Listing also asks each listed Mac for its cross-device approval status. No Face ID or open.
  await screenPage.waitForFunction(() => window.__screenCalls.length >= 3, null, {timeout: 4500});
  const discovery = [{v: 1, op: 'list'}, {v: 1, op: 'peer-status', macFp}, {v: 1, op: 'peer-status', macFp: 'cd'.repeat(32)}];
  assert.deepEqual(await screenPage.evaluate(() => window.__screenCalls), discovery, 'listing only reads each registered Mac’s status');
  await screenPage.evaluate(() => { window.__screenRejectKeyStorage = true; });
  await screenCard.click();
  await screenPage.getByTestId('remote-screen-workroom-notice').filter({ hasText: '이 기기에 워크룸 암호화 키를 저장하지 못했습니다' }).waitFor({ timeout: 4500 });
  assert.deepEqual(await screenPage.evaluate(() => window.__screenCalls), discovery, 'a storage failure asks for no Face ID and sends no Workroom RPC');
  await screenPage.evaluate(() => { window.__screenRejectKeyStorage = false; });
  // `_atzscreen` without `_atzworkroom`: an old Mac app or no phone switched on — said as one sentence, not guessed apart.
  await screenPage.getByTestId('remote-screen-workroom-card').filter({ hasText: 'Old Mac' })
    .getByText('Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다', { exact: true }).waitFor();
  await screenPage.getByTestId('remote-screen-workroom-open').filter({ hasText: 'Fixture Mac' }).click();
  await screenPage.getByTestId('remote-screen-workroom-notice').filter({ hasText: 'Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다' }).waitFor();
  const keysAfterCheck = await screenPage.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('agentstoz-remote-control-screen-direct-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction('sealed-screen-direct', 'readonly');
      const keys = transaction.objectStore('sealed-screen-direct').getAllKeys();
      transaction.onerror = () => { database.close(); reject(transaction.error); };
      transaction.oncomplete = () => { database.close(); resolve(keys.result); };
    };
  }));
  assert.deepEqual(keysAfterCheck, [], 'successful storage verification leaves no probe record');
  if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-workroom-not-enabled.png` });
  // The Mac's other precheck answers (design §6.1): each its own sentence on the card, no Face ID, no banner.
  const alertCause = screenPage.getByTestId('remote-alert-cause');
  for (const [reason, text] of [
    ['screen-off', 'Mac의 화면 제어가 꺼져 있습니다. Mac에서 화면 제어를 켠 뒤 다시 여세요'],
    ['safety-not-ready', 'Mac이 원격 차단 확인을 마칠 때까지 잠시 멈춥니다'],
    // Also an AgentsToZ older than Screen: the phone cannot tell which app, so it names both (contract, C3).
    ['screen-outdated', 'Mac의 아젠투지와 화면 제어 앱 버전이 맞지 않습니다. Mac에서 두 앱을 모두 최신으로 업데이트해 주세요'],
  ]) {
    await screenPage.evaluate(value => { window.__screenRefusal = value; }, reason);
    await screenCard.click();
    await screenPage.getByTestId('remote-screen-workroom-notice').filter({ hasText: text }).waitFor();
    assert.equal(await alertCause.count(), 0, `${reason}: the card says it, no banner`);
  }
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 4);
  // `held`: the Mac opens the session read-only and the page says so once.
  await screenPage.evaluate(() => { window.__screenOpen = 'open'; window.__screenReadOnly = true; });
  await screenCard.click();
  await screenPage.getByRole('heading', { name: 'Mac이 승인했습니다' }).waitFor({ timeout: 15_000 });
  await screenPage.getByTestId('remote-notice').filter({ hasText: 'Mac에서 입력을 막아 두어 보기만 됩니다' }).waitFor();
  await screenPage.evaluate(() => { window.__screenReadOnly = false; });
  assert.equal(await screenPage.getByTestId('internet-remote-approval').count(), 0, 'no 6자리 for a Screen-registered Mac');
  // Approval and the held notice render before the controller finishes sending its pairing request.
  await screenPage.waitForFunction(() => window.__screenCalls.some(call => call.method === 'send'));
  const calls = await screenPage.evaluate(() => window.__screenCalls);
  const opens = calls.filter(call => call.op === 'open').slice(3), claims = calls.filter(call => call.method === 'claim');
  assert.equal(opens.length, 2);
  assert.deepEqual([opens[1].mode, opens[1].sessionId, opens[1].macFp], ['new', null, macFp]);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].params.controllerPublicKey, opens[1].controllerKey, 'the claim uses the key bound into the Face ID authority');
  assert.ok(calls.some(call => call.method === 'status') && calls.some(call => call.method === 'send'), 'approved, then the pair request went out over the bridge');
  assert.ok(calls.filter(call => call.op === 'rpc').every(call => call.connectionId === 'conn_fixture_000000001'));
  assert.deepEqual(screenRelay, [], 'nothing reaches the Supabase relay');
  assert.deepEqual(screenErrors, []);
  if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-workroom-connecting.png` });
  // Face ID due (relaunch / 10 min in the background): nothing is sent, the page offers the button and never asks by itself.
  await screenPage.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH'; window.__screenOpen = 'rebind'; });
  const reauth = screenPage.getByTestId('remote-screen-workroom-reauth');
  await reauth.waitFor({ timeout: 15_000 });
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 5, 'no Face ID without a tap');
  // The card says it: no banner beside it (neither 「Mac과 인터넷 상태」 nor the raw code), however many polls go by.
  await screenPage.waitForTimeout(2_500);
  assert.equal(await alertCause.count(), 0, 'Face ID due: the reauth card alone');
  assert.equal(await screenPage.getByRole('heading', { name: 'Mac 연결을 확인하지 못했습니다' }).count(), 0, 'reauth does not offer a generic connection retry');
  const settings = screenPage.locator('[data-testid="workroom-settings"]:visible');
  await settings.locator('summary').click();
  const settingsReauth = settings.getByTestId('remote-screen-workroom-reauth-settings');
  await settingsReauth.getByRole('button', { name: '생체 인증으로 이어 열기' }).waitFor();
  assert.equal(await settings.getByTestId('workroom-effort-load-failed').count(), 0);
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 5,
    'opening settings never raises Face ID');
  if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-settings-reauth.png` });
  await settings.locator('summary').click();
  await screenPage.locator('button[data-workspace-tab="usage"]').click();
  const overviewReauth = screenPage.getByTestId('remote-screen-workroom-reauth-status');
  await overviewReauth.waitFor();
  assert.match(await overviewReauth.textContent(), /Fixture Mac/);
  assert.equal(await reauth.isVisible(), false, 'the Workroom card is out of the way on 현황');
  assert.equal(await screenPage.getByTestId('remote-status-retry-connection').count(), 0, 'one action while biometry is due');
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 5);
  await screenPage.evaluate(() => { window.__screenRpcError = null; });
  await overviewReauth.getByRole('button', { name: '생체 인증으로 이어 열기' }).click();
  await overviewReauth.waitFor({ state: 'detached' });
  assert.equal(await screenPage.locator('main[data-workspace-tab]').getAttribute('data-workspace-tab'), 'usage');
  await screenPage.locator('button[data-workspace-tab="workroom"]').click();
  const rebind = (await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open')))[5];
  assert.deepEqual([rebind.mode, rebind.sessionId, rebind.controllerKey], ['rebind', '33333333-3333-4333-8333-333333333333', opens[1].controllerKey], 'the same session, the same key');
  await screenPage.waitForFunction(() => window.__screenCalls.some(call => call.op === 'rpc' && call.connectionId === 'conn_fixture_000000002'));
  // The rebind's policy is not read-only: the first open's 「보기만 됩니다」 is not left standing.
  assert.equal(await screenPage.getByTestId('remote-notice').filter({ hasText: 'Mac에서 입력을 막아 두어 보기만 됩니다' }).count(), 0, 'held lifted: its notice goes');
  await screenPage.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH'; });
  await reauth.waitFor({ timeout: 15_000 });
  await settings.locator('summary').click();
  await settingsReauth.waitFor();
  await screenPage.evaluate(() => { window.__screenRpcError = null; });
  await settingsReauth.getByRole('button', { name: '생체 인증으로 이어 열기' }).click();
  await settingsReauth.waitFor({ state: 'detached' });
  assert.equal(await screenPage.locator('main[data-workspace-tab]').getAttribute('data-workspace-tab'), 'workroom');
  const settingsRebind = (await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open')))[6];
  assert.deepEqual([settingsRebind.mode, settingsRebind.sessionId, settingsRebind.macFp, settingsRebind.controllerKey],
    ['rebind', rebind.sessionId, rebind.macFp, rebind.controllerKey], 'settings reauth stays bound to the same Mac, session, and key');
  await settings.locator('summary').click();
  // Paused (design §4.4: Screen off without a person turning it off, a reboot, the remote-stop check): the Mac refuses every
  // request; the banner says 멈춤 — not 「Mac과 인터넷 상태」 — and goes once the Mac answers again.
  const generic = /인터넷|릴레이|REMOTE_CONTROL_|RELAY_/;
  for (const [code, text] of [
    ['REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED', 'Mac의 화면 제어가 꺼져 있거나 원격 차단 확인 중이라 워크룸이 잠시 멈췄습니다'],
    // The phone left the Wi‑Fi (or the Mac is out of reach): phase 1 is the same Wi‑Fi only (real-device step 14).
    ['RELAY_CONNECTION_FAILED', '지금 이 Mac에 닿지 않습니다. 워크룸은 Mac과 같은 Wi\u2011Fi에서만 열립니다'],
  ]) {
    await screenPage.evaluate(value => { window.__screenRpcError = value; }, code);
    await alertCause.filter({ hasText: text }).waitFor({ timeout: 15_000 });
    assert.equal(await alertCause.count(), 1);
    assert.doesNotMatch(await alertCause.textContent(), generic, `${code}: its own sentence`);
    assert.equal(await screenPage.getByTestId('remote-screen-workroom-reauth').count(), 0);
    if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-workroom-${code === 'RELAY_CONNECTION_FAILED' ? 'out-of-reach' : 'paused'}.png` });
    await screenPage.evaluate(() => { window.__screenRpcError = null; });
    await alertCause.waitFor({ state: 'detached', timeout: 15_000 });
  }
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 7, 'a pause never raises Face ID');
  // The Mac app restarted (1012 / session-unknown): the session is gone; the card says so and waits for a tap.
  await screenPage.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SESSION_NOT_FOUND'; });
  await screenPage.getByTestId('remote-screen-workroom-notice').filter({ hasText: 'Mac 앱이 다시 시작되어 다시 확인이 필요합니다' }).waitFor({ timeout: 15_000 });
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 7, 'a restart never raises Face ID by itself');
  assert.equal(await alertCause.count(), 0, 'restarted: the card alone');
  assert.deepEqual(screenRelay, []);
  assert.deepEqual(screenErrors, []);
  if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-workroom-restarted.png` });
  // 「워크룸」 on that Mac's row in the app (C9): the app sends the Mac's fingerprint as a window event once the page listed its
  // Macs. Only a fingerprint the list named opens anything; then it is the card's tap — `open`, Face ID on the native side.
  await screenPage.evaluate(() => { window.__screenOpen = 'open'; window.__screenRpcError = null; });
  await screenPage.evaluate(() => {
    for (const detail of ['AB'.repeat(32), 'ef'.repeat(32), "'),alert(1)//", 7]) window.dispatchEvent(new CustomEvent('agentstoz-open-screen-workroom', { detail }));
  });
  await screenPage.waitForTimeout(500);
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 7, 'an unlisted or malformed Mac opens nothing');
  await screenPage.evaluate(fp => window.dispatchEvent(new CustomEvent('agentstoz-open-screen-workroom', { detail: fp })), macFp);
  await screenPage.waitForFunction(() => window.__screenCalls.filter(call => call.op === 'open').length === 8, null, { timeout: 15_000 });
  const fromRow = (await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open')))[7];
  assert.deepEqual([fromRow.mode, fromRow.sessionId, fromRow.macFp], ['new', null, macFp], 'the session the restart ended is not rebound');
  await screenPage.waitForFunction(() => window.__screenCalls.filter(call => call.method === 'claim').length === 2, null, { timeout: 15_000 });
  const rowClaim = (await screenPage.evaluate(() => window.__screenCalls.filter(call => call.method === 'claim')))[1];
  assert.equal(rowClaim.params.controllerPublicKey, fromRow.controllerKey);
  await screenPage.getByRole('heading', { name: 'Mac이 승인했습니다' }).waitFor({ timeout: 15_000 });
  // The Mac ended the session (revoked, switched off, Screen turned off by a person): the card says so, no banner.
  await screenPage.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SESSION_REVOKED'; });
  await screenPage.getByTestId('remote-screen-workroom-notice').filter({ hasText: 'Mac이 이 워크룸 연결을 끝냈습니다. 다시 열려면 아래 버튼을 누르세요' }).waitFor({ timeout: 15_000 });
  assert.equal(await alertCause.count(), 0, 'ended: the card alone');
  assert.equal(await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), 8, 'an ended session never raises Face ID by itself');
  if (shots) await screenPage.screenshot({ path: `${shots}/bundled-screen-workroom-ended.png` });
  // A Mac registered in the app's 「Mac 화면」 after this page listed its Macs: its row's 「워크룸」 names a Mac the page has
  // not heard of. The tap used to close the sheet and do nothing. Now the page reads the list once more and opens that Mac;
  // one the fresh list still does not name opens nothing (the app, which saw the same answer, says so).
  const lateFp = '12'.repeat(32);
  const countOf = op => screenPage.evaluate(wanted => window.__screenCalls.filter(call => call.op === wanted).length, op);
  const tapRow = fp => screenPage.evaluate(detail => window.dispatchEvent(new CustomEvent('agentstoz-open-screen-workroom', { detail })), fp);
  await screenPage.evaluate(() => { window.__screenOpen = 'refuse'; window.__screenRpcError = null; });
  const listsBefore = await countOf('list');
  await tapRow(lateFp);
  await screenPage.waitForFunction(n => window.__screenCalls.filter(call => call.op === 'list').length > n, listsBefore, { timeout: 15_000 });
  await screenPage.waitForTimeout(500);
  assert.equal(await countOf('open'), 8, 'a Mac the fresh list still does not name opens nothing');
  assert.equal(await screenPage.getByTestId('remote-screen-workroom-card').filter({ hasText: 'Late Mac' }).count(), 0);
  await screenPage.evaluate(() => { window.__screenLate = true; });
  const listsBeforeLate = await countOf('list');
  await tapRow(lateFp);
  await screenPage.waitForFunction(() => window.__screenCalls.filter(call => call.op === 'open').length === 9, null, { timeout: 15_000 });
  const lateOpen = (await screenPage.evaluate(() => window.__screenCalls.filter(call => call.op === 'open')))[8];
  assert.equal(lateOpen.macFp, lateFp, 'the Mac registered after the page listed is the one opened');
  assert.equal(await countOf('list'), listsBeforeLate + 1, 'one more read of the list for that tap, not a poll');
  await screenPage.getByTestId('remote-screen-workroom-card').filter({ hasText: 'Late Mac' }).waitFor({ timeout: 15_000 });
  assert.deepEqual(screenRelay, []);
  assert.deepEqual(screenErrors, []);
  await screenContext.close();
  console.log('bundled portal (linked, not paired): view-only workroom / email sign-in / synced projects / screen-registered workroom PASS');
} finally { await browser.close(); }
