/**
 * 「알림 · 이 기기」 (r8-wr-notify, 2026-12-01; src/DeviceNotifySettings.tsx, src/deviceNotifyRuntime.ts): the per-device
 * notification screen of the Mac app and the phone portal, with the real runtime. Only the Mac's local route is synthetic
 * (no sidecar, no osascript, no push); the browser's Notification is a recording stand-in per case.
 *   Mac:   on by default for 「AI가 답을 기다릴 때」 only (desk review 3921 ⑦); a stored OFF stays off over a reload and
 *          delivers nothing; a card while looked at; the Mac banner when not; a kind switched off and
 *          quiet hours stop a notice; edges only after a baseline; the test button says where it went; push switch, kinds and
 *          quiet hours go through the existing `workroom-alerts` operation; an older sidecar and a device without push are said.
 *          The app host (src/deviceNotifyMacHost.ts) acknowledging `device-notify`: the page hands over the choice in effect and
 *          stops telling this Mac's questions itself, while finished turns and another Mac's questions stay the page's.
 *   Phone: no source for the browser's wait or a call's end (disabled, with the reason); the web page never claims a push;
 *          allow → system notice; a constructor that throws falls back to a card; 44px targets, 16px time fields, no overflow.
 *   Feeders (review r8, `feeds=1`): the real selected-Mac hook and fleet feeder share one Mac — switching to a Mac the fleet strip
 *          listed announces nothing old (acknowledged turns, rows over the strip's cap); the real browser frame says nothing when
 *          the person switches session and back, a wait that opens is said once, a background session's wait comes from Spaces.
 * Run: bun tests/device-notify-ui.mjs   (serves the fixture on 127.0.0.1:9730)
 */
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium, webkit} from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'device-notify-ui-'));
const build = await Bun.build({entrypoints: [join(import.meta.dir, 'fixtures/device-notify.tsx')], outdir: dir, target: 'browser'});
if (!build.success) throw Error('fixture build failed: ' + build.logs.join('\n'));
const js = build.outputs.find(o => o.kind === 'entry-point'), css = build.outputs.find(o => o.path.endsWith('.css'));
const server = Bun.serve({hostname: '127.0.0.1', port: Number(process.env.DEVICE_NOTIFY_PORT || 9730), fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === '/app.js') return new Response(Bun.file(js.path), {headers: {'content-type': 'text/javascript'}});
  if (path === '/app.css') return new Response(Bun.file(css.path), {headers: {'content-type': 'text/css'}});
  return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>', {headers: {'content-type': 'text/html'}});
}});

/** The browser's Notification for one case: 'none' (no API), or a recording class starting at a permission. */
const notificationScript = ({permission, throws}) => {
  window.__notes = []; window.__focused = true;
  document.hasFocus = () => window.__focused;
  if (permission === 'none') { delete window.Notification; return; }
  let current = permission;
  class Recording {
    constructor(title, options) { if (throws) throw new TypeError('Illegal constructor'); window.__notes.push({title, body: options?.body, tag: options?.tag}); }
    static get permission() { return current; }
    static async requestPermission() { current = 'granted'; return current; }
  }
  window.Notification = Recording;
};
const ALL = ['needs-answer', 'turn-finished', 'exited'];
const clock = (date, addMinutes) => { const d = new Date(date.getTime() + addMinutes * 60_000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

async function open(engine, {viewport, query, permission = 'none', throws = false, usage}) {
  const browser = await engine.launch(), page = await browser.newPage({viewport});
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(notificationScript, {permission, throws});
  await page.route('**/api/usage', async route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const answer = usage(body);
    if (answer === null) await route.fulfill({status: 400, json: {error: '지원하는 사용량 연결 동작만 요청할 수 있습니다.'}});
    else await route.fulfill({json: answer});
  });
  await page.goto(server.url + '?' + query);
  await page.getByTestId('device-notify-settings').waitFor({timeout: 10_000});
  return {browser, page, errors, requests};
}
const announce = (page, event, input) => page.evaluate(([e, i]) => window.deviceNotify.announceDeviceNotify(e, i), [event, input ?? {}]);
const cards = page => page.getByTestId('device-notify-card');
const banners = requests => requests.filter(r => r.operation === 'device-banner' && r.event);

/** A current Mac app: banner available, Workroom push with kinds and quiet hours. */
function macUsage(state) {
  return body => {
    if (body.operation === 'device-banner') return body.event ? {banner: state.bannerShown ? {shown: true} : {shown: false, reason: 'failed'}} : {banner: {available: true}};
    if (body.operation === 'workroom-alerts') {
      if (typeof body.enabled === 'boolean') state.enabled = body.enabled;
      if (body.kinds) state.kinds = body.kinds;
      if (Object.hasOwn(body, 'quiet')) state.quiet = body.quiet;
      return {enabled: state.enabled, screen: {state: 'on', devices: 2}, kinds: state.kinds, quiet: state.quiet};
    }
    return null;
  };
}

let failed = 0;
const run = async (label, body) => {
  try { await body(); console.log(`ok   ${label}`); }
  catch (error) { failed++; console.error(`FAIL ${label}\n     ${error.stack ?? error}`); }
};

try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    await run(`${name} mac: on for questions by default, a stored off stays off, card while looked at, banner when not, kinds, quiet, edges, test, push`, async () => {
      const state = {enabled: false, kinds: [...ALL], quiet: null, bannerShown: true};
      const {browser, page, errors, requests} = await open(engine, {viewport: {width: 900, height: 900}, query: 'surface=mac', usage: macUsage(state)});
      try {
        const system = page.getByTestId('device-notify-system');
        await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-mac-banner') === 'true');
        assert.match(await system.innerText(), /스크립트 편집기/, 'the Mac banner line names who macOS shows as the sender');
        const KINDS = ['needs-answer', 'turn-finished', 'browser-waiting', 'call-ended'];
        const chosen = () => page.evaluate(kinds => kinds.map(kind => document.querySelector(`[data-event="${kind}"]`).checked), KINDS);
        assert.equal(await page.getByTestId('device-notify-enabled').isChecked(), true, 'a Mac starts on');
        assert.deepEqual(await chosen(), [true, false, false, false], 'only 「AI가 답을 기다릴 때」 is chosen by default');
        // The person turns it off: the stored OFF wins over the Mac default, also after a reload.
        await page.getByTestId('device-notify-enabled').uncheck();
        await page.reload();
        await page.getByTestId('device-notify-settings').waitFor();
        await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-mac-banner') === 'true');
        assert.equal(await page.getByTestId('device-notify-enabled').isChecked(), false, 'a stored off stays off');
        for (const event of KINDS) {
          const choice = page.getByTestId('device-notify-event-' + event);
          assert.equal(await choice.count(), 1);
          assert.equal(await choice.isDisabled(), true, 'kinds are not offered while off');
        }
        assert.deepEqual(await announce(page, 'needs-answer', {label: '블로그'}), {delivered: false, reason: 'off'});
        assert.equal(await cards(page).count(), 0);
        assert.equal(banners(requests).length, 0, 'nothing is sent while the device is off');

        await page.getByTestId('device-notify-enabled').check();
        // The other kinds are the person's to choose.
        for (const event of KINDS.slice(1)) await page.locator(`[data-event="${event}"]`).check();
        assert.deepEqual(await chosen(), [true, true, true, true]);
        assert.deepEqual(await announce(page, 'needs-answer', {label: '블로그', key: 's1'}), {delivered: true, channel: 'card', failed: false});
        assert.match(await cards(page).first().innerText(), /답이 필요합니다[\s\S]*블로그 · AI가 답을 기다립니다\./);
        assert.equal(banners(requests).length, 0, 'looked at: a card, no banner');

        await page.evaluate(() => { window.__focused = false; });
        assert.deepEqual(await announce(page, 'turn-finished', {label: '블로그', key: 's1', exact: false}), {delivered: true, channel: 'mac-banner', failed: false});
        assert.deepEqual(banners(requests).at(-1), {operation: 'device-banner', event: 'turn-finished', label: '블로그', exact: false});
        assert.match(await cards(page).last().innerText(), /응답이 멈췄습니다/, 'a screen-estimated end is not called done');

        // A kind switched off.
        await page.locator('[data-event="browser-waiting"]').uncheck();
        const before = banners(requests).length;
        await page.evaluate(() => window.deviceNotify.observeDeviceNotifyLevel('browser-waiting', 'tab-1', true, '블로그'));
        await page.waitForTimeout(150);
        assert.equal(banners(requests).length, before, 'an unchosen kind is not announced');
        await page.locator('[data-event="browser-waiting"]').check();
        await page.evaluate(() => { const n = window.deviceNotify; n.observeDeviceNotifyLevel('browser-waiting', 'tab-2', true, '블로그'); n.observeDeviceNotifyLevel('browser-waiting', 'tab-2', true, '블로그'); });
        await page.waitForTimeout(250);
        assert.equal(banners(requests).length, before + 1, 'a wait is announced once while it stays open');
        assert.equal(banners(requests).at(-1).event, 'browser-waiting');
        assert.deepEqual(await announce(page, 'call-ended'), {delivered: true, channel: 'mac-banner', failed: false});

        // Edges: the first look is a baseline; the list filling in right after it is not news; then once per change.
        const edges = await page.evaluate(async () => {
          const n = window.deviceNotify, real = Date.now.bind(Date);
          n.observeDeviceNotifyActivity('this-mac', [{key: 'a', state: 'needs-answer', since: 1, label: '가'}, {key: 'b', state: 'working', since: 1, label: '나'}]);
          n.observeDeviceNotifyActivity('this-mac', [{key: 'c', state: 'needs-answer', since: 2, label: '다'}]);
          Date.now = () => real() + 60_000;
          n.observeDeviceNotifyActivity('this-mac', [{key: 'b', state: 'turn-finished', since: 5, exact: true, label: '나'}]);
          n.observeDeviceNotifyActivity('this-mac', [{key: 'b', state: 'turn-finished', since: 5, exact: true, label: '나'}]);
          Date.now = real;
          await new Promise(resolve => setTimeout(resolve, 250));
        });
        assert.equal(edges, undefined);
        assert.deepEqual(banners(requests).slice(before + 2), [{operation: 'device-banner', event: 'turn-finished', label: '나', exact: true}], 'one notice for the one change after the baseline');

        // Quiet hours around now.
        const now = new Date();
        await page.getByTestId('device-notify-quiet-enabled').check();
        await page.getByTestId('device-notify-quiet-start').fill(clock(now, -5));
        await page.getByTestId('device-notify-quiet-end').fill(clock(now, 10));
        const quietBefore = banners(requests).length;
        assert.deepEqual(await announce(page, 'needs-answer', {label: '블로그'}), {delivered: false, reason: 'quiet'});
        assert.equal(banners(requests).length, quietBefore, 'quiet hours: nothing is sent');
        // The test button is the person asking now: it goes out even in quiet hours, and says where.
        await page.getByTestId('device-notify-test').click();
        assert.match(await page.getByTestId('device-notify-test-result').innerText(), /Mac 배너로 보냈습니다/);
        assert.deepEqual(banners(requests).at(-1), {operation: 'device-banner', event: 'test'});
        state.bannerShown = false;
        await page.getByTestId('device-notify-test').click();
        await page.waitForFunction(() => /띄우지 못했습니다/.test(document.querySelector('[data-testid="device-notify-test-result"]')?.textContent ?? ''));
        assert.equal(banners(requests).filter(r => r.event === 'test').length, 2, 'a failed banner is not tried again');

        // Phone push through the existing operation: switch, kinds, quiet hours on the Mac's clock.
        const push = page.getByTestId('device-notify-push');
        assert.equal(await push.getAttribute('data-state'), 'off');
        assert.equal(await page.getByTestId('device-notify-push-kinds').count(), 0);
        await page.getByTestId('device-notify-push-toggle').click();
        await page.getByTestId('device-notify-push-note').waitFor();
        assert.match(await page.getByTestId('device-notify-push-note').innerText(), /등록 기기 2대/);
        assert.deepEqual(requests.filter(r => r.operation === 'workroom-alerts').at(-1), {operation: 'workroom-alerts', enabled: true});
        await page.locator('[data-testid="device-notify-push-kinds"] [data-kind="exited"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="device-notify-push-kinds"] [data-kind="exited"]').checked);
        assert.deepEqual(requests.filter(r => r.kinds).at(-1), {operation: 'workroom-alerts', kinds: ['needs-answer', 'turn-finished']});
        await page.getByTestId('device-notify-push-quiet').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-push-quiet"]').checked);
        const span = await page.evaluate(() => window.deviceNotify.readDeviceNotifySettings().quiet);
        assert.deepEqual(requests.filter(r => Object.hasOwn(r, 'quiet')).at(-1), {operation: 'workroom-alerts', quiet: {start: span.start, end: span.end}});
        await page.getByTestId('device-notify-quiet-end').fill(clock(now, 20));
        await page.getByTestId('device-notify-push-quiet-sync').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="device-notify-push-quiet-sync"]'));
        const span2 = await page.evaluate(() => window.deviceNotify.readDeviceNotifySettings().quiet);
        assert.deepEqual(state.quiet, {start: span2.start, end: span2.end});
        assert.match(await push.innerText(), /「브라우저 대기」와 「통화 종료」는 푸시 종류가 아직 없어/);

        // The choice is this device's and survives a reload.
        await page.reload();
        await page.getByTestId('device-notify-settings').waitFor();
        assert.equal(await page.getByTestId('device-notify-enabled').isChecked(), true);
        assert.equal(await page.getByTestId('device-notify-quiet-enabled').isChecked(), true);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal overflow');
        assert.deepEqual(errors, []);
      } finally { await browser.close(); }
    });

    await run(`${name} mac: the app host owns this Mac's questions; the page hands over its choice and tells the rest`, async () => {
      const state = {enabled: false, kinds: [...ALL], quiet: null, bannerShown: true}, base = macUsage(state);
      const usage = body => body.operation === 'device-notify' ? {deviceNotify: {events: ['needs-answer']}} : base(body);
      const {browser, page, errors, requests} = await open(engine, {viewport: {width: 900, height: 900}, query: 'surface=mac', usage});
      try {
        await page.waitForFunction(() => /AgentsToZ 앱이 직접 macOS 알림으로/.test(document.querySelector('[data-testid="device-notify-alive"]')?.textContent ?? ''));
        const handed = () => requests.filter(r => r.operation === 'device-notify');
        // Nothing stored: the Mac default is what the host is told.
        assert.deepEqual(handed(), [{operation: 'device-notify', settings: await page.evaluate(() => window.deviceNotify.readDeviceNotifySettings())}]);
        assert.deepEqual(handed()[0].settings.events, {'needs-answer': true, 'turn-finished': false, 'browser-waiting': false, 'call-ended': false});
        await page.locator('[data-event="turn-finished"]').check();
        await page.waitForFunction(() => window.deviceNotify.readDeviceNotifySettings().events['turn-finished']);
        await page.waitForTimeout(100);
        assert.equal(handed().at(-1).settings.events['turn-finished'], true, 'a change is handed over too');
        await page.evaluate(() => { window.__focused = false; });
        await page.evaluate(async () => {
          const n = window.deviceNotify, real = Date.now.bind(Date);
          n.observeDeviceNotifyActivity('this-mac', [{key: 'a', state: 'working', since: 1, label: '가'}, {key: 'b', state: 'working', since: 1, label: '나'}]);
          n.observeDeviceNotifyActivity('mac:host-2', [{key: 'r', state: 'working', since: 1, label: '서재'}]);
          Date.now = () => real() + 60_000;
          n.observeDeviceNotifyActivity('this-mac', [{key: 'a', state: 'needs-answer', since: 2, label: '가'}, {key: 'b', state: 'turn-finished', since: 3, exact: true, label: '나'}]);
          n.observeDeviceNotifyActivity('mac:host-2', [{key: 'r', state: 'needs-answer', since: 2, label: '서재'}]);
          Date.now = real;
          await new Promise(resolve => setTimeout(resolve, 250));
        });
        assert.deepEqual(banners(requests), [
          {operation: 'device-banner', event: 'turn-finished', label: '나', exact: true},
          {operation: 'device-banner', event: 'needs-answer', label: '서재', exact: true},
        ], "this Mac's question is the host's; a finished turn and another Mac's question stay the page's");
        assert.deepEqual(errors, []);
      } finally { await browser.close(); }
    });

    await run(`${name} mac: an older sidecar has no banner and no kinds; a device without Workroom push says so`, async () => {
      const older = body => body.operation === 'workroom-alerts' && Object.keys(body).length === 1 ? {enabled: true, screen: {state: 'off', devices: 0}} : null;
      let opened = await open(engine, {viewport: {width: 900, height: 900}, query: 'surface=mac', usage: older});
      try {
        const {page, requests} = opened;
        await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-mac-banner') === 'false');
        assert.match(await page.getByTestId('device-notify-system').innerText(), /이 빌드는 Mac 배너를 띄울 수 없습니다/);
        await page.getByTestId('device-notify-test').click();
        assert.match(await page.getByTestId('device-notify-test-result').innerText(), /화면 안 카드로 보여 드렸습니다/);
        assert.equal(await cards(page).count(), 1);
        assert.equal(banners(requests).length, 0, 'no banner request to a sidecar that has none');
        await page.getByTestId('device-notify-push-note').waitFor();
        assert.equal(await page.getByTestId('device-notify-push-kinds').count(), 0);
        assert.equal(await page.getByTestId('device-notify-push-quiet').count(), 0);
        assert.equal(requests.some(r => r.kinds || Object.hasOwn(r, 'quiet')), false);
      } finally { await opened.browser.close(); }
      opened = await open(engine, {viewport: {width: 900, height: 900}, query: 'surface=mac', usage: () => null});
      try {
        await opened.page.waitForFunction(() => document.querySelector('[data-testid="device-notify-push"]')?.getAttribute('data-state') === 'unsupported');
        assert.match(await opened.page.getByTestId('device-notify-push').innerText(), /휴대폰 푸시를 보낼 수 없습니다/);
        assert.equal(await opened.page.getByTestId('device-notify-push-toggle').count(), 0);
        assert.deepEqual(opened.errors, []);
      } finally { await opened.browser.close(); }
    });

    await run(`${name} phone feeders: a Mac the fleet strip listed, then selected, repeats nothing; one notice per real edge`, async () => {
      const {browser, page, errors} = await open(engine, {viewport: {width: 390, height: 844}, query: 'surface=phone&feeds=1', permission: 'granted', usage: () => null});
      try {
        await page.getByTestId('device-notify-enabled').check();
        await page.evaluate(() => { window.__focused = false; window.__activity = {A: [], B: []}; window.__real = Date.now.bind(Date); window.__skew = 0; Date.now = () => window.__real() + window.__skew; });
        const notes = () => page.evaluate(() => window.__notes.map(n => n.title + ' | ' + n.body));
        const look = async () => { const before = await page.evaluate(() => window.__reads ?? 0); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await page.waitForFunction(n => (window.__reads ?? 0) > n, before); await page.waitForTimeout(120); };
        const select = async host => { const before = await page.evaluate(() => window.__reads ?? 0); await page.evaluate(h => window.setFeedHost(h), host);
          await page.waitForFunction(n => (window.__reads ?? 0) > n, before); await page.waitForTimeout(120); };
        const row = (id, group, since) => ({hostId: 'B', hostName: '사무실 Mac', label: `세션 ${id}`, since, session: {id}, presentation: {group}});
        const fleet = rows => page.evaluate(r => window.deviceNotifyFeeds.feedFleetActivity({macs: [{hostId: 'B', readAt: 1, failed: false}, {hostId: 'C', readAt: null, failed: false}], rows: r}), rows);
        await select('A');
        // The fleet strip looks at Mac B first (its capped rows), long before the person selects it.
        await fleet([row('s1', 'needs-answer', 1)]);
        await page.evaluate(() => { window.__skew = 60_000; });
        await fleet([row('s1', 'needs-answer', 1)]);
        assert.deepEqual(await notes(), [], 'the fleet baseline is silent');
        // Mac B really has more: a finished turn this phone acknowledged, and rows the strip's cap never listed.
        await page.evaluate(() => {
          window.acknowledgeRemoteActivity('B', 's2', 5);
          window.__activity.B = [{sessionId: 's1', state: 'needs-answer', since: 1}, {sessionId: 's2', state: 'turn-finished', since: 5},
            ...[3, 4, 5, 6, 7, 8, 9].map(n => ({sessionId: 's' + n, state: 'turn-finished', since: 2})), {sessionId: 's10', state: 'needs-answer', since: 3}];
        });
        await select('B');
        await look();
        assert.deepEqual(await notes(), [], 'selecting a Mac the fleet strip already listed announces nothing old');
        // A real edge on the selected Mac: once.
        await page.evaluate(() => { window.__activity.B = window.__activity.B.map(e => e.sessionId === 's3' ? {...e, state: 'needs-answer', since: 9} : e); });
        await look(); await look();
        assert.deepEqual(await notes(), ['답이 필요합니다 | 세션 s3 · AI가 답을 기다립니다.']);
        // A turn acknowledged on this phone drops out of what is fed; the Mac still reporting it is not an edge.
        await page.evaluate(() => { window.acknowledgeRemoteActivity('B', 's4', 2); });
        await look();
        assert.equal((await notes()).length, 1);
        // Back to Mac A: the fleet strip lists what the overview already announced — not again; its own new edge is said once.
        await select('A');
        await fleet([row('s3', 'needs-answer', 9), row('s1', 'needs-answer', 1)]);
        assert.equal((await notes()).length, 1, 'the two readers share their marks');
        await fleet([row('s3', 'needs-answer', 9), row('s1', 'stopped', 20)]);
        await page.waitForTimeout(120);
        assert.deepEqual((await notes()).slice(1), ['응답이 멈췄습니다 | 세션 s1 · 사무실 Mac · 화면이 멈춰 있습니다. 끝났는지는 열어서 확인하세요.']);
        // Selected again later with sessions the strip never showed: a baseline again.
        await page.evaluate(() => { window.__activity.B = [...window.__activity.B, {sessionId: 's11', state: 'turn-finished', since: 30}]; });
        await select('B');
        assert.equal((await notes()).length, 2, 'the first read after a switch is a baseline every time');
        assert.deepEqual(errors, []);
      } finally { await browser.close(); }
    });

    await run(`${name} mac feeders: the browser frame is silent on switch-and-back, says a wait once, and Spaces carry the background sessions`, async () => {
      const state = {enabled: false, kinds: [...ALL], quiet: null, bannerShown: true};
      const {browser, page, errors, requests} = await open(engine, {viewport: {width: 900, height: 900}, query: 'surface=mac&feeds=1', usage: macUsage(state)});
      try {
        await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-mac-banner') === 'true');
        await page.getByTestId('device-notify-enabled').check();
        // The Mac starts with only 「AI가 답을 기다릴 때」 chosen; the browser's wait is the person's to choose.
        await page.locator('[data-event="browser-waiting"]').check();
        const waits = () => banners(requests).filter(r => r.event === 'browser-waiting');
        const workspace = (id, waiting) => ({id: 'w-' + id, sessionId: id, targetId: 'target-1', profileId: 'p', profileName: 'P', source: 'chrome', page: null, owner: 'agent', epoch: 1, observation: null,
          connection: 'connected', profileVerification: 'unverified', ...(waiting ? {waiting: {reason: 'confirm', at: 1}} : {})});
        const set = (id, waiting) => page.evaluate(w => { window.__workspaces = {...window.__workspaces, [w.sessionId]: w}; }, workspace(id, waiting));
        const show = async id => { await page.evaluate(s => window.setFeedSession(s), id); await page.getByTestId('feed-terminal').filter({hasText: id}).waitFor(); await page.waitForTimeout(400); };
        const nextRead = () => page.waitForTimeout(2_500); // the folded frame's status read runs every 2 s
        await page.evaluate(() => { window.__focused = false; });
        // Session x's browser already waits when this window first shows it: the screen shows the wait, no notice.
        await set('x', true);
        await page.evaluate(w => window.rememberBrowserWorkspace(w), workspace('x', true));
        await show('x');
        for (let round = 0; round < 2; round++) { await show('y'); await show('x'); }
        assert.equal(waits().length, 0, 'switching away and back to a waiting session announces nothing');
        // A read reports the wait closed, then a new wait opens: one notice.
        await set('x', false); await nextRead();
        await set('x', true); await nextRead();
        assert.deepEqual(waits(), [{operation: 'device-banner', event: 'browser-waiting', label: '세션 x'}]);
        await show('y'); await show('x');
        assert.equal(waits().length, 1, 'and still once after another switch');
        // The other sessions: the window's first Spaces answer is a baseline, then a background wait is announced once.
        await show('y');
        const spaces = (list, first = false) => page.evaluate(([l, f]) => window.deviceNotifyFeeds.feedBrowserSpaces(l, {activeId: 'y', first: f, label: id => '세션 ' + id}), [list, first]);
        const space = (sessionId, waiting, connection = 'connected') => ({sessionId, waiting: waiting ? 'confirm' : null, connection});
        await spaces([space('x', true), space('q', true)], true);
        await spaces([space('x', true), space('q', true), space('z', true)]);
        await spaces([space('x', true), space('q', true), space('z', true)]);
        await page.waitForTimeout(200);
        assert.deepEqual(waits().slice(1), [{operation: 'device-banner', event: 'browser-waiting', label: '세션 z'}], 'a background session starts waiting: one notice');
        // A waiting Space that drops its connection is neither closed nor new; a wait that closed and opens again is new.
        await spaces([space('x', true), space('q', true), space('z', true, 'disconnected')]);
        await spaces([space('x', true), space('q', true), space('z', true)]);
        await spaces([space('x', true), space('z', true)]);
        await spaces([space('x', true), space('q', true), space('z', true)]);
        await page.waitForTimeout(200);
        assert.deepEqual(waits().slice(2).map(r => r.label), ['세션 q']);
        // The shown session is the frame's: a Spaces answer that lags behind it neither clears nor announces it.
        await show('x');
        await page.evaluate(() => window.deviceNotifyFeeds.feedBrowserSpaces([], {activeId: 'x', first: false}));
        await show('y'); await show('x');
        assert.equal(waits().filter(r => r.label === '세션 x').length, 1);
        assert.deepEqual(errors, []);
      } finally { await browser.close(); }
    });

    for (const viewport of [{width: 390, height: 844}, {width: 320, height: 568}]) {
      await run(`${name} phone ${viewport.width}: honest sources and push, allow → system notice, a throwing constructor, touch sizes`, async () => {
        let opened = await open(engine, {viewport, query: 'surface=phone&hold=700', usage: () => null});
        try {
          const {page, requests, errors} = opened;
          assert.match(await page.getByTestId('device-notify-system').innerText(), /이 화면은 시스템 알림을 띄울 수 없습니다/);
          assert.equal(await page.getByTestId('device-notify-allow').count(), 0);
          for (const event of ['browser-waiting', 'call-ended']) {
            assert.equal(await page.locator(`[data-event="${event}"]`).isDisabled(), true, `${event} has no source on the phone`);
            assert.equal(await page.locator(`[data-event="${event}"]`).isChecked(), false);
            assert.match(await page.getByTestId(`device-notify-nosource-${event}`).innerText(), /Mac 앱에서만 알립니다/);
          }
          assert.match(await page.getByTestId('device-notify-phone-push').innerText(), /이 웹 화면은 푸시를 받지 못합니다/);
          assert.equal(await page.getByTestId('device-notify-push-toggle').count(), 0, 'the phone offers no push switch it cannot honor');
          await page.getByTestId('device-notify-enabled').check();
          assert.deepEqual(await announce(page, 'call-ended'), {delivered: false, reason: 'no-source'});
          assert.deepEqual(await announce(page, 'needs-answer', {label: '블로그', origin: '사무실 Mac'}), {delivered: true, channel: 'card', failed: false});
          assert.match(await cards(page).first().innerText(), /블로그 · 사무실 Mac · AI가 답을 기다립니다/);
          // Sizes: 44px targets, 16px time fields, the card inside the screen.
          const sizes = await page.evaluate(() => {
            const box = selector => [...document.querySelectorAll(selector)].map(node => node.getBoundingClientRect());
            const card = document.querySelector('[data-testid="device-notify-card"]').getBoundingClientRect();
            return {rows: Math.min(...box('.device-notify-row').map(r => r.height)), buttons: Math.min(...box('.device-notify-button, .device-notify-card button').map(r => r.height)),
              font: getComputedStyle(document.querySelector('[data-testid="device-notify-quiet-start"]')).fontSize, overflow: document.documentElement.scrollWidth - window.innerWidth,
              cardLeft: card.left, cardRight: card.right, width: window.innerWidth};
          });
          assert.ok(sizes.rows >= 44 && sizes.buttons >= 44, `touch targets ${JSON.stringify(sizes)}`);
          assert.equal(sizes.font, '16px');
          assert.ok(sizes.overflow <= 0, 'no horizontal overflow');
          assert.ok(sizes.cardLeft >= 0 && sizes.cardRight <= sizes.width, 'the card stays on screen');
          // The card leaves by itself after its time on screen; another can be dismissed by hand.
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="device-notify-card"]').length === 0, null, {timeout: 5_000});
          await announce(page, 'turn-finished', {label: '블로그'});
          await cards(page).first().getByRole('button').click();
          assert.equal(await cards(page).count(), 0);
          assert.equal(requests.length, 0, 'the phone page sends nothing for its notices');
          assert.deepEqual(errors, []);
        } finally { await opened.browser.close(); }

        opened = await open(engine, {viewport, query: 'surface=phone&native=1', permission: 'default', usage: () => null});
        try {
          const {page} = opened;
          assert.match(await page.getByTestId('device-notify-phone-push').innerText(), /TestFlight/);
          // Inside the iPhone app the closed-app line points at the push section below, not at 「iPhone 앱 푸시」 (the app itself).
          assert.match(await page.getByTestId('device-notify-alive').innerText(), /「휴대폰 푸시」로 옵니다/);
          assert.match(await page.getByTestId('device-notify-system').innerText(), /아직 허용하지 않았습니다/);
          await page.getByTestId('device-notify-allow').click();
          await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-system') === 'granted');
          assert.equal(await page.getByTestId('device-notify-allow').count(), 0);
          await page.getByTestId('device-notify-test').click();
          assert.match(await page.getByTestId('device-notify-test-result').innerText(), /시스템 알림으로 보냈습니다/);
          assert.deepEqual((await page.evaluate(() => window.__notes)).map(n => n.title), ['테스트 알림']);
          // Looked at: a card, not a system notice. Not looked at: the system notice.
          await page.getByTestId('device-notify-enabled').check();
          assert.equal((await announce(page, 'needs-answer', {label: '블로그', key: 's1'})).channel, 'card');
          await page.evaluate(() => { window.__focused = false; });
          assert.equal((await announce(page, 'needs-answer', {label: '블로그', key: 's2'})).channel, 'system');
          assert.deepEqual((await page.evaluate(() => window.__notes)).at(-1), {title: '답이 필요합니다', body: '블로그 · AI가 답을 기다립니다.', tag: 'agentstoz-needs-answer-s2'});
        } finally { await opened.browser.close(); }

        opened = await open(engine, {viewport, query: 'surface=phone', permission: 'granted', throws: true, usage: () => null});
        try {
          const {page, errors} = opened;
          await page.getByTestId('device-notify-test').click();
          assert.match(await page.getByTestId('device-notify-test-result').innerText(), /시스템 알림을 띄우지 못했습니다\. 화면 안 카드로 보여 드렸습니다/);
          assert.equal(await cards(page).count(), 1);
          // Granted but unusable (Android Chrome without a service worker): from then on the screen says cards only.
          await page.waitForFunction(() => document.querySelector('[data-testid="device-notify-system"]')?.getAttribute('data-system') === 'unsupported');
          assert.match(await page.getByTestId('device-notify-system').innerText(), /이 화면은 시스템 알림을 띄울 수 없습니다/);
          await page.getByTestId('device-notify-enabled').check();
          await page.evaluate(() => { window.__focused = false; });
          assert.deepEqual(await announce(page, 'needs-answer', {label: '블로그', key: 's9'}), {delivered: true, channel: 'card', failed: false});
          assert.deepEqual(errors, []);
        } finally { await opened.browser.close(); }
      });
    }
  }
} finally {
  server.stop(true);
  await rm(dir, {recursive: true, force: true});
}
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('device-notify-ui: all passed');
