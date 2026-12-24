/**
 * The desktop Workroom's calm chrome (ux-a, 2026-12-01): a header with the title, a status dot, 「다시 시작」 and one 「⋯」;
 * an answer card over the composer while a session waits for an answer; the key strip folded; one 「+」 for attachments;
 * errors under the composer; 「+ 새 세션」 at the top of the rail opening a card with the request first; ended rows that
 * say how they ended; the rail folding for the browser; and focus that lands in the composer.
 *
 * Isolated: a Vite build plus the rail fixture's synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no 3001, no
 * Supabase, no CLI. Screenshots go to WORKROOM_CHROME_EVIDENCE_DIR when it is set.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-desktop-chrome.e2e.mjs <dir>
 */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {S, P, SESSIONS, ACTIVITY, POPOUT, serveDist, openFixture} from './fixtures/workroom-rail-fixture.mjs';

const dist = process.argv[2];
if (!dist) throw new Error('usage: bun tests/workroom-desktop-chrome.e2e.mjs <vite build dir>');
const evidence = process.env.WORKROOM_CHROME_EVIDENCE_DIR;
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
const activeTestId = page => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? '');

/** The audits' controls dump: every visible, enabled-or-not interactive element inside the viewport. */
const visibleControls = page => page.evaluate(() => [...document.querySelectorAll('button, select, textarea, input:not([type=hidden]), summary, a[href]')]
  .filter(el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    return el.checkVisibility ? el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) : true;
  }).map(el => `${el.tagName.toLowerCase()}|${el.getAttribute('data-testid') ?? ''}|${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}`));

async function popout(width, height, {screen} = {}) {
  const opened = await openFixture(browser, server, {width, height, theme: 'dark', path: POPOUT});
  const {page} = opened;
  // Record what the panel sends; key input answers as delivered so the answer card's press can be asserted.
  const sent = []; const mode = {failInput: false};
  await page.route('**/api/agent-runtime/terminals', async route => {
    const body = route.request().postDataJSON() ?? {};
    // `screen` replaces the fixture's CLI screen (for a question the answer parser cannot read).
    if (screen && body.operation === 'read') {
      const session = SESSIONS.find(item => item.id === body.sessionId);
      if (session) {
        const available = typeof screen === 'function' ? screen(session.id, Number(body.after ?? 0)) : body.after ? [] : [{seq: 1, text: screen}];
        const chunks = available.slice(0,4);
        return route.fulfill({status: 200, json: {session, chunks, nextCursor: chunks.at(-1)?.seq ?? body.after ?? 0, truncated: false, hasMore: chunks.length < available.length}});
      }
    }
    if (['input', 'submit', 'start', 'submission'].includes(body.operation)) sent.push(body);
    if (body.operation === 'input' && !mode.failInput) return route.fulfill({status: 200, json: {session: SESSIONS.find(item => item.id === body.sessionId)}});
    return route.fallback();
  });
  await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
  await page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
  await until(async () => (await page.locator('.ai-terminal-panel--rail').count()) === 1, `No rail layout at ${width}×${height}`);
  return {...opened, sent, mode};
}

try {
  {
    const firstLine = page => page.locator('.xterm-rows > div').evaluateAll(rows => {
      for (const row of rows) {
        const number = /ROW-([0-9]{3})/.exec(row.textContent)?.[1];
        if (number) return Number(number);
      }
      return null;
    });
    const lines = Array.from({length:140}, (_,index) => `ROW-${String(index).padStart(3,'0')} · 한국어 테스트\r\n`);
    const chunks = Array.from({length:7}, (_,index) => ({seq:index+1,text:lines.slice(20*index,20*index+20).join('')}));
    const {page, context, sent} = await popout(1280, 800, {screen:(_id,after)=>chunks.filter(chunk=>chunk.seq>after)});
    try {
      await check('1280×800: desktop output uses native wheel distance and preserves precise scrolling', async () => {
        const terminal = page.locator('.xterm-screen');
        await page.reload();
        const rowRegion = page.locator('.xterm-rows').first();
        await until(async () => (await rowRegion.innerText()).includes('ROW-139'),'the long answer did not reach the visible terminal',7000);
        const baseline = await firstLine(page);
        const rows = await terminal.locator('.xterm-rows > div').count();
        const view = await terminal.boundingBox();
        assert.ok(baseline > 20 && view && rows > 10);
        const nativeScroll = page.locator('.ai-terminal-screen--native-scroll');
        const browserOffset = () => nativeScroll.evaluate(node => node.scrollTop);
        const beforeWheel = await browserOffset();
        await terminal.hover();
        await page.mouse.wheel(0,-120);
        await until(async () => await firstLine(page) < baseline,'the wheel did not move the terminal');
        const distance = beforeWheel - await browserOffset();
        assert.ok(Math.abs(distance - 120) <= 1, `browser scrolled ${distance}px for one wheel input`);
        const actual = baseline - await firstLine(page);
        const expectedRows = Math.trunc(distance / (view.height / rows));
        assert.ok(Math.abs(actual - expectedRows) <= 1, `terminal moved ${actual} rows instead of ${expectedRows}`);

        await page.getByTestId('workroom-terminal-latest').click();
        await until(async () => await firstLine(page) === baseline,'return to latest should align the same view');
        await terminal.hover();
        await page.mouse.wheel(0,-1);
        await until(async () => await browserOffset() < beforeWheel,'the first precise pixel reached the native scroller');
        assert.equal(await firstLine(page),baseline,'one precise pixel does not jump a whole line');
        const steps = Math.ceil(view.height / rows);
        for (let i=1;i<steps;i++) await page.mouse.wheel(0,-1);
        await until(async () => await firstLine(page) === baseline-1,'precise pixels should reach exactly one row');
        assert.deepEqual(sent.filter(request=>request.operation==='input'),[],'reading output sends no PTY input');
      });
    } finally { await context.close(); }
  }
  {
    const active = ACTIVITY.find(item => item.id === S.a);
    const original = active.state;
    active.state = 'idle';
    const {page, context, sent} = await popout(1280, 800, {screen: '준비됐습니다.\r\n'});
    try {
      await check('1280×800: the idle composer and closed tools leave more rows for the terminal', async () => {
        const help = page.getByTestId('workroom-inline-command-help');
        const keys = page.getByTestId('workroom-keys-row-toggle');
        const shell = page.getByTestId('workroom-shared-shell').getByRole('button', {name:'하단 터미널 펼치기'});
        const terminal = page.locator('.xterm-screen').first();
        const composer = page.getByRole('textbox', {name:'워크룸 입력'});
        const project = page.getByTestId('workroom-current-project');
        const browserView = page.getByTestId('workroom-browser-only');
        await keys.waitFor();await shell.waitFor();
        const rows = async (a, b) => {
          const [one, two] = await Promise.all([a.boundingBox(), b.boundingBox()]);
          return Math.min(one.y + one.height, two.y + two.height) - Math.max(one.y, two.y);
        };
        assert.ok(await rows(keys, shell) > 16, 'closed keys and the shell use the same row');
        assert.ok(await rows(help, composer) > 16, 'closed help sits beside the composer');
        assert.ok(await rows(project, browserView) > 16, 'project sessions and view selection use the same row');
        await until(async () => (await terminal.boundingBox()).height >= 480, 'the default terminal has fewer than 480 pixels for text');
        console.log(`idle terminal at 1280×800 · ${(await terminal.boundingBox()).height}px`);
        if (evidence) await page.screenshot({path:`${evidence}/1280-idle.png`,animations:'disabled'});
        await composer.fill('읽으면서 작성 중인 한글 초안');
        const before = sent.length;
        await help.press('Space');
        await page.getByTestId('workroom-inline-ime-hint').waitFor();
        await help.press('Space');
        assert.equal(await composer.inputValue(), '읽으면서 작성 중인 한글 초안');
        assert.equal(sent.length, before, 'showing help does not send terminal input');
        await keys.press('Space');
        await page.locator('.ai-terminal-toolstrip').waitFor();
        assert.ok(await rows(keys, shell) <= 0, 'open key controls keep their own row');
        await keys.press('Space');
      });
    } finally { active.state = original; await context.close(); }
  }
  for (const [width, height] of [[1280, 800], [1000, 700]]) {
    const {page, context, sent, mode} = await popout(width, height);
    try {
      if (evidence) await page.screenshot({path: `${evidence}/after-${width}.png`, animations: 'disabled'});

      await check(`${width}×${height}: the composer has focus when the window opens`, async () => {
        await until(async () => (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === '워크룸 입력', 'the composer did not take focus');
      });

      await check(`${width}×${height}: the header has ≤3 buttons and an untruncated title`, async () => {
        const head = await page.evaluate(() => {
          const bar = document.querySelector('.ai-terminal-current');
          const buttons = [...bar.querySelectorAll('button, summary')].filter(el => el.getClientRects().length && el.getBoundingClientRect().width > 1)
            .map(el => el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.textContent.trim());
          const title = bar.querySelector('[data-testid="workroom-session-title"]');
          return {buttons, title: title ? {text: title.textContent, scroll: title.scrollWidth, client: title.clientWidth} : null,
            topHead: document.querySelector('.ai-terminal-panel > .ai-terminal-head')?.getClientRects().length ?? 0};
        });
        assert.ok(head.buttons.length <= 3, `header buttons: ${head.buttons.join(', ')}`);
        assert.ok(head.title, 'no session title');
        assert.ok(head.title.scroll <= head.title.client, `title truncated: ${head.title.text} ${head.title.scroll}>${head.title.client}`);
        assert.equal(await page.getByTestId('workroom-popout').count(), 0, 'the pop-out offers 「새 창으로 분리」');
        assert.equal(await page.getByTestId('workroom-session-status').count(), 1);
      });

      await check(`${width}×${height}: 「⋯」 holds the moved controls, all reachable with the keyboard`, async () => {
        const toggle = page.getByTestId('workroom-header-menu');
        await toggle.focus();
        await page.keyboard.press('Enter');
        await page.getByRole('menu').waitFor();
        // Items are disabled while the panel is busy (the first list load); the menu skips disabled items like a native menu.
        await until(async () => await page.getByTestId('workroom-restart-or-close').isEnabled(), '「세션 종료」 stays disabled');
        const seen = new Set();
        for (let i = 0; i < 16; i++) { seen.add(await activeTestId(page)); await page.keyboard.press('ArrowDown'); }
        for (const id of ['workroom-font-decrease', 'workroom-team-open', 'workroom-unfinished-work', 'workroom-schedule-open', 'workroom-restart-or-close', 'workroom-remember-session'])
          assert.ok(seen.has(id), `${id} was not reached by ↓ (${[...seen].join(', ')})`);
        if (evidence && width === 1280) await page.screenshot({path: `${evidence}/after-1280-menu.png`, animations: 'disabled'});
        await page.keyboard.press('Escape');
        await page.getByRole('menu').waitFor({state: 'hidden'});
        assert.equal(await activeTestId(page), 'workroom-header-menu', 'Esc returns focus to 「⋯」');
        // The font steps keep the menu open and work.
        await toggle.click();
        const size = page.getByTestId('workroom-font-size');
        const before = Number(await size.textContent());
        await page.getByTestId('workroom-font-increase').click();
        assert.equal(Number(await size.textContent()), before + 1);
        await toggle.click();
        await page.getByRole('menu').waitFor({state: 'hidden'});
      });

      await check(`${width}×${height}: the answer card answers in one click with the digit key, not a paste`, async () => {
        const card = page.getByTestId('workroom-answer-card');
        await card.waitFor();
        const labels = await card.getByTestId('workroom-answer-choice').evaluateAll(els => els.map(el => el.querySelector('span').textContent));
        assert.deepEqual(labels, ['예', '예, 이 세션 동안 묻지 않기', '아니요']);
        const tones = await card.getByTestId('workroom-answer-choice').evaluateAll(els => els.map(el => el.dataset.tone));
        assert.deepEqual(tones, ['primary', 'secondary', 'plain']);
        if (width === 1280) {
          sent.length = 0;
          await card.getByRole('button', {name: '예', exact: true}).click();
          await until(async () => sent.some(b => b.operation === 'input'), 'no key was sent');
          const keys = sent.filter(b => b.operation === 'input');
          assert.deepEqual(keys.map(b => b.data), ['1'], `sent ${JSON.stringify(sent)}`);
          assert.equal(sent.filter(b => b.operation === 'submit' || b.operation === 'submission').length, 0, 'the answer must not be a submission');
        }
        // The card carries the digits, so the folded strip's 1/2/3 · Esc fallback (for a question without a readable list) stays away.
        assert.equal(await page.getByTestId('workroom-answer-keys').count(), 0);
      });

      await check(`${width}×${height}: the key strip is folded by default and remembered when shown`, async () => {
        assert.equal(await page.locator('.ai-terminal-toolstrip').count(), 0);
        await page.getByTestId('workroom-keys-row-toggle').click();
        await page.locator('.ai-terminal-toolstrip').waitFor();
        const chips = await page.locator('.ai-terminal-toolstrip .ai-terminal-slash-favorite').allInnerTexts();
        assert.ok(!chips.includes('/model') && !chips.includes('/effort'), `slash chips: ${chips.join(' ')}`);
        const strip = await page.locator('.ai-terminal-toolstrip').evaluate(el => ({over: el.scrollWidth > el.clientWidth + 1, fade: el.dataset.scrollFade ?? '', overflow: getComputedStyle(el).overflowX}));
        assert.equal(strip.overflow, 'auto');
        if (strip.over) assert.ok(strip.fade, 'an overflowing strip shows an edge fade');
        assert.equal(await page.evaluate(() => localStorage.getItem('agentstoz-workroom-desktop-keys-v1')), 'open');
        await page.getByTestId('workroom-keys-row-toggle').click();
        await page.locator('.ai-terminal-toolstrip').waitFor({state: 'detached'});
      });

      await check(`${width}×${height}: one 「+」 for attachments and the short placeholder`, async () => {
        const composer = page.getByLabel('워크룸 입력');
        assert.equal(await composer.getAttribute('placeholder'), 'AI에게 요청하기… (/ 명령 · @ 호출 · # 언급)');
        assert.equal(await page.getByTestId('workroom-attach-photo').count(), 0);
        await page.getByTestId('workroom-attach-menu').click();
        for (const id of ['workroom-attach-photo', 'workroom-attach-file']) assert.ok(await page.getByTestId(id).isVisible(), `${id} not in the 「+」 menu`);
        await page.keyboard.press('Escape');
        await page.getByTestId('workroom-attach-photo').waitFor({state: 'detached'});
        // The long hint line waits behind 「?」.
        assert.equal(await page.locator('.ai-terminal-command > .ai-terminal-hint').filter({hasText: 'Shift+Enter'}).count(), 0);
        assert.equal(await page.getByTestId('workroom-inline-command-help').count(), 1);
      });

      await check(`${width}×${height}: a send failure shows under the composer, not as the window banner`, async () => {
        const composer = page.getByLabel('워크룸 입력');
        mode.failInput = true; await composer.fill('실패할 요청');
        const send = page.getByRole('button', {name: '현재 세션에 전송', exact: true});
        assert.equal(await send.innerText(), '보내기');
        assert.match(await send.getAttribute('class'), /ai-terminal-start--ready/);
        await send.click();
        const error = page.getByTestId('workroom-composer-error');
        await error.waitFor();
        const [field, box] = [await page.locator('.ai-terminal-command-field').boundingBox(), await error.boundingBox()];
        assert.ok(box.y >= field.y + field.height - 1 && box.y - (field.y + field.height) <= 16, `error at ${box.y}, composer ends at ${field.y + field.height}`);
        assert.equal(await page.getByTestId('workroom-notice').count(), 0);
        assert.equal(await page.locator('.ai-terminal-launch-error').count(), 0, 'the window banner shows the send failure');
        assert.ok(await error.getByRole('button', {name: '오류 닫기'}).isVisible());
        assert.equal(await error.locator('summary').innerText(), '자세히');
        if (evidence && width === 1280) await page.screenshot({path: `${evidence}/after-1280-error.png`, animations: 'disabled'});
        await error.getByRole('button', {name: '오류 닫기'}).click();
        await error.waitFor({state: 'detached'});
        await page.waitForTimeout(1500);
        assert.equal(await error.count(), 0, `the error came back: ${JSON.stringify(sent.slice(-4))}`);
        mode.failInput = false; await composer.fill('');
      });

      // r5 (2026-12-01): in the 나란히 view the terminal column stacks answer card, composer, keys, the shell toggle and the
      // footer. The footer's terminal-view bleed (margin -10px) overflowed the column by 10px and clipped its bottom row,
      // and the shell's description line took a row of its own. Nothing may overflow the column; the description is not drawn.
      await check(`${width}×${height}: the split view's terminal column holds its footer without clipping`, async () => {
        await page.getByTestId('workroom-browser-toggle').click();
        await until(async () => (await page.locator('.workroom-browser-frame[data-layout=split]').count()) === 1, 'no split view');
        await page.waitForTimeout(400);
        try {
        const m = await page.evaluate(() => {
          const col = document.querySelector('.workroom-browser-terminal');
          const box = el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right}; };
          const footer = col.querySelector('.workroom-session-footer');
          const controls = [...(footer?.querySelectorAll('button, summary') ?? [])].filter(el => el.getClientRects().length).map(el => ({name: el.textContent.trim().slice(0, 20), ...box(el)}));
          const description = col.querySelector('.workroom-shared-shell-description');
          const toggle = [...col.querySelectorAll('.workroom-shared-shell-head button')][0];
          return {col: box(col), scroll: col.scrollHeight - col.clientHeight, footer: footer && box(footer), controls, vh: innerHeight,
            description: description ? description.getClientRects().length : -1, toggle: toggle && box(toggle)};
        });
        if (evidence) await page.screenshot({path: `${evidence}/after-${width}-split.png`, animations: 'disabled'});
        assert.ok(m.footer, 'the split column has its footer');
        assert.ok(m.scroll <= 1, `the split column overflows by ${m.scroll}px`);
        assert.ok(m.footer.bottom <= m.col.bottom + 0.5 && m.footer.left >= m.col.left - 0.5, `the footer (${Math.round(m.footer.top)}–${Math.round(m.footer.bottom)}) leaves the column (${Math.round(m.col.top)}–${Math.round(m.col.bottom)})`);
        for (const c of m.controls) assert.ok(c.top >= m.col.top && c.bottom <= m.col.bottom + 0.5 && c.bottom <= m.vh, `「${c.name}」 is clipped (${Math.round(c.top)}–${Math.round(c.bottom)}, column ends ${Math.round(m.col.bottom)})`);
        assert.ok(m.controls.some(c => /세션 종료/.test(c.name)), `「세션 종료」 is in the footer: ${m.controls.map(c => c.name).join(', ')}`);
        assert.equal(m.description, 0, 'the shell description line is not drawn on the desktop rail');
        assert.ok(m.toggle && m.toggle.bottom - m.toggle.top <= 32, 'the 하단 터미널 toggle stays one compact line');
        } finally {
          // Back to the terminal view even on a failure, so the checks after this one start where they expect.
          await page.getByTestId('workroom-browser-view-terminal').click();
          await until(async () => (await page.locator('.workroom-browser-frame[data-layout=split]').count()) === 0, 'the terminal view did not come back');
        }
      });

      if (width === 1280) {
        await check('1280×800: the everyday screen shows ≤30 controls', async () => {
          await page.keyboard.press('Escape');
          const controls = await visibleControls(page);
          console.log(`visible controls at 1280×800: ${controls.length}`);
          assert.ok(controls.length <= 30, `${controls.length} controls:\n${controls.join('\n')}`);
        });

        await check('1280×800: the rail is one Tab stop and ↑/↓ move between rows', async () => {
          await page.locator(`.ai-terminal-tab[data-session-id="${S.a}"]`).focus();
          await page.keyboard.press('ArrowDown');
          assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-session-id')), S.b);
          let presses = 0;
          while (presses < 6 && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) !== '워크룸 입력') { await page.keyboard.press('Tab'); presses++; }
          assert.ok(presses <= 3, `the composer took ${presses} Tab presses from the rail`);
        });

        await check('1280×800: an ended row says 「정상 종료」 and offers 「다시 열기」', async () => {
          await page.getByRole('button', {name: /종료된 세션 보기/}).click();
          const row = page.locator(`.ai-terminal-tab[data-session-id="${S.e}"]`);
          await row.waitFor();
          assert.match(await row.innerText(), /정상 종료/);
          assert.equal(await page.getByText('종료 0', {exact: true}).count(), 0);
          assert.equal(await page.locator('.ai-terminal-tab-state', {hasText: '종료 0'}).count(), 0);
          assert.ok(await page.getByTestId('workroom-reopen-session').isVisible());
          if (evidence) await page.screenshot({path: `${evidence}/after-1280-ended.png`, animations: 'disabled'});
          await page.getByRole('button', {name: /종료된 세션 숨기기/}).click();
        });

        await check('1280×800: 「+ 새 세션」 opens the card with the request focused; ⌘Enter starts', async () => {
          sent.length = 0;
          await page.getByTestId('workroom-rail-new-session').click();
          const sheet = page.getByTestId('workroom-new-task-sheet');
          await sheet.waitFor();
          await until(async () => (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'workroom-new-task-request', 'the request box is not focused');
          assert.equal(await sheet.getByTestId('workroom-ai-bypass').count(), 0);
          assert.ok(!(await sheet.getByTestId('workroom-launch-options').isVisible()), 'the bypass is outside 「고급」');
          assert.equal(await sheet.getByTestId('workroom-new-task-limit').count(), 0, 'the byte counter shows far from the limit');
          if (evidence) await page.screenshot({path: `${evidence}/after-1280-new-session.png`, animations: 'disabled'});
          await sheet.locator('summary', {hasText: '고급'}).click();
          assert.ok(await sheet.getByTestId('workroom-launch-options').isVisible());
          await sheet.locator('summary', {hasText: '고급'}).click();
          await sheet.getByTestId('workroom-new-task-project').selectOption({label: 'ShadowLoop'});
          await sheet.getByTestId('workroom-new-task-request').fill('테스트를 고쳐 줘');
          await sheet.getByTestId('workroom-new-task-request').press('Meta+Enter');
          await until(async () => sent.some(b => b.operation === 'start' || b.operation === 'submission'), `no start request (${JSON.stringify(sent)})`);
          await page.keyboard.press('Escape');
          await sheet.waitFor({state: 'detached'});
          await page.keyboard.press('Meta+KeyN');
          await sheet.waitFor();
          await page.keyboard.press('Escape');
          await sheet.waitFor({state: 'detached'});
        });

        await check('1280×800: the browser split folds the rail; the terminal view brings it back', async () => {
          const rows = page.getByRole('tablist');
          await rows.waitFor();
          await page.getByTestId('workroom-browser-toggle').click();
          await rows.waitFor({state: 'hidden'});
          await page.getByTestId('workroom-browser-view-terminal').click();
          await rows.waitFor();
        });
      } else {
        await check('1000×700: with 터미널 집중 on the terminal takes ≥60% of the window', async () => {
          const before = (await page.locator('.xterm').first().boundingBox()).height;
          await page.getByTestId('workroom-terminal-focus').click();
          await page.getByRole('tablist').waitFor({state: 'hidden'});
          await page.waitForTimeout(600);
          const after = (await page.locator('.xterm').first().boundingBox()).height;
          console.log(`xterm at 1000×700 · normal ${before}px · focus ${after}px (${Math.round(after / 7)}%)`);
          if (evidence) await page.screenshot({path: `${evidence}/after-1000-focus.png`, animations: 'disabled'});
          const layout = await page.evaluate(() => [...document.querySelectorAll('.ai-terminal-body > *, .workroom-browser-terminal > *, .ai-terminal-command > *')].map(el => `${el.className} ${Math.round(el.getBoundingClientRect().top)}+${Math.round(el.getBoundingClientRect().height)}`).join(' / ') );
          assert.ok(after >= 420, `xterm is ${after}px of 700: ${layout} sent=${JSON.stringify(sent.map(b => [b.operation, b.data]))}`);
          assert.ok(await page.getByTestId('workroom-keys-row-toggle').isVisible(), 'the strip toggle stays');
          await page.getByTestId('workroom-terminal-focus').press('Escape');
          assert.equal(await page.getByTestId('workroom-terminal-focus').getAttribute('aria-pressed'), 'false', 'Esc restores');
        });
      }
    } finally { await context.close(); }
  }

  {
    const first = 'Alpha permission check', other = 'Bravo permission check', next = 'Alpha follow-up permission check';
    const prompt = label => `\x1b[2J\x1b[H${label}\r\n이 변경을 적용할까요?\r\n❯ 1. 예   2. 아니요\r\n`;
    let alphaOutput = first;
    const asking = ACTIVITY.find(item => item.id === S.b);
    const original = asking.state;
    asking.state = 'needs-answer';
    const {context, page, sent} = await popout(1280, 800, {screen: (id, cursor) => {
      const seq = id === S.a && alphaOutput === next ? 2 : 1;
      return cursor < seq ? [{seq, text: prompt(id === S.a ? alphaOutput : other)}] : [];
    }});
    try {
      await check('returning to a pending permission sends just one key to the original session', async () => {
        const selected = page.getByRole('tab', {selected: true});
        const terminal = page.locator('.xterm-rows');
        const card = page.getByTestId('workroom-answer-card');
        const allow = card.getByRole('button', {name: '예', exact: true});
        const pending = page.getByTestId('workroom-answer-pending');
        const delivered = () => sent.map(({operation,sessionId,data}) => [operation,sessionId,data]);
        const switchTo = async id => {
          await page.locator(`.ai-terminal-tab[data-session-id="${id}"]`).click();
          await until(async () => await selected.getAttribute('data-session-id') === id, `did not select ${id}`);
        };
        const expectQuestion = async label => {
          await terminal.getByText(label, {exact: true}).waitFor();
          await allow.waitFor();
        };
        await expectQuestion(first);
        await switchTo(S.b);
        await expectQuestion(other);
        await switchTo(S.a);
        await expectQuestion(first);
        assert.deepEqual(sent, [], 'looking at two permissions sends no input');
        await allow.evaluate(button => { button.click(); button.click(); });
        await until(() => sent.length > 0, 'no key reached the original session');
        await pending.waitFor({timeout: 2_000}).catch(error => {
          throw new Error(`the original question stays actionable; terminal writes: ${JSON.stringify(delivered())}`, {cause: error});
        });
        await card.waitFor({state: 'hidden'});
        await page.getByTestId('workroom-terminal-focus').click();
        assert.ok(await pending.isVisible(), 'focus mode keeps the pending status visible');
        await page.getByTestId('workroom-terminal-focus').click();
        await switchTo(S.b);
        await expectQuestion(other);
        await switchTo(S.a);
        await terminal.getByText(first, {exact: true}).waitFor();
        await pending.waitFor();
        assert.equal(await card.count(), 0, 'a still-visible question is not offered again after changing tabs');
        assert.deepEqual(delivered(), [['input',S.a,'1']]);
        alphaOutput = next;
        await expectQuestion(next);
        await allow.click();
        await until(() => sent.length >= 2, 'the next permission was not actionable');
        assert.deepEqual(delivered(), [['input',S.a,'1'],['input',S.a,'1']]);
      });
    } finally { asking.state = original; await context.close(); }
  }

  // A question the parser cannot read (a y/n prompt under the AI's own numbered plan) uses the 1/2/3 · Esc fallback.
  const unreadable = ['Plan:', ' 1. Add the parser', ' 2. Wire the card', ' 3. Write tests', '', 'Proceed with this plan? (y/n)', ''].join('\r\n');
  {
    const {page, context, sent} = await popout(1280, 800, {screen: unreadable});
    try {
      await check('1280×800: the answer keys and closed shared terminal leave more rows for output', async () => {
        const keys = page.getByTestId('workroom-answer-keys');
        const shell = page.getByTestId('workroom-shared-shell');
        const openShell = shell.getByRole('button', {name:'하단 터미널 펼치기'});
        const closeShell = shell.getByRole('button', {name:'하단 터미널 접기'});
        const terminal = page.locator('.xterm-screen').first();
        await keys.waitFor();
        await openShell.waitFor();
        const [keyBox, shellBox, terminalBox] = await Promise.all([keys.boundingBox(), openShell.boundingBox(), terminal.boundingBox()]);
        assert.ok(keyBox && shellBox && terminalBox);
        const rowOverlap = Math.min(keyBox.y + keyBox.height, shellBox.y + shellBox.height) - Math.max(keyBox.y, shellBox.y);
        console.log(`answer fallback terminal at 1280×800 · ${terminalBox.height}px · row overlap ${rowOverlap}px`);
        assert.ok(rowOverlap >= 16, 'answer keys and the closed shared terminal use separate rows');
        assert.ok(terminalBox.height >= 480, 'answer fallback leaves fewer than 480 pixels for output');
        if (evidence) await page.screenshot({path:`${evidence}/1280-answer-fallback.png`,animations:'disabled'});
        sent.length = 0;
        await openShell.press('Space');
        await closeShell.waitFor();
        const [expanded, expandedKeys] = await Promise.all([closeShell.boundingBox(), keys.boundingBox()]);
        assert.ok(expanded && expandedKeys && expanded.y >= expandedKeys.y + expandedKeys.height - 1,
          'the expanded shared terminal must have its own row');
        await closeShell.press('Space');
        await openShell.waitFor();
        assert.equal(sent.length, 0, 'the shared terminal toggle sends nothing to the Workroom');
        await keys.getByRole('button', {name:'2',exact:true}).press('Space');
        await until(async () => sent.some(request => request.operation==='input'), 'the answer key sent nothing');
        assert.deepEqual(sent.filter(request => request.operation==='input').map(request => request.data), ['2']);
      });
    } finally { await context.close(); }
  }
  {
    const {page, context, sent} = await popout(1000, 700, {screen: unreadable});
    try {
      await check('1000×700: an unreadable question shows the 1/2/3 · Esc keys, also in 터미널 집중', async () => {
        const keys = page.getByTestId('workroom-answer-keys');
        await keys.waitFor({timeout: 10_000});
        assert.ok(await keys.isVisible(), 'the answer keys are hidden at 1000×700');
        assert.equal(await page.getByTestId('workroom-answer-card').count(), 0, 'the AI plan became a card');
        await page.getByTestId('workroom-terminal-focus').click();
        await page.waitForTimeout(300);
        assert.ok(await keys.isVisible(), 'the answer keys are hidden in 터미널 집중');
        await page.getByTestId('workroom-terminal-focus').press('Escape');
      });

      await check('1000×700: Ctrl+N in the terminal reaches the CLI; 직접 입력 끄기 stays reachable in 터미널 집중', async () => {
        await page.getByTestId('workroom-keys-row-toggle').click();
        await page.locator('.ai-terminal-toolstrip').waitFor();
        await page.locator('.ai-terminal-toolstrip').getByRole('button', {name: '터미널 직접 입력'}).click();
        await until(async () => (await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea'))), 'the terminal did not take focus');
        sent.length = 0;
        await page.keyboard.press('Control+KeyN');
        await until(async () => sent.some(b => b.operation === 'input' && String(b.data).includes('\x0e')), `Ctrl+N did not reach the terminal: ${JSON.stringify(sent)}`);
        assert.equal(await page.getByTestId('workroom-new-task-sheet').count(), 0, 'Ctrl+N opened the new-session card');
        // The strip folds with focus mode — except while raw input is on, since its off switch lives there.
        await page.getByTestId('workroom-keys-row-toggle').evaluate(el => el.disabled).then(disabled => assert.ok(disabled));
        await page.getByTestId('workroom-terminal-focus').click();
        await page.waitForTimeout(300);
        const off = page.locator('.ai-terminal-toolstrip').getByRole('button', {name: '직접 입력 끄기'});
        assert.ok(await off.isVisible(), '「직접 입력 끄기」 is hidden in 터미널 집중');
        await off.click();
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.ai-terminal-toolstrip').isVisible(), false, 'the strip stays after raw input is off in 터미널 집중');
      });
    } finally { await context.close(); }
  }

  // 2026-12-01 review. The fixture session starts «working» and then asks: the question arrives while the keyboard is in use.
  for (const where of ['composer', 'terminal']) {
    const asking = ACTIVITY.find(item => item.id === S.a);
    asking.state = 'working';
    const {context, page, sent} = await popout(1280, 800);
    try {
      await check(`a question arriving while the ${where} has the keyboard leaves focus there (no 「1」 from Enter or Space)`, async () => {
        if (where === 'terminal') {
          await page.getByTestId('workroom-keys-row-toggle').click();
          await page.locator('.ai-terminal-toolstrip').getByRole('button', {name: '터미널 직접 입력'}).click();
          await until(async () => (await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea'))), 'the terminal did not take focus');
        } else await until(async () => (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === '워크룸 입력', 'the composer did not take focus');
        assert.equal(await page.getByTestId('workroom-answer-card').count(), 0, 'the card shows before the question');
        asking.state = 'needs-answer';
        await page.getByTestId('workroom-answer-card').waitFor({timeout: 15_000});
        await page.waitForTimeout(400);
        assert.notEqual(await activeTestId(page), 'workroom-answer-choice', 'option 1 took focus');
        sent.length = 0;
        if (where === 'terminal') { await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.waitForTimeout(300); }
        else { await page.keyboard.type('no '); await page.waitForTimeout(300); }
        assert.equal(sent.filter(b => b.operation === 'input' && b.data === '1').length, 0, `「1」 was sent: ${JSON.stringify(sent)}`);
      });
    } finally { asking.state = 'needs-answer'; await context.close(); }
  }

  {
    const {context, page} = await popout(1280, 800);
    try {
      await check('selecting a session from another window keeps the new-session draft of this window', async () => {
        await page.getByTestId('workroom-rail-new-session').click();
        const request = page.getByTestId('workroom-new-task-sheet').getByTestId('workroom-new-task-request');
        await request.fill('a long request the person typed');
        await request.press('Escape');
        await page.getByTestId('workroom-new-task-sheet').waitFor({state: 'detached'});
        // What focusWebWindow and Rust's select_session_script send.
        await page.evaluate(detail => { window.__agentstozWorkroomSelect = detail; window.dispatchEvent(new CustomEvent('agentstoz-workroom-select', {detail})); }, {sessionId: S.b, targetId: P.app, agent: 'codex'});
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => '__agentstozWorkroomSelect' in window), false, 'the handled request stayed pending');
        await page.getByTestId('workroom-rail-new-session').click();
        assert.equal(await page.getByTestId('workroom-new-task-sheet').getByTestId('workroom-new-task-request').inputValue(), 'a long request the person typed');
      });
    } finally { await context.close(); }
  }
} finally {
  await browser.close();
  server.stop(true);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('workroom desktop chrome: all checks passed');
