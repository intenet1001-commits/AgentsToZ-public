/**
 * The Workroom rail layout (2026-11-07, docs/research/2026-11-07-workroom-herdr): a dedicated view at least
 * WORKROOM_RAIL_MIN_WIDTH wide keeps its sessions in a left rail grouped by project, shows each state by shape,
 * puts 「응답 필요」 in one pill, moves with ⌘1–9 and ⌘J, and lets the terminal fill the window without a page scroll.
 * Narrower, the strip layout stays (the 800px browser-split budgets were measured for it).
 *
 * Isolated: a Vite build plus synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no 3001, no Supabase, no CLI.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-rail.e2e.mjs <dir>
 */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {S, POPOUT, serveDist, openFixture} from './fixtures/workroom-rail-fixture.mjs';

const dist = process.argv[2];
if (!dist) throw new Error('usage: bun tests/workroom-rail.e2e.mjs <vite build dir>');
const server = serveDist(dist);
const browser = await chromium.launch();
let failed = 0;
const check = async (name, run) => {
  try { await run(); console.log(`ok  ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n     ${error instanceof Error ? error.message : error}`); }
};
const until = async (probe, message, timeout = 10_000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(message); await new Promise(r => setTimeout(r, 100)); }
};
const selectedId = page => page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-session-id');

async function popout(width, height, theme = 'dark') {
  const opened = await openFixture(browser, server, {width, height, theme, path: POPOUT});
  await opened.page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
  await opened.page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
  return opened;
}

try {
  const {page, context} = await popout(1280, 820);
  try {
    await until(async () => (await page.locator('.ai-terminal-panel--rail').count()) === 1, 'No rail layout at 1280×820');

    await check('rows are grouped by project in first-appearance order, the project name moves to the heading', async () => {
      const groups = await page.locator('.ai-terminal-tab-group').evaluateAll(els => els.map(el => ({
        title: el.querySelector('.ai-terminal-tab-group-title')?.textContent ?? '',
        rows: [...el.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-session-id')),
      })));
      // The 총괄 badge needs the host's OPS id, which this fixture does not serve; the heading is the project either way.
      assert.deepEqual(groups.map(g => g.title.replace(/총괄$/, '')), ['AgentsToZ_byCS', 'ShadowLoop', 'AgentsToZ-OPS']);
      assert.deepEqual(groups.map(g => g.rows), [[S.a, S.b], [S.c], [S.d]]);
      // The visible row reads as its agent; its accessible name still carries the project, the agent and the state.
      assert.match(await page.getByRole('tab', {name: /AgentsToZ_byCS · codex/}).innerText(), /codex/);
    });

    await check('each state is a shape; only 「응답 필요」 shows its word, as the one pill', async () => {
      const tones = await page.locator('[role="tab"]').evaluateAll(els => Object.fromEntries(els.map(el => [el.getAttribute('data-session-id'), el.getAttribute('data-tone')])));
      assert.deepEqual(tones, {[S.a]: 'needs-answer', [S.b]: 'working', [S.c]: 'finished', [S.d]: 'waiting'});
      const shown = await page.locator('[role="tab"] .ai-terminal-tab-state').evaluateAll(els => els.map(el => el.getBoundingClientRect().width > 2 ? el.textContent : null));
      assert.deepEqual(shown, ['응답 필요', null, null, null]);
      const pill = page.getByTestId('workroom-attention-jump');
      assert.match(await pill.innerText(), /응답 필요\s*1/);
    });

    await check('#8: a rail row shows its hover card (not a title tip) beside the rail, at once with the keyboard, closed by Escape', async () => {
      const card = page.getByTestId('session-hover-card'), row = page.locator(`.ai-terminal-tab[data-session-id="${S.b}"]`);
      assert.equal(await page.locator('.ai-terminal-tab[role="tab"][data-session-id][title]').count(), 0, 'rail session rows carry no title tip');
      await row.hover(); await page.waitForTimeout(120);
      assert.equal(await card.count(), 0, 'the card waits 350 ms');
      await card.waitFor({state: 'visible', timeout: 2000});
      const text = await card.innerText();
      assert.match(text, /기기: 이 Mac/); assert.match(text, /진행 중인 턴/, 'a working session says its turn is in progress'); assert.match(text, /작업 중 · \d\d:\d\d 시작|작업 중 · \d+월 \d+일 \d\d:\d\d 시작/);
      const [cardBox, rowBox] = [await card.boundingBox(), await row.boundingBox()];
      assert.ok(cardBox && rowBox && cardBox.x >= rowBox.x + rowBox.width, 'the card sits beside the rail, not over it');
      await page.mouse.move(900, 400); await card.waitFor({state: 'detached'});
      await page.keyboard.press('Shift'); await row.focus(); await card.waitFor({state: 'visible', timeout: 500});
      assert.equal(await row.getAttribute('aria-describedby'), await card.getAttribute('id'));
      await page.keyboard.press('Escape'); await card.waitFor({state: 'detached'});
      await row.blur();
    });

    await check('⌘1–9 picks the n-th row and ⌘J goes to the next 「응답 필요」', async () => {
      await page.locator('.ai-terminal-tab[data-session-id="' + S.c + '"]').hover();
      await page.keyboard.press('Meta+Digit2');
      await until(async () => (await selectedId(page)) === S.b, '⌘2 did not select the second row');
      await page.keyboard.press('Meta+Digit4');
      await until(async () => (await selectedId(page)) === S.d, '⌘4 did not select the fourth row');
      await page.keyboard.press('Meta+Digit9');
      await page.waitForTimeout(200);
      assert.equal(await selectedId(page), S.d, '⌘9 with four rows must do nothing');
      await page.keyboard.press('Meta+KeyJ');
      await until(async () => (await selectedId(page)) === S.a, '⌘J did not go to the 응답 필요 session');
      await page.getByRole('tab', {name: /ShadowLoop/}).click();
      await page.getByTestId('workroom-attention-jump').click();
      await until(async () => (await selectedId(page)) === S.a, 'The pill did not go to the 응답 필요 session');
    });

    await check('the terminal fills the window and nothing scrolls the page', async () => {
      const box = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="ai-terminal-panel"]');
        const screen = document.querySelector('.ai-terminal-screen').getBoundingClientRect();
        return {pageH: document.documentElement.scrollHeight, pageW: document.documentElement.scrollWidth, panelScroll: panel.scrollHeight - panel.clientHeight, screen: screen.height};
      });
      assert.ok(box.pageH <= 820 && box.pageW <= 1280, `page scrolls: ${box.pageW}×${box.pageH}`);
      assert.ok(box.panelScroll <= 1, `the panel scrolls by ${box.panelScroll}px`);
      assert.ok(box.screen >= 360, `terminal only ${box.screen}px tall`);
    });

    await check('terminal focus collapses the rail without remounting the terminal or dropping a draft', async () => {
      const toggle=page.getByTestId('workroom-terminal-focus'),sessionTabs=page.getByRole('tablist');
      const surface=page.locator('.ai-terminal-surface'),composer=page.getByLabel('워크룸 입력');
      const terminal=await page.locator('.xterm').elementHandle();assert.ok(terminal);
      const before=(await surface.boundingBox()).width,original=await selectedId(page);
      await composer.fill('보내지 않은 테스트 초안');
      const artifacts=process.env.WORKROOM_FOCUS_EVIDENCE_DIR;
      if(artifacts)await page.screenshot({path:`${artifacts}/desktop-normal.png`,animations:'disabled'});
      await toggle.click();await sessionTabs.waitFor({state:'hidden'});
      const focused=(await surface.boundingBox()).width;
      console.log(`terminal width at 1280×820 · normal ${before}px · focused ${focused}px`);
      assert.ok(focused-before>=200,`terminal grew from ${before}px to ${focused}px`);
      assert.equal(await toggle.getAttribute('aria-pressed'),'true');
      assert.equal(await terminal.evaluate(el=>el===document.querySelector('.xterm')),true);
      assert.ok(await composer.isVisible());assert.equal(await composer.inputValue(),'보내지 않은 테스트 초안');
      if(artifacts)await page.screenshot({path:`${artifacts}/desktop-focus.png`,animations:'disabled'});
      await composer.focus();
      await page.keyboard.press('Meta+KeyK');
      const finder=page.getByRole('dialog',{name:'세션 찾기'});
      await finder.getByRole('combobox').waitFor();
      await page.keyboard.press('Escape');
      await finder.waitFor({state:'hidden'});
      assert.equal(await composer.evaluate(el=>document.activeElement===el),true,'session search returns to the focused terminal draft');
      await composer.clear();
      const switcher=page.getByLabel('세션 바꾸기');
      await switcher.waitFor();
      await switcher.selectOption(S.c);
      await until(async()=>await selectedId(page)===S.c,'the compact header opens the other session');
      assert.equal(await toggle.getAttribute('aria-pressed'),'true','switching from the header keeps terminal focus mode');
      await switcher.selectOption(original);
      await until(async()=>await selectedId(page)===original,'the compact header reopens the original session');
      await toggle.click();await sessionTabs.waitFor();
    });

    await check('the session finder searches by project and agent and Escape leaves the current terminal alone', async () => {
      const finder = page.getByRole('dialog', {name: '세션 찾기'});
      await page.getByRole('button', {name: '세션 찾기'}).click();
      assert.equal(await finder.getByRole('combobox').evaluate(input => document.activeElement === input), true);
      await finder.getByRole('combobox').fill('shadowloop');
      await finder.getByRole('combobox').press('Enter');
      await until(async () => (await selectedId(page)) === S.c, 'the matching session did not open');
      const composer = page.getByTestId('workroom-command-composer');
      const field = composer.locator('textarea');
      await field.focus();
      await page.keyboard.press('Meta+KeyK');
      await finder.getByRole('combobox').fill('unlisted project');
      await finder.getByRole('status').waitFor();
      await page.keyboard.press('Escape');
      await finder.waitFor({state:'hidden'});
      assert.equal(await selectedId(page), S.c);
      assert.equal(await field.evaluate(el => document.activeElement === el), true, 'Escape did not restore input focus');
    });

    await check('every control keeps its test id and stays on screen', async () => {
      // ux-a (2026-12-01): the everyday screen keeps these in view…
      const visible = async ids => { for (const id of ids) {
        const el = page.getByTestId(id);
        await el.first().waitFor({state:'visible',timeout:5_000});
        assert.equal(await el.count(), 1, `${id} must appear exactly once`);
      } };
      await visible(['workroom-rail-new-session', 'workroom-restart', 'workroom-header-menu', 'workroom-browser-view-terminal', 'workroom-browser-toggle', 'workroom-browser-only',
        'workroom-command-composer', 'workroom-keys-row-toggle', 'workroom-shared-shell', 'workroom-session-footer', 'workroom-context-usage', 'workroom-memory-chip']);
      // ux-b (2026-12-01): 상태 확인 lives in the one memory chip's popover.
      await page.getByTestId('workroom-memory-chip').click();
      assert.ok(await page.getByTestId('workroom-save-check').isVisible(), 'workroom-save-check is in the memory popover');
      await page.getByTestId('workroom-memory-chip').click();
      // …「⋯」 holds the session tools (the pop-out button is absent in a pop-out)…
      assert.equal(await page.getByTestId('workroom-popout').count(), 0);
      await page.getByTestId('workroom-header-menu').click();
      await visible(['workroom-font-decrease', 'workroom-font-size', 'workroom-font-increase', 'workroom-team-open', 'workroom-unfinished-work', 'workroom-schedule-open',
        'workroom-remember-session', 'workroom-memory-drawer-open', 'workroom-restart-or-close']);
      await page.getByTestId('workroom-memory-drawer-open').click();
      await visible(['workroom-memory-drawer']);
      await page.locator('[data-testid="workroom-memory-drawer"] > summary').click();
      await page.getByTestId('workroom-memory-drawer').waitFor({state: 'detached'});
      // …the key strip unfolds on request and scrolls sideways; each key is still reachable…
      await page.getByTestId('workroom-keys-row-toggle').click();
      await visible(['workroom-slash-bar', 'workroom-slash-pad-toggle']);
      await page.locator('.ai-terminal-toolstrip .ai-terminal-key', {hasText: 'Enter'}).scrollIntoViewIfNeeded();
      assert.ok(await page.locator('.ai-terminal-toolstrip .ai-terminal-key', {hasText: 'Enter'}).isVisible());
      await page.getByTestId('workroom-keys-row-toggle').click();
      // …and 「+ 새 세션」 carries the launch choices, with the account and bypass under 「고급」.
      await page.getByTestId('workroom-rail-new-session').click();
      await visible(['workroom-new-task-request', 'workroom-new-task-project', 'workroom-new-task-agent', 'workroom-new-window', 'workroom-new-task-start']);
      await page.locator('[data-testid="workroom-new-task-advanced"] > summary').click();
      await visible(['cli-account-picker']);
      await page.getByTestId('workroom-new-task-close').click();
      await page.getByTestId('workroom-new-task-sheet').waitFor({state: 'detached'});
    });

    await check('「+ 새 세션」 opens over the rail and leaves it in place', async () => {
      await page.getByTestId('workroom-rail-new-session').click();
      await page.getByTestId('workroom-new-task-sheet').waitFor();
      assert.equal(await page.locator('.ai-terminal-panel--rail').count(), 1, 'the rail gave way to the card');
      await page.keyboard.press('Escape');
      await page.getByTestId('workroom-new-task-sheet').waitFor({state: 'detached'});
      assert.equal(await page.locator('.ai-terminal-panel--rail').count(), 1);
    });
  } finally { await context.close(); }

  await check('just above the rail width, every session control is reachable (none spills off the left edge)', async () => {
    const {page: tight, context: tightContext} = await popout(900, 760, 'gray');
    try {
      await until(async () => (await tight.locator('.ai-terminal-panel--rail').count()) === 1, 'No rail layout at 900×760');
      const spill = await tight.evaluate(() => {
        const group = document.querySelector('.ai-terminal-panel--rail .ai-terminal-rail-head');
        const left = group.getBoundingClientRect().left;
        return [...group.children].filter(el => el.getClientRects().length && el.getBoundingClientRect().left < left - 1)
          .map(el => el.getAttribute('data-testid') || el.className);
      });
      assert.deepEqual(spill, [], `controls cut off on the left: ${spill.join(', ')}`);
      const more = tight.getByTestId('workroom-header-menu');
      assert.ok(await more.isVisible(), '「⋯」 is not reachable');
      await more.click();
      const settings = tight.locator('[role=menu] .workroom-settings > summary');
      assert.ok(await settings.isVisible(), '「워크룸 설정」 is not reachable');
      const last = tight.getByTestId('workroom-restart-or-close');
      await last.scrollIntoViewIfNeeded();
      assert.ok(await last.isVisible(), 'the last control is not reachable');
      await tight.keyboard.press('Escape');
      const page = await tight.evaluate(() => ({w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight}));
      assert.ok(page.w <= 900 && page.h <= 760, `page scrolls at 900: ${page.w}×${page.h}`);
    } finally { await tightContext.close(); }
  });

  await check('below the rail width the strip layout stays as it was', async () => {
    const {page: narrow, context: narrowContext} = await popout(800, 814, 'gray');
    try {
      await narrow.waitForTimeout(600);
      assert.equal(await narrow.locator('.ai-terminal-panel--rail').count(), 0);
      assert.equal(await narrow.locator('.ai-terminal-tab-group').count(), 0);
      assert.equal(await narrow.getByTestId('workroom-attention-jump').count(), 0);
      assert.equal(await narrow.locator('.ai-terminal-head [data-testid="workroom-new-window"]').count(), 1, 'the new-window row belongs to the header here');
    } finally { await narrowContext.close(); }
  });

  await check('a short desktop window can fold the horizontal session strip without losing its place', async () => {
    const {page,context}=await popout(800,660,'gray');
    try {
      const tabs=page.getByRole('tablist'),toggle=page.getByTestId('workroom-terminal-focus');
      const surface=page.locator('.ai-terminal-surface'),composer=page.getByLabel('워크룸 입력');
      await tabs.waitFor();await composer.fill('좁은 창의 초안');
      const session=await selectedId(page),terminal=await page.locator('.xterm').elementHandle();assert.ok(terminal);
      await page.locator('.ai-terminal-panel').evaluate(panel=>{panel.scrollTop=0;});
      const before=await surface.boundingBox();
      const beforeDraft=await composer.boundingBox();
      const artifacts=process.env.WORKROOM_COMPACT_EVIDENCE_DIR;
      if(artifacts)await page.screenshot({path:`${artifacts}/desktop-compact-before.png`,animations:'disabled'});
      await toggle.click();await tabs.waitFor({state:'hidden'});
      const after=await surface.boundingBox();
      const afterDraft=await composer.boundingBox();
      console.log(`terminal top at 800×660 · normal ${before.y}px · focused ${after.y}px · output height ${before.height}→${after.height}px`);
      assert.ok(before.y-after.y>=40,'the terminal starts closer to the top of the short viewport');
      assert.ok(after.height>=before.height);
      assert.ok(beforeDraft.y+beforeDraft.height>660&&afterDraft.y+afterDraft.height<=660,'the whole draft is usable without scrolling in the short window');
      assert.equal(await composer.inputValue(),'좁은 창의 초안');
      assert.equal(await terminal.evaluate(node=>node===document.querySelector('.xterm')),true);
      if(artifacts)await page.screenshot({path:`${artifacts}/desktop-compact-after.png`,animations:'disabled'});
      await toggle.click();await tabs.waitFor();assert.equal(await selectedId(page),session);
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    } finally {await context.close();}
  });
} finally {
  await browser.close();
  server.stop(true);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('workroom rail: all checks passed');
