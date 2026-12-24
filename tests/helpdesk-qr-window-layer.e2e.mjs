import assert from 'node:assert/strict';
import {join} from 'node:path';
import {chromium, webkit} from 'playwright';
import {OPEN_HELPDESK_EVENT} from '../src/helpdeskKnowledge.ts';

const dist = process.argv[2];
if (!dist) throw new Error('Pass an isolated Vite build directory');

const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    return new Response(Bun.file(join(dist, path === '/' ? 'index.html' : path)));
  },
});

const fixture = {
  '/api/ports': [],
  '/api/portal': {items: [], categories: [], deviceId: 'fixture'},
  '/api/workspace-roots': [],
  '/api/health': {status: 'ok'},
  '/api/onboarding/status': {stage: 'complete'},
  '/api/last-visits': {},
  '/api/last-git-activity': {},
  '/api/check-ports-batch': {success: true, results: []},
  '/api/voc/access': {blocked: false},
  '/api/browser-profiles': {profiles: []},
};

const disabledRemoteControl = {
  enabled: false, state: 'disabled', controllerUrl: null, hostExpiresAt: null,
  pairingExpiresAt: null, lastRelayContactAt: null, sessions: [], error: null,
};

async function checkQrHandoff(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport: {width: 1024, height: 796}});
    await page.addInitScript(() => localStorage.setItem('portmanager-setup-wizard-seen-v1', '1'));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === server.url.origin && !url.pathname.startsWith('/api/')) return route.continue();
      if (url.hostname === '127.0.0.1' && Object.hasOwn(fixture, url.pathname)) {
        return route.fulfill({json: fixture[url.pathname]});
      }
      return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
    });
    await page.goto(server.url.href);
    await page.locator('#tab-ports').waitFor();
    await page.evaluate(({helpdeskEvent, disabledRemoteControl}) => {
      // Mount the real App in a browser first, then replace only its desktop command boundary.
      Object.defineProperty(navigator, 'platform', {value: 'MacIntel', configurable: true});
      window.dockLayerCalls = [];
      window.__TAURI_INTERNALS__ = {
        metadata: {currentWindow: {label: 'main'}, currentWebview: {label: 'main', windowLabel: 'main'}},
        transformCallback: () => 1,
        async invoke(command, args) {
          if (command === 'set_voice_dock_helpdesk_open') window.dockLayerCalls.push(args.open);
          if (command === 'remote_control_management_request' && args.path === '/api/remote-control/internet/status') {
            return {status: 200, body: {status: disabledRemoteControl}};
          }
          return null;
        },
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
      window.isTauri = true;
      window.dispatchEvent(new Event(helpdeskEvent));
    }, {helpdeskEvent: OPEN_HELPDESK_EVENT, disabledRemoteControl});

    const mobileGuide = page.getByRole('button', {name: '모바일 연결', exact: true});
    await mobileGuide.waitFor();
    await page.waitForFunction(() => window.dockLayerCalls[0] === true);
    await mobileGuide.click();
    await page.getByRole('button', {name: 'iPhone 연결 QR 열기', exact: true}).click();
    const qr = page.getByTestId('internet-qr-remote-control-dialog');
    await qr.waitFor();
    const enable = qr.getByTestId('enable-internet-qr-remote-control');
    await enable.waitFor();
    const dialogBox = await qr.boundingBox();
    const buttonBox = await enable.boundingBox();
    assert.ok(dialogBox && buttonBox && buttonBox.y + buttonBox.height <= dialogBox.y + dialogBox.height,
      'the QR action is visible without scrolling on the first screen');
    assert.equal(await enable.isEnabled(), false, 'QR issuance still requires explicit acknowledgment');
    const connectionDetails = qr.locator('summary').filter({hasText: '연결 방식과 허용 범위'});
    const oneTimeExpiry = qr.getByText('30일·1회용', {exact: true});
    assert.equal(await oneTimeExpiry.isVisible(), false);
    await connectionDetails.press('Enter');
    await oneTimeExpiry.waitFor();
    await connectionDetails.press('Enter');
    await oneTimeExpiry.waitFor({state: 'hidden'});
    await qr.getByRole('checkbox', {name: /베타 기능이며, 30일 1회용 QR/}).check();
    assert.equal(await enable.isEnabled(), true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => window.dockLayerCalls), [true], 'the floating window stays behind QR setup');

    await qr.getByRole('button', {name: '외부 인터넷 QR 원격제어 닫기', exact: true}).click();
    await page.waitForFunction(() => window.dockLayerCalls.at(-1) === false);
    assert.deepEqual(await page.evaluate(() => window.dockLayerCalls), [true, false], 'closing setup restores the floating window');
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of [chromium, webkit]) {
    await checkQrHandoff(engine);
    console.log(`${engine.name()}: Helpdesk to QR keeps the voice window behind setup until close`);
  }
} finally {
  server.stop();
}
