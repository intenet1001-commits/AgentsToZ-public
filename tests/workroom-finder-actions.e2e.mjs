/**
 * ⌘K finder actions (wr-actions, 2026-12-01): on the desktop rail, ⌘K · a few letters · Enter runs the session's own
 * controls — 새 세션, 다시 시작, 보기(터미널·나란히·브라우저), 글자 크게/작게, 집중 모드, 세션 종료 — with the
 * same guards and confirmations as the mouse. An action that cannot run now stays listed with its reason; Enter on it only
 * shows the reason. Shortcuts are shown as key caps (⌘N).
 *
 * Isolated: a Vite build plus the rail fixture's synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no 3001, no
 * Supabase, no CLI. Every session-changing request answers 500 there, so nothing real is started or closed.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-finder-actions.e2e.mjs <dir> [screenshot dir]
 */
import assert from 'node:assert/strict';
import {chromium, webkit} from 'playwright';
import {S, P, SESSIONS, POPOUT, serveDist, openFixture, fixtureHistory} from './fixtures/workroom-rail-fixture.mjs';

const dist = process.argv[2];
const shots = process.argv[3] || process.env.WORKROOM_FINDER_ACTIONS_SHOTS || '';
if (!dist) throw new Error('usage: bun tests/workroom-finder-actions.e2e.mjs <vite build dir> [screenshot dir]');
const server = serveDist(dist);
const engine = process.env.WORKROOM_FINDER_ACTIONS_BROWSER === 'webkit' ? webkit : chromium;
const browser = await engine.launch();
let failed = 0;
const check = async (name, run) => {
  try { await run(); console.log(`ok  ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n     ${error instanceof Error ? error.message : error}`); }
};
const until = async (probe, message, timeout = 10_000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(message); await new Promise(r => setTimeout(r, 100)); }
};

async function popout(width, height, {fontSize} = {}) {
  const opened = await openFixture(browser, server, {width, height, theme: 'dark', path: POPOUT});
  if (fontSize) {
    await opened.page.evaluate(size => localStorage.setItem('portmanager-workroom-font-size', String(size)), fontSize);
    await opened.page.reload();
  }
  await opened.page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
  await opened.page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
  await until(async () => (await opened.page.locator('.ai-terminal-panel--rail').count()) === 1, `No rail layout at ${width}×${height}`);
  // Every terminal operation the page sends, in order.
  const ops = [];
  opened.page.on('request', request => {
    if (!request.url().endsWith('/api/agent-runtime/terminals') || request.method() !== 'POST') return;
    try { const body = request.postDataJSON(); if (!['activity', 'read', 'seen', 'list', 'workspace', 'accounts'].includes(body?.operation)) ops.push(body); } catch { /* not JSON */ }
  });
  return {...opened, ops};
}

const finderOf = page => page.locator('dialog.ai-terminal-session-finder[open]');
/** ⌘K from the composer, type, and return the finder (keyboard only). */
async function find(page, words) {
  const composer = page.getByTestId('workroom-command-composer').locator('textarea');
  if (!(await finderOf(page).count())) {
    await composer.focus();
    await page.keyboard.press('Meta+KeyK');
  }
  const finder = finderOf(page);
  await finder.waitFor();
  await finder.getByRole('combobox').fill('');
  if (words) await page.keyboard.type(words);
  return finder;
}
const activeOption = finder => finder.locator('li[role="option"][aria-selected="true"]');
const action = (finder, id) => finder.locator(`[data-testid="workroom-finder-action"][data-action-id="${id}"]`);
const xtermFont = page => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.xterm-rows')).fontSize));

try {
  for (const [width, height] of [[1280, 800], [1000, 700]]) {
    const {page, context} = await popout(width, height);
    try {
      await check(`${width}×${height}: ⌘K lists sessions, then 「동작」 with every action, ⌘N on 새 세션`, async () => {
        const finder = await find(page, '');
        assert.equal(await finder.getByTestId('workroom-finder-actions-heading').innerText(), '동작');
        const ids = await finder.locator('[data-testid="workroom-finder-action"]').evaluateAll(els => els.map(el => el.getAttribute('data-action-id')));
        assert.deepEqual(ids, ['new-session', 'restart', 'view-terminal', 'view-split', 'view-browser', 'font-increase', 'font-decrease', 'focus', 'turns', 'close']);
        // The first row is still the first session (⌘K · name · Enter keeps opening a session).
        assert.equal(await activeOption(finder).getAttribute('data-kind'), 'live');
        assert.equal(await action(finder, 'new-session').locator('kbd').innerText(), '⌘N');
        assert.equal(await action(finder, 'new-session').getAttribute('aria-keyshortcuts'), 'Meta+N');
        // The view we are in says so instead of doing nothing.
        assert.equal(await action(finder, 'view-terminal').getAttribute('aria-disabled'), 'true');
        assert.match(await action(finder, 'view-terminal').innerText(), /지금 이 보기입니다/);
        assert.equal(await action(finder, 'close').getAttribute('data-danger'), '');
        // Every row fits the finder: no sideways scroll.
        const overflow = await finder.evaluate(el => el.scrollWidth - el.clientWidth);
        assert.ok(overflow <= 1, `finder overflows by ${overflow}px`);
        if (shots) {
          await page.screenshot({path: `${shots}/after-finder-${width}x${height}.png`, animations: 'disabled'});
        }
        await page.keyboard.type('글자');
        await until(async () => (await finder.locator('li[role="option"]').count()) === 2, 'typing 글자 did not narrow to the two font actions');
        if (shots) await page.screenshot({path: `${shots}/after-finder-typed-${width}x${height}.png`, animations: 'disabled'});
        await page.keyboard.press('Escape');
        await finder.waitFor({state: 'hidden'});
      });
    } finally { await context.close(); }
  }

  const {page, context, ops} = await popout(1280, 800);
  try {
    const composer = page.getByTestId('workroom-command-composer').locator('textarea');

    await check('글자 크게 / 글자 작게: ⌘K, type, Enter changes the terminal font one step each', async () => {
      const before = await xtermFont(page);
      let finder = await find(page, 'font bigger');
      assert.equal(await activeOption(finder).getAttribute('data-action-id'), 'font-increase');
      assert.match(await activeOption(finder).innerText(), new RegExp(`지금 ${before}`));
      await page.keyboard.press('Enter');
      await finder.waitFor({state: 'hidden'});
      await until(async () => (await xtermFont(page)) === before + 1, `font did not grow from ${before}`);
      assert.equal(await composer.evaluate(el => document.activeElement === el), true, 'focus did not return to the composer');
      finder = await find(page, '글자 작게');
      assert.equal(await activeOption(finder).getAttribute('data-action-id'), 'font-decrease');
      await page.keyboard.press('Enter');
      await until(async () => (await xtermFont(page)) === before, 'font did not shrink back');
    });

    await check('집중 모드: Enter folds the rail, and again unfolds it', async () => {
      const toggle = page.getByTestId('workroom-terminal-focus');
      assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
      let finder = await find(page, '집중');
      assert.equal(await activeOption(finder).innerText(), '집중 모드 켜기');
      await page.keyboard.press('Enter');
      await until(async () => (await toggle.getAttribute('aria-pressed')) === 'true', 'focus mode did not turn on');
      finder = await find(page, 'focus');
      assert.equal(await activeOption(finder).innerText(), '집중 모드 끄기');
      await page.keyboard.press('Enter');
      await until(async () => (await toggle.getAttribute('aria-pressed')) === 'false', 'focus mode did not turn off');
    });

    await check('보기: 브라우저 / 나란히 / 터미널 switch the view; ⌘K still works with the rail folded', async () => {
      const frame = page.getByTestId('workroom-browser-frame');
      await find(page, '보기 브라우저');
      await page.keyboard.press('Enter');
      await until(async () => (await frame.getAttribute('data-layout')) === 'browser', 'browser view did not open');
      if (shots) await page.screenshot({path: `${shots}/after-browser-view-1280x800.png`, animations: 'disabled'});
      // The address field may take focus in the browser view; ⌘K from the document still opens the finder.
      await page.locator('body').focus().catch(() => {});
      await page.keyboard.press('Meta+KeyK');
      let finder = finderOf(page);
      await finder.waitFor();
      await page.keyboard.type('나란히');
      assert.equal(await activeOption(finder).getAttribute('data-action-id'), 'view-split');
      await page.keyboard.press('Enter');
      await until(async () => (await frame.getAttribute('data-layout')) === 'split', 'split view did not open');
      await page.keyboard.press('Meta+KeyK');
      finder = finderOf(page);
      await finder.waitFor();
      await page.keyboard.type('보기 터미널');
      assert.equal(await activeOption(finder).getAttribute('data-action-id'), 'view-terminal');
      await page.keyboard.press('Enter');
      await until(async () => (await frame.getAttribute('data-layout')) === 'terminal', 'terminal view did not come back');
    });

    await check('an unavailable action stays listed; Enter shows its reason and keeps the finder open', async () => {
      const finder = await find(page, '보기 터미널');
      assert.equal(await activeOption(finder).getAttribute('aria-disabled'), 'true');
      await page.keyboard.press('Enter');
      await until(async () => /지금 이 보기입니다/.test(await finder.getByTestId('workroom-finder-notice').innerText().catch(() => '')), 'no reason shown');
      assert.equal(await finderOf(page).count(), 1, 'the finder closed on a disabled action');
      await page.keyboard.press('Escape');
      await finder.waitFor({state: 'hidden'});
    });

    await check('새 세션: Enter opens the 「+ 새 세션」 card with its request box focused', async () => {
      await find(page, '새 세션');
      await page.keyboard.press('Enter');
      const sheet = page.getByTestId('workroom-new-task-sheet');
      await sheet.waitFor();
      await until(async () => await sheet.evaluate(el => el.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'), 'the request box is not focused');
      await page.keyboard.press('Escape');
      await sheet.waitFor({state: 'hidden'});
      assert.equal(ops.filter(op => op.operation === 'start').length, 0, 'opening the card started something');
    });

    await check('다시 시작: Enter asks first (declined = nothing sent), accepted = one start with resumeFrom', async () => {
      let asked = '';
      page.once('dialog', dialog => { asked = dialog.message(); void dialog.dismiss(); });
      await find(page, 'restart');
      await page.keyboard.press('Enter');
      await until(async () => !!asked, 'no confirmation for 다시 시작');
      await page.waitForTimeout(300);
      assert.equal(ops.filter(op => op.operation === 'start').length, 0, 'a declined restart sent a start');
      page.once('dialog', dialog => void dialog.accept());
      await find(page, '다시 시작');
      await page.keyboard.press('Enter');
      await until(async () => ops.some(op => op.operation === 'start'), 'an accepted restart sent nothing');
      const starts = ops.filter(op => op.operation === 'start');
      assert.equal(starts.length, 1);
      assert.equal(starts[0].resumeFrom, S.a);
      // The fixture refuses it; the panel reports that instead of retrying.
      await page.waitForTimeout(500);
      assert.equal(ops.filter(op => op.operation === 'start').length, 1, 'the refused restart was sent again');
    });

    await check('새 창으로 분리 is not an action: the rail is already the pop-out (ux-a), so no window opens', async () => {
      let opened = 0;
      const onPage = () => { opened += 1; };
      context.on('page', onPage);
      await find(page, '새 창');
      const finder = page.locator('dialog.ai-terminal-session-finder[open]');
      assert.equal(await finder.locator('[data-testid="workroom-finder-action"][data-action-id="popout"]').count(), 0);
      assert.equal(await finder.locator('[data-testid="workroom-finder-action"]', {hasText: '새 창으로 분리'}).count(), 0);
      await page.keyboard.press('Escape');
      await finder.waitFor({state: 'hidden'});
      await page.waitForTimeout(300);
      context.off('page', onPage);
      assert.equal(opened, 0, 'a second window opened on this session');
    });

    await check('세션 종료: Enter opens the save-before-close dialog; cancelling sends no close', async () => {
      await find(page, '세션 종료');
      assert.equal(await activeOption(finderOf(page)).getAttribute('data-action-id'), 'close');
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', {name: '세션 종료 전 저장'});
      await dialog.waitFor();
      if (shots) await page.screenshot({path: `${shots}/after-close-confirm-1280x800.png`, animations: 'disabled'});
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
      assert.equal(ops.filter(op => op.operation === 'close').length, 0, 'a close was sent without confirming');
    });

    await check('the ⋯ menu 「세션 종료」 also opens the same dialog (it pressed a class the footer no longer had)', async () => {
      await page.getByTestId('workroom-header-menu').click();
      await page.getByTestId('workroom-restart-or-close').click();
      const dialog = page.getByRole('dialog', {name: '세션 종료 전 저장'});
      await dialog.waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state: 'hidden'});
    });
  } finally { await context.close(); }

  const searchExample = await popout(1280, 800);
  try {
    await check('⌘K finds a live request and routes a past request to its original resume review', async () => {
      const {page} = searchExample;
      const past = {
        id: 'finder-history-conversation', sessionId: 'finder-previous-session', targetId: SESSIONS[0].targetId,
        agent: 'claude', accountId: 'host-default', accountLabel: '현재 CLI 계정', title: '저장한 검토',
        createdAt: SESSIONS[0].createdAt, updatedAt: SESSIONS[0].createdAt, revision: 2,
        state: 'detached', binding: 'verified', archived: false,
      };
      const reviews = [];
      await page.route('**/api/agent-runtime/terminals/history', route => {
        const request = route.request().postDataJSON();
        const base = {protocolVersion: 'workroom-history-v1', storeInstanceId: 'capture-history-store-001'};
        if (request.operation === 'list') return route.fulfill({json: {...base, records: [past], nextBefore: null}});
        if (request.operation === 'resume.review') {
          reviews.push(request);
          return route.fulfill({json: {...base, review: {
            id: 'finder-resume-review', expiresAt: Date.now() + 60_000, revision: past.revision,
            available: false, reason: '이 대화의 검토가 확인됐습니다.',
          }}});
        }
        return route.fallback();
      });
      await page.evaluate(({live, saved}) => {
        const now = Date.now();
        localStorage.setItem('agentstoz-workroom-request-preview', JSON.stringify({
          [live]: {first: '초기 검토', last: '아직 남은 live-q4-17 확인', at: now},
          [saved]: {first: '초기 분석', last: '저장된 past-q4-17 회계 검토', at: now},
        }));
      }, {live: S.b, saved: past.sessionId});

      let finder = await find(page, 'live-q4-17 Codex');
      await finder.getByText('아직 남은 live-q4-17 확인', {exact: false}).waitFor();
      assert.equal(await finder.locator('[role="option"]').count(), 1);
      assert.equal(await activeOption(finder).getAttribute('data-kind'), 'live');
      await page.keyboard.press('Enter');
      await finder.waitFor({state: 'hidden'});
      await until(async () => await page.locator(`[role="tab"][data-session-id="${S.b}"]`).getAttribute('aria-selected') === 'true', 'The original Codex session did not become active');

      finder = await find(page, 'past-q4-17 Claude');
      await finder.getByText('저장된 past-q4-17 회계 검토', {exact: false}).waitFor();
      assert.equal(await finder.locator('[role="option"]').count(), 1);
      assert.equal(await activeOption(finder).getAttribute('data-kind'), 'past');
      await page.keyboard.press('Enter');
      await finder.getByTestId('workroom-finder-notice').filter({hasText: '이 대화의 검토가 확인됐습니다.'}).waitFor();
      assert.deepEqual(reviews.map(request => [request.conversationId, request.expectedRevision]), [[past.id, past.revision]]);
    });
  } finally { await searchExample.context.close(); }

  // M5-5 (D0/D2): the rail ends with 「지난 대화」. One click on a row shows that conversation's earlier turns with their
  // answers, read-only (1 step, no resume request); its 「이어 열기」 resumes once (2 steps). ⌘K with no query lists past
  // conversations before the actions, and ⌥↩ on one opens the same read-only view.
  const T = Date.parse('2026-11-06T09:00:00.000Z');
  const record = (id, agent, title, hoursAgo) => ({id, sessionId: `${id}-session`, targetId: P.shadow, agent, accountId: 'host-default', accountLabel: '현재 CLI 계정', title,
    createdAt: new Date(T - (hoursAgo + 2) * 3_600_000).toISOString(), updatedAt: new Date(T - hoursAgo * 3_600_000).toISOString(), revision: 3, state: 'detached', binding: 'verified', archived: false});
  const PAST = [record('past-blog', 'claude', '블로그 목록 정리', 1), record('past-deploy', 'codex', '배포 스크립트 점검', 5)];
  const turn = (index, at, request, answer) => ({index, request, startedAt: at, endedAt: at + 90_000, endExact: true, outcome: 'finished', files: null, answer, answerTruncated: false});
  const pastTurns = conversationId => ({kind: 'turns', conversationId, revision: 3, answers: true, nextBefore: null, segments: [
    {startedAt: T - 6 * 3_600_000, endedAt: T - 5 * 3_600_000, source: 'recorded', missing: null, earlier: 0, turns: [
      turn(1, T - 6 * 3_600_000 + 60_000, '목록 정렬 기준 바꾸기', '작성일 순으로 바꿨습니다.'), turn(2, T - 6 * 3_600_000 + 600_000, '페이지당 20개로', '페이지당 20개로 맞췄습니다.')]},
    {startedAt: T - 3 * 3_600_000, endedAt: T - 2 * 3_600_000, source: 'recorded', missing: null, earlier: 0, turns: [
      turn(1, T - 3 * 3_600_000 + 60_000, '빈 목록 문구 추가', '「글이 없습니다」 문구를 넣었습니다.')]}]});
  const RESUMED = {id: 'fixture-session-resumed', targetId: P.shadow, agent: 'claude', state: 'running', createdAt: new Date().toISOString(), exitCode: null, cols: 120, rows: 32};
  const resumes = calls => calls.filter(c => String(c.operation).startsWith('resume.')).map(c => c.operation);
  const inView = async (page, locator) => {
    const box = await locator.boundingBox(), size = page.viewportSize();
    return !!box && box.y >= 0 && box.y + box.height <= size.height && box.x >= 0 && box.x + box.width <= size.width;
  };
  for (const running of [4, 0]) {
    const history = fixtureHistory({records: PAST, turns: pastTurns, resumed: RESUMED});
    const sessions = running ? SESSIONS : SESSIONS.map(s => ({...s, state: 'exited', exitCode: 0}));
    const opened = await openFixture(browser, server, {width: 1280, height: 800, theme: 'dark', path: POPOUT, sessions, history});
    const {page} = opened;
    try {
      await check(`rail 「지난 대화」 with ${running} running: one click shows the earlier turns with answers, no resume`, async () => {
        await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
        await until(async () => (await page.locator('.ai-terminal-panel--rail').count()) === 1, 'No rail layout');
        const rows = page.getByTestId('workroom-rail-past-row');
        await rows.first().waitFor({timeout: 10_000});
        assert.equal(await rows.count(), 2);
        assert.match(await rows.first().innerText(), /블로그 목록 정리/);
        assert.equal(await inView(page, rows.first()), true, 'the first past row is not on screen');
        // The running sessions keep their place and their ⌘1–9 numbers; a past row has none.
        assert.equal(await rows.first().locator('kbd').count(), 0);
        await rows.first().click();
        const view = page.getByTestId('workroom-past-view');
        await view.getByTestId('remote-workroom-history-turn-answer').nth(2).waitFor({timeout: 10_000});
        assert.deepEqual(await view.getByTestId('remote-workroom-history-turn-request').allInnerTexts(), ['목록 정렬 기준 바꾸기', '페이지당 20개로', '빈 목록 문구 추가']);
        assert.equal(await view.getByText('「글이 없습니다」 문구를 넣었습니다.', {exact: true}).count(), 1);
        assert.equal(await rows.first().getAttribute('aria-selected'), 'true');
        assert.deepEqual(resumes(history.calls), [], 'viewing a past conversation sent a resume request');
        assert.deepEqual(history.calls.filter(c => c.operation === 'turns').map(c => c.conversationId), ['past-blog']);
        if (shots) await page.screenshot({path: `${shots}/after-rail-past-view-${running}-running.png`, animations: 'disabled'});
        // Escape closes it; the rail's row is a tab like the others (↑/↓/Home/End reach it).
        await page.keyboard.press('Escape');
        await view.waitFor({state: 'detached'});
        await page.locator('[role="tab"][aria-selected="true"]').first().focus();
        await page.keyboard.press('End');
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'workroom-rail-past-row');
      });
      await check(`rail 「지난 대화」 with ${running} running: 「이어 열기」 in the view resumes once and opens the session`, async () => {
        await page.getByTestId('workroom-rail-past-row').first().click();
        const view = page.getByTestId('workroom-past-view');
        await view.getByTestId('remote-workroom-history-turn-answer').first().waitFor();
        await view.getByTestId('workroom-past-view-resume').click();
        await view.waitFor({state: 'detached', timeout: 10_000});
        assert.deepEqual(resumes(history.calls), ['resume.review', 'resume.execute']);
        await until(async () => await page.locator(`[role="tab"][data-session-id="${RESUMED.id}"]`).getAttribute('aria-selected') === 'true', 'the resumed session did not open');
      });
    } finally { await opened.context.close(); }
  }
  {
    const history = fixtureHistory({records: PAST, turns: pastTurns, resumed: null});
    const opened = await openFixture(browser, server, {width: 1280, height: 800, theme: 'dark', path: POPOUT, history});
    const {page} = opened;
    try {
      await check('⌘K with no query: past conversations come before the actions; ⌥↩ opens the read-only view with no resume', async () => {
        await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
        await page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
        await page.getByTestId('workroom-rail-past-row').first().waitFor({timeout: 10_000});
        const finder = await find(page, '');
        await finder.locator('li[role="option"][data-kind="past"]').first().waitFor();
        const kinds = await finder.locator('li[role="option"]').evaluateAll(els => els.map(el => el.getAttribute('data-kind')));
        const firstAction = kinds.indexOf('action'), lastPast = kinds.lastIndexOf('past');
        assert.ok(lastPast >= 0 && firstAction > lastPast, `order ${kinds.join(',')}`);
        assert.equal(kinds[0], 'live', 'the first row is still a running session');
        assert.equal(await inView(page, finder.locator('li[role="option"][data-kind="past"]').first()), true, 'the first past option is not visible');
        assert.equal(await finder.getByTestId('workroom-finder-past-view-hint').first().innerText(), '⌥↩ 기록 보기');
        // With a query the first row is a running session, as before.
        await page.keyboard.type('Claude');
        assert.equal(await activeOption(finder).getAttribute('data-kind'), 'live');
        await finder.getByRole('combobox').fill('');
        await finder.locator('li[role="option"][data-kind="past"]').first().hover();
        await page.keyboard.press('Alt+Enter');
        await finder.waitFor({state: 'hidden'});
        const view = page.getByTestId('workroom-past-view');
        await view.getByTestId('remote-workroom-history-turn-answer').nth(2).waitFor({timeout: 10_000});
        assert.deepEqual(resumes(history.calls), [], '⌥↩ sent a resume request');
      });
    } finally { await opened.context.close(); }
  }
  // M5 review R7/R8: nothing typed below the read-only view reaches the hidden live session, and choosing the selected
  // session (⌘1–9, ⌘K) brings it back instead of leaving the view over it.
  {
    const history = fixtureHistory({records: PAST, turns: pastTurns, resumed: null});
    const opened = await openFixture(browser, server, {width: 1280, height: 800, theme: 'dark', path: POPOUT, history});
    const {page} = opened;
    const sent = [], attached = [];
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      try {
        const op = request.postDataJSON()?.operation;
        if (request.url().endsWith('/api/agent-runtime/terminals') && ['input', 'submit', 'paste', 'keys'].includes(op)) sent.push(op);
        if (['save', 'save-file', 'import', 'type-paths'].includes(op)) attached.push(op);
      } catch { /* not JSON */ }
    });
    const inert = locator => locator.evaluate(el => !!el.closest('[inert]'));
    // Where the keyboard is after leaving the view: the composer's field (this fixture has 터미널 직접 입력 off).
    const focusIsOnComposer = () => page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA' && !!document.activeElement.closest('[data-testid="workroom-command-composer"]'));
    try {
      await check('R7: while a past conversation is shown, the composer, keys and terminal below it take nothing; one line leads back', async () => {
        await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
        await page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
        const composer = page.getByTestId('workroom-command-composer');
        await composer.waitFor();
        assert.equal(await inert(composer), false);
        await page.getByTestId('workroom-rail-past-row').first().click();
        const view = page.getByTestId('workroom-past-view');
        await view.getByTestId('remote-workroom-history-turn-answer').first().waitFor({timeout: 10_000});
        assert.equal(await inert(composer), true, 'the composer still takes input under the past view');
        assert.equal(await inert(page.locator('.ai-terminal-secondary-tools').first()), true, 'the key row still sends under the past view');
        assert.equal(await inert(page.locator('.ai-terminal-screen').first()), true, 'the terminal still takes keys under the past view');
        // Neither a click nor focus reaches the field; what is typed and Enter go nowhere.
        await composer.locator('textarea').first().evaluate(el => el.focus());
        assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
        await page.keyboard.type('보이지 않는 세션에 보내면 안 됨');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(400);
        assert.deepEqual(sent, [], 'input reached the hidden live session');
        const note = page.getByTestId('workroom-past-composer-note');
        assert.equal((await note.innerText()).replace(/\s+/g, ' ').trim(), '지난 대화를 보는 동안은 입력하지 않습니다. 현재 세션으로 돌아가기');
        // The view still fills the terminal's place, and the line sits between it and the composer.
        const [viewBox, noteBox, composerBox] = [await view.boundingBox(), await note.boundingBox(), await composer.boundingBox()];
        assert.ok(viewBox.height > 300, `the past view is ${viewBox.height}px tall`);
        assert.ok(noteBox.height < 80 && noteBox.y >= viewBox.y + viewBox.height - 1 && noteBox.y + noteBox.height <= composerBox.y + 1, 'the line is not between the view and the composer');
        if (shots) await page.screenshot({path: `${shots}/after-past-view-composer-off.png`, animations: 'disabled'});
        await note.getByRole('button', {name: '현재 세션으로 돌아가기'}).click();
        await view.waitFor({state: 'detached'});
        assert.equal(await inert(composer), false);
        assert.equal(await note.count(), 0);
        await until(focusIsOnComposer, '「현재 세션으로 돌아가기」 did not put the keyboard back on the composer');
      });
      await check('M5 review 2 F4: Escape and 닫기 on the past view put the keyboard back where 「현재 세션으로 돌아가기」 does', async () => {
        const view = page.getByTestId('workroom-past-view');
        for (const leave of ['Escape', 'close']) {
          await page.getByTestId('workroom-rail-past-row').first().click();
          await view.getByTestId('remote-workroom-history-turn-answer').first().waitFor({timeout: 10_000});
          if (leave === 'Escape') { await view.focus(); await page.keyboard.press('Escape'); } else await page.getByTestId('workroom-past-view-close').click();
          await view.waitFor({state: 'detached', timeout: 5000});
          await until(focusIsOnComposer, `${leave} left the keyboard on ${await page.evaluate(() => document.activeElement?.tagName)}`);
        }
        assert.deepEqual(sent, []);
      });
      await check('M5 review 2 F3: a file dropped on the past view is refused — never typed or attached to the hidden session', async () => {
        const view = page.getByTestId('workroom-past-view');
        await page.getByTestId('workroom-rail-past-row').first().click();
        await view.getByTestId('remote-workroom-history-turn-answer').first().waitFor({timeout: 10_000});
        const overlay = page.getByTestId('workroom-drop-overlay');
        const drag = type => view.evaluate((el, type) => {
          const data = new DataTransfer();
          data.items.add(new File(['보이지 않는 세션에 가면 안 됨'], 'notes.txt', {type: 'text/plain'}));
          const box = el.getBoundingClientRect();
          el.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: data, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2}));
        }, type);
        await drag('dragenter'); await drag('dragover');
        await overlay.waitFor({timeout: 3000});
        const promised = (await overlay.innerText()).trim();
        await drag('drop');
        await overlay.waitFor({state: 'detached', timeout: 3000});
        await page.waitForTimeout(600);
        // What reached the hidden session is checked first, so a failure says what the drop did.
        assert.deepEqual(attached, [], 'the drop reached the hidden session');
        assert.equal(await page.locator('[data-testid="workroom-image-chip"], [data-testid="workroom-file-chip"]').count(), 0, 'a chip was added under the view');
        assert.deepEqual(sent, []);
        assert.equal(promised, '지난 대화를 보는 동안은 여기에 놓을 수 없습니다');
        const notice = page.getByTestId('workroom-notice');
        await notice.waitFor({timeout: 3000});
        assert.match(await notice.innerText(), /지난 대화를 보는 동안은 끌어 놓은 파일을 받지 않습니다/);
        await page.getByTestId('workroom-past-view-close').click();
        await view.waitFor({state: 'detached'});
      });
      await check('R8: ⌘1–9 and ⌘K on the selected session close the past view over it', async () => {
        // Its own start: no view left open by the check before.
        if (await page.getByTestId('workroom-past-view').count()) await page.getByTestId('workroom-past-view-close').click();
        const tab = page.locator('[role="tab"][aria-selected="true"][data-session-id]').first();
        const selectedId = await tab.getAttribute('data-session-id'), shortcut = await tab.getAttribute('aria-keyshortcuts');
        assert.ok(selectedId && shortcut, 'no selected session with a shortcut');
        const view = page.getByTestId('workroom-past-view');
        await page.getByTestId('workroom-rail-past-row').first().click();
        await view.waitFor();
        await page.keyboard.press(shortcut);
        await view.waitFor({state: 'detached', timeout: 5000});
        assert.equal(await page.locator(`[role="tab"][data-session-id="${selectedId}"]`).getAttribute('aria-selected'), 'true');
        await page.getByTestId('workroom-rail-past-row').first().click();
        await view.waitFor();
        await page.keyboard.press('Meta+KeyK');
        const finder = finderOf(page);
        await finder.waitFor();
        await finder.locator(`li[role="option"][data-kind="live"][data-finder-session-id="${selectedId}"]`).click();
        await view.waitFor({state: 'detached', timeout: 5000});
        assert.equal(await page.locator(`[role="tab"][data-session-id="${selectedId}"]`).getAttribute('aria-selected'), 'true');
        assert.deepEqual(sent, []);
      });
    } finally { await opened.context.close(); }
  }

  const big = await popout(1280, 800, {fontSize: 23});
  try {
    await check('글자 크게 at the largest size: disabled with its reason after one step', async () => {
      await find(big.page, '글자 크게');
      await big.page.keyboard.press('Enter');
      await until(async () => (await xtermFont(big.page)) === 24, 'font did not reach 24');
      const finder = await find(big.page, '글자 크게');
      assert.equal(await activeOption(finder).getAttribute('aria-disabled'), 'true');
      assert.match(await activeOption(finder).innerText(), /가장 큰 크기\(24\)입니다/);
      await big.page.keyboard.press('Enter');
      await big.page.waitForTimeout(200);
      assert.equal(await xtermFont(big.page), 24);
      assert.equal(await finderOf(big.page).count(), 1);
    });
  } finally { await big.context.close(); }

  // The narrow strip layout (no rail) keeps its finder without actions.
  const narrow = await openFixture(browser, server, {width: 800, height: 700, theme: 'dark', path: POPOUT});
  try {
    await check('below the rail width there are no finder actions', async () => {
      await narrow.page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
      await narrow.page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
      assert.equal(await narrow.page.locator('.ai-terminal-panel--rail').count(), 0);
      assert.equal(await narrow.page.locator('[data-testid="workroom-finder-action"]').count(), 0);
    });
  } finally { await narrow.context.close(); }
} finally {
  await browser.close();
  server.stop(true);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('all finder-action checks passed');
