/**
 * 「이번 턴 변경」 (M4 ⑥, 2026-12-05) in the real App build: when a session's turn ends, its changed files show over the
 * terminal without any click, and one click on a file opens that turn's diff — journey ⑥ in one operation.
 *
 *  - pop-out rail 1280×800 and the strip layout 800×814: activity goes working → turn-finished; the strip appears with
 *    0 operations; one click on a file sends one `turnDiff` and the diff shows (total 1, counted with
 *    tests/fixtures/operation-counter.mjs — a needed scroll would count too).
 *  - the turn timeline drawer is never opened: `turnChanges` still goes once per end, never on a timer.
 *  - the strip is an overlay: appearing and closing send no PTY `resize`, and the page does not scroll.
 *  - a host that lost the session's lists (an app restart answers `[]`) shows no strip and no error; a diff the host no
 *    longer has (`turn-gone`) shows the existing sentence.
 *  - narrow and short pop-outs (700×560, 640×700; a 160–220px terminal): the strip covers at most half the terminal, and
 *    닫기 and the first file are in view (one click each, no scroll).
 *  - the keyboard: a polite live region says files changed; ⌘K 「이번 턴 변경 파일로 이동」 reaches the first file, Enter
 *    opens its diff; 닫기 or Escape gives the keys back to the composer (not <body>).
 *
 * Isolated: a Vite build plus synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no 3001, no Supabase, no CLI.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-turn-end-strip.e2e.mjs <dir> [chromium|webkit|both]
 * REPEAT=30 runs the counted journey 30 times (29 must pass).
 */
import assert from 'node:assert/strict';
import {chromium, webkit} from 'playwright';
import {S, POPOUT, serveDist, openFixture} from './fixtures/workroom-rail-fixture.mjs';
import {operationCounter, passLine, repeatRuns} from './fixtures/operation-counter.mjs';
import {WORKROOM_GIT_REFUSAL_TEXT} from '../src/workroomGitReviewProtocol.ts';

const dist = process.argv[2];
if (!dist) throw new Error('usage: bun tests/workroom-turn-end-strip.e2e.mjs <vite build dir> [chromium|webkit|both]');
const engines = (process.argv[3] ?? 'both') === 'both' ? ['chromium', 'webkit'] : [process.argv[3]];
const server = serveDist(dist);
let failed = 0;
const check = async (name, run) => {
  try { await run(); console.log(`ok  ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n     ${error instanceof Error ? error.stack : error}`); }
};
const until = async (probe, message, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(typeof message === 'function' ? await message() : message); await new Promise(r => setTimeout(r, 100)); }
};

const FILES = [
  {path: 'src/auth/LoginForm.tsx', added: 9, deleted: 4},
  {path: 'src/auth/loginMessages.ts', added: null, deleted: null, note: 'carried'},
  {path: 'tests/login-messages.test.ts', added: 3, deleted: 0, note: 'new'},
];
const ROWS = [{t: 'h', s: '@@ -10,7 +10,8 @@'}, {t: 'c', o: 10, n: 10, s: '  const [error, setError] = useState(null);'}, {t: 'a', n: 11, s: "  const message = loginMessage(error);"}];
/** A larger turn: six shown, the rest behind 「외 3개」. */
const MANY = [...FILES, ...Array.from({length: 6}, (_, i) => ({path: `src/feature/part-${i + 1}.ts`, added: i + 1, deleted: 0}))];

/**
 * A pop-out on alpha whose turn the test ends. `answer`: what the host's turnChanges says ('files' | 'many' | 'empty');
 * `diff`: 'ok' | 'turn-gone'. Every request this route sees is counted.
 */
async function strip(browser, {width, height, answer = 'files', diff = 'ok'}) {
  const {page, context} = await openFixture(browser, server, {width, height, theme: 'dark', path: '/?fixture-warmup=1'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const sent = {turnChanges: 0, resize: 0, turnDiff: [], activity: 0};
  const T1 = Date.now() - 120_000;
  let ended = null;
  const alpha = () => ended === null
    ? {sessionId: S.a, targetId: 'fixture-project-agentstoz', agent: 'claude', state: 'working', since: T1, turn: 1, source: 'transcript', exact: true}
    : {sessionId: S.a, targetId: 'fixture-project-agentstoz', agent: 'claude', state: 'turn-finished', since: ended, turn: 1, source: 'transcript', exact: true};
  let cursor = 1;
  await page.route('**/api/agent-runtime/terminals', async route => {
    const body = route.request().postDataJSON() ?? {};
    const json = value => route.fulfill({status: 200, json: value});
    if (body.operation === 'activity') {
      sent.activity++;
      if (body.after) await new Promise(r => setTimeout(r, 400));
      return json({activity: {bootId: '00000000-0000-4000-8000-000000000001', cursor: ++cursor, reset: !body.after, events: [],
        sessions: [{...alpha(), lastOutputAt: Date.now() - 5_000}]}});
    }
    if (body.operation === 'resize') { sent.resize++; return route.fallback(); }
    if (body.operation === 'turnChanges') {
      sent.turnChanges++;
      const list = answer === 'many' ? MANY : FILES;
      const turns = answer !== 'empty' && ended !== null
        ? [{startedAt: T1, at: ended + 50, files: list.length, added: 12, deleted: 4, exactLines: false, committed: false, list}] : [];
      return json({turnChanges: {sessionId: body.sessionId, turns}});
    }
    if (body.operation === 'gitReview' && body.action === 'turnDiff') {
      sent.turnDiff.push(body);
      if (diff === 'turn-gone') return json({gitReview: {action: 'turnDiff', refusal: 'turn-gone'}});
      const file = MANY.find(item => item.path === body.path);
      return json({gitReview: {action: 'turnDiff', diff: {path: body.path, kind: 'text', added: file.added ?? 0, deleted: file.deleted ?? 0, rows: ROWS, against: '턴 시작 커밋 0f1e2d3'}}});
    }
    return route.fallback();
  });
  await page.goto(`http://127.0.0.1:${server.port}${POPOUT}`);
  await page.getByTestId('ai-terminal-panel').waitFor({timeout: 30_000});
  await page.locator('.xterm-rows').first().waitFor({timeout: 15_000});
  // The terminal fitted itself to the window; any resize after this is the strip's doing.
  await page.waitForTimeout(1_200);
  return {page, context, errors, sent, end: () => { ended = Date.now(); }, T1};
}

const pageScroll = page => page.evaluate(() => ({h: document.documentElement.scrollHeight - window.innerHeight, w: document.documentElement.scrollWidth - window.innerWidth}));
const composerFocused = page => page.evaluate(() => document.activeElement?.closest('[data-testid="workroom-command-composer"]') !== null);
const focusedName = page => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? null);
/** The share of the terminal surface the strip covers. */
const covered = page => page.evaluate(() => {
  const s = document.querySelector('[data-testid="workroom-turn-end-strip"]').getBoundingClientRect();
  const t = document.querySelector('.ai-terminal-surface').getBoundingClientRect();
  const w = Math.max(0, Math.min(s.right, t.right) - Math.max(s.left, t.left)), h = Math.max(0, Math.min(s.bottom, t.bottom) - Math.max(s.top, t.top));
  return {share: (w * h) / (t.width * t.height), surface: [Math.round(t.width), Math.round(t.height)], strip: [Math.round(s.width), Math.round(s.height)]};
});

async function journey(browser, width, height, {shots = false} = {}) {
  const opened = await strip(browser, {width, height});
  const {page, context, errors, sent} = opened;
  try {
    const counter = operationCounter(page);
    const bar = page.getByTestId('workroom-turn-end-strip');
    await page.waitForTimeout(800);
    assert.equal(await bar.count(), 0, 'A running turn has no strip');
    assert.equal(sent.turnChanges, 0, 'Nothing is asked before an end');
    const resizeBefore = sent.resize, scrollBefore = await pageScroll(page);
    // The terminal's own fit to the window went through this route: the zero-resize check below is not vacuous.
    assert.ok(resizeBefore >= 1, 'No resize was seen at all — the resize counter is not wired');
    opened.end();
    await bar.waitFor({timeout: 15_000});
    // Shown without an operation, open: the files are listed.
    assert.equal(counter.count, 0);
    assert.equal(await bar.getAttribute('data-kind'), 'files');
    assert.equal(await bar.getAttribute('aria-label'), '이번 턴에서 바뀐 파일 3개');
    assert.equal((await bar.getByTestId('workroom-turn-end-strip-label').innerText()).trim(), '파일 3개 · +12 −4 이상');
    assert.deepEqual((await bar.getByTestId('workroom-turn-end-strip-file').allInnerTexts()).map(text => text.trim()), FILES.map(file => file.path));
    assert.equal(sent.turnChanges, 1, 'One ask for the end, with the drawer closed');
    if (shots && process.env.WORKROOM_STRIP_EVIDENCE_DIR) await page.screenshot({path: `${process.env.WORKROOM_STRIP_EVIDENCE_DIR}/turn-end-strip-${width}x${height}.png`});
    // An overlay: the terminal keeps its size and the page does not grow.
    await page.waitForTimeout(600);
    assert.equal(sent.resize, resizeBefore, 'The strip resized the terminal');
    assert.deepEqual(await pageScroll(page), scrollBefore, 'The strip changed the page scroll');
    // One click on a file: its diff.
    await counter.click(bar.getByTestId('workroom-turn-end-strip-file').first(), 'first file');
    const dialog = page.getByTestId('workroom-git-dialog');
    await dialog.waitFor();
    await dialog.getByTestId('workroom-diff').waitFor();
    assert.match(await dialog.getByTestId('workroom-diff').innerText(), /loginMessage\(error\)/);
    assert.equal(counter.count, 1, `Operations: ${counter.log.join(', ')}`);
    assert.deepEqual(sent.turnDiff.map(body => [body.startedAt, body.path]), [[opened.T1, FILES[0].path]]);
    await page.keyboard.press('Escape');
    await until(async () => (await dialog.count()) === 0, 'Escape did not close the diff');
    // No timer asks again (the one later ask only follows an answer without this end's count).
    await page.waitForTimeout(2_500);
    assert.equal(sent.turnChanges, 1, 'The count was asked again on a timer');
    // Closing it is for this turn only, resizes nothing, and gives the keys back to the composer.
    await bar.getByTestId('workroom-turn-end-strip-close').click();
    await until(async () => (await bar.count()) === 0, 'Closing did not hide the strip');
    await until(() => composerFocused(page), async () => `닫기 left the keys on ${await focusedName(page)}`);
    await page.waitForTimeout(600);
    assert.equal(sent.resize, resizeBefore, 'Closing the strip resized the terminal');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

try {
  for (const engine of engines) {
    const browser = await (engine === 'webkit' ? webkit : chromium).launch();
    try {
      const runs = repeatRuns();
      await check(`[${engine}] pop-out rail 1280×800: the ended turn's files show with 0 operations; one click opens a file's diff (${runs} run${runs > 1 ? 's' : ''})`, async () => {
        let passed = 0;
        const failures = [];
        for (let run = 0; run < runs; run++) {
          try { await journey(browser, 1280, 800, {shots: run === 0}); passed++; } catch (error) { failures.push(error); }
        }
        if (passed < passLine(runs)) throw failures[0] ?? new Error(`${passed}/${runs} passed`);
        if (runs > 1) console.log(`    ${passed}/${runs} passed`);
      });

      await check(`[${engine}] strip layout 800×814: the same one click`, async () => { await journey(browser, 800, 814, {shots: true}); });

      for (const [width, height] of [[700, 560], [640, 700]]) {
        await check(`[${engine}] narrow ${width}×${height}: at most half the terminal; 닫기 and the first file in view, one click each`, async () => {
          const opened = await strip(browser, {width, height, answer: 'many'});
          const {page, context, errors, sent} = opened;
          try {
            opened.end();
            const bar = page.getByTestId('workroom-turn-end-strip');
            await bar.waitFor({timeout: 15_000});
            const area = await covered(page);
            assert.ok(area.share <= 0.5, `the strip covers ${Math.round(area.share * 100)}% of the terminal: ${JSON.stringify(area)}`);
            console.log(`    ${width}×${height}: the strip covers ${Math.round(area.share * 100)}% of a ${area.surface.join('×')} terminal (strip ${area.strip.join('×')})`);
            if (process.env.WORKROOM_STRIP_EVIDENCE_DIR) await page.screenshot({path: `${process.env.WORKROOM_STRIP_EVIDENCE_DIR}/turn-end-strip-${width}x${height}.png`});
            const counter = operationCounter(page);
            await counter.click(bar.getByTestId('workroom-turn-end-strip-file').first(), 'first file');
            const dialog = page.getByTestId('workroom-git-dialog');
            await dialog.getByTestId('workroom-diff').waitFor();
            assert.deepEqual(sent.turnDiff.map(body => body.path), [MANY[0].path]);
            await page.keyboard.press('Escape');
            await until(async () => (await dialog.count()) === 0, 'Escape did not close the diff');
            await counter.click(bar.getByTestId('workroom-turn-end-strip-close'), '닫기');
            await until(async () => (await bar.count()) === 0, 'Closing did not hide the strip');
            assert.deepEqual(counter.log, ['click first file', 'click 닫기'], 'a scroll was needed');
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        });
      }

      await check(`[${engine}] the keyboard: announced, ⌘K reaches the first file, Enter opens its diff, Escape gives the keys back`, async () => {
        const opened = await strip(browser, {width: 1280, height: 800});
        const {page, context, errors, sent} = opened;
        try {
          await page.getByTestId('workroom-command-composer').locator('textarea').focus();
          const live = page.getByTestId('workroom-turn-end-strip-live');
          assert.equal((await live.textContent()).trim(), '');
          opened.end();
          const bar = page.getByTestId('workroom-turn-end-strip');
          await bar.waitFor({timeout: 15_000});
          // Said politely; appearing takes nothing from the composer.
          await until(async () => (await live.textContent()).trim() === '이번 턴에서 파일 3개가 바뀌었습니다.', async () => `live region: ${await live.textContent()}`);
          assert.equal(await live.getAttribute('aria-live'), 'polite');
          assert.ok(await composerFocused(page), `appearing took the focus to ${await focusedName(page)}`);
          await page.keyboard.press('Meta+KeyK');
          const finder = page.locator('dialog.ai-terminal-session-finder[open]');
          await finder.waitFor();
          await page.keyboard.type('changed files');
          await until(async () => (await finder.locator('li[role="option"][aria-selected="true"]').getAttribute('data-action-id')) === 'turn-end-files', 'the finder does not offer the strip first for 「changed files」');
          await page.keyboard.press('Enter');
          await finder.waitFor({state: 'hidden'});
          await until(async () => (await focusedName(page)) === 'workroom-turn-end-strip-file', async () => `Enter did not reach the first file (${await focusedName(page)})`);
          await page.keyboard.press('Enter');
          const dialog = page.getByTestId('workroom-git-dialog');
          await dialog.getByTestId('workroom-diff').waitFor();
          assert.deepEqual(sent.turnDiff.map(body => body.path), [FILES[0].path]);
          await page.keyboard.press('Escape');
          await until(async () => (await dialog.count()) === 0, 'Escape did not close the diff');
          // Escape inside the strip closes it for this turn and the composer has the keys again.
          await bar.getByTestId('workroom-turn-end-strip-file').first().focus();
          await page.keyboard.press('Escape');
          await until(async () => (await bar.count()) === 0, 'Escape did not close the strip');
          await until(() => composerFocused(page), async () => `Escape left the keys on ${await focusedName(page)}`);
          assert.equal((await live.textContent()).trim(), '');
          // Closed, the finder no longer offers it.
          await page.keyboard.press('Meta+KeyK');
          await finder.waitFor();
          assert.equal(await finder.locator('[data-action-id="turn-end-files"]').count(), 0);
          await page.keyboard.press('Escape');
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });

      await check(`[${engine}] the turn timeline drawer covers the corner: the strip hides while it is open and comes back`, async () => {
        const opened = await strip(browser, {width: 1280, height: 800});
        try {
          opened.end();
          const bar = opened.page.getByTestId('workroom-turn-end-strip');
          await bar.waitFor({timeout: 15_000});
          await opened.page.getByRole('button', {name: '세션 도구 더 보기'}).click();
          await opened.page.getByRole('menuitem', {name: '턴 기록'}).click();
          await opened.page.getByTestId('workroom-turns').waitFor();
          assert.equal(await bar.count(), 0, 'Strip and drawer drew over each other');
          await opened.page.getByTestId('workroom-turns-close').click();
          await bar.waitFor();
          assert.equal(opened.sent.turnChanges, 1, 'The drawer and the strip asked separately');
          assert.deepEqual(opened.errors, []);
        } finally { await opened.context.close(); }
      });

      await check(`[${engine}] a host without the lists (restart answers []) shows no strip and no error`, async () => {
        const opened = await strip(browser, {width: 1280, height: 800, answer: 'empty'});
        try {
          opened.end();
          await until(async () => opened.sent.turnChanges >= 1, 'The end was never asked about');
          await opened.page.waitForTimeout(1_500);
          assert.equal(await opened.page.getByTestId('workroom-turn-end-strip').count(), 0);
          assert.doesNotMatch(await opened.page.locator('body').innerText(), /물어보지 못했습니다|응답 형식/);
          assert.deepEqual(opened.errors, []);
        } finally { await opened.context.close(); }
      });

      await check(`[${engine}] a diff the host no longer has says so`, async () => {
        const opened = await strip(browser, {width: 1280, height: 800, diff: 'turn-gone'});
        try {
          opened.end();
          const bar = opened.page.getByTestId('workroom-turn-end-strip');
          await bar.waitFor({timeout: 15_000});
          await bar.getByTestId('workroom-turn-end-strip-file').nth(1).click();
          const dialog = opened.page.getByTestId('workroom-git-dialog');
          await dialog.waitFor();
          await until(async () => (await dialog.innerText()).includes(WORKROOM_GIT_REFUSAL_TEXT['turn-gone']), 'The turn-gone sentence is missing');
        } finally { await opened.context.close(); }
      });
    } finally { await browser.close(); }
  }
} finally {
  server.stop(true);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('workroom turn-end strip: all checks passed');
