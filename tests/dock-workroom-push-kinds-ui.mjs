/**
 * 「워크룸 알림 · 알릴 때」 in the dock (wr-paseo-gap, 2026-11-30; src/components/DockWeeklyUsage.tsx, src/workroomPush.ts):
 * which Workroom notices this Mac sends. Every answer is synthetic (the dock fixture of tests/dock-weekly-accounts-ui.mjs);
 * no local API, no AgentsToZ Screen, no push.
 *   - a Mac app that answers with `kinds`: the switch on shows three checked choices; unchecking one sends exactly
 *     {operation:'workroom-alerts', kinds:[the rest]}; the last checked one cannot be unchecked; the switch off hides them;
 *   - an older Mac app (no `kinds` in its answer): no choices, and no `kinds` request is ever sent;
 *   - the dock stays inside 300px, Chromium and WebKit.
 * Run: bun tests/dock-workroom-push-kinds-ui.mjs   (serves the fixture on 127.0.0.1:9521)
 */
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium, webkit} from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'dock-workroom-kinds-'));
const build = await Bun.build({entrypoints: [join(import.meta.dir, 'fixtures/dock-weekly-accounts.tsx')], outdir: dir, target: 'browser'});
if (!build.success) throw Error('fixture build failed');
const js = build.outputs.find(o => o.kind === 'entry-point'), css = build.outputs.find(o => o.path.endsWith('.css'));
const server = Bun.serve({hostname: '127.0.0.1', port: Number(process.env.DOCK_KINDS_PORT || 9521), fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === '/app.js') return new Response(Bun.file(js.path), {headers: {'content-type': 'text/javascript'}});
  if (path === '/app.css') return new Response(Bun.file(css.path), {headers: {'content-type': 'text/css'}});
  return new Response('<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>', {headers: {'content-type': 'text/html'}});
}});
const ALL = ['needs-answer', 'turn-finished', 'exited'];
let failed = 0;
try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    for (const offersKinds of [true, false]) {
      const label = `${name} ${offersKinds ? 'kinds' : 'older Mac'}`;
      const browser = await engine.launch(), page = await browser.newPage({viewport: {width: 300, height: 844}});
      const errors = [], requests = [];
      let enabled = false, kinds = [...ALL];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/api/**', async route => {
        const body = route.request().postDataJSON();
        let data = {};
        if (body.operation === 'status') data = {items: [{provider: 'codex', buckets: [{label: '주간', remainingPercent: 99, resetsAt: null}], checkedAt: new Date().toISOString(), source: 'live', connected: true}]};
        else if (body.operation === 'workroom-alerts') {
          requests.push(body);
          if (Object.hasOwn(body, 'kinds')) {
            if (!offersKinds) { await route.fulfill({status: 400, json: {error: '지원하는 사용량 연결 동작만 요청할 수 있습니다.'}}); return; }
            kinds = body.kinds;
          }
          if (typeof body.enabled === 'boolean') enabled = body.enabled;
          data = {enabled, screen: {state: 'on', devices: 1}, ...(offersKinds ? {kinds} : {})};
        }
        await route.fulfill({json: data});
      });
      try {
        await page.goto(server.url.toString());
        const box = page.getByTestId('dock-workroom-push');
        await box.waitFor({timeout: 10_000});
        assert.equal(await page.getByTestId('dock-workroom-push-kinds').count(), 0, `${label}: no choices while off`);
        await page.getByTestId('dock-workroom-push-toggle').click();
        await page.getByTestId('dock-workroom-push-note').waitFor();
        if (!offersKinds) {
          await page.waitForTimeout(500);
          assert.equal(await page.getByTestId('dock-workroom-push-kinds').count(), 0, `${label}: an older Mac shows no choice`);
          assert.ok(!requests.some(r => Object.hasOwn(r, 'kinds')), `${label}: a kinds request went to an older Mac`);
        } else {
          const kind = k => page.getByTestId(`dock-workroom-push-kind-${k}`);
          await page.getByTestId('dock-workroom-push-kinds').waitFor();
          for (const k of ALL) assert.equal(await kind(k).isChecked(), true, `${label}: ${k} checked by default`);
          assert.match(await page.getByTestId('dock-workroom-push-kinds').innerText(), /답이 필요할 때[\s\S]*작업이 끝나거나 멈췄을 때[\s\S]*세션이 스스로 종료됐을 때/);
          await kind('exited').click();
          await page.waitForFunction(() => !document.querySelector('[data-testid="dock-workroom-push-kind-exited"]')?.checked);
          assert.deepEqual(requests.at(-1), {operation: 'workroom-alerts', kinds: ['needs-answer', 'turn-finished']});
          await kind('turn-finished').click();
          await page.waitForFunction(() => document.querySelector('[data-testid="dock-workroom-push-kind-needs-answer"]')?.disabled === true);
          assert.deepEqual(requests.at(-1), {operation: 'workroom-alerts', kinds: ['needs-answer']});
          const before = requests.length;
          await kind('needs-answer').click({force: true}).catch(() => {});
          await page.waitForTimeout(300);
          assert.equal(requests.length, before, `${label}: the last choice was sent away`);
          assert.equal(await kind('needs-answer').isChecked(), true);
          await kind('exited').click();
          await page.waitForFunction(() => document.querySelector('[data-testid="dock-workroom-push-kind-exited"]')?.checked === true);
          assert.deepEqual(requests.at(-1), {operation: 'workroom-alerts', kinds: ['needs-answer', 'exited']});
          await page.getByTestId('dock-workroom-push-toggle').click();
          await page.getByTestId('dock-workroom-push-kinds').waitFor({state: 'detached'});
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${label}: wider than the dock`);
        assert.deepEqual(errors, []);
        console.log(`PASS ${label}`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${label}\n  ${String(error?.message ?? error)}`);
      } finally { await browser.close(); }
    }
  }
} finally {
  server.stop(true);
  await rm(dir, {recursive: true, force: true});
}
if (failed) process.exit(1);
