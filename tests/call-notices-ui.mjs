/**
 * 대신 전화 「통화가 끝났을 때」 in every call variant, shown in the pop-out window's own card region (r9-call-notices, 2026-12-01;
 * src/useDeviceNotifyCallEnded.ts, src/components/DockDelegatedPhoneKat.tsx, DockDelegatedPhonePilot.tsx, DeviceNotifyCards placement="popout").
 *   KAT Cloud:  a call this screen placed that KAT reports as COMPLETED → one card 「KAT Cloud · 통화 기록을 확인하세요.」;
 *               a request restored from before whose first read is already COMPLETED → nothing (opening the screen is not news);
 *               NO_ANSWER → nothing (a call that did not take place is not 「끝났습니다」).
 *   Pilot:      KakaoTalk voice talk live → ended → one card 「카카오 보이스톡 · …」; the Phone-app line → 「iPhone 회선 · …」;
 *               a live call that closes as `unknown` → nothing.
 *   The card region is the pop-out's (`data-placement="popout"`), fits a 360 px window, and its × closes it.
 * Only the hosts are synthetic (KAT in the page, the pilot route here). Real call: not placed.
 * Run: bun tests/call-notices-ui.mjs   (serves the fixture on 127.0.0.1:9831 — CALL_NOTICES_PORT)
 */
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium, webkit} from 'playwright';

const PILOT_PATH = '/api/agent-runtime/delegated-phone';
const dir = await mkdtemp(join(tmpdir(), 'call-notices-ui-'));
const build = await Bun.build({entrypoints: [join(import.meta.dir, 'fixtures/call-notices.tsx')], outdir: dir, target: 'browser', define: {'process.env.NODE_ENV': '"development"'}});
if (!build.success) throw Error('fixture build failed: ' + build.logs.join('\n'));
const js = build.outputs.find(o => o.kind === 'entry-point'), css = build.outputs.filter(o => o.path.endsWith('.css'));
const cssText = (await Promise.all(css.map(o => o.text()))).join('\n');
const server = Bun.serve({hostname: '127.0.0.1', port: Number(process.env.CALL_NOTICES_PORT || 9831), fetch(req) {
  const path = new URL(req.url).pathname;
  if (path === '/app.js') return new Response(Bun.file(js.path), {headers: {'content-type': 'text/javascript'}});
  if (path === '/app.css') return new Response(cssText, {headers: {'content-type': 'text/css'}});
  return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script></html>', {headers: {'content-type': 'text/html'}});
}});

const SETTINGS = JSON.stringify({version: 1, enabled: true, events: {'needs-answer': true, 'turn-finished': true, 'browser-waiting': true, 'call-ended': true}, quiet: {enabled: false, start: 1320, end: 420}});
const STATUS = {supported: true, usb: true, phone: true, loopback: true, gemini: true, cloneReady: false, busy: false, helper: 'ok', koreanVoice: true};
const pilotState = (phase, channel) => ({id: 'call-1', ...(channel ? {channel} : {}), voice: 'default', needsRoute: false, handoffReady: false, endingOnPhone: false,
  phase, plan: {name: '테스트 상대', number: channel ? '' : '02-0000-0000', purpose: '약속 확인'}, captions: [], notice: phase === 'ended' ? '통화를 종료했습니다.' : '아젠투지가 대신 통화 중입니다.', steering: ''});

async function open(engine, query, pilot) {
  const browser = await engine.launch(), page = await browser.newPage({viewport: {width: 360, height: 720}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(settings => { localStorage.setItem('agentstoz:device-notify:v1', settings); document.hasFocus = () => true; }, SETTINGS);
  if (pilot) await page.route('**' + PILOT_PATH, async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'status') return route.fulfill({json: {...STATUS, current: pilotState(pilot.phases[0], pilot.channel)}});
    if (body.action === 'state') { pilot.reads++; return route.fulfill({json: pilotState(pilot.phases[Math.min(pilot.reads, pilot.phases.length - 1)], pilot.channel)}); }
    return route.fulfill({status: 400, json: {error: 'fixture: ' + body.action}});
  });
  await page.goto(server.url + '?' + query);
  return {browser, page, errors};
}
const cards = page => page.getByTestId('device-notify-card');

try {
  for (const [name, engine] of Object.entries({chromium, webkit})) {
    // KAT: placed here → COMPLETED → one card, in the pop-out region.
    {
      const {browser, page, errors} = await open(engine, 'case=kat');
      await page.getByRole('button', {name: 'KAT 발신 양식 불러오기'}).click();
      await page.getByLabel('받는 번호').fill('02-0000-0000');
      await page.getByRole('button', {name: 'KAT 발신 내용 확인'}).click();
      await page.getByRole('button', {name: '확인하고 KAT 전화 걸기'}).click();
      await page.getByText('발신 요청 접수 · kat-req-1').waitFor();
      assert.equal(await cards(page).count(), 0, 'no card before KAT reports an end');
      await cards(page).first().waitFor({timeout: 8_000});
      assert.equal(await cards(page).count(), 1);
      assert.equal(await cards(page).getAttribute('data-event'), 'call-ended');
      assert.equal(await cards(page).locator('strong').textContent(), '통화가 끝났습니다');
      assert.equal(await cards(page).locator('span').textContent(), 'KAT Cloud · 통화 기록을 확인하세요.');
      assert.equal(await page.getByTestId('device-notify-cards').getAttribute('data-placement'), 'popout');
      const box = await cards(page).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 360, 'the card fits the 360 px pop-out');
      assert.ok(box.y >= 40, 'the card starts below the pop-out titlebar row (38px), not over its buttons');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
      await page.getByText('통화 종료').first().waitFor();
      await page.waitForTimeout(600);
      assert.equal(await cards(page).count(), 1, 'said once');
      await page.getByRole('button', {name: '알림 닫기: 통화가 끝났습니다'}).click();
      assert.equal(await cards(page).count(), 0);
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // KAT: placed here, the tab switched away and back before KAT's first read (a remount) → the end is still said, once;
    // another remount after it was said is a first look, not news (r9fix-call-notices).
    {
      const {browser, page, errors} = await open(engine, 'case=kat');
      await page.getByRole('button', {name: 'KAT 발신 양식 불러오기'}).click();
      await page.getByLabel('받는 번호').fill('02-0000-0000');
      await page.getByRole('button', {name: 'KAT 발신 내용 확인'}).click();
      await page.getByRole('button', {name: '확인하고 KAT 전화 걸기'}).click();
      await page.getByText('발신 요청 접수 · kat-req-1').waitFor();
      await page.getByRole('button', {name: '다른 탭'}).click();
      await page.getByRole('button', {name: 'KAT 탭'}).click();
      assert.equal(await page.evaluate(() => window.__kat.reads), 0, 'remounted before the first status read');
      await cards(page).first().waitFor({timeout: 8_000});
      assert.equal(await cards(page).locator('span').textContent(), 'KAT Cloud · 통화 기록을 확인하세요.');
      await page.getByRole('button', {name: '알림 닫기: 통화가 끝났습니다'}).click();
      await page.getByRole('button', {name: '다른 탭'}).click();
      await page.getByRole('button', {name: 'KAT 탭'}).click();
      await page.getByText(/통화 종료/).first().waitFor({timeout: 8_000});
      await page.waitForTimeout(500);
      assert.equal(await cards(page).count(), 0, 'said once, not again on a later remount');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // KAT: the dial's answer was lost (unknown), 「접수 결과 다시 확인」 finds it accepted, first read COMPLETED → said.
    {
      const {browser, page, errors} = await open(engine, 'case=kat&dial=lost');
      await page.getByRole('button', {name: 'KAT 발신 양식 불러오기'}).click();
      await page.getByLabel('받는 번호').fill('02-0000-0000');
      await page.getByRole('button', {name: 'KAT 발신 내용 확인'}).click();
      await page.getByRole('button', {name: '확인하고 KAT 전화 걸기'}).click();
      await page.getByRole('button', {name: '접수 결과 다시 확인'}).click();
      await page.getByText('발신 요청 접수 · kat-req-1').waitFor();
      await cards(page).first().waitFor({timeout: 8_000});
      assert.equal(await cards(page).count(), 1);
      assert.equal(await page.evaluate(() => window.__kat.actions.filter(a => a === 'kat.dial').length), 1, 'never redialed');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // KAT: a request restored from before, already COMPLETED on the first read → nothing.
    {
      const {browser, page, errors} = await open(engine, 'case=kat&receipt=kat-old');
      await page.getByText('발신 요청 접수 · kat-old').waitFor();
      await page.getByText(/통화 종료/).first().waitFor({timeout: 8_000});
      await page.waitForTimeout(500);
      assert.equal(await cards(page).count(), 0, 'an ended call found on opening the screen is not announced');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // KAT: NO_ANSWER → nothing.
    {
      const {browser, page, errors} = await open(engine, 'case=kat&statuses=NO_ANSWER');
      await page.getByRole('button', {name: 'KAT 발신 양식 불러오기'}).click();
      await page.getByLabel('받는 번호').fill('02-0000-0000');
      await page.getByRole('button', {name: 'KAT 발신 내용 확인'}).click();
      await page.getByRole('button', {name: '확인하고 KAT 전화 걸기'}).click();
      await page.getByText(/상대가 받지 않음/).waitFor({timeout: 8_000});
      await page.waitForTimeout(500);
      assert.equal(await cards(page).count(), 0, 'a call that did not take place is not 「끝났습니다」');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // Pilot: KakaoTalk voice talk and the Phone-app line, live → ended → one card each with the variant's label.
    for (const [channel, label] of [['kakao', '카카오 보이스톡'], [undefined, 'iPhone 회선']]) {
      const pilot = {channel, phases: ['ai', 'ai', 'ended'], reads: 0};
      const {browser, page, errors} = await open(engine, 'case=pilot', pilot);
      await page.getByText('통화를 종료했습니다.').waitFor({timeout: 8_000});
      await cards(page).first().waitFor({timeout: 3_000});
      assert.equal(await cards(page).count(), 1);
      assert.equal(await cards(page).locator('span').textContent(), `${label} · 통화 기록을 확인하세요.`);
      assert.doesNotMatch(await cards(page).textContent(), /테스트 상대|약속 확인/, 'never who was called or why');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    // Pilot: a live call that closes as unknown → nothing.
    {
      const pilot = {channel: 'kakao', phases: ['ai', 'unknown'], reads: 0};
      const {browser, page, errors} = await open(engine, 'case=pilot', pilot);
      await page.waitForFunction(() => document.body.textContent.includes('카카오톡 열기') || document.body.textContent.includes('종료 확인'), null, {timeout: 8_000});
      await page.waitForTimeout(700);
      assert.ok(pilot.reads >= 1);
      assert.equal(await cards(page).count(), 0, 'an unknown ending is not announced as ended');
      assert.deepEqual(errors, []);
      await browser.close();
    }
    console.log(name, 'call notices: KAT ×5, Kakao, iPhone line, unknown — passed');
  }
} finally {
  server.stop(true);
  await rm(dir, {recursive: true, force: true});
}
