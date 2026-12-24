/**
 * 「알림 · 이 기기」 in the real phone portal bundle (r8-wr-notify, 2026-12-01). An isolated portal build with no Mac paired:
 * the screen sits in the folded 「설정」, says what a web page can and cannot do, and a test notice appears as a card of the
 * page. Every https request is aborted — nothing reaches Supabase or a relay.
 * Run: VITE_SUPABASE_URL=https://fixture-offline.supabase.co ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
 *      bun tests/device-notify-portal.e2e.mjs <dir>     (127.0.0.1:9732)
 */
import assert from 'node:assert/strict';
import {resolve, sep} from 'node:path';
import {chromium, webkit} from 'playwright';

const root = resolve(process.argv[2] || 'dist-portal');
const server = Bun.serve({hostname: '127.0.0.1', port: Number(process.env.DEVICE_NOTIFY_PORTAL_PORT || 9732), async fetch(request) {
  const pathname = new URL(request.url).pathname;
  const path = resolve(root, '.' + (pathname === '/' ? '/portal.html' : pathname === '/remote/' ? '/remote/index.html' : pathname));
  if (!path.startsWith(root + sep)) return new Response('', {status: 404});
  const file = Bun.file(path);
  return await file.exists() ? new Response(file) : new Response('', {status: 404});
}});
let failed = 0;
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    for (const viewport of [{width: 390, height: 844}, {width: 320, height: 568}]) {
      const label = `${name} ${viewport.width}x${viewport.height}`;
      const browser = await engine.launch();
      try {
        const context = await browser.newContext({viewport, hasTouch: true});
        await context.route('https://**', route => route.abort());
        // A phone browser without the Notification API (iOS Safari outside a home-screen web app, the app's webview).
        await context.addInitScript(() => { delete window.Notification; });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`http://127.0.0.1:${server.port}/remote/`);
        await page.getByRole('navigation', {name: '작업 메뉴'}).waitFor({timeout: 15_000});
        const settings = page.getByTestId('remote-settings');
        assert.equal(await page.getByTestId('device-notify-settings').isVisible(), false, 'folded with 「설정」');
        await settings.locator(':scope > summary').click();
        const notify = settings.getByTestId('device-notify-settings');
        await notify.waitFor();
        assert.equal(await notify.getAttribute('data-surface'), 'phone');
        assert.equal(await notify.getByTestId('device-notify-enabled').isChecked(), false, 'off until the person turns it on');
        assert.match(await notify.getByTestId('device-notify-system').innerText(), /이 화면은 시스템 알림을 띄울 수 없습니다/);
        assert.match(await notify.getByTestId('device-notify-phone-push').innerText(), /이 웹 화면은 푸시를 받지 못합니다/);
        for (const event of ['browser-waiting', 'call-ended']) assert.equal(await notify.locator(`[data-event="${event}"]`).isDisabled(), true);
        assert.equal(await notify.getByTestId('device-notify-push-toggle').count(), 0);
        await notify.getByTestId('device-notify-enabled').check();
        await notify.getByTestId('device-notify-test').click();
        assert.match(await notify.getByTestId('device-notify-test-result').innerText(), /화면 안 카드로 보여 드렸습니다/);
        const card = page.getByTestId('device-notify-card');
        await card.waitFor();
        assert.match(await card.innerText(), /테스트 알림/);
        const layout = await page.evaluate(() => {
          const card = document.querySelector('[data-testid="device-notify-card"]').getBoundingClientRect();
          const rows = [...document.querySelectorAll('[data-testid="device-notify-settings"] .device-notify-row, [data-testid="device-notify-settings"] .device-notify-button')].map(n => n.getBoundingClientRect().height);
          return {overflow: document.documentElement.scrollWidth - window.innerWidth, left: card.left, right: card.right, width: window.innerWidth, min: Math.min(...rows),
            font: getComputedStyle(document.querySelector('[data-testid="device-notify-quiet-start"]')).fontSize};
        });
        assert.ok(layout.overflow <= 0, `no horizontal overflow ${JSON.stringify(layout)}`);
        assert.ok(layout.left >= 0 && layout.right <= layout.width, 'the card stays on screen');
        assert.ok(layout.min >= 44, `44px targets ${layout.min}`);
        assert.equal(layout.font, '16px');
        await card.getByRole('button').click();
        assert.equal(await page.getByTestId('device-notify-card').count(), 0);
        // This device's choice survives a reload (localStorage of this page only).
        await page.reload();
        await page.getByRole('navigation', {name: '작업 메뉴'}).waitFor({timeout: 15_000});
        await page.getByTestId('remote-settings').locator(':scope > summary').click();
        assert.equal(await page.getByTestId('device-notify-enabled').isChecked(), true);
        assert.deepEqual(errors, []);
        console.log(`ok   ${label}`);
      } catch (error) { failed++; console.error(`FAIL ${label}\n     ${error.stack ?? error}`); }
      finally { await browser.close(); }
    }
  }
} finally { server.stop(true); }
if (failed) process.exit(1);
console.log('device-notify-portal: all passed');
