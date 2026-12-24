import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// An intentional navigation can abort WebKit's last relay response. Drain the old document's
// actual requests before moving on, while still counting every send and every page error.
export function trackLazyPhoneRelay(origin) {
  const fetch = window.fetch.bind(window), pending = new Set();
  let requests = 0;
  window.fetch = (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    const response = fetch(input, options);
    if (url.origin === origin && url.pathname.startsWith('/rest/v1/rpc/')) {
      requests++;
      const body = response.then(reply => reply.clone().arrayBuffer());
      pending.add(body);
      const settle = () => pending.delete(body);
      void body.then(settle, settle);
    }
    return response;
  };
  const drain = async () => {
    const deadline = performance.now() + 5_000;
    while (performance.now() < deadline) {
      const from = requests;
      await new Promise(resolve => setTimeout(resolve, 50));
      if (!pending.size && from === requests) return;
    }
    throw new Error('The fixture relay did not settle before navigation.');
  };
  window.__fixtureDrainLazyPhoneRelay = drain;
  // The real reload waits for cache discovery. The fixture uses that existing await to
  // observe a quiet relay without aborting, preventing, or replacing any requested action.
  const keys = caches.keys.bind(caches);
  caches.keys = async () => {
    const result = await keys();
    try {
      await drain();
      sessionStorage.setItem('fixture-lazy-phone-drain', 'settled');
    } catch {
      sessionStorage.setItem('fixture-lazy-phone-drain', 'busy');
    }
    return result;
  };
}

export async function checkDeferredPhoneWorkroom({ page, context, root, origin, A, B, step, errors }) {
  // Resolve the assets emitted by this build so an eager or missing Workroom cannot silently skip either fault.
  const assets = readdirSync(join(root, 'assets'));
  const workroomAsset = extension => {
    const matches = assets.filter(name => name.startsWith('AiTerminalPanel-') && name.endsWith('.' + extension));
    assert.equal(matches.length, 1, 'the Vite build must emit one Workroom ' + extension + ' asset');
    return new URL('/assets/' + matches[0], origin).href;
  };
  const js = workroomAsset('js'), css = workroomAsset('css');
  let documents = 0, jsRequests = 0, cssRequests = 0;
  const observe = request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    if (request.url() === js) jsRequests++;
    if (request.url() === css) cssRequests++;
  };
  const nativeDialogs = [];
  const dismissNativeDialog = async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  };
  page.on('request', observe);
  page.on('dialog', dismissNativeDialog);
  const nav = tab => page.locator('nav.workspace-navigation button[data-workspace-tab="' + tab + '"]');
  const homeRow = mac => page.locator('[data-testid="remote-fleet-row"][data-host="' + mac.ids.host + '"]');
  const sessionRow = mac => page.locator('.remote-workroom-content .ai-terminal-session-list [role="tab"][data-session-id="' + mac.state.sessions[0].id + '"]');
  const freshHome = async () => {
    const before = [jsRequests, cssRequests];
    await page.evaluate(() => window.__fixtureDrainLazyPhoneRelay());
    await page.goto(origin + '/remote/?tab=home', { waitUntil: 'domcontentloaded' });
    await homeRow(A).waitFor();
    await homeRow(B).waitFor();
    await page.waitForFunction(host => document.querySelector('[data-testid="remote-fleet-row"][data-host="' + host + '"]')?.getAttribute('data-selected') === 'true', A.ids.host);
    assert.deepEqual([jsRequests, cssRequests], before, 'paired Home fetched the deferred Workroom');
  };
  const assertNoWrites = () => assert.deepEqual([A.state.terminalMutations, B.state.terminalMutations], [[], []], 'terminal start, input, or a writing submission reached a paired Mac');
  try {
    await step('failed Workroom CSS leaves Home usable; only a confirmed reload fetches the stylesheet and restores the paired Mac', async () => {
      await freshHome();
      const beforeDocs = documents, beforeCss = cssRequests;
      let failed = false;
      await context.route(css, async route => {
        if (failed) return route.fallback();
        failed = true;
        await route.fulfill({ status: 503, contentType: 'text/css', body: '' });
      });
      try {
        await nav('workroom').click();
        const panel = page.locator('.remote-workroom-content');
        const error = panel.getByRole('alert'), reload = panel.getByRole('button', { name: '페이지 새로고침', exact: true });
        const confirmation = panel.getByRole('dialog', { name: '페이지 새로고침' });
        const cancel = confirmation.getByRole('button', { name: '취소', exact: true });
        const accept = confirmation.getByRole('button', { name: '페이지 새로고침', exact: true });
        await reload.waitFor();
        assert.match(await error.innerText(), /화면을 불러오지 못했습니다/);
        assert.equal(failed, true);
        assert.equal(cssRequests, beforeCss + 1);
        await nav('home').click();
        await homeRow(A).waitFor();
        const details = page.getByTestId('remote-fleet-toggle');
        const expanded = await details.getAttribute('aria-expanded');
        await details.click();
        assert.notEqual(await details.getAttribute('aria-expanded'), expanded);
        await nav('workroom').click();
        await reload.waitFor();
        const openConfirmation = async () => {
          await reload.click();
          assert.deepEqual(nativeDialogs, [], 'portal recovery consent must remain available when the browser dismisses native prompts');
          await confirmation.waitFor();
          assert.match(await confirmation.innerText(), /아직 보내지 않은 입력/);
          assert.equal(await cancel.evaluate(node => node === document.activeElement), true, 'cancel receives initial focus');
          for (const action of [cancel, accept]) {
            assert.ok((await action.boundingBox()).height >= 44, 'the confirmation has phone-sized buttons');
          }
        };
        const assertFocusReturned = async () => {
          await confirmation.waitFor({ state: 'hidden', timeout: 3000 });
          await page.waitForFunction(() => document.activeElement?.getAttribute('aria-haspopup') === 'dialog'
            && document.activeElement.textContent === '페이지 새로고침');
        };
        const assertCancelled = async () => {
          await assertFocusReturned();
          assert.equal(documents, beforeDocs, 'cancel or the preceding failure navigated away');
          assert.equal(cssRequests, beforeCss + 1, 'a cancel retried the failed stylesheet');
        };
        await openConfirmation();
        await cancel.click();
        await assertCancelled();
        await openConfirmation();
        await page.keyboard.press('Escape');
        await assertCancelled();

        // A reload that returns without committing a new document must allow a fresh decision.
        const currentUrl = new URL(page.url());
        currentUrl.hash = '';
        await context.route(currentUrl.href, route => route.fulfill({ status: 204 }), { times: 1 });
        await openConfirmation();
        await Promise.all([
          page.waitForResponse(response => response.request().isNavigationRequest() && response.status() === 204),
          accept.click(),
        ]);
        await assertFocusReturned();
        assert.equal(documents, beforeDocs + 1, 'there was one interrupted reload attempt');
        assert.equal(cssRequests, beforeCss + 1, 'the interrupted reload did not replace the document');

        await page.evaluate(() => sessionStorage.removeItem('fixture-lazy-phone-drain'));
        await openConfirmation();
        await Promise.all([
          page.waitForResponse(response => response.url() === css && response.status() === 200, { timeout: 20_000 }),
          accept.click(),
        ]);
        await sessionRow(A).waitFor({ timeout: 30_000 });
        assert.equal(documents, beforeDocs + 2, 'one interrupted attempt and one committed reload');
        assert.equal(cssRequests, beforeCss + 2);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture-lazy-phone-drain')), 'settled');
        assert.equal(await page.getByTestId('remote-host-tab-' + A.ids.host).getAttribute('aria-pressed'), 'true');
        const styled = await panel.locator('.ai-terminal-panel').evaluate(node => getComputedStyle(node).getPropertyValue('--at-line').trim());
        assert.ok(styled, 'the recovered Workroom never applied its own stylesheet');
        assertNoWrites();
        assert.deepEqual(errors, []);
      } finally { await context.unroute(css); }
    });

    await step('a held Workroom module completes after the person returns Home and opens the other paired Mac', async () => {
      await freshHome();
      const beforeDocs = documents, beforeJs = jsRequests;
      let release;
      const held = new Promise(resolve => { release = resolve; });
      await context.route(js, async route => { await held; await route.fallback(); });
      try {
        const requested = page.waitForRequest(js, { timeout: 15_000 });
        await homeRow(A).getByTestId('remote-fleet-open').click();
        await requested;
        await nav('home').click();
        await homeRow(B).getByTestId('remote-fleet-open').click();
        await page.waitForFunction(host => document.querySelector('[data-testid="remote-host-tab-' + host + '"]')?.getAttribute('aria-pressed') === 'true', B.ids.host);
        assert.equal(await sessionRow(A).count(), 0);
        release();
        await sessionRow(B).waitFor({ timeout: 30_000 });
        assert.equal(await sessionRow(A).count(), 0, 'the departed Mac supplied a session in the new Mac’s Workroom');
        assert.ok(jsRequests > beforeJs, 'the scenario must exercise the emitted script');
        assert.equal(documents, beforeDocs);
        assertNoWrites();
        assert.deepEqual(errors, []);
      } finally { release(); await context.unroute(js); }
    });
  } finally {
    page.off('request', observe);
    page.off('dialog', dismissNativeDialog);
  }
}
