// 「업데이트 전 실행 중이던 작업 세션 N개 이어 열기」 on the phone portal (w14, Build B). Drives the real portal bundle with a
// real E2EE fake Mac behind a fake relay, in WebKit and Chromium:
//   - layout, at 390×844, 375×667, 926×428 and 844×390: the first running session row's box is the same with the banner
//     (a Mac advertising `workroom-restart-v1`) and without it (a Mac that does not — and is never asked); the folded
//     banner is one ≥44px button with 16px text, after the rows, with no horizontal scroll; open, every row and button is
//     ≥44px;
//   - at 390×844: a double tap on 「N개 이어 열기」 sends nothing and leaves a confirmation that is not under the finger; a
//     deliberate confirm sends review → execute once per openable row (never for an unsupported one), shows a summary
//     and the banner goes away; 「대화 기록」 shows one phrase per row instead of a bare 「이어 열 수 없음」;
//   - without the resume grant: the sentence that says so, no button that opens anything, and 「이 휴대폰에서 숨기기」
//     hides it on this phone (still hidden after a reload, never asked to close it on the Mac);
//   - 「닫기」 sends one dismiss and the banner is gone.
//   M5-4 (c1–c4): 「지난 대화」 opens on the recent ended conversations of every project (`history.turns.v1`): viewing
//   one takes 3 taps from another tab, resuming 4, and after a resume its 「대화」 opens by itself with the earlier
//   segments above; an older Mac (it refuses the action) keeps the per-project list, shows no error and is asked once;
//   at 320×568 nothing scrolls sideways.
//   Review (w14): the folded label counts every session; whether the phone may close it is the Mac's word (`closable`);
//   a phone without ‘워크룸 대화 기록 보기’ is told how many and which permission, never which sessions; two sessions of one
//   project and AI are told apart by their start time; one row's 「이어 열기」 opens that session's view, and after
//   「N개 이어 열기」 the sessions are listed at once (no view opens by itself).
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no network, no 3001, no Mac.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-workroom-restart.e2e.mjs <dir> [screenshotDir]
//        RESTART_E2E_ENGINES=webkit narrows the engines; RESTART_E2E_SIZES=390x844 narrows the layout matrix.
import { chromium, webkit } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../src/remoteControlRelayContract.ts';
import {
  decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto.ts';

const root = resolve(process.argv[2] || 'dist-portal');
const shots = process.argv[3] || '';
if (shots) mkdirSync(shots, { recursive: true });
const engines = (process.env.RESTART_E2E_ENGINES || 'webkit,chromium').split(',');
const sizes = (process.env.RESTART_E2E_SIZES || '390x844,375x667,926x428,844x390').split(',').map(size => { const [width, height] = size.split('x').map(Number); return { width, height }; });

import {
  APP, BASE_FEATURES, BLOG, CONV, DAY, DOCS, OLD_MAC_REFUSAL, OPS, PAGE, SESS, SHOP, SUPABASE, cid, decoder, encoder, fixtureMac, ids, installProbe, now, openPortal as openFixturePortal, projects, turnsProjects,
} from './fixtures/remote-phone/history.mjs';
const openPortal = (browser, engineName, viewport, fixture) => openFixturePortal(browser, engineName, viewport, fixture, { root, dialogs: 'accept' });

const failures = [], notes = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, timeout) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return true; await sleep(100); } return false; };
const BANNER = '[data-testid="remote-workroom-restart"]';
const sent = (mac, prefix) => mac.state.actions.filter(a => a.action.startsWith(prefix));

for (const engineName of engines) {
  const browser = await (engineName === 'webkit' ? webkit : chromium).launch();
  try {
    for (const viewport of sizes) {
      const where = `${engineName} ${viewport.width}×${viewport.height}`;
      const fail = message => failures.push(`${where}: ${message}`);
      // Without the feature: the reference box of the first running row, and not one restart request.
      const plain = await openPortal(browser, engineName, viewport, { restart: false });
      await sleep(1500);
      await plain.page.evaluate(() => window.scrollTo(0, 0));
      const without = await plain.page.evaluate(() => window.__probe.firstRunningRow());
      if (await plain.page.locator(BANNER).count()) fail('a Mac without workroom-restart-v1 shows the banner');
      if (sent(plain.mac, 'history.restart').length) fail(`a Mac without the feature was asked ${sent(plain.mac, 'history.restart').length} restart requests`);
      if (plain.errors.length) fail(`page errors (no feature): ${plain.errors.join(' | ')}`);
      await plain.context.close();

      const { context, page, errors, foreign, mac } = await openPortal(browser, engineName, viewport, {});
      try {
        const banner = page.locator(BANNER);
        await banner.waitFor({ timeout: 15_000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await sleep(300);
        const withBanner = await page.evaluate(() => window.__probe.firstRunningRow());
        const same = without && withBanner && ['left', 'top', 'width', 'height'].every(k => Math.abs(without[k] - withBanner[k]) <= 0.5);
        if (!same) fail(`the first running row moved with the banner: ${JSON.stringify(without)} → ${JSON.stringify(withBanner)}`);
        notes.push(`${where}: first running row ${Math.round(withBanner?.top)}–${Math.round(withBanner?.bottom)}px, same with and without the banner`);
        const m = await page.evaluate(sel => {
          const toggle = document.querySelector(`${sel} [data-testid="remote-workroom-restart-toggle"]`);
          const r = toggle.getBoundingClientRect(), b = document.querySelector(sel).getBoundingClientRect();
          const rows = [...document.querySelectorAll('.remote-workroom-content .ai-terminal-session-list [role=tab]')].filter(el => window.__probe.shown(el));
          const lastRow = rows.at(-1)?.getBoundingClientRect();
          return { height: r.height, font: parseFloat(getComputedStyle(toggle).fontSize), text: toggle.textContent, bannerTop: b.top, lastRowBottom: lastRow?.bottom ?? 0,
            docWidth: window.__probe.docWidth(), width: innerWidth };
        }, BANNER);
        if (m.height < 43.5) fail(`the folded banner is ${m.height}px tall`);
        if (m.font < 16) fail(`the folded banner's text is ${m.font}px`);
        // Every session it lists (review: it said 2 beside 3 rows); the button says how many open.
        if (!/업데이트 전 작업 세션 3개 · 이어 열기/.test(m.text)) fail(`the folded banner says 「${m.text}」`);
        if (m.bannerTop < m.lastRowBottom - 0.5) fail('the banner sits above a session row');
        if (m.docWidth > viewport.width + 0.5) fail(`the page is ${m.docWidth}px wide on a ${viewport.width}px screen`);
        await banner.getByTestId('remote-workroom-restart-toggle').click();
        await banner.getByTestId('remote-workroom-restart-row').first().waitFor();
        const small = await page.evaluate(sel => window.__probe.small(sel), BANNER);
        if (small.length) fail(`tap targets under 44px in the banner: ${small.join(' · ')}`);
        const wide = await page.evaluate(() => window.__probe.docWidth());
        if (wide > viewport.width + 0.5) fail(`the open banner makes the page ${wide}px wide`);
        const rowFont = await banner.locator('.workroom-restart-row-text strong').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        if (rowFont < 16) fail(`a row's title is ${rowFont}px`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-${viewport.width}x${viewport.height}-restart-open.png`, fullPage: engineName === 'webkit' }).catch(() => {});

        if (viewport.width === 390 && viewport.height === 844) {
          // A double tap on 「2개 이어 열기」 sends nothing and leaves a confirmation that is not under the finger.
          const openAll = banner.getByTestId('remote-workroom-restart-open-all');
          await openAll.scrollIntoViewIfNeeded();
          const box = await openAll.boundingBox();
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          await page.mouse.click(point.x, point.y, { clickCount: 2, delay: 40 });
          await sleep(700);
          if (sent(mac, 'history.resume').length) fail(`a double tap sent ${JSON.stringify(sent(mac, 'history.resume'))}`);
          const confirm = banner.getByTestId('remote-workroom-restart-confirm');
          await confirm.waitFor({ timeout: 3_000 });
          if (!/2개 대화를 다시 엽니다 · 권한 우회 없음/.test(await confirm.innerText())) fail(`the confirmation says 「${await confirm.innerText()}」`);
          const at = await banner.getByTestId('remote-workroom-restart-confirm-open').boundingBox();
          if (point.x >= at.x && point.x <= at.x + at.width && point.y >= at.y && point.y <= at.y + at.height) fail('the confirm button sits under the finger that armed it');
          // 취소 disarms; armed again, a confirm inside the guard is ignored; a deliberate one opens each openable row once,
          // the Hermes row never.
          await banner.getByTestId('remote-workroom-restart-confirm-cancel').click();
          if (await confirm.count()) fail('취소 left the confirmation');
          await openAll.click();
          await confirm.waitFor({ timeout: 3_000 });
          await banner.getByTestId('remote-workroom-restart-confirm-open').evaluate(el => el.click());
          await sleep(100);
          if (sent(mac, 'history.resume').length) fail('a confirm within 500 ms of arming was taken');
          await sleep(600);
          await banner.getByTestId('remote-workroom-restart-confirm-open').click();
          await page.getByTestId('remote-workroom-restart-summary').waitFor({ timeout: 20_000 });
          const executes = sent(mac, 'history.resume.execute');
          if (executes.length !== 2 || new Set(executes.map(e => e.conversationId)).size !== 2) fail(`executes: ${JSON.stringify(executes)}`);
          if (executes.some(e => e.conversationId === CONV.hermes)) fail('the Hermes row was sent');
          if (JSON.stringify(executes.map(e => e.targetId).sort()) !== JSON.stringify([BLOG, SHOP].sort())) fail(`each row did not go through its own project: ${JSON.stringify(executes)}`);
          const summary = await page.getByTestId('remote-workroom-restart-summary').innerText();
          if (!/2개를 다시 열었습니다/.test(summary)) fail(`summary: 「${summary}」`);
          // The sessions it points to are listed at once (review: ~4 s later), and no session view opened by itself.
          const listed = await until(async () => (await page.locator('.remote-workroom-content .ai-terminal-session-list [role=tab]').count()) >= 4, 2_500);
          if (!listed) fail('the reopened sessions were not listed within 2.5 s');
          if (await page.getByTestId('workroom-session-view').count()) fail('a session view opened by itself after 「N개 이어 열기」');
          if (!(await until(async () => !(await banner.getByTestId('remote-workroom-restart-toggle').count()), 10_000))) fail('the offer did not go away after both rows were opened');
          if (shots) await page.screenshot({ path: `${shots}/${engineName}-restart-done.png`, fullPage: engineName === 'webkit' }).catch(() => {});
          // 「대화 기록」 says why in one phrase. It lives in 「더보기」 on a phone's session list since uxp-pb (7f76f338f): the
          // 「지난 대화」 chip opens it (the summary is inside a hidden block until then).
          await page.getByTestId('remote-workroom-past-chip').click();
          await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 15_000 });
          const whys = await page.getByTestId('remote-workroom-history-why').allInnerTexts();
          if (!whys.includes('이 AI는 이어 열기를 지원하지 않음') || !whys.includes('첫 요청 전에 끝나 저장된 대화 없음')) fail(`history reasons: ${JSON.stringify(whys)}`);
          if (!mac.state.actions.some(a => a.action === 'history.list' && a.detail)) fail('the history list did not ask for reasons');
          const rowText = await page.getByTestId('remote-workroom-history-row').first().innerText();
          if (!/앱 재시작으로 끊김/.test(rowText)) fail(`a detached row reads 「${rowText}」`);
        }
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        if (foreign.length) fail(`requests left the page: ${[...new Set(foreign)].join(', ')}`);
        console.log(`${where}: checked`);
      } catch (error) {
        fail(`step failed — ${String(error.message).split('\n')[0]}`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-${viewport.width}x${viewport.height}-failed.png` }).catch(() => {});
      } finally { await context.close(); }
    }

    // Without the resume grant: the sentence, no button that opens, and a hide that holds on this phone only.
    {
      const where = `${engineName} no-grant`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, { grant: false });
      try {
        const banner = page.locator(BANNER);
        await banner.waitFor({ timeout: 15_000 });
        await banner.getByTestId('remote-workroom-restart-toggle').click();
        await banner.getByTestId('remote-workroom-restart-grant').waitFor();
        for (const id of ['remote-workroom-restart-open-all', 'remote-workroom-restart-row-open', 'remote-workroom-restart-dismiss'])
          if (await banner.getByTestId(id).count()) fail(`${id} is shown without the resume grant`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-restart-no-grant.png`, fullPage: engineName === 'webkit' }).catch(() => {});
        await banner.getByTestId('remote-workroom-restart-hide').click();
        await banner.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('「이 휴대폰에서 숨기기」 did not hide it'));
        if (sent(mac, 'history.restart.dismiss').length) fail('hiding on the phone closed it on the Mac');
        await page.reload();
        await page.locator('.remote-workroom-content .ai-terminal-session-list [role=tab]').first().waitFor({ timeout: 20_000 });
        await sleep(2_000);
        if (await page.locator(BANNER).count()) fail('the hidden offer came back after a reload');
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }

    // Review: without ‘워크룸 대화 기록 보기’ the banner is not silent — how many, which permission, and hide on this phone.
    {
      const where = `${engineName} no-read`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, { read: false, grant: false });
      try {
        const banner = page.locator(BANNER);
        await banner.waitFor({ timeout: 15_000 });
        const label = await banner.getByTestId('remote-workroom-restart-toggle').innerText();
        if (!/업데이트 전 작업 세션 3개 · 보기/.test(label)) fail(`the folded banner says 「${label}」`);
        await banner.getByTestId('remote-workroom-restart-toggle').click();
        const sentence = await banner.getByTestId('remote-workroom-restart-read').innerText();
        if (!/워크룸 대화 기록 보기/.test(sentence)) fail(`the read sentence says 「${sentence}」`);
        if (await banner.getByTestId('remote-workroom-restart-row').count()) fail('rows are shown without the read grant');
        for (const id of ['remote-workroom-restart-open-all', 'remote-workroom-restart-dismiss']) if (await banner.getByTestId(id).count()) fail(`${id} is shown`);
        if (!(await banner.getByTestId('remote-workroom-restart-hide').count())) fail('no 「이 휴대폰에서 숨기기」');
        if (/블로그 글 목록|Hermes 채널/.test(await banner.innerText())) fail('a title reached a phone that may not read history');
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-restart-no-read.png`, fullPage: engineName === 'webkit' }).catch(() => {});
        if (sent(mac, 'history.resume').length) fail('something was sent');
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }

    // Review: two sessions of one project and AI are told apart; one row's 「이어 열기」 opens that session's view.
    {
      const where = `${engineName} one-row`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, { twins: true });
      try {
        const banner = page.locator(BANNER);
        await banner.waitFor({ timeout: 15_000 });
        await banner.getByTestId('remote-workroom-restart-toggle').click();
        await banner.getByTestId('remote-workroom-restart-row').first().waitFor();
        const lines = await banner.locator('.workroom-restart-row-text small').allInnerTexts();
        if (new Set(lines).size !== 2 || !lines.every(text => /^\d+월 \d+일 \d\d:\d\d 시작 · 이어 열 수 있음$/.test(text))) fail(`twin rows: ${JSON.stringify(lines)}`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-restart-twins.png`, fullPage: engineName === 'webkit' }).catch(() => {});
        await banner.getByTestId('remote-workroom-restart-row-open').nth(1).click();
        const confirm = banner.getByTestId('remote-workroom-restart-confirm');
        await confirm.waitFor({ timeout: 3_000 });
        if (!/「쇼핑몰 · Codex CLI \(.+ 시작\)」 대화를 다시 엽니다/.test(await confirm.innerText())) fail(`the confirmation says 「${await confirm.innerText()}」`);
        await sleep(600);
        await banner.getByTestId('remote-workroom-restart-confirm-open').click();
        const opened = await until(async () => (await page.getByTestId('workroom-session-view').count()) > 0, 15_000);
        if (!opened) fail('the reopened session did not open its view');
        const executes = sent(mac, 'history.resume.execute');
        if (executes.length !== 1 || executes[0].conversationId !== CONV.shop) fail(`executes: ${JSON.stringify(executes)}`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-restart-one-row-opened.png` }).catch(() => {});
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }

    // M5-4 (c1–c4): 「지난 대화」 opens on the Mac's recent ended conversations across projects. Taps are counted from
    // another tab: 워크룸 탭 → 「지난 대화」 → … The target conversation is in the fourth project, not projects[0].
    const WORKROOM_TAB = 'nav.workspace-navigation button[data-workspace-tab="workroom"]';
    const HOME_TAB = 'nav.workspace-navigation button[data-workspace-tab="home"]';
    const tap = async (locator, taps) => { const name = (await locator.getAttribute('data-testid')) ?? (await locator.getAttribute('data-workspace-tab')) ?? '?'; await locator.click(); taps.push(name); };
    const toPast = async (page, taps) => {
      await page.locator(HOME_TAB).click();
      await sleep(400);
      await tap(page.locator(WORKROOM_TAB), taps);
      await page.locator('.remote-workroom-content .ai-terminal-session-list [role=tab]').first().waitFor({ timeout: 20_000 });
      await tap(page.getByTestId('remote-workroom-past-chip'), taps);
    };
    // c1: view — 3 taps, the first row on screen, two segment dividers and three earlier turns with their answers.
    {
      const where = `${engineName} c1 view`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, { turns: true });
      try {
        const taps = [];
        await toPast(page, taps);
        const row = page.getByTestId('remote-workroom-history-recent-row').first();
        await row.waitFor({ timeout: 15_000 });
        await sleep(900);
        const box = await row.boundingBox();
        if (!box || box.y < 0 || box.y + box.height > 844) fail(`the first recent row is not on screen without scrolling: ${JSON.stringify(box)}`);
        if (!/문서 · 블로그 글 목록 페이지 정리/.test(await row.innerText())) fail(`the first recent row reads 「${await row.innerText()}」`);
        await tap(row.getByTestId('remote-workroom-history-view'), taps);
        const view = page.getByTestId('remote-workroom-history-turns');
        await view.getByTestId('remote-workroom-history-turn').nth(2).waitFor({ timeout: 15_000 });
        const dividers = await view.getByTestId('remote-workroom-history-divider').allInnerTexts();
        if (dividers.length !== 2 || !/^이전 세션 · /.test(dividers[0]) || !/^마지막 세션 · /.test(dividers[1])) fail(`dividers: ${JSON.stringify(dividers)}`);
        const requests = await view.getByTestId('remote-workroom-history-turn-request').allInnerTexts();
        const answers = await view.getByTestId('remote-workroom-history-turn-answer').allInnerTexts();
        if (JSON.stringify(requests) !== JSON.stringify(['목록 페이지 정렬 기준 바꾸기', '페이지당 20개로', '빈 목록 문구 추가'])) fail(`requests: ${JSON.stringify(requests)}`);
        if (answers.length !== 3 || !answers.every(a => /니다/.test(a))) fail(`answers: ${JSON.stringify(answers)}`);
        if (taps.length !== 3) fail(`P1 took ${taps.length} taps: ${taps.join(' → ')}`);
        notes.push(`${where}: P1 (view) ${taps.length} taps: ${taps.join(' → ')}`);
        const reads = mac.state.actions.filter(a => a.action === 'history.turns.v1' && a.conversationId);
        if (reads.length !== 1 || reads[0].targetId !== DOCS) fail(`conversation reads: ${JSON.stringify(reads)}`);
        if (sent(mac, 'history.resume').length) fail('viewing sent a resume request');
        if (await page.getByTestId('remote-workroom-history-turns-error').count()) fail('the view shows an error');
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-past-view.png`, fullPage: engineName === 'webkit' }).catch(() => {});
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); if (shots) await page.screenshot({ path: `${shots}/${engineName}-c1-failed.png` }).catch(() => {}); }
      finally { await context.close(); }
    }
    // c2: resume — 4 taps, then 「대화」 opens by itself: the earlier segments above, the current session's turns below.
    {
      const where = `${engineName} c2 resume`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, { turns: true });
      try {
        const taps = [];
        await toPast(page, taps);
        const row = page.getByTestId('remote-workroom-history-recent-row').first();
        await row.waitFor({ timeout: 15_000 });
        await tap(row.getByTestId('remote-workroom-history-resume'), taps);
        const confirm = row.getByTestId('remote-workroom-history-confirm');
        await confirm.waitFor({ timeout: 3_000 });
        await sleep(600);
        await tap(confirm, taps);
        const conversation = page.getByTestId('workroom-conversation');
        await conversation.waitFor({ timeout: 20_000 });
        const earlier = conversation.getByTestId('workroom-conversation-earlier-segments');
        await earlier.getByTestId('remote-workroom-history-turn').nth(2).waitFor({ timeout: 15_000 });
        await conversation.getByTestId('workroom-conversation-turn').first().waitFor({ timeout: 15_000 });
        const above = await earlier.boundingBox(), below = await conversation.getByTestId('workroom-conversation-list').boundingBox();
        if (!above || !below || above.y + above.height > below.y + 0.5) fail(`the earlier segments are not above the current turns: ${JSON.stringify({ above, below })}`);
        const executes = sent(mac, 'history.resume.execute');
        if (executes.length !== 1 || executes[0].targetId !== DOCS || executes[0].conversationId !== CONV.blog) fail(`executes: ${JSON.stringify(executes)}`);
        const sessionReads = mac.state.actions.filter(a => a.action === 'history.turns.v1' && a.sessionId);
        if (sessionReads.length !== 1 || sessionReads[0].targetId !== DOCS) fail(`earlier-segment reads: ${JSON.stringify(sessionReads)}`);
        if (taps.length !== 4) fail(`P2 took ${taps.length} taps: ${taps.join(' → ')}`);
        notes.push(`${where}: P2 (resume) ${taps.length} taps: ${taps.join(' → ')}`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-past-resumed.png` }).catch(() => {});
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); if (shots) await page.screenshot({ path: `${shots}/${engineName}-c2-failed.png` }).catch(() => {}); }
      finally { await context.close(); }
    }
    // c3: an older Mac refuses the action — the per-project list, no 「기록 보기」, no error, and never asked again.
    {
      const where = `${engineName} c3 older Mac`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, {});
      try {
        await toPast(page, []);
        await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 15_000 });
        for (const id of ['remote-workroom-history-view', 'remote-workroom-history-recent', 'remote-workroom-history-message'])
          if (await page.getByTestId(id).count()) fail(`${id} is shown on an older Mac`);
        await page.locator('[data-testid="remote-workroom-history"] > summary').click();
        await sleep(300);
        await page.getByTestId('remote-workroom-past-chip').click();
        await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 15_000 });
        await sleep(1_000);
        if (sent(mac, 'history.turns.v1').length !== 1) fail(`history.turns.v1 was asked ${sent(mac, 'history.turns.v1').length} times`);
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }
    // c4: 320×568 — no horizontal scroll with the recent list and a conversation open; the panel's select stays 16px.
    {
      const where = `${engineName} c4 320×568`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors } = await openPortal(browser, engineName, { width: 320, height: 568 }, { turns: true });
      try {
        await toPast(page, []);
        const row = page.getByTestId('remote-workroom-history-recent-row').first();
        await row.waitFor({ timeout: 15_000 });
        await row.getByTestId('remote-workroom-history-view').click();
        await page.getByTestId('remote-workroom-history-turn').nth(2).waitFor({ timeout: 15_000 });
        const wide = await page.evaluate(() => window.__probe.docWidth());
        if (wide > 320.5) fail(`the page is ${wide}px wide`);
        const font = await page.getByTestId('remote-workroom-history-project').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        if (font < 16) fail(`the project select is ${font}px`);
        const small = await page.evaluate(() => window.__probe.small('[data-testid="remote-workroom-history-recent"] .ai-terminal-history-list > li >'));
        if (small.filter(item => item.startsWith('button')).length) fail(`buttons under 44px: ${small.join(' · ')}`);
        if (shots) await page.screenshot({ path: `${shots}/${engineName}-past-320.png`, fullPage: engineName === 'webkit' }).catch(() => {});
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }

    // 「닫기」: one dismiss, and it is gone.
    {
      const where = `${engineName} dismiss`;
      const fail = message => failures.push(`${where}: ${message}`);
      const { context, page, errors, mac } = await openPortal(browser, engineName, { width: 390, height: 844 }, {});
      try {
        const banner = page.locator(BANNER);
        await banner.waitFor({ timeout: 15_000 });
        await banner.getByTestId('remote-workroom-restart-toggle').click();
        await banner.getByTestId('remote-workroom-restart-dismiss').click();
        await banner.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => fail('「닫기」 did not close it'));
        if (sent(mac, 'history.restart.dismiss').length !== 1) fail(`dismiss requests: ${sent(mac, 'history.restart.dismiss').length}`);
        if (sent(mac, 'history.resume').length) fail('closing opened something');
        if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
        console.log(`${where}: checked`);
      } catch (error) { fail(`step failed — ${String(error.message).split('\n')[0]}`); }
      finally { await context.close(); }
    }
  } finally { await browser.close(); }
}

for (const note of notes) console.log('  ' + note);
if (failures.length) { console.error(`remote workroom restart FAIL (${failures.length})`); for (const failure of failures) console.error('  - ' + failure); process.exit(1); }
console.log('remote workroom restart PASS');
