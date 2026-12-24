import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const build = await Bun.build({
  entrypoints: ['tests/fixtures/screen-viewer-windows.tsx'], target: 'browser',
  format: 'esm', define: {'process.env.NODE_ENV': '"production"'},
});
assert.equal(build.success, true, build.logs.join('\n'));
const script = await build.outputs.find(file => file.path.endsWith('.js')).text();
const browser = await chromium.launch({headless: true});
const session = 'session&device=12345678-1234-1234-1234-123456789abc';

async function open(page, mode, installedOps = null) {
  await page.route('http://fixture.test/**', route => route.fulfill({contentType: 'text/html', body: '<main></main>'}));
  await page.goto('http://fixture.test/?screen-viewer=' + mode);
  await page.evaluate(installedOps => {
    window.calls = [];
    let opsActivated = installedOps === true;
    const opsView = (opsStatus = 'registered') => ({
      configured: true, name: 'QA', status: 'registered', opsStatus, opsActivated,
      expiresAt: opsStatus === 'waiting' ? new Date(2026, 11, 13, 14, 35).getTime() : null,
      registrationCode: opsStatus === 'waiting' ? '0123 45AB CDEF' : null,
    });
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        window.calls.push({command, events: args?.events});
        if (installedOps !== null) {
          if (command === 'windows_viewer_state') {
            if (installedOps === 'viewer-only') return {configured: true, name: 'QA', status: 'registered'};
            return opsView(opsActivated ? 'registered' : 'waiting');
          }
          if (command === 'windows_viewer_request_ops' && installedOps === 'viewer-only') return opsView('waiting');
          if (command === 'windows_viewer_refresh') return opsView();
          if (command === 'windows_viewer_activate_ops') {
            opsActivated = true;
            return opsView();
          }
          throw Error('Unexpected OPS command: ' + command);
        }
        if (command === 'windows_viewer_state') {
          if (window.calls.length === 1) throw Error('Fixture state read failed');
          return new Promise(resolve => { window.finishRead = () => resolve({configured: true, name: 'QA', status: 'not-requested'}); });
        }
        if (command === 'screen_viewer_attach') {
          window.setControl = enabled => {
            const state = {connected: true, receiverName: 'Fixture', canControl: enabled, sendsInput: enabled};
            const bytes = new TextEncoder().encode(JSON.stringify({type: 'state', state}));
            args.channel.onmessage(new Uint8Array([2, ...bytes]));
          };
          window.setControl(false);
        } else if (!['screen_viewer_input', 'screen_viewer_end'].includes(command)) {
          throw Error('Unexpected fixture command: ' + command);
        }
      },
    };
    // A blank session needs the attach channel but never produces video frames.
    window.VideoDecoder ??= class {};
  }, installedOps);
  await page.addScriptTag({type: 'module', content: script});
}

async function retry(page) {
  await open(page, 'home');
  await page.getByText('Error: Fixture state read failed', {exact: true}).waitFor();
  const button = page.getByRole('button', {name: '다시 확인'});
  await button.evaluate(node => { node.click(); node.click(); });
  assert.equal(await button.isDisabled(), true);
  await page.evaluate(() => window.finishRead());
  await page.getByRole('button',{name:'화면 보기 등록 요청',exact:true}).waitFor();
  await page.getByText(/커뮤니티 대화는 AgentsToZ 앱의 「커뮤니티 입장·승인」에서 「아젠투지 대화 입장」/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.map(c => c.command)),
    ['windows_viewer_state', 'windows_viewer_state']);
}

async function viewerOnlyUpgrade(page) {
  await open(page, 'home', 'viewer-only');
  await page.getByText('이 PC는 화면 보기에 등록되어 있습니다. 다른 기기의 OPS 작업을 받으려면 「OPS 등록 요청」을 누르세요.').waitFor();
  await page.getByRole('button', {name: 'OPS 등록 요청'}).click();
  await page.getByText(/OPS 등록 요청이 관리 기기의 승인을 기다리고 있습니다/).waitFor();
  const until = await page.evaluate(() => new Date(2026, 11, 13, 14, 35).toLocaleTimeString('ko-KR', {hour: '2-digit', minute: '2-digit'}));
  await page.getByText(`승인 기한 ${until}`, {exact: true}).waitFor();
  await page.getByText(/관리 Mac의 AgentsToZ Viewer.*관리 휴대폰의 「아젠투지 커뮤니티」.*「QA · 기능 등록 검토」/).waitFor();
  await page.getByText('0123 45AB CDEF', {exact: true}).waitFor();
  assert.equal(await page.getByRole('button', {name: 'OPS 등록 요청'}).isDisabled(), true);
  assert.equal(await page.getByRole('button', {name: 'OPS 수신 활성화'}).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls.map(call => call.command)),
    ['windows_viewer_state', 'windows_viewer_request_ops']);
}

async function recoveredOps(page) {
  await open(page, 'home', false);
  await page.getByText('OPS 등록 요청이 관리 기기의 승인을 기다리고 있습니다.').waitFor();
  const activate = page.getByRole('button', {name: 'OPS 수신 활성화'});
  assert.equal(await activate.count(), 0);
  const refresh = page.getByTestId('screen-viewer-refresh');
  await refresh.click();
  await page.getByText('OPS 등록이 승인됐습니다. 이 PC에서 「OPS 수신 활성화」를 누르고 Windows Hello를 완료하세요.').waitFor();
  assert.equal(await page.getByText(/승인 기한/).count(), 0);
  assert.equal(await page.getByText(/등록 코드/).count(), 0);
  assert.equal(await page.getByRole('button', {name: 'OPS 등록 요청'}).isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => window.calls.map(call => call.command)), [
    'windows_viewer_state', 'windows_viewer_refresh',
  ]);
  await activate.click();
  const applied = page.getByText('이 PC에 OPS 등록을 적용했습니다.');
  await applied.waitFor();
  await refresh.click();
  await refresh.waitFor();
  await page.getByText('이 PC에 OPS 등록을 적용했습니다.').waitFor();
  assert.equal(await activate.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls.map(call => call.command)), [
    'windows_viewer_state', 'windows_viewer_refresh', 'windows_viewer_activate_ops', 'windows_viewer_refresh',
  ]);

  await open(page, 'home', true);
  await applied.waitFor();
  assert.equal(await activate.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls.map(call => call.command)), ['windows_viewer_state']);
}

async function keyboard(page) {
  await open(page, session);
  const canvas = page.locator('canvas'), end = page.getByTestId('screen-viewer-end');
  await page.getByText(/보기만 합니다/).waitFor();
  await canvas.focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await end.evaluate(el => el === document.activeElement), true, 'view-only Tab can reach the toolbar');
  await page.keyboard.press('Tab');
  assert.equal(await canvas.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await page.evaluate(() => window.calls.map(c => c.command)), ['screen_viewer_attach']);

  await page.evaluate(() => window.setControl(true));
  await page.getByRole('button', {name: /한\/영/}).waitFor();
  assert.match(await canvas.getAttribute('aria-describedby').then(id => page.locator('#' + id).innerText()), /F6/);
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => window.calls.flatMap(c => c.events ?? []).length === 2);
  const events = await page.evaluate(() => window.calls.flatMap(c => c.events ?? []));
  assert.deepEqual(events.map(e => [e.t, e.code, e.down]), [['key', 0x30, true], ['key', 0x30, false]]);
  assert.equal(await canvas.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('F6');
  assert.equal(await end.evaluate(el => el === document.activeElement), true, 'F6 returns to the local toolbar');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.calls.some(c => c.command === 'screen_viewer_end'));
  assert.deepEqual(await page.evaluate(() => window.calls.flatMap(c => c.events ?? [])), events);
}

try {
  const failures = [];
  for (const check of [retry, viewerOnlyUpgrade, recoveredOps, keyboard]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(2500);
    try { await check(page); console.log('PASS', check.name); }
    catch (error) { failures.push(check.name); console.error('FAIL', check.name, error.message); }
    finally { await page.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
