/** 휴대폰 「VOC」: 보내지 않은 캡처(닫아도 남음·새로고침 후에도 남음·이어서 보내기·삭제) + Mac에 쌓인 VOC(목록·업데이트 안내·워크룸 초안).
 * Isolated fixture (tests/fixtures/remote-voc-hub.*): real capture store (IndexedDB) and share-intake order; no relay, no Mac.
 * Usage: ./node_modules/.bin/vite --port 9188 --strictPort & bun tests/remote-voc-hub.e2e.mjs http://127.0.0.1:9188 [screenshotDir]
 */
import {chromium, webkit} from 'playwright';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DEFAULT_REMOTE_CONTROLLER_ORIGIN} from '../src/defaultRemoteControllerOrigin.ts';

const base = process.argv[2] || 'http://127.0.0.1:9188';
const shots = process.argv[3] || '';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw Error('Loopback fixture required');
const nativeReceiver = process.env.VOC_NATIVE_RECEIVER === '1';
const portal = nativeReceiver ? DEFAULT_REMOTE_CONTROLLER_ORIGIN : new URL(base).origin;
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];
const b64 = bytes => Buffer.from(bytes).toString('base64');
const A = '11111111-2222-4333-8444-555555555555';
const B = '11111111-2222-4333-8444-666666666666';
const share = (id, comment, count, createdAt) => ({id, createdAt, comment, images: Array.from({length: count}, (_, i) => ({name: `${i + 1}.jpg`, mime: 'image/jpeg', dataBase64: b64(JPEG)}))});
const errors = [];
const browser = await (process.env.VOC_BROWSER === 'webkit' ? webkit : chromium).launch({headless: true});
try {
  const context = await browser.newContext({viewport: {width: 393, height: 852}, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block'});
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== portal) return route.abort();
    if (!nativeReceiver) return route.continue();
    const fixtureUrl = new URL(url.pathname + url.search, base);
    await route.fulfill({response: await route.fetch({url:fixtureUrl.href})});
  });
  if (nativeReceiver) await context.addInitScript(() => {
    Object.defineProperty(window, 'agentstozNativeDiagnosticLogs', {value:true});
    Object.defineProperty(window, 'agentstozNativeDeveloperVocEndpoint', {value:'https://fixture-voc.supabase.co/functions/v1/submit-voc'});
    Object.defineProperty(window, 'webkit', {value:{messageHandlers:{agentstozDiagnosticLogs:{
      postMessage: async () => ({appVersion:'iOS fixture',osVersion:'iOS fixture',log:''}),
    }}}});
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${portal}/tests/fixtures/remote-voc-hub.html`);
  await page.getByTestId('remote-voc-open').waitFor();
  if (nativeReceiver) {
    assert.equal(await page.evaluate(() => typeof window.__AGENTSTOZ_VOC_ENDPOINT__), 'undefined');
  }

  // 1. A share is stored first, acked, and opens the composer; a second share while it is open waits in the store.
  assert.equal(await page.evaluate(d => window.__hubDeliver(d), share(A, '공유 A', 2, '2026-09-27T01:00:00Z')), 'stored');
  await page.getByTestId('remote-voc-composer').waitFor();
  assert.equal(await page.getByTestId('remote-voc-thumb').count(), 2);
  assert.equal(await page.evaluate(d => window.__hubDeliver(d), share(B, '', 1, '2026-09-27T02:00:00Z')), 'stored');
  assert.deepEqual(await page.evaluate(() => window.__hubAcks), [A, B]);
  assert.match(await page.getByTestId('fixture-notice').textContent(), /보내지 않은 캡처/);
  assert.equal(await page.getByTestId('remote-voc-comment').inputValue(), '공유 A', 'the open composer was not replaced');
  // Re-delivery of an unacknowledged-looking item keeps one copy.
  assert.equal(await page.evaluate(d => window.__hubDeliver(d), share(A, '다시', 2, '2026-09-27T01:00:00Z')), 'duplicate');

  // 2. Closing without sending keeps the capture with the edited text.
  await page.getByTestId('remote-voc-capture-note').waitFor();
  await page.getByTestId('remote-voc-comment').fill('A 고친 내용');
  await page.getByTestId('remote-voc-close').click();
  await page.getByTestId('remote-voc-composer').waitFor({state: 'detached'});
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-voc-open-badge"]')?.textContent === '2');
  // The badge already said 2 before the close, so it does not show that the edit was saved. Wait for the stored text.
  await page.waitForFunction(async () => (await window.__hubCaptureComments()).includes('A 고친 내용'), null, {timeout: 10_000});

  // 3. The captures survive a reload (IndexedDB), and the hub lists them.
  await page.reload();
  await page.getByTestId('remote-voc-open-badge').waitFor();
  await page.getByTestId('remote-voc-open').click();
  await page.getByTestId('remote-voc-hub').waitFor();
  assert.equal(await page.getByTestId('remote-voc-captures-count').textContent(), '2개');
  assert.equal(await page.getByTestId('remote-voc-capture').count(), 2);
  assert.equal(await page.getByTestId('remote-voc-inbox-offline').count(), 1);
  if (shots) await page.screenshot({path: `${shots}/remote-voc-hub-captures.png`});

  // 4. Resume A → composer with its photos and edited text → sending removes it.
  await page.getByTestId('remote-voc-capture').filter({hasText: 'A 고친 내용'}).getByTestId('remote-voc-capture-resume').click();
  await page.getByTestId('remote-voc-composer').waitFor();
  assert.equal(await page.getByTestId('remote-voc-comment').inputValue(), 'A 고친 내용');
  assert.equal(await page.getByTestId('remote-voc-thumb').count(), 2);
  await page.getByTestId('remote-voc-send').click();
  await page.getByTestId('remote-voc-composer').waitFor({state: 'detached'});
  assert.deepEqual(await page.evaluate(() => window.__hubSent), [{comment: 'A 고친 내용', images: 2}]);
  assert.deepEqual(await page.evaluate(() => window.__hubCaptureIds()), [B]);

  // 5. Deleting B asks first, then removes it from the store for real.
  await page.getByTestId('remote-voc-open').click();
  await page.getByTestId('remote-voc-capture-delete').click();
  await page.getByTestId('remote-voc-capture-delete-confirm').click();
  await page.getByTestId('remote-voc-captures').waitFor({state: 'detached'});
  assert.deepEqual(await page.evaluate(() => window.__hubCaptureIds()), []);

  // 6. An older Mac: a clear update notice, and the whole-inbox Workroom draft still works.
  await page.evaluate(() => window.__hubSetInbox({kind: 'update-required'}));
  assert.match(await page.getByTestId('remote-voc-inbox-update').textContent(), /Mac 앱 업데이트 필요/);
  await page.getByTestId('remote-voc-inbox-workroom').click();
  await page.getByTestId('remote-voc-hub').waitFor({state: 'detached'});
  let prompts = await page.evaluate(() => window.__hubWorkroom);
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0].includes('<focus_voc>') && prompts[0].includes('/api/voc'));

  // 7. The Mac's piled-up VOCs: count, list, one item → focus draft (no path, photo count only).
  await page.getByTestId('remote-voc-open').click();
  await page.evaluate(() => window.__hubSetInbox({kind: 'ready', inbox: {total: 5, unreadable: 1, items: [
    {file: '2026-09-27-0900-phone.json', createdAt: '2026-09-27T09:00:00Z', source: 'phone-share', summary: '저장 버튼이 가려요', photos: 2},
    {file: '2026-09-26-1800-save.json', createdAt: '2026-09-26T18:00:00Z', source: 'mac', summary: '헤더 정렬', photos: 0},
  ]}}));
  assert.equal(await page.getByTestId('remote-voc-inbox-count').textContent(), '5건');
  assert.equal(await page.getByTestId('remote-voc-inbox-item').count(), 2);
  assert.match(await page.getByTestId('remote-voc-inbox-item').first().textContent(), /휴대폰 사진 공유 · 사진 2장/);
  if (shots) await page.screenshot({path: `${shots}/remote-voc-hub-inbox.png`});
  await page.getByTestId('remote-voc-inbox-item').first().getByTestId('remote-voc-inbox-item-workroom').click();
  await page.getByTestId('remote-voc-hub').waitFor({state: 'detached'});
  prompts = await page.evaluate(() => window.__hubWorkroom);
  assert.ok(prompts[1].includes('<focus_voc>') && prompts[1].includes('2026-09-27-0900-phone.json') && prompts[1].includes('사진 2장'));

  // 8. 「개발자에게 로그 보내기」: gather, read what leaves, send once; the receiver sees the prepared hash.
  const logRequests = [];
  const receiver = 'https://fixture-voc.supabase.co/functions/v1/submit-voc-log';
  let releaseFirstActivity;
  const acceptLog = async route => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({status: 204, headers: {
        'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-client-info',
        'access-control-allow-methods': 'POST, OPTIONS',
      }});
      return;
    }
    const record = JSON.parse(route.request().postData() || '{}');
    logRequests.push(record);
    if (releaseFirstActivity && record.record.content.includes('stage: call-opened')) {
      await releaseFirstActivity.promise;
    }
    await route.fulfill({status: 201, contentType: 'application/json', headers: {'access-control-allow-origin': '*'},
      body: JSON.stringify({accepted: true, id: record.record.id, remaining: 9, dailyLimit: 10})});
  };
  await page.route(receiver,acceptLog);
  await page.getByTestId('remote-voc-open').click();
  await page.getByTestId('remote-developer-log').scrollIntoViewIfNeeded();
  assert.equal(await page.getByTestId('remote-developer-log-unconfigured').count(), 0);
  await page.getByTestId('remote-developer-log-prepare').click();
  await page.getByTestId('remote-developer-log-sections').waitFor();
  assert.match(await page.getByTestId('remote-developer-log-sections').textContent(), /기기·버전.*화면 오류/);
  await page.getByTestId('remote-developer-log-toggle').click();
  assert.match(await page.getByTestId('remote-developer-log-content').textContent(), /포털: web v0 · fixture/);
  assert.equal(await page.getByTestId('remote-developer-log-note').evaluate(node => getComputedStyle(node).fontSize), '16px');
  await page.getByTestId('remote-developer-log-note').fill('목록이 비어요 me@example.com');
  if (shots) await page.screenshot({path: `${shots}/remote-voc-hub-developer-log.png`});
  await page.getByTestId('remote-developer-log-send').click();
  await page.getByTestId('remote-developer-log-status').waitFor();
  assert.match(await page.getByTestId('remote-developer-log-status').textContent(), /개발자에게 보냈습니다.*9번/);
  assert.equal(await page.getByTestId('remote-developer-log-send').isDisabled(), true);
  assert.equal(logRequests.length, 1);
  assert.equal(logRequests[0].record.platform, nativeReceiver ? 'ios' : 'web');
  assert.equal(logRequests[0].record.note, '목록이 비어요 [email]');
  assert.match(logRequests[0].installationId, /^[0-9a-f-]{36}$/);
  const digest = await page.evaluate(async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join(''), logRequests[0].record.content);
  assert.equal(logRequests[0].record.sha256, digest);

  // 9. Automatic reports use a separate consent and the same receiver.
  const consent = page.getByTestId('remote-automatic-error-consent');
  // Bundled WKWebView can lack both secure-context APIs; diagnostics still use strong random bytes and the same digest.
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', {value: undefined});
    Object.defineProperty(crypto, 'subtle', {value: undefined});
  });
  await page.reload();
  await page.getByTestId('remote-voc-open').click();
  assert.equal(await consent.getAttribute('aria-pressed'), 'false');
  await page.evaluate(() => window.__hubReport());
  await consent.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-automatic-error-consent"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal(logRequests.length, 1);
  await page.evaluate(() => window.__hubReport());
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('agentstoz.automaticErrorReport')).lastDelivery === 'sent');
  assert.equal(logRequests.length, 2);
  assert.equal(logRequests[1].record.note, '');
  assert.match(logRequests[1].record.content, /event: operation-failed\nclass: TypeError\narea: voice-delivery/);
  assert.doesNotMatch(JSON.stringify(logRequests[1]), /private@example.com|private draft|fixture-session/);
  assert.equal(logRequests[0].installationId, logRequests[1].installationId);
  assert.equal(logRequests[1].record.sha256, createHash('sha256').update(logRequests[1].record.content).digest('hex'));

  await page.reload();
  await page.getByTestId('remote-voc-open').click();
  assert.equal(await consent.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.__hubReport());
  await consent.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-automatic-error-consent"]')?.getAttribute('aria-pressed') === 'false');
  const raiseError = () => window.dispatchEvent(new ErrorEvent('error', {
    error: new Error('private@example.com'), lineno: 55, colno: 12,
  }));
  await page.evaluate(raiseError);
  assert.equal(logRequests.length, 2);
  await consent.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-automatic-error-consent"]')?.getAttribute('aria-pressed') === 'true');
  await page.evaluate(raiseError);
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem('agentstoz.automaticErrorReport'));
    return state.attempts.length === 2 && state.lastDelivery === 'sent';
  });
  assert.equal(logRequests.length, 3);
  assert.match(logRequests[2].record.content, /event: window-error\nclass: Error\nlocation: 55:12/);

  await page.evaluate(() => window.__hubHostFailure());
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem('agentstoz.automaticErrorReport'));
    return state.attempts.length === 3 && state.lastDelivery === 'sent';
  });
  await page.evaluate(() => window.__hubHostFailure());
  assert.equal(logRequests.length, 4);
  assert.match(logRequests[3].record.content, /event: operation-failed\nclass: Error\narea: voice-option/);
  assert.doesNotMatch(JSON.stringify(logRequests[3]), /private@example.com|private draft|fixture-session/);

  // After the quota window passes, a single terminal-state poll can retain both categories.
  await page.evaluate(() => {
    const key = 'agentstoz.automaticErrorReport';
    const state = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({...state, attempts: state.attempts.map(attempt => ({...attempt, at: Date.now() - 90_000_000}))}));
  });
  await page.reload();
  await page.evaluate(() => window.__hubHostFailure());
  await page.waitForFunction(() => {
    const state = JSON.parse(localStorage.getItem('agentstoz.automaticErrorReport'));
    return state.attempts.length === 2 && state.lastDelivery === 'sent';
  });
  await page.evaluate(() => window.__hubHostFailure());
  assert.equal(logRequests.length, 6);
  assert.deepEqual(logRequests.slice(4).map(({record}) => record.content.match(/area: (voice-[a-z-]+)/)?.[1]), ['voice-option','voice-result']);
  assert.doesNotMatch(JSON.stringify(logRequests.slice(4)), /private@example.com|private draft|fixture-session/);

  await page.getByTestId('remote-voc-open').click();
  const activityConsent = page.getByTestId('live-activity-consent');
  assert.equal(await activityConsent.getAttribute('aria-pressed'), 'false');
  await page.evaluate(() => window.__hubReportActivity());
  assert.equal(logRequests.length, 6);
  await activityConsent.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="live-activity-consent"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal(await consent.getAttribute('aria-pressed'), 'true');
  const peer = await context.newPage();
  peer.on('pageerror',error=>errors.push(error.message));
  try {
    await peer.route(receiver,acceptLog);
    await peer.goto(`${portal}/tests/fixtures/remote-voc-hub.html`);
    await peer.getByTestId('remote-voc-open').waitFor();
    releaseFirstActivity = Promise.withResolvers();
    const started = page.waitForRequest(request=>request.url()===receiver && request.method()==='POST',{timeout:10_000});
    await page.evaluate(() => window.__hubReportActivity());
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('agentstoz.automaticLiveActivity')).lastDelivery === 'sending');
    await started;
    await peer.evaluate(async () => {
      window.__hubReportActivity('instruction-accepted');
      await navigator.locks?.request('agentstoz.automaticLiveActivity',()=>{});
    });
    assert.equal(logRequests.length, 7, 'A sibling portal waits while the first stage is in flight');
    releaseFirstActivity.resolve();
    await peer.waitForFunction(() => {
      const state = JSON.parse(localStorage.getItem('agentstoz.automaticLiveActivity'));
      return state.attempts.length===2 && state.lastDelivery==='sent';
    });
  } finally {
    releaseFirstActivity?.resolve();
    await peer.close();
  }
  assert.equal(logRequests.length, 8);
  assert.match(logRequests[6].record.content, /event: live-activity\nstage: call-opened/);
  assert.match(logRequests[7].record.content, /event: live-activity\nstage: instruction-accepted/);
  await activityConsent.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="live-activity-consent"]')?.getAttribute('aria-pressed') === 'false');
  assert.equal(await consent.getAttribute('aria-pressed'), 'true');

  // No horizontal scroll at phone width.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('remote-voc hub e2e: all checks passed');
} finally {
  await browser.close();
}
