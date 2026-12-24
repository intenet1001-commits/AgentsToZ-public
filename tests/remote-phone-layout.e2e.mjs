// Phone layout of the remote portal (production audit 2026-10-16). Drives the real portal bundle with a real E2EE
// fake Mac behind a fake relay, in WebKit and Chromium at 320/390/428 portrait, 926×428 landscape and an iPad in landscape
// (1180×820 — a touch screen whose Workroom panel is wider than 760px), and checks:
//   - no surface makes the page wider than the DEVICE (Chromium's mobile emulation widens innerWidth to fit
//     overflowing content, which would hide exactly this bug, so the device width is the yardstick);
//   - 홈: a recent project with a long unbroken name (snake_case folder) stays inside its card; 「기기 전체 브리핑」 opened keeps
//     its rows inside the card and its controls at 44px;
//   - the QR scanner is the top layer: its buttons are hit where they are drawn and the voice dock cannot be tapped
//     through it;
//   - 원격 작업: every session tab is reachable without a hidden inner scroll box;
//   - tap targets on a phone (≤640px, or a coarse pointer = iPhone landscape, iPad) are at least 44px — the workroom panel,
//     the draft vault, the device tabs, the header VOC button, the pinned prompt chips, the error buttons;
//   - in landscape the terminal fits the screen above the bottom navigation;
//   - the removed 「저장된 Codex 대화」 card is not drawn (phone audit 2026-11-08: the workroom is the one place);
//   - the 프로젝트 tab's device picker stays on screen and never covers the bottom navigation.
// Full-screen session view (w7, 2026-10-16) on a phone or touch screen (≤640px or a coarse pointer):
//   - the 원격 작업 overview lists the sessions as rows and never shows a terminal or a session composer inline;
//   - tapping a row opens the session over the whole viewport (above the portal header, the Mac tabs, the bottom
//     navigation and the voice dock), the terminal takes ≥55% of a portrait screen, the composer is docked at the bottom
//     and stays inside the visual viewport while a (simulated) keyboard shrinks it;
//   - 「←」, the browser back and Escape (outside the composer and the terminal) return to the overview with the session
//     still running and focus back on its row; opening twice adds one history entry, closing pops it, a tab switch
//     replaces it; 「작업 시작」 opens the new session the same way;
//   - offline, the view says so itself (it covers the portal's banner) and stays open;
//   - review fixes (w7 review): its buttons keep touch-action: manipulation; in landscape the terminal is no shorter than the
//     inline card was; input with the keyboard up claims the rows the view has without it and 원본 터미널 keeps the prompt in
//     sight; the @ menu stays inside the view with the keyboard up; Escape in the 「세션 종료」 dialog closes only the dialog;
//     forward after 「←」 reopens the view; and three separate cases — an automatic project-sweep retry keeps the open view,
//     a held input's error leaves the list once a list succeeds, and a 600px desktop window widened and narrowed again
//     closes the next view with one back;
//   - on a desktop browser (1280×900, a fine pointer) nothing changes: the terminal stays inline, no overlay, no history entry.
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no network, no 3001,
// no live Supabase, no Mac.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-phone-layout.e2e.mjs <dir> [screenshotDir]
//        PHONE_LAYOUT_ENGINES=webkit PHONE_LAYOUT_SIZES=320x568,926x428 narrows the matrix (`none` skips it);
//        PHONE_LAYOUT_DESKTOP=0 skips the desktop case; PHONE_LAYOUT_REVIEW=0 skips the review cases and
//        PHONE_LAYOUT_REVIEW=held-input,sweep-retry runs only those.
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
const engines = (process.env.PHONE_LAYOUT_ENGINES || 'webkit,chromium').split(',');
const sizes = (process.env.PHONE_LAYOUT_SIZES || '320x568,390x844,428x926,926x428,1180x820').split(',').filter(size => size !== 'none')
  .map(size => { const [width, height] = size.split('x').map(Number); return { width, height }; });

import {
  BLOG, DAY, DEVICE, FEATURES, LONG, OPS, PAGE, SESS, SUPABASE, UNBROKEN, cid, community, decoder, encoder, fixtureMac, ids, installLayoutProbe, now, openPortal as openFixturePortal, projects, screen, sessions, tables, workroomStatus,
} from './fixtures/remote-phone/layout.mjs';
const openPortal = (browser, engineName, viewport, options = {}) => openFixturePortal(browser, engineName, viewport, { ...options, root, dialogs: 'accept' });

const failures = [], notes = [];
const press = locator => locator.evaluate(el => el.click());
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (check, timeout) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await check()) return true; await sleep(100); } return false; };
const ROWS = '.remote-workroom-content .ai-terminal-session-list [role=tab]';
/** On a phone the pane switches and the frequent prompts sit behind the overview's 「더 보기」 (w11): opens it when closed. */
const openMore = async page => {
  const toggle = page.getByTestId('remote-workroom-more-toggle');
  if (await toggle.count() && await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) === 'false') await press(toggle);
};
/** The 원격 작업 overview with its session rows: ?tab=workroom opens it by itself (w11); older builds needed the pane button. */
const enterWorkroom = async page => {
  try { await page.locator(ROWS).first().waitFor({ timeout: 8_000 }); return; } catch { /* an older build: the pane button */ }
  await openMore(page);
  await press(page.getByRole('button', { name: '대화 세션', exact: true }));
  await page.locator(ROWS).first().waitFor({ timeout: 20_000 });
};
/** The one start control: the 「새 작업」 sheet's (w11), else — an older build — the toolbar's with its request box. */
const openNewTask = async page => {
  const entry = page.getByTestId('workroom-new-task');
  if (await entry.count()) {
    await press(entry);
    const sheet = page.getByTestId('workroom-new-task-sheet');
    await sheet.waitFor({ timeout: 5_000 });
    return { scope: sheet, start: sheet.locator('.ai-terminal-start') };
  }
  const scope = page.locator('.remote-workroom-content');
  return { scope, start: scope.locator('.ai-terminal-toolbar .ai-terminal-start'), legacy: true };
};

for (const engineName of engines) {
  const browser = await (engineName === 'webkit' ? webkit : chromium).launch();
  try {
    for (const viewport of sizes) {
      const W = viewport.width, H = viewport.height;
      const where = `${engineName} ${W}×${H}`;
      const { context, page, errors, foreign, mac } = await openPortal(browser, engineName, viewport);
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
      const phone = W <= 640 || coarse;
      const fail = message => failures.push(`${where}: ${message}`);
      const VIEW = '[data-testid="workroom-session-view"]';
      const view = page.locator(VIEW);
      // WebKit captures the whole page; Chromium the viewport (its full-page capture re-applies device metrics).
      const shot = async step => { if (shots) await page.screenshot({ path: `${shots}/${engineName}-${W}x${H}-${step}.png`, fullPage: engineName === 'webkit' && !(await view.count()) }); };
      // A close-up of one region for a human look (WebKit only — a Chromium element capture drops the touch emulation).
      const region = async (step, selector) => {
        if (!shots || engineName !== 'webkit') return;
        const target = page.locator(selector).last();
        if (await target.count()) await target.screenshot({ path: `${shots}/${engineName}-${W}x${H}-${step}-region.png` }).catch(() => {});
      };
      const pageWidth = async step => {
        const width = await page.evaluate(() => window.__layout.docWidth());
        if (width > W + 0.5) fail(`${step}: the page is ${width}px wide on a ${W}px screen`);
      };
      const targets = async (step, selectors) => {
        if (!phone) return;
        const { small, noted } = await page.evaluate(([list, webkitEngine]) => window.__layout.smallTargets(list, webkitEngine), [selectors, engineName === 'webkit']);
        if (small.length) fail(`${step}: tap targets under 44px: ${small.join(' · ')}`);
        for (const item of noted) if (!notes.includes(`${engineName} ${item}`)) notes.push(`${engineName} ${item}`);
      };
      const step = async (label, run) => {
        try { await run(); }
        catch (error) {
          // The first line names only the kind of wait; the call log's line says which element never came.
          const lines = String(error.message).split('\n');
          const waited = lines.find(line => line.includes('waiting for'))?.replace(/\u001b\[\d+m/g, '').trim();
          fail(`${label}: step failed — ${lines[0]}${waited ? ` (${waited})` : ''}`);
        }
        await shot(label).catch(() => {});
      };

      await step('inbox-first', async () => {
        // ?tab=workroom opens the Workroom panel itself (w11, S4.2): its session rows come without a tap.
        try { await page.locator(ROWS).first().waitFor({ timeout: 15_000 }); }
        catch { fail('inbox-first: ?tab=workroom did not open the Workroom (no session rows without a tap)'); return; }
        if (!phone) return;
        // Inbox first (w11, critique 34): the running sessions come right under the Mac tabs, then one 「새 작업」; everything
        // else is folded behind 「더 보기」. They started 2.3 screens down under ~30 controls.
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(600);
        const m = await page.evaluate(sel => {
          const row = [...document.querySelectorAll(sel)].find(el => window.__layout.shown(el) && el.textContent.includes('실행 중'));
          const r = row?.getBoundingClientRect();
          const navTop = document.querySelector('nav.workspace-navigation')?.getBoundingClientRect().top ?? innerHeight;
          const starts = [...document.querySelectorAll('.remote-workroom-content .ai-terminal-start')].filter(window.__layout.shown).length;
          const entries = [...document.querySelectorAll('[data-testid="workroom-new-task"]')].filter(window.__layout.shown).length;
          const hit = row ? window.__layout.hitsSelf(row) : { ok: false, hit: 'no row' };
          return { top: r ? r.top + scrollY : null, bottom: r ? r.bottom + scrollY : null, navTop, starts, entries, hit };
        }, ROWS);
        notes.push(`${where} inbox-first: first running row ${Math.round(m.top)}–${Math.round(m.bottom)}px (navigation from ${Math.round(m.navTop)}px)`);
        if (W === 390 && H === 844) {
          if (m.top === null || m.bottom > m.navTop) fail(`inbox-first: the first running session row is at ${Math.round(m.top)}–${Math.round(m.bottom)}px, not on the first screen above the navigation (${Math.round(m.navTop)}px)`);
          else if (!m.hit.ok) fail(`inbox-first: the first running session row is covered by ${m.hit.hit}`);
          // T6 (2026-11-30): the session list leads — its first row starts in the top third of the screen.
          if (m.top !== null && m.top >= 300) fail(`inbox-first: the first running session row starts at ${Math.round(m.top)}px (under 300px expected)`);
        }
        // T6: scrolled to the end, nothing in the page lies under the bottom tab bar (the last line used to end under it).
        const under = await page.evaluate(async () => {
          window.scrollTo(0, document.scrollingElement.scrollHeight);
          await new Promise(resolve => setTimeout(resolve, 300));
          const nav = document.querySelector('nav.workspace-navigation')?.getBoundingClientRect();
          if (!nav || nav.top < innerHeight / 2) return [];
          const fixed = el => { for (let n = el; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
          const out = [...document.querySelectorAll('.remote-shell :is(button, a, summary, p, h2, h3, li, label, input, select, textarea)')]
            .filter(el => window.__layout.shown(el) && !fixed(el))
            .filter(el => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > nav.top + 0.5 && r.top < innerHeight; })
            .map(el => window.__layout.name(el));
          window.scrollTo(0, 0);
          return out.slice(0, 5);
        });
        if (under.length) fail(`inbox-first: at the end of the page these lie under the tab bar: ${under.join(', ')}`);
        if (m.starts) fail(`inbox-first: the overview shows ${m.starts} start buttons (the 「새 작업」 sheet holds the only one)`);
        if (m.entries !== 1) fail(`inbox-first: ${m.entries} 「새 작업」 entries in the overview (one expected)`);
        // Coverage (r4 review): this check and the device-row fade below are proven only at phone widths — at 1180x820 the
        // device row fits and no name wraps under its dot, so both pass trivially there on a pre-fix build.
        // r4 phone polish (2026-12-01): a long session name stays on its dot's line and wraps there — it dropped to a line of
        // its own and left the dot alone above it, while the row under it kept dot · owner · name on one line.
        const orphans = await page.evaluate(sel => [...document.querySelectorAll(sel)].filter(window.__layout.shown).flatMap(row => {
          const dot = row.querySelector('.ai-terminal-dot'), label = row.querySelector('.ai-terminal-tab-label');
          if (!dot || !label) return [];
          const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && (!/\S/.test(node.textContent) || node.parentElement.closest('.ai-terminal-sr-only'))) node = walker.nextNode();
          if (!node) return [];
          const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, 1);
          const line = range.getBoundingClientRect(), d = dot.getBoundingClientRect(), centre = (d.top + d.bottom) / 2;
          // A visible owner badge may keep the dot company instead (on a 320pt phone the name goes under a long badge).
          const owner = row.querySelector('.ai-terminal-tab-owner:not(.ai-terminal-sr-only)');
          const beside = [line, owner && window.__layout.shown(owner) ? owner.getBoundingClientRect() : null].filter(Boolean);
          return beside.some(r => centre >= r.top - 1 && centre <= r.bottom + 1) ? [] : [`${label.textContent.slice(0, 24)} (dot ${Math.round(centre)}px, first line ${Math.round(line.top)}–${Math.round(line.bottom)}px)`];
        }), ROWS);
        if (orphans.length) fail(`inbox-first: a session row's dot is not on its name's first line: ${orphans.join(' · ')}`);
        // r4 phone polish: the device tabs are one sideways row; with more tabs past the edge it fades that edge (the second
        // tab was cut mid-word with nothing saying the row scrolls), and scrolled to the end the fade moves to the start.
        const deviceRow = await page.evaluate(async () => {
          const row = document.querySelector('[data-testid="remote-workroom-device-tabs"]');
          if (!row || !window.__layout.shown(row)) return null;
          const overflow = row.scrollWidth > row.clientWidth + 1, first = row.dataset.scrollFade ?? '';
          row.scrollLeft = row.scrollWidth;
          await new Promise(resolve => setTimeout(resolve, 150));
          const last = row.dataset.scrollFade ?? '';
          row.scrollLeft = 0;
          await new Promise(resolve => setTimeout(resolve, 80));
          return { overflow, first, last, mask: getComputedStyle(row).webkitMaskImage || getComputedStyle(row).maskImage || '' };
        });
        if (deviceRow?.overflow && (deviceRow.first !== 'end' || deviceRow.last !== 'start' || !/gradient/.test(deviceRow.mask)))
          fail(`inbox-first: the device tabs scroll without a fade on the hidden edge (${JSON.stringify(deviceRow)})`);
        if (deviceRow && !deviceRow.overflow && deviceRow.first) fail('inbox-first: the device tabs fade although they fit');
        await shot('inbox-first');
      });

      await step('header', async () => {
        if (phone) await openMore(page);
        await page.getByTestId('prompt-guide-pinned-copy').first().waitFor({ timeout: 15_000 });
        await pageWidth('header');
        await targets('header', ['.remote-header', '.workspace-prompt-guides']);
        await region('header', '.workspace-prompt-guides');
        // Pinned chips keep short titles whole and stay tappable (they used to shrink evenly to 「V…」).
        const chips = await page.evaluate(() => [...document.querySelectorAll('[data-testid="prompt-guide-pinned-copy"]')].map(el => {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const r = el.getBoundingClientRect();
          return { title: el.getAttribute('aria-label').replace(/ 프롬프트 복사$/, ''), width: Math.round(r.width), truncated: el.scrollWidth > el.clientWidth + 1, hit: window.__layout.hitsSelf(el) };
        }));
        for (const chip of chips) {
          if (chip.title.length <= 8 && chip.truncated) fail(`header: the pinned chip 「${chip.title}」 is cut to ${chip.width}px`);
          if (!chip.hit.ok) fail(`header: the pinned chip 「${chip.title}」 is covered by ${chip.hit.hit}`);
        }
      });

      await step('alert', async () => {
        // A phone or touch screen keeps its one project list in the 「프로젝트·폴더」 tab (2026-11-24): the connected Mac's
        // live list is drawn there, and 워크룸's 「더 보기」 no longer offers 「프로젝트 관리」.
        if (phone) {
          await openMore(page);
          if (await page.getByRole('button', { name: '프로젝트 관리', exact: true }).count()) fail('더 보기 still offers 「프로젝트 관리」 on a phone');
          await press(page.locator('nav.workspace-navigation [data-workspace-tab="projects"]'));
          await page.getByTestId('remote-project-source-live').waitFor({ timeout: 15_000 });
        } else await press(page.getByRole('button', { name: '프로젝트 관리', exact: true }));
        const card = page.getByTestId('remote-project-card').filter({ hasText: '블로그' });
        await card.waitFor({ timeout: 15_000 });
        await card.getByRole('button', { name: '실행', exact: true }).click();
        await page.locator('.remote-alert').waitFor({ timeout: 15_000 });
        // One error line since uxp-pb (2026-12-01): the VOC actions are behind its 「자세히」.
        await press(page.getByTestId('remote-alert-more'));
        await page.getByTestId('error-voc-compose').first().waitFor();
        await pageWidth('alert');
        await targets('alert', ['.remote-alert']);
        await region('alert', '.remote-alert');
      });

      await step('workroom', async () => {
        // From the 「프로젝트·폴더」 tab's live list back to 워크룸: on a phone that is the tab bar, elsewhere the pane button.
        if (phone) await press(page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]'));
        else await press(page.getByRole('button', { name: '대화 세션', exact: true }));
        await page.locator('.ai-terminal-session-list [role=tab]').nth(1).waitFor({ timeout: 15_000 });
        await page.getByTestId('remote-workroom-device-tab-0123456789abcdef').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(800);
        // uxp-pb (2026-12-01): a status dot in place of 「(연결한 기기)」 — on a 390px phone both device names are whole, not 「…」.
        if (phone && W >= 390) {
          const cut = await page.evaluate(() => {
            const row = document.querySelector('[data-testid="remote-workroom-device-tabs"]'); const box = row.getBoundingClientRect();
            return [...row.querySelectorAll('[data-testid^="remote-workroom-device-tab-"]')].slice(0, 2).filter(tab => {
              const r = tab.getBoundingClientRect(); return tab.scrollWidth > tab.clientWidth + 1 || r.right > box.right + 0.5 || r.left < box.left - 0.5;
            }).map(tab => `${tab.textContent} (${tab.scrollWidth}/${tab.clientWidth})`);
          });
          if (cut.length) fail(`workroom: device tabs not whole at ${W}px: ${cut.join(', ')}`);
          if (await page.getByTestId('remote-workroom-device-tab-local').evaluate(el => /연결한 기기\)/.test(el.textContent))) fail('workroom: 「(연결한 기기)」 is back on the device tab');
        }
        await pageWidth('workroom');
        await targets('workroom', ['.remote-workroom-content']);
        // Every session tab can be seen and tapped without a scroll box inside the page (it was capped at 160px).
        const list = await page.evaluate(() => {
          const el = document.querySelector('.ai-terminal-session-list'); const r = el.getBoundingClientRect();
          const tabs = [...el.querySelectorAll('[role=tab]')].map(tab => ({ name: window.__layout.name(tab), inside: tab.getBoundingClientRect().bottom <= r.bottom + 0.5 }));
          return { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, tabs };
        });
        if (list.scrollHeight > list.clientHeight + 1) fail(`workroom: the session list scrolls inside itself (${list.clientHeight}px shown of ${list.scrollHeight}px)`);
        for (const tab of list.tabs) if (!tab.inside) fail(`workroom: ${tab.name} is cut off by the session list`);
        // 「저장된 Codex 대화」 was removed (phone audit 2026-11-08): the workroom is the one place a session is continued.
        if (await page.locator('[data-testid="remote-codex-conversation-console"]').count()) fail('workroom: the removed 「저장된 Codex 대화」 card is back');
        await region('workroom', '.ai-terminal-session-list');
      });

      const portrait = H > W;
      const firstRow = page.locator(ROWS).first();

      await step('workroom-session-search', async () => {
        if (!phone) return;
        const countBefore = mac.state.inputs.length;
        const trigger = page.getByRole('button', { name: '세션 찾기', exact: true });
        await trigger.click();
        const finder = page.getByRole('dialog', { name: '세션 찾기' });
        await finder.waitFor({ timeout: 5_000 });
        const input = finder.getByRole('combobox', { name: '프로젝트·에이전트·상태 검색' });
        await input.fill('codex');
        await finder.getByRole('option', { name: /codex/i }).first().waitFor({ timeout: 5_000 });
        const font = await input.evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
        if (font < 16) fail(`session-search: search input ${font}px risks iOS zoom`);
        await targets('session-search', ['.ai-terminal-session-finder']);
        await input.fill('ㅎㄷㅍ');
        await finder.getByRole('option', { name: /휴대폰워크룸/ }).waitFor({ timeout: 5_000 });
        await input.fill('없는_세션_검색어');
        await finder.getByText('해당하는 세션이 없습니다.').waitFor({ timeout: 5_000 });
        await input.fill('codex');
        await finder.getByRole('option', { name: /codex/i }).first().click();
        await view.waitFor({ timeout: 10_000 });
        if (mac.state.inputs.length !== countBefore) fail('session-search: opening a session sent terminal input');
        await page.getByTestId('workroom-session-view-back').click();
        await view.waitFor({ state:'hidden', timeout: 5_000 });
      });

      // 「주간 잔여」 is on 홈 only: the folded copy that stood on this tab was the same card for the same Mac (removed 2026-11-24).
      await step('workroom-no-weekly-usage', async () => {
        if (!phone) return;
        if (await page.getByTestId('workroom-usage-toggle').count()) fail('usage: the Workroom tab has its own weekly section again');
        if (await page.locator('.workspace-workroom-usage').count()) fail('usage: the Workroom tab has its own weekly section again');
        if (await page.getByTestId('remote-weekly-usage').count()) fail('usage: a weekly card is mounted on the Workroom tab');
      });

      await step('new-task', async () => {
        if (!phone) return;
        // One 「새 작업」 sheet (w11, S4.5): project, AI, bypass, the first request and exactly ONE start button; hints behind 「?」.
        const entry = page.getByTestId('workroom-new-task');
        if (!(await entry.count())) { fail('new-task: no 「새 작업」 entry in the overview'); return; }
        await press(entry);
        const sheet = page.getByTestId('workroom-new-task-sheet');
        await sheet.waitFor({ timeout: 5_000 });
        await page.waitForTimeout(400);
        const starts = () => page.evaluate(() => [...document.querySelectorAll('.ai-terminal-start')].filter(window.__layout.shown).map(window.__layout.name));
        const hints = () => page.evaluate(() => { const el = document.querySelector('[data-testid="workroom-new-task-sheet"]');
          return { panel: !!el.querySelector('[data-testid="workroom-new-task-hints"]'), text: /IME|바이트|\$ 스킬|로 시작합니다/.test(el.innerText) }; });
        let list = await starts();
        if (list.length !== 1) fail(`new-task: ${list.length} start buttons on screen with the sheet open (${list.join(' · ')}), one expected`);
        let h = await hints();
        if (h.panel || h.text) fail('new-task: hints are shown before 「?」 is tapped');
        // w11 review: the voice dock is under the sheet, so the OPS line says to close the sheet before 「아젠투지 호출」.
        const opsOption = sheet.locator('[data-testid="ai-terminal-project-ops"]');
        if (await opsOption.count()) {
          await sheet.getByLabel('터미널 프로젝트').selectOption(await opsOption.getAttribute('value'));
          // uxp-pa: the OPS note waits behind 「?」 with the other hints.
          if (await sheet.getByTestId('workroom-ops-input-hint').count()) fail('new-task: the OPS note shows before 「?」 is tapped');
          // Review fix: where the task goes stays said in one visible line.
          const opsShort = sheet.getByTestId('workroom-new-task-ops-line');
          if (!(await opsShort.isVisible().catch(() => false)) || !/OPS 워크룸/.test(await opsShort.innerText())) fail('new-task: no visible one-line OPS note with the OPS project chosen');
          await press(sheet.getByTestId('workroom-new-task-help'));
          const opsLine = sheet.getByTestId('workroom-ops-input-hint');
          const text = await opsLine.count() ? await opsLine.innerText() : '';
          if (!text) fail('new-task: no OPS line in the sheet with the OPS project chosen');
          else if (/아젠투지 호출/.test(text) && !/이 창을 닫고/.test(text)) fail(`new-task: the sheet's OPS line points at 「아젠투지 호출」, which the sheet covers: ${text}`);
          await press(sheet.getByTestId('workroom-new-task-help'));
        } else fail('new-task: no OPS project to choose in the sheet');
        for (const label of ['터미널 프로젝트', '터미널 AI', '터미널에 전달할 작업']) if (!(await sheet.getByLabel(label).count())) fail(`new-task: the sheet has no 「${label}」`);
        if (!(await sheet.getByTestId('workroom-launch-options').count())) fail('new-task: the sheet has no bypass chip');
        // The fixture Mac lists no CLI accounts: the account picker is not shown (only with more than one account).
        if (await sheet.getByTestId('cli-account-picker').count()) fail('new-task: the account picker shows without a second account');
        await sheet.getByLabel('터미널에 전달할 작업').fill('새 작업 요청');
        list = await starts();
        if (list.length !== 1) fail(`new-task: with a request typed there are ${list.length} start buttons (${list.join(' · ')})`);
        await pageWidth('new-task');
        await targets('new-task', ['[data-testid="workroom-new-task-sheet"]']);
        // iOS zooms a page when a field under 16px is focused; the sheet is outside .remote-shell and restates the floor.
        const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="workroom-new-task-sheet"] :is(input, select, textarea)')]
          .filter(window.__layout.shown).filter(el => parseFloat(getComputedStyle(el).fontSize) < 16).map(el => `${window.__layout.name(el)} ${getComputedStyle(el).fontSize}`));
        if (small.length) fail(`new-task: fields under 16px (iOS zooms on focus): ${small.join(' · ')}`);
        // The sheet is a layer over the portal: the header, the bottom navigation and the voice dock are under it.
        const covered = await page.evaluate(() => ['.remote-header', 'nav.workspace-navigation', '[data-testid="voice-dock-call"]'].map(sel => {
          const el = [...document.querySelectorAll(sel)].find(window.__layout.shown); if (!el) return null;
          const r = el.getBoundingClientRect(); const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
          const hit = document.elementFromPoint(x, y); return hit?.closest('[data-testid="workroom-new-task-sheet"]') ? null : `${sel} (a tap hits ${window.__layout.name(hit)})`; }).filter(Boolean));
        for (const item of covered) fail(`new-task: the sheet does not cover ${item}`);
        await shot('new-task-open');
        await press(sheet.getByTestId('workroom-new-task-help'));
        h = await hints();
        if (!h.panel) fail('new-task: 「?」 did not show the hints');
        await shot('new-task-help');
        await sheet.getByLabel('터미널에 전달할 작업').fill('');
        await press(sheet.getByTestId('workroom-new-task-close'));
        await sheet.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('new-task: the sheet did not close'));
      });

      await step('new-task-back', async () => {
        if (!phone) return;
        // w11 review: the sheet takes one history entry like the session view — the web portal's back (Safari's edge swipe)
        // closes it and stays on 원격 작업 with the draft kept; 「닫기」 pops the entry.
        const tabNow = () => page.evaluate(() => document.querySelector('main[data-workspace-tab]')?.getAttribute('data-workspace-tab'));
        const { scope: sheet } = await openNewTask(page);
        const field = sheet.getByLabel('터미널에 전달할 작업');
        await field.fill('뒤로 가도 남는 초안');
        if (!(await page.evaluate(() => !!history.state?.workroomNewTask))) fail('new-task-back: opening the sheet took no history entry');
        await page.goBack({ waitUntil: 'commit' });
        try { await sheet.waitFor({ state: 'detached', timeout: 5_000 }); } catch { fail('new-task-back: back did not close the sheet'); }
        await sleep(400);
        if ((await tabNow()) !== 'workroom') fail(`new-task-back: back left 원격 작업 for ${await tabNow()}`);
        const again = (await openNewTask(page)).scope;
        const kept = await again.getByLabel('터미널에 전달할 작업').inputValue();
        if (kept !== '뒤로 가도 남는 초안') fail(`new-task-back: the draft did not survive the back (${JSON.stringify(kept)})`);
        await again.getByLabel('터미널에 전달할 작업').fill('');
        await press(again.getByTestId('workroom-new-task-close'));
        await again.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('new-task-back: 「닫기」 did not close the sheet'));
        await sleep(400);
        if (await page.evaluate(() => !!history.state?.workroomNewTask)) fail('new-task-back: 「닫기」 left the sheet entry current');
        if ((await tabNow()) !== 'workroom') fail(`new-task-back: 「닫기」 left 원격 작업 for ${await tabNow()}`);
      });

      await step('tools-accordion', async () => {
        if (!phone) return;
        // T6 (2026-11-30): one 「도구」 after the session list holds 파일·변경, 업무 스레드, the panes and the prompts — each two taps
        // away (open 도구, tap it); closed, none of them is drawn.
        const toggle = page.getByTestId('remote-workroom-more-toggle');
        if (!(await toggle.count())) { fail('tools-accordion: no 「도구」 on the phone overview'); return; }
        // Named 「더보기」 since uxp-pb (2026-12-01), with 대화 기록, 연결 정보 and 설정 inside too.
        if (!/^더보기/.test(await toggle.innerText())) fail(`tools-accordion: the accordion reads ${JSON.stringify(await toggle.innerText())}, not 「더보기」`);
        const wasOpen = await toggle.getAttribute('aria-expanded') === 'true';
        if (wasOpen) await toggle.click();
        const threads = page.getByTestId('remote-workroom-threads-entry');
        const files = page.locator('#remote-workroom-more-content').getByRole('button', { name: '파일·변경' });
        if (await threads.isVisible()) fail('tools-accordion: 업무 스레드 shows outside a closed 「도구」');
        await toggle.click();
        for (const [label, target] of [['업무 스레드', threads], ['파일·변경', files]]) {
          if (!(await target.count())) { fail(`tools-accordion: ${label} is not inside 「도구」`); continue; }
          await target.first().scrollIntoViewIfNeeded();
          const hit = await target.first().evaluate(el => window.__layout.hitsSelf(el));
          if (!hit.ok) fail(`tools-accordion: ${label} cannot be tapped (a tap hits ${hit.hit})`);
        }
        await toggle.scrollIntoViewIfNeeded();
        if (!wasOpen) await toggle.click();
        await page.evaluate(() => window.scrollTo(0, 0));
      });

      await step('dock-clear', async () => {
        if (!phone) return;
        // Outside the session view the voice dock and the bottom navigation float over the page (critique 35): whatever the
        // page scrolls to the bottom edge (a focus, a scrollIntoView) must land above them, never under them.
        const blocked = await page.evaluate(async () => {
          const out = [];
          const targets = [...document.querySelectorAll('.remote-workroom-content .ai-terminal-session-list [role=tab], [data-testid="workroom-new-task"], [data-testid="remote-workroom-more-toggle"]')].filter(window.__layout.shown);
          for (const el of targets) {
            el.scrollIntoView({ block: 'end' });
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const r = el.getBoundingClientRect();
            for (const fx of [0.1, 0.5, 0.9]) {
              const hit = document.elementFromPoint(r.left + r.width * fx, Math.min(innerHeight - 1, r.top + r.height / 2));
              if (!hit || !(hit === el || el.contains(hit))) { out.push(`${window.__layout.name(el)} @${fx} under ${window.__layout.name(hit)}`); break; }
            }
          }
          window.scrollTo(0, 0);
          return out;
        });
        for (const item of blocked) fail(`dock-clear: ${item}`);
      });
      // Counts this page's own history calls (a browser back is not one of them).
      await page.evaluate(() => {
        const calls = window.__historyCalls = { push: 0, replace: 0, back: 0 };
        const push = history.pushState.bind(history), replace = history.replaceState.bind(history), back = history.back.bind(history);
        history.pushState = (...args) => { calls.push += 1; return push(...args); };
        history.replaceState = (...args) => { calls.replace += 1; return replace(...args); };
        history.back = () => { calls.back += 1; return back(); };
      });
      const historyCalls = () => page.evaluate(() => ({ ...window.__historyCalls, state: history.state }));
      const viewClosed = async (label, timeout = 5_000) => {
        try { await view.waitFor({ state: 'detached', timeout }); return true; }
        catch { fail(`${label}: the session view did not close`); return false; }
      };

      await step('session', async () => {
        if (!phone) return;
        const before = await historyCalls();
        // A real tap: the row is on top and takes it.
        await firstRow.click({ timeout: 10_000 });
        await view.waitFor({ timeout: 10_000 });
        await page.getByTestId('workroom-command-composer').waitFor({ timeout: 15_000 });
        await page.waitForTimeout(800);
        await pageWidth('session');
        await targets('session', [VIEW]);
        const g = await page.evaluate(() => window.__layout.sessionView());
        // r4 phone polish (2026-12-01): under the reading view the xterm screen is hidden — it sits 4px inside the surface with
        // rounded corners, and the row behind it showed as a half-cut line above the text and slivers down its left edge.
        const bleed = await view.evaluate(el => {
          const readable = el.querySelector('[data-testid="workroom-readable-screen"]'), screen = el.querySelector('.ai-terminal-surface > .ai-terminal-screen');
          if (!readable || !screen || !readable.getClientRects().length) return null;
          const cs = getComputedStyle(screen);
          return cs.visibility === 'hidden' || Number(cs.opacity) === 0 ? 'hidden' : `opacity ${cs.opacity}`;
        });
        if (bleed && bleed !== 'hidden') fail(`session: the terminal behind the reading view is still drawn (${bleed}) and shows around its edges`);
        // r4 phone polish: WebKit draws a <select>'s text cut without 「…」 (the title read 「AgentsToZ_byCS ·」). The label over it
        // draws the chosen session's name with an ellipsis; the select's own text is see-through.
        const title = await view.evaluate(el => {
          const select = el.querySelector('[data-testid="workroom-session-switcher"]');
          if (!select) return null;
          const label = select.parentElement.querySelector('.ai-terminal-session-switcher-label > span');
          if (!label) return { missing: true };
          const cs = getComputedStyle(label), s = select.getBoundingClientRect(), r = label.getBoundingClientRect();
          // The project name and the AI after the last 「 · 」 are two spans (2026-12-19): the name takes the ellipsis, the AI stays.
          const tail = label.parentElement.querySelector('.ai-terminal-session-switcher-tail');
          if (tail && (getComputedStyle(tail).flexShrink !== '0' || tail.getBoundingClientRect().width < 1)) return { tailHidden: true };
          return { text: label.parentElement.textContent, option: select.selectedOptions[0]?.textContent ?? '', ellipsis: cs.textOverflow, nowrap: cs.whiteSpace,
            selectColor: getComputedStyle(select).color, inside: r.left >= s.left - 0.5 && r.right <= s.right + 0.5 && r.top >= s.top - 0.5 && r.bottom <= s.bottom + 0.5 };
        });
        if (title?.missing) fail('session: the session switcher has no label of its own (WebKit cuts the select text without 「…」)');
        else if (title?.tailHidden) fail('session: the AI name after the session\'s project is squeezed out of the title');
        else if (title && (title.text !== title.option || title.ellipsis !== 'ellipsis' || title.nowrap !== 'nowrap' || !title.inside || !/rgba\(.*,\s*0\)|transparent/.test(title.selectColor)))
          fail(`session: the session title is not drawn with an ellipsis over the switcher (${JSON.stringify(title)})`);
        // r4 review: in forced colours (Windows High Contrast) the see-through select text becomes a system colour, so the
        // select and the label would both draw the title. There the label steps aside and the select draws its own text.
        if (title && !title.missing && engineName === 'chromium') {
          await page.emulateMedia({ forcedColors: 'active' });
          const forced = await view.evaluate(el => {
            const select = el.querySelector('[data-testid="workroom-session-switcher"]');
            const label = select?.parentElement.querySelector('.ai-terminal-session-switcher-label');
            return select && label ? { label: getComputedStyle(label).display, selectColor: getComputedStyle(select).color } : null;
          });
          await page.emulateMedia({ forcedColors: 'none' });
          if (forced && (forced.label !== 'none' || /rgba\(.*,\s*0\)|transparent/.test(forced.selectColor)))
            fail(`session: in forced colours the session title would draw twice (${JSON.stringify(forced)})`);
        }
        if (Math.abs(g.view.left) > 0.5 || Math.abs(g.view.top) > 0.5 || Math.abs(g.view.width - W) > 0.5 || Math.abs(g.view.height - H) > 0.5)
          fail(`session: the session view spans ${JSON.stringify(g.view)}, not the ${W}×${H} screen`);
        if (g.role !== 'dialog' || g.modal !== 'true') fail(`session: the session view is role=${g.role} aria-modal=${g.modal}`);
        if (!g.focusInside) fail('session: focus did not move into the session view');
        if (!g.title.trim()) fail('session: the session view does not name its session');
        for (const [part, hit] of [['the portal header', g.header], ['the Mac tabs', g.hostTabs], ['the bottom navigation', g.nav], ['the voice dock', g.dock]])
          if (!['covered', 'absent', 'hidden'].includes(hit)) fail(`session: ${part} is not covered (a tap there hits ${hit})`);
        if (g.surface) notes.push(`${where} session: terminal surface ${Math.round(g.surface.height)}px, host ${Math.round(g.screen?.height ?? 0)}px`);
        // T5 (2026-11-30): one header row with the tools behind 「더 보기」, no 32px peek and thinner margins. Re-measured on the
        // integration branch before the change (d4624d036): xterm host 550px at 390×844 and 274px at 320×568 (both engines).
        const hostBefore = { '390x844': 550, '320x568': 274 }[`${W}x${H}`];
        if (hostBefore && g.screen && g.screen.height < hostBefore * 1.2) fail(`session: the terminal host is ${Math.round(g.screen.height)}px, under 120% of the ${hostBefore}px it was before the one-row header`);
        if (!g.surface) fail('session: no terminal in the session view');
        // ≥55% of a portrait phone from 375pt up; the 320pt SE keeps two bar rows and the dock in 568pt, so ≥50% there.
        else if (portrait && g.surface.height < (W >= 375 ? 0.55 : 0.5) * H) fail(`session: the terminal is ${Math.round(g.surface.height)}px of a ${H}px screen (under ${W >= 375 ? 55 : 50}%)`);
        // Landscape: no less than the inline card it replaced (248px of a 428pt iPhone, 400px on an iPad) — w7 review.
        else if (!portrait && g.surface.height < Math.min(Math.round(0.58 * H), 400)) fail(`session: the terminal is ${Math.round(g.surface.height)}px tall in landscape (under ${Math.min(Math.round(0.58 * H), 400)}px)`);
        if (!portrait && H <= 380) {
          const reach = await view.evaluate(el => {
            const scroller = el.querySelector('.ai-terminal-session-view-scroll');
            const surface = scroller?.querySelector(':scope > .ai-terminal-surface');
            const more = scroller?.querySelector('.ai-terminal-session-view-more');
            if (!scroller || !surface || !more) return null;
            const bottom = surface.getBoundingClientRect().bottom, viewportBottom = scroller.getBoundingClientRect().bottom;
            more.scrollIntoView({block:'nearest'});
            const r = more.getBoundingClientRect(), p = scroller.getBoundingClientRect();
            const result = {bottom, viewportBottom, moreVisible:r.top < p.bottom && r.bottom > p.top};
            scroller.scrollTop = 0;
            return result;
          });
          if (!reach || reach.bottom > reach.viewportBottom + 1 || !reach.moreVisible) fail(`session: short landscape terminal or its following controls are clipped (${JSON.stringify(reach)})`);
        }
        // The view is outside .remote-shell: its buttons keep `touch-action: manipulation`, or iOS reads a fast second
        // tap on a key (↓ ↓, Enter Enter) as a double-tap zoom and drops it (w7 review).
        const zoomable = await page.evaluate(sel => [...document.querySelectorAll(`${sel} button`)].filter(window.__layout.shown)
          .filter(el => getComputedStyle(el).touchAction !== 'manipulation').map(el => window.__layout.name(el)), VIEW);
        if (zoomable.length) fail(`session: ${zoomable.length} buttons allow double-tap zoom (touch-action is not manipulation): ${zoomable.slice(0, 5).join(' · ')}`);
        if (!g.composer) fail('session: no composer in the session view');
        else {
          if (g.composer.top < -0.5 || g.composer.bottom > H + 0.5) fail(`session: the composer is off screen (${Math.round(g.composer.top)}–${Math.round(g.composer.bottom)} of ${H})`);
          if (g.surface && g.composer.top < g.surface.bottom - 0.5) fail('session: the composer is not docked below the terminal');
        }
        const after = await historyCalls();
        if (after.push - before.push !== 1) fail(`session: opening pushed ${after.push - before.push} history entries (one expected)`);
        if (!after.state?.workroomSessionView) fail('session: the open view has no history entry of its own');
        if (mac.state.reads === 0) fail('session: the open session view never read the terminal');
        // The composer's IME and @/# notes sit behind one 「?」 (w11, S4.5).
        if (/IME/.test(await view.innerText())) fail('session: the IME hint is shown before 「?」 is tapped');
        const help = view.getByTestId('workroom-command-help');
        if (!(await help.count())) fail('session: no 「?」 for the composer hints');
        else {
          await press(help);
          if (!/IME/.test(await view.innerText())) fail('session: 「?」 did not show the IME hint');
          await press(help);
        }
        await region('session', VIEW);
        // T5 (2026-11-30): the sideways rows end inside the screen and fade the edge that has more past it (the last key was cut
        // in half with nothing saying the row scrolls); scrolled to the end, the fade moves to the start.
        if (phone) {
          const rows = await view.evaluate(async el => {
            const out = [];
            for (const row of el.querySelectorAll('.ai-terminal-keys, .ai-terminal-view-controls')) {
              if (!row.getClientRects().length || row.closest('[hidden]')) continue;
              const r = row.getBoundingClientRect(), overflow = row.scrollWidth > row.clientWidth + 1;
              const first = row.dataset.scrollFade ?? '';
              row.scrollLeft = row.scrollWidth;
              await new Promise(resolve => setTimeout(resolve, 120));
              const last = row.dataset.scrollFade ?? '';
              row.scrollLeft = 0;
              await new Promise(resolve => setTimeout(resolve, 60));
              out.push({ name: row.className, right: r.right, left: r.left, width: innerWidth, overflow, first, last });
            }
            return out;
          });
          for (const row of rows) {
            if (row.right > row.width + 0.5 || row.left < -0.5) fail(`session: ${row.name} runs past the screen (${Math.round(row.left)}–${Math.round(row.right)}px)`);
            if (row.overflow && (row.first !== 'end' || row.last !== 'start')) fail(`session: ${row.name} scrolls without a fade on the hidden edge (${row.first || 'none'} → ${row.last || 'none'})`);
            if (!row.overflow && row.first) fail(`session: ${row.name} fades although it fits`);
          }
        }
      });

      await step('session-tools-reach', async () => {
        if (!phone) return;
        // On the narrowest phone, the action used to squeeze into vertical text and make the toolbar taller than the
        // terminal. The row can scroll, but every action still has to be usable by a real pointer, including its popup.
        const unfinished = view.getByTestId('workroom-unfinished-work');
        const settings = view.getByTestId('workroom-settings');
        const field = view.getByLabel('워크룸 입력');
        if (!(await unfinished.count()) || !(await settings.count())) { fail('session-tools-reach: expected session actions are missing'); return; }
        const submissionsBefore = mac.state.submissions.length;
        // T5 (2026-11-30): the tools sit behind 「더 보기」 in a one-row header — two taps at most, nothing clipped.
        const menuToggle = view.getByTestId('workroom-session-view-more-toggle');
        const menu = view.getByTestId('workroom-session-view-tools');
        try {
          if (await menu.isVisible()) fail('session-tools-reach: the tools menu is open before 「더 보기」 is tapped');
          await menuToggle.click({ timeout: 5_000 });
          await menu.waitFor({ state: 'visible', timeout: 5_000 });
          if (await menuToggle.getAttribute('aria-expanded') !== 'true') fail('session-tools-reach: 「더 보기」 does not say it is open');
          await shot('session-menu');
          // r4 phone polish (2026-12-01): one gap in the menu — the controls row kept the toolbar's 4px, so rows sat 4, 8 and 6px apart.
          const gaps = await menu.evaluate(el => {
            const items = [...el.querySelectorAll(':scope .ai-terminal-view-controls > *, :scope .ai-terminal-session-view-menu-row > *')]
              .filter(n => n.getClientRects().length && getComputedStyle(n).position !== 'absolute').map(n => n.getBoundingClientRect());
            const rows = [];
            for (const r of items.sort((a, b) => a.top - b.top || a.left - b.left)) {
              const row = rows.find(x => Math.abs(x.top - r.top) < 2);
              if (row) row.items.push(r); else rows.push({ top: r.top, items: [r] });
            }
            const out = [];
            for (const row of rows) { row.items.sort((a, b) => a.left - b.left); for (let i = 1; i < row.items.length; i++) out.push(row.items[i].left - row.items[i - 1].right); }
            for (let i = 1; i < rows.length; i++) out.push(Math.min(...rows[i].items.map(r => r.top)) - Math.max(...rows[i - 1].items.map(r => r.bottom)));
            return out.map(v => Math.round(v * 10) / 10);
          });
          if (gaps.length && Math.max(...gaps) - Math.min(...gaps) > 1) fail(`session-tools-reach: the menu's gaps differ (${gaps.join(', ')}px)`);
          const box = await unfinished.evaluate(el => {
            const r = el.getBoundingClientRect(), parent = el.closest('.ai-terminal-session-view-tools').getBoundingClientRect();
            return { left: r.left, right: r.right, parentLeft: parent.left, parentRight: parent.right, width: innerWidth, whiteSpace: getComputedStyle(el).whiteSpace };
          });
          if (box.left < box.parentLeft - 1 || box.right > box.parentRight + 1 || box.right > box.width + 0.5 || box.whiteSpace !== 'nowrap')
            fail(`session-tools-reach: unfinished action is clipped or wraps in the menu (${JSON.stringify(box)})`);
          const clipped = await menu.evaluate(el => [...el.querySelectorAll('button, summary')].filter(b => b.getClientRects().length)
            .filter(b => { const r = b.getBoundingClientRect(); return r.left < -0.5 || r.right > innerWidth + 0.5 || r.height < 43.5; })
            .map(b => (b.getAttribute('aria-label') || b.textContent || '').trim()));
          if (clipped.length) fail(`session-tools-reach: menu actions off screen or under 44px: ${clipped.join(' · ')}`);
          await unfinished.click({ timeout: 5_000 });
          if (!(await field.inputValue()).trim()) fail('session-tools-reach: tapping unfinished work did not prepare a draft');
          if (mac.state.submissions.length !== submissionsBefore) fail('session-tools-reach: preparing a draft sent a request');
          // uxp-pa: a row that acts closes the sheet; 워크룸 설정 is one more tap on 「⋯」 away.
          if (await menu.isVisible()) fail('session-tools-reach: preparing unfinished work left the sheet open');
          await field.fill('');
          await field.blur();
          await menuToggle.click({ timeout: 5_000 });
          await menu.waitFor({ state: 'visible', timeout: 5_000 });
          await settings.locator('summary').scrollIntoViewIfNeeded();
          await settings.locator('summary').click({ timeout: 5_000 });
          const panel = settings.locator('.workroom-settings-body');
          await panel.waitFor({ state: 'visible', timeout: 5_000 });
          const hit = await panel.evaluate(el => window.__layout.hitsSelf(el));
          if (!hit.ok) fail(`session-tools-reach: settings popup is clipped or covered by ${hit.hit}`);
          await settings.locator('summary').click({ timeout: 5_000 });
          if (await settings.evaluate(el => el.open)) fail('session-tools-reach: tapping settings again did not close it');
          if (!(await view.isVisible())) fail('session-tools-reach: closing settings also closed the session');
          // A hardware Escape immediately after opening the popover must close that popover, not the Workroom.
          await settings.locator('summary').click({ timeout: 5_000 });
          await page.keyboard.press('Escape');
          if (!(await view.isVisible())) {
            fail('session-tools-reach: immediate Escape closed the session instead of only settings');
            await firstRow.click({ timeout: 5_000 });
            await view.waitFor({ timeout: 5_000 });
          } else if (await settings.evaluate(el => el.open)) {
            fail('session-tools-reach: immediate Escape left settings open');
            await settings.evaluate(el => { el.open = false; });
          }
          // iOS touch can leave the composer focused while the native summary opens. Dispatch in one turn, before
          // the details toggle's deferred React effect can install its document listener.
          await page.waitForTimeout(50);
          const inputsBefore = mac.state.inputs.length;
          const outsideFocus = await view.evaluate(el => {
            const details = el.querySelector('.workroom-settings'), input = el.querySelector('textarea[aria-label="워크룸 입력"]');
            input.focus();
            details.querySelector('summary').click();
            const wasOpen = details.open, focusStayed = document.activeElement === input;
            const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            input.dispatchEvent(key);
            return { wasOpen, focusStayed, stillOpen: details.open, prevented: key.defaultPrevented };
          });
          await page.waitForTimeout(50);
          if (!outsideFocus.wasOpen || !outsideFocus.focusStayed || outsideFocus.stillOpen || !outsideFocus.prevented || !(await view.isVisible()))
            fail(`session-tools-reach: Escape with composer focus did not close only settings (${JSON.stringify(outsideFocus)})`);
          if (mac.state.inputs.length !== inputsBefore) fail('session-tools-reach: Escape with settings open reached the CLI');
          await settings.evaluate(el => { el.open = false; }).catch(() => {});
          await page.waitForTimeout(50);
          const composing = await view.evaluate(el => {
            const details = el.querySelector('.workroom-settings'), input = el.querySelector('textarea[aria-label="워크룸 입력"]');
            input.focus();
            details.querySelector('summary').click();
            const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
            input.dispatchEvent(key);
            const result = { stillOpen: details.open, prevented: key.defaultPrevented };
            details.open = false;
            return result;
          });
          if (!composing.stillOpen || composing.prevented) fail(`session-tools-reach: composing Escape was intercepted (${JSON.stringify(composing)})`);
          // Escape with nothing else open closes the menu (not the session); the draft is untouched.
          await field.fill('메뉴를 열고 닫아도 남는 초안');
          await view.evaluate(el => el.focus());
          await page.keyboard.press('Escape');
          if (await menu.isVisible()) fail('session-tools-reach: Escape left the tools menu open');
          if (!(await view.isVisible())) fail('session-tools-reach: Escape on the open menu closed the session');
          await menuToggle.click({ timeout: 5_000 });
          await menu.waitFor({ state: 'visible', timeout: 5_000 });
          // A tap outside (on the dimmed terminal, above the bottom sheet) closes it too — the backdrop takes that tap
          // (uxp-pa fix), so it is a tap at the terminal's position rather than on the terminal element itself.
          { const surface = await view.locator('.ai-terminal-surface').boundingBox();
            if (surface) await page.mouse.click(surface.x + 20, surface.y + 12); else fail('session-tools-reach: no terminal surface'); }
          await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => fail('session-tools-reach: a tap outside left the menu open'));
          if ((await field.inputValue()) !== '메뉴를 열고 닫아도 남는 초안') fail('session-tools-reach: opening and closing the menu changed the draft');
          // uxp-pa: the key row is folded by default (the session is not waiting); the sheet's row shows it, it is
          // remembered on this device, and the same row folds it again.
          if (await view.locator('.ai-terminal-keys').count()) fail('session-tools-reach: the key row shows although the session is not waiting');
          await menuToggle.click({ timeout: 5_000 });
          const keysToggle = view.getByTestId('workroom-keys-row-toggle');
          if ((await keysToggle.innerText()).trim() !== '키 줄 보이기') fail(`session-tools-reach: the folded keys row reads ${await keysToggle.innerText()}`);
          const hostBefore = (await view.locator('.ai-terminal-screen').boundingBox())?.height ?? 0;
          await keysToggle.click({ timeout: 5_000 });
          await view.locator('.ai-terminal-keys').waitFor({ timeout: 5_000 }).catch(() => fail('session-tools-reach: 키 줄 보이기 did not show the key row'));
          if (await page.evaluate(() => localStorage.getItem('portmanager-workroom-phone-keys-hidden')) !== '0') fail('session-tools-reach: the shown key row is not remembered');
          await page.waitForTimeout(200);
          const hostShown = (await view.locator('.ai-terminal-screen').boundingBox())?.height ?? 0;
          if (H > W && hostShown > hostBefore - 30) fail(`session-tools-reach: showing the key row took only ${Math.round(hostBefore - hostShown)}px from the terminal`);
          await keysToggle.click({ timeout: 5_000 });
          await view.locator('.ai-terminal-keys').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('session-tools-reach: 키 줄 숨기기 left the key row'));
          if (await page.evaluate(() => localStorage.getItem('portmanager-workroom-phone-keys-hidden')) !== '1') fail('session-tools-reach: the folded key row is not remembered');
          await menuToggle.click({ timeout: 5_000 });
          if ((await field.inputValue()) !== '메뉴를 열고 닫아도 남는 초안') fail('session-tools-reach: folding the keys changed the draft');
          await field.fill('');
          await field.blur();
        } catch (error) {
          fail(`session-tools-reach: action or settings popup was unreachable (${String(error.message).split('\n')[0]})`);
          await settings.evaluate(el => { el.open = false; }).catch(() => {});
          await field.fill('').catch(() => {});
        }
      });

      await step('readable-bottom', async () => {
        if (!phone) return;
        // 읽기 보기 sticks to the bottom (w11, S4.1): within 40px of it new output follows; scrolled up, a 「새 출력 ↓」 pill
        // appears and tapping it scrolls down.
        const pre = view.getByTestId('workroom-readable-screen');
        try { await pre.waitFor({ timeout: 5_000 }); } catch { fail('readable-bottom: no 읽기 보기'); return; }
        await page.waitForFunction(sel => !document.querySelector(sel)?.textContent.includes('불러오는 중'), `${VIEW} [data-testid="workroom-readable-screen"]`, { timeout: 5_000 }).catch(() => {});
        const metrics = () => pre.evaluate(el => ({ top: el.scrollTop, client: el.clientHeight, height: el.scrollHeight, text: el.textContent }));
        // What a person has to see: the last line that actually says something — the prompt, or the newest output — inside
        // the box. The remote screen is a fixed grid, so its text ends with blank rows; scrolling to the raw bottom would
        // show those instead of the prompt, and asserting the implementation's own number would prove nothing about
        // what is visible. This measures the real range of the last non-whitespace character.
        const lastLineInView = () => pre.evaluate(el => {
          const node = el.firstChild, text = node?.textContent ?? '', end = text.search(/\s*$/u);
          if (!node || node.nodeType !== 3 || end <= 0) return { ok: true, why: 'the screen has no text yet' };
          const range = el.ownerDocument.createRange();
          range.setStart(node, end - 1); range.setEnd(node, end);
          const line = range.getBoundingClientRect(), box = el.getBoundingClientRect();
          const tail = text.slice(Math.max(0, end - 24), end).replace(/\s+/gu, ' ').trim();
          return { ok: line.bottom <= box.bottom + 2 && line.top >= box.top - 2, tail,
            line: Math.round(line.top) + '–' + Math.round(line.bottom), box: Math.round(box.top) + '–' + Math.round(box.bottom) };
        });
        const inView = async what => { const v = await lastLineInView(); if (!v.ok) fail(`readable-bottom: ${what} — 「${v.tail}」 sits at ${v.line}, outside the view ${v.box}`); return v.ok; };
        const push = () => { const seq = mac.state.chunks.length + 1; mac.state.chunks.push({ seq, text: Array.from({ length: 4 }, (_, i) => `\r\n  new ${seq}-${i + 1}: 새 출력 ${'라마바사아자 '.repeat(5)}`).join('') + '\r\n\r\n› ' }); };
        const changed = async before => until(async () => (await metrics()).text !== before, 8_000);
        // Enough output to scroll: a bigger font when the screen is roomy (iPad).
        let bigger = 0;
        for (; bigger < 6 && (await metrics()).height <= (await metrics()).client + 60; bigger++) { await press(view.getByTestId('workroom-font-increase')); await page.waitForTimeout(150); }
        let m = await metrics();
        if (m.height <= m.client + 60) { notes.push(`${where} readable-bottom: the screen does not scroll at this size`); return; }
        await inView('읽기 보기 opened without its last line in sight');
        push();
        if (!(await changed(m.text))) { fail('readable-bottom: new output never reached 읽기 보기'); return; }
        await page.waitForTimeout(150);
        m = await metrics();
        await inView('new output arrived while at the bottom, and its last line is not in sight');
        // A person's scroll (a finger first): a scroll the page made by itself — the box shrinking — keeps the bottom (T10).
        await pre.evaluate(el => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
        await page.waitForTimeout(150);
        push();
        if (!(await changed(m.text))) { fail('readable-bottom: the second output never arrived'); return; }
        await page.waitForTimeout(150);
        m = await metrics();
        if (m.top > 4) fail(`readable-bottom: scrolled up, new output moved the view to ${Math.round(m.top)}`);
        const pill = view.getByTestId('workroom-readable-new-output');
        if (!(await pill.count())) fail('readable-bottom: no 「새 출력 ↓」 pill after new output while scrolled up');
        else {
          const hit = await pill.evaluate(el => window.__layout.hitsSelf(el));
          if (!hit.ok) fail(`readable-bottom: the pill is covered by ${hit.hit}`);
          await shot('readable-pill');
          await pill.click({ timeout: 5_000 });
          await page.waitForTimeout(400);
          await inView('tapping 「새 출력 ↓」 did not bring the newest output into sight');
          if (await pill.count()) fail('readable-bottom: the pill stayed after it scrolled down');
        }
        for (let i = 0; i < bigger; i++) await press(view.getByTestId('workroom-font-decrease'));
      });

      await step('readable-words', async () => {
        if (!phone) return;
        // r5 (2026-12-01): prose in 읽기 보기 wraps between words, not inside one. Hangul broke between any two syllables
        // (「가나다 / 라마바사」 at 390px) because the rule allowed CJK breaks everywhere; a word that fits on a line must
        // stay on one line. Only a token wider than the whole line may break (overflow-wrap: anywhere), and the prose
        // never scrolls sideways. Grid and code blocks keep their columns and pan instead — not measured here.
        const pre = view.getByTestId('workroom-readable-screen');
        if (!(await pre.count())) { fail('readable-words: no 읽기 보기'); return; }
        const m = await pre.evaluate(el => {
          if (el.getAttribute('data-layout') === 'grid') return { grid: true };
          const width = el.clientWidth - 24, split = [];
          let words = 0;
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement?.closest('.ai-terminal-readable-block--code')) continue;
            const text = node.textContent || '';
            for (const match of text.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
              const rects = [...range.getClientRects()].filter(r => r.width > 0);
              const tops = new Set(rects.map(r => Math.round(r.top)));
              const span = rects.reduce((sum, r) => sum + r.width, 0);
              words++;
              if (tops.size > 1 && span < width) split.push(match[0]);
            }
          }
          return { grid: false, words, split: split.slice(0, 5), sideways: el.scrollWidth - el.clientWidth };
        });
        if (m.grid) { notes.push(`${where} readable-words: the fixture output is a grid at this size`); return; }
        if (!m.words) fail('readable-words: 읽기 보기 shows no words');
        if (m.split.length) fail(`readable-words: words that fit a line still break inside: ${m.split.map(w => `「${w}」`).join(' ')}`);
        if (m.sideways > 1) fail(`readable-words: prose scrolls sideways by ${m.sideways}px`);
      });

      await step('session-keyboard', async () => {
        if (!phone) return;
        // Playwright has no on-screen keyboard: the visual viewport is shrunk as iOS does when the keyboard opens
        // (offsetTop > 0 is iOS scrolling the layout viewport to keep the focused field in view).
        const composer = page.getByLabel('워크룸 입력');
        // The rows the view's terminal has without a keyboard: the size a phone input should claim (w7 review).
        // While the screen mirrors a wider PTY (data-mirror), the xterm draws the PTY's rows; the phone's own fit is data-fit.
        const restingRows = await page.evaluate(sel => {
          const fit = document.querySelector(`${sel} .ai-terminal-screen[data-mirror]`)?.dataset.fit;
          return fit ? Number(fit.split('x')[1]) : document.querySelector(`${sel} .xterm-rows`)?.children.length ?? 0;
        }, VIEW);
        await composer.focus();
        // An iPhone keyboard with its suggestion bar: ~40% of a portrait screen, ~46% of the 568pt SE, ~half in landscape.
        const keyboard = Math.round(H * (portrait ? (H < 700 ? 0.46 : 0.42) : 0.49));
        for (const offsetTop of [0, 24]) {
          const height = H - keyboard - offsetTop;
          await page.evaluate(([height, top]) => {
            const vv = window.visualViewport;
            Object.defineProperty(vv, 'height', { configurable: true, get: () => height });
            Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => top });
            vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll'));
          }, [height, offsetTop]);
          await page.waitForFunction(([height, top]) => {
            const r = document.querySelector('[data-testid="workroom-session-view"]')?.getBoundingClientRect();
            return !!r && Math.abs(r.height - height) < 1 && Math.abs(r.top - top) < 1;
          }, [height, offsetTop], { timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(200);
          const g = await page.evaluate(() => window.__layout.sessionView());
          const top = offsetTop, bottom = offsetTop + height;
          if (Math.abs(g.view.top - top) > 1 || Math.abs(g.view.bottom - bottom) > 1)
            fail(`session-keyboard: with a ${keyboard}px keyboard the visible area is ${top}–${bottom}, the view spans ${Math.round(g.view.top)}–${Math.round(g.view.bottom)}`);
          if (!g.composer || g.composer.top < top - 0.5 || g.composer.bottom > bottom + 0.5)
            fail(`session-keyboard: the focused composer (${g.composer ? `${Math.round(g.composer.top)}–${Math.round(g.composer.bottom)}` : 'missing'}) is outside the visible ${top}–${bottom}`);
          if (!(await composer.evaluate(el => el === document.activeElement))) fail('session-keyboard: the composer lost focus');
          // Typing @ (always with the keyboard up) opens the project menu above the composer: it stays inside the view and
          // its first candidate can be tapped (in landscape it used to start above the screen — w7 review).
          await composer.fill('@');
          try {
            await page.locator(`${VIEW} [data-testid="workroom-mention-menu"] [role=option]`).first().waitFor({ timeout: 5_000 });
            const m = await page.evaluate(sel => {
              const view = document.querySelector(sel).getBoundingClientRect();
              const menu = document.querySelector(`${sel} [data-testid="workroom-mention-menu"]`).getBoundingClientRect();
              return { top: menu.top, bottom: menu.bottom, viewTop: view.top, first: window.__layout.hitsSelf(document.querySelector(`${sel} [data-testid="workroom-mention-menu"] [role=option]`)) };
            }, VIEW);
            if (m.top < m.viewTop - 0.5) fail(`session-keyboard: with a ${keyboard}px keyboard the @ menu starts at ${Math.round(m.top)}, above the view's top ${Math.round(m.viewTop)}`);
            if (!m.first.ok) fail(`session-keyboard: the first @ candidate cannot be tapped (a tap there hits ${m.first.hit})`);
            await shot(`session-keyboard-menu-${offsetTop}`);
          } catch (error) { fail(`session-keyboard: typing @ did not open the project menu (${String(error.message).split('\n')[0]})`); }
          await composer.fill('');
          await shot(`session-keyboard-${offsetTop}`);
        }
        // Input with the keyboard up claims the view's size WITHOUT the keyboard: a claim taken from the shrunken view left the
        // Mac's CLI at ~12 rows, and the readable view then showed 12 host rows in a full screen (w7 review). The first input of
        // this run (a key) makes the claim.
        const resizes = mac.state.resizes.length;
        // uxp-pa: the key row is folded while the session is not waiting — 「⌨︎ 키」 in the composer shows it.
        await press(view.getByTestId('workroom-keys-compose-toggle'));
        await press(view.locator('.ai-terminal-key').filter({ hasText: /^1$/ }));
        const claimed = await (async () => { for (let i = 0; i < 50; i++) { if (mac.state.resizes.length > resizes) return mac.state.resizes.at(-1); await page.waitForTimeout(100); } return null; })();
        if (!claimed) fail('session-keyboard: input with the keyboard up claimed no size');
        else if (claimed.rows < restingRows) fail(`session-keyboard: input with the keyboard up claimed ${claimed.cols}×${claimed.rows}, fewer rows than the view's ${restingRows} without the keyboard`);
        // 원본 터미널 keeps that size; the rows under the keyboard are clipped from the top, so the prompt stays in sight.
        await press(view.getByTestId('workroom-readable-toggle'));
        await page.waitForTimeout(400);
        const prompt = await page.evaluate(sel => {
          const view = document.querySelector(sel), screen = view.querySelector('.ai-terminal-screen').getBoundingClientRect();
          const row = [...view.querySelectorAll('.xterm-rows > div')].reverse().find(r => r.textContent.includes('›'))?.getBoundingClientRect();
          return row ? { top: row.top, bottom: row.bottom, screenTop: screen.top, screenBottom: screen.bottom } : null;
        }, VIEW);
        if (!prompt) fail('session-keyboard: 원본 터미널 shows no prompt row');
        else if (prompt.top < prompt.screenTop - 1 || prompt.bottom > prompt.screenBottom + 1) fail(`session-keyboard: in 원본 터미널 with the keyboard up the prompt row (${Math.round(prompt.top)}–${Math.round(prompt.bottom)}) is outside the terminal (${Math.round(prompt.screenTop)}–${Math.round(prompt.screenBottom)})`);
        await shot('session-keyboard-original');
        await press(view.getByTestId('workroom-readable-toggle'));
        // 터미널 직접 입력 is a toggle of its own (the only key with aria-pressed). The number keys send a choice and
        // nothing else — they never switch the session into direct input — so turn it on here, check the state the
        // person sees, and turn it back off, because the steps below type in the composer again.
        const rawToggle = view.locator('.ai-terminal-key[aria-pressed]');
        if ((await rawToggle.getAttribute('aria-pressed')) !== 'false') fail('session-keyboard: the number key left 터미널 직접 입력 on');
        await press(rawToggle);
        if ((await rawToggle.getAttribute('aria-pressed')) !== 'true') fail('session-keyboard: 터미널 직접 입력 did not turn on');
        else if (!/직접 입력 끄기/.test((await rawToggle.innerText()).trim())) fail(`session-keyboard: direct input is on but the key still says 「${(await rawToggle.innerText()).trim()}」`);
        await press(rawToggle);
        if ((await rawToggle.getAttribute('aria-pressed')) !== 'false') fail('session-keyboard: 직접 입력 끄기 did not turn direct input off');
        await press(view.getByTestId('workroom-keys-compose-toggle'));
        await page.evaluate(() => { const vv = window.visualViewport; delete vv.height; delete vv.offsetTop; vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll')); });
        await page.waitForFunction(H => Math.abs(document.querySelector('[data-testid="workroom-session-view"]').getBoundingClientRect().height - H) < 1, H, { timeout: 5_000 })
          .catch(() => fail('session-keyboard: the view did not grow back when the keyboard closed'));
        await composer.blur();
      });

      await step('session-offline', async () => {
        if (!phone) return;
        // The view covers the portal's offline banner, so it says it itself; the CLI and the view stay.
        await context.setOffline(true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        try { await page.getByTestId('workroom-session-view-offline').waitFor({ timeout: 5_000 }); }
        catch { fail('session-offline: the session view does not say the phone is offline'); }
        await shot('session-offline-shown');
        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        try { await page.getByTestId('workroom-session-view-offline').waitFor({ state: 'detached', timeout: 5_000 }); }
        catch { fail('session-offline: the offline line stayed after the network came back'); }
        if (!(await view.count())) fail('session-offline: going offline closed the session view');
      });

      await step('draft-vault', async () => {
        const settings = page.getByTestId('workroom-draft-vault-settings');
        if (phone) {
          const menu = view.getByTestId('workroom-session-view-more-toggle');
          if (await menu.getAttribute('aria-expanded') !== 'true') await press(menu);
          await press(view.getByTestId('workroom-sheet-keep'));
        } else {
          await press(settings.locator('summary'));
        }
        const toggle = page.getByTestId('workroom-draft-vault-toggle');
        await toggle.waitFor();
        if (await toggle.isChecked()) fail('draft-vault: opening the settings turned the vault on');
        await targets('draft-vault', ['[data-testid="workroom-draft-queue"]']);
        await region('draft-vault', '[data-testid="workroom-draft-queue"]');
      });

      await step('session-escape', async () => {
        if (!phone) return;
        if (!(await view.count())) { fail('session-escape: the session view is not open'); return; }
        const switcher = view.getByTestId('workroom-session-switcher');
        if (await switcher.count()) {
          await switcher.focus();
          await page.keyboard.press('Escape');
          if (!(await view.count())) { fail('session-escape: Escape in the session select closed the view'); return; }
        }
        // Escape in the 「세션 종료」 dialog (a hardware keyboard) closes that dialog only, not the whole view (w7 review).
        await press(view.getByRole('button', { name: '세션 종료', exact: true }));
        const exitDialog = page.locator('dialog.workroom-exit-dialog[open]');
        try {
          await exitDialog.waitFor({ timeout: 5_000 });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(500);
          if (await exitDialog.count()) fail('session-escape: Escape did not close the 「세션 종료」 dialog');
          if (!(await view.count())) {
            fail('session-escape: Escape in the 「세션 종료」 dialog closed the whole session view');
            await firstRow.click({ timeout: 10_000 }); await view.waitFor({ timeout: 10_000 });
          }
        } catch (error) { fail(`session-escape: the 「세션 종료」 dialog did not open (${String(error.message).split('\n')[0]})`); }
        // Escape while typing goes to the CLI (it stops a running turn) and keeps the view.
        const composer = page.getByLabel('워크룸 입력');
        await composer.focus();
        const inputs = mac.state.inputs.length;
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        if (!(await view.count())) fail('session-escape: Escape in the composer closed the view');
        if (!mac.state.inputs.slice(inputs).includes('\x1b')) fail('session-escape: Escape in the composer did not reach the CLI');
        // Escape anywhere else in the view closes it, and focus goes back to the session's row.
        await view.focus();
        await page.keyboard.press('Escape');
        if (!(await viewClosed('session-escape'))) return;
        // Focus moves on the frame after the view closes.
        await page.waitForFunction(() => window.__layout.overview().rows.some(row => row.focused), null, { timeout: 2_000 }).catch(() => {});
        const o = await page.evaluate(() => window.__layout.overview());
        if (!o.rows.some(row => row.focused)) fail(`session-escape: focus did not return to the session row (focus is on ${o.active})`);
      });

      await step('session-back', async () => {
        if (!phone) return;
        await firstRow.click({ timeout: 10_000 });
        await view.waitFor({ timeout: 10_000 });
        const before = await historyCalls();
        await page.getByTestId('workroom-session-view-back').click({ timeout: 5_000 });
        if (!(await viewClosed('session-back'))) return;
        await page.waitForTimeout(300);
        const o = await page.evaluate(() => ({ ...window.__layout.overview(), state: history.state }));
        const after = await historyCalls();
        if (o.surface || o.xterm || o.composer) fail(`session-back: the overview shows a terminal or a session composer (${JSON.stringify({ surface: o.surface, xterm: o.xterm, composer: o.composer })})`);
        const row = o.rows.find(item => item.id === SESS.long);
        if (!row || !row.text.includes('실행 중')) fail(`session-back: the session is not listed as running (${JSON.stringify(o.rows)})`);
        if (!row?.focused) fail(`session-back: focus did not return to the session row (focus is on ${o.active})`);
        if (after.back - before.back !== 1 || after.push !== before.push) fail(`session-back: 「←」 made ${after.back - before.back} back and ${after.push - before.push} push calls (one back expected)`);
        if (o.state?.workroomSessionView) fail('session-back: the view\'s history entry is still the current one');
        // The overview asks only for the session list: no terminal reads while no session is open.
        const reads = mac.state.reads;
        await page.waitForTimeout(2_500);
        if (mac.state.reads !== reads) fail(`session-back: the overview kept reading the terminal (${mac.state.reads - reads} reads in 2.5s)`);
        await pageWidth('overview');
        await targets('overview', ['.remote-workroom-content']);
        await shot('overview');
      });

      await step('session-forward', async () => {
        if (!phone) return;
        // Forward after 「←」 lands on the view's own entry: the view opens again on it, not a step that shows nothing (w7 review).
        const length = await page.evaluate(() => history.length);
        await page.goForward({ waitUntil: 'commit' }).catch(() => page.evaluate(() => history.forward()));
        try { await view.waitFor({ timeout: 5_000 }); }
        catch { fail('session-forward: forward after 「←」 changed nothing on screen (the view stayed closed on its own entry)'); return; }
        const s = await page.evaluate(() => ({ length: history.length, state: history.state, id: document.querySelector('[data-testid="workroom-session-view"]')?.getAttribute('data-session-id') }));
        if (s.id !== SESS.long) fail(`session-forward: forward opened ${s.id}, not the session that was closed`);
        if (s.length !== length) fail(`session-forward: forward added history entries (${length} → ${s.length})`);
        if (!s.state?.workroomSessionView) fail('session-forward: the reopened view is not on its own entry');
        await page.goBack({ waitUntil: 'commit' }).catch(() => page.evaluate(() => history.back()));
        await viewClosed('session-forward');
      });

      await step('session-history', async () => {
        if (!phone) return;
        await firstRow.click({ timeout: 10_000 });
        await view.waitFor({ timeout: 10_000 });
        const opened = await historyCalls();
        // Opening again (the switcher picks the other running session) adds no entry.
        await page.getByTestId('workroom-session-switcher').selectOption(SESS.ops);
        await page.waitForFunction(id => document.querySelector('[data-testid="workroom-session-view"]')?.getAttribute('data-session-id') === id, SESS.ops, { timeout: 5_000 })
          .catch(() => fail('session-history: the switcher did not open the other session'));
        const switched = await historyCalls();
        if (switched.push !== opened.push) fail(`session-history: switching sessions pushed ${switched.push - opened.push} more history entries`);
        // The browser back (Safari or Chrome on the web portal) closes the view and stays on 원격 작업. The iOS app's
        // WKWebView has no back gesture (allowsBackForwardNavigationGestures = false): there only 「←」 and Escape close it.
        await page.goBack({ waitUntil: 'commit' }).catch(() => page.evaluate(() => history.back()));
        if (!(await viewClosed('session-history'))) return;
        const tab = await page.evaluate(() => document.querySelector('main[data-workspace-tab]')?.getAttribute('data-workspace-tab'));
        if (tab !== 'workroom') fail(`session-history: back from the session view left 원격 작업 (now ${tab})`);
        const o = await page.evaluate(() => window.__layout.overview());
        if (!o.rows.some(row => row.id === SESS.ops && row.text.includes('실행 중'))) fail('session-history: the session is not listed as running after back');
        if (o.surface || o.composer) fail('session-history: the overview shows a terminal after back');
      });

      await step('session-tab-switch', async () => {
        if (!phone) return;
        await firstRow.click({ timeout: 10_000 });
        await view.waitFor({ timeout: 10_000 });
        // A tab change while the view is open (a voice command, a link): the view closes and its entry gives way to the tab.
        await press(page.locator('nav.workspace-navigation [data-workspace-tab="home"]'));
        if (!(await viewClosed('session-tab-switch'))) return;
        const state = await page.evaluate(() => history.state);
        if (state?.workroomSessionView) fail('session-tab-switch: the new tab\'s history entry carries the session view');
        if (state?.workspaceTab !== 'home') fail(`session-tab-switch: the tab is ${state?.workspaceTab}`);
        await page.goBack({ waitUntil: 'commit' }).catch(() => page.evaluate(() => history.back()));
        await page.waitForFunction(() => document.querySelector('main[data-workspace-tab]')?.getAttribute('data-workspace-tab') === 'workroom', null, { timeout: 5_000 })
          .catch(() => fail('session-tab-switch: back from 홈 did not return to 원격 작업'));
        await page.waitForTimeout(300);
        if (await view.count()) fail('session-tab-switch: back from 홈 reopened the session view');
      });

      await step('session-start', async () => {
        if (!phone) return;
        const { start } = await openNewTask(page);
        await start.click({ timeout: 10_000 });
        try { await view.waitFor({ timeout: 10_000 }); } catch { fail('session-start: 「작업 시작」 did not open the new session full screen'); return; }
        const started = mac.state.started.at(-1);
        const shown = await view.getAttribute('data-session-id');
        if (!started || shown !== started.id) fail(`session-start: the view shows ${shown}, not the started session ${started?.id}`);
        await shot('session-start');
        await page.getByTestId('workroom-session-view-back').click({ timeout: 5_000 });
        await viewClosed('session-start');
        // The view took the sheet's entry: back from the new session lands on the list, never on the sheet again.
        await sleep(400);
        if (await page.getByTestId('workroom-new-task-sheet').count()) fail('session-start: closing the new session reopened the 새 작업 sheet');
        if (await page.evaluate(() => !!history.state?.workroomNewTask)) fail('session-start: a 새 작업 entry is current after closing the new session');
      });

      await step('scanner', async () => {
        await page.locator('.workspace-connection-details').evaluate(el => { el.open = true; });
        await press(page.getByTestId('remote-portal-scan-more'));
        await page.locator('.portal-qr-scanner').waitFor({ timeout: 10_000 });
        await page.waitForTimeout(1_200);
        await pageWidth('scanner');
        const hits = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll('.portal-qr-scanner button')) {
            if (!window.__layout.shown(el)) continue;
            el.scrollIntoView({ block: 'nearest' });
            const hit = window.__layout.hitsSelf(el);
            if (!hit.ok) out.push(`${window.__layout.name(el)} is covered by ${hit.hit}`);
          }
          // The dock must not be tappable through the scanner, wherever it is drawn.
          const dock = document.querySelector('[data-testid="voice-dock-call"]');
          if (dock && window.__layout.shown(dock)) {
            const r = dock.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (y > 0 && y < innerHeight) {
              const hit = document.elementFromPoint(x, y);
              if (hit?.closest('.az-voice-dock')) out.push(`the voice dock (${window.__layout.name(hit)}) can be tapped over the scanner`);
            }
          }
          return out;
        });
        for (const message of hits) fail(`scanner: ${message}`);
        await shot('scanner-open');
        await press(page.getByRole('button', { name: 'QR 스캐너 닫기' }));
        await page.locator('.portal-qr-scanner').waitFor({ state: 'detached', timeout: 5_000 });
      });

      await step('home', async () => {
        await press(page.locator('nav.workspace-navigation [data-workspace-tab="home"]'));
        await page.locator('.workspace-recent-project').nth(3).waitFor({ timeout: 10_000 });
        await pageWidth('home');
        const rows = await page.evaluate(W => [...document.querySelectorAll('.workspace-recent-project')].map(row => {
          const r = row.getBoundingClientRect();
          const outside = [...row.children].filter(child => { const c = child.getBoundingClientRect(); return c.right > r.right + 0.5 || c.left < r.left - 0.5; }).map(window.__layout.name);
          return { name: window.__layout.name(row), right: Math.round(r.right), offScreen: r.right > W + 0.5 || r.left < -0.5, outside };
        }), W);
        for (const row of rows) {
          if (row.offScreen) fail(`home: ${row.name} ends at ${row.right}px on a ${W}px screen`);
          if (row.outside.length) fail(`home: ${row.outside.join(', ')} stick out of ${row.name}`);
        }
        // 「에이전트」 (src/RemoteAgentsList.tsx): Workrooms and other apps' agents in one list, grouped 활동 중 / 대기 중.
        // Home's 「기다리는 작업」 (uxp-pb) is built from the agents list once it is read, and sits above the 아젠투지 라이브 card:
        // let it arrive before aiming at the card's buttons, as a finger would after the page settles.
        await page.getByTestId('remote-agents-list').locator('.workspace-agents__row').first().waitFor({ timeout: 15_000 });
        await page.waitForTimeout(300);
        if (phone) await checkLiveWorkNavigation(page, mac, fail);
        const feed=page.getByTestId('remote-agents-list');
        await feed.locator('.workspace-agents__row').first().waitFor({timeout:15_000});
        await targets('home-feed', ['.workspace-agents']);
        const feedText=await feed.innerText();
        if (!/활동 중/.test(feedText) || !/대기 중/.test(feedText) || !/답 필요/.test(feedText)) fail('home-feed: the agents list lost its 활동 중 / 대기 중 groups or the 답 필요 mark');
        if (await feed.locator('.workspace-agents__row[data-kind="external"]').count() !== 2) fail('home-feed: other apps\' agents are missing from the list');
        if (phone) {
          const inputs=mac.state.inputs.length,resizes=mac.state.resizes.length;
          const workroomRow=feed.locator('.workspace-agents__row[data-kind="workroom"]').first();
          const workroomId=(await workroomRow.getAttribute('data-testid')).slice('remote-agent-'.length);
          await feed.getByTestId(`remote-agent-more-${workroomId}`).click();
          await feed.getByTestId(`remote-agent-menu-${workroomId}`).getByRole('button',{name:'화면 미리보기'}).click();
          // The optional text preview is over everything fixed, does not widen the page, and has 44px controls.
          const agentView=page.getByTestId('remote-agent-screen');
          await page.getByTestId('remote-agent-screen-text').waitFor({timeout:10_000});
          const av=await page.evaluate(()=>{const root=document.querySelector('[data-testid="remote-agent-screen"]');const r=root.getBoundingClientRect();
            const buttons=[...root.querySelectorAll('button')].filter(b=>window.__layout.shown(b));
            return {cover:r.top<=0.5&&r.left<=0.5&&r.right>=innerWidth-0.5&&r.bottom>=innerHeight-0.5,wide:document.documentElement.scrollWidth>innerWidth+0.5||root.scrollWidth>root.clientWidth+0.5,
              small:buttons.filter(b=>{const q=b.getBoundingClientRect();return q.width<44||q.height<44;}).map(window.__layout.name),
              blocked:buttons.filter(b=>{const q=b.getBoundingClientRect();const hit=document.elementFromPoint(q.left+q.width/2,q.top+q.height/2);return !hit||!(hit===b||b.contains(hit));}).map(window.__layout.name),
              body:Math.round(root.querySelector('[data-testid="remote-agent-screen-body"]').getBoundingClientRect().height)};});
          if(!av.cover)fail('agent-screen: the view does not cover the screen');
          if(av.wide)fail('agent-screen: the view is wider than the screen');
          if(av.small.length)fail(`agent-screen: under 44px: ${av.small.join(', ')}`);
          if(av.blocked.length)fail(`agent-screen: covered: ${av.blocked.join(', ')}`);
          if(av.body<120)fail(`agent-screen: the text screen is only ${av.body}px tall`);
          notes.push(`agent-screen ${W}px: text screen ${av.body}px`);
          await shot('agent-screen');
          await press(page.getByTestId('remote-agent-screen-open'));
          await agentView.waitFor({state:'detached',timeout:5_000});
          await view.waitFor({timeout:10_000});
          if (mac.state.inputs.length!==inputs || mac.state.resizes.length!==resizes) fail('home-feed: opening a session sent input or resized the PTY');
          await page.getByTestId('workroom-session-view-back').click();
          await view.waitFor({state:'hidden',timeout:5_000});
          await press(page.locator('nav.workspace-navigation [data-workspace-tab="home"]'));
        }
        await region('home', '.workspace-home');
      });

      // 「기기 전체 브리핑」 (src/RemoteFleetCard.tsx) opened: its rows wrap inside the card, nothing widens the page, and every
      // control is at least 44px on a phone. Closed again afterwards (it reads only while open).
      await step('home-fleet', async () => {
        await press(page.getByTestId('remote-fleet-toggle'));
        await page.waitForFunction(() => /실행 중|세션 없음/.test(document.querySelector('[data-testid="remote-fleet-sessions"]')?.textContent ?? ''), null, { timeout: 15_000 });
        // The selected Mac's weekly allowance is Home's own card (shown once, 2026-11-08): only the other Macs' rows carry one.
        await page.waitForFunction(() => !document.querySelector('[data-testid="remote-fleet-row"]:not([data-selected])')
          || /%|업데이트 필요/.test(document.querySelector('[data-testid="remote-fleet-weekly"]')?.textContent ?? ''), null, { timeout: 15_000 });
        await pageWidth('home-fleet');
        await targets('home-fleet', ['.workspace-fleet']);
        const outside = await page.evaluate(W => [...document.querySelectorAll('.workspace-fleet-row')].flatMap(row => {
          const r = row.getBoundingClientRect();
          const out = r.right > W + 0.5 || r.left < -0.5 ? [`${window.__layout.name(row)} ends at ${Math.round(r.right)}px`] : [];
          for (const child of row.querySelectorAll('*')) {
            const c = child.getBoundingClientRect();
            if (c.width > 0 && (c.right > r.right + 0.5 || c.left < r.left - 0.5)) out.push(`${window.__layout.name(child)} sticks out of its row`);
          }
          return out;
        }), W);
        for (const message of outside) fail(`home-fleet: ${message}`);
        await region('home-fleet', '.workspace-fleet');
        await shot('home-fleet-open');
        await press(page.getByTestId('remote-fleet-toggle'));
      });

      await step('projects', async () => {
        await press(page.locator('nav.workspace-navigation [data-workspace-tab="projects"]'));
        // On a phone the tab opens on the connected Mac's live list (2026-11-24); the synced catalog is one tap away.
        if (phone) {
          const saved = page.getByTestId('remote-project-source-saved');
          await saved.waitFor({ timeout: 8_000 });
          await pageWidth('projects (live)');
          await targets('projects (live)', ['[data-testid="remote-project-source"]']);
          const compactCard=page.getByTestId('remote-project-card').first();
          await compactCard.waitFor({timeout:8_000});
          if(await compactCard.getAttribute('data-compact')!=='true')fail('projects (live): phone project cards are not compact');
          const cardStyle=await compactCard.evaluate(card=>{
            const action=card.querySelector('.remote-actions--primary button');
            const sample=document.createElement('span');sample.style.background='var(--accent)';card.append(sample);
            const usesAccent=getComputedStyle(action).backgroundColor===getComputedStyle(sample).backgroundColor;
            sample.remove();
            return {usesAccent,shadow:getComputedStyle(card).boxShadow};
          });
          if(cardStyle.usesAccent||cardStyle.shadow!=='none')fail('projects (live): the project card brings back heavy emphasis');
          await press(saved);
        }
        // The picker is rendered in more than one place (header copies hide by breakpoint); wait for the shown one.
        const pickerShown = () => page.waitForFunction(() => [...document.querySelectorAll('span')]
          .some(el => el.textContent === '어떤 기기의 프로젝트를 볼까요?' && window.__layout.shown(el)), null, { timeout: 8_000 });
        try { await pickerShown(); }
        catch { await press(page.locator('.portal-catalog-toolbar button').filter({ hasText: '기기 선택' }).first()); await pickerShown(); }
        await page.waitForTimeout(500);
        await pageWidth('projects');
        const picker = await page.evaluate(W => {
          const label = [...document.querySelectorAll('span')].find(el => el.textContent === '어떤 기기의 프로젝트를 볼까요?' && window.__layout.shown(el));
          let popover = label; while (popover && !['absolute', 'fixed'].includes(getComputedStyle(popover).position)) popover = popover.parentElement;
          const r = popover.getBoundingClientRect();
          const out = [];
          if (r.left < -0.5 || r.right > W + 0.5) out.push(`the device picker spans ${Math.round(r.left)}–${Math.round(r.right)}px of ${W}px`);
          // The bottom navigation stays on top and tappable while the picker is open.
          for (const button of document.querySelectorAll('nav.workspace-navigation button')) {
            const hit = window.__layout.hitsSelf(button);
            if (!hit.ok) out.push(`the navigation's ${window.__layout.name(button)} is covered by ${hit.hit}`);
          }
          // And the picker's last row can still be reached by scrolling the page.
          const manage = [...popover.querySelectorAll('button')].find(el => el.textContent.trim().startsWith('+ 기기 관리'));
          if (manage) {
            manage.scrollIntoView({ block: 'center' });
            const hit = window.__layout.hitsSelf(manage);
            if (!hit.ok) out.push(`「+ 기기 관리」 cannot be reached (covered by ${hit.hit})`);
            window.scrollTo(0, 0);
          }
          return out;
        }, W);
        for (const message of picker) fail(`projects: ${message}`);
      });

      if (W === 390 && H === 844) await step('compact tab controls', async () => {
        const tab = name => page.locator(`nav.workspace-navigation [data-workspace-tab="${name}"]`).click();
        await tab('home');
        const dock = page.getByTestId('voice-dock');
        await dock.waitFor();
        if (await dock.evaluate(el => getComputedStyle(el).position) === 'fixed') fail('홈: the idle composer still covers the page');

        await tab('bookmarks');
        const search = page.getByRole('textbox', { name: '북마크 검색' });
        const add = page.locator('.portal-bookmark-toolbar').getByRole('button', { name: '북마크 추가', exact: true });
        const settings = page.getByRole('button', { name: '북마크 설정', exact: true });
        await search.waitFor();
        const [searchBox, addBox, settingsBox] = await Promise.all([search.boundingBox(), add.boundingBox(), settings.boundingBox()]);
        if (!searchBox || !addBox || !settingsBox || Math.abs(searchBox.y - addBox.y) > 2 || Math.abs(searchBox.y - settingsBox.y) > 2) {
          fail('북마크: search, add and settings must share one row');
        }

        await tab('records');
        const modes = page.getByRole('group', { name: '기록 종류' });
        const memories = modes.getByRole('button', { name: '장기기억', exact: true });
        await memories.click();
        if (await memories.getAttribute('aria-pressed') !== 'true') fail('기록: 장기기억 did not open');
        await modes.getByRole('button', { name: '내가 한 말', exact: true }).click();
        const recordSearch = page.getByRole('textbox', { name: '발언 검색' });
        await recordSearch.waitFor();
        if (await recordSearch.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) < 16) fail('기록: the search field triggers iOS zoom');

        const picker = page.getByRole('combobox', { name: '발언 프로젝트' });
        const beforePick = mac.state.saidSearches.length;
        await picker.selectOption(BLOG);
        // Picking a project lists its records by itself (2026-12-12); wait for that one read so it is not counted
        // against the session path below, which must not search on its own.
        for (let i = 0; i < 50 && mac.state.saidSearches.length === beforePick; i++) await page.waitForTimeout(100);
        if (mac.state.saidSearches.length !== beforePick + 1) fail('기록: picking a project did not list its records once');
        const openSessionRecords = async () => {
          await tab('workroom');
          await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
          await view.getByTestId('workroom-session-view-more-toggle').click();
          await view.getByRole('button', { name: '이 프로젝트에서 내가 한 말' }).click();
          await view.waitFor({ state: 'hidden' });
          await picker.waitFor();
          await page.waitForFunction(targetId =>
            document.querySelector('select[aria-label="발언 프로젝트"]')?.value === targetId, LONG);
        };
        const previousSearches = mac.state.saidSearches.length;
        await openSessionRecords();
        if (mac.state.saidSearches.length !== previousSearches) fail('기록: opening the tab ran a search by itself');
        await recordSearch.fill('기획');
        await page.getByRole('button', { name: '검색·새로고침' }).click();
        await page.getByText('이 범위에서 찾은 발언이 없습니다.').waitFor();
        const latestSearch = mac.state.saidSearches.at(-1);
        if (latestSearch?.targetId !== LONG || latestSearch.query !== '기획') fail('기록: search used a different project or query');
        await picker.selectOption(OPS);
        await openSessionRecords();
      });

      if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
      if (foreign.length) fail(`requests left the page: ${[...new Set(foreign)].join(', ')}`);
      console.log(`${where}: checked (pointer ${coarse ? 'coarse' : 'fine'})`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

// T4 (2026-11-30): the ⚙ menu never runs off a short screen. Its own box stays inside the visual viewport and every item
// can be brought into view by scrolling the menu itself — never by a scroll the flex-end dock cannot do (content that
// overflows the top of a flex-end column is out of reach). Each item is hit where it is drawn.
async function checkDockMenuInViewport(page, fail) {
  const menu=page.getByTestId('voice-dock-menu');
  await menu.waitFor({timeout:5000});
  const report=await menu.evaluate(element=>{
    const height=window.visualViewport?.height??innerHeight, width=window.visualViewport?.width??innerWidth;
    // On a short landscape touch screen the idle dock sits in the page (remote-control-portal.css): bring the menu into view
    // the way a finger would, then it must fit whole.
    element.scrollIntoView({block:'nearest'});
    const box=element.getBoundingClientRect();
    const items=[...element.querySelectorAll(':scope > button, :scope label select')].map(item=>{
      item.scrollIntoView({block:'nearest'});
      const r=item.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
      const hit=document.elementFromPoint(x,y);
      return {name:(item.getAttribute('data-testid')||item.getAttribute('aria-label')||item.textContent||'').trim().slice(0,30),
        inside:r.top>=-0.5&&r.bottom<=height+0.5&&r.left>=-0.5&&r.right<=width+0.5, hit:!!hit&&(hit===item||item.contains(hit))};
    });
    element.scrollTop=0;
    return {box:{top:box.top,bottom:box.bottom,left:box.left,right:box.right},height,width,items,
      position:getComputedStyle(element.closest('.az-voice-dock')).position};
  });
  if(report.box.top<-0.5||report.box.bottom>report.height+0.5||report.box.right>report.width+0.5)
    fail(`dock menu: its box ${JSON.stringify(report.box)} leaves the ${report.width}×${report.height} viewport`);
  const off=report.items.filter(item=>!item.inside||!item.hit);
  if(off.length)fail(`dock menu: items out of reach: ${JSON.stringify(off)}`);
}

// Home's 「기다리는 작업」 is built from the agents list once that is read, and is drawn above the 아젠투지 라이브 card: its
// arrival moves the card and its open ⚙ menu ~135px. A tap that starts before it and ends after it is pressed on one thing
// and released on another, so nothing is clicked (2026-12-07: live-work-390x844 failed 1 of 9 WebKit runs alone and once
// in a full matrix — pressed on 「작업 맡기기」, released beside it, the menu still open). The review case tapped the moment
// Home was shown; aim only once the agents list is read and the card has stood still, as a finger would.
async function settleHomeDock(page) {
  await page.getByTestId('remote-agents-list').locator('.workspace-agents__row').first().waitFor({timeout:15_000});
  await page.evaluate(()=>{delete window.__homeDockSettle;});
  await page.waitForFunction(()=>{
    const dock=document.querySelector('[data-testid="voice-dock"]');
    if(!dock)return false;
    const at=Math.round(dock.getBoundingClientRect().top+window.scrollY), now=performance.now();
    const seen=window.__homeDockSettle??={at,since:now};
    if(seen.at!==at){seen.at=at;seen.since=now;return false;}
    return now-seen.since>=400;
  },null,{polling:'raf',timeout:10_000});
}

async function checkLiveWorkNavigation(page, mac, fail) {
  const inputsBefore=mac.state.inputs.length;
  const launchesBefore=mac.state.started.length;
  await settleHomeDock(page);
  await page.getByTestId('voice-dock-settings').click();
  await checkDockMenuInViewport(page, fail);
  await page.getByTestId('voice-dock-live-assign').click();
  const tasks=page.getByTestId('community-workspace');
  await tasks.waitFor({timeout:10_000});
  const taskDevice=tasks.getByRole('button',{name:'# 아젠투지1호 MacBook Pro',exact:true});
  if (await taskDevice.getAttribute('aria-pressed')!=='true') fail('live assign: the paired Mac was not selected');
  await tasks.getByText('아직 업무 스레드가 없습니다.').waitFor({timeout:10_000});
  await tasks.getByRole('button',{name:'새 업무',exact:true}).click();
  await tasks.getByTestId('community-team-open').click();
  await tasks.getByTestId('workroom-team-builder').waitFor({timeout:5000});
  if (mac.state.inputs.length!==inputsBefore||mac.state.started.length!==launchesBefore) fail('live assign: opening the task or team composer launched work');
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  // Back on Home the agents list mounts again and 「기다리는 작업」 follows it: the same move under the next tap.
  await settleHomeDock(page);
  await page.getByTestId('voice-dock-live-work').click();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='remote-home-work',null,{timeout:5000});
}

// Review cases (w7 review, 2026-10-16), each at one size in every engine. PHONE_LAYOUT_REVIEW=0 skips them.
const reviewCase = async (name, viewport, options, run) => {
  const only = process.env.PHONE_LAYOUT_REVIEW;
  if (only === '0' || (only && !only.split(',').some(prefix => name.startsWith(prefix)))) return;
  for (const engineName of engines) {
    const browser = await (engineName === 'webkit' ? webkit : chromium).launch();
    const where = `${engineName} ${name}`;
    const fail = message => failures.push(`${where}: ${message}`);
    try {
      const portal = await openPortal(browser, engineName, viewport, options);
      try {
        await enterWorkroom(portal.page);
        const rows = portal.page.locator(ROWS);
        await run({ ...portal, rows, view: portal.page.locator('[data-testid="workroom-session-view"]'), fail });
        if (!options.fixture?.activity && portal.mac.state.ops.includes('activity')) fail('a Mac without terminal-activity-v1 got an activity request');
        if (portal.errors.length) fail(`page errors: ${portal.errors.join(' | ')}`);
        if (portal.foreign.length) fail(`requests left the page: ${[...new Set(portal.foreign)].join(', ')}`);
        console.log(`${where}: checked`);
      } catch (error) {
        fail(`step failed — ${String(error.message).split('\n')[0]}`);
        if (shots) await portal.page.screenshot({ path: `${shots}/${engineName}-${name}-failed.png` }).catch(() => {});
      } finally { await portal.context.close(); }
    } finally { await browser.close(); }
  }
};

// WebKit reports a relay poll that a reload cancels as a page error of the old document ("… due to access control checks"):
// conversation-reading-reload-390x844 failed once on 2026-12-07 with only `…_ack_messages`. Like the submission-receipt case,
// only the fixture's receive and acknowledgement RPCs, only in WebKit and only across this reload are set aside; any other
// error, or one before the reload, still fails the case.
async function reloadAcrossPolls(page, errors, options) {
  const first = errors.length;
  await page.reload(options);
  if (page.context().browser()?.browserType().name() !== 'webkit') return;
  const prefix = `/${SUPABASE}/rest/v1/rpc/portmgr_remote_control_controller_`;
  const cancelled = ['receive_messages', 'ack_messages'].map(op => `${prefix}${op} due to access control checks.`);
  for (let i = errors.length - 1; i >= first; i--) if (cancelled.includes(errors[i])) errors.splice(i, 1);
}


await reviewCase('project-device-disclosure-390x844', {width:390,height:844}, {fixture:{secondSavedDevice:true}}, async ({page,mac,fail})=>{
  const inputs = mac.state.inputs.length, starts = mac.state.started.length;
  await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
  await page.getByTestId('remote-project-source-saved').click();
  const trigger = page.locator('.workspace-catalog .portal-device-picker > button:visible');
  const picker = trigger.locator('xpath=..');
  const popover = picker.locator('.portal-device-picker__popover');
  const first = popover.getByRole('button', { name: /^아젠투지1호 MacBook Pro 프로젝트/ });
  const second = popover.getByRole('button', { name: /^아젠투지2호 Windows 프로젝트/ });
  await trigger.waitFor({timeout:8000});
  if (!await first.isVisible()) await trigger.click();
  await first.waitFor({timeout:8000});
  await second.waitFor({timeout:8000});
  const controlled = await trigger.getAttribute('aria-controls');
  if (await trigger.getAttribute('aria-expanded') !== 'true' || !controlled || controlled !== await popover.getAttribute('id'))
    fail('saved device chooser does not expose its expanded state and popup relationship');
  if (controlled && await page.evaluate(id => [...document.querySelectorAll('[id]')].filter(node => node.id === id).length, controlled) !== 1)
    fail('multiple saved device choosers share the same popup id');
  await first.click();
  await popover.waitFor({state:'hidden'});
  if (!await trigger.evaluate(el=>document.activeElement===el)) fail('selecting a device loses focus instead of returning it to the chooser');
  await trigger.press('Enter');
  await second.waitFor({timeout:5000});
  if (await first.getAttribute('aria-pressed')!=='true' || await second.getAttribute('aria-pressed')!=='false')
    fail('the chooser does not expose the exact selected device');
  await second.focus();
  await second.press('Escape');
  if (await popover.isVisible() || await trigger.getAttribute('aria-expanded')!=='false')
    fail('Escape does not close the saved device chooser');
  if (!await trigger.evaluate(el=>document.activeElement===el)) fail('dismissing the chooser does not restore trigger focus');
  if (mac.state.inputs.length!==inputs || mac.state.started.length!==starts)
    fail('choosing a saved device starts remote work');
});

await reviewCase('phone-call-network-copy-390x844', {width:390,height:844}, {}, async ({context,page,mac,fail})=>{
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const dock = page.getByTestId('voice-dock');
  const status = dock.getByTestId('voice-dock-status');
  const chat = dock.getByTestId('voice-dock-text-start');
  await chat.waitFor();
  const voiceBefore = (mac.state.voiceActions??[]).length;
  const check = async (expected, reason) => {
    await page.waitForFunction(()=>/Mac 연결 끊김|휴대폰 오프라인|휴대폰 네트워크 확인/.test(
      document.querySelector('[data-testid="voice-dock-status"]')?.textContent ?? ''),null,{timeout:8000});
    const shown = (await status.textContent()).trim();
    if (shown!==expected) fail(`the call dock says ‘${shown}’ instead of ‘${expected}’`);
    await chat.click();
    const error = dock.getByTestId('voice-dock-error');
    await error.waitFor();
    const help = (await error.textContent()).trim();
    if (!reason.test(help)) fail(`the call rejection gives the wrong recovery step: ${help}`);
  };
  await context.setOffline(true);
  await check('휴대폰 오프라인', /휴대폰이 오프라인/);
  await context.setOffline(false);
  await page.waitForFunction(()=>!/Mac 연결 끊김|휴대폰 오프라인|휴대폰 네트워크 확인/.test(
    document.querySelector('[data-testid="voice-dock-status"]')?.textContent ?? ''),null,{timeout:8000});
  mac.state.failReceive = true;
  await check('휴대폰 네트워크 확인', /휴대폰에서 릴레이에 연결하지 못해/);
  if ((mac.state.voiceActions??[]).length!==voiceBefore) fail('using the call button during a connection loss sent a voice request');
  mac.state.failReceive = false;
});

await reviewCase('workroom-project-filter-390x844', {width:390,height:844}, {}, async ({page,mac,rows,view,fail})=>{
  const filter=page.getByTestId('workroom-session-project-filter');
  await filter.waitFor({timeout:8_000});
  await rows.first().waitFor();
  const sessionIds=()=>rows.evaluateAll(items=>items.map(item=>item.getAttribute('data-session-id')).sort());
  const expected=async(ids)=>{
    const actual=await sessionIds();
    if(JSON.stringify(actual)!==JSON.stringify([...ids].sort()))fail(`project sessions: ${JSON.stringify(actual)}`);
  };
  const starts=mac.state.started.length, inputs=mac.state.inputs.length;
  if((await filter.boundingBox())?.height<44)fail('the project filter does not have a 44px touch target');
  await expected([SESS.long,SESS.ops]);
  await filter.selectOption(LONG);
  await expected([SESS.long]);
  await filter.selectOption(BLOG);
  await page.getByTestId('workroom-session-project-empty').waitFor();
  await expected([]);
  await page.getByTestId('workroom-overview-more').click();
  await page.getByRole('button',{name:'종료된 세션 보기'}).click();
  await expected([SESS.blog]);
  await filter.selectOption(OPS);
  await expected([SESS.ops]);
  if(await view.isVisible())fail('changing the filter opened a session');
  await rows.first().click();
  await view.waitFor();
  if(await view.getAttribute('data-session-id')!==SESS.ops)fail('the chosen row opened another project');
  await page.goBack();
  await filter.waitFor();
  if(await filter.inputValue()!==OPS)fail('the selected project was lost after returning from its session');
  await filter.selectOption('');
  await expected([SESS.long,SESS.ops,SESS.blog]);
  if(mac.state.started.length!==starts||mac.state.inputs.length!==inputs)fail('the project filter started or wrote to a terminal');
});

await reviewCase('readable-loading-recovery-390x844', {width:390,height:844}, {}, async ({mac,rows,view,fail})=>{
  mac.state.chunks = [];
  let releaseInitial;
  mac.state.readReplyGate = new Promise(resolve => { releaseInitial = resolve; });
  const status = view.getByTestId('workroom-readable-empty-status');
  const screen = view.getByTestId('workroom-readable-screen');
  const retry = view.getByRole('button', {name:'출력 다시 읽기'});
  try {
    await rows.first().click();
    const expectStatus = async text => {
      await status.filter({hasText:text}).waitFor({timeout:12_000})
        .catch(async () => { throw new Error('expected readable status '+text+'; screen showed '+await screen.innerText()); });
    };
    await screen.filter({hasText:'화면을 불러오는 중…'}).waitFor({timeout:10_000});
    await expectStatus('아직 이 세션의 출력을 받지 못했습니다.');
    const counts = () => [mac.state.started.length, mac.state.inputRequests, mac.state.submissions.length, mac.state.resizes.length].join(',');
    const before = counts();
    await retry.click();
    if (mac.state.reads !== 1) fail('an in-flight read was duplicated');
    mac.state.readReplyGate = null;
    releaseInitial();
    await expectStatus('이 세션에 표시할 출력이 아직 없습니다.');
    const priorReads = mac.state.reads;
    mac.state.chunks = [{seq:1, text:'회복 뒤 원래 세션의 출력\r\n'}];
    await retry.click();
    // The current session's screen also contains its reading-scope note.
    await screen.filter({hasText:'회복 뒤 원래 세션의 출력'}).waitFor({timeout:10_000})
      .catch(() => { throw new Error('the recovered output did not appear in this session'); });
    if (await status.count() || await retry.count()) fail('empty-output controls remained after readable output arrived');
    if (mac.state.reads <= priorReads) fail('the output was not read again');
    if (counts() !== before) fail('looking for output wrote to the session or changed its dimensions');
  } finally {
    mac.state.readReplyGate = null;
    releaseInitial();
  }
});

await reviewCase('reading-position-390x844', {width:390,height:844}, {}, async ({page,mac,view,fail})=>{
  const lines=marker=>Array.from({length:22},(_,i)=>`${marker} ${i+1} · ${'읽고 있는 작업의 긴 결과 '.repeat(2)}`);
  const screen=marker=>[0,11].map((start,index)=>({seq:index+1,text:lines(marker).slice(start,start+11).join('\r\n')+'\r\n'}));
  mac.state.chunksBySession=new Map([
    [SESS.long,screen('FIRST_SESSION')],
    [SESS.ops,screen('SECOND_SESSION')],
  ]);
  mac.state.lastReply={text:lines('LAST_REPLY').join('\n\n'),truncated:false,completedAt:new Date().toISOString(),current:true};
  const viewFor=id=>page.locator(`${ROWS}[data-session-id="${id}"]`);
  const pre=view.getByTestId('workroom-readable-screen');
  const recordedType=()=>pre.getAttribute('data-showing');
  const top=()=>pre.evaluate(el=>el.scrollTop);
  const waitTop=value=>until(async()=>Math.abs(await top()-value)<=2,2500);
  const waitTail=()=>until(async()=>(await top())>200,2500);
  const move=async(value)=>{
    await pre.evaluate((el,scrollTop)=>{
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      el.scrollTop=scrollTop;
      el.dispatchEvent(new Event('scroll'));
    },value);
    return waitTop(value);
  };
  const waitText=async(id,marker)=>{
    const found=await until(async()=>(await view.getAttribute('data-session-id'))===id&&(await pre.textContent())?.includes(marker),8000);
    if(!found)throw Error(`waiting for ${marker}, current session ${await view.getAttribute('data-session-id')}, reads ${mac.state.reads}, output ${(await pre.textContent())?.slice(0,100)}, error ${await view.getByTestId('workroom-session-view-error').textContent({timeout:300}).catch(()=>'none')}`);
  };
  const switchTo=id=>view.getByTestId('workroom-session-switcher').selectOption(id);
  const inputs=mac.state.inputRequests,submissions=mac.state.submissions.length;
  await viewFor(SESS.long).click();
  await view.waitFor();
  await view.getByTestId('workroom-readable-scope-all').click();
  await waitText(SESS.long,'FIRST_SESSION 22');
  for(let i=0;i<5&&!(await waitTail());i++)await press(view.getByTestId('workroom-font-increase'));
  if(!(await move(73))){fail('the first session did not scroll to the chosen position');return;}
  await switchTo(SESS.ops);
  await waitText(SESS.ops,'SECOND_SESSION 22');
  if(!(await waitTail())){fail('an untouched second session did not start at its own tail');return;}
  if(!(await move(128))){fail('the second session did not scroll to the chosen position');return;}
  await switchTo(SESS.long);
  await waitText(SESS.long,'FIRST_SESSION 22');
  if(!(await waitTop(73))){fail(`the first session lost its reading position after switching: ${await top()}`);return;}
  await view.getByTestId('workroom-readable-scope-last').click();
  if(!(await until(async()=>await recordedType()==='last-reply'&&(await pre.getAttribute('data-source'))==='structured',8000))||
     !(await waitTail())||!(await move(96))){fail('the separate last-reply scope did not start at the tail or scroll');return;}
  await view.getByTestId('workroom-readable-scope-all').click();
  if(!(await waitTop(73))){fail('the whole output did not resume separately from the last reply');return;}
  await view.getByTestId('workroom-readable-toggle').click();
  await view.getByTestId('workroom-readable-toggle').click();
  if(!(await waitTop(73))){fail('the raw terminal toggle lost the restored reading position');return;}
  await view.getByTestId('workroom-readable-scope-last').click();
  if(!(await waitTop(96))){fail('the last reply did not retain its own position');return;}
  await view.getByTestId('workroom-readable-scope-all').click();
  await switchTo(SESS.ops);
  await waitText(SESS.ops,'SECOND_SESSION 22');
  if(!(await waitTop(128)))fail('the second session did not keep its own position');
  if(mac.state.inputRequests!==inputs||mac.state.submissions.length!==submissions)fail('scrolling or switching sent a request to the AI');
});

await reviewCase('reading-position-host-remount-390x844',{width:390,height:844},{fixture:{secondReadingHost:true}},
  async({page,mac,secondMac,view,fail})=>{
  const sessionId=SESS.long;
  for(const [host,marker] of [[mac,'HOST_ONE'],[secondMac,'HOST_TWO']]){
    host.state.chunksBySession=new Map([[sessionId,[0,11].map((start,index)=>({
      seq:index+1,text:Array.from({length:11},(_,i)=>`${marker} ${start+i+1} · ${'기기마다 다른 작업 결과 '.repeat(2)}\r\n`).join(''),
    }))]]);
  }
  const pre=view.getByTestId('workroom-readable-screen');
  const top=()=>pre.evaluate(el=>el.scrollTop);
  const at=value=>until(async()=>Math.abs(await top()-value)<=2,2500);
  const scroll=async(value)=>{
    await pre.evaluate((el,position)=>{
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      el.scrollTop=position;
      el.dispatchEvent(new Event('scroll'));
    },value);
    return at(value);
  };
  const open=async marker=>{
    await page.locator(`${ROWS}[data-session-id="${sessionId}"]`).click();
    await view.getByTestId('workroom-readable-scope-all').click();
    if(!(await until(async()=>(await pre.textContent())?.includes(marker+' 22'),9000)))throw Error(`no output from ${marker}`);
  };
  const choose=async host=>{
    await view.getByTestId('workroom-session-view-back').click();
    const device=page.getByTestId(`remote-host-tab-${host.ids.host}`);
    await device.click();
    if(!(await until(async()=>await device.getAttribute('aria-pressed')==='true',8000)))throw Error('the requested host was not selected');
  };
  await open('HOST_ONE');
  for(let i=0;i<5&&(await top())<180;i++)await press(view.getByTestId('workroom-font-increase'));
  if(!(await scroll(72))){fail('the first Mac did not scroll');return;}
  await choose(secondMac);
  await open('HOST_TWO');
  if(!(await until(async()=>(await top())>160,2500))){fail('the other Mac inherited the first Mac’s position for the same exact session ID');return;}
  if(!(await scroll(113))){fail('the second Mac did not scroll');return;}
  await choose(mac);
  await open('HOST_ONE');
  if(!(await at(72)))fail('returning to the first Mac lost its position across the keyed panel mount');
  await choose(secondMac);
  await open('HOST_TWO');
  if(!(await at(113)))fail('the second Mac did not retain its own position across the keyed panel mount');
  if([mac,secondMac].some(host=>host.state.inputRequests||host.state.submissions.length))fail('host switching sent input to a session');
});

// terminal-activity-v1 (2026-11-30): the overview orders rows by who needs the person, a 「응답 필요」 row opens on the answer
// keys with no resize before input, a key chip sends one key, a refused key is not resent, and opening a finished session
// acknowledges it on this phone only (never a `seen` to the Mac). A Mac without the feature gets no activity request
// (every other case here uses that Mac).
// The Mac's states are there before the page loads. Set inside the case they raced the overview's first look, taken as soon
// as the list answers: a look that came first read nothing, the next is 30 s away (nothing hot), and the wait below passed
// anyway because an empty snapshot orders the newer session (OPS) first — in either engine and either size.
const activitySnapshot = since => [{sessionId:SESS.ops,state:'needs-answer',since,exact:true},{sessionId:SESS.long,state:'turn-finished',since,exact:true}];
for (const size of [{width:390,height:844},{width:926,height:428}]) await reviewCase(`activity-${size.width}x${size.height}`, size, {fixture:{activity:activitySnapshot(Date.now() - 60_000)}}, async ({page,mac,rows,view,fail}) => {
  await page.waitForFunction(id => document.querySelector('.remote-workroom-content .ai-terminal-session-list [role=tab]')?.getAttribute('data-session-id') === id, SESS.ops, {timeout: 15_000});
  if (!/응답 필요/.test(await rows.first().innerText())) fail('the first row does not say 응답 필요');
  const finishedRow = page.locator(`${ROWS}[data-session-id="${SESS.long}"]`);
  if (!/완료/.test(await finishedRow.innerText())) fail('a finished row does not say 완료');
  const name = await rows.first().evaluate(el => el.textContent);
  if (!/응답 필요/.test(name ?? '')) fail('the row\'s accessible text has no state');
  if (!await page.getByTestId('workroom-attention-jump').isVisible()) fail('no 응답 필요 jump on the overview');
  const resizesBefore = mac.state.resizes.length;
  await rows.first().click();
  await view.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('ai-terminal-key') && !!document.activeElement.closest('[data-testid="workroom-session-view"]'), null, {timeout: 8_000})
    .catch(() => fail('a 응답 필요 row did not land on the answer keys'));
  if (await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA')) fail('the composer took focus (the keyboard would come up)');
  if (mac.state.resizes.length !== resizesBefore) fail('opening the session resized the PTY before any input');
  const before = mac.state.inputRequests;
  await view.locator('.ai-terminal-keys').getByRole('button', {name: 'Esc · 중단', exact: true}).click();
  for (let i = 0; i < 40 && mac.state.inputRequests === before; i++) await page.waitForTimeout(100);
  if (mac.state.inputRequests - before !== 1 || mac.state.inputs.at(-1) !== '\x1b') fail(`a key chip sent ${mac.state.inputRequests - before} requests`);
  mac.state.failInput = '이 테스트 Mac이 키 입력을 거절했습니다.';
  const refused = mac.state.inputRequests;
  await view.locator('.ai-terminal-keys').getByRole('button', {name: 'Enter', exact: true}).click();
  await view.getByText(/키 입력을 거절했습니다/).first().waitFor({timeout: 8_000}).catch(() => fail('a refused key left no message'));
  await page.waitForTimeout(3_000);
  if (mac.state.inputRequests - refused !== 1) fail(`a refused key was sent ${mac.state.inputRequests - refused} times (no automatic resend)`);
  mac.state.failInput = '';
  // Review fix 2026-11-30: a row opened from 「응답 필요」 still folds from the menu (the aimed answer used to force the row for as
  // long as the panel lived), the fold is remembered, and reopening the row while the question is still up brings it back.
  const menuToggle = page.getByTestId('workroom-session-view-more-toggle');
  const keysToggle = view.getByTestId('workroom-keys-row-toggle');
  await menuToggle.click();
  if ((await keysToggle.innerText()).trim() !== '키 줄 숨기기') fail(`the keys toggle reads ${await keysToggle.innerText()} while the row is shown`);
  await keysToggle.click();
  await view.locator('.ai-terminal-keys').waitFor({state: 'detached', timeout: 5_000}).catch(() => fail('키 줄 숨기기 left the answer keys of a 응답 필요 session'));
  if (await page.evaluate(() => localStorage.getItem('portmanager-workroom-phone-keys-hidden')) !== '1') fail('folding the answer keys was not remembered');
  if ((await keysToggle.innerText()).trim() !== '키 줄 보이기') fail('the folded keys toggle does not offer 키 줄 보이기');
  await menuToggle.click();
  await page.getByTestId('workroom-session-view-back').click();
  await view.waitFor({state: 'detached'});
  await rows.first().click(); await view.waitFor();
  await view.locator('.ai-terminal-keys').waitFor({timeout: 8_000}).catch(() => fail('reopening a 응답 필요 row did not bring the folded keys back'));
  await page.getByTestId('workroom-session-view-back').click();
  await view.waitFor({state: 'detached'});
  // The finished session opened here reads 대기 on this phone; the Mac is never told.
  await finishedRow.click(); await view.waitFor();
  await page.getByTestId('workroom-session-view-back').click(); await view.waitFor({state: 'detached'});
  await page.waitForFunction(id => /대기/.test(document.querySelector(`.remote-workroom-content .ai-terminal-session-list [role=tab][data-session-id="${id}"]`)?.textContent ?? ''), SESS.long, {timeout: 10_000})
    .catch(() => fail('an acknowledged finished row still says 완료'));
  if (mac.state.ops.includes('seen')) fail('the phone sent seen to the Mac');
  if (!mac.state.activityReads) fail('no activity snapshot was read');
});

// Review 2026-11-30: the home feed and the Workroom overview (mounted, hidden, after its first visit) share one
// acknowledgment, and a 「응답 필요」 row of the home feed lands on the answer keys as the overview's does.
const feedSince = Date.now() - 60_000;
await reviewCase('activity-feed-390x844', {width:390,height:844}, {fixture:{activity:activitySnapshot(feedSince),agentsList:false}}, async ({page,mac,view,fail}) => {
  let since = feedSince;
  const overviewSays = (id, text) => page.waitForFunction(([id, text]) => new RegExp(text).test(document.querySelector(`.remote-workroom-content .ai-terminal-session-list [role=tab][data-session-id="${id}"]`)?.textContent ?? ''), [id, text], {timeout: 15_000});
  const feedSays = (id, text) => page.waitForFunction(([id, text]) => new RegExp(text).test(document.querySelector(`[data-testid="remote-workroom-feed"] [data-session-id="${id}"]`)?.textContent ?? ''), [id, text], {timeout: 15_000});
  const home = () => page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const workroom = () => page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
  const feedRow = id => page.locator(`[data-testid="remote-workroom-feed"] .workspace-workroom-feed__row[data-session-id="${id}"]`);
  const back = async () => { await page.getByTestId('workroom-session-view-back').click(); await view.waitFor({state: 'detached'}); };
  // The overview has read 완료 (it stays mounted, hidden, from here on).
  await overviewSays(SESS.long, '완료').catch(() => fail('the overview never said 완료'));
  await home();
  await feedSays(SESS.long, '완료').catch(() => fail('the home feed never said 완료'));
  // Acknowledged from the feed: the mounted overview follows (it used to keep 완료 until it remounted).
  await feedRow(SESS.long).click(); await view.waitFor({timeout: 10_000});
  await back();
  await overviewSays(SESS.long, '대기').catch(() => fail('acknowledged from the home feed, the overview still says 완료'));
  // A later turn is new on both; acknowledged in the overview, the feed reads 대기.
  since += 30_000;
  mac.state.activity = activitySnapshot(since);
  await overviewSays(SESS.long, '완료').catch(() => fail('a later turn did not read 완료 in the overview'));
  await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click(); await view.waitFor();
  await back();
  await home();
  await feedRow(SESS.long).waitFor({timeout: 15_000});
  await page.waitForTimeout(1_500);
  if (!/대기/.test(await feedRow(SESS.long).innerText())) fail('acknowledged in the overview, the home feed still says 완료');
  // A 「응답 필요」 row of the home feed opens on the answer keys, with the keyboard down.
  await feedSays(SESS.ops, '응답 필요').catch(() => fail('the home feed never said 응답 필요'));
  await feedRow(SESS.ops).click(); await view.waitFor({timeout: 10_000});
  await page.waitForFunction(() => document.activeElement?.classList.contains('ai-terminal-key') && !!document.activeElement.closest('[data-testid="workroom-session-view"]'), null, {timeout: 8_000})
    .catch(() => fail('a 응답 필요 row of the home feed did not land on the answer keys'));
  if (await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA')) fail('the composer took focus (the keyboard would come up)');
  if (mac.state.ops.includes('seen')) fail('the phone sent seen to the Mac');
});

// 2026-11-30 (mission 2): 홈's 「에이전트」 list, the primary home view on a Mac that has it, reads the same Workroom states as
// the feed — the same snapshot laid over its Workroom rows, nothing added to `agents.list`. The Mac's list calls SESS.long
// 「needs-answer」 and SESS.ops 「working」; the snapshot (fresher) says SESS.ops needs an answer and SESS.long finished.
// Seeing the finished one here acknowledges it on this phone for the list and the Workroom overview alike; the 응답 필요 one
// opened directly from its row lands on the answer keys. The Mac is never told (`seen` 0).
await reviewCase('activity-agents-390x844', {width:390,height:844}, {fixture:{activity:activitySnapshot(Date.now() - 60_000)}}, async ({page,mac,view,fail}) => {
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const chip = id => page.getByTestId(`remote-agent-activity-${id}`);
  await chip(SESS.ops).waitFor({timeout: 15_000}).catch(() => fail('the agents list never showed the Workroom state'));
  if ((await chip(SESS.ops).innerText()) !== '응답 필요') fail('the 응답 필요 Workroom does not say 응답 필요');
  if ((await chip(SESS.long).innerText()) !== '완료') fail('the finished Workroom does not say 완료');
  const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid="remote-agents-active"] .workspace-agents__row')].map(b => b.getAttribute('data-testid')));
  if (order[0] !== `remote-agent-${SESS.ops}`) fail(`활동 중 does not start with the 응답 필요 Workroom: ${order.join(', ')}`);
  if (!/응답 필요/.test(await page.getByTestId(`remote-agent-${SESS.ops}`).getAttribute('aria-label') ?? '')) fail('the row\'s accessible name has no state');
  // Seen here: the finished turn reads 대기 in the list and in the (mounted) Workroom overview.
  await page.getByTestId(`remote-agent-more-${SESS.long}`).click();
  await page.getByTestId(`remote-agent-menu-${SESS.long}`).getByRole('button',{name:'화면 미리보기'}).click();
  await page.getByTestId('remote-agent-screen').waitFor({timeout: 10_000});
  await page.getByTestId('remote-agent-screen-back').click();
  await page.getByTestId('remote-agent-screen').waitFor({state: 'detached'});
  await page.waitForFunction(id => !document.querySelector(`[data-testid="remote-agent-activity-${id}"]`) && /대기/.test(document.querySelector(`[data-testid="remote-agent-${id}"]`)?.getAttribute('aria-label') ?? ''), SESS.long, {timeout: 10_000})
    .catch(() => fail('an acknowledged finished Workroom still says 완료 in the agents list'));
  await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
  await page.waitForFunction(id => /대기/.test(document.querySelector(`.remote-workroom-content .ai-terminal-session-list [role=tab][data-session-id="${id}"]`)?.textContent ?? ''), SESS.long, {timeout: 15_000})
    .catch(() => fail('acknowledged from the agents list, the Workroom overview still says 완료'));
  // The 응답 필요 Workroom lands on the answer keys with the keyboard down after one tap on its row.
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const resizesBefore = mac.state.resizes.length;
  await page.getByTestId(`remote-agent-${SESS.ops}`).click();
  await view.waitFor({timeout: 10_000});
  if (await page.getByTestId('remote-agent-screen').count()) fail('opening the workroom displayed the text preview');
  await page.waitForFunction(() => document.activeElement?.classList.contains('ai-terminal-key') && !!document.activeElement.closest('[data-testid="workroom-session-view"]'), null, {timeout: 8_000})
    .catch(() => fail('a 응답 필요 Workroom from the agents list did not land on the answer keys'));
  if (await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA')) fail('the composer took focus (the keyboard would come up)');
  if (mac.state.resizes.length !== resizesBefore) fail('opening the session resized the PTY before any input');
  if (mac.state.ops.includes('seen')) fail('the phone sent seen to the Mac');
});

// T9 (mission 2): the person's own Mac in a desktop browser (1280×900, a fine pointer) — the inline session tabs read its
// states; a session selected there is acknowledged on this browser only. (The desktop app reaches other Macs only through
// community, which stays neutral: tests/remote-agents-activity.test.ts.)
await reviewCase('activity-desktop-1280x900', {width:1280,height:900}, {touch:false, fixture:{activity:activitySnapshot(Date.now() - 60_000)}}, async ({page,mac,fail}) => {
  const tab = id => page.locator(`${ROWS}[data-session-id="${id}"]`);
  await page.waitForFunction(id => /응답 필요/.test(document.querySelector(`.remote-workroom-content .ai-terminal-session-list [role=tab][data-session-id="${id}"]`)?.textContent ?? ''), SESS.ops, {timeout: 15_000})
    .catch(() => fail('the desktop tab of a 응답 필요 session does not say so'));
  if (!/완료|대기/.test(await tab(SESS.long).innerText())) fail('the desktop tab of a finished session shows no state');
  await tab(SESS.long).click();
  await page.waitForFunction(id => /대기/.test(document.querySelector(`.remote-workroom-content .ai-terminal-session-list [role=tab][data-session-id="${id}"]`)?.textContent ?? ''), SESS.long, {timeout: 15_000})
    .catch(() => fail('a finished session shown on the desktop browser still says 완료'));
  if (!/응답 필요/.test(await tab(SESS.ops).innerText())) fail('응답 필요 was acknowledged away');
  if (!mac.state.activityReads) fail('no activity snapshot was read');
  if (mac.state.ops.includes('seen')) fail('the browser sent seen to the Mac');
});

await reviewCase('live-work-390x844', {width:390,height:844}, {}, async ({page,mac,fail}) => {
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  await checkLiveWorkNavigation(page,mac,fail);
});

await reviewCase('live-push-390x844', {width:390,height:844}, {fixture:{nativeLivePush:true}}, async ({page,mac,fail}) => {
  const report={threadId:'fixture_push_report',title:'작업 결과 푸시',text:'푸시에서 원래 결과를 열었습니다.',mode:'live',at:now(),agent:'claude',targetId:LONG,sessionId:SESS.long};
  const notice={mac:'a'.repeat(64),report:report.threadId};
  await page.evaluate(()=>{
    window.pushReadAloud=[];
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{
      getVoices:()=>[{lang:'ko-KR',localService:true}],cancel:()=>{},
      speak:utterance=>{window.pushReadAloud.push(utterance.text);setTimeout(()=>utterance.onend?.(),0);},
    }});
  });
  mac.state.report=report;
  // An already acknowledged report must also open from a delayed notification using its exact ID.
  mac.state.reportOpened.add(report.threadId);
  await page.evaluate(value=>{window.fixtureLivePush=value;document.dispatchEvent(new Event('visibilitychange'));},notice);
  const detail=page.getByTestId('mobile-report-result');
  await detail.getByText(report.text,{exact:true}).waitFor({timeout:18000});
  await page.waitForFunction(()=>window.fixtureLiveAcks.length===1);
  if((await page.evaluate(()=>window.pushReadAloud)).length)fail('opening a push played audio automatically');
  await detail.getByRole('button',{name:'음성 대화 이어가기',exact:true}).waitFor();
  await detail.getByRole('button',{name:'결과 읽기',exact:true}).click();
  await page.waitForFunction(text=>window.pushReadAloud.includes(text),report.text,{timeout:5000});
  await detail.getByRole('button',{name:'닫기',exact:true}).click();
  await page.evaluate(value=>{window.fixtureLivePush=value;document.dispatchEvent(new Event('visibilitychange'));},notice);
  if(await detail.count())fail('a duplicate notification opened the report again');
  if(!mac.state.reportRequests.some(row=>row.notificationMac===notice.mac&&row.threadId===report.threadId))fail('notification did not look up the exact report');
  if(mac.state.inputs.length||mac.state.started.length)fail('opening the push submitted a Workroom task');
});

await reviewCase('live-report-390x844', {width:390,height:844}, {}, async ({page,mac,fail}) => {
  const report=(threadId,title,text)=>({threadId,title,text,mode:'live',at:now(),agent:'claude',targetId:LONG,sessionId:SESS.long});
  const requests=mac.state.reportRequests;
  await page.evaluate(()=>{
    window.readAloud=[];
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{
      getVoices:()=>[{lang:'ko-KR',localService:true}],cancel:()=>{},
      speak:utterance=>{window.readAloud.push(utterance.text);setTimeout(()=>utterance.onend?.(),0);},
    }});
  });
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  await page.getByTestId('voice-dock-settings').click();
  await page.getByTestId('voice-dock-live-assign').click();
  const tasks=page.getByTestId('community-workspace');
  await tasks.getByRole('button',{name:'새 업무',exact:true}).click();
  await tasks.getByLabel('프로젝트에 맡길 업무').fill('완료 보고를 받을 테스트 요청');
  await tasks.getByLabel('완료 보고',{exact:true}).selectOption('live');
  await tasks.getByRole('button',{name:'업무 맡기기',exact:true}).click();
  await tasks.getByTestId('community-task-thread').waitFor();
  if(mac.state.reportTasks[0]?.reportMode!=='live')fail('the requested report mode was not sent with the task');
  await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  mac.state.report=report('fixture_report_chat','제출 흐름 검증','제출 흐름 회귀 검사를 마쳤습니다.');
  const incoming=page.getByTestId('mobile-report-incoming');
  await incoming.waitFor({timeout:18000});
  await incoming.getByRole('button',{name:'나중에',exact:true}).click();
  if(mac.state.reportOpened.size)fail('deferring a report consumed it');
  await page.getByRole('button',{name:'완료 보고 1건',exact:true}).click();
  await incoming.getByRole('button',{name:'채팅으로 받기',exact:true}).click();
  const detail=page.getByTestId('mobile-report-result');
  await detail.getByText(mac.state.report.text,{exact:true}).waitFor();
  if((await page.evaluate(()=>window.readAloud)).length)fail('a chat report played audio');
  await detail.getByRole('button',{name:'업무 스레드에서 이어가기',exact:true}).click();
  await tasks.getByTestId('community-task-thread').getByText(mac.state.report.text,{exact:true}).waitFor();
  if(!requests.some(row=>row.threadId==='fixture_report_chat'&&row.targetId===LONG&&row.consent===true))fail('the report was not acknowledged for its original project');
  mac.state.report=report('fixture_report_voice','오디오 검증','음성 보고 결과를 확인했습니다.');
  await incoming.waitFor({timeout:18000});
  await incoming.getByRole('button',{name:'음성으로 받기',exact:true}).click();
  await detail.getByText(mac.state.report.text,{exact:true}).waitFor();
  await page.waitForFunction(text=>window.readAloud.includes(text),mac.state.report.text,{timeout:5000});
  await detail.getByRole('button',{name:'음성 대화 이어가기',exact:true}).click();
  await page.getByTestId('voice-panel').getByText('이 프로젝트 워크룸에 고정된 음성 대화입니다.',{exact:true}).waitFor();
  const mode=page.getByTestId('voice-panel').locator('select').filter({has:page.locator('option[value="conversation"]')});
  if(await mode.inputValue({timeout:6000})!=='conversation')fail('the report did not open conversational voice on its original Workroom');
  if(mac.state.inputs.length||mac.state.started.length)fail('receiving a report executed Workroom input');
});

// w11 review: the resting overview — first load of ?tab=workroom, scrollY 0, nothing tapped — on the phones people hold,
// portrait and landscape. The voice dock floats there at rest, so the first running row and 「새 작업」 must be on the first
// screen, above the bottom navigation and clear of the dock: a tap on them (left, middle, right) hits them, not the dock.
// (Before the review the row was 509–628px on a 375×667 SE under the dock, and the dock took the right half of 「새 작업」.)
for (const size of (process.env.PHONE_LAYOUT_REST_SIZES || '320x568,375x667,390x844,393x852,428x926,926x428,844x390,832x330').split(',').filter(Boolean)) {
  const [width, height] = size.split('x').map(Number);
  await reviewCase(`rest-${size}`, { width, height }, {}, async ({ page, rows, fail }) => {
    await rows.first().waitFor({ timeout: 15_000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(800);
    const m = await page.evaluate(sel => {
      // A rail beside the page (short landscape, H2) leaves the whole height; the taps below still prove nothing covers the row.
      const navTop = window.__layout.navFloor();
      // The whole row, at every size: on a short landscape touch screen the idle dock is in the page (real-device QA
      // 2026-11-10, H2), so the right end of the row is no longer left to the floating card between 380 and 500px tall.
      const probe = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); const misses = [];
        for (const fx of [0.1, 0.5, 0.9]) { const x = r.left + r.width * fx, y = r.top + r.height / 2;
          const hit = y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
          if (!hit || !(hit === el || el.contains(hit))) misses.push(`@${fx} ${hit ? window.__layout.name(hit) : 'off screen'}`); }
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), misses }; };
      const row = [...document.querySelectorAll(sel)].find(el => window.__layout.shown(el) && el.textContent.includes('실행 중'));
      const entry = [...document.querySelectorAll('[data-testid="workroom-new-task"]')].find(window.__layout.shown);
      return { navTop: Math.round(navTop), row: probe(row), entry: probe(entry) };
    }, ROWS);
    notes.push(`rest ${size}: first running row ${m.row?.top}–${m.row?.bottom}px, 「새 작업」 ${m.entry?.top}–${m.entry?.bottom}px, navigation from ${m.navTop}px`);
    if (!m.row) fail('no running session row on the overview');
    else if (m.row.bottom > m.navTop) fail(`the first running row (${m.row.top}–${m.row.bottom}px) is not on the first screen above the navigation (${m.navTop}px)`);
    else if (m.row.misses.length) fail(`the first running row is covered at rest: ${m.row.misses.join(' · ')}`);
    if (!m.entry) fail('no 「새 작업」 on the overview');
    else if (m.entry.bottom > m.navTop || m.entry.misses.length) fail(`「새 작업」 (${m.entry.top}–${m.entry.bottom}px) is covered at rest: ${m.entry.misses.join(' · ') || 'under the navigation'}`);
    if (shots) await page.screenshot({ path: `${shots}/${page.context().browser().browserType().name()}-rest-${size}.png` }).catch(() => {});
  });
}

// iPhone landscape (real-device QA 2026-11-10, H2 · L5). The app's web view is 832×330 (Safari's is about 926×428). At rest the
// fixed 「아젠투지 호출」 dock (≈113px) and the bottom navigation (68px) took more than half of that height, and the dock lay over
// 북마크's search box, 기록 › 내가 한 말's 「발언 프로젝트」 and 홈's 「자세히」. On a short landscape touch screen the idle dock now
// joins the page, so: everything fixed stays in the bottom quarter; on each tab the control people came for is on the first
// screen, clear of everything fixed, and a tap on it (left, middle, right) reaches it; at the end of the page the dock's own
// row and the settings sit above the navigation. The bookmark rail's rows stay 44px (they were squeezed to 18px), its icon
// buttons and the section's 「+」 are 44px, and the 프로젝트 tab's refresh has a name and is 44px.
// H2, the rest of it (same QA): a bottom bar with more padding under the page still lay over the first screen's last row at the
// top (기록's search box 29304px², 「세션 기억하기…」 4619px², 「내가 한 말」 3352px², 홈's 「열기」 2816px², the refresh 1232px²).
// The navigation is now a rail at the left there; on every tab no control of the page is under it at any of five scroll
// positions (`sweep`), and those five controls are clear at the top and scrolled down to the screen's bottom edge.
for (const size of (process.env.PHONE_LAYOUT_LANDSCAPE_SIZES || '832x330,926x428').split(',').filter(Boolean)) {
  const [width, height] = size.split('x').map(Number);
  await reviewCase(`landscape-fixed-${size}`, { width, height }, {}, async ({ page, fail }) => {
    const webkitEngine = page.context().browser().browserType().name() === 'webkit';
    if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) { fail('the context is not a touch screen — the case did not run'); return; }
    const tab = async name => {
      await press(page.locator(`nav.workspace-navigation [data-workspace-tab="${name}"]`));
      await page.waitForFunction(name => document.querySelector('main[data-workspace-tab]')?.getAttribute('data-workspace-tab') === name, name, { timeout: 5_000 });
    };
    /** At rest (scrollY 0): what is fixed, where it starts over the page, and whether `selector`'s control (with `text`, when
     *  given) is on the first screen and tappable. A rail beside the page (H2) does not lie over it; it must leave the page
     *  three quarters of the width, as a bar must leave it three quarters of the height. */
    const atRest = async (selector, label, text = null) => {
      // A notice that announces itself and leaves (「Supabase에서 3개 항목을 복원했습니다」, 3 s) is not a bar at rest.
      await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"], [role="alert"]')]
        .some(node => getComputedStyle(node).position === 'fixed' && window.__layout.shown(node)), null, { timeout: 8_000 }).catch(() => {});
      return page.evaluate(([sel, label, text]) => {
      window.scrollTo(0, 0);
      const L = window.__layout;
      const fixed = [...document.querySelectorAll('body *')].filter(node => getComputedStyle(node).position === 'fixed' && L.shown(node));
      const column = document.querySelector('main.remote-shell')?.getBoundingClientRect();
      const overPage = node => { const b = node.getBoundingClientRect(); return !column || (b.right > column.left + 0.5 && b.left < column.right - 0.5); };
      const freeTop = Math.min(innerHeight, ...fixed.filter(overPage).map(node => node.getBoundingClientRect().top));
      const pageWidth = column ? Math.round(Math.min(column.right, innerWidth) - Math.max(column.left, 0)) : innerWidth;
      const el = [...document.querySelectorAll(sel)].find(node => L.shown(node) && (text === null || node.textContent.trim() === text));
      if (!el) return { label, missing: true, freeTop, pageWidth, fixed: fixed.map(L.name) };
      const r = el.getBoundingClientRect();
      const covers = fixed.filter(node => !node.contains(el)).flatMap(node => {
        const b = node.getBoundingClientRect();
        const w = Math.min(r.right, b.right) - Math.max(r.left, b.left), h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
        return w > 0.5 && h > 0.5 ? [`${L.name(node).slice(0, 40)} (${Math.round(w * h)}px²)`] : [];
      });
      const misses = [];
      for (const fx of [0.1, 0.5, 0.9]) {
        const x = r.left + r.width * fx, y = r.top + r.height / 2;
        const hit = y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
        if (!hit || !(hit === el || el.contains(hit) || [...(el.labels ?? [])].some(l => l.contains(hit)))) misses.push(`@${fx} ${hit ? L.name(hit) : 'off screen'}`);
      }
      return { label, top: Math.round(r.top), bottom: Math.round(r.bottom), freeTop: Math.round(freeTop), pageWidth, fixed: fixed.map(node => L.name(node).slice(0, 30)), covers, misses };
      }, [selector, label, text]);
    };
    const expectClear = (m, where) => {
      if (!m || m.missing) { fail(`${where}: ${m?.label ?? 'the control'} is not drawn`); return; }
      notes.push(`landscape ${size} ${where}: ${m.label} ${m.top}–${m.bottom}px, fixed over the page from ${m.freeTop}px, page ${m.pageWidth}px wide (${m.fixed.join(', ')})`);
      if (m.freeTop < height * 0.75) fail(`${where}: fixed bars start at ${m.freeTop}px of ${height}px — more than the bottom quarter is covered (${m.fixed.join(', ')})`);
      if (m.pageWidth < width * 0.75) fail(`${where}: the page is ${m.pageWidth}px of ${width}px — fixed bars beside it take more than a quarter of the width`);
      if (m.covers.length) fail(`${where}: ${m.label} (${m.top}–${m.bottom}px) is covered at rest by ${m.covers.join(' · ')}`);
      else if (m.bottom > m.freeTop) fail(`${where}: ${m.label} (${m.top}–${m.bottom}px) is not on the first screen above the fixed bars (${m.freeTop}px)`);
      if (m.misses.length) fail(`${where}: a tap on ${m.label} misses it at rest: ${m.misses.join(' · ')}`);
    };
    /** H2 (QA 2026-11-10): a control the bar lay over at the top — 「세션 기억하기…」, 「내가 한 말」, 홈's 「열기」, 「내가 한 말 찾기」,
     *  the 프로젝트 refresh. Where it sits on the page depends on the rows above it, so this asks only that nothing fixed lies
     *  over it: at the top (the part of it on screen), and scrolled down to the screen's bottom edge, the lowest place the page
     *  can show it, where a bottom bar always is. There a tap (left, middle, right) must reach it. */
    const uncovered = async (selector, label, text = null) => {
      await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"], [role="alert"]')]
        .some(node => getComputedStyle(node).position === 'fixed' && window.__layout.shown(node)), null, { timeout: 8_000 }).catch(() => {});
      return page.evaluate(async ([sel, label, text]) => {
      const L = window.__layout;
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const el = [...document.querySelectorAll(sel)].find(node => L.shown(node) && (text === null || node.textContent.trim() === text));
      if (!el) return { label, missing: true };
      const look = () => {
        const fixed = [...document.querySelectorAll('body *')].filter(node => getComputedStyle(node).position === 'fixed' && L.shown(node) && !node.contains(el));
        const r = L.clippedBox(el);
        const covers = r.right - r.left < 0.5 || r.bottom - r.top < 0.5 ? [] : fixed.flatMap(node => {
          const b = node.getBoundingClientRect();
          const w = Math.min(r.right, b.right) - Math.max(r.left, b.left), h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
          return w > 0.5 && h > 0.5 ? [`${L.name(node).slice(0, 40)} (${Math.round(w * h)}px²)`] : [];
        });
        const box = el.getBoundingClientRect(), misses = [];
        for (const fx of [0.1, 0.5, 0.9]) {
          const x = box.left + box.width * fx, y = box.top + box.height / 2;
          const hit = y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
          if (!hit || !(hit === el || el.contains(hit) || [...(el.labels ?? [])].some(l => l.contains(hit)))) misses.push(`@${fx} ${hit ? L.name(hit) : 'off screen'}`);
        }
        return { top: Math.round(box.top), bottom: Math.round(box.bottom), scrollY: Math.round(scrollY), covers, misses };
      };
      window.scrollTo(0, 0);
      await frame();
      const rest = look();
      const edge = Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, scrollY + el.getBoundingClientRect().bottom - innerHeight));
      window.scrollTo(0, edge);
      await frame();
      const low = look();
      window.scrollTo(0, 0);
      return { label, rest, low };
      }, [selector, label, text]);
    };
    const expectUncovered = (m, where) => {
      if (!m || m.missing) { fail(`${where}: ${m?.label ?? 'the control'} is not drawn`); return; }
      notes.push(`landscape ${size} ${where}: ${m.label} at the top ${m.rest.top}–${m.rest.bottom}px, at the bottom edge ${m.low.top}–${m.low.bottom}px (scrollY ${m.low.scrollY})`);
      if (m.rest.covers.length) fail(`${where}: ${m.label} (${m.rest.top}–${m.rest.bottom}px) is covered at the top by ${m.rest.covers.join(' · ')}`);
      if (m.low.covers.length) fail(`${where}: ${m.label} scrolled to the bottom edge (${m.low.top}–${m.low.bottom}px) is covered by ${m.low.covers.join(' · ')}`);
      if (m.low.misses.length) fail(`${where}: a tap on ${m.label} at the bottom edge misses it: ${m.low.misses.join(' · ')}`);
    };
    const smallIn = async selectors => (await page.evaluate(([list, w]) => window.__layout.smallTargets(list, w), [selectors, webkitEngine])).small;
    const phase = async (label, run) => { try { await run(); } catch (error) { fail(`${label}: step failed — ${String(error.message).split('\n')[0]}`); } };
    /** H2, the rest of it (QA 2026-11-10): not only at the top — at no scroll position does a control of the page lie under the
     *  navigation. Five stops from the top to the end; what a control shows is its box clipped by the rows that scroll it. */
    const sweep = async where => {
      const found = await page.evaluate(async () => {
        const L = window.__layout, nav = [...document.querySelectorAll('nav.workspace-navigation')].find(L.shown);
        const shell = document.querySelector('main.remote-shell');
        if (!nav || !shell) return { stops: 0, controls: 0, covered: ['no navigation or page drawn'] };
        const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
        const stops = [...new Set([0, 0.25, 0.5, 0.75, 1].map(f => Math.round(max * f)))];
        const covered = [], seen = new Set();
        for (const y of stops) {
          window.scrollTo(0, y);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const b = nav.getBoundingClientRect();
          for (const el of shell.querySelectorAll('button, input:not([type=hidden]), select, textarea, summary, a[href], [role=tab], [role=button]')) {
            if (nav.contains(el) || !L.shown(el)) continue;
            const r = L.clippedBox(el);
            if (r.right - r.left < 0.5 || r.bottom - r.top < 0.5) continue;
            seen.add(el);
            const w = Math.min(r.right, b.right) - Math.max(r.left, b.left), h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
            if (w > 0.5 && h > 0.5) covered.push(`${L.name(el).slice(0, 40)} at scrollY ${Math.round(scrollY)} (${Math.round(w * h)}px²)`);
          }
        }
        window.scrollTo(0, 0);
        return { stops: stops.length, controls: seen.size, covered };
      });
      notes.push(`landscape ${size} ${where}: ${found.controls} controls over ${found.stops} scroll positions, ${found.covered.length} under the navigation`);
      if (!found.controls) fail(`${where}: no control of the page was on screen — the sweep did not run`);
      if (found.covered.length) fail(`${where}: under the navigation while scrolling — ${found.covered.slice(0, 5).join(' · ')}${found.covered.length > 5 ? ` … ${found.covered.length} in all` : ''}`);
    };

    // 원격 작업 (the case opens there): the overview's 「세션 기억하기…」 and 「내가 한 말」 (QA: 4619px² and 3352px² under the bar).
    await phase('원격 작업', async () => {
    // uxp-pa + uxp-pb: with the portal's 「더보기」 slot both sit there (the overview row then holds only 종료된 세션 보기).
    const more = page.getByTestId('remote-workroom-more-toggle').first();
    await more.waitFor({ timeout: 10_000 });
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    if (await page.getByTestId('workroom-overview-more').count()
      && await page.getByTestId('workroom-overview-more').first().locator('xpath=..').getByTestId('workroom-remote-remember-session').count())
      fail('원격 작업: 세션 기억하기… is drawn in the overview 「더보기」 as well as the portal one');
    await page.getByTestId('workroom-remote-remember-session').first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
    expectUncovered(await uncovered('[data-testid="workroom-remote-remember-session"]', '「세션 기억하기…」'), '원격 작업');
    expectUncovered(await uncovered('[data-testid="remote-workroom-more-session-actions"] .ai-terminal-context-actions button', '「내가 한 말」', '내가 한 말'), '원격 작업');
    await sweep('원격 작업');
    });

    // 홈: 「자세히」 and 「열기」 of 「연결한 Mac」 (QA: 「열기」 2816px² under the bar).
    await phase('홈', async () => {
    await tab('home');
    await page.getByTestId('remote-fleet-toggle').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
    expectClear(await atRest('[data-testid="remote-fleet-toggle"]', '「자세히」'), '홈');
    expectUncovered(await uncovered('[data-testid="remote-fleet-open"]', '「열기」'), '홈');
    if (!await page.evaluate(() => [...document.querySelectorAll('[data-testid="voice-dock-call"]')].some(window.__layout.shown))) fail('홈: the idle dock is not drawn');
    await sweep('홈');
    });

    // 북마크: the search box; the rail's rows, the list's head and each row's checkbox and buttons at 44px.
    await phase('북마크', async () => {
    await tab('bookmarks');
    await page.locator('input[aria-label="북마크 검색"]').waitFor({ timeout: 15_000 });
    await page.getByRole('checkbox', { name: '클로드 선택' }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(600);
    expectClear(await atRest('input[aria-label="북마크 검색"]', '「북마크 검색」'), '북마크');
    const rail = await page.evaluate(() => [...document.querySelectorAll('.portal-bookmark-sidebar .portal-sidebar-category')].filter(window.__layout.shown)
      .map(el => ({ name: window.__layout.name(el), height: Math.round(el.getBoundingClientRect().height) })));
    if (!rail.length) notes.push(`landscape ${size} 북마크: no category rail at this width`);
    for (const row of rail) if (row.height < 43.5) fail(`북마크: the rail row ${row.name} is ${row.height}px tall`);
    const smallBookmarks = await smallIn(['.portal-bookmark-sidebar', '.portal-bm-head', '.portal-bm-row', '.portal-bookmark-toolbar']);
    if (smallBookmarks.length) fail(`북마크: tap targets under 44px: ${smallBookmarks.join(' · ')}`);
    // The rail is not a sticky box that ends under the navigation: its last button can be scrolled above the navigation.
    const last = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.portal-bookmark-sidebar button')].filter(window.__layout.shown).at(-1);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const hit = window.__layout.hitsSelf(el);
      return { name: window.__layout.name(el), ...hit };
    });
    if (last && !last.ok) fail(`북마크: the rail's last button ${last.name} cannot be reached (a tap hits ${last.hit})`);
    await sweep('북마크');
    });

    // 기록 › 내가 한 말: 「발언 프로젝트」 and the search box under it (QA: 29304px² of it under the bar).
    await phase('기록', async () => {
    await tab('records');
    await page.locator('select[aria-label="발언 프로젝트"]').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(600);
    expectClear(await atRest('select[aria-label="발언 프로젝트"]', '「발언 프로젝트」'), '기록');
    expectUncovered(await uncovered('input[placeholder="Mac에서 내가 한 말 찾기"]', '「내가 한 말 찾기」'), '기록');
    await sweep('기록');

    // The end of the page: the settings are above the navigation, not behind it. The idle dock is on 홈 only (2026-11-23).
    const end = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return ['[data-testid="remote-settings"] > summary'].map(sel => {
        const el = [...document.querySelectorAll(sel)].find(window.__layout.shown);
        return el ? { sel, ...window.__layout.hitsSelf(el) } : { sel, ok: false, hit: 'not drawn' };
      });
    });
    for (const item of end) if (!item.ok) fail(`the end of 기록: ${item.sel} is covered by ${item.hit}`);
    if (await page.evaluate(() => [...document.querySelectorAll('[data-testid="voice-dock-call"]')].some(window.__layout.shown))) fail('기록: the idle dock is drawn over the list; it belongs to 홈');
    });

    // 프로젝트·폴더: the list's refresh button has a name and a finger-sized target.
    await phase('프로젝트', async () => {
    await tab('projects');
    // The tab opens on the connected Mac's live list (2026-11-24): its switch is not under the bar, then the saved catalog.
    const saved = page.getByTestId('remote-project-source-saved');
    await saved.waitFor({ timeout: 10_000 });
    expectUncovered(await uncovered('[data-testid="remote-project-source-saved"]', '「저장된 목록」'), '프로젝트');
    await sweep('프로젝트(실시간)');
    await page.evaluate(() => scrollTo(0, 0));
    await press(saved);
    // The fixture account has one synced device and nothing chosen yet: choose it in the device picker.
    // (Every tab keeps its own hidden copy of the portal; only the shown one counts.)
    const device = page.locator('.portal-device-picker__popover button:visible').filter({ hasText: '아젠투지1호 MacBook Pro' }).first();
    // The picker opens by itself once the device list has loaded; open it only if it did not.
    await device.waitFor({ timeout: 8_000 }).catch(async () => {
      await press(page.locator('.portal-device-picker > button:visible').first());
      await device.waitFor({ timeout: 8_000 });
    });
    await press(device);
    const refresh = page.getByRole('button', { name: '프로젝트 목록 새로고침' });
    try {
      await refresh.waitFor({ timeout: 10_000 });
      const r = await refresh.boundingBox();
      if (!r || r.width < 43.5 || r.height < 43.5) fail(`프로젝트: 「프로젝트 목록 새로고침」 is ${Math.round(r?.width ?? 0)}x${Math.round(r?.height ?? 0)}`);
    } catch { fail('프로젝트: the project list has no button named 「프로젝트 목록 새로고침」'); }
    // QA: 1232px² of it under the bar at rest.
    await page.waitForTimeout(600);
    expectUncovered(await uncovered('button[aria-label="프로젝트 목록 새로고침"]', '「프로젝트 목록 새로고침」'), '프로젝트');
    await sweep('프로젝트');
    });
    if (shots) await page.screenshot({ path: `${shots}/${page.context().browser().browserType().name()}-landscape-${size}.png` }).catch(() => {});
  });
}

// The Mac's projects come in pages; one page fails and the portal's automatic sweep retries it ~5 s later, hiding the panel
// while it loads. A session opened meanwhile stays open: loading is not leaving the Workroom (it closed and did not reopen).
await reviewCase('sweep-retry-390x844', { width: 390, height: 844 }, { fixture: { pagedProjects: true } }, async ({ page, mac, rows, view, fail }) => {
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const opened = await page.evaluate(() => ({ length: history.length, state: history.state }));
  const closedAt = [];
  for (let t = 0; t < 12_000; t += 250) { if (!(await view.count())) closedAt.push(t); await page.waitForTimeout(250); }
  if (mac.state.page1 < 2) fail(`the sweep did not retry its failed page (page-1 requests: ${mac.state.page1}) — the case did not run`);
  if (closedAt.length) fail(`the automatic project-sweep retry closed the open session view (closed at ${closedAt[0]}–${closedAt.at(-1)} ms)`);
  const after = await page.evaluate(() => ({ length: history.length, state: history.state }));
  if (after.length !== opened.length || after.state?.workroomSessionView !== opened.state?.workroomSessionView) fail(`the sweep moved history (${JSON.stringify(opened)} → ${JSON.stringify(after)})`);
  if (await view.count()) await view.locator('.ai-terminal-surface').waitFor({ timeout: 5_000 }).catch(() => fail('the view did not show its terminal again after the sweep'));
});

// An input the phone could not send (the relay send fails at the network level) is held and says so. After 「←」 the list
// polls only `list`; once the held input has gone out, a successful list clears that error (it stayed until a tap).
await reviewCase('held-input-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail }) => {
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1_500);
  mac.state.failSend = true;
  // The key's first request is the size claim; it is the one held, and the input behind it is refused (held ahead).
  const delivered = () => mac.state.inputs.length + mac.state.resizes.length, before = delivered();
  // uxp-pa: the key row is folded while the session does not wait; 「⌨︎ 키」 shows it (a phone-only view change, no request).
  await press(view.getByTestId('workroom-keys-compose-toggle'));
  await press(view.locator('.ai-terminal-key').filter({ hasText: /^Enter$/ }));
  // Both held errors (the claim's REQUEST_UNSENT, the input's …_AHEAD) say the request has not reached the Mac yet.
  const HELD = '아직 Mac';
  const alert = page.locator('[data-testid="workroom-session-view"] .ai-terminal-launch-error').filter({ hasText: HELD });
  if (!(await until(async () => (await alert.count()) > 0, 15_000))) { fail('the held input showed no error in the session view — the case did not run'); return; }
  await page.waitForTimeout(2_000);
  await press(page.getByTestId('workroom-session-view-back'));
  await view.waitFor({ state: 'detached', timeout: 5_000 });
  mac.state.failSend = false;
  if (!(await until(() => delivered() > before, 60_000))) { fail(`the held request never reached the Mac — the case did not run (relay accepted ${mac.state.accepted.size})`); return; }
  const stale = () => page.evaluate(text => [...document.querySelectorAll('.remote-workroom-content .ai-terminal-launch-error')].map(el => el.textContent).find(t => t.includes(text)) ?? '', HELD);
  if (!(await until(async () => !(await stale()), 15_000))) fail(`the list still says 「${(await stale()).slice(0, 60)}…」 15 s after the held request reached the Mac`);
});

// w11 (S4.2 + critique 17): back where you were. A reload — as iOS does when it reclaims the page's WebContent process —
// reopens the session that was open, full screen, without growing history; a session that has exited since stays a row.
await reviewCase('reload-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail, errors }) => {
  // WebKit reports a relay request the reload cancels as a page error ("… due to access control checks"): the page that
  // made it is gone. Only that one is set aside, at the end.
  const reloads = () => { for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks/.test(errors[i])) errors.splice(i, 1); };
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const id = await view.getAttribute('data-session-id');
  await page.waitForTimeout(800);
  const before = await page.evaluate(() => history.length);
  await page.reload();
  if (!(await until(async () => (await view.count()) > 0, 25_000))) { fail('a reload with a running session open came back to the list, not to that session'); return; }
  if ((await view.getAttribute('data-session-id')) !== id) fail(`the reload reopened ${await view.getAttribute('data-session-id')}, not ${id}`);
  await page.waitForTimeout(1_500);
  const after = await page.evaluate(() => ({ length: history.length, state: history.state }));
  if (after.length > before) fail(`reopening after the reload added history entries (${before} → ${after.length})`);
  if (!after.state?.workroomSessionView) fail('the reopened view is not on a history entry of its own');
  if (!(await view.count())) fail('the reopened view closed by itself');
  await page.getByTestId('workroom-session-view-back').click({ timeout: 5_000 });
  await view.waitFor({ state: 'detached', timeout: 5_000 });
  // 「←」 forgets it: the next reload shows the list.
  await page.reload();
  await page.locator(ROWS).first().waitFor({ timeout: 25_000 });
  await page.waitForTimeout(2_500);
  if (await view.count()) fail('a reload after 「←」 reopened the session');
  // The session ends while it is open: the reload shows the list.
  await page.locator(ROWS).first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  mac.state.exited.add(await view.getAttribute('data-session-id'));
  await page.reload();
  await page.locator(ROWS).first().waitFor({ timeout: 25_000 });
  await page.waitForTimeout(3_000);
  if (await view.count()) fail('a reload reopened a session that has exited');
  reloads();
});

// iPhone 13 QA (2026-12-20): a session that ends while it is the selected one leaves the live list once the view is closed —
// it stayed there as the only ended row (「종료 143」 among the running ones) — and is found under 「종료된 세션」.
await reviewCase('ended-selected-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail }) => {
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const id = await view.getAttribute('data-session-id');
  mac.state.exited.add(id);
  await page.getByTestId('workroom-session-view-back').click({ timeout: 5_000 });
  await view.waitFor({ state: 'detached', timeout: 5_000 });
  const listed = page.locator(`${ROWS}[data-session-id="${id}"]`);
  if (!(await until(async () => (await listed.count()) === 0, 15_000))) { fail('the selected session that ended stays in the live list'); return; }
  await page.getByTestId('workroom-overview-more').click({ timeout: 5_000 });
  await page.getByRole('button', { name: /종료된 세션 보기/ }).click({ timeout: 5_000 });
  if (!(await until(async () => (await listed.count()) === 1, 5_000))) fail('「종료된 세션 보기」 does not list the session that ended');
});

// T11 (2026-11-30): back from the background. iOS hides the page, the relay is unreachable for a while, and the WebContent is
// reloaded: the same session comes back open with the text that was being typed, and nothing is sent, launched or resized by
// the return (no automatic resend of anything). The relay here is HTTP polling — the LAN page's 1012 close is preserve, and is
// covered by tests/remote-control-lan-reconnect.integration.test.ts and lan-journey-host.test.ts.
await reviewCase('background-restore-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail, errors }) => {
  const reloads = () => { for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks|Load failed|Failed to fetch|NetworkError/.test(errors[i])) errors.splice(i, 1); };
  // Not the first row, so 「the same session」 is not just the default.
  await rows.first().waitFor({ timeout: 10_000 });
  const second = (await rows.count()) > 1 ? rows.nth(1) : rows.first();
  await second.click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const id = await view.getAttribute('data-session-id');
  const composer = view.getByLabel('워크룸 입력');
  await composer.waitFor({ timeout: 10_000 });
  const DRAFT = '백그라운드에서 돌아와도 남아야 하는 초안\n두 번째 줄 · @ 없음';
  await composer.fill(DRAFT);
  await page.waitForTimeout(300);
  const count = () => ({ submissions: mac.state.submissions.length, inputs: mac.state.inputs.length, started: mac.state.started.length, resizes: mac.state.resizes.length, inputRequests: mac.state.inputRequests });
  const before = count();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
  });
  mac.state.failReceive = true; mac.state.failSend = true;
  await page.waitForTimeout(1_500);
  await page.reload();
  await page.waitForTimeout(1_000);
  mac.state.failReceive = false; mac.state.failSend = false;
  if (!(await until(async () => (await view.count()) > 0, 25_000))) { fail('background restore: the reload came back to the list, not to the open session'); reloads(); return; }
  if ((await view.getAttribute('data-session-id')) !== id) fail(`background restore: reopened ${await view.getAttribute('data-session-id')}, not ${id}`);
  const restored = view.getByLabel('워크룸 입력');
  if (!(await until(async () => (await restored.count()) > 0 && (await restored.inputValue()) === DRAFT, 15_000)))
    fail(`background restore: the draft came back as ${JSON.stringify(await restored.inputValue().catch(() => null))}`);
  if (!(await view.evaluate(el => el.contains(document.activeElement)))) fail('background restore: focus is not in the reopened session');
  await page.waitForTimeout(2_000);
  const after = count();
  for (const key of Object.keys(before)) if (after[key] !== before[key]) fail(`background restore: the return sent something (${key} ${before[key]} → ${after[key]})`);
  // Emptied, then reloaded: the kept text is gone with it.
  await restored.fill('');
  await page.waitForTimeout(300);
  await page.reload();
  if (!(await until(async () => (await view.count()) > 0 && (await view.getByLabel('워크룸 입력').count()) > 0, 25_000))) fail('background restore: the second reload lost the session');
  else { await page.waitForTimeout(1_000); if ((await view.getByLabel('워크룸 입력').inputValue()) !== '') fail('background restore: an emptied composer came back with old text'); }
  reloads();
});

// Review fix (2026-11-30): a reload while a whole-request submission is in flight (its answer lost) must not put the sent text
// back into the composer — the pending record comes back from sessionStorage, the composer stays empty as before T11, and
// the request reached the Mac exactly once (nothing is resent, and the send button holds no copy of it).
await reviewCase('background-restore-inflight-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail, errors }) => {
  const reloads = () => { for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks|Load failed|Failed to fetch|NetworkError/.test(errors[i])) errors.splice(i, 1); };
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const id = await view.getAttribute('data-session-id');
  const composer = view.getByLabel('워크룸 입력');
  await composer.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1_500);
  const SENT = '보내는 도중에 페이지가 다시 열린 요청';
  await composer.fill(SENT);
  await page.waitForTimeout(300);
  mac.state.dropSubmission = true;
  await press(view.locator('.ai-terminal-command-field .ai-terminal-start'));
  const sentOnce = () => mac.state.submissions.filter(item => item.text === SENT + '\r').length;
  if (!(await until(async () => sentOnce() === 1, 10_000))) { fail('background restore in flight: the request never reached the Mac'); reloads(); return; }
  await page.reload();
  mac.state.dropSubmission = false; mac.state.failReceive = false;
  if (!(await until(async () => (await view.count()) > 0 && (await view.getByLabel('워크룸 입력').count()) > 0, 25_000))) { fail('background restore in flight: the reload lost the session'); reloads(); return; }
  if ((await view.getAttribute('data-session-id')) !== id) fail(`background restore in flight: reopened ${await view.getAttribute('data-session-id')}, not ${id}`);
  await page.waitForTimeout(3_000);
  const value = await view.getByLabel('워크룸 입력').inputValue();
  if (value !== '') fail(`background restore in flight: the already-sent text came back into the composer (${JSON.stringify(value)})`);
  if (sentOnce() !== 1) fail(`background restore in flight: the request reached the Mac ${sentOnce()} times`);
  reloads();
});

await reviewCase('font-reset-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail, errors }) => {
  const remoteKey = 'portmanager-workroom-remote-font-size';
  const localKey = 'portmanager-workroom-font-size';
  await page.evaluate(key => localStorage.setItem(key, '17'), localKey);
  await rows.first().click({ timeout: 10_000 });
  // T5: the font controls sit behind 「더 보기」.
  const openMenu = async () => { const toggle = view.getByTestId('workroom-session-view-more-toggle'); await toggle.waitFor({ timeout: 25_000 }); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click(); };
  await openMenu();
  const size = view.getByTestId('workroom-font-size');
  await size.waitFor({ timeout: 10_000 });
  const checkSize = async expected => {
    if (!(await until(async () => (await size.textContent({ timeout: 5_000 })) === expected, 5_000))) fail(`font: did not become ${expected}`);
  };
  const stored = key => page.evaluate(k => localStorage.getItem(k), key);
  await checkSize('12');
  await view.getByTestId('workroom-font-increase').tap();
  await checkSize('13');
  await view.getByTestId('workroom-font-increase').tap();
  await checkSize('14');
  if (await stored(remoteKey) !== '14') fail('font: A+ did not persist the selected size');
  const beforeResize = mac.state.resizes.length;
  await page.setViewportSize({ width: 844, height: 390 });
  await checkSize('14');
  if (await stored(remoteKey) !== '14') fail('font: changing viewport overwrote the selected size');
  await size.tap();
  await checkSize('16');
  if (await stored(remoteKey) !== null) fail('font: reset stored an override');
  if (await stored(localKey) !== '17') fail('font: reset changed the desktop preference');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await openMenu();
  await size.waitFor({ timeout: 25_000 });
  await checkSize('12');
  if (await stored(remoteKey) !== null) fail('font: reopening stored an override');
  if (mac.state.resizes.length !== beforeResize) fail('font: the remote view resized the host terminal');
  // Reload cancels in-flight fake relay requests in WebKit.
  for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks/.test(errors[i])) errors.splice(i, 1);
});

// w11 (S4.3): an honest sending state. A send that is merely slow says 「보내는 중…」 and never the recovery banner; only an
// unknown outcome (the answer was lost) shows the banner, whose two buttons are 44px on a phone. An answer that is only
// unread for a while (reads failing, #130) is not unknown: still 「보내는 중…」, no banner, settled once reads return.
await reviewCase('sending-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, rows, view, fail }) => {
  await rows.first().click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  const composer = view.getByLabel('워크룸 입력');
  await composer.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1_500);
  const banner = page.getByTestId('workroom-submission-recovery');
  mac.state.submissionDelayMs = 2_500;
  await composer.fill('첫 번째 요청');
  await press(view.locator('.ai-terminal-command-field .ai-terminal-start'));
  let bannerSeen = 0, sendingSeen = 0;
  for (const end = Date.now() + 2_200; Date.now() < end; await sleep(100)) {
    if (await banner.count()) bannerSeen++;
    if (/보내는 중…/.test(await view.innerText())) sendingSeen++;
  }
  if (bannerSeen) fail('the recovery banner showed while a send was merely in flight');
  if (!sendingSeen) fail('no 「보내는 중…」 while the request was in flight');
  if (!(await until(async () => (await composer.inputValue()) === '', 10_000))) fail('the delayed send never settled');
  if (await banner.count()) fail('the recovery banner stayed after a written receipt');
  if (!mac.state.submissions.some(item => item.text === '첫 번째 요청\r')) fail('the delayed request did not reach the Mac once');
  // An answer the phone cannot read for a while is not a lost answer (#130, 8ed258796): the reply waits at the relay, so the
  // phone keeps reading it (up to the relay's TTL), stays 「보내는 중…」, shows no banner, sends nothing twice, and settles
  // on the written receipt once its reads come back. (Before #130 this harness used a permanently failing read as its 「lost
  // answer」; after #130 that read is retried for 10 minutes, so the banner below needs an answer that never comes at all.)
  mac.state.submissionDelayMs = 0; mac.state.failReceive = true;
  await composer.fill('두 번째 요청');
  await press(view.locator('.ai-terminal-command-field .ai-terminal-start'));
  const sentTimes = text => mac.state.submissions.filter(item => item.text === text + '\r').length;
  if (!(await until(async () => sentTimes('두 번째 요청') === 1, 10_000))) fail('the request sent while reads failed never reached the Mac');
  let unreadBanner = 0, unreadSending = 0;
  for (const end = Date.now() + 4_000; Date.now() < end; await sleep(200)) {
    if (await banner.count()) unreadBanner++;
    if (/보내는 중…/.test(await view.innerText())) unreadSending++;
  }
  mac.state.failReceive = false;
  if (unreadBanner) fail('the recovery banner showed while the answer was only unread (the relay still holds it)');
  if (!unreadSending) fail('no 「보내는 중…」 while the answer could not be read');
  if (!(await until(async () => (await composer.inputValue()) === '' && !(await banner.count()), 30_000))) fail('the send never settled once reads came back');
  if (sentTimes('두 번째 요청') !== 1) fail(`the request whose answer was unread reached the Mac ${sentTimes('두 번째 요청')} times`);
  // A lost answer: the Mac never answers the request or a status read of it, so the outcome is unknown once the phone's
  // uncertain-result wait (~60 s) ends — and only then the banner, with nothing resent.
  mac.state.silentSubmission = true;
  await composer.fill('세 번째 요청');
  await press(view.locator('.ai-terminal-command-field .ai-terminal-start'));
  const shown = await until(async () => (await banner.count()) > 0, 120_000);
  mac.state.silentSubmission = false;
  if (!shown) { fail('no recovery banner after the answer was lost'); return; }
  if (sentTimes('세 번째 요청') !== 1) fail(`the request whose answer was lost reached the Mac ${sentTimes('세 번째 요청')} times`);
  const sizes = await banner.evaluate(el => [...el.querySelectorAll('button')].map(b => ({ name: b.textContent, h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width })));
  if (sizes.length !== 2) fail(`the recovery banner has ${sizes.length} buttons`);
  for (const b of sizes) if (b.h < 43.5 || b.w < 43.5) fail(`the recovery button 「${b.name}」 is ${Math.round(b.w)}x${Math.round(b.h)}`);
  if (shots) await page.screenshot({ path: `${shots}/sending-recovery-${Date.now()}.png` }).catch(() => {});
});

// w11 (S4.4): a launch whose answer names the new session only in its receipt (no `session`) still selects it — the panel
// lists until it is there (it read a stale list and silently did nothing) — and the start button stays disabled meanwhile.
const launchCase = (name, hide, expectNotice) => reviewCase(name, { width: 390, height: 844 }, {}, async ({ page, mac, view, fail }) => {
  await page.waitForTimeout(1_500);
  mac.state.launchHide = hide;
  const { scope, start, legacy } = await openNewTask(page);
  await scope.getByLabel('터미널 프로젝트').selectOption(LONG);
  if (legacy) await scope.getByTestId('workroom-composer-toggle').first().click();
  await scope.getByLabel('터미널에 전달할 작업').fill('새 세션 첫 요청');
  const button = legacy ? scope.locator('.ai-terminal-prompt .ai-terminal-start') : start;
  await button.click({ timeout: 10_000 });
  const notice = page.getByText('새 세션이 열렸습니다 — 목록을 확인하세요');
  // The unlisted result gives the app three serial relay reads to find the new session before it shows the notice.
  // Keep the faster listed-path deadline and assert the same disabled state throughout either wait.
  const deadlineMs = expectNotice ? 30_000 : 15_000;
  let enabledEarly = 0;
  const settled = await until(async () => {
    if ((await view.count()) || (await notice.count())) return true;
    if ((await button.count()) && await button.isEnabled().catch(() => false)) enabledEarly++;
    return false;
  }, deadlineMs);
  const launches = mac.state.submissions.filter(item => item.launch);
  if (launches.length !== 1) fail(`${launches.length} launches reached the Mac (one expected)`);
  if (!settled) {
    const expected = expectNotice ? 'neither the new session nor 「새 세션이 열렸습니다 — 목록을 확인하세요」 showed' : 'the launched session was never selected (the start did nothing)';
    const remaining = mac.state.hidden.get(mac.state.started.at(-1)?.id);
    fail(`${expected} within ${deadlineMs}ms (launches: ${launches.length}, hidden reads remaining: ${remaining ?? 'unknown'}, early enable observations: ${enabledEarly})`);
    return;
  }
  if (enabledEarly) fail('the start button was enabled again before the new session or the notice showed');
  if (expectNotice) {
    if (!(await notice.count())) fail('no 「새 세션이 열렸습니다 — 목록을 확인하세요」 when the new session is not listed');
    if (await view.count()) fail('a session view opened although the new session was never listed');
  } else if ((await view.getAttribute('data-session-id')) !== mac.state.started.at(-1)?.id) fail(`the view shows ${await view.getAttribute('data-session-id')}, not the launched ${mac.state.started.at(-1)?.id}`);
});
await launchCase('launch-unlisted-once-390x844', 1, false);
await launchCase('launch-never-listed-390x844', 99, true);

// uxp-pa (2026-12-01) — the phone session view: labeled answers, the folded key row, a quieter composer, the grouped 「⋯」
// sheet, the docked 「새 출력」 pill, a clear offline state and the request-first 「새 작업」 sheet. WebKit and Chromium at
// 390×844 and 430×932. PHONE_LAYOUT_REVIEW=pa- runs only these (tests/workroom-phone-answer.e2e.mjs does that).
const PA_SIZES = [{ width: 390, height: 844 }, { width: 430, height: 932 }];
// M3 C6: a session whose newest turn runs (the tp- cases have their own, defined later in this file).
const paRunning = (startedAt, request = '답을 물을 작업') => ({ earlier: 0, turns: [
  { index: 1, request, startedAt, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false },
] });
// Lose only a real read-only poll as it crosses the network boundary. A pending write has its own receipt.
async function goOfflineDuringScreenRead(page, context, mac) {
  let release;
  const gate = {started:false, release:new Promise(resolve => {release=resolve;})};
  mac.state.holdScreenRead = gate;
  try {
    if (!await until(() => gate.started, 15_000)) throw Error('No screen read reached the isolated relay');
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  } finally { release(); }
}
const paShot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/pa-${name}.png` }).catch(() => {}); };
const paEngine = page => page.context().browser()?.browserType().name() ?? 'engine';
// Every text field of the phone layer at 16px (iOS zooms on a smaller one), no sideways page.
const paPageRules = async (page, where, fail) => {
  const r = await page.evaluate(() => ({
    small: [...document.querySelectorAll('[data-testid="workroom-session-view"] :is(input, select, textarea), [data-testid="workroom-new-task-sheet"] :is(input:not([type=checkbox]), select, textarea)')]
      .filter(el => el.getClientRects().length).filter(el => parseFloat(getComputedStyle(el).fontSize) < 16).map(el => el.getAttribute('aria-label') || el.tagName),
    wide: document.documentElement.scrollWidth > innerWidth + 1,
  }));
  if (r.small.length) fail(`${where}: fields under 16px: ${r.small.join(' · ')}`);
  if (r.wide) fail(`${where}: the page scrolls sideways`);
};
const QUESTION = '\x1b[2J\x1b[H계속할까요? 1. 예 2. 아니요\r\n';
for (const size of PA_SIZES) {
  const tag = `${size.width}x${size.height}`;
  // A 「응답 필요」 session whose screen asks 「계속할까요? 1. 예 2. 아니요」: two labeled 44px buttons sit just above the composer;
  // one tap sends exactly the single key 「1」 — no Enter, no submission, no resize while only looking. Row → answer: 2 taps.
  await reviewCase(`pa-answer-${tag}`, size, { fixture: { activity: activitySnapshot(Date.now() - 60_000) } }, async ({ page, mac, rows, view, fail }) => {
    mac.state.chunks.push({ seq: 2, text: QUESTION });
    await page.waitForFunction(id => document.querySelector('.remote-workroom-content .ai-terminal-session-list [role=tab]')?.getAttribute('data-session-id') === id, SESS.ops, { timeout: 15_000 });
    const resizes = mac.state.resizes.length, inputs = mac.state.inputRequests, submissions = mac.state.submissions.length;
    let taps = 0;
    await rows.first().click(); taps++;
    await view.waitFor();
    const yes = view.getByRole('button', { name: '1 · 예', exact: true }), no = view.getByRole('button', { name: '2 · 아니요', exact: true });
    await yes.waitFor({ timeout: 10_000 }).catch(() => fail('no 「1 · 예」 button for a session waiting on 「계속할까요? 1. 예 2. 아니요」'));
    if (!(await no.isVisible())) fail('no 「2 · 아니요」 button');
    const g = await page.evaluate(() => {
      const view = document.querySelector('[data-testid="workroom-session-view"]');
      const card = view.querySelector('[data-testid="workroom-phone-answer-card"]')?.getBoundingClientRect();
      const field = view.querySelector('textarea[aria-label="워크룸 입력"]')?.getBoundingClientRect();
      const buttons = [...view.querySelectorAll('[data-testid="workroom-phone-answer-choice"]')].map(b => b.getBoundingClientRect().height);
      return { cardBottom: card?.bottom, fieldTop: field?.top, buttons, question: view.querySelector('.workroom-phone-answer-question')?.textContent };
    });
    if (g.cardBottom === undefined || g.fieldTop === undefined) fail('the answer card or the composer is missing');
    else if (g.cardBottom > g.fieldTop + 0.5 || g.fieldTop - g.cardBottom > 120) fail(`the answer card ends ${Math.round(g.fieldTop - g.cardBottom)}px above the composer (≤120 expected, and above it)`);
    if (g.buttons.some(h => h < 43.5)) fail(`answer buttons under 44px: ${g.buttons.map(Math.round).join(', ')}`);
    if (g.question !== '계속할까요?') fail(`the card's question reads ${JSON.stringify(g.question)}`);
    if (mac.state.resizes.length !== resizes) fail('only viewing the session resized the PTY');
    if (mac.state.inputRequests !== inputs) fail('opening the session sent input');
    // Review fix: the card and the key row are not stacked — the row folds while the card shows, the card keeps 「Esc · 중단」.
    if (await view.locator('.ai-terminal-keys').isVisible().catch(() => false)) fail('the key row shows under the answer card (two answer controls)');
    const stop = view.getByTestId('workroom-phone-answer-stop');
    if (!(await stop.isVisible()) || (await stop.innerText()).trim() !== 'Esc · 중단') fail('the answer card has no 「Esc · 중단」');
    else { const sb = await stop.boundingBox(); if (!sb || sb.height < 43.5 || sb.width < 43.5) fail('the card\'s 「Esc · 중단」 is under 44px'); }
    await paShot(page, `${paEngine(page)}-${tag}-answer`);
    // 「⌨︎ 키」 still opens the row for this question, and closes it again; nothing is sent.
    const keysToggle = view.getByRole('button', { name: '⌨︎ 키', exact: true });
    await keysToggle.click();
    await view.locator('.ai-terminal-keys').waitFor({ timeout: 3_000 }).catch(() => fail('「⌨︎ 키」 did not open the key row while the card shows'));
    await keysToggle.click();
    await view.locator('.ai-terminal-keys').waitFor({ state: 'detached', timeout: 3_000 }).catch(() => fail('「⌨︎ 키」 did not fold the key row again'));
    if (mac.state.inputRequests !== inputs) fail('toggling the key row sent input');
    await yes.click(); taps++;
    for (let i = 0; i < 40 && mac.state.inputRequests === inputs; i++) await page.waitForTimeout(100);
    await page.waitForTimeout(1_000);
    const sent = mac.state.inputs.slice(-(mac.state.inputRequests - inputs));
    if (mac.state.inputRequests - inputs !== 1 || sent[0] !== '1') fail(`one tap sent ${mac.state.inputRequests - inputs} input(s): ${JSON.stringify(sent)} (exactly 「1」 expected)`);
    if (sent.some(data => /\r|\n/.test(data))) fail('the answer sent an Enter');
    if (mac.state.submissions.length !== submissions) fail('the answer went out as a submission');
    if (taps !== 2) fail(`waiting row → answered took ${taps} taps`);
    if (await view.getByTestId('workroom-phone-answer-card').isVisible().catch(() => false)) fail('the card stayed after its answer was sent (a second tap would send again)');
    // While waiting, the key row is there too, and its Esc says what it does.
    if (!(await view.getByRole('button', { name: 'Esc · 중단', exact: true }).isVisible())) fail('the waiting session has no 「Esc · 중단」 key');
  });

  // M3 C6 (2026-12-05): an answer from the card while watching the session. On a v5 Mac the progress strip's read says a
  // question waits (the activity look is off in an open session); what happened to the sent key is followed, never resent.
  if (size.width === 390) {
    const paLiveMac = mac => {
      const record = { state: 'working', since: Date.now() - 30_000 };
      mac.state.conversationRuntime = true;
      mac.state.conversationLive = true;
      mac.state.conversation = paRunning(Date.now() - 60_000);
      mac.state.live = () => ({ ...record, exact: true, lastOutputAt: null, turn: null, compaction: null });
      return { ask() { record.state = 'needs-answer'; record.since = Date.now(); mac.state.conversation.turns[0].outcome = 'needs-answer'; },
        resume() { record.state = 'working'; record.since = Date.now(); mac.state.conversation.turns[0].outcome = 'running'; } };
    };
    const paOpen = async (page, view) => {
      await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
      await view.waitFor();
      await view.getByTestId('workroom-live-strip').waitFor({ timeout: 10_000 });
    };
    const card = view => view.getByTestId('workroom-phone-answer-card');
    await reviewCase(`pa-live-arrives-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
      const live = paLiveMac(mac);
      await paOpen(page, view);
      if (await card(view).count()) fail('a card shows before any question');
      live.ask();
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      if (!(await card(view).waitFor({ timeout: 8_000 }).then(() => true, () => false))) { fail('a question that came while watching shows no answer card'); await paShot(page, `${paEngine(page)}-${tag}-live-arrives-failed`); return; }
      if (mac.state.ops.includes('activity')) fail('a v5 Mac was asked for activity');
      if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching sent input or resized the PTY');
      await paShot(page, `${paEngine(page)}-${tag}-live-arrives`);
    });
    // Review M3-1: a question on a still screen keeps its card past the 20 s a needs-answer reading is trusted, because the
    // strip keeps reading while a question waits.
    await reviewCase(`pa-still-question-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
      const live = paLiveMac(mac);
      await paOpen(page, view);
      live.ask();
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      if (!(await card(view).waitFor({ timeout: 8_000 }).then(() => true, () => false))) { fail('no card for the question'); return; }
      const reads = () => mac.state.conversationRequests.filter(r => r.latestOnly).length;
      const before = reads();
      let gone = 0;
      for (const end = Date.now() + 26_000; Date.now() < end; await sleep(500)) if (!(await card(view).isVisible().catch(() => false))) gone++;
      if (gone) fail(`the card went away ${gone} time(s) while the question still waited on a still screen`);
      if (!(reads() >= before + 2)) fail(`the strip did not keep reading while a question waited (${reads() - before} reads in 26 s)`);
      if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('waiting sent input or resized the PTY');
    });
    await reviewCase(`pa-confirmed-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
      const live = paLiveMac(mac);
      await paOpen(page, view);
      live.ask();
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      await card(view).waitFor({ timeout: 8_000 });
      await view.getByRole('button', { name: '1 · 예', exact: true }).click();
      const status = view.getByTestId('workroom-answer-status');
      if (!(await until(async () => /답 보냄 · 확인 중|답 보내는 중/.test(await status.innerText().catch(() => '')), 5_000))) fail('no 「답 보냄 · 확인 중」 after the tap');
      live.resume();
      mac.state.chunks.push({ seq: 3, text: '\x1b[2J\x1b[H⠋ Running…\r\n' });
      if (!(await until(async () => (await status.innerText().catch(() => '')).includes('전달됨 · AI가 다시 일합니다'), 8_000))) fail(`the answer was not confirmed: ${JSON.stringify(await status.innerText().catch(() => ''))}`);
      if (JSON.stringify(mac.state.inputs) !== '["1"]') fail(`the answer sent ${JSON.stringify(mac.state.inputs)}`);
      await paShot(page, `${paEngine(page)}-${tag}-confirmed`);
    });
    await reviewCase(`pa-unknown-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
      const live = paLiveMac(mac);
      await paOpen(page, view);
      live.ask();
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      await card(view).waitFor({ timeout: 8_000 });
      mac.state.failInput = '이 테스트 Mac이 키 입력의 결과를 알리지 못했습니다.';
      await view.getByRole('button', { name: '1 · 예', exact: true }).click();
      const status = view.getByTestId('workroom-answer-status');
      if (!(await until(async () => (await status.innerText().catch(() => '')).includes('보냈는지 확인 안 됨 · 다시 보내지 않았습니다'), 5_000))) fail(`an unknown result is not said: ${JSON.stringify(await status.innerText().catch(() => ''))}`);
      await sleep(3_000);
      if (await card(view).isVisible().catch(() => false)) fail('the card came back while the answer is unknown');
      if (mac.state.inputRequests !== 1) fail(`the phone sent ${mac.state.inputRequests} input request(s) (exactly one expected, no resend)`);
      if (!(await view.getByTestId('workroom-answer-again').isVisible())) fail('no 「다시 답하기」 for an unknown result');
      await paShot(page, `${paEngine(page)}-${tag}-unknown`);
    });
    await reviewCase(`pa-jitter-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
      const live = paLiveMac(mac);
      await paOpen(page, view);
      live.ask();
      mac.state.chunks.push({ seq: 2, text: '\x1b[2J\x1b[H⠋ 확인 중\r\n계속할까요? 1. 예 2. 아니요\r\n' });
      await card(view).waitFor({ timeout: 8_000 });
      await view.getByRole('button', { name: '1 · 예', exact: true }).click();
      // The spinner turns while the key travels: the same question under different text.
      for (const [seq, glyph] of [[3, '⠙'], [4, '⠹'], [5, '⠸']]) { mac.state.chunks.push({ seq, text: `\x1b[2J\x1b[H${glyph} 확인 중\r\n계속할까요? 1. 예 2. 아니요\r\n` }); await sleep(900); }
      await sleep(1_500);
      if (await card(view).isVisible().catch(() => false)) fail('the same question\'s card came back after a spinner change');
      if (mac.state.inputRequests !== 1) fail(`the phone sent ${mac.state.inputRequests} input request(s)`);
    });
    await reviewCase(`pa-old-mac-${tag}`, size, { fixture: { activity: [{ sessionId: SESS.long, state: 'working', since: Date.now() - 30_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
      mac.state.conversationRuntime = true;
      mac.state.conversation = paRunning(Date.now() - 60_000);
      await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
      await view.waitFor();
      await sleep(1_500);
      mac.state.activity = [{ sessionId: SESS.long, state: 'needs-answer', since: Date.now(), exact: true }];
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      if (!(await card(view).waitFor({ timeout: 9_000 }).then(() => true, () => false))) fail('an older Mac\'s question while watching shows no card (activity fallback)');
      if (await view.getByTestId('workroom-live-strip').count()) fail('an older Mac shows the progress strip');
    });
    // Round 3 follow-up: a v5 session opened from its 「응답 필요」 row. The open view reads the strip, not the activity states, so
    // the row's needs-answer and the answer keys aimed from it stay; once the question is answered, 「대화」 must stop saying the
    // AI waits. The card is unchanged: it shows for the question and goes with the answer.
    await reviewCase(`pa-answered-conversation-${tag}`, size, { fixture: { activity: activitySnapshot(Date.now() - 60_000) } }, async ({ page, mac, rows, view, fail }) => {
      const live = paLiveMac(mac);
      live.ask();
      mac.state.chunks.push({ seq: 2, text: QUESTION });
      await page.waitForFunction(id => document.querySelector('.remote-workroom-content .ai-terminal-session-list [role=tab]')?.getAttribute('data-session-id') === id, SESS.ops, { timeout: 15_000 });
      await rows.first().click();
      await view.waitFor();
      await view.getByTestId('workroom-conversation-toggle').click();
      const waiting = view.getByTestId('workroom-conversation-waiting');
      if (!(await waiting.filter({ hasText: '아래 버튼으로 답하세요' }).waitFor({ timeout: 10_000 }).then(() => true, () => false))) {
        fail('「대화」 does not point to the answer buttons while the question waits'); await paShot(page, `${paEngine(page)}-${tag}-answered-conversation-failed`); return;
      }
      await view.getByRole('button', { name: '1 · 예', exact: true }).click();
      // The Mac moves on; its activity says so too, but the open view does not read activity.
      live.resume();
      mac.state.activity = [{ sessionId: SESS.ops, state: 'working', since: Date.now(), exact: true }];
      mac.state.chunks.push({ seq: 3, text: '\x1b[2J\x1b[H⠋ Running…\r\n' });
      if (!(await until(async () => !(await waiting.isVisible().catch(() => false)), 10_000))) {
        fail(`「대화」 still says the AI waits after the question was answered: ${JSON.stringify(await waiting.innerText().catch(() => ''))}`);
        await paShot(page, `${paEngine(page)}-${tag}-answered-conversation-failed`); return;
      }
      await sleep(2_000);
      if (await waiting.isVisible().catch(() => false)) fail('「대화」 said the AI waits again with no new question');
      if (await card(view).isVisible().catch(() => false)) fail('the card stayed after its answer was sent');
      if (JSON.stringify(mac.state.inputs) !== '["1"]') fail(`the answer sent ${JSON.stringify(mac.state.inputs)}`);
      await paShot(page, `${paEngine(page)}-${tag}-answered-conversation`);
    });
  }

  // Not waiting: no 1/2/3/Esc keys, one 「⌨︎ 키」. It shows the row, and that choice survives a reload.
  await reviewCase(`pa-keys-${tag}`, size, {}, async ({ page, mac, rows, view, fail, errors }) => {
    const resizes = mac.state.resizes.length;
    await rows.first().click();
    await view.waitFor();
    await page.waitForTimeout(800);
    const keyNames = () => view.evaluate(el => [...el.querySelectorAll('button')].filter(b => b.getClientRects().length)
      .map(b => (b.getAttribute('aria-label') || b.textContent || '').trim()).filter(name => /^(1|2|3|Esc|Esc · 중단)$/.test(name)));
    const shown = await keyNames();
    if (shown.length) fail(`a session that is not waiting shows keys: ${shown.join(' · ')}`);
    const toggle = view.getByRole('button', { name: '⌨︎ 키', exact: true });
    if (await toggle.count() !== 1 || !(await toggle.isVisible())) fail('no single 「⌨︎ 키」 toggle in the composer');
    const box = await toggle.boundingBox();
    if (!box || box.height < 43.5 || box.width < 43.5) fail(`「⌨︎ 키」 is ${box ? `${Math.round(box.width)}×${Math.round(box.height)}` : 'missing'}`);
    const placeholder = await view.getByLabel('워크룸 입력').getAttribute('placeholder');
    if (placeholder !== '요청 입력…') fail(`the composer's placeholder reads ${JSON.stringify(placeholder)}`);
    if (/@ 호출|# 언급/.test(await view.locator('[data-testid="workroom-session-view-dock"]').innerText())) fail('the @/# explanation shows before 「?」');
    const resize = await view.getByLabel('워크룸 입력').evaluate(el => getComputedStyle(el).resize);
    if (resize !== 'none') fail(`the composer can be resized by drag on touch (resize: ${resize})`);
    const attach = view.getByTestId('workroom-remote-attach');
    if (await attach.count() && !/사진·파일/.test(await attach.innerText())) fail('「+」 does not say 사진·파일');
    if (mac.state.resizes.length !== resizes) fail('only viewing the session resized the PTY');
    await paShot(page, `${paEngine(page)}-${tag}-composer`);
    await toggle.click();
    await view.locator('.ai-terminal-keys').waitFor({ timeout: 5_000 }).catch(() => fail('「⌨︎ 키」 did not show the key row'));
    await page.waitForTimeout(300);
    const fade = await view.locator('.ai-terminal-keys').evaluate(el => ({ over: el.scrollWidth > el.clientWidth + 1, fade: el.dataset.scrollFade ?? '' }));
    if (fade.over && fade.fade !== 'end') fail(`the overflowing key row does not fade its right edge (${fade.fade || 'none'})`);
    if (await page.evaluate(() => localStorage.getItem('portmanager-workroom-phone-keys-hidden')) !== '0') fail('showing the key row was not remembered');
    await paShot(page, `${paEngine(page)}-${tag}-keys`);
    const id = await view.getAttribute('data-session-id');
    await page.reload();
    if (!(await until(async () => (await view.count()) > 0, 25_000))) { fail('the reload did not reopen the session'); return; }
    if ((await view.getAttribute('data-session-id')) !== id) fail('the reload reopened another session');
    await view.locator('.ai-terminal-keys').waitFor({ timeout: 10_000 }).catch(() => fail('the shown key row did not survive a reload'));
    for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks/.test(errors[i])) errors.splice(i, 1);
    await paPageRules(page, 'keys', fail);
  });

  // 「⋯」: one sheet with 보기 / 이 작업 / 세션; 세션 종료 is the last row, in the danger colour; ⋯ → 세션 종료 → confirm is three
  // taps, none hidden below the screen. The old 「도움말·보관·종료 ↓」 link is gone.
  await reviewCase(`pa-sheet-${tag}`, size, {}, async ({ page, mac, rows, view, fail }) => {
    await rows.first().click();
    await view.waitFor();
    await page.waitForTimeout(600);
    if (await view.getByText('도움말·보관·종료 ↓').count()) fail('「도움말·보관·종료 ↓」 is still there');
    const inViewport = locator => locator.evaluate(el => { const r = el.getBoundingClientRect(); const h = window.visualViewport?.height ?? innerHeight;
      return r.top >= -0.5 && r.bottom <= h + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5 && window.__layout.hitsSelf(el).ok; });
    const more = view.getByTestId('workroom-session-view-more-toggle');
    if (!(await inViewport(more))) fail('「⋯」 is not on screen');
    await more.click();
    const sheet = view.getByTestId('workroom-session-view-tools');
    await sheet.waitFor({ state: 'visible', timeout: 5_000 });
    const headings = await sheet.locator('h3').allInnerTexts();
    if (headings.join('/') !== '보기/이 작업/세션') fail(`the sheet's headings are ${headings.join(' / ')}`);
    const last = await sheet.evaluate(el => {
      const rows = [...el.querySelectorAll('button, summary')].filter(b => b.getClientRects().length);
      const end = rows.at(-1), probe = document.createElement('span');
      probe.style.color = 'var(--at-danger)'; el.append(probe); const danger = getComputedStyle(probe).color; probe.remove();
      const small = rows.filter(b => b.getBoundingClientRect().height < 43.5 || b.getBoundingClientRect().width < 43.5).map(b => (b.getAttribute('aria-label') || b.textContent || '').trim());
      const narrow = rows.filter(b => !b.closest('.workroom-phone-sheet-stepper') && b.getBoundingClientRect().width < el.getBoundingClientRect().width - 40).map(b => (b.textContent || '').trim());
      return { text: end?.textContent?.trim(), color: end && getComputedStyle(end).color, danger, small, narrow };
    });
    if (last.text !== '세션 종료') fail(`the sheet's last row is ${JSON.stringify(last.text)}, not 세션 종료`);
    if (last.color !== last.danger) fail(`세션 종료 is ${last.color}, not the danger token ${last.danger}`);
    if (last.small.length) fail(`sheet rows under 44px: ${last.small.join(' · ')}`);
    if (last.narrow.length) fail(`sheet rows that are not full width: ${last.narrow.join(' · ')}`);
    for (const id of ['workroom-font-decrease', 'workroom-font-size', 'workroom-font-increase', 'workroom-keys-row-toggle', 'workroom-unfinished-work', 'workroom-settings'])
      if (!(await sheet.getByTestId(id).count())) fail(`the sheet lost ${id}`);
    await paShot(page, `${paEngine(page)}-${tag}-sheet`);
    // Review fix: a tap on the dimmed screen closes the sheet and stops there — the terminal under it gets no pointerdown or
    // click (it would take focus and raise the keyboard), and the view stays open.
    const tapAt = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="workroom-session-view"]');
      const sheet = v.querySelector('[data-testid="workroom-session-view-tools"]').getBoundingClientRect();
      const under = v.querySelector('.ai-terminal-session-view-scroll'), r = under.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(Math.max(r.top + 8, Math.min(sheet.top - 20, r.top + r.height / 3)));
      window.__underHits = [];
      for (const type of ['pointerdown', 'mousedown', 'click']) under.addEventListener(type, () => window.__underHits.push(type), true);
      return { x, y, top: document.elementFromPoint(x, y)?.className ?? '' };
    });
    if (!/workroom-phone-sheet-backdrop/.test(String(tapAt.top))) fail(`the dimmed screen is not a backdrop element (${tapAt.top})`);
    const focusBefore = await page.evaluate(() => document.activeElement?.tagName);
    await page.mouse.click(tapAt.x, tapAt.y);
    await sheet.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => fail('a tap on the backdrop did not close the sheet'));
    const hits = await page.evaluate(() => window.__underHits);
    if (hits.length) fail(`the backdrop tap reached the terminal under it (${hits.join(', ')})`);
    if (await page.evaluate(() => document.activeElement?.tagName) === 'TEXTAREA' && focusBefore !== 'TEXTAREA') fail('the backdrop tap focused a text field (the keyboard would come up)');
    if (!(await view.count())) fail('the backdrop tap closed the session view');
    await more.click();
    await sheet.waitFor({ state: 'visible', timeout: 5_000 });
    const end = sheet.getByTestId('workroom-sheet-end');
    if (!(await inViewport(end))) fail('세션 종료 needs a scroll');
    await end.click();
    const confirm = page.getByRole('button', { name: '저장 없이 종료', exact: true });
    await confirm.waitFor({ timeout: 5_000 }).catch(() => fail('세션 종료 did not open the confirm'));
    if (!(await confirm.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }))) fail('the confirm button needs a scroll');
    await paShot(page, `${paEngine(page)}-${tag}-end-confirm`);
    // Three taps would end it (⋯ → 세션 종료 → this button); the case backs out instead.
    await page.getByRole('button', { name: '취소', exact: true }).click();
    // Build 4048 audit, D18: while the footer's own 「지금 기억하기」 request is on its way, the footer's 세션 종료 is off. The sheet's
    // row pressed it blind: the sheet closed and nothing else happened. It now says so, and opens the confirm once the Mac answered.
    await confirm.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('취소 left the confirm open'));
    mac.state.saveDelayMs = 4_000;
    await view.getByTestId('workroom-memory-chip').click();
    await view.getByTestId('workroom-save-now').click();
    await more.click();
    await sheet.waitFor({ state: 'visible', timeout: 5_000 });
    if (await end.isDisabled()) fail('the sheet row is off during the save request (the case needs it pressed)');
    await end.click();
    const said = view.getByTestId('workroom-notice');
    await said.waitFor({ timeout: 3_000 }).catch(() => fail('세션 종료 during a 기억하기 request closed the sheet and said nothing'));
    if (await said.count()) {
      const words = await said.innerText();
      if (!words.includes('기억하기 요청을 보내는 중') || !words.includes('세션은 계속 실행 중입니다')) fail(`the notice says ${JSON.stringify(words)}`);
      if (!(await said.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= (window.visualViewport?.height ?? innerHeight); }))) fail('the notice is off screen');
    }
    if (await sheet.isVisible()) fail('the sheet stayed open over the notice');
    if (await confirm.count()) fail('the confirm opened while the footer button was off');
    if (mac.state.saves.length) fail('the Mac answered the save before the tap (the case did not hold it back)');
    await paShot(page, `${paEngine(page)}-${tag}-end-during-save`);
    // The Mac answered: the same row opens the confirm, which words the save still running by itself.
    await page.waitForFunction(() => { const button = document.querySelector('[data-testid="workroom-session-view"] [data-testid="workroom-session-close"]'); return !!button && !button.disabled; }, null, { timeout: 10_000 })
      .catch(() => fail('the footer 세션 종료 stayed off after the Mac answered the save'));
    mac.state.saveDelayMs = 0;
    await more.click();
    await sheet.waitFor({ state: 'visible', timeout: 5_000 });
    await end.click();
    await confirm.waitFor({ timeout: 5_000 }).catch(() => fail('세션 종료 did not open the confirm after the save request was answered'));
    await page.getByRole('button', { name: '취소', exact: true }).click();
  });

  // 「새 출력 ↓」 sits at the bottom right just above the composer, off the text.
  await reviewCase(`pa-pill-${tag}`, size, {}, async ({ page, mac, rows, view, fail }) => {
    await rows.first().click();
    await view.waitFor();
    const pre = view.getByTestId('workroom-readable-screen');
    await pre.waitFor({ timeout: 8_000 });
    // Enough to scroll: the remote screen is a fixed grid, so the text grows only with a bigger font (as readable-bottom does).
    for (let i = 0; i < 6 && await pre.evaluate(el => el.scrollHeight <= el.clientHeight + 60); i++) { await press(view.getByTestId('workroom-font-increase')); await page.waitForTimeout(150); }

    // A person's scroll up (twice: the first scroll event after a resize only re-measures the box).
    for (let i = 0; i < 2; i++) { await pre.evaluate(el => { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); }); await page.waitForTimeout(150); }
    if (await pre.evaluate(el => el.scrollHeight <= el.clientHeight + 4)) { notes.push(`pa-pill ${tag}: the readable screen does not scroll`); }
    mac.state.chunks.push({ seq: mac.state.chunks.length + 1, text: '\r\n  newest: 새 출력\r\n› ' });
    const pill = view.getByTestId('workroom-readable-new-output');
    await pill.waitFor({ timeout: 8_000 }).catch(() => fail('no 「새 출력 ↓」 after output arrived while scrolled up'));
    if (!(await pill.count())) return;
    const g = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="workroom-session-view"]');
      const pill = v.querySelector('[data-testid="workroom-readable-new-output"]').getBoundingClientRect();
      const text = v.querySelector('[data-testid="workroom-readable-screen"]').getBoundingClientRect();
      const composer = v.querySelector('[data-testid="workroom-command-composer"]').getBoundingClientRect();
      return { pill: { top: pill.top, bottom: pill.bottom, left: pill.left, right: pill.right }, text: { top: text.top, bottom: text.bottom, left: text.left, right: text.right }, composerTop: composer.top, width: innerWidth };
    });
    const overlaps = g.pill.left < g.text.right && g.pill.right > g.text.left && g.pill.top < g.text.bottom && g.pill.bottom > g.text.top;
    if (overlaps) fail(`the pill ${JSON.stringify(g.pill)} lies over the text ${JSON.stringify(g.text)}`);
    if (g.pill.bottom > g.composerTop + 0.5 || g.composerTop - g.pill.bottom > 16) fail(`the pill ends ${Math.round(g.composerTop - g.pill.bottom)}px above the composer (0–16 expected)`);
    if (g.pill.right < g.width - 40) fail('the pill is not at the right');
    await paShot(page, `${paEngine(page)}-${tag}-pill`);
    await pill.click();
    await pill.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('the pill stayed after it was tapped'));
  });

  if (size.width === 390) await reviewCase('pa-pending-write-offline-390x844', size, {}, async ({page, context, mac, view, fail, errors}) => {
    // Restore an existing controller record for a *running* session. No submission is made to create it here.
    const sessionId = SESS.long;
    const receipt = {id:'prior-request-001', storeId:'store-fixture1', epoch:'epoch-fixture1', revision:1, state:'unknown'};
    const storageKey = 'agentstoz:pending-submission:v1:' + encodeURIComponent(mac.ids.host) + ':' + sessionId;
    await page.locator(ROWS + '[data-session-id="' + SESS.ops + '"]').click();
    await view.getByTestId('workroom-session-view-back').click();
    await view.waitFor({state:'detached'});
    await page.evaluate(({key, record}) => sessionStorage.setItem(key, JSON.stringify(record)), {key:storageKey, record:{id:receipt.id, sessionId, receipt}});
    mac.state.trackSubmissionWrites = true;
    mac.state.receipts.set(receipt.id, receipt);
    await page.locator(ROWS + '[data-session-id="' + sessionId + '"]').click();
    const banner = view.getByTestId('workroom-submission-recovery');
    await banner.waitFor({timeout:20_000}).catch(() => {throw Error('The running session did not restore its earlier submission receipt');});
    const pending = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) || 'null'), storageKey);
    const checkReceipt = async () => {
      const current = await pending();
      if (current?.id !== receipt.id || current.receipt?.state !== 'unknown') fail('the uncertain receipt was cleared or replaced');
      if (!await banner.isVisible() || !/자동으로 다시 보내지 않습니다/.test(await banner.innerText())) fail('the previously submitted request lost its caution');
      if (mac.state.unexpectedSubmissionWrite || mac.state.submissions.length || mac.state.inputRequests) fail('the phone replayed the pending request');
    };
    await checkReceipt();
    await goOfflineDuringScreenRead(page, context, mac);
    await view.getByTestId('workroom-session-view-offline').waitFor();
    // Leave one read retry in flight alongside the independent writing receipt.
    await page.waitForTimeout(2_500);
    if (await view.getByTestId('workroom-session-view-error').count()) fail('the read failure grew a second red alert beside the saved receipt');
    await checkReceipt();
    mac.state.holdScreenRead = null;
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await view.getByTestId('workroom-session-view-offline').waitFor({state:'detached'});
    await checkReceipt();
    // Reopen the same portal from its sealed host and stored receipt, without another discovery of the old write.
    const firstReloadError = errors.length;
    await page.reload({waitUntil:'commit'});
    if (paEngine(page) === 'webkit') {
      // WebKit can report a cancelled poll from the previous document as a CORS error before the new document commits.
      // Only the fixture's receive and acknowledgement RPCs are expected to be cancelled at this boundary.
      const prefix = `/${SUPABASE}/rest/v1/rpc/portmgr_remote_control_controller_`;
      const cancelled = ['receive_messages', 'ack_messages'].map(op => `${prefix}${op} due to access control checks.`);
      for (let i = errors.length - 1; i >= firstReloadError; i--) {
        if (cancelled.includes(errors[i])) errors.splice(i, 1);
      }
    }
    await view.waitFor({timeout:20_000}).catch(() => {throw Error('The session did not reopen after the portal reloaded');});
    await banner.waitFor({timeout:20_000}).catch(() => {throw Error('The reopened session lost its earlier submission receipt');});
    await checkReceipt();
  });

  // Offline: an 「오프라인」 chip in the header, the composer says it waits for the connection, and 전송 is off.
  await reviewCase(`pa-offline-${tag}`, size, {}, async ({ page, context, mac, rows, view, fail }) => {
    await rows.first().click();
    await view.waitFor();
    await view.getByLabel('워크룸 입력').fill('연결되면 보낼 글');
    const inputs = mac.state.inputRequests, submissions = mac.state.submissions.length;
    await goOfflineDuringScreenRead(page, context, mac);
    await view.getByTestId('workroom-session-view-offline-chip').waitFor({ timeout: 5_000 }).catch(() => fail('no 「오프라인」 chip in the header'));
    const chip = await view.getByTestId('workroom-session-view-offline-chip').evaluate(el => ({ text: el.textContent, inHeader: !!el.closest('.ai-terminal-session-view-bar') })).catch(() => null);
    if (!chip || chip.text !== '오프라인' || !chip.inHeader) fail(`the offline chip is ${JSON.stringify(chip)}`);
    // It stays clear of the session switcher's chevron (the select's last 24px).
    const clash = await view.getByTestId('workroom-session-view-offline-chip').evaluate(el => {
      const sw = el.closest('.ai-terminal-session-view-title')?.querySelector('.ai-terminal-session-switcher select');
      return sw ? el.getBoundingClientRect().right - (sw.getBoundingClientRect().right - 24) : -1;
    }).catch(() => -1);
    if (clash > 0.5) fail(`the offline chip runs ${Math.round(clash)}px into the switcher's chevron`);
    const send = view.getByRole('button', { name: '현재 세션에 전송' });
    if (!(await send.isDisabled())) fail('전송 stays enabled offline');
    const placeholder = await view.getByLabel('워크룸 입력').getAttribute('placeholder');
    if (placeholder !== '연결되면 보낼 수 있어요') fail(`the offline placeholder reads ${JSON.stringify(placeholder)}`);
    const banner = await view.getByTestId('workroom-session-view-offline').evaluate(el => ({ lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight || '20')) , h: el.getBoundingClientRect().height })).catch(() => null);
    if (!banner || banner.h > 44) fail(`the offline banner is not one line (${banner ? Math.round(banner.h) : 0}px)`);
    await view.getByLabel('워크룸 입력').press('Enter');
    await page.waitForTimeout(800);
    if (mac.state.inputRequests !== inputs || mac.state.submissions.length !== submissions) fail('something was sent or queued while offline');
    // Review fix: one offline message, not three — no red network error or VOC buttons under the one-line banner (after a
    // background poll has failed offline too).
    await page.waitForTimeout(2_500);
    const status = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="workroom-session-view"] .ai-terminal-session-view-status');
      return box ? { h: box.getBoundingClientRect().height, text: box.innerText, voc: [...box.querySelectorAll('button')].filter(b => /VOC/.test(b.textContent || '')).length } : null;
    });
    if (status && /인터넷에 연결되어 있지 않|휴대폰이 오프라인/.test(status.text)) fail(`the offline view repeats the network error: ${status.text.replace(/\s+/g, ' ').slice(0, 120)}`);
    if (status?.voc) fail(`the offline view offers ${status.voc} VOC button(s): ${status.text.slice(0, 200)}`);
    if (status && status.h > 48) fail(`the offline status takes ${Math.round(status.h)}px (one line expected)`);
    await paShot(page, `${paEngine(page)}-${tag}-offline`);
    mac.state.holdScreenRead = null;
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await view.getByTestId('workroom-session-view-offline-chip').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => fail('the chip stayed after the network came back'));
    if (await send.isDisabled()) fail('전송 stayed off after the network came back');
    if (mac.state.submissions.length !== submissions) fail('the network coming back sent the draft by itself');
  });

  // 「새 작업」: the request box first and focused, project and AI as two 44px rows, 「승인 묻지 않기」 a switch row that keeps
  // its value, one 「시작」. The overview keeps 종료된 세션 보기 in one 「더보기」 row; 세션 기억하기… sits in the portal's 「더보기」 (uxp-pb).
  await reviewCase(`pa-new-task-${tag}`, size, {}, async ({ page, view, fail }) => {
    const more = page.getByTestId('workroom-overview-more');
    await more.waitFor({ timeout: 10_000 }).catch(() => fail('no 「더보기」 row under the session list'));
    if (await page.getByRole('button', { name: /종료된 세션 보기/ }).isVisible()) fail('종료된 세션 보기 shows outside 「더보기」');
    await more.click();
    await page.getByRole('button', { name: /종료된 세션 보기/ }).waitFor({ timeout: 5_000 }).catch(() => fail('「더보기」 does not hold 종료된 세션 보기'));
    // With the portal's own 「더보기」 slot (uxp-pb) the context actions live there, once; the overview row keeps only 종료된 세션 보기.
    if (await more.locator('xpath=..').getByTestId('workroom-remote-remember-session').count()) fail('세션 기억하기… is in the overview 「더보기」 although the portal holds it');
    const portalMore = page.getByTestId('remote-workroom-more-session-actions');
    if (await portalMore.getByTestId('workroom-remote-remember-session').count() !== 1) fail('the portal 「더보기」 does not hold 세션 기억하기… once');
    if (await page.getByTestId('workroom-remote-remember-session').count() !== 1) fail('세션 기억하기… is drawn more than once');
    const opener = page.getByTestId('workroom-new-task');
    if (/첨부 \d/.test(await opener.innerText())) fail('「새 작업」 carries an attachment count');
    await opener.click();
    const sheet = page.getByTestId('workroom-new-task-sheet');
    await sheet.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'workroom-new-task-request', null, { timeout: 3_000 })
      .catch(() => fail('the request box is not focused when the sheet opens'));
    const first = await sheet.evaluate(el => el.querySelector('input, select, textarea')?.getAttribute('data-testid') ?? el.querySelector('input, select, textarea')?.getAttribute('aria-label'));
    if (first !== 'workroom-new-task-request') fail(`the first form control of the sheet is ${first}, not the request`);
    const rowsBox = await sheet.evaluate(el => [...el.querySelectorAll('select[aria-label="터미널 프로젝트"], select[aria-label="터미널 AI"]')].map(s => Math.round(s.getBoundingClientRect().height)));
    if (rowsBox.length !== 2 || rowsBox.some(h => h < 44 || h > 60)) fail(`project and AI are not two compact 44px rows (${rowsBox.join(', ')})`);
    const toggle = sheet.getByRole('switch', { name: '승인 묻지 않기' });
    if (!(await toggle.count())) fail('no 「승인 묻지 않기」 switch row');
    else {
      const before = await toggle.isChecked();
      const stored = await page.evaluate(() => { for (const key of Object.keys(sessionStorage)) if (key.startsWith('agentstoz-terminal-bypass:')) return sessionStorage.getItem(key); return null; });
      // The value and its default are the panel's own (on unless this tab stored 'false'), untouched by the new row.
      const expected = stored === null ? true : stored !== 'false';
      if (before !== expected) fail(`the switch reads ${before}, the panel's value is ${expected}`);
      const row = await sheet.getByTestId('workroom-launch-options').boundingBox();
      if (!row || row.height < 43.5) fail('the switch row is under 44px');
      await sheet.getByTestId('workroom-bypass-info').click();
      await sheet.getByTestId('workroom-bypass-help').waitFor({ timeout: 3_000 }).catch(() => fail('ⓘ shows no explanation'));
      if (await toggle.isChecked() !== before) fail('ⓘ changed the switch');
    }
    const start = await sheet.getByTestId('workroom-new-task-start').innerText();
    if (start.trim() !== '시작') fail(`the start button reads ${JSON.stringify(start.trim())}`);
    await sheet.getByLabel('터미널에 전달할 작업').fill('요청을 먼저 적습니다');
    if ((await sheet.getByTestId('workroom-new-task-start').innerText()).trim() !== '시작') fail('the start label changed with a request');
    // Review fix: the attachment reason wraps in full (a phone shows no title), and the project's name is not cut at 60%.
    const attachOff = sheet.getByTestId('workroom-new-task-attach-off');
    if (await attachOff.count()) {
      const a = await attachOff.evaluate(el => ({ ws: getComputedStyle(el).whiteSpace, cut: el.scrollWidth > el.clientWidth + 1, ellipsis: getComputedStyle(el).textOverflow }));
      if (a.ws === 'nowrap' || a.cut || a.ellipsis === 'ellipsis') fail(`the attachment reason is cut to one line (${JSON.stringify(a)})`);
    }
    const widths = await sheet.evaluate(el => { const sel = el.querySelector('select[aria-label="터미널 프로젝트"]'), body = el.querySelector('.ai-terminal-new-task-fields');
      return { sel: sel?.getBoundingClientRect().width ?? 0, body: body?.getBoundingClientRect().width ?? 1 }; });
    if (widths.sel < widths.body * 0.85) fail(`the project select is ${Math.round(widths.sel)}px of ${Math.round(widths.body)}px (its name gets cut)`);
    await paPageRules(page, 'new-task', fail);
    const small = await page.evaluate(() => window.__layout.smallTargets(['[data-testid="workroom-new-task-sheet"]'], false).small);
    if (small.length) fail(`new-task targets under 44px: ${small.join(' · ')}`);
    await paShot(page, `${paEngine(page)}-${tag}-new-task`);
    await sheet.getByLabel('터미널에 전달할 작업').fill('');
    await page.getByTestId('workroom-new-task-close').click();
  });
}

// A desktop browser window at 600px (a fine pointer) opens sessions full screen too. Widening it closes the view; after
// narrowing again, one browser back closes the next view (the back of the widening was not counted and swallowed one).
await reviewCase('narrow-window-600x900', { width: 600, height: 900 }, { touch: false }, async ({ page, rows, view, fail }) => {
  await rows.nth(0).click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  await page.setViewportSize({ width: 1280, height: 900 });
  if (!(await until(async () => !(await view.count()), 5_000))) { fail('widening the window did not close the session view'); return; }
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 600, height: 900 });
  await page.waitForTimeout(500);
  await rows.nth(1).click({ timeout: 10_000 });
  await view.waitFor({ timeout: 10_000 });
  await page.goBack({ waitUntil: 'commit' }).catch(() => page.evaluate(() => history.back()));
  if (!(await until(async () => !(await view.count()), 3_000))) fail('one browser back did not close the session view after the window was widened and narrowed again');
  const state = await page.evaluate(() => history.state);
  if (state?.workroomSessionView) fail('back left the page on a session view entry');
});

// A desktop browser (a fine pointer, 1280×900): the Workroom is unchanged — the terminal stays inline, nothing covers
// the page and opening a session does not touch history.
if (process.env.PHONE_LAYOUT_DESKTOP !== '0') for (const engineName of engines) {
  const browser = await (engineName === 'webkit' ? webkit : chromium).launch();
  const where = `${engineName} desktop 1280×900`;
  const fail = message => failures.push(`${where}: ${message}`);
  try {
    const { context, page, errors, foreign } = await openPortal(browser, engineName, { width: 1280, height: 900 }, { touch: false });
    try {
      const pointer = await page.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, narrow: matchMedia('(max-width: 640px)').matches }));
      if (pointer.coarse || pointer.narrow) fail(`the desktop context is not a desktop (${JSON.stringify(pointer)})`);
      // ?tab=workroom opens the Workroom itself (w11): the rows come without the pane button.
      const row = page.locator(ROWS).first();
      try { await row.waitFor({ timeout: 15_000 }); }
      catch { fail('?tab=workroom did not open the Workroom'); await press(page.getByRole('button', { name: '대화 세션', exact: true })); await row.waitFor({ timeout: 15_000 }); }
      const length = await page.evaluate(() => history.length);
      await row.click();
      await page.locator('.remote-workroom-content [data-testid="workroom-command-composer"]').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(800);
      const d = await page.evaluate(() => ({
        view: !!document.querySelector('[data-testid="workroom-session-view"]'), back: !!document.querySelector('[data-testid="workroom-session-view-back"]'),
        surface: !!document.querySelector('.remote-workroom-content .ai-terminal-surface'), xterm: document.querySelectorAll('.remote-workroom-content .xterm').length,
        length: history.length, state: history.state, nav: window.__layout.hitsSelf(document.querySelector('nav.workspace-navigation button')).ok,
      }));
      if (d.view || d.back) fail('a desktop browser opened the full-screen session view');
      if (!d.surface || !d.xterm) fail('the terminal is no longer inline on a desktop browser');
      if (d.length !== length || d.state?.workroomSessionView) fail('opening a session on a desktop browser touched history');
      if (!d.nav) fail('the bottom navigation is covered on a desktop browser');
      if (shots) await page.screenshot({ path: `${shots}/${engineName}-desktop-1280x900-session.png`, fullPage: engineName === 'webkit' });
      if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
      if (foreign.length) fail(`requests left the page: ${[...new Set(foreign)].join(', ')}`);
      console.log(`${where}: checked (pointer fine)`);
    } catch (error) {
      fail(`step failed — ${String(error.message).split('\n')[0]}`);
    } finally { await context.close(); }
  } finally { await browser.close(); }
}

// Mission 7 (2026-12-01): 「마지막 답만」 in the phone's 읽기 보기 — the latest Claude Code reply block from the rows the phone already
// holds: no extra read, no input, no resize; prose wraps (keep-all), a long code row pans sideways in its own block; the
// person's 「전체」 survives a reload; a screen whose reply start the phone cannot find shows everything and says so.
// PHONE_LAYOUT_REVIEW=lr- runs only these (tests/workroom-last-reply.e2e.mjs does that).
const LR_RULE = '─'.repeat(100);
const LR_SCREEN = '\x1b[2J\x1b[H❯ 휴대폰에서 마지막 답만 보기를 확인해 주세요\r\n\r\n⏺ 이전 답: 이 줄은 마지막 답이 아닙니다 EARLIER_REPLY\r\n\r\n'
  + '⏺ Read(src/workroomLastReply.ts)\r\n  ⎿  Read 80 lines\r\n\r\n'
  + '⏺ 마지막 답입니다. 휴대폰에서 읽기 편하도록 이 문단은 화면 폭에 맞춰 줄바꿈되어야 하고 한글 낱말은 중간에서 끊기지 않아야 합니다.\r\n\r\n'
  + '      const reallyLongIdentifierName = computeSomethingVeryLong(alpha, beta, gamma, delta, epsilon, zeta, eta);\r\n\r\n'
  + '  끝 문장입니다 LAST_REPLY_END\r\n\r\n✻ Churned for 12s\r\n\r\n' + LR_RULE + '\r\n❯ \r\n' + LR_RULE + '\r\n  ⏸ manual mode on · ? for shortcuts';
const lrShot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/lr-${name}.png` }).catch(() => {}); };
for (const size of [{ width: 390, height: 844 }, { width: 430, height: 932 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`lr-reading-${tag}`, size, {}, async ({ page, mac, view, fail, errors }) => {
    const engine = page.context().browser()?.browserType().name() ?? 'engine';
    mac.state.chunks.push({ seq: 2, text: LR_SCREEN });
    const resizes = mac.state.resizes.length, inputs = mac.state.inputRequests, submissions = mac.state.submissions.length;
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const pre = view.getByTestId('workroom-readable-screen');
    if (!(await until(async () => (await pre.getAttribute('data-showing').catch(() => '')) === 'last-reply', 10_000))) { fail('a Claude session with no saved choice did not open on 「마지막 답만」'); await lrShot(page, `${engine}-${tag}-failed`); return; }
    await page.waitForTimeout(500);
    const text = await pre.innerText();
    for (const want of ['마지막 답입니다.', 'computeSomethingVeryLong', 'LAST_REPLY_END']) if (!text.includes(want)) fail(`the last reply misses 「${want}」`);
    for (const gone of ['EARLIER_REPLY', 'Read(src', 'Churned', 'manual mode', '보기를 확인해 주세요']) if (text.includes(gone)) fail(`「마지막 답만」 shows 「${gone}」, which is not the last reply`);
    // r9: this Mac's CLI has no recorded answer (null), so the cut block shows and says why it is a screen cut.
    {const note = view.getByTestId('workroom-readable-scope-note');
     if (!(await until(async () => (await note.count()) > 0, 5_000))) fail('a screen-cut reply does not say why the recorded answer was not used');
     else if ((await note.innerText()) !== 'AI 기록에서 답을 찾지 못했습니다. 화면에서 잘라 보여줍니다.') fail(`the screen-cut note reads ${JSON.stringify(await note.innerText())}`);
     if ((await pre.getAttribute('data-source')) !== 'screen') fail(`the cut block is marked ${await pre.getAttribute('data-source')}`);
     if (!mac.state.replyRequests.some(r => r.sessionId === SESS.long)) fail('the phone did not ask the Mac for the recorded answer');}
    const g = await page.evaluate(() => {
      const view = document.querySelector('[data-testid="workroom-session-view"]');
      const pre = view.querySelector('[data-testid="workroom-readable-screen"]');
      const code = pre.querySelector('.ai-terminal-readable-block--code');
      const prose = [...pre.querySelectorAll('.ai-terminal-readable-block--prose')].find(el => el.textContent.includes('마지막 답입니다'));
      const buttons = [...view.querySelectorAll('[data-testid^="workroom-readable-scope-"]')].filter(el => el.tagName === 'BUTTON').map(el => { const r = el.getBoundingClientRect(); return { h: r.height, w: r.width, pressed: el.getAttribute('aria-pressed'), text: el.textContent }; });
      const bar = view.querySelector('[data-testid="workroom-readable-scope"]').getBoundingClientRect(), box = pre.getBoundingClientRect();
      // Words of the prose that fit a line must not break inside (the keep-all rule): compare each word's line boxes.
      const split = [];
      if (prose) { const node = prose.firstChild; const words = prose.textContent.split(' '); let at = 0;
        for (const word of words) { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + word.length); at += word.length + 1;
          const tops = new Set([...range.getClientRects()].map(r => Math.round(r.top))); if (tops.size > 1) split.push(word); } }
      return { codeScroll: code ? code.scrollWidth - code.clientWidth : -1, codeWs: code ? getComputedStyle(code).whiteSpace : '', proseLines: prose ? Math.round(prose.getBoundingClientRect().height / parseFloat(getComputedStyle(pre).lineHeight)) : 0,
        sideways: pre.scrollWidth - pre.clientWidth, page: document.documentElement.scrollWidth - innerWidth, buttons, overlap: bar.bottom > box.top + 0.5, split,
        screen: view.querySelector('.ai-terminal-screen').getBoundingClientRect().toJSON() };
    });
    if (g.codeScroll <= 0 || g.codeWs !== 'pre') fail(`the long code row does not pan sideways in its own block (overflow ${g.codeScroll}, white-space ${g.codeWs})`);
    if (g.proseLines < 2) fail('the reply paragraph did not wrap to the phone');
    if (g.split.length) fail(`prose words break inside: ${g.split.join(' · ')}`);
    if (g.sideways > 1 || g.page > 1) fail(`the reading box (${g.sideways}px) or the page (${g.page}px) scrolls sideways`);
    if (g.buttons.length !== 2 || g.buttons.some(b => b.h < 43.5 || b.w < 43.5)) fail(`scope buttons: ${JSON.stringify(g.buttons)}`);
    if (g.buttons.find(b => b.text === '마지막 답만')?.pressed !== 'true') fail('「마지막 답만」 is not pressed');
    if (g.overlap) fail('the scope bar covers the reading text');
    await lrShot(page, `${engine}-${tag}-last`);
    // 「전체」: the whole reading view, remembered on this device; the terminal under it keeps its size; nothing goes to the Mac.
    await view.getByTestId('workroom-readable-scope-all').click();
    if (!(await until(async () => (await pre.getAttribute('data-showing')) === 'all', 3_000))) fail('「전체」 did not show the whole view');
    if (!(await pre.innerText()).includes('EARLIER_REPLY')) fail('「전체」 does not show the earlier reply');
    if (await page.evaluate(() => localStorage.getItem('portmanager-workroom-readable-scope')) !== 'all') fail('「전체」 was not remembered');
    // The tapped (hovered) button keeps the bar's accent text — the generic hover ink is dark in the light theme (found in a screenshot).
    const colors = await view.locator('[data-testid="workroom-readable-scope"] button').evaluateAll(els => els.map(el => getComputedStyle(el).color));
    if (new Set(colors).size !== 1) fail(`the scope buttons' text colours differ after a tap: ${colors.join(' / ')}`);
    const after = await view.locator('.ai-terminal-screen').evaluate(el => el.getBoundingClientRect().toJSON());
    if (Math.abs(after.width - g.screen.width) > 0.5 || Math.abs(after.height - g.screen.height) > 0.5) fail('switching the scope changed the terminal box');
    await lrShot(page, `${engine}-${tag}-all`);
    await page.reload();
    if (!(await until(async () => (await view.count()) > 0, 25_000))) { fail('the reload did not reopen the session'); return; }
    if (!(await until(async () => (await pre.getAttribute('data-showing').catch(() => '')) === 'all' && (await pre.innerText().catch(() => '')).includes('EARLIER_REPLY'), 10_000))) fail('the 「전체」 choice did not survive a reload');
    await view.getByTestId('workroom-readable-scope-last').click();
    if (!(await until(async () => (await pre.getAttribute('data-showing')) === 'last-reply', 3_000))) fail('「마지막 답만」 did not come back');
    for (let i = errors.length - 1; i >= 0; i--) if (/due to access control checks/.test(errors[i])) errors.splice(i, 1);
    if (mac.state.resizes.length !== resizes) fail('only reading the session resized the PTY');
    if (mac.state.inputRequests !== inputs || mac.state.submissions.length !== submissions) fail('reading or switching the scope sent something to the Mac');
  });

  // r9: the Mac sends the CLI's recorded answer of the latest request — it is shown as is, ahead of the screen cut, with no
  // note; an answer to an earlier request is not; an older Mac's refusal falls back to the cut with the reason.
  await reviewCase(`lr-recorded-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = page.context().browser()?.browserType().name() ?? 'engine';
    mac.state.chunks.push({ seq: 2, text: LR_SCREEN });
    mac.state.lastReply = { text: '기록된 마지막 답입니다 RECORDED_REPLY\n\n```sh\nbun run verify --only workroom-last-reply-structured-and-a-long-tail\n```\n끝.', truncated: false, completedAt: new Date().toISOString(), current: true };
    const inputs = mac.state.inputRequests, submissions = mac.state.submissions.length, resizes = mac.state.resizes.length;
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const pre = view.getByTestId('workroom-readable-screen');
    if (!(await until(async () => (await pre.getAttribute('data-source').catch(() => '')) === 'structured', 10_000))) { fail('the recorded answer did not replace the screen cut'); await lrShot(page, `${engine}-${tag}-recorded-failed`); return; }
    const text = await pre.innerText();
    if (!text.includes('RECORDED_REPLY') || !text.includes('bun run verify')) fail('the recorded answer is not shown whole');
    for (const gone of ['LAST_REPLY_END', 'EARLIER_REPLY', 'Churned']) if (text.includes(gone)) fail(`the recorded answer view shows the screen's 「${gone}」`);
    if (await view.getByTestId('workroom-readable-scope-note').count()) fail('the recorded answer shows a fallback note');
    if ((await pre.getAttribute('aria-label')) !== 'AI가 기록한 마지막 답') fail('the recorded answer is not named as such');
    const g = await pre.evaluate(el => ({ sideways: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - innerWidth, code: el.querySelector('.ai-terminal-readable-block--code')?.scrollWidth > el.querySelector('.ai-terminal-readable-block--code')?.clientWidth }));
    if (g.sideways > 1 || g.page > 1) fail(`the recorded answer scrolls sideways (${g.sideways}px box, ${g.page}px page)`);
    if (!g.code) fail('the recorded answer\'s code block does not pan in its own block');
    await lrShot(page, `${engine}-${tag}-recorded`);
    // A newer request went in: the record's answer is the earlier one, so the screen cut shows and says why.
    // r9 fix: the held answer leaves the box as soon as the screen moves — before the phone asks the Mac again (it waits
    // for the cut to be still for 1.2 s), never after that round trip.
    mac.state.lastReply = { ...mac.state.lastReply, current: false };
    const askedBefore = mac.state.replyRequests.length;
    mac.state.chunks.push({ seq: 3, text: LR_SCREEN.replace('LAST_REPLY_END', 'LAST_REPLY_END NEWER_TURN') });
    let askedAtFlip = -1;
    if (!(await until(async () => { const flipped = (await pre.getAttribute('data-source').catch(() => '')) === 'screen'; if (flipped) askedAtFlip = mac.state.replyRequests.length; return flipped; }, 10_000))) fail('an answer to an earlier request stayed on screen as the latest');
    else {
      if (askedAtFlip !== askedBefore) fail(`the earlier recorded answer stayed shown as the latest until the Mac answered again (${askedAtFlip - askedBefore} re-ask(s) first)`);
      if ((await pre.innerText()).includes('RECORDED_REPLY')) fail('the screen cut still shows the earlier recorded answer');
      const want = '이번 요청의 답은 아직 AI 기록에 없습니다. 화면에서 잘라 보여줍니다.';
      if (!(await until(async () => (await view.getByTestId('workroom-readable-scope-note').innerText().catch(() => '')) === want, 10_000))) fail('the stale-record note is wrong');
    }
    if (mac.state.inputRequests !== inputs || mac.state.submissions.length !== submissions || mac.state.resizes.length !== resizes) fail('asking for the recorded answer sent something to the Mac or resized it');
  });

  await reviewCase(`lr-old-mac-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    mac.state.chunks.push({ seq: 2, text: LR_SCREEN });
    mac.state.lastReply = 'old';
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const pre = view.getByTestId('workroom-readable-screen'), note = view.getByTestId('workroom-readable-scope-note');
    if (!(await until(async () => (await note.count()) > 0, 10_000))) { fail('an older Mac\'s refusal is not explained'); return; }
    if (!(await note.innerText()).startsWith('이 Mac은 AI 기록의 답을 보내지 않습니다')) fail(`the older-Mac note reads ${JSON.stringify(await note.innerText())}`);
    if ((await pre.getAttribute('data-source')) !== 'screen' || !(await pre.innerText()).includes('LAST_REPLY_END')) fail('an older Mac does not fall back to the screen cut');
    const asked = mac.state.replyRequests.length;
    mac.state.chunks.push({ seq: 3, text: LR_SCREEN.replace('LAST_REPLY_END', 'LAST_REPLY_END NEWER_TURN') });
    await page.waitForTimeout(2_500);
    if (mac.state.replyRequests.length !== asked) fail('the phone kept asking an older Mac that refused the action');
  });

  // A Codex session showing a screen with no Codex reply start: 「마지막 답만」 shows everything and says why — no invented block.
  await reviewCase(`lr-fallback-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = page.context().browser()?.browserType().name() ?? 'engine';
    mac.state.chunks.push({ seq: 2, text: LR_SCREEN });
    await page.locator(`${ROWS}[data-session-id="${SESS.ops}"]`).click();
    await view.waitFor();
    const pre = view.getByTestId('workroom-readable-screen');
    const note = view.getByTestId('workroom-readable-scope-note');
    if (!(await until(async () => (await note.count()) > 0, 10_000))) { fail('no note when the reply start cannot be found'); return; }
    if (!/전체를 보여줍니다/.test(await note.innerText())) fail(`the note reads ${JSON.stringify(await note.innerText())}`);
    if ((await pre.getAttribute('data-showing')) !== 'all') fail('the fallback does not show the whole view');
    const text = await pre.innerText();
    if (!text.includes('EARLIER_REPLY') || !text.includes('LAST_REPLY_END')) fail('the fallback does not show the whole screen');
    if ((await view.getByTestId('workroom-readable-scope-last').getAttribute('aria-pressed')) !== 'true') fail('the default for Codex is not 「마지막 답만」');
    const n = await note.boundingBox(), p = await pre.boundingBox();
    if (!n || !p || n.width > p.width + 0.5) fail('the note is wider than the reading box');
    await lrShot(page, `${engine}-${tag}-fallback`);
  });
}

// r11 (2026-12-01): 「대화」 — the phone shows the turns the Mac recorded (request, time, duration, outcome, the CLI's recorded
// answer, changed-file count), newest at the bottom, over the terminal box; the existing answer buttons stay under it while
// the AI waits; a turn jumps to its request in the terminal; an older Mac's refusal is stated on screen.
// PHONE_LAYOUT_REVIEW=conversation runs only these.
const CV_SCREEN = '\x1b[2J\x1b[H› 휴대폰 대화 보기를 점검해 주세요\r\n\r\n• 점검했습니다. 대화 보기는 요청과 답을 나눠 보여 줍니다.\r\n\r\n› 배포를 진행해 주세요\r\n\r\n계속할까요? 1. 예 2. 아니요\r\n';
const cvShot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/cv-${name}.png` }).catch(() => {}); };
// page.setViewportSize can resolve before WebKit has given the page the new size, and the session view takes its height from
// the visual viewport's resize. Under load that lag outlasted the reads after it: back at 390×844 the list's height was read as
// 148px — its height at 320×568 (424px at 390×844) — and the three resize checks below it failed (full matrix, 2026-12-07).
// Measure only once the page and the session view have the size that was set.
const cvViewportTaken = (page, size) => page.waitForFunction(({ width, height }) => {
  const view = document.querySelector('[data-testid="workroom-session-view"]');
  return innerWidth === width && innerHeight === height && !!view && Math.abs(view.getBoundingClientRect().height - height) < 1;
}, size, { timeout: 5_000 });
const cvConversation = () => {
  const at = Date.now() - 30 * 60_000;
  return { earlier: 2, turns: [
    { index: 3, request: '휴대폰 대화 보기를 점검해 주세요', startedAt: at, endedAt: at + 134_000, endExact: true, outcome: 'finished', files: 3,
      answer: '점검했습니다. 대화 보기는 요청과 답을 나눠 보여 줍니다. 휴대폰 폭에서 한글 낱말은 중간에서 끊기지 않아야 합니다.\n\n```sh\nbun test tests/workroom-phone-turns.test.ts --timeout 20000 --only-failures-and-a-very-long-tail\n```\n끝 CV_ANSWER_END', answerTruncated: false },
    { index: 4, request: '테스트만 다시 돌려 주세요', startedAt: at + 600_000, endedAt: at + 645_000, endExact: false, outcome: 'finished', files: 0, answer: null, answerTruncated: false },
    { index: 5, request: '배포를 진행해 주세요', startedAt: at + 1_200_000, endedAt: null, endExact: false, outcome: 'needs-answer', files: null, answer: null, answerTruncated: false },
  ] };
};
for (const size of [{ width: 390, height: 844 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`conversation-${tag}`, size, { fixture: { activity: activitySnapshot(Date.now() - 60_000) } }, async ({ page, mac, rows, view, fail }) => {
    const engine = page.context().browser()?.browserType().name() ?? 'engine';
    mac.state.chunks.push({ seq: 2, text: CV_SCREEN });
    mac.state.conversation = cvConversation();
    mac.state.conversationRuntime = true;
    mac.state.conversation.turns[0].runtime = {model:'gpt-6.2-astra',effort:'high'};
    mac.state.conversation.turns.find(turn => turn.index === 5).runtime = {model:'gpt-6.2-sol',effort:'medium'};
    await page.waitForFunction(id => document.querySelector('.remote-workroom-content .ai-terminal-session-list [role=tab]')?.getAttribute('data-session-id') === id, SESS.ops, { timeout: 15_000 });
    await rows.first().click();
    await view.waitFor();
    const inputs = mac.state.inputRequests, submissions = mac.state.submissions.length, resizes = mac.state.resizes.length;
    const toggle = view.getByTestId('workroom-conversation-toggle');
    await toggle.click();
    const list = view.getByTestId('workroom-conversation-list');
    if (!(await list.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('「대화」 did not show the recorded turns'); await cvShot(page, `${engine}-${tag}-failed`); return; }
    if (!mac.state.conversationRequests.some(r => r.sessionId === SESS.ops && r.action === 'workroom.turns.v4')) fail('the phone did not ask this Mac for the session’s versioned turns');
    const ownerLine = view.getByTestId('workroom-conversation-owner');
    const owner = await ownerLine.innerText();
    if (!owner.includes('아젠투지1호 MacBook Pro')) fail(`conversation owner does not name the selected host: ${owner}`);
    await page.setViewportSize({width:320,height:568});
    await cvViewportTaken(page, {width:320,height:568});
    const ownerClipped = await ownerLine.evaluate(el => el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis');
    if (ownerClipped) fail('the host and agent identity is clipped at 320px');
    await page.setViewportSize(size);
    await cvViewportTaken(page, size);
    const receipts = await list.getByTestId('workroom-conversation-runtime').allTextContents();
    if (receipts.length !== 2 || !receipts[0].includes('모델 gpt-6.2-astra') || !receipts[0].includes('추론 강도 high')) fail(`runtime receipts were missing or attached to another turn: ${receipts.join(' · ')}`);
    const liveReceipt = await list.locator('[data-index="5"]').getByTestId('workroom-conversation-runtime').innerText();
    if (!liveReceipt.includes('모델 gpt-6.2-sol') || !liveReceipt.includes('추론 강도 medium')) fail('the waiting turn did not show its own confirmed live runtime');
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') fail('the 「대화」 button does not say it is on');
    // Recorded turns can arrive before the live terminal read supplies the choices.
    await Promise.all([
      view.getByTestId('workroom-phone-answer-card').getByRole('button', { name: '1 · 예', exact: true }).waitFor({ timeout: 8_000 }),
      view.getByTestId('workroom-conversation-waiting').filter({ hasText: '아래 버튼으로 답하세요' }).waitFor({ timeout: 8_000 }),
    ]);
    const g = await page.evaluate(() => {
      const view = document.querySelector('[data-testid="workroom-session-view"]');
      const list = view.querySelector('[data-testid="workroom-conversation-list"]');
      const box = view.querySelector('[data-testid="workroom-conversation"]').getBoundingClientRect();
      const surface = view.querySelector('.ai-terminal-surface').getBoundingClientRect();
      const card = view.querySelector('[data-testid="workroom-phone-answer-card"]')?.getBoundingClientRect();
      const code = list.querySelector('.workroom-phone-conversation-block--code');
      const small = [...view.querySelectorAll('[data-testid="workroom-conversation"] button')].filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 43.5).map(b => b.textContent);
      return {
        indexes: [...list.querySelectorAll('[data-testid="workroom-conversation-turn"]')].map(li => Number(li.dataset.index)),
        atBottom: list.scrollHeight - list.clientHeight - list.scrollTop <= 2,
        text: list.innerText, waiting: view.querySelector('[data-testid="workroom-conversation-waiting"]')?.textContent ?? '',
        inside: box.left >= surface.left - 0.5 && box.right <= surface.right + 0.5 && box.top >= surface.top - 0.5 && box.bottom <= surface.bottom + 0.5,
        cardBelow: !!card && card.top >= box.bottom - 0.5, sideways: list.scrollWidth - list.clientWidth, page: document.documentElement.scrollWidth - innerWidth,
        codePans: !!code && code.scrollWidth > code.clientWidth, small,
      };
    });
    if (JSON.stringify(g.indexes) !== '[3,4,5]') fail(`turns are not oldest-to-newest: ${g.indexes.join(',')}`);
    if (!g.atBottom) fail('the list does not open at its newest turn (bottom)');
    for (const want of ['휴대폰 대화 보기를 점검해 주세요', 'CV_ANSWER_END', '파일 3개', '2분 14초', '완료', '약 45초', '변경 파일 없음', '답 필요', '이전 요청 2개'])
      if (!g.text.includes(want)) fail(`「대화」 does not show 「${want}」`);
    if (!g.text.includes('AI 기록에 이 턴의 답 글이 없습니다')) fail('a finished turn without a recorded answer does not say so');
    if (!g.waiting.includes('아래 버튼으로 답하세요')) fail(`the waiting turn does not point to the answer buttons: ${JSON.stringify(g.waiting)}`);
    if (!g.cardBelow) fail('the answer buttons are not shown under 「대화」 while the AI waits');
    if (!g.inside) fail('「대화」 spills out of the terminal box');
    if (g.sideways > 1 || g.page > 1) fail(`「대화」 scrolls sideways (${g.sideways}px list, ${g.page}px page)`);
    if (!g.codePans) fail('a long code row does not pan in its own block');
    if (g.small.length) fail(`buttons under 44px: ${g.small.join(' · ')}`);
    const code = list.locator('pre > code').first();
    if (!(await code.count()) || (await code.textContent()).includes('```')) fail('code fences leaked into the rendered code');
    const originalHeight = await list.evaluate(el => el.clientHeight);
    const shrinkWithScroll = earlier => list.evaluate((el, earlier) => {
      el.style.marginBottom = '90px';
      if (earlier) el.scrollTop = 0;
      // Deliver the scroll after layout changes but before the ResizeObserver catches up.
      el.dispatchEvent(new Event('scroll'));
    }, earlier);
    const atResizedPosition = earlier => list.evaluate((el, {originalHeight, earlier}) =>
      el.clientHeight < originalHeight - 60 && (earlier ? el.scrollTop <= 2 : el.scrollHeight - el.clientHeight - el.scrollTop < 3),
      {originalHeight, earlier});
    const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await shrinkWithScroll(false);
    if (!(await until(() => atResizedPosition(false), 2000))) fail('a scroll at the previous bottom before resize observation lost the newest turn');
    await list.evaluate(el => { el.style.marginBottom = ''; });
    if (!(await until(() => list.evaluate((el, height) => el.clientHeight >= height - 2, originalHeight), 2000))) fail('the conversation list did not restore its original height');
    await nextPaint();
    await shrinkWithScroll(true);
    await nextPaint();
    if (!(await atResizedPosition(true))) fail('a scroll to history in the resize frame was pulled to the newest turn');
    await list.evaluate(el => { el.style.marginBottom = ''; el.scrollTop = el.scrollHeight; });
    if (!(await until(() => list.evaluate((el, height) => el.clientHeight >= height - 2 && el.scrollHeight - el.clientHeight - el.scrollTop < 3, originalHeight), 2000))) fail('the conversation did not return to its newest turn at the original height');
    // Let the browser deliver the restored layout before shrinking to the same height as the fixture.
    await nextPaint();
    await page.setViewportSize({width:size.width, height:size.height - 90});
    await cvViewportTaken(page, {width:size.width, height:size.height - 90});
    if (!(await until(() => atResizedPosition(false), 2000))) {
      const resized = await list.evaluate(el => ({height: el.clientHeight, top: el.scrollTop, content: el.scrollHeight}));
      fail(`resizing lost the newest turn (${JSON.stringify({originalHeight, ...resized})})`);
    }
    await list.evaluate(el => { el.scrollTop = 0; });
    await page.waitForFunction(() => document.querySelector('[data-testid="workroom-conversation-list"]')?.scrollTop === 0);
    const priorReads = mac.state.conversationRequests.length;
    await view.getByTestId('workroom-conversation-refresh').click();
    if (!(await until(() => mac.state.conversationRequests.length > priorReads, 3000))) fail('manual refresh was not read');
    await page.setViewportSize(size);
    // Checked once the page has the size back: before that, an earlier turn kept proves nothing about the resize.
    await cvViewportTaken(page, size);
    await nextPaint();
    if (!(await list.evaluate(el => el.scrollTop <= 2))) fail('refresh or resize pulled the reader away from an earlier turn');
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await cvShot(page, `${engine}-${tag}-conversation`);
    if (mac.state.inputRequests !== inputs || mac.state.submissions.length !== submissions || mac.state.resizes.length !== resizes) fail('only reading 「대화」 sent something to the Mac or resized it');
    // The answer card still answers from here: one tap sends the single key 「1」 (an input may claim the phone's size first).
    const before = mac.state.inputs.length;
    await view.getByRole('button', { name: '1 · 예', exact: true }).click();
    if (!(await until(async () => mac.state.inputs.length > before, 5_000)) || mac.state.inputs.at(-1) !== '1') fail(`the answer button under 「대화」 did not send 「1」 (${JSON.stringify(mac.state.inputs.slice(before))})`);
    // A turn's 「터미널에서」: 「대화」 closes, the terminal shows, and the request is found in it.
    await view.locator('[data-testid="workroom-conversation-turn"][data-index="3"] [data-testid="workroom-conversation-jump"]').click();
    if (!(await until(async () => (await view.getByTestId('workroom-conversation').count()) === 0, 3_000))) fail('「터미널에서」 did not close 「대화」');
    if ((await view.getByTestId('workroom-readable-toggle').getAttribute('aria-pressed')) !== 'false') fail('「터미널에서」 did not switch to the terminal');
    if (!(await until(async () => (await view.innerText()).includes('턴 3의 요청 위치로 이동했습니다'), 5_000))) fail(`the jump did not find the request: ${JSON.stringify((await view.locator('.ai-terminal-session-view-status').innerText().catch(() => '')))}`);
    await cvShot(page, `${engine}-${tag}-jump`);
    // 「터미널 보기」 closes it too.
    await toggle.click();
    await view.getByTestId('workroom-conversation-terminal').click();
    if (await view.getByTestId('workroom-conversation').count()) fail('「터미널 보기」 did not close 「대화」');
    if (mac.state.inputRequests !== inputs + 1 || mac.state.submissions.length !== submissions) fail(`「대화」 sent more than the one tapped answer (${mac.state.inputRequests - inputs} inputs, ${mac.state.submissions.length - submissions} submissions)`);
  });

  await reviewCase(`conversation-position-${tag}`, size, {}, async ({page, mac, view, fail}) => {
    mac.state.conversation = {earlier: 0, turns: Array.from({length: 12}, (_, i) => ({
      ...cvConversation().turns[0], index: i + 1, request: `작업 ${i + 1}의 답을 다시 확인해 주세요`,
    }))};
    const list = view.getByTestId('workroom-conversation-list');
    const composer = view.getByRole('textbox', {name: '워크룸 입력'});
    const switchTo = async id => {
      await page.locator(`${ROWS}[data-session-id="${id}"]`).click();
      await view.waitFor();
      const toggle = view.getByTestId('workroom-conversation-toggle');
      if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
      await list.waitFor();
    };
    const back = async () => {
      await view.getByTestId('workroom-session-view-back').click();
      await view.waitFor({state: 'detached'});
    };
    const readAt = offset => list.evaluate((el, offset) =>
      new Promise(resolve => {
        el.scrollTop = offset;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)));
      }), offset);
    const at = offset => until(() => list.evaluate((el, offset) => Math.abs(el.scrollTop - offset) <= 2, offset), 1500);
    const atBottom = () => until(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 3), 1500);
    const inputRequests = mac.state.inputRequests;
    const submissions = mac.state.submissions.length;

    await switchTo(SESS.long);
    if (!(await atBottom())) fail('a newly opened first conversation did not show its newest turn');
    await composer.fill('첫 번째 워크룸 초안');
    if (Math.abs(await readAt(72) - 72) > 2) fail('the first conversation could not scroll to an older turn');
    await back();

    await switchTo(SESS.ops);
    if (!(await atBottom())) fail('the first conversation\'s position leaked into a newly opened second conversation');
    if (await composer.inputValue()) fail('the first conversation\'s draft leaked into the second session');
    await composer.fill('두 번째 워크룸 초안');
    if (Math.abs(await readAt(148) - 148) > 2) fail('the second conversation could not scroll to an older turn');
    await back();

    await switchTo(SESS.long);
    if (!(await at(72))) fail('returning to the first conversation lost its reading position');
    if (await composer.inputValue() !== '첫 번째 워크룸 초안') fail('returning to the first conversation lost its draft');
    await back();

    await switchTo(SESS.ops);
    if (!(await at(148))) fail('returning to the second conversation lost its reading position');
    if (await composer.inputValue() !== '두 번째 워크룸 초안') fail('returning to the second conversation lost its draft');
    if (mac.state.inputRequests !== inputRequests || mac.state.submissions.length !== submissions) fail('switching conversations sent input or a prompt');
  });

  await reviewCase(`conversation-reading-reload-${tag}`, size, {}, async ({page, mac, view, fail, errors}) => {
    const standard = cvConversation().turns[0];
    const turns=Array.from({length:12},(_,i)=>({
      ...standard,index:i+1,startedAt:standard.startedAt+i*60000,endedAt:standard.endedAt+i*60000,
      request:`읽던 요청 ${i+1}`,answer:`답 ${i+1} `.repeat(34),
    }));
    mac.state.conversationsBySession=new Map([[SESS.long,{earlier:0,turns}]]);
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const list=view.getByTestId('workroom-conversation-list'), toggle=view.getByTestId('workroom-conversation-toggle');
    const composer=view.getByRole('textbox',{name:'워크룸 입력'});
    await toggle.click();
    await list.waitFor();
    await composer.fill('재접속 후 남아야 할 한국어 초안');
    const anchorOffset=35;
    await list.evaluate((el,offset)=>{
      const row=el.querySelector('[data-index="6"]');
      el.scrollTop+=row.getBoundingClientRect().top-el.getBoundingClientRect().top+offset;
    },anchorOffset);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const isAnchored=()=>list.evaluate((el,offset)=>{
      const row=el.querySelector('[data-index="6"]');
      return row&&Math.abs(row.getBoundingClientRect().top-el.getBoundingClientRect().top+offset)<3;
    },anchorOffset).catch(()=>false);
    if(!(await isAnchored())){fail('could not establish the reading point');return;}
    const before=mac.state.conversationRequests.length,inputCount=mac.state.inputRequests,submissions=mac.state.submissions.length;
    mac.state.conversationsBySession.set(SESS.long,{earlier:2,turns:turns.slice(2)});
    await view.getByTestId('workroom-conversation-refresh').click();
    if(!(await until(()=>mac.state.conversationRequests.length>before,3000))) fail('the refreshed conversation was not requested');
    await list.getByTestId('workroom-conversation-earlier').waitFor({timeout:5000});
    if(!(await until(isAnchored,1500))) fail('when earlier turns were removed, the reader lost the same turn and offset');

    await reloadAcrossPolls(page,errors,{waitUntil:'domcontentloaded'});
    await view.waitFor({timeout:20000});
    if((await view.getAttribute('data-session-id'))!==SESS.long) fail('reload opened the wrong workroom');
    const restored=await list.waitFor({timeout:5000}).then(()=>true,()=>false);
    if(!restored) fail('reload returned to the terminal instead of the open conversation');
    else if(!(await until(isAnchored,1500))) fail('reload lost the reading point');
    if(!(await until(async()=>await composer.inputValue()==='재접속 후 남아야 할 한국어 초안',4000))) fail('reload lost the unsent draft');
    if(mac.state.inputRequests!==inputCount||mac.state.submissions.length!==submissions) fail('refresh or reload sent an input or draft');
    if(restored){
      await view.getByTestId('workroom-conversation-terminal').click();
      await reloadAcrossPolls(page,errors,{waitUntil:'domcontentloaded'});
      await view.waitFor({timeout:20000});
      if((await toggle.getAttribute('aria-pressed'))!=='false'||(await list.count())>0) fail('explicit terminal choice was lost on reload');
    }
  });

  await reviewCase(`conversation-delayed-runtime-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    mac.state.conversationRuntime = true;
    const complete = {...cvConversation().turns[0], runtimePending: true};
    mac.state.conversation = {earlier: 0, turns: [complete]};
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByTestId('workroom-conversation-toggle').click();
    const row = view.getByTestId('workroom-conversation-turn');
    const receipt = row.getByTestId('workroom-conversation-runtime');
    if (!(await row.getByTestId('workroom-conversation-answer').waitFor({timeout:10_000}).then(()=>true,()=>false))) {
      fail('waiting for writer proof held back the first answer'); return;
    }
    if (await receipt.count()) fail('the runtime was shown before the writer proof arrived');
    const reads=mac.state.conversationRequests.length, chunks=mac.state.chunks.length;
    const {runtimePending: _, ...confirmed}=complete;
    mac.state.conversation={earlier:0,turns:[{...confirmed,runtime:{model:'gpt-6.2-sol',effort:'high'}}]};
    if (!(await receipt.waitFor({timeout:8_000}).then(()=>true,()=>false))) {
      fail('the phone did not re-read the exact completed turn after writer confirmation'); return;
    }
    if (!(await receipt.innerText()).includes('모델 gpt-6.2-sol')) fail('the delayed evidence displayed on the wrong row');
    await page.waitForTimeout(3_300);
    if (mac.state.chunks.length !== chunks || mac.state.conversationRequests.length !== reads+1) fail('the delayed confirmation was lost or repeatedly polled');
  });

  await reviewCase(`conversation-v3-host-${tag}`, size, {}, async ({page, mac, view, fail}) => {
    mac.state.conversationRuntime='v3';
    mac.state.conversation={earlier:0,turns:[{...cvConversation().turns[0],runtime:{model:'gpt-6.2-sol',effort:'high'}}]};
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByTestId('workroom-conversation-toggle').click();
    const receipt=view.getByTestId('workroom-conversation-runtime');
    if(!(await receipt.waitFor({timeout:10_000}).then(()=>true,()=>false))) {fail('a v3 host lost its confirmed model after fallback');return;}
    if(!(await receipt.innerText()).includes('모델 gpt-6.2-sol')) fail('the v3 runtime did not belong to the visible turn');
    const count=mac.state.conversationRequests.length;
    await view.getByTestId('workroom-conversation-refresh').click();
    if(!(await until(()=>mac.state.conversationRequests.length===count+1,4_000))) fail('the v3 host was not refreshed');
    // The progress strip (M3 C5) probes v5 with latestOnly once and stops; 「대화」 may race it to the same first probe.
    const strip=mac.state.conversationRequests.filter(r=>r.latestOnly).map(r=>r.action);
    const actions=mac.state.conversationRequests.filter(r=>!r.latestOnly).map(r=>r.action).filter((action,i)=>i>0||action!=='workroom.turns.v5');
    if(JSON.stringify(strip)!=='["workroom.turns.v5"]' || actions[0]!=='workroom.turns.v4' || actions.slice(1).some(action=>action!=='workroom.turns.v3'))
      fail(`the phone did not retain the v3 fallback for this host: ${JSON.stringify({strip,actions})}`);
  });

  await reviewCase(`conversation-pending-session-switch-${tag}`, size, {}, async ({page, mac, view, fail}) => {
    mac.state.conversationRuntime=true;
    const original={...cvConversation().turns[0],request:'첫 워크룸의 요청'};
    mac.state.conversationsBySession=new Map([
      [SESS.long,{earlier:0,turns:[{...original,runtimePending:true}]}],
      [SESS.ops,{earlier:0,turns:[{...original,request:'두 번째 워크룸의 요청',answer:'두 번째 워크룸의 답'}]}],
    ]);
    const open=async id=>{
      await page.locator(`${ROWS}[data-session-id="${id}"]`).click();
      await view.waitFor();
      await view.getByTestId('workroom-conversation-toggle').click();
      await view.getByTestId('workroom-conversation-answer').waitFor({timeout:10_000});
    };
    await open(SESS.long);
    await view.getByTestId('workroom-session-view-back').click();
    await view.waitFor({state:'detached'});
    const afterClose=mac.state.conversationRequests.filter(r=>r.sessionId===SESS.long).length;
    mac.state.conversationsBySession.set(SESS.long,{earlier:0,turns:[{...original,runtime:{model:'gpt-6.2-astra',effort:'high'}}]});
    await open(SESS.ops);
    await page.waitForTimeout(3_500);
    if(mac.state.conversationRequests.filter(r=>r.sessionId===SESS.long).length!==afterClose)
      fail('closing the first conversation left its delayed runtime request registered');
    if(!(await view.getByTestId('workroom-conversation-answer').innerText()).includes('두 번째 워크룸의 답') ||
       await view.getByTestId('workroom-conversation-runtime').count()) fail('the first session’s late evidence appeared in the second session');
  });

  await reviewCase(`conversation-old-mac-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = page.context().browser()?.browserType().name() ?? 'engine';
    mac.state.conversation = 'old';
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByTestId('workroom-conversation-toggle').click();
    const note = view.getByTestId('workroom-conversation-old-mac');
    if (!(await note.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('an older Mac\'s refusal is not stated on screen'); return; }
    if (!(await note.innerText()).includes('Mac 앱을 업데이트하면 보입니다')) fail(`the older-Mac note reads ${JSON.stringify(await note.innerText())}`);
    if (!(await view.getByTestId('workroom-conversation-refresh').isDisabled())) fail('「새로고침」 still asks an older Mac');
    await cvShot(page, `${engine}-${tag}-old-mac`);
    const asked = mac.state.conversationRequests.length;
    // One probe per format: the progress strip's v5 (latestOnly, M3 C5) and 「대화」's own — which may race the strip to v5.
    const strip = mac.state.conversationRequests.filter(item => item.latestOnly).map(item => item.action).join(',');
    const own = mac.state.conversationRequests.filter(item => !item.latestOnly).map(item => item.action).join(',');
    if (strip !== 'workroom.turns.v5' || !['workroom.turns.v4,workroom.turns.v3,workroom.turns.v2,workroom.turns', 'workroom.turns.v5,workroom.turns.v4,workroom.turns.v3,workroom.turns.v2,workroom.turns'].includes(own)) fail(`the older host did not receive one probe per supported conversation format: ${JSON.stringify({strip, own})}`);
    mac.state.chunks.push({ seq: 2, text: '\x1b[2J\x1b[H새 출력\r\n' });
    await page.waitForTimeout(2_500);
    if (mac.state.conversationRequests.length !== asked) fail('the phone kept asking an older Mac that refused 「대화」');
    await view.getByTestId('workroom-conversation-terminal').click();
    if (await view.getByTestId('workroom-conversation').count()) fail('「터미널 보기」 did not close 「대화」 on an older Mac');
  });
}

// Phone UX quick wins (2026-12-05). PHONE_LAYOUT_REVIEW=tp- runs only these (tests/workroom-turn-progress.e2e.mjs does that).
//  1. A running turn in 「대화」 shows how long it has been going and the count ticks on the phone; only 「AI가 일하는 중」 is a
//     live region (the count is never announced); a Mac clock running ahead never makes it negative.
//  2. From 70% used, what is left and 「압축」 sit right above the composer — on screen without scrolling — and 「압축」 →
//     「압축 보내기」 types /compact once through the input path, says 「압축 보냄 · 확인 중」, never sends again by itself, and
//     turns to 「압축됨」 when a newer, lower reading arrives; it is off while a turn runs, and says why.
const tpShot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/tp-${name}.png` }).catch(() => {}); };
const tpEngine = page => page.context().browser()?.browserType().name() ?? 'engine';
const tpRunning = (startedAt, request = '긴 리팩터링을 진행해 주세요') => ({ earlier: 0, turns: [
  { ...cvConversation().turns[0], index: 1 },
  { index: 2, request, startedAt, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false },
] });
const tpSeconds = text => { const m = /(?:(\d+)분\s*)?(\d+)초/.exec(text); return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : NaN; };
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`tp-elapsed-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    mac.state.conversation = tpRunning(Date.now() - (12 * 60 + 30) * 1000);
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByTestId('workroom-conversation-toggle').click();
    const elapsed = view.getByTestId('workroom-conversation-elapsed');
    if (!(await elapsed.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('a running turn shows no elapsed time'); await tpShot(page, `${engine}-${tag}-elapsed-failed`); return; }
    const first = await elapsed.innerText();
    if (!/^·\s*12분 3\d초$/.test(first.trim())) fail(`the elapsed time reads ${JSON.stringify(first)}`);
    const live = await view.getByTestId('workroom-conversation-running').evaluate(p => ({
      status: [...p.querySelectorAll('[role=status]')].map(el => el.textContent),
      countInLive: !!p.querySelector('[data-testid="workroom-conversation-elapsed"]')?.closest('[role=status],[aria-live]'),
    }));
    if (JSON.stringify(live.status) !== JSON.stringify(['AI가 일하는 중'])) fail(`the live region holds ${JSON.stringify(live.status)}`);
    if (live.countInLive) fail('the per-second count sits inside a live region');
    await sleep(2_300);
    const later = await elapsed.innerText();
    const ticked = tpSeconds(later) - tpSeconds(first);
    if (!(ticked >= 1 && ticked <= 4)) fail(`the count did not tick with the phone's clock: ${first} → ${later}`);
    const box = await view.getByTestId('workroom-conversation-running').boundingBox();
    if (!box || box.x < 0 || box.x + box.width > size.width + 0.5) fail('the running line does not fit the screen width');
    await tpShot(page, `${engine}-${tag}-elapsed`);
    // The Mac's clock 90 s ahead: its running turn started 10 s ago by its clock, i.e. 80 s in the phone's future.
    mac.state.conversation = tpRunning(Date.now() + 80_000, '시계가 앞선 Mac의 요청');
    await view.getByTestId('workroom-conversation-refresh').click();
    await view.getByTestId('workroom-conversation-request').filter({ hasText: '시계가 앞선 Mac의 요청' }).waitFor({ timeout: 8_000 });
    await sleep(1_200);
    const ahead = (await elapsed.innerText()).trim();
    if (ahead.includes('-') || !(tpSeconds(ahead) >= 0 && tpSeconds(ahead) <= 4)) fail(`a Mac clock ahead gave ${JSON.stringify(ahead)} (negative, stuck or inflated)`);
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching the elapsed time sent input or resized the PTY');
  });

  // M3 C4: a v5 Mac sends its own time, so the count is exact however far the clocks disagree. Ten minutes behind the
  // phone, the v4 lower bound (which cannot see a Mac running behind) would have counted ten minutes too long.
  await reviewCase(`tp-elapsed-v5-skewed-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    mac.state.conversationRuntime = true;
    mac.state.conversationLive = true;
    mac.state.macClockLead = -10 * 60_000;
    mac.state.conversation = tpRunning(Date.now() + mac.state.macClockLead - (4 * 60 + 12) * 1000, 'Mac 시계가 10분 늦은 요청');
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByTestId('workroom-conversation-toggle').click();
    const elapsed = view.getByTestId('workroom-conversation-elapsed');
    if (!(await elapsed.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('a v5 running turn shows no elapsed time'); await tpShot(page, `${engine}-${tag}-v5-failed`); return; }
    const first = (await elapsed.innerText()).trim();
    const seconds = tpSeconds(first);
    if (!(seconds >= 4 * 60 + 12 && seconds <= 4 * 60 + 16)) fail(`a Mac clock 10 minutes behind gave ${JSON.stringify(first)} (expected about 4분 12초)`);
    const asked = mac.state.conversationRequests.filter(r => r.sessionId === SESS.long).map(r => r.action);
    if (asked[0] !== 'workroom.turns.v5' || asked.some(action => action !== 'workroom.turns.v5')) fail(`a v5 Mac was asked ${JSON.stringify(asked)}`);
    // The progress strip reads the latest turn alone (C5); 「대화」 itself reads them all.
    if (!mac.state.conversationRequests.some(r => r.sessionId === SESS.long && !r.latestOnly)) fail('「대화」 never read the whole conversation');
    await sleep(2_300);
    const ticked = tpSeconds((await elapsed.innerText()).trim()) - seconds;
    if (!(ticked >= 1 && ticked <= 4)) fail(`the v5 count did not tick on the phone: ${first} → ${await elapsed.innerText()}`);
    await tpShot(page, `${engine}-${tag}-v5-skewed`);
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching the elapsed time sent input or resized the PTY');
  });

  await reviewCase(`tp-compact-${tag}`, size, { fixture: { activity: [{ sessionId: SESS.long, state: 'turn-finished', since: Date.now() - 60_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    mac.state.contextPercent = 82;
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const strip = view.getByTestId('workroom-context-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('82% used shows no context strip by the composer'); await tpShot(page, `${engine}-${tag}-strip-failed`); return; }
    if ((await strip.getByTestId('workroom-context-left').innerText()).trim() !== '컨텍스트 18% 남음') fail(`the strip reads ${JSON.stringify(await strip.innerText())}`);
    // On screen without scrolling, right above the composer, inside the docked area.
    const geometry = await page.evaluate(() => {
      const strip = document.querySelector('[data-testid="workroom-context-strip"]'), field = document.querySelector('[data-testid="workroom-session-view"] [aria-label="워크룸 입력"]');
      const dock = document.querySelector('[data-testid="workroom-session-view-dock"]');
      const s = strip.getBoundingClientRect(), f = field?.getBoundingClientRect();
      const button = strip.querySelector('[data-testid="workroom-compact-button"]')?.getBoundingClientRect();
      return { top: s.top, bottom: s.bottom, left: s.left, right: s.right, innerHeight, innerWidth: document.documentElement.clientWidth,
        inDock: !!dock?.contains(strip), fieldTop: f?.top ?? null, button: button ? { h: button.height, w: button.width } : null,
        scrolled: document.scrollingElement.scrollTop };
    });
    if (geometry.top < 0 || geometry.bottom > geometry.innerHeight || geometry.left < 0 || geometry.right > geometry.innerWidth + 0.5) fail(`the strip is not fully on screen: ${JSON.stringify(geometry)}`);
    if (!geometry.inDock) fail('the strip is not in the docked composer area');
    if (geometry.fieldTop !== null && geometry.bottom > geometry.fieldTop + 0.5) fail('the strip is not above the composer field');
    if (!geometry.button || geometry.button.h < 43.5 || geometry.button.w < 43.5) fail(`「압축」 is smaller than 44px: ${JSON.stringify(geometry.button)}`);
    await tpShot(page, `${engine}-${tag}-strip`);
    const inputs = mac.state.inputs.length, submissions = mac.state.submissions.length;
    await strip.getByTestId('workroom-compact-button').click();
    const confirm = strip.getByTestId('workroom-compact-confirm');
    await confirm.waitFor({ timeout: 3_000 });
    if (mac.state.inputs.length !== inputs) fail('the first tap already sent something');
    await tpShot(page, `${engine}-${tag}-confirm`);
    await confirm.click();
    if (!(await until(() => mac.state.inputs.length > inputs, 5_000))) { fail('「압축 보내기」 sent nothing'); return; }
    const sent = mac.state.inputs.slice(inputs);
    if (JSON.stringify(sent) !== JSON.stringify(['/compact\r'])) fail(`compact typed ${JSON.stringify(sent)}`);
    if (mac.state.submissions.length !== submissions) fail('compact went as a composer submission, not through the input path');
    const status = strip.getByTestId('workroom-compact-status');
    if (!(await until(async () => (await status.innerText()).includes('압축 보냄 · 확인 중'), 5_000))) fail(`after the send the strip says ${JSON.stringify(await status.innerText())}`);
    if (!(await strip.getByTestId('workroom-compact-button').isDisabled())) fail('「압축」 can be pressed again while the first attempt is unsettled');
    await tpShot(page, `${engine}-${tag}-sent`);
    if (size.width === 390) {
      // A newer, lower reading (the footer re-reads the status every 15 s): the strip says it compacted.
      mac.state.contextPercent = 24;
      if (!(await until(async () => (await status.innerText()).includes('압축됨'), 20_000))) fail(`no confirmation after a lower reading: ${JSON.stringify(await status.innerText())}`);
      else if (!(await status.innerText()).includes('82% → 24%')) fail(`the confirmation reads ${JSON.stringify(await status.innerText())}`);
      await tpShot(page, `${engine}-${tag}-confirmed`);
    } else await sleep(3_000);
    if (mac.state.inputs.length !== inputs + 1) fail(`compact was sent ${mac.state.inputs.length - inputs} times`);
  });
}

// M3 C5 (2026-12-05): the progress strip at the top of an open session (src/WorkroomLiveStrip.tsx) — a v5 Mac only.
const tpLive = (lead, extra = {}) => () => {
  const now = Date.now() + lead;
  return { state: 'working', since: now - 252_000, exact: true, lastOutputAt: now - 1_000,
    turn: { index: 2, note: '마이그레이션 검사를 고친 뒤 테스트를 돌립니다', noteAt: now - 12_000, steps: { done: 3, total: 7, current: '테스트 돌리는 중' },
      tools: { commands: 12, edits: 4, reads: 9, other: 0, failed: 1 }, files: 3, partial: false }, compaction: null, ...extra };
};
const tpLiveMac = (mac, lead) => {
  mac.state.conversationRuntime = true;
  mac.state.conversationLive = true;
  mac.state.macClockLead = lead;
  mac.state.conversation = tpRunning(Date.now() + lead - 252_000, '마이그레이션 검사를 고쳐 주세요');
  mac.state.live = tpLive(lead);
};
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${size.width}x${size.height}`;
  for (const [name, lead] of [['tp-live-strip', 0], ['tp-live-skewed-clock', 10 * 60_000]]) await reviewCase(`${name}-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    tpLiveMac(mac, lead);
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const strip = view.getByTestId('workroom-live-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('a running turn on a v5 Mac shows no progress strip'); await tpShot(page, `${engine}-${tag}-${name}-failed`); return; }
    const headline = (await strip.getByTestId('workroom-live-headline').innerText()).trim();
    const m = /^턴 2 · 실행 중 · (\d+분 \d+초) · 단계 3\/7 · 테스트 돌리는 중$/.exec(headline);
    if (!m) fail(`the strip reads ${JSON.stringify(headline)}`);
    else if (!(tpSeconds(m[1]) >= 252 && tpSeconds(m[1]) <= 257)) fail(`the elapsed count is ${m[1]} with the Mac clock ${lead / 60_000} min ahead`);
    const note = (await strip.getByTestId('workroom-live-note').innerText()).trim();
    if (!note.startsWith('“마이그레이션 검사를 고친 뒤 테스트를 돌립니다”') || !/1\d초 전$/.test(note)) fail(`the note reads ${JSON.stringify(note)}`);
    // 2026-12-07: the non-zero counts at a glance, before 「자세히」 (the fixture's 「기타 0」 is left out).
    const glance = (await strip.getByTestId('workroom-live-glance').innerText().catch(() => '')).trim();
    if (glance !== '명령 12 · 수정 4(파일 3) · 읽기 9 · 실패 1') fail(`the glance reads ${JSON.stringify(glance)}`);
    if (await strip.getByTestId('workroom-live-tools').count()) fail('the counts are open before 「자세히」');
    const more = strip.getByTestId('workroom-live-more');
    const box = await more.boundingBox();
    if (!box || box.height < 43.5) fail(`「자세히」 is smaller than 44px: ${JSON.stringify(box)}`);
    await more.click();
    const tools = (await strip.getByTestId('workroom-live-tools').innerText()).trim();
    if (tools !== '명령 12 · 수정 4(파일 3) · 읽기 9 · 실패 1') fail(`the counts read ${JSON.stringify(tools)}`);
    const geometry = await strip.boundingBox();
    if (!geometry || geometry.x < 0 || geometry.x + geometry.width > size.width + 0.5 || geometry.y < 0) fail(`the strip is not on screen: ${JSON.stringify(geometry)}`);
    await tpShot(page, `${engine}-${tag}-${name}`);
    const reads = mac.state.conversationRequests.filter(r => r.sessionId === SESS.long);
    if (!reads.length || reads.some(r => r.action !== 'workroom.turns.v5' || !r.latestOnly)) fail(`the strip asked ${JSON.stringify(reads)}`);
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching the strip sent input or resized the PTY');
  });

  // M3 C7: a follow-up sent while watching. I0 is the strip's latest turn (2, finished). A written receipt reads the strip
  // at once: 「전달됨 · 턴 3 시작 대기」 until the Mac's turn 3 shows, then that turn is 「내 요청」. Not written: no claim.
  // `trimmed` (review M3-7): the Mac's record is full, so the new turn takes the same index as the one before it.
  for (const [name, receiptState, trimmed] of [['tp-followup-written', null, false], ['tp-followup-unknown', 'unknown', false], ['tp-followup-trimmed', null, true]]) await reviewCase(`${name}-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    const finishedAt = Date.now() - 30_000;
    mac.state.conversationRuntime = true;
    mac.state.conversationLive = true;
    mac.state.conversation = { earlier: 0, turns: [
      { ...cvConversation().turns[0], index: 1 },
      { index: 2, request: '마이그레이션 검사를 고쳐 주세요', startedAt: finishedAt - 60_000, endedAt: finishedAt, endExact: true, outcome: 'finished', files: 2, answer: null, answerTruncated: false },
    ] };
    mac.state.live = { state: 'turn-finished', since: finishedAt, exact: true, lastOutputAt: finishedAt, turn: null, compaction: null };
    if (receiptState) mac.state.submissionState = receiptState;
    // The Mac records the new turn when it writes the request, before it answers with the receipt (aiTerminalService).
    // The strip's wake read on the written receipt is what must show it.
    let started = null;
    mac.state.onSubmission = () => {
      started = Date.now();
      const next = { index: 3, request: '테스트도 돌려 주세요', startedAt: started, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false };
      mac.state.conversation = trimmed
        ? { earlier: 0, turns: [{ ...mac.state.conversation.turns[1], index: 1 }, { ...next, index: 2 }] }
        : { earlier: 0, turns: [...mac.state.conversation.turns, next] };
      mac.state.live = () => ({ state: 'working', since: started, exact: true, lastOutputAt: Date.now(), turn: { index: trimmed ? 2 : 3, note: null, noteAt: null, steps: null, tools: { commands: 1, edits: 0, reads: 0, other: 0, failed: 0 }, files: null, partial: false }, compaction: null });
    };
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const strip = view.getByTestId('workroom-live-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('the finished turn shows no strip before the follow-up'); return; }
    const composer = view.getByLabel('워크룸 입력');
    await composer.waitFor({ timeout: 10_000 });
    const resizes = mac.state.resizes.length;
    await composer.fill('테스트도 돌려 주세요');
    const sentAt = Date.now();
    await press(view.locator('.ai-terminal-command-field .ai-terminal-start'));
    const follow = strip.getByTestId('workroom-live-follow');
    if (!receiptState) {
      // The waiting line can be brief (the Mac records turn 3 before its receipt), so the claim is what must show within 4 s.
      const mine = strip.getByTestId('workroom-live-mine');
      if (!(await until(async () => (await mine.count()) > 0, 4_000))) fail(`the new turn was not shown as 「내 요청」 within 4 s of the written receipt (strip: ${JSON.stringify(await strip.innerText().catch(() => ''))})`);
      else {
        const headline = (await strip.getByTestId('workroom-live-headline').innerText()).trim();
        if (!new RegExp(`^턴 ${trimmed ? 2 : 3} · 실행 중 · `).test(headline)) fail(`the claimed turn reads ${JSON.stringify(headline)}`);
        if (Date.now() - sentAt > 6_000) fail('the claim came late');
      }
      if (await follow.count()) fail('「시작 대기」 stayed after turn 3 showed');
      await tpShot(page, `${engine}-${tag}-followup-written`);
    } else {
      const banner = page.getByTestId('workroom-submission-recovery');
      if (!(await until(async () => (await banner.count()) > 0, 10_000))) fail('a receipt that is not written shows no recovery banner');
      await sleep(2_500);
      const text = await strip.innerText().catch(() => '');
      if (text.includes('전달됨') || (await strip.getByTestId('workroom-live-mine').count())) fail(`the strip claims a delivery the receipt did not prove: ${JSON.stringify(text)}`);
      if (!(await banner.count())) fail('the recovery banner went away');
      await tpShot(page, `${engine}-${tag}-followup-unknown`);
    }
    if (mac.state.submissions.filter(item => item.text === '테스트도 돌려 주세요\r').length !== 1) fail('the follow-up did not reach the Mac exactly once');
    if (mac.state.resizes.length !== resizes) fail('the follow-up strip resized the PTY');
  });

  await reviewCase(`tp-live-old-mac-${tag}`, size, { fixture: { activity: [{ sessionId: SESS.long, state: 'working', since: Date.now() - 5_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
    mac.state.conversationRuntime = true;
    mac.state.conversation = tpRunning(Date.now() - 60_000);
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    if (!(await until(() => mac.state.conversationRequests.some(r => r.sessionId === SESS.long), 8_000))) { fail('the strip never asked the Mac'); return; }
    const looks = mac.state.activityReads;
    await sleep(6_500);
    if (await view.getByTestId('workroom-live-strip').count()) fail('an older Mac shows the progress strip');
    const reads = mac.state.conversationRequests.filter(r => r.sessionId === SESS.long).map(r => r.action);
    if (JSON.stringify(reads) !== JSON.stringify(['workroom.turns.v5'])) fail(`an older Mac was asked ${JSON.stringify(reads)} (one refused v5 and nothing older)`);
    if (!(mac.state.activityReads > looks)) fail('an older Mac\'s open session did not fall back to the activity look');
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching sent input or resized the PTY');
  });
}

// 2026-12-07: what is left is always in sight in the full-screen view once there is a reading. Under 70% with nothing under
// way it sits in the composer's tools row (no 「압축」, no question, no reason, no row of its own); without a reading nothing
// shows (no 「컨텍스트 확인 중」).
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`tp-context-chip-${tag}`, size, { fixture: { activity: [{ sessionId: SESS.long, state: 'turn-finished', since: Date.now() - 60_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    mac.state.contextPercent = 42;
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const chip = view.getByTestId('workroom-context-strip');
    if (!(await chip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('42% used shows no context chip'); await tpShot(page, `${engine}-${tag}-chip-failed`); return; }
    const left = (await chip.getByTestId('workroom-context-left').innerText()).trim().replace(/\s+/g, ' ');
    if (left !== '컨텍스트 58% 남음') fail(`the chip reads ${JSON.stringify(left)}`);
    if ((await chip.getAttribute('data-level')) !== 'ok') fail('42% is not shown at the ok level');
    for (const id of ['workroom-compact-button', 'workroom-compact-confirm-row', 'workroom-compact-reason'])
      if (await chip.getByTestId(id).count()) fail(`under 70% the chip shows ${id}`);
    const geometry = await page.evaluate(() => {
      const chip = document.querySelector('[data-testid="workroom-context-strip"]'), row = document.querySelector('[data-testid="workroom-compose-tools"]');
      const c = chip.getBoundingClientRect(), r = row?.getBoundingClientRect();
      return { inRow: !!row?.contains(chip), top: c.top, bottom: c.bottom, left: c.left, right: c.right, rowHeight: r?.height ?? 0,
        innerHeight, innerWidth: document.documentElement.clientWidth, docWidth: document.documentElement.scrollWidth };
    });
    if (!geometry.inRow) fail('the ok-level chip is not in the composer\'s tools row');
    if (geometry.rowHeight > 44.5) fail(`the tools row grew to ${geometry.rowHeight}px with the chip`);
    if (geometry.top < 0 || geometry.bottom > geometry.innerHeight || geometry.left < 0 || geometry.right > geometry.innerWidth + 0.5) fail(`the chip is not fully on screen: ${JSON.stringify(geometry)}`);
    if (geometry.docWidth > size.width + 0.5) fail(`the page is ${geometry.docWidth}px wide with the chip`);
    await tpShot(page, `${engine}-${tag}-context-chip`);
    // 75% used: the chip moves above the composer and offers 「압축」 (the footer re-reads the status every 15 s).
    if (size.width === 390) {
      mac.state.contextPercent = 75;
      const offered = view.getByTestId('workroom-compact-button');
      if (!(await offered.waitFor({ timeout: 20_000 }).then(() => true, () => false))) fail('75% used does not offer 「압축」');
      else if ((await view.getByTestId('workroom-context-strip').getAttribute('data-level')) !== 'warn') fail('75% is not shown at the warn level');
    }
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching the context chip sent input or resized the PTY');
  });
  await reviewCase(`tp-context-chip-none-${tag}`, size, { fixture: { activity: [{ sessionId: SESS.long, state: 'turn-finished', since: Date.now() - 60_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
    mac.state.contextPercent = null;
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    await view.getByLabel('워크룸 입력').waitFor({ timeout: 10_000 });
    if (!(await until(() => mac.state.statusReads > 0, 8_000))) notes.push(`${tpEngine(page)} tp-context-chip-none-${tag}: no status read seen`);
    await sleep(1_500);
    if (await view.getByTestId('workroom-context-strip').count()) fail(`without a reading the chip shows ${JSON.stringify(await view.getByTestId('workroom-context-strip').innerText())}`);
    if ((await view.innerText()).includes('컨텍스트 확인 중')) fail('without a reading the view says 「컨텍스트 확인 중」');
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching sent input or resized the PTY');
  });
}

// 2026-12-07 「변경 보기」: a finished turn that changed files offers the working folder's changes in the strip. The tap opens
// them and reads changes.list once; nothing is read before the tap, and a turn without changed files has no button.
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${size.width}x${size.height}`;
  for (const files of [2, 0]) await reviewCase(`tp-live-changes${files ? '' : '-none'}-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    const finishedAt = Date.now() - 30_000;
    mac.state.conversationRuntime = true;
    mac.state.conversationLive = true;
    mac.state.conversation = { earlier: 0, turns: [
      { ...cvConversation().turns[0], index: 1 },
      { index: 2, request: '마이그레이션 검사를 고쳐 주세요', startedAt: finishedAt - 60_000, endedAt: finishedAt, endExact: true, outcome: 'finished', files, answer: null, answerTruncated: false },
    ] };
    mac.state.live = { state: 'turn-finished', since: finishedAt, exact: true, lastOutputAt: finishedAt, turn: null, compaction: null };
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const strip = view.getByTestId('workroom-live-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('the finished turn shows no strip'); return; }
    await strip.getByTestId('workroom-live-answer').waitFor({ timeout: 5_000 }).catch(() => {});
    const trigger = strip.getByTestId('workroom-live-changes');
    await sleep(1_000);
    if (!files) {
      if (await trigger.count()) fail('a turn that changed no files offers 「변경 보기」');
    } else {
      if (!(await trigger.count())) { fail('a turn that changed files offers no 「변경 보기」'); await tpShot(page, `${engine}-${tag}-changes-failed`); return; }
      if ((await trigger.innerText()).trim() !== '변경 보기') fail(`the button reads ${JSON.stringify(await trigger.innerText())}`);
      const box = await trigger.boundingBox();
      if (!box || box.height < 43.5 || box.x < 0 || box.x + box.width > size.width + 0.5) fail(`「변경 보기」 is not a 44px target on screen: ${JSON.stringify(box)}`);
      if (mac.state.fileRequests.length) fail(`the strip read ${JSON.stringify(mac.state.fileRequests)} before the tap`);
      await tpShot(page, `${engine}-${tag}-changes-strip`);
      await trigger.click();
      const heading = page.getByTestId('workroom-files-heading');
      if (!(await until(async () => /· 변경 1개$/.test((await heading.innerText().catch(() => '')).trim()), 8_000))) fail(`the changes view heading reads ${JSON.stringify(await heading.innerText().catch(() => ''))}`);
      const scope = (await page.getByTestId('workroom-files-changes-scope').innerText().catch(() => '')).trim();
      if (scope !== '작업 폴더 전체의 변경입니다. 이번 턴의 변경만 보여 주지는 않습니다.') fail(`the scope line reads ${JSON.stringify(scope)}`);
      await sleep(1_000);
      if (JSON.stringify(mac.state.fileRequests.map(r => r.action)) !== JSON.stringify(['changes.list'])) fail(`opening read ${JSON.stringify(mac.state.fileRequests)}`);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > size.width + 0.5) fail(`the page is ${width}px wide with the changes open`);
      await tpShot(page, `${engine}-${tag}-changes-open`);
      // Review (2026-12-07): the open dialog sits in the strip's tools row, which the keyboard and a short landscape screen
      // hide. A modal dialog under a hidden row has no box yet keeps the page inert, so it must stay drawn and tappable.
      const dialogBox = () => page.evaluate(() => {
        const dialog = document.querySelector('dialog.ai-terminal-mobile-files-dialog[open]');
        if (!dialog) return null;
        const r = dialog.getBoundingClientRect();
        return { rects: dialog.getClientRects().length, height: r.height, pointer: getComputedStyle(dialog).pointerEvents };
      });
      await view.evaluate(el => { el.dataset.keyboard = 'open'; });
      const typed = await dialogBox();
      if (!typed || !typed.rects || typed.height < 1) fail(`with the keyboard up the open 「변경 보기」 has no box: ${JSON.stringify(typed)}`);
      const search = page.getByLabel('파일 이름 또는 폴더에서 찾기');
      await search.focus().catch(() => {});
      if (!(await search.evaluate(el => document.activeElement === el).catch(() => false))) fail('with the keyboard up the changes search field cannot hold focus');
      if (await trigger.isVisible()) fail('with the keyboard up the strip still shows its buttons');
      await view.evaluate(el => { el.dataset.keyboard = 'closed'; });
      if (size.width === 390) {
        await page.setViewportSize({ width: 844, height: 390 });
        await sleep(500);
        const turned = await dialogBox();
        if (!turned || !turned.rects || turned.height < 1 || turned.pointer === 'none') fail(`in landscape the open 「변경 보기」 is hidden or lets taps through: ${JSON.stringify(turned)}`);
        else {
          await tpShot(page, `${engine}-${tag}-changes-landscape`);
          const closed = await page.getByRole('button', { name: '변경 보기 닫기' }).click({ timeout: 3_000 }).then(() => true, error => { fail(`in landscape 「변경 보기 닫기」 cannot be tapped: ${String(error.message).split('\n')[0]}`); return false; });
          if (closed && await dialogBox()) fail('in landscape 「닫기」 left the dialog open');
        }
        await page.setViewportSize(size);
      }
    }
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('「변경 보기」 sent input or resized the PTY');
  });
}
// Review (2026-12-07): the dialog lives in the strip, and the strip offers 「변경 보기」 only on a finished turn. When the Mac
// starts the next (queued) turn while the person reads, the open dialog and the diff in it stay until they close it.
await reviewCase('tp-live-changes-kept-390x844', { width: 390, height: 844 }, {}, async ({ page, mac, view, fail }) => {
  const engine = tpEngine(page);
  const finishedAt = Date.now() - 30_000;
  mac.state.conversationRuntime = true;
  mac.state.conversationLive = true;
  mac.state.conversation = { earlier: 0, turns: [
    { ...cvConversation().turns[0], index: 1 },
    { index: 2, request: '마이그레이션 검사를 고쳐 주세요', startedAt: finishedAt - 60_000, endedAt: finishedAt, endExact: true, outcome: 'finished', files: 2, answer: null, answerTruncated: false },
  ] };
  mac.state.live = { state: 'turn-finished', since: finishedAt, exact: true, lastOutputAt: finishedAt, turn: null, compaction: null };
  await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
  await view.waitFor();
  const strip = view.getByTestId('workroom-live-strip');
  const trigger = strip.getByTestId('workroom-live-changes');
  if (!(await trigger.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('a turn that changed files offers no 「변경 보기」'); return; }
  await trigger.click();
  await page.getByRole('button', { name: '작업 폴더 · 수정' }).click();
  const stats = page.getByTestId('workroom-files-diff-stats');
  if (!(await stats.waitFor({ timeout: 8_000 }).then(() => true, () => false))) { fail('the opened change shows no counts'); return; }
  // The queued turn starts: the next live read (a screen change wakes it) reports the session working.
  const started = Date.now();
  mac.state.conversation = { earlier: 0, turns: [...mac.state.conversation.turns, { index: 3, request: '테스트도 돌려 주세요', startedAt: started, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false }] };
  mac.state.live = () => ({ state: 'working', since: started, exact: true, lastOutputAt: Date.now(), turn: { index: 3, note: null, noteAt: null, steps: null, tools: { commands: 1, edits: 0, reads: 0, other: 0, failed: 0 }, files: null, partial: false }, compaction: null });
  mac.state.chunks.push({ seq: mac.state.chunks.length + 1, text: '\r\n테스트를 돌립니다\r\n' });
  const headline = strip.getByTestId('workroom-live-headline');
  if (!(await until(async () => /^턴 3 · 실행 중/.test((await headline.innerText().catch(() => '')).trim()), 15_000))) { fail(`the strip never read the working turn (headline ${JSON.stringify(await headline.innerText().catch(() => ''))})`); return; }
  await sleep(500);
  if (!(await page.locator('dialog.ai-terminal-mobile-files-dialog[open]').count())) fail('the open 「변경 보기」 closed when the next turn started');
  if ((await stats.innerText().catch(() => '')).trim() !== '+2 −1') fail('the diff being read went away when the next turn started');
  if (JSON.stringify(mac.state.fileRequests.map(r => r.action)) !== JSON.stringify(['changes.list', 'changes.read'])) fail(`the next turn re-read ${JSON.stringify(mac.state.fileRequests)}`);
  await tpShot(page, `${engine}-changes-kept`);
  // Closed, the button goes with the finished turn it belonged to.
  await page.getByRole('button', { name: '변경 보기 닫기' }).click();
  if (!(await until(async () => (await trigger.count()) === 0, 3_000))) fail('「변경 보기」 stayed on a working turn after its dialog closed');
  if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('「변경 보기」 sent input or resized the PTY');
});

await reviewCase('tp-compact-busy-390x844', { width: 390, height: 844 }, { fixture: { activity: [{ sessionId: SESS.long, state: 'working', since: Date.now() - 5_000, exact: true }] } }, async ({ page, mac, view, fail }) => {
  const engine = tpEngine(page);
  mac.state.contextPercent = 93;
  mac.state.chunks.push({ seq: 2, text: '\r\n✽ Osmosing… (13s · ↓ 67 tokens)\r\n  ? for shortcuts · esc to interrupt\r\n' });
  await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
  await view.waitFor();
  const strip = view.getByTestId('workroom-context-strip');
  if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('93% used shows no context strip'); return; }
  if ((await strip.getAttribute('data-level')) !== 'danger') fail('93% is not shown at the danger level');
  const button = strip.getByTestId('workroom-compact-button');
  if (!(await until(() => button.isDisabled(), 6_000))) fail('「압축」 is on while the AI works');
  const reason = await strip.getByTestId('workroom-compact-reason').innerText().catch(() => '');
  if (!reason.includes('AI가 일하는 중입니다')) fail(`no reason in words while it is off: ${JSON.stringify(reason)}`);
  await tpShot(page, `${engine}-390x844-busy`);
  const inputs = mac.state.inputs.length;
  await button.click({ force: true }).catch(() => {});
  await sleep(800);
  if (await strip.getByTestId('workroom-compact-confirm').count()) fail('a press while it is off asked to send');
  if (mac.state.inputs.length !== inputs) fail('a press while it is off sent input');
});

// M3 C8: on a v5 Mac the transcript's compaction mark settles 「압축」 within seconds (no lower context reading needed), and a
// fresh v5 state decides whether it may be pressed (the screen's 「esc to interrupt」 guess only without one).
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`tp-compact-transcript-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    const lead = 10 * 60_000, finishedAt = Date.now() + lead - 30_000;
    mac.state.contextPercent = 82;
    mac.state.conversationRuntime = true;
    mac.state.conversationLive = true;
    mac.state.macClockLead = lead;
    mac.state.conversation = tpRunning(finishedAt - 60_000);
    mac.state.conversation.turns[1] = { ...mac.state.conversation.turns[1], endedAt: finishedAt, endExact: true, outcome: 'finished', files: 1 };
    // C0: an older compaction the strip already saw. A stale 「esc to interrupt」 on screen is overruled by the fresh v5 state.
    const c0 = { at: finishedAt - 600_000, trigger: 'auto', beforeTokens: 160_000, afterTokens: 30_000 };
    mac.state.live = { state: 'turn-finished', since: finishedAt, exact: true, lastOutputAt: finishedAt, turn: null, compaction: c0 };
    mac.state.chunks.push({ seq: 2, text: '\r\n✽ Osmosing… (13s · ↓ 67 tokens)\r\n  ? for shortcuts · esc to interrupt\r\n' });
    // The Mac writes the compaction mark to the transcript right after /compact is typed (the context reading stays at 82%).
    mac.state.onInput = data => { if (data === '/compact\r') setTimeout(() => {
      mac.state.live = { ...mac.state.live, compaction: { at: Date.now() + lead, trigger: 'manual', beforeTokens: 152_000, afterTokens: 18_000 } };
    }, 300); };
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    if (!(await view.getByTestId('workroom-live-strip').waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('the v5 Mac shows no progress strip'); return; }
    const strip = view.getByTestId('workroom-context-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('82% used shows no context strip'); return; }
    const button = strip.getByTestId('workroom-compact-button');
    if (!(await until(async () => !(await button.isDisabled()), 6_000))) fail('「압축」 stays off although the fresh v5 state says the turn finished');
    const inputs = mac.state.inputs.length;
    await button.click();
    await strip.getByTestId('workroom-compact-confirm').click({ timeout: 3_000 });
    if (!(await until(() => mac.state.inputs.length > inputs, 5_000))) { fail('「압축 보내기」 sent nothing'); return; }
    const sentAt = Date.now();
    const status = strip.getByTestId('workroom-compact-status');
    if (!(await until(async () => (await status.innerText()).includes('압축됨'), 8_000))) fail(`the transcript mark did not settle it within 8 s: ${JSON.stringify(await status.innerText())}`);
    else {
      const text = (await status.innerText()).trim();
      if (!text.startsWith('압축됨 · 152k → 18k 토큰')) fail(`the confirmation reads ${JSON.stringify(text)}`);
      if (Date.now() - sentAt > 8_000) fail('the confirmation came late');
    }
    await tpShot(page, `${engine}-${tag}-compact-transcript`);
    await sleep(1_500);
    if (JSON.stringify(mac.state.inputs.slice(inputs)) !== JSON.stringify(['/compact\r'])) fail(`compact typed ${JSON.stringify(mac.state.inputs.slice(inputs))}`);
  });
}

// Review M3-10 (2026-12-05): the progress strip keeps the session view's layout contracts — the same terminal bounds as the
// matrix's 「session」 step (≥55% of a portrait phone from 375pt, ≥50% on the SE, ≥ the 248px inline card in landscape and the
// 191px of the app's 832×330 web view) and the focused composer inside a simulated keyboard's visible area. A long note wraps
// on a narrow screen, so these are the strip's tallest cases.
const tpLongNote = '마이그레이션 검사를 고친 뒤 테스트를 돌리고 실패한 항목을 하나씩 다시 확인합니다';
for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 926, height: 428 }, { width: 832, height: 330 }]) {
  const tag = `${size.width}x${size.height}`;
  await reviewCase(`tp-strip-layout-${tag}`, size, {}, async ({ page, mac, view, fail }) => {
    const engine = tpEngine(page);
    const W = size.width, H = size.height, portrait = H > W;
    tpLiveMac(mac, 0);
    const base = tpLive(0);
    mac.state.live = () => { const live = base(); return { ...live, turn: { ...live.turn, note: tpLongNote } }; };
    await page.locator(`${ROWS}[data-session-id="${SESS.long}"]`).click();
    await view.waitFor();
    const strip = view.getByTestId('workroom-live-strip');
    if (!(await strip.waitFor({ timeout: 10_000 }).then(() => true, () => false))) { fail('a running turn on a v5 Mac shows no progress strip'); await tpShot(page, `${engine}-${tag}-strip-layout-failed`); return; }
    await sleep(300);
    const g = await page.evaluate(() => window.__layout.sessionView());
    const s = await strip.boundingBox();
    const headline = await strip.getByTestId('workroom-live-headline').boundingBox();
    if (!g.surface) { fail('no terminal in the session view'); return; }
    if (portrait && g.surface.height < (W >= 375 ? 0.55 : 0.5) * H) fail(`with the strip the terminal is ${Math.round(g.surface.height)}px of a ${H}px screen (under ${W >= 375 ? 55 : 50}%)`);
    // Landscape: the strip takes no height at all (it lies over the terminal), so the terminal is what it is without it; the
    // bound applies where the view meets it without a strip (832×330 does not at 251caff69 either: 160px — a separate defect).
    const bare = await view.evaluate(el => {
      const strip = el.querySelector('[data-testid="workroom-live-strip"]'), surface = el.querySelector('.ai-terminal-surface');
      strip.style.display = 'none';
      const height = surface.getBoundingClientRect().height;
      strip.style.display = '';
      return height;
    });
    if (!portrait && Math.abs(g.surface.height - bare) > 0.5) fail(`in landscape the strip takes ${Math.round(bare - g.surface.height)}px of the terminal (${Math.round(bare)} → ${Math.round(g.surface.height)}px)`);
    const bound = Math.min(Math.round(0.58 * H), 400);
    if (!portrait && bare >= bound && g.surface.height < bound) fail(`with the strip the terminal is ${Math.round(g.surface.height)}px tall in landscape (under ${bound}px)`);
    if (!portrait && bare < bound) notes.push(`${engine} tp-strip-layout-${tag}: without the strip the terminal is already ${Math.round(bare)}px (under ${bound}px)`);
    if (!s || s.y < g.view.top - 0.5 || s.x < -0.5 || s.x + s.width > W + 0.5) fail(`the strip is not inside the view: ${JSON.stringify(s)}`);
    if (!headline || headline.height < 1 || headline.x + headline.width > W + 0.5) fail(`the strip's headline is not shown on one screen: ${JSON.stringify(headline)}`);
    if (s && g.composer && s.y + s.height > g.composer.top + 0.5) fail(`the strip (${Math.round(s.y)}–${Math.round(s.y + s.height)}) reaches the composer at ${Math.round(g.composer.top)}`);
    if (!portrait && H <= 380) {
      const reach = await view.evaluate(el => {
        const scroller = el.querySelector('.ai-terminal-session-view-scroll');
        const surface = scroller?.querySelector(':scope > .ai-terminal-surface');
        return scroller && surface ? { bottom: surface.getBoundingClientRect().bottom, viewportBottom: scroller.getBoundingClientRect().bottom } : null;
      });
      if (!reach || reach.bottom > reach.viewportBottom + 1) fail(`with the strip the short landscape terminal is clipped (${JSON.stringify(reach)})`);
    }
    notes.push(`${engine} tp-strip-layout-${tag}: terminal ${Math.round(g.surface.height)}px, strip ${Math.round(s?.height ?? 0)}px`);
    await tpShot(page, `${engine}-${tag}-strip-layout`);
    // The keyboard (simulated as in 「session-keyboard」): the focused composer stays inside the visible area, under the strip.
    const keyboard = Math.round(H * (portrait ? (H < 700 ? 0.46 : 0.42) : 0.49));
    const height = H - keyboard;
    await view.getByLabel('워크룸 입력').focus();
    await page.evaluate(height => {
      const vv = window.visualViewport;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => height });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
      vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll'));
    }, height);
    await page.waitForFunction(height => {
      const r = document.querySelector('[data-testid="workroom-session-view"]')?.getBoundingClientRect();
      return !!r && Math.abs(r.height - height) < 1;
    }, height, { timeout: 5_000 }).catch(() => {});
    await sleep(300);
    const k = await page.evaluate(() => window.__layout.sessionView());
    if (!k.composer || k.composer.top < -0.5 || k.composer.bottom > height + 0.5)
      fail(`with a ${keyboard}px keyboard the focused composer (${k.composer ? `${Math.round(k.composer.top)}–${Math.round(k.composer.bottom)}` : 'missing'}) is outside the visible 0–${height}`);
    const ks = await strip.boundingBox();
    if (ks && k.composer && ks.y + ks.height > k.composer.top + 0.5) fail(`with the keyboard up the strip (${Math.round(ks.y)}–${Math.round(ks.y + ks.height)}) reaches the composer at ${Math.round(k.composer.top)}`);
    if (!(await view.getByLabel('워크룸 입력').evaluate(el => el === document.activeElement))) fail('the composer lost focus');
    await tpShot(page, `${engine}-${tag}-strip-layout-keyboard`);
    if (mac.state.inputRequests !== 0 || mac.state.resizes.length !== 0) fail('watching the strip sent input or resized the PTY');
  });
}

for (const note of notes) console.log(`note: ${note}`);
if (failures.length) {
  console.error(`\n${failures.length} layout failure(s):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('remote phone layout: all checks passed');
