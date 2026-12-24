/**
 * M4 ⑤ and ⑦ in the real App build (2026-12-05), with operations counted the M2 way (tests/fixtures/operation-counter.mjs:
 * click 1, typing 1, a needed scroll 1, waiting 0).
 *
 *  ⑤(a) new worktree + session from the project list, starting with nothing selected: 「+ 워크트리」 on the sidebar row (1)
 *       → an AI in the popover (1) = 2. The default AI is Claude and has the focus; the person picks Codex. One `branch`
 *       request with the made `az/…` name, one `start` for Codex in that worktree, one Workroom window, and the end state:
 *       the new session shows under alpha-app in the list (its sidebar dot). Keyboard only: reach the button (1), Enter
 *       (1), Enter on the focused default AI (1) = 3.
 *       An answer that does not arrive starts nothing and keeps the name, with one sentence about pressing again; pressing
 *       again asks with the same name and the host's `created:false` reuse opens the session — never a second create with
 *       a new name. A definite refusal shows the host's sentence and keeps nothing. Not a Git repository, or the hard
 *       limit: the AI buttons are off and the host's sentence shows. A create still out when its popover closes: a
 *       reopened popover says so, it never closes the popover open by then, and it still opens what was pressed.
 *       Re-review (2026-12-06): the keyboard never drops to <body> — at the hard limit, not-Git and while a create is out
 *       it sits on the first control that can act, and 「⋯」 skips an AI without a credential. A kept name still asks at
 *       the hard limit (the host reuses it before its limit check), and a create still out does not hold back an
 *       existing worktree. Where the person put the keyboard, or a control they used, stays theirs when a slow options
 *       read arrives: an AI 「⋯」 revealed keeps it (Enter starts that AI), and the name field keeps every typed key.
 *       「Hermes · Claude/Codex」 started without a prompt, from the popover, a worktree row or the project detail, reach
 *       the host with that variant; plain 「Hermes」 then starts its own session there, and the same variant again reuses its own.
 *       A plain 「Hermes」 started outside this window (the Workroom panel, a phone, MCP, or before the app reopened) opens
 *       from the project detail and a worktree row once the host names it plain — never a second one, and never a Hermes
 *       session the host names neither way.
 *  ⑤(b) an existing worktree: the project row (1) → a scroll to its worktree row (1) → its Claude button (1) = 3 at both
 *       sizes (tied with Orca), and the session shows under alpha-app.
 *  ⑦   a project's sessions where it is listed: the sidebar dot opens the waiting session (1); ⌘J (1) and 「응답 필요 N」 (1)
 *       open the next waiting one; an open Workroom window is reused — never a second window; a detail chip opens (1).
 *  At 1440×900 and 1024×768, and no horizontal page scroll.
 *
 * Isolated: a Vite build plus synthetic APIs on every page of the context (the Workroom window too) — no 3001, no Supabase,
 * no CLI, no git.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/project-workroom-start.e2e.mjs <dir> [chromium|webkit|both]
 * REPEAT=30 runs the ⑤(a) journey 30 times per engine and size (29 must pass).
 */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium, webkit} from 'playwright';
import {serveDist} from './fixtures/workroom-rail-fixture.mjs';
import {operationCounter, passLine, repeatRuns} from './fixtures/operation-counter.mjs';
import {AGENT_RUNTIME_PROTOCOL_VERSION} from '../src/agentRuntimeProtocol.ts';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';
import {WORKROOM_SELECT_EVENT} from '../src/workroomPopout.ts';

const dist = process.argv[2];
if (!dist) throw new Error('usage: bun tests/project-workroom-start.e2e.mjs <vite build dir> [chromium|webkit|both]');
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

const ALPHA = {id: 'proj-alpha-0001', name: 'alpha-app', port: 5173, folderPath: '/fixture/product/alpha-app'};
const BETA = {id: 'proj-beta-0002', name: 'beta-site', folderPath: '/fixture/product/beta-site'};
const LINKED = {path: '/fixture/product/alpha-app/.claude/worktrees/az-1201-1000-aaaa', branch: 'az/1201-1000-aaaa'};
// The path-bound worktree target ID the App computes (App.tsx openProjectTerminal).
const rwt = path => `rwt_${createHash('sha256').update(`agentstoz-runtime-worktree-v1\0${ALPHA.id}\0${path}`).digest('hex').slice(0, 48)}`;
const LINKED_ID = rwt(LINKED.path);
const NEW_ID = rwt('/fixture/product/alpha-app/.claude/worktrees/new');
const BOOT = '00000000-0000-4000-8000-000000000001';

/** What the host says when it will not make a worktree (the hard limit reached meanwhile): a definite refusal. */
const REFUSAL = '워크트리가 10개라 더 만들지 않습니다. 쓰지 않는 워크트리를 정리한 뒤 다시 하세요. · fixture';
const NOT_GIT = 'Git 워크트리 목록을 읽지 못했습니다. 이 프로젝트가 Git 저장소인지 확인하세요.';

/**
 * Opens the app with nothing selected. `start`: 'ok' | 'lost' (the first create answer never arrives intact) | 'limit'
 * (10 linked worktrees) | 'lost-at-limit' (9 linked; the lost create made the 10th) | 'refused' (the host refuses the
 * create) | 'not-git' (the options read is refused) | 'hold' (the create answers only when `release()` is called).
 * `activity`: the sessions the long-poll reports at first; a started session joins it, and a made worktree joins the
 * target inventory, as on a real Mac. `variants`: this Mac's 「Hermes · Claude/Codex」 items (unset: both offered).
 * `plain`: the sessions this Mac names plain 「Hermes」 (aiTerminalService.hermesPlainSessions); a plain Hermes start joins
 * them. Unset: an older host whose view has no plain list.
 * `omherTerminals`: per target, the omher agent terminals (cli) that already exist there, for 「omher 앱 ▾ → Claude Code/Codex」.
 * `holdOptions()` keeps the next 「시작 위치」 options reads out until `releaseOptions()`, as a slow `gh auth status` does.
 */
async function openApp(browser, {width, height, start = 'ok', activity = [], defaultAgent = 'claude', platform = null, variants = null, plain = null, omherTerminals = {[ALPHA.id]: ['codex']}, omherCreated = {[ALPHA.id]: ['claude']}}) {
  const context = await browser.newContext({viewport: {width, height}});
  await context.addInitScript(choice => {
    try {
      if (sessionStorage.getItem('m4-start-init')) return;
      sessionStorage.setItem('m4-start-init', '1');
      localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
      if (choice) localStorage.setItem('agentstoz-workroom-default-agent', choice);
    } catch {}
  }, defaultAgent);
  // Which session the main window asked an open Workroom window to show (src/workroomPopout.ts deliverWorkroomSelect).
  await context.addInitScript(name => {
    // WebKit keeps a popup's window object from about:blank to its page, so this can run twice on one window.
    if (window.__m4Selects) return;
    window.__m4Selects = [];
    window.addEventListener(name, event => window.__m4Selects.push(event.detail?.sessionId));
  }, WORKROOM_SELECT_EVENT);
  // A Windows window (navigator.platform), for what is bound on a Mac only.
  if (platform) await context.addInitScript(value => { Object.defineProperty(Navigator.prototype, 'platform', {get: () => value}); }, platform);
  const sent = {options: 0, branch: [], start: [], started: [], list: 0, targets: 0, providerApps: [], unmocked: new Set()};
  // The sessions started as a 「Hermes · Claude/Codex」 variant, as the host reports them (aiTerminalService.hermesVariantSessions).
  const variantSessions = new Map();
  const plainSessions = plain ? [...plain] : null;
  const live = [...activity];
  const sessions = activity.map(view => ({id: view.sessionId, targetId: view.targetId, agent: view.agent, state: 'running', createdAt: new Date(view.since).toISOString(), exitCode: null, cols: 100, rows: 28}));
  let lostOnce = start === 'lost' || start === 'lost-at-limit';
  let release = () => {};
  const held = start === 'hold' ? new Promise(resolve => { release = resolve; }) : null;
  let optionsGate = null, openOptions = () => {};
  const holdOptions = () => { optionsGate = new Promise(resolve => { openOptions = () => { optionsGate = null; resolve(); }; }); };
  let cursor = 1;
  const targets = () => [
    {targetId: ALPHA.id, projectTargetId: ALPHA.id, label: ALPHA.name, scope: 'main', branch: 'main', locked: false, worktreeCapable: true},
    {targetId: BETA.id, projectTargetId: BETA.id, label: BETA.name, scope: 'main', branch: 'main', locked: false, worktreeCapable: true},
    {targetId: LINKED_ID, projectTargetId: ALPHA.id, label: `${ALPHA.name} · ${LINKED.branch}`, scope: 'worktree', branch: LINKED.branch, locked: false, worktreeCapable: true},
    // The inventory labels an unregistered worktree 「<project> · <branch>」 (agentRuntimeTargetInventory.ts).
    ...(sent.branch.length && start !== 'refused' ? [{targetId: NEW_ID, projectTargetId: ALPHA.id, label: `${ALPHA.name} · ${sent.branch[0]}`, scope: 'worktree', branch: sent.branch[0], locked: false, worktreeCapable: true}] : []),
  ];
  await context.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (u.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const json = (body, status = 200) => route.fulfill({status, json: body});
    const body = request.method() === 'POST' ? (request.postDataJSON() ?? {}) : {};
    if (u.pathname === '/api/agent-runtime/hermes-variants' && variants) {
      return json({checked: true, sessions: [...variantSessions].map(([sessionId, variant]) => ({sessionId, variant})), items: variants,
        ...(plainSessions ? {plainSessions} : {})});
    }
    if (u.pathname === '/api/agent-runtime/workroom-start-from') {
      if (body.operation === 'options') {
        sent.options++;
        if (optionsGate) await optionsGate;
        if (start === 'not-git') return json({error: NOT_GIT, code: 'WORKROOM_START_FROM_GIT_UNREADABLE'}, 409);
        return json({projectTargetId: ALPHA.id, worktrees: [{targetId: LINKED_ID, label: LINKED.branch, branch: LINKED.branch, locked: false}],
          budget: {linked: start === 'limit' ? 10 : start === 'lost-at-limit' ? (sent.branch.length ? 10 : 9) : 1}, github: {state: 'ready', message: ''}});
      }
      if (body.operation === 'branch') {
        sent.branch.push(body.branch);
        if (lostOnce) { lostOnce = false; return json({}); } // made, but the answer does not read: the client must not resend
        if (start === 'refused') return json({error: REFUSAL, code: 'WORKROOM_START_FROM_WORKTREE_LIMIT'}, 409);
        if (held) await held;
        return json({targetId: NEW_ID, branch: body.branch, created: sent.branch.filter(b => b === body.branch).length === 1, budget: {linked: 2}, notice: ''});
      }
      return json({error: 'unexpected'}, 400);
    }
    if (u.pathname === '/api/agent-runtime/targets') {
      sent.targets++;
      return json({protocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION, complete: true, targets: targets()});
    }
    if (u.pathname === '/api/agent-runtime/external-provider-apps') {
      sent.providerApps.push(body);
      if (body.operation === 'bots') return json({profiles: ['default', 'review-bot'], selected: 'default'});
      if (body.operation === 'bot-command') return json({command: `cd -- '${ALPHA.folderPath}' && HERMES_HOME='/fixture/profiles/${body.profile}' omh`});
      if (body.agent) {
        if ((omherTerminals[body.targetId] ?? []).includes(body.agent)) return json({launch: 'terminal-requested', agent: body.agent});
        // No terminal yet: the host made one in omher (src/omherNewTerminal.ts), or says why it could not.
        if ((omherCreated[body.targetId] ?? []).includes(body.agent)) return json({launch: 'terminal-created', agent: body.agent});
        return json({launch: 'folder-required', agent: body.agent, reason: 'folder-not-recent'});
      }
      return json({launch: body.targetId === LINKED_ID ? 'terminal-requested' : body.targetId ? 'folder-required' : 'app-requested'});
    }
    if (u.pathname === '/api/agent-runtime/terminals') {
      if (body.operation === 'activity') {
        if (body.after) await new Promise(r => setTimeout(r, 1200));
        return json({activity: {bootId: BOOT, cursor: ++cursor, reset: true, events: [], sessions: live.map(view => ({...view, turn: 1, source: 'screen', exact: true, lastOutputAt: view.since}))}});
      }
      if (body.operation === 'list') { sent.list++; return json({sessions}); }
      if (body.operation === 'start') {
        sent.start.push({targetId: body.targetId, agent: body.agent, ...(body.hermesVariant ? {variant: body.hermesVariant} : {})});
        const session = {id: `fixture-started-${sent.start.length}-${Date.now()}`, targetId: body.targetId, agent: body.agent, state: 'running', createdAt: new Date().toISOString(), exitCode: null, cols: 100, rows: 28};
        if (body.hermesVariant) variantSessions.set(session.id, body.hermesVariant);
        else if (body.agent === 'hermes') plainSessions?.push(session.id);
        sessions.push(session);
        sent.started.push(session.id);
        live.push({sessionId: session.id, targetId: body.targetId, agent: body.agent, state: 'working', since: Date.now()});
        return json({session});
      }
      if (body.operation === 'seen') return json({ok: true});
      if (body.operation === 'read') {
        const session = sessions.find(item => item.id === body.sessionId);
        return session ? json({session, chunks: body.after ? [] : [{seq: 1, text: '> fixture\r\n'}], nextCursor: 1, truncated: false, hasMore: false}) : json({error: 'unknown session'}, 404);
      }
      return json({error: 'fixture refuses this operation'}, 400);
    }
    if (u.pathname === '/api/list-git-worktrees') return json({success: true, worktrees: [
      {path: ALPHA.folderPath, branch: 'main', is_main: true, head: 'a'.repeat(40), locked: false},
      {path: LINKED.path, branch: LINKED.branch, is_main: false, head: 'b'.repeat(40), locked: false},
    ]});
    const values = {
      '/api/ports': [ALPHA, BETA], '/api/portal': {}, '/api/workspace-roots': [{id: 'root1', name: 'product', path: '/fixture/product'}],
      '/api/health': {status: 'ok'}, '/api/onboarding/status': {stage: 'complete'}, '/api/last-visits': {}, '/api/last-git-activity': {},
      '/api/check-ports-batch': {success: true, results: []}, '/api/voc/access': {blocked: false}, '/api/browser-profiles': {profiles: []},
      '/api/orca-worktrees': {success: true, worktrees: []}, '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
      '/api/cleanup-stale-worktrees': {success: true, removed: []}, '/api/client-errors': {ok: true, items: []},
    };
    if (request.method() === 'GET' && Object.hasOwn(values, u.pathname)) return json(values[u.pathname]);
    if (u.pathname === '/api/portal/safety-lease/acquire') return json({success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000});
    if (u.pathname === '/api/portal/safety-lease/release') return json({released: true});
    if (['/api/ports', '/api/ports/merge', '/api/workspace-roots'].includes(u.pathname) && request.method() === 'POST') return json({success: true});
    sent.unmocked.add(u.pathname);
    return json({error: 'fixture blocked'}, 503);
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const popups = [];
  context.on('page', opened => { if (opened !== page) popups.push(opened); });
  await page.goto(`http://127.0.0.1:${server.port}/`);
  await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 20_000});
  await page.waitForTimeout(600);
  return {page, context, sent, errors, popups, release: () => release(), holdOptions, releaseOptions: () => openOptions()};
}

const row = (page, project) => page.locator(`[data-testid="sidebar-project-row"][data-project-id="${project.id}"]`);
const noHorizontalScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const focusedTestId = page => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName ?? null);
/** Where the keyboard is, relative to the popover: inside it on a control that is not off, or not. */
const popoverFocus = page => page.evaluate(() => {
  const popover = document.querySelector('[data-testid="quick-worktree-popover"]'), active = document.activeElement;
  return {inside: !!popover && !!active && popover.contains(active), disabled: active?.disabled === true,
    testId: active?.getAttribute('data-testid') ?? active?.tagName ?? null};
});
const focusSettlesOn = async (page, testId, what) => {
  await until(async () => { const at = await popoverFocus(page); return at.inside && !at.disabled && at.testId === testId; },
    async () => `${what}: the keyboard is at ${JSON.stringify(await popoverFocus(page))}, not on ${testId}`);
  // …and stays there: no late move to <body> once the options and the AI list have settled.
  await page.waitForTimeout(600);
  const at = await popoverFocus(page);
  assert.ok(at.inside && !at.disabled && at.testId === testId, `${what}: the keyboard moved to ${JSON.stringify(at)}`);
};
/** Opens 「+ 워크트리」 from the keyboard: reach the row's button, Enter. */
async function openByKeyboard(page, project = ALPHA) {
  await row(page, project).getByTestId('sidebar-quick-worktree').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('quick-worktree-popover').waitFor();
}

/**
 * The journey's end state (MEASUREMENT ⑤ 「사이드바에서 그 프로젝트 아래에 보인다」): the started session is the one the
 * project's sidebar dot names, and it names the worktree's branch once (not 「alpha-app · alpha-app · az/…」).
 */
async function shownUnderProject(page, project, sessionId, branch) {
  const dot = row(page, project).getByTestId('sidebar-project-activity');
  await until(async () => (await dot.count()) === 1 && (await dot.getAttribute('data-session-id')) === sessionId,
    `the started session ${sessionId} never showed under ${project.name}`, 20_000);
  const label = await dot.getAttribute('aria-label');
  assert.ok(label.includes(` · ${branch} · `), label);
  assert.ok(!label.includes(`${project.name} · ${branch}`), `the project is named twice: ${label}`);
}

async function newWorktreeJourney(browser, size) {
  const {page, context, sent, errors, popups} = await openApp(browser, size);
  try {
    const ops = operationCounter(page);
    await ops.click(row(page, ALPHA).getByTestId('sidebar-quick-worktree'), '+ 워크트리');
    const popover = page.getByTestId('quick-worktree-popover');
    await popover.waitFor();
    // The default AI (Claude) is first and takes the focus (Enter would start it); the person picks Codex.
    assert.equal(await popover.locator('[data-quick-primary="true"]').getAttribute('data-testid'), 'quick-worktree-start-claude');
    await until(async () => (await focusedTestId(page)) === 'quick-worktree-start-claude', async () => `the default AI never took the focus (${await focusedTestId(page)})`);
    const name = await page.getByTestId('quick-worktree-branch').inputValue();
    assert.match(name, /^az\/\d{4}-\d{4}-[0-9a-z]{4}$/);
    await until(() => sent.options === 1, 'options asked once');
    await ops.click(page.getByTestId('quick-worktree-start-codex'), 'Codex');
    await until(() => sent.start.length === 1 && popups.length === 1, `one start and one window (start ${sent.start.length}, windows ${popups.length})`);
    await popover.waitFor({state: 'detached'});
    assert.deepEqual(sent.branch, [name]);
    assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'codex'}]);
    await shownUnderProject(page, ALPHA, sent.started[0], name);
    assert.equal(ops.count, 2, ops.log.join(' · '));
    assert.equal(sent.start.length, 1, 'still one start');
    assert.ok(await noHorizontalScroll(page), 'no horizontal page scroll');
    assert.deepEqual(errors, []);
    return ops.count;
  } finally { await context.close(); }
}

/** ⑤(a) from the keyboard: reach 「+ 워크트리」, Enter opens the popover with the default AI focused, Enter starts it. */
async function keyboardJourney(browser, size) {
  const {page, context, sent, errors, popups} = await openApp(browser, size);
  try {
    const ops = operationCounter(page);
    await ops.focus(row(page, ALPHA).getByTestId('sidebar-quick-worktree'), '+ 워크트리');
    await ops.press('Enter', 'Enter (open)');
    await page.getByTestId('quick-worktree-popover').waitFor();
    await until(async () => (await focusedTestId(page)) === 'quick-worktree-start-claude', async () => `the default AI never took the focus (${await focusedTestId(page)})`);
    const name = await page.getByTestId('quick-worktree-branch').inputValue();
    await ops.press('Enter', 'Enter (Claude)');
    await until(() => sent.start.length === 1 && popups.length === 1, `one start and one window (start ${sent.start.length}, windows ${popups.length})`);
    assert.deepEqual(sent.branch, [name]);
    assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'claude'}]);
    await shownUnderProject(page, ALPHA, sent.started[0], name);
    assert.equal(ops.count, 3, ops.log.join(' · '));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function run(engine) {
  const browser = await (engine === 'webkit' ? webkit : chromium).launch({headless: true});
  try {
    await check(`${engine}: omher provider app passes the selected project and exact linked worktree`, async () => {
      const {page, context, sent} = await openApp(browser, {width: 1440, height: 900, platform: 'MacIntel'});
      try {
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        await page.getByTestId('detail-provider-apps').locator('summary').click();
        await page.getByTestId('detail-omher-app').click();
        const folderDialog = page.getByRole('dialog', {name: 'omher에서 폴더 열기'});
        assert.equal(await folderDialog.locator('code').textContent(), ALPHA.folderPath);
        await folderDialog.getByText('등록한 봇 · Hermes (기본 프로필)').waitFor();
        assert.deepEqual(sent.providerApps, [
          {app: 'omher', targetId: ALPHA.id},
          {app: 'omher', targetId: ALPHA.id, agent: 'omh'},
          {app: 'omher', targetId: ALPHA.id, operation: 'bots'},
        ]);
        await folderDialog.getByRole('button', {name: '폴더 경로 복사하고 omher 열기'}).click();
        await folderDialog.getByRole('status').getByText(/폴더와 터미널을 선택하세요/).waitFor();
        await folderDialog.getByRole('combobox', {name: 'Hermes 프로필'}).selectOption('review-bot');
        await folderDialog.getByRole('button', {name: '실행 명령 복사하고 omher 열기'}).click();
        const command = folderDialog.getByRole('textbox', {name: 'OMH 실행 명령'});
        await command.waitFor();
        assert.equal(await command.inputValue(), `cd -- '${ALPHA.folderPath}' && HERMES_HOME='/fixture/profiles/review-bot' omh`);
        await folderDialog.getByRole('status').getByText(/Terminal을 고른 뒤/).waitFor();
        await folderDialog.getByRole('button', {name: '닫기'}).click();
        const linked = page.locator(`[data-testid="worktree-action-groups"][data-worktree-path="${LINKED.path}"]`);
        await linked.getByTestId('worktree-omher-app').click();
        await page.getByText(/omher 앱에 alpha-app.*기존 터미널을 열도록 요청했습니다/).waitFor();
        assert.deepEqual(sent.providerApps, [
          {app: 'omher', targetId: ALPHA.id},
          {app: 'omher', targetId: ALPHA.id, agent: 'omh'},
          {app: 'omher', targetId: ALPHA.id, operation: 'bots'},
          {app: 'omher'},
          {app: 'omher', targetId: ALPHA.id, operation: 'bot-command', profile: 'review-bot'},
          {app: 'omher'},
          {app: 'omher', targetId: LINKED_ID},
        ]);
      } finally { await context.close(); }
    });
    await check(`${engine}: the main omher button starts oh-my-hermes for the selected folder when no terminal exists`, async () => {
      const {page, context, sent} = await openApp(browser, {width: 1440, height: 900, platform: 'MacIntel',
        omherTerminals: {}, omherCreated: {[ALPHA.id]: ['omh']}});
      try {
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        await page.getByTestId('detail-provider-apps').locator('summary').click();
        await page.getByTestId('detail-omher-app').click();
        await page.getByText('omher에 alpha-app의 새 oh-my-hermes 터미널을 만들어 열었습니다.').waitFor();
        assert.deepEqual(sent.providerApps, [{app: 'omher', targetId: ALPHA.id}, {app: 'omher', targetId: ALPHA.id, agent: 'omh'}]);
        assert.equal(await page.getByRole('dialog', {name: 'omher에서 폴더 열기'}).count(), 0);
      } finally { await context.close(); }
    });
    await check(`${engine}: omher ▾ Codex reopens the folder's Codex terminal in one pick, Claude Code is made in one pick, or the Codex steps say why`, async () => {
      const {page, context, sent} = await openApp(browser, {width: 1440, height: 900, platform: 'MacIntel'});
      try {
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        await page.getByTestId('detail-provider-apps').locator('summary').click();
        await page.getByTestId('detail-omher-app-agent').click();
        const menu = page.getByRole('menu', {name: 'omher에서 열 AI'});
        assert.deepEqual(await menu.getByRole('menuitem').evaluateAll(items => items.map(item => item.querySelector('span')?.textContent)), ['Claude Code', 'Codex', 'oh-my-hermes']);
        await menu.getByRole('menuitem', {name: /^Codex/}).click();
        await page.getByText(/omher 앱에 alpha-app의 기존 Codex 터미널을 열도록 요청했습니다/).waitFor();
        assert.deepEqual(sent.providerApps, [{app: 'omher', targetId: ALPHA.id, agent: 'codex'}]);
        assert.equal(await page.getByRole('dialog', {name: 'omher에서 폴더 열기'}).count(), 0);
        // No Claude Code terminal yet: the host made it in omher, so one click opened it — no dialog, no manual steps.
        await page.getByTestId('detail-omher-app-agent').click();
        await page.getByRole('menu', {name: 'omher에서 열 AI'}).getByRole('menuitem', {name: /^Claude Code/}).click();
        await page.getByText('omher에 alpha-app의 새 Claude Code 터미널을 만들어 열었습니다.').waitFor();
        assert.equal(await page.getByRole('dialog', {name: 'omher에서 폴더 열기'}).count(), 0);
        sent.providerApps.splice(1);
        // A worktree with no Codex terminal that could not be made automatically: one line says why, then the steps.
        const linked = page.locator(`[data-testid="worktree-action-groups"][data-worktree-path="${LINKED.path}"]`);
        await linked.getByTestId('worktree-omher-app-agent').click();
        await linked.getByTestId('worktree-omher-app-agent-codex').click();
        const folderDialog = page.getByRole('dialog', {name: 'omher에서 폴더 열기'});
        const steps = folderDialog.getByTestId('omher-agent-steps');
        await steps.waitFor();
        assert.equal(await steps.getByTestId('omher-auto-reason').textContent(), 'omher 최근 폴더에 없어 자동으로 만들지 못했습니다.');
        assert.equal(await steps.locator('code').textContent(), LINKED.path);
        await steps.getByText(/⌘⇧G로 경로를 붙여넣은 뒤 「Codex」/).waitFor();
        // The Hermes profile section stays for people who use it.
        await folderDialog.getByRole('combobox', {name: 'Hermes 프로필'}).waitFor();
        await steps.getByRole('button', {name: '폴더 경로 복사하고 omher 열기'}).click();
        await folderDialog.getByRole('status').getByText(/폴더와 터미널을 선택하세요/).waitFor();
        assert.deepEqual(sent.providerApps, [
          {app: 'omher', targetId: ALPHA.id, agent: 'codex'},
          {app: 'omher', targetId: LINKED_ID, agent: 'codex'},
          {app: 'omher', targetId: LINKED_ID, operation: 'bots'},
          {app: 'omher'},
        ]);
      } finally { await context.close(); }
    });
    for (const size of [{width: 1440, height: 900}, {width: 1024, height: 768}]) {
      const tag = `${engine} ${size.width}×${size.height}`;
      await check(`⑤(a) ${tag}: new worktree + Codex session from no selection in 2 operations`, async () => {
        const runs = repeatRuns();
        let passed = 0;
        for (let i = 0; i < runs; i++) {
          try { await newWorktreeJourney(browser, size); passed++; } catch (error) { if (runs === 1) throw error; console.error(`     run ${i + 1}: ${error.message}`); }
        }
        assert.ok(passed >= passLine(runs), `${passed}/${runs} passed`);
        if (runs > 1) console.log(`     ${passed}/${runs} runs passed`);
      });

      await check(`⑤(a) ${tag}: the same journey from the keyboard in 3 operations (reach, Enter, Enter)`, async () => { await keyboardJourney(browser, size); });

      // MEASUREMENT ⑤(b) names Claude, the default and so the row's first button. The row sits below the first screen at
      // both sizes, so the count is 3 with its scroll — tied with Orca's 3, not 2 as M4-DESIGN first said.
      await check(`⑤(b) ${tag}: an existing worktree's Claude session in 3 operations, shown under the project`, async () => {
        const {page, context, sent, errors, popups} = await openApp(browser, size);
        try {
          const ops = operationCounter(page);
          await ops.click(row(page, ALPHA).locator('.workspace-project-row-name'), 'project row');
          const launcher = page.locator(`[data-testid="worktree-action-groups"][data-worktree-path="${LINKED.path}"] [data-testid="worktree-project-launch"]`);
          await launcher.waitFor({timeout: 15_000});
          assert.equal(await launcher.locator('[data-choice]').first().getAttribute('data-choice'), 'claude', 'the default AI is the first button');
          await ops.click(launcher.locator('[data-choice="claude"]'), 'worktree Claude');
          await until(() => sent.start.length === 1 && popups.length === 1, 'one start, one window');
          assert.deepEqual(sent.start, [{targetId: LINKED_ID, agent: 'claude'}]);
          await shownUnderProject(page, ALPHA, sent.started[0], LINKED.branch);
          assert.deepEqual(ops.log, ['click project row', 'scroll worktree Claude', 'click worktree Claude']);
          assert.ok(await noHorizontalScroll(page), 'no horizontal page scroll');
          assert.deepEqual(errors, []);
          console.log(`     ⑤(b) ${ops.count} operations: ${ops.log.join(' · ')}`);
        } finally { await context.close(); }
      });
    }

    await check(`⑤ ${engine}: an unanswered create keeps the name and the second press reuses it — no second create`, async () => {
      const {page, context, sent, popups} = await openApp(browser, {width: 1440, height: 900, start: 'lost'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        const name = await page.getByTestId('quick-worktree-branch').inputValue();
        await page.getByTestId('quick-worktree-start-codex').click();
        // One sentence, matching what pressing again does — not an alert saying 「다시 만들지 말고」 beside it.
        await page.getByTestId('quick-worktree-pending').waitFor();
        assert.match(await page.getByTestId('quick-worktree-pending').textContent(), /같은 이름으로 다시 누르면/);
        assert.equal(await page.getByTestId('quick-worktree-error').count(), 0, 'an unknown result also raised an alert');
        assert.doesNotMatch(await page.getByTestId('quick-worktree-popover').innerText(), /다시 만들지 말고/);
        assert.equal(await page.getByTestId('quick-worktree-branch').inputValue(), name, 'same name kept');
        assert.equal(sent.start.length, 0, 'nothing started on an unknown result');
        // Closing gives the keyboard back to the button that opened it; reopening keeps the name (window memory).
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        assert.equal(await focusedTestId(page), 'sidebar-quick-worktree');
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-project-id')), ALPHA.id);
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        assert.equal(await page.getByTestId('quick-worktree-branch').inputValue(), name);
        await page.getByTestId('quick-worktree-pending').waitFor();
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.start.length === 1 && popups.length === 1, 'the second press opens the session');
        assert.deepEqual(sent.branch, [name, name], 'asked twice with the same name, never a new one');
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: a definite refusal shows the host's sentence and keeps nothing pending`, async () => {
      const {page, context, sent} = await openApp(browser, {width: 1440, height: 900, start: 'refused'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        const name = await page.getByTestId('quick-worktree-branch').inputValue();
        await page.getByTestId('quick-worktree-start-codex').click();
        await page.getByTestId('quick-worktree-error').waitFor();
        assert.equal((await page.getByTestId('quick-worktree-error').textContent()).trim(), REFUSAL);
        assert.equal(await page.getByTestId('quick-worktree-pending').count(), 0, 'a refusal was reported as an unknown result');
        assert.equal(sent.start.length, 0);
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        await page.getByTestId('quick-worktree-popover').waitFor();
        assert.equal(await page.getByTestId('quick-worktree-pending').count(), 0, 'the refused name was kept as unknown');
        assert.notEqual(await page.getByTestId('quick-worktree-branch').inputValue(), name, 'a refused name is not offered again');
        assert.deepEqual(sent.branch, [name]);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: a folder that is not a Git repository offers no create, and the keyboard stays in the popover`, async () => {
      const {page, context, sent} = await openApp(browser, {width: 1440, height: 900, start: 'not-git'});
      try {
        await openByKeyboard(page);
        await page.getByTestId('quick-worktree-load-error').waitFor();
        const note = await page.getByTestId('quick-worktree-load-error').textContent();
        assert.equal(note.trim(), NOT_GIT);
        assert.equal(await page.getByTestId('quick-worktree-start-claude').isDisabled(), true);
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), true);
        assert.equal(await page.getByTestId('quick-worktree-more').isDisabled(), true, '「⋯」 would reveal only AIs that cannot start');
        // Every AI is off: the keyboard sits on the next control that can act (the name), never on <body>.
        await focusSettlesOn(page, 'quick-worktree-branch', 'not Git');
        assert.equal(sent.branch.length, 0);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: a create still out when its popover closes — a reopen says so, another project's popover stays, the session opens`, async () => {
      const {page, context, sent, popups, release} = await openApp(browser, {width: 1440, height: 900, start: 'hold'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        const name = await page.getByTestId('quick-worktree-branch').inputValue();
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.branch.length === 1, 'the create was asked');
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        // Reopened while it is out: 'in flight', not 'result unknown', and no second create.
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        await page.getByTestId('quick-worktree-flying').waitFor();
        assert.equal(await page.getByTestId('quick-worktree-pending').count(), 0);
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), true);
        // Another project's popover opens (this one closes first: it sits over the next rows); then the first create answers.
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        await row(page, BETA).getByTestId('sidebar-quick-worktree').click();
        await until(async () => ((await page.getByTestId('quick-worktree-popover').getAttribute('aria-label')) ?? '').startsWith(BETA.name), 'beta-site popover');
        release();
        await until(() => sent.start.length === 1 && popups.length === 1, `the pressed session still opens (start ${sent.start.length}, windows ${popups.length})`);
        assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'codex'}]);
        await page.waitForTimeout(400);
        assert.equal(await page.getByTestId('quick-worktree-popover').count(), 1, 'the late answer closed another popover');
        assert.ok((await page.getByTestId('quick-worktree-popover').getAttribute('aria-label')).startsWith(BETA.name));
        assert.deepEqual(sent.branch, [name]);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: at the hard limit no AI button creates, and the keyboard reaches 「기존 워크트리」`, async () => {
      const {page, context, sent, popups} = await openApp(browser, {width: 1440, height: 900, start: 'limit'});
      try {
        await openByKeyboard(page);
        await page.getByTestId('quick-worktree-budget').waitFor();
        assert.equal(await page.getByTestId('quick-worktree-start-claude').isDisabled(), true);
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), true);
        assert.equal(await page.getByTestId('quick-worktree-more').isDisabled(), true);
        // The default AI may have had the focus before the options said 10: it moves to the step the note names.
        await focusSettlesOn(page, 'quick-worktree-existing', 'hard limit');
        // An existing worktree still opens — from the keyboard: Enter picks it and keeps the keyboard on it.
        await page.keyboard.press('Enter');
        assert.equal(await page.getByTestId('quick-worktree-existing').first().getAttribute('aria-pressed'), 'true');
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), false);
        assert.equal(await focusedTestId(page), 'quick-worktree-existing', 'picking it moved the keyboard');
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.start.length === 1 && popups.length === 1, 'the existing worktree opens');
        assert.deepEqual(sent.start, [{targetId: LINKED_ID, agent: 'codex'}]);
        assert.equal(sent.branch.length, 0);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: 「⋯」 hands the keyboard to the first revealed AI that can start`, async () => {
      // Hermes has no Anthropic credential here: 「Hermes · Claude」, the first AI behind 「⋯」, is off.
      const variants = [
        {variant: 'claude', provider: 'anthropic', model: 'claude-opus-5-5', available: false},
        {variant: 'codex', provider: 'openai-codex', model: 'gpt-6.1-sol', available: true},
      ];
      const {page, context} = await openApp(browser, {width: 1440, height: 900, variants});
      try {
        await openByKeyboard(page);
        await focusSettlesOn(page, 'quick-worktree-start-claude', 'opened');
        await page.getByTestId('quick-worktree-more').focus();
        await page.keyboard.press('Enter');
        await page.getByTestId('quick-worktree-start-hermes-claude').waitFor();
        assert.equal(await page.getByTestId('quick-worktree-start-hermes-claude').isDisabled(), true);
        await focusSettlesOn(page, 'quick-worktree-start-hermes-codex', '「⋯」');
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: a lost create that made the 10th worktree can still be asked again with its name`, async () => {
      const {page, context, sent, popups} = await openApp(browser, {width: 1440, height: 900, start: 'lost-at-limit'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        const name = await page.getByTestId('quick-worktree-branch').inputValue();
        await page.getByTestId('quick-worktree-start-codex').click();
        await page.getByTestId('quick-worktree-pending').waitFor();
        // The list is read again after the lost answer (a read, never a resend), and it now counts 10.
        await until(() => sent.options === 2, () => `the options were not read again (${sent.options})`);
        const budget = page.getByTestId('quick-worktree-budget');
        await until(async () => /한도 10개에 닿았습니다/.test(await budget.textContent()), 'the 10th worktree never showed');
        const pending = await page.getByTestId('quick-worktree-pending').textContent();
        assert.match(pending, /같은 이름으로 다시 누르면 이미 만들어진 워크트리를 다시 씁니다/);
        assert.doesNotMatch(pending, /아니면 새로 만듭니다/, 'the note promised a new worktree at the limit');
        assert.doesNotMatch(await budget.getAttribute('class'), /--warn/, 'the budget note is information here, not a stop');
        // The kept name asks to reuse it, which the host answers before its limit check: the path the note names is on…
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), false, 'the path the note names is off');
        // …while another name is a new worktree, which the limit holds back.
        await page.getByTestId('quick-worktree-branch').fill('az/other-name');
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), true);
        await page.getByTestId('quick-worktree-branch').fill(name);
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), false);
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.start.length === 1 && popups.length === 1, 'pressing again opens the made worktree');
        assert.deepEqual(sent.branch, [name, name], 'asked twice with the same name, never a new one');
        assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'codex'}]);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: while a create is out, a reopened popover keeps the keyboard and still starts an existing worktree`, async () => {
      const {page, context, sent, release} = await openApp(browser, {width: 1440, height: 900, start: 'hold'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        const name = await page.getByTestId('quick-worktree-branch').inputValue();
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.branch.length === 1, 'the create was asked');
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        // Reopened from the keyboard while it is out: every AI waits for it, so the keyboard goes to 「기존 워크트리」.
        await openByKeyboard(page);
        await page.getByTestId('quick-worktree-flying').waitFor();
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), true);
        assert.equal(await page.getByTestId('quick-worktree-more').isDisabled(), true);
        await focusSettlesOn(page, 'quick-worktree-existing', 'create in flight');
        assert.match(await page.getByTestId('quick-worktree-flying').textContent(), /「기존 워크트리」에서는 바로 시작할 수 있습니다/);
        // An existing worktree is not what the create touches: picking it lets its AI start, and the note stays.
        await page.keyboard.press('Enter');
        assert.equal(await page.getByTestId('quick-worktree-start-codex').isDisabled(), false, 'the create still out held back an existing worktree');
        assert.equal(await page.getByTestId('quick-worktree-flying').count(), 1, 'the reason for the wait went away');
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.start.length === 1, 'the existing worktree opens');
        assert.deepEqual(sent.start, [{targetId: LINKED_ID, agent: 'codex'}]);
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        // Then the create answers, and it still opens what was pressed for it.
        release();
        await until(() => sent.start.length === 2, () => `the held create never opened its session (start ${sent.start.length})`);
        assert.deepEqual(sent.start[1], {targetId: NEW_ID, agent: 'codex'});
        assert.deepEqual(sent.branch, [name]);
      } finally { await context.close(); }
    });

    // Re-review 2026-12-06 (N1–N3): the options arriving moved the keyboard off what the person had chosen or was typing
    // in. That read can take seconds (it waits for `gh auth status`); here it is held until the person has acted.
    await check(`⑤ ${engine}: 「⋯」 pressed before the options arrive keeps the keyboard on the AI it revealed, and Enter starts that AI`, async () => {
      // Hermes has no credential for either variant here, so the first AI 「⋯」 reveals that can start is Antigravity — an
      // AI whose start carries nothing beside its name, unlike a Hermes variant.
      const variants = [
        {variant: 'claude', provider: 'anthropic', model: 'claude-opus-5-5', available: false},
        {variant: 'codex', provider: 'openai-codex', model: 'gpt-6.1-sol', available: false},
      ];
      const {page, context, sent, popups, holdOptions, releaseOptions} = await openApp(browser, {width: 1440, height: 900, variants});
      try {
        holdOptions();
        const asked = sent.options;
        await openByKeyboard(page);
        await until(() => sent.options > asked, 'the popover asked for its options');
        await focusSettlesOn(page, 'quick-worktree-start-claude', 'opened, options out');
        await page.getByTestId('quick-worktree-more').focus();
        await page.keyboard.press('Enter');
        await focusSettlesOn(page, 'quick-worktree-start-agy', '「⋯」, options out');
        releaseOptions();
        await page.getByTestId('quick-worktree-existing').first().waitFor();
        await focusSettlesOn(page, 'quick-worktree-start-agy', 'the options arrived after 「⋯」');
        await page.keyboard.press('Enter');
        await until(() => sent.start.length === 1 && popups.length === 1, () => `the revealed AI did not start (start ${JSON.stringify(sent.start)})`);
        assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'agy'}], 'Enter started an AI the person did not pick');
        assert.equal(sent.branch.length, 1);
      } finally { await context.close(); }
    });

    await check(`⑤ ${engine}: typing in the name field of a popover reopened during a create keeps the keyboard and every key there`, async () => {
      const {page, context, sent, release, holdOptions, releaseOptions} = await openApp(browser, {width: 1440, height: 900, start: 'hold'});
      try {
        await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
        await page.getByTestId('quick-worktree-start-codex').click();
        await until(() => sent.branch.length === 1, 'the create was asked');
        await page.keyboard.press('Escape');
        await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        holdOptions();
        const asked = sent.options;
        await openByKeyboard(page);
        await until(() => sent.options > asked, 'the reopened popover asked for its options');
        await page.getByTestId('quick-worktree-flying').waitFor();
        // Every AI waits for the create and no worktree is listed yet: the name field holds the keyboard, and the person types.
        await focusSettlesOn(page, 'quick-worktree-branch', 'reopened, options out');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('az/typed-');
        assert.equal(await page.getByTestId('quick-worktree-branch').inputValue(), 'az/typed-');
        releaseOptions();
        await page.getByTestId('quick-worktree-existing').first().waitFor();
        await page.waitForTimeout(400);
        await page.keyboard.type('name');
        assert.equal(await focusedTestId(page), 'quick-worktree-branch', 'the options took the keyboard out of the name field');
        assert.equal(await page.getByTestId('quick-worktree-branch').inputValue(), 'az/typed-name', 'typed keys were lost');
        assert.equal(await page.getByTestId('quick-worktree-existing').first().getAttribute('aria-pressed'), 'false', 'keys meant for the name picked a worktree');
        assert.equal(sent.start.length, 0);
        // The create still answers and opens what was pressed for it.
        release();
        await until(() => sent.start.length === 1, () => `the held create never opened its session (start ${sent.start.length})`);
        assert.deepEqual(sent.start, [{targetId: NEW_ID, agent: 'codex'}]);
      } finally { await context.close(); }
    });

    // A start without a prompt goes through the project launcher (src/projectLaunchWorkroom.ts), which hands the Hermes
    // variant to its transport. Until 2026-12-06 App gave it one that dropped the variant, so the host started plain Hermes
    // on its own model. The popover, a worktree row's buttons and the project detail's list all share that launcher.
    await check(`⑤ ${engine}: 「Hermes · Claude/Codex」 from the popover, a worktree row and the project detail start that variant`, async () => {
      const variants = [
        {variant: 'claude', provider: 'anthropic', model: 'claude-opus-5-5', available: true},
        {variant: 'codex', provider: 'openai-codex', model: 'gpt-6.1-sol', available: true},
      ];
      const {page, context, sent, errors, popups} = await openApp(browser, {width: 1440, height: 900, variants});
      try {
        const starts = async (what, press) => {
          const before = sent.start.length;
          await press();
          await until(() => sent.start.length === before + 1, () => `${what} started nothing (start ${JSON.stringify(sent.start)})`);
        };
        for (const variant of ['claude', 'codex']) {
          await row(page, ALPHA).getByTestId('sidebar-quick-worktree').click();
          await page.getByTestId('quick-worktree-more').click();
          await starts(`the popover's Hermes · ${variant}`, () => page.getByTestId(`quick-worktree-start-hermes-${variant}`).click());
          await page.getByTestId('quick-worktree-popover').waitFor({state: 'detached'});
        }
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        const worktree = page.locator(`[data-testid="worktree-action-groups"][data-worktree-path="${LINKED.path}"] [data-testid="worktree-project-launch"]`);
        await worktree.getByTestId('worktree-project-launch-workroom-more').click();
        await starts(`the worktree row's Hermes · Codex`, () => worktree.getByTestId('worktree-project-launch-workroom-hermes-codex').click());
        const detail = page.getByTestId('detail-project-launch');
        await detail.getByRole('combobox').selectOption('hermes:claude');
        await starts(`the project detail's Hermes · Claude`, () => detail.getByTestId('detail-project-launch-workroom').click());
        assert.deepEqual(sent.start, [
          {targetId: NEW_ID, agent: 'hermes', variant: 'claude'},
          {targetId: NEW_ID, agent: 'hermes', variant: 'codex'},
          {targetId: LINKED_ID, agent: 'hermes', variant: 'codex'},
          {targetId: ALPHA.id, agent: 'hermes', variant: 'claude'},
        ], 'a start lost the Hermes variant the person picked');
        // Plain 「Hermes」 where 「Hermes · Claude」 was just started is a third launch: a new plain session. This window's
        // view of which session runs which variant is at most 20 s old and has not seen that start; it was reused until
        // 2026-12-06. 「Hermes · Claude」 again opens its own session in the Workroom window and starts nothing.
        await detail.getByRole('combobox').selectOption('hermes');
        await starts(`the project detail's plain Hermes after its Hermes · Claude`, () => detail.getByTestId('detail-project-launch-workroom').click());
        assert.deepEqual(sent.start[4], {targetId: ALPHA.id, agent: 'hermes'});
        const shown = () => popups[0].evaluate(() => window.__m4Selects);
        await until(async () => (await shown()).at(-1) === sent.started[4], async () => `the plain session never showed (${JSON.stringify(await shown())})`);
        const before = (await shown()).length;
        await detail.getByRole('combobox').selectOption('hermes:claude');
        await detail.getByTestId('detail-project-launch-workroom').click();
        await until(async () => (await shown()).length > before, 'Hermes · Claude again showed no session');
        assert.equal((await shown()).at(-1), sent.started[3], 'Hermes · Claude again did not open its own session');
        assert.equal(sent.start.length, 5, `Hermes · Claude again started another session (${JSON.stringify(sent.start.slice(5))})`);
        assert.equal(popups.length, 1, 'one Workroom window');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    // A plain 「Hermes」 this window did not start — from the Workroom panel, a phone, MCP, or before the app was reopened — is
    // reused once the host names it plain (aiTerminalService.hermesPlainSessions, 2026-12-06). Until then the press always
    // started a second plain Hermes beside it. A Hermes session the host names neither way stays unknown and is never taken.
    await check(`⑤ ${engine}: plain 「Hermes」 from the project detail and a worktree row opens the plain session this Mac names — no second one`, async () => {
      const variants = [
        {variant: 'claude', provider: 'anthropic', model: 'claude-opus-5-5', available: true},
        {variant: 'codex', provider: 'openai-codex', model: 'gpt-6.1-sol', available: true},
      ];
      const now = Date.now();
      const activity = [
        // Listed first and named neither plain nor a variant: never the one a plain press opens.
        {sessionId: 'fixture-hermes-unknown', targetId: ALPHA.id, agent: 'hermes', state: 'working', since: now - 180_000},
        {sessionId: 'fixture-hermes-plain', targetId: ALPHA.id, agent: 'hermes', state: 'working', since: now - 120_000},
        {sessionId: 'fixture-hermes-linked', targetId: LINKED_ID, agent: 'hermes', state: 'working', since: now - 60_000},
      ];
      const {page, context, sent, errors, popups} = await openApp(browser, {width: 1440, height: 900, activity, variants,
        plain: ['fixture-hermes-plain', 'fixture-hermes-linked']});
      try {
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        const detail = page.getByTestId('detail-project-launch');
        await detail.getByRole('combobox').selectOption('hermes');
        await detail.getByTestId('detail-project-launch-workroom').click();
        await until(() => popups.length === 1 && popups[0].url().includes('fixture-hermes-plain'),
          () => `the project detail's plain Hermes did not open the session this Mac names plain (windows ${popups.map(popup => popup.url()).join(', ') || 'none'}, start ${JSON.stringify(sent.start)})`);
        const worktree = page.locator(`[data-testid="worktree-action-groups"][data-worktree-path="${LINKED.path}"] [data-testid="worktree-project-launch"]`);
        await worktree.getByTestId('worktree-project-launch-workroom-more').click();
        await worktree.locator('[data-choice="hermes"]').click();
        const shown = () => popups[0].evaluate(() => window.__m4Selects);
        await until(async () => (await shown()).at(-1) === 'fixture-hermes-linked',
          async () => `the worktree row's plain Hermes did not open that worktree's plain session (${JSON.stringify(await shown())}, start ${JSON.stringify(sent.start)})`);
        assert.deepEqual(sent.start, [], 'a plain Hermes press started a second session');
        assert.equal(popups.length, 1, 'one Workroom window');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    for (const size of [{width: 1440, height: 900}, {width: 1024, height: 768}]) {
      await check(`⑦ ${engine} ${size.width}×${size.height}: open a waiting session from the list, ⌘J and 「응답 필요 N」, one window`, async () => {
        const now = Date.now();
        const activity = [
          {sessionId: 'fixture-wait-old', targetId: LINKED_ID, agent: 'claude', state: 'needs-answer', since: now - 600_000},
          {sessionId: 'fixture-working', targetId: ALPHA.id, agent: 'codex', state: 'working', since: now - 60_000},
          {sessionId: 'fixture-wait-new', targetId: BETA.id, agent: 'codex', state: 'needs-answer', since: now - 120_000},
        ];
        const {page, context, sent, errors, popups} = await openApp(browser, {...size, activity});
        try {
          const dot = row(page, ALPHA).getByTestId('sidebar-project-activity');
          await dot.waitFor({timeout: 15_000}); // placed once the target inventory names the rwt_ worktree
          assert.equal(await dot.getAttribute('data-tone'), 'needs-answer');
          assert.equal(await dot.getAttribute('data-session-id'), 'fixture-wait-old');
          // An unregistered worktree's label is already 「alpha-app · az/…」: the dot names the project once.
          const dotLabel = await dot.getAttribute('aria-label');
          assert.ok(dotLabel.includes(`Claude Code · ${LINKED.branch} · 응답 필요`) && !dotLabel.includes(`${ALPHA.name} · ${LINKED.branch}`), dotLabel);
          assert.ok(sent.targets <= 2, `inventory read ${sent.targets} times`);
          const ops = operationCounter(page);
          await ops.click(dot, 'sidebar dot');
          await until(() => popups.length === 1, 'the dot opens the Workroom window');
          assert.match(popups[0].url(), /fixture-wait-old/);
          assert.equal(ops.count, 1);
          // ⌘J: the next waiting session in the same window (focused, not a second window).
          const jump = page.getByTestId('workroom-attention-jump');
          assert.match(await jump.textContent(), /응답 필요 2/);
          // Named by what it shows (label in name), with ⌘J named on this Mac where it is bound.
          assert.equal(await page.getByRole('button', {name: '응답 필요 2', exact: true}).count(), 1, 'the button is not named 「응답 필요 2」');
          assert.equal(await jump.getAttribute('aria-keyshortcuts'), 'Meta+J');
          assert.equal(await jump.locator('kbd').count(), 1);
          await page.bringToFront();
          const listBefore = sent.list;
          await ops.press('Meta+j', '⌘J');
          await until(() => sent.list > listBefore, '⌘J checks the session list');
          await page.waitForTimeout(400);
          assert.equal(popups.length, 1, '⌘J reuses the open window');
          const selects = () => popups[0].evaluate(() => window.__m4Selects);
          await until(async () => (await selects()).length === 1, '⌘J selects a session in the open window');
          assert.deepEqual(await selects(), ['fixture-wait-new'], '⌘J moves on to the next waiting session');
          const listMid = sent.list;
          await ops.click(jump, '응답 필요 N');
          await until(() => sent.list > listMid, 'the button checks the session list');
          await page.waitForTimeout(400);
          assert.equal(popups.length, 1, 'the button reuses the open window');
          await until(async () => (await selects()).length === 2, 'the button selects a session');
          assert.deepEqual(await selects(), ['fixture-wait-new', 'fixture-wait-old'], 'round robin, longest wait first');
          // The detail line: select alpha, one press on a chip.
          await row(page, ALPHA).locator('.workspace-project-row-name').click();
          const chips = page.getByTestId('project-activity-chip');
          await chips.first().waitFor();
          assert.deepEqual(await chips.evaluateAll(items => items.map(item => item.dataset.sessionId)), ['fixture-wait-old', 'fixture-working']);
          const listChip = sent.list;
          await chips.nth(1).click();
          await until(() => sent.list > listChip, 'the chip checks the session list');
          await page.waitForTimeout(400);
          assert.equal(popups.length, 1, 'the chip reuses the open window');
          await until(async () => (await selects()).length === 3, 'the chip selects its session');
          assert.equal((await selects())[2], 'fixture-working');
          assert.equal(sent.start.length, 0, 'opening a session never starts one');
          assert.ok(await noHorizontalScroll(page), 'no horizontal page scroll');
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
    }

    await check(`⑦ ${engine}: past four sessions, 「외 N」 shows the rest from the keyboard`, async () => {
      const now = Date.now();
      const activity = Array.from({length: 6}, (_, i) => ({sessionId: `fixture-many-${i + 1}`, targetId: ALPHA.id, agent: i % 2 ? 'claude' : 'codex', state: i ? 'working' : 'needs-answer', since: now - (i + 1) * 60_000}));
      const {page, context, errors} = await openApp(browser, {width: 1440, height: 900, activity});
      try {
        await row(page, ALPHA).getByTestId('sidebar-project-activity').waitFor({timeout: 15_000});
        await row(page, ALPHA).locator('.workspace-project-row-name').click();
        const chips = page.getByTestId('project-activity-chip'), more = page.getByTestId('project-activity-more');
        await until(async () => (await chips.count()) === 4, 'four chips');
        assert.equal((await more.textContent()).trim(), '외 2');
        assert.equal(await page.getByRole('button', {name: '외 2 · 나머지 작업 세션 보기', exact: true}).count(), 1);
        await more.focus();
        await page.keyboard.press('Enter');
        await until(async () => (await chips.count()) === 6, 'Enter on 「외 2」 did not show the rest');
        assert.equal(await more.count(), 0);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-session-id')), await chips.nth(4).getAttribute('data-session-id'), 'the first revealed chip takes the focus');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    await check(`⑦ ${engine}: in a Windows window 「응답 필요 N」 names no ⌘J`, async () => {
      const now = Date.now();
      const {page, context, errors} = await openApp(browser, {width: 1440, height: 900, platform: 'Win32',
        activity: [{sessionId: 'fixture-wait-beta', targetId: BETA.id, agent: 'codex', state: 'needs-answer', since: now - 60_000}]});
      try {
        const jump = page.getByTestId('workroom-attention-jump');
        await jump.waitFor({timeout: 15_000});
        assert.equal((await jump.textContent()).trim(), '응답 필요 1');
        assert.equal(await jump.locator('kbd').count(), 0);
        assert.equal(await jump.getAttribute('aria-keyshortcuts'), null);
        assert.doesNotMatch(await jump.getAttribute('title'), /⌘J/);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    await check(`⑦ ${engine}: an ended session opens nothing`, async () => {
      const now = Date.now();
      const {page, context, sent, popups} = await openApp(browser, {width: 1440, height: 900,
        activity: [{sessionId: 'fixture-wait-beta', targetId: BETA.id, agent: 'codex', state: 'needs-answer', since: now - 60_000}]});
      try {
        await page.route('**/api/agent-runtime/terminals', route => {
          const body = route.request().postDataJSON() ?? {};
          return body.operation === 'list' ? route.fulfill({json: {sessions: []}}) : route.fallback();
        });
        const dot = row(page, BETA).getByTestId('sidebar-project-activity');
        await dot.waitFor({timeout: 15_000});
        await dot.click();
        await page.getByText('그 작업 세션은 이미 끝났거나', {exact: false}).waitFor();
        assert.equal(popups.length, 0);
        assert.equal(sent.start.length, 0);
      } finally { await context.close(); }
    });
  } finally { await browser.close(); }
}

try {
  for (const engine of engines) await run(engine);
} finally { server.stop(true); }
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('project-workroom-start: all passed');
