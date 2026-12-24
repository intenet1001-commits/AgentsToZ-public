/**
 * 「시작 위치」 in the desktop 「+ 새 세션」 card (mission 9, 2026-12-01): start in the project folder, an existing worktree,
 * a branch (a new worktree) or a GitHub PR — Paseo's "start from a worktree, branch or PR".
 *
 * Isolated: a Vite build plus the rail fixture's synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) and a fake
 * /api/agent-runtime/workroom-start-from — no 3001, no Git, no gh. Session starts answer 500 there, so nothing runs;
 * the harness checks which target the start asked for.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-start-from.e2e.mjs <dir> [port] [screenshot dir]
 */
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {P, PROJECTS, POPOUT, openFixture} from './fixtures/workroom-rail-fixture.mjs';

const dist = process.argv[2];
const port = Number(process.argv[3] || 0);
const shots = process.argv[4] || '';
if (!dist) throw new Error('usage: bun tests/workroom-start-from.e2e.mjs <vite build dir> [port] [screenshot dir]');
const server = Bun.serve({hostname: '127.0.0.1', port, fetch: req => {
  const path = new URL(req.url).pathname;
  const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
  return file.size ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
}});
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

const EXISTING = 'rwt_fixture_existing_000001';
const CREATED = 'rwt_fixture_fixlogin_000001';
const PR7 = 'rwt_fixture_pr7_0000000001';
const state = {linked: 1, gh: 'signed-out', worktrees: [{targetId: EXISTING, label: 'AgentsToZ_byCS · feat/old', branch: 'feat/old', locked: false}], calls: []};
const budget = () => ({linked: state.linked});
const ghMessage = {ready: 'GitHub CLI 로그인 확인됨', 'signed-out': 'GitHub CLI에 로그인되어 있지 않아 PR을 가져오지 않습니다. 터미널에서 `gh auth login` 후 다시 여세요.'};

async function open(width, height) {
  const opened = await openFixture(browser, server, {width, height, theme: 'dark', path: POPOUT});
  const {page} = opened;
  // Later routes win: the targets include this project's worktrees, and the start-from endpoint is the fake below.
  await page.route('**/api/agent-runtime/targets*', route => route.fulfill({status: 200, json: {protocolVersion: 'agentstoz-tasks-v2', complete: true, targets: [
    ...PROJECTS.map(p => ({...p, projectTargetId: p.targetId, scope: 'main', branch: 'main', locked: false, worktreeCapable: true})),
    ...state.worktrees.map(w => ({targetId: w.targetId, label: w.label, projectTargetId: P.app, scope: 'worktree', branch: w.branch, locked: w.locked, worktreeCapable: true})),
  ]}}));
  await page.route('**/api/agent-runtime/workroom-start-from', async route => {
    const body = route.request().postDataJSON();
    state.calls.push(body);
    if (body.operation === 'options') return route.fulfill({status: 200, json: {projectTargetId: P.app, worktrees: state.worktrees, budget: budget(), github: {state: state.gh, message: ghMessage[state.gh]}}});
    await new Promise(r => setTimeout(r, 300));
    if (state.linked >= 10) return route.fulfill({status: 409, json: {error: 'limit', code: 'WORKROOM_START_FROM_WORKTREE_LIMIT'}});
    if (body.operation === 'pr' && state.gh !== 'ready') return route.fulfill({status: 409, json: {error: ghMessage['signed-out']}});
    if (body.operation === 'pr' && body.pr === 8) return route.fulfill({status: 409, json: {error: 'PR #8을 가져오지 못했습니다 (could not fetch). 방금 만든 빈 워크트리는 지웠습니다.', code: 'WORKROOM_START_FROM_PR_CHECKOUT_FAILED'}});
    if (body.operation === 'pr' && body.pr === 9 && body.forkConfirmed !== true)
      return route.fulfill({status: 409, json: {error: 'PR #9 「Fix login」은 외부 포크에서 온 PR입니다.', code: 'WORKROOM_START_FROM_PR_FORK_UNCONFIRMED'}});
    if (body.operation === 'pr' && body.pr === 11) await new Promise(r => setTimeout(r, 1_200));
    const created = body.operation === 'branch' ? {targetId: CREATED, branch: body.branch}
      : {targetId: body.pr === 7 ? PR7 : `rwt_fixture_pr${body.pr}_00000000`.slice(0, 26), branch: `pr-${body.pr}`};
    state.linked++;
    state.worktrees.push({targetId: created.targetId, label: `AgentsToZ_byCS · ${created.branch}`, branch: created.branch, locked: false});
    return route.fulfill({status: 200, json: {...created, created: true, budget: budget(), notice: `「${created.branch}」로 워크트리를 만들었습니다.`}});
  });
  const ops = [];
  page.on('request', request => {
    if (!request.url().endsWith('/api/agent-runtime/terminals') || request.method() !== 'POST') return;
    try { const body = request.postDataJSON(); if (['start', 'submission'].includes(body?.operation)) ops.push(body); } catch { /* not JSON */ }
  });
  await page.reload();
  await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
  await page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
  return {...opened, ops};
}

async function openSheet(page) {
  const composer = page.getByTestId('workroom-command-composer').locator('textarea');
  await composer.focus();
  await page.keyboard.press('Meta+KeyK');
  const finder = page.locator('dialog.ai-terminal-session-finder[open]');
  await finder.waitFor();
  await page.keyboard.type('새 세션');
  await page.keyboard.press('Enter');
  const sheet = page.getByTestId('workroom-new-task-sheet');
  await sheet.waitFor();
  return sheet;
}
const mode = (sheet, id) => sheet.getByTestId(`workroom-start-from-mode-${id}`);
const optionCalls = () => state.calls.filter(call => call.operation === 'options').length;

try {
  const {page, context, ops} = await open(1280, 800);
  try {
    const sheet = await openSheet(page);
    const picker = sheet.getByTestId('workroom-start-from');
    const project = sheet.getByTestId('workroom-new-task-project');

    await check('the card shows 「시작 위치」 with the project folder chosen, and reads nothing until another is picked', async () => {
      await picker.waitFor();
      assert.equal(await mode(sheet, 'folder').getAttribute('aria-checked'), 'true');
      assert.deepEqual(await picker.locator('[role="radio"]').allInnerTexts(), ['프로젝트 폴더', '기존 워크트리', '브랜치', 'PR']);
      assert.equal(optionCalls(), 0);
      assert.equal(await project.inputValue(), P.app);
    });

    await check('기존 워크트리: lists this project’s worktrees and 「시작」 launches in the chosen one', async () => {
      await mode(sheet, 'worktree').click();
      const select = sheet.getByTestId('workroom-start-from-worktree');
      await select.waitFor();
      assert.equal(optionCalls(), 1);
      assert.deepEqual(state.calls.at(-1), {operation: 'options', targetId: P.app});
      assert.deepEqual(await select.locator('option').allInnerTexts(), ['워크트리 선택', 'feat/old']);
      await sheet.getByTestId('workroom-new-task-request').fill('worktree hello');
      assert.equal(await sheet.getByTestId('workroom-new-task-start').isDisabled(), true, '「시작」 was open before a worktree was picked');
      assert.equal(await picker.getAttribute('data-waiting'), 'true');
      await select.selectOption(EXISTING);
      assert.equal(await picker.getAttribute('data-waiting'), 'false');
      await until(async () => (await project.inputValue()) === EXISTING, 'the card target did not follow the worktree');
      await sheet.getByTestId('workroom-new-task-request').fill('worktree hello');
      await sheet.getByTestId('workroom-new-task-start').click();
      await until(async () => ops.length > 0, 'no start was sent');
      assert.ok(JSON.stringify(ops.at(-1)).includes(EXISTING), `start went elsewhere: ${JSON.stringify(ops.at(-1))}`);
      assert.ok(!JSON.stringify(ops.at(-1)).includes(`"${P.app}"`), 'start still named the project folder');
      assert.equal(await mode(sheet, 'worktree').getAttribute('aria-checked'), 'true', 'the picker reset after the start');
    });

    await check('브랜치: one worktree per press (a double press is one request), then the card targets it', async () => {
      await mode(sheet, 'branch').click();
      const input = sheet.getByTestId('workroom-start-from-branch');
      await input.fill('fix/login');
      assert.equal(await sheet.getByTestId('workroom-start-from-budget').getAttribute('data-state'), 'ok');
      await sheet.getByTestId('workroom-start-from-create').dblclick();
      await sheet.getByTestId('workroom-start-from-notice').waitFor();
      const branchCalls = state.calls.filter(call => call.operation === 'branch');
      assert.deepEqual(branchCalls, [{operation: 'branch', targetId: P.app, branch: 'fix/login'}]);
      assert.match(await sheet.getByTestId('workroom-start-from-notice').innerText(), /fix\/login.*「시작」을 누르면/s);
      await until(async () => (await project.inputValue()) === CREATED, 'the card did not take the new worktree as its target');
      await until(async () => (await project.locator(`option[value="${CREATED}"]`).count()) === 1, 'the new worktree never joined the project list');
      if (shots) await sheet.screenshot({path: `${shots}/start-from-branch.png`, animations: 'disabled'});
    });

    await check('above five the card warns; at ten it refuses to make another and sends nothing', async () => {
      state.linked = 6;
      await mode(sheet, 'folder').click();
      assert.equal(await project.inputValue(), P.app, '프로젝트 폴더 did not return to the project');
      await mode(sheet, 'branch').click();
      await until(async () => (await sheet.getByTestId('workroom-start-from-budget').getAttribute('data-state')) === 'over-recommended', 'no warning above five');
      assert.match(await sheet.getByTestId('workroom-start-from-budget').innerText(), /권장 5개/);
      state.linked = 10;
      await mode(sheet, 'folder').click();
      await mode(sheet, 'branch').click();
      await until(async () => (await sheet.getByTestId('workroom-start-from-budget').getAttribute('data-state')) === 'at-limit', 'no refusal at ten');
      await sheet.getByTestId('workroom-start-from-branch').fill('eleventh');
      assert.equal(await sheet.getByTestId('workroom-start-from-create').isDisabled(), true);
      await sheet.getByTestId('workroom-start-from-branch').press('Enter');
      await page.waitForTimeout(400);
      assert.equal(state.calls.filter(call => call.operation === 'branch').length, 1, 'a branch request went out at the limit');
      assert.match(await sheet.getByTestId('workroom-start-from-budget').innerText(), /만들지 않습니다/);
      state.linked = 2;
    });

    await check('PR: signed out says so and offers no PR box; signed in fetches the typed number once', async () => {
      await mode(sheet, 'folder').click();
      await mode(sheet, 'pr').click();
      const gh = sheet.getByTestId('workroom-start-from-gh');
      await gh.waitFor();
      assert.equal(await gh.getAttribute('data-state'), 'signed-out');
      assert.match(await gh.innerText(), /gh auth login/);
      assert.equal(await sheet.getByTestId('workroom-start-from-pr').count(), 0);
      state.gh = 'ready';
      await mode(sheet, 'folder').click();
      await mode(sheet, 'pr').click();
      const input = sheet.getByTestId('workroom-start-from-pr');
      await input.waitFor();
      await input.fill('#7');
      await sheet.getByTestId('workroom-start-from-pr-create').click();
      await sheet.getByTestId('workroom-start-from-notice').waitFor();
      assert.deepEqual(state.calls.filter(call => call.operation === 'pr'), [{operation: 'pr', targetId: P.app, pr: 7}]);
      await until(async () => (await project.inputValue()) === PR7, 'the card did not take the PR worktree');
    });

    await check('a failed PR fetch leaves the project folder targeted, never the worktree an earlier step made, and 「시작」 waits', async () => {
      assert.equal(await project.inputValue(), PR7);
      const input = sheet.getByTestId('workroom-start-from-pr');
      await input.fill('8');
      await sheet.getByTestId('workroom-start-from-pr-create').click();
      await sheet.getByTestId('workroom-start-from-error').waitFor();
      assert.equal(await project.inputValue(), P.app, 'the card kept the earlier PR worktree after a failed fetch');
      assert.equal(await sheet.getByTestId('workroom-new-task-start').isDisabled(), true);
      // Switching modes also returns to the project folder: a worktree made under one mode never carries into another.
      await mode(sheet, 'worktree').click();
      await sheet.getByTestId('workroom-start-from-worktree').selectOption(EXISTING);
      await mode(sheet, 'branch').click();
      assert.equal(await project.inputValue(), P.app, 'branch mode kept the worktree picked under another mode');
    });

    await check('a fork PR shows a warning and fetches only after 「외부 PR 가져오기」 for that number', async () => {
      await mode(sheet, 'pr').click();
      const input = sheet.getByTestId('workroom-start-from-pr');
      await input.fill('9');
      await sheet.getByTestId('workroom-start-from-pr-create').click();
      const warning = sheet.getByTestId('workroom-start-from-fork');
      await warning.waitFor();
      assert.match(await warning.innerText(), /외부 포크/);
      assert.equal(await project.inputValue(), P.app);
      assert.equal(await sheet.getByTestId('workroom-start-from-error').count(), 0);
      await sheet.getByTestId('workroom-start-from-fork-confirm').click();
      await sheet.getByTestId('workroom-start-from-notice').waitFor();
      assert.deepEqual(state.calls.filter(call => call.operation === 'pr' && call.pr === 9),
        [{operation: 'pr', targetId: P.app, pr: 9}, {operation: 'pr', targetId: P.app, pr: 9, forkConfirmed: true}]);
      assert.equal(await warning.count(), 0);
    });

    await check('switching project while a PR is fetched: the late answer does not pull the card back to the old project', async () => {
      await mode(sheet, 'folder').click();
      await mode(sheet, 'pr').click();
      await sheet.getByTestId('workroom-start-from-pr').fill('11');
      await sheet.getByTestId('workroom-start-from-pr-create').click();
      await project.selectOption(P.shadow);
      await until(async () => state.calls.some(call => call.operation === 'pr' && call.pr === 11), 'the PR request never went out');
      await page.waitForTimeout(1_600);
      assert.equal(await project.inputValue(), P.shadow, 'the late PR answer switched the card back');
      assert.equal(await mode(sheet, 'folder').getAttribute('aria-checked'), 'true');
      await project.selectOption(P.app);
    });

    await check('the card stays inside the window: no sideways scroll at 1280×800', async () => {
      const overflow = await sheet.evaluate(el => el.scrollWidth - el.clientWidth);
      assert.ok(overflow <= 1, `card overflows by ${overflow}px`);
    });
  } finally { await context.close(); }

  const narrow = await open(1000, 700);
  try {
    await check('1000×700: the picker rows wrap without overflow and the mode buttons stay reachable', async () => {
      const sheet = await openSheet(narrow.page);
      await mode(sheet, 'branch').click();
      await sheet.getByTestId('workroom-start-from-branch').waitFor();
      const overflow = await sheet.evaluate(el => el.scrollWidth - el.clientWidth);
      assert.ok(overflow <= 1, `card overflows by ${overflow}px`);
      const box = await mode(sheet, 'pr').boundingBox();
      assert.ok(box && box.x + box.width <= 1000, 'the PR mode is off screen');
      if (shots) await sheet.screenshot({path: `${shots}/start-from-1000.png`, animations: 'disabled'});
    });
  } finally { await narrow.context.close(); }
} finally {
  await browser.close();
  server.stop(true);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('all start-from checks passed');
