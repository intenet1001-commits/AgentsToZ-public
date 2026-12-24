/**
 * The Workroom's diff review and git flow (mission 9, 2026-12-01), in the real App on our own Vite dev server
 * (ports 9810-9819 by default; WORKROOM_GIT_PORT_FROM picks another 10-port range). Never 3001.
 *
 *  - turn → file: 「⋯」 → 턴 기록 → the turn's file count → a file name opens that file's diff for the turn (against the
 *    turn's start commit); a 6,000-row diff keeps only the rows on screen in the DOM and scrolls to its end; another file
 *    of the turn opens beside it; Escape closes the dialog and leaves the timeline open.
 *  - 「변경 사항」: the session folder against HEAD with stage / unstage, the base-branch tab with its picker (asked with
 *    the chosen base), commit with a message, push only after the confirmation (the request carries it), a pull whose
 *    answer is lost is shown as unknown and NOT re-sent — 「결과 확인」 asks that requestId's receipt once (action `receipt`,
 *    no action body), never the pull again.
 *  - a rebase in progress disables every action and says why.
 *
 * Isolated: synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no sidecar, no git, no CLI.
 * Screenshots: WORKROOM_GIT_EVIDENCE_DIR (default: a temp folder, printed).
 *   bun tests/workroom-git-review.e2e.mjs
 */
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {S, P, SESSIONS, POPOUT} from './fixtures/workroom-rail-fixture.mjs';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';

const root = resolve(import.meta.dirname, '..');
const scratch = await mkdtemp(join(tmpdir(), 'agentstoz-git-review-'));
const evidence = process.env.WORKROOM_GIT_EVIDENCE_DIR || join(scratch, 'evidence');
await mkdir(evidence, {recursive: true});
for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
process.env.VITE_SUPABASE_URL = 'https://workspace-fixture.supabase.co'; process.env.VITE_SUPABASE_ANON_KEY = 'fixture-anon-key';

let vite, browser, failed = 0;
const check = async (name, run) => {
  try { await run(); console.log(`ok  ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n     ${error instanceof Error ? error.stack : error}`); }
};

const NOW = Date.now();
const minutes = m => NOW - m * 60e3;
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const BASE = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c';
const LOG = {[S.a]: {updatedAt: NOW, events: [[1, minutes(31), 1, 1, null, -1], [3, minutes(28.5), 1, 1, null, -1]], requests: [[minutes(31) - 400, '로그인 오류 문구를 고쳐 줘']]}};
const TURN_LIST = [
  {path: 'src/auth/LoginForm.tsx', added: 9, deleted: 4},
  {path: 'src/auth/loginMessages.ts', added: 6000, deleted: 0},
  {path: 'tests/login-messages.test.ts', added: 3, deleted: 0, note: 'new'},
];
const TURN_CHANGES = [{startedAt: minutes(31), at: minutes(28.5), files: 3, added: 6012, deleted: 4, exactLines: true, committed: false, list: TURN_LIST}];
const SHORT_ROWS = [
  {t: 'h', s: '@@ -10,7 +10,12 @@ export function LoginForm() {'},
  {t: 'c', o: 10, n: 10, s: '  const [error, setError] = useState<string | null>(null);'},
  {t: 'd', o: 11, s: "  const message = '로그인 실패';"},
  {t: 'a', n: 11, s: "  const message = error ? loginMessage(error) : '';"},
  {t: 'a', n: 12, s: '  // 서버가 준 코드로 사람이 읽을 문구를 고른다'},
  {t: 'c', o: 12, n: 13, s: '  return <form onSubmit={submit}>'},
];
const LONG_ROWS = [{t: 'h', s: '@@ -0,0 +1,6000 @@'}, ...Array.from({length: 6000}, (_, i) => ({t: 'a', n: i + 1, s: `export const MESSAGE_${i} = "문구 ${i}"; // ${i}`}))];
let STATUS_FILES = [
  {path: 'src/auth/LoginForm.tsx', staged: '.', unstaged: 'M', added: 9, deleted: 4},
  {path: 'src/auth/loginMessages.ts', staged: 'M', unstaged: '.', added: 40, deleted: 2},
  {path: 'tests/login-messages.test.ts', staged: '?', unstaged: '?', added: 3, deleted: 0},
];
const status = (base, operation = null) => ({branch: 'fix/login-copy', head: HEAD, upstream: 'origin/fix/login-copy', ahead: 2, behind: 0, hasOrigin: true, operation, conflicted: 0,
  files: STATUS_FILES, total: STATUS_FILES.length, bases: ['origin/main', 'main', 'fix/login-copy', 'origin/release'], defaultBase: 'origin/main',
  base: {ref: base ?? 'origin/main', mergeBase: BASE, total: base === 'origin/release' ? 1 : 4, added: base === 'origin/release' ? 5 : 72, deleted: 6,
    files: base === 'origin/release' ? [{path: 'CHANGELOG.md', added: 5, deleted: 0}] : [{path: 'src/auth/LoginForm.tsx', added: 20, deleted: 4}, {path: 'src/auth/loginMessages.ts', added: 46, deleted: 2},
      {path: 'src/auth/session.ts', added: 3, deleted: 0}, {path: 'tests/login-messages.test.ts', added: 3, deleted: 0, untracked: true}]}});

/** Every gitReview body the window sent, in order. */
const sentGit = [];
let rebaseInProgress = false;
let dropPull = true;
const receipt = (body, outcome, output, extra = {}) => ({gitReview: {action: body.action, receipt: {requestId: body.requestId, action: body.action, outcome, actor: 'person', at: Date.now(), output, ...extra}}});

async function open(width, height, path) {
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1});
  await context.addInitScript(log => {
    try {
      localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
      localStorage.setItem('agentstoz-appearance-theme', 'dark');
      localStorage.setItem('agentstoz-workroom-turn-log', JSON.stringify(log));
    } catch {}
  }, LOG);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), u = new URL(request.url());
    if (u.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const json = body => route.fulfill({status: 200, json: body});
    if (u.pathname === '/api/agent-runtime/terminals') {
      const body = request.postDataJSON() ?? {};
      if (body.operation === 'gitReview') {
        sentGit.push(body);
        switch (body.action) {
          case 'turnDiff': {
            const file = TURN_LIST.find(item => item.path === body.path);
            const rows = body.path === 'src/auth/loginMessages.ts' ? LONG_ROWS : SHORT_ROWS;
            return json({gitReview: {action: 'turnDiff', diff: {path: body.path, kind: 'text', added: file.added, deleted: file.deleted, rows, against: `턴 시작 커밋 ${BASE.slice(0, 7)}`,
              ...(file.note === 'new' ? {untracked: true} : {}), ...(body.path === 'src/auth/LoginForm.tsx' ? {drifted: true} : {})}}});
          }
          case 'status': return json({gitReview: {action: 'status', status: status(body.base, rebaseInProgress ? 'rebase' : null)}});
          case 'diff': return json({gitReview: {action: 'diff', diff: {path: body.path, kind: 'text', added: 1, deleted: 1, rows: SHORT_ROWS,
            against: body.side === 'base' ? `${body.base}과의 공통 조상 ${BASE.slice(0, 7)}` : `HEAD ${HEAD.slice(0, 7)}`}}});
          case 'stage':
            STATUS_FILES = STATUS_FILES.map(file => file.path === body.path ? {...file, staged: file.staged === '?' ? 'A' : 'M', unstaged: '.'} : file);
            return json(receipt(body, 'done', '', {head: HEAD}));
          case 'unstage': return json(receipt(body, 'done', '', {head: HEAD}));
          case 'commit': STATUS_FILES = STATUS_FILES.filter(file => file.unstaged !== '.'); return json(receipt(body, 'done', '[fix/login-copy 9f8e7d6] 로그인 오류 문구', {head: HEAD}));
          case 'push': return json(receipt(body, 'done', 'To github.com:fixture/app.git'));
          case 'pull':
            if (dropPull) return route.abort('failed');
            return json(receipt(body, 'done', 'Already up to date.', {head: HEAD}));
          case 'receipt': {
            const ran = sentGit.find(item => item.requestId === body.requestId && item.action === body.of);
            if (!ran) return json({gitReview: {action: 'receipt', receipt: {requestId: body.requestId, action: body.of, outcome: 'unknown', refusal: 'no-receipt', actor: 'person', at: Date.now(), output: ''}}});
            return json({gitReview: {action: 'receipt', receipt: {requestId: body.requestId, action: body.of, outcome: 'done', actor: 'person', at: Date.now(), output: 'Already up to date.', head: HEAD}}});
          }
        }
        return route.fulfill({status: 400, json: {error: 'unknown git action'}});
      }
      if (body.operation === 'activity') {
        if (body.after) await new Promise(r => setTimeout(r, 1500));
        return json({activity: {bootId: '00000000-0000-4000-8000-000000000001', cursor: 1, reset: !body.after, events: [], sessions: [
          {sessionId: S.a, targetId: P.app, agent: 'claude', state: 'turn-finished', since: minutes(28.5), turn: 1, source: 'transcript', exact: true, lastOutputAt: minutes(28.5)},
        ]}});
      }
      if (body.operation === 'seen') return json({ok: true});
      if (body.operation === 'turnChanges') return json({turnChanges: {sessionId: body.sessionId, turns: body.sessionId === S.a ? TURN_CHANGES : []}});
      if (body.operation === 'list') return json({sessions: SESSIONS});
      if (body.operation === 'accounts') return json({accounts: {agent: body.agent, selectedAccountId: 'host-default', items: [{id: 'host-default', agent: body.agent, label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'}]}});
      if (body.operation === 'workspace') return json({kind: 'workspace', action: body.workspace.action, workroom: {sessionId: body.workspace.sessionId, initialized: true, lastSavedAt: null, context: null, save: {requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: ''}}});
      const current = SESSIONS.find(s => s.id === body.sessionId);
      if (!current) return route.fulfill({status: 404, json: {error: 'unknown session'}});
      if (body.operation === 'read') return json({session: current, chunks: body.after ? [] : [{seq: 1, text: '> 로그인 오류 문구를 고쳐 줘\r\n\r\n● 완료했습니다.\r\n'}], nextCursor: 1, truncated: false, hasMore: false});
      return route.fulfill({status: 500, json: {error: 'The harness never changes a session'}});
    }
    if (u.pathname === '/api/agent-runtime/terminals/history') return json({protocolVersion: 'workroom-history-v1', storeInstanceId: 'git-review-history-001', records: [], nextBefore: null, restart: null});
    const values = {
      '/api/ports': [{id: P.app, name: 'AgentsToZ_byCS', folderPath: '/fixture/product/AgentsToZ_byCS', role: 'dev'}, {id: P.shadow, name: 'ShadowLoop', folderPath: '/fixture/product/ShadowLoop'}, {id: P.ops, name: 'AgentsToZ-OPS', folderPath: '/fixture/product/AgentsToZ-OPS', role: 'ops'}, {id: P.song, name: 'song-app', folderPath: '/fixture/product/song-app'}],
      '/api/portal': {}, '/api/workspace-roots': [{id: 'root1', name: 'product', path: '/fixture/product'}],
      '/api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
      '/api/portal/safety-lease/release': {released: true}, '/api/health': {status: 'ok'}, '/api/onboarding/status': {stage: 'complete'},
      '/api/last-visits': {}, '/api/last-git-activity': {}, '/api/check-ports-batch': {success: true, results: []}, '/api/voc/access': {blocked: false}, '/api/voc': {items: []},
      '/api/browser-profiles': {profiles: []}, '/api/orca-worktrees': {success: true, worktrees: []}, '/api/list-git-worktrees': {success: true, worktrees: []},
      '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null}, '/api/cleanup-stale-worktrees': {success: true, removed: []}, '/api/client-errors': {ok: true, items: []},
      '/api/agent-runtime/targets': {protocolVersion: 'agentstoz-tasks-v2', complete: true, targets: [P.app, P.shadow, P.ops, P.song].map((id, i) => ({targetId: id, label: ['AgentsToZ_byCS', 'ShadowLoop', 'AgentsToZ-OPS', 'song-app'][i], projectTargetId: id, scope: 'main', branch: 'main', locked: false, worktreeCapable: true}))},
      '/api/agent-runtime/terminals/access': {connections: []}, '/api/agent-runtime/terminals/memory': {jobs: []},
      '/api/agent-dialogue/control': {success: true, inside: false, deviceId: 'fixture-device', devices: [], unread: 0, lastMessageAt: null},
      '/api/agent-runtime/voice-settings': {supported: true, configured: false, model: 'fixture', checkedAt: null, checkedModel: null},
      '/api/agent-runtime/hermes-variants': {checked: false, sessions: [], items: []}, '/api/agent-runtime/workroom-teams': {teams: []},
      '/api/agent-runtime/workroom-schedules': {success: true, enabled: false, snapshot: null, problem: '', schedules: [], runs: []}, '/api/ai-usage/codex': {rateLimits: null},
    };
    if (Object.hasOwn(values, u.pathname)) return json(values[u.pathname]);
    return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
  });
  await page.goto(`${origin}${path}`);
  return {page, context, errors};
}

const until = async (probe, message, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(message); await new Promise(r => setTimeout(r, 100)); }
};
const gitSent = action => sentGit.filter(body => body.action === action);

async function openTimeline(page) {
  await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
  await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
  await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
  await page.getByRole('menuitem', {name: '턴 기록'}).click();
  const drawer = page.getByTestId('workroom-turns');
  await drawer.waitFor();
  return drawer;
}

let origin = '';
try {
  const firstPort = Number(process.env.WORKROOM_GIT_PORT_FROM) || 9810;
  for (let port = firstPort; port <= firstPort + 9 && !vite; port++) {
    try {
      const server = await createServer({configFile: join(root, 'vite.config.ts'), root, envDir: scratch, cacheDir: join(scratch, 'node_modules/.vite'), logLevel: 'warn',
        server: {host: '127.0.0.1', port, strictPort: true, fs: {allow: [root, realpathSync(join(root, 'node_modules')), scratch]}, watch: {ignored: ['**/.agentstoz/**', '**/.claude/**']}}});
      await server.listen(); vite = server; origin = `http://127.0.0.1:${port}`;
    } catch (error) { if (!String(error).includes('in use')) throw error; }
  }
  assert.ok(vite, `No free port in ${firstPort}-${firstPort + 9}`);
  console.log(`vite: ${origin}`);
  browser = await chromium.launch({headless: true});

  await check('a turn\'s file opens its diff for the turn; a long diff is virtualized; Escape closes only the dialog', async () => {
    const {page, context, errors} = await open(1280, 800, POPOUT);
    try {
      const drawer = await openTimeline(page);
      const chip = drawer.getByTestId('workroom-turn-files');
      await until(async () => (await chip.count()) === 1, 'The finished turn shows no file count');
      await chip.click();
      const opens = drawer.getByTestId('workroom-turn-file-open');
      await until(async () => (await opens.count()) === 3, 'The turn\'s files are not clickable');
      await opens.nth(0).click();
      const dialog = page.getByTestId('workroom-git-dialog');
      await dialog.waitFor();
      assert.match(await dialog.getByRole('heading').innerText(), /턴 1의 변경 내용/);
      const diff = dialog.getByTestId('workroom-diff');
      await diff.waitFor();
      assert.match(await diff.innerText(), /기준: 턴 시작 커밋 0f1e2d3/);
      assert.match(await diff.innerText(), /턴이 끝난 뒤 이 파일이 다시 바뀌었습니다/);
      assert.deepEqual(await diff.locator('.workroom-diff-row').evaluateAll(rows => rows.map(row => row.getAttribute('data-row-kind'))), ['h', 'c', 'd', 'a', 'a', 'c']);
      assert.ok(await diff.locator('.workroom-diff-tok--kw').count() > 0, 'No keyword highlighted');
      assert.ok(await diff.locator('.workroom-diff-tok--com').count() > 0, 'No comment highlighted');
      assert.deepEqual(gitSent('turnDiff').at(-1), {operation: 'gitReview', action: 'turnDiff', sessionId: S.a, startedAt: TURN_CHANGES[0].startedAt, path: 'src/auth/LoginForm.tsx'});
      await page.screenshot({path: join(evidence, 'git-turn-diff-1280x800.png')});
      // Another file of the same turn, from the list beside the diff: 6,001 rows, only those on screen in the DOM.
      await dialog.getByTestId('workroom-git-turn-file').nth(1).click();
      const scroll = dialog.getByTestId('workroom-diff-scroll');
      await until(async () => (await scroll.locator('.workroom-diff-rows').getAttribute('data-rows')) === '6001', 'The long diff did not load');
      const drawn = await scroll.locator('.workroom-diff-row').count();
      assert.ok(drawn > 20 && drawn < 150, `${drawn} rows in the DOM for 6,001`);
      await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
      await until(async () => (await scroll.innerText()).includes('MESSAGE_5999'), 'Scrolling to the end did not draw the last row');
      assert.ok(await scroll.locator('.workroom-diff-row').count() < 150);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({path: join(evidence, 'git-turn-diff-long-1280x800.png')});
      await page.keyboard.press('Escape');
      await until(async () => (await dialog.count()) === 0, 'Escape did not close the dialog');
      assert.equal(await drawer.count(), 1, 'Escape in the dialog closed the timeline too');
      assert.equal(gitSent('stage').length + gitSent('commit').length + gitSent('push').length, 0, 'A read sent an action');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await check('변경 사항: stage, base picker, commit, push after confirmation; a lost pull answer is not re-sent', async () => {
    const {page, context, errors} = await open(1280, 800, POPOUT);
    try {
      const drawer = await openTimeline(page);
      await drawer.getByTestId('workroom-turns-changes').click();
      const dialog = page.getByTestId('workroom-git-dialog');
      await dialog.waitFor();
      await dialog.getByTestId('workroom-git-branch').waitFor();
      assert.match(await dialog.getByTestId('workroom-git-branch').innerText(), /fix\/login-copy → origin\/fix\/login-copy · 앞섬 2 · 뒤처짐 0/);
      const files = dialog.getByTestId('workroom-git-file');
      assert.equal(await files.count(), 3);
      assert.equal(await dialog.getByTestId('workroom-git-stage').count(), 2);
      assert.equal(await dialog.getByTestId('workroom-git-unstage').count(), 1);
      await files.nth(0).click();
      await dialog.getByTestId('workroom-diff').waitFor();
      assert.deepEqual(gitSent('diff').at(-1), {operation: 'gitReview', action: 'diff', sessionId: S.a, path: 'src/auth/LoginForm.tsx', side: 'head'});
      await page.screenshot({path: join(evidence, 'git-changes-head-1280x800.png')});
      // Stage one file: one request, with a fresh id; the list is read again.
      const statusAsks = gitSent('status').length;
      await dialog.getByTestId('workroom-git-stage').first().click();
      await until(async () => gitSent('stage').length === 1 && gitSent('status').length > statusAsks, 'Stage was not sent or the list not refreshed');
      assert.match(gitSent('stage')[0].requestId, /^wg[A-Za-z0-9]{8,}$/);
      assert.equal(gitSent('stage')[0].path, 'src/auth/LoginForm.tsx');
      await until(async () => (await dialog.getByTestId('workroom-git-log').innerText()).includes('스테이지 완료'), 'No receipt line');
      // The base tab and its picker.
      await dialog.getByTestId('workroom-git-tab-base').click();
      const picker = dialog.getByTestId('workroom-git-base');
      await picker.waitFor();
      assert.equal(await picker.inputValue(), 'origin/main');
      assert.equal(await dialog.getByTestId('workroom-git-base-file').count(), 4);
      await picker.selectOption('origin/release');
      await until(async () => gitSent('status').at(-1)?.base === 'origin/release', 'The status was not asked with the chosen base');
      await until(async () => (await dialog.getByTestId('workroom-git-base-file').count()) === 1, 'The base list did not change');
      await dialog.getByTestId('workroom-git-base-file').first().click();
      await until(async () => gitSent('diff').at(-1)?.side === 'base', 'The base diff was not asked');
      assert.equal(gitSent('diff').at(-1).base, 'origin/release');
      await dialog.getByTestId('workroom-diff').waitFor();
      await page.screenshot({path: join(evidence, 'git-changes-base-1280x800.png')});
      // Commit: disabled until a message is written.
      const commit = dialog.getByTestId('workroom-git-commit');
      assert.equal(await commit.isDisabled(), true);
      await dialog.getByTestId('workroom-git-message').fill('로그인 오류 문구를 서버 코드별로 바꿈');
      await commit.click();
      await until(async () => gitSent('commit').length === 1, 'Commit was not sent');
      assert.equal(gitSent('commit')[0].message, '로그인 오류 문구를 서버 코드별로 바꿈');
      await until(async () => (await dialog.getByTestId('workroom-git-message').inputValue()) === '', 'The message was not cleared after the commit');
      // Push: the first click only asks; the request goes after the confirmation, carrying it.
      await dialog.getByTestId('workroom-git-push').click();
      await dialog.getByTestId('workroom-git-push-confirm').waitFor();
      assert.match(await dialog.getByTestId('workroom-git-push-confirm').innerText(), /강제 푸시는 하지 않습니다/);
      assert.equal(gitSent('push').length, 0, 'Push went before the confirmation');
      await page.screenshot({path: join(evidence, 'git-push-confirm-1280x800.png')});
      await dialog.getByTestId('workroom-git-push-confirm-no').click();
      assert.equal(gitSent('push').length, 0);
      await dialog.getByTestId('workroom-git-push').click();
      await dialog.getByTestId('workroom-git-push-confirm-yes').click();
      await until(async () => gitSent('push').length === 1, 'Push was not sent');
      assert.equal(gitSent('push')[0].confirmed, true);
      // Pull whose answer is lost: unknown, not re-sent; 「결과 확인」 asks once with the same id.
      await dialog.getByTestId('workroom-git-pull').click();
      await dialog.getByTestId('workroom-git-unknown').waitFor();
      await new Promise(r => setTimeout(r, 2500));
      assert.equal(gitSent('pull').length, 1, 'A lost pull was re-sent by itself');
      await page.screenshot({path: join(evidence, 'git-pull-unknown-1280x800.png')});
      dropPull = false;
      await dialog.getByTestId('workroom-git-check').click();
      await until(async () => gitSent('receipt').length === 1, 'The result was not asked');
      assert.equal(gitSent('pull').length, 1, '결과 확인 sent the pull again instead of reading its receipt');
      assert.deepEqual(gitSent('receipt')[0], {operation: 'gitReview', action: 'receipt', sessionId: gitSent('pull')[0].sessionId, requestId: gitSent('pull')[0].requestId, of: 'pull'},
        '결과 확인 did not ask the same id\'s receipt (or carried an action body)');
      await until(async () => (await dialog.getByTestId('workroom-git-unknown').count()) === 0, 'The unknown note stayed');
      await until(async () => (await dialog.getByTestId('workroom-git-log').innerText()).startsWith('풀 완료'), 'The receipt of the checked pull is not shown');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({path: join(evidence, 'git-changes-log-1280x800.png')});
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  // Q3 (2026-12-12, C33): a long file name squeezed the row and [스테이지] wrapped into 「스/테/이/지」. The button keeps one line;
  // the name is what gets cut.
  await check('a long file name never splits [스테이지] into a column of letters; the name is cut instead', async () => {
    const saved = STATUS_FILES;
    STATUS_FILES = [{path: 'src/features/workroom/deeply/nested/folder/WorkroomSessionDirectoryWithAVeryLongComponentName.tsx', staged: '.', unstaged: 'M', added: 120, deleted: 48},
      {path: 'tests/fixtures/another/deeply/nested/folder/workroom-session-directory-long-fixture-name.test.ts', staged: 'M', unstaged: '.', added: 7, deleted: 0}, ...saved];
    const {page, context, errors} = await open(1280, 800, POPOUT);
    try {
      const drawer = await openTimeline(page);
      await drawer.getByTestId('workroom-turns-changes').click();
      const dialog = page.getByTestId('workroom-git-dialog');
      await dialog.getByTestId('workroom-git-branch').waitFor();
      await dialog.getByTestId('workroom-git-stage').first().waitFor();
      for (const [width, height] of [[1280, 800], [720, 900]]) {
        await page.setViewportSize({width, height});
        await page.screenshot({path: join(evidence, `git-long-name-${width}x${height}.png`)});
        const buttons = await dialog.locator('.workroom-git-mini').evaluateAll(nodes => nodes.map(node => {
          const box = node.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(node);
          return {text: node.textContent, height: Math.round(box.height), lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size};
        }));
        assert.ok(buttons.length >= 3, `${width}: stage/unstage buttons ${buttons.length}`);
        // One line; the narrow layout (max-width:760px) gives every button a 36px touch height.
        for (const button of buttons) assert.ok(button.lines === 1 && button.height <= 40, `${width}: [${button.text}] wraps: ${JSON.stringify(button)}`);
        // The name folds in the middle (WorkroomPathText): one of its parts is narrower than its text.
        const cut = await dialog.getByTestId('workroom-git-file').first().locator('.workroom-git-file-path .workroom-path > span')
          .evaluateAll(nodes => nodes.some(node => node.scrollWidth > node.clientWidth));
        assert.ok(cut, `${width}: the long name is cut, not the button`);
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); STATUS_FILES = saved; }
  });

  await check('a rebase in progress disables every action and says why; narrow window stacks', async () => {
    rebaseInProgress = true;
    const {page, context} = await open(1280, 800, POPOUT);
    try {
      const drawer = await openTimeline(page);
      // A narrow window: the dialog stacks its list above the diff.
      await page.setViewportSize({width: 720, height: 900});
      await drawer.getByTestId('workroom-turns-changes').click();
      const dialog = page.getByTestId('workroom-git-dialog');
      await dialog.getByTestId('workroom-git-blocked').waitFor();
      assert.match(await dialog.getByTestId('workroom-git-blocked').innerText(), /리베이스/);
      for (const id of ['workroom-git-pull', 'workroom-git-push']) assert.equal(await dialog.getByTestId(id).isDisabled(), true, id);
      for (const button of await dialog.getByTestId('workroom-git-stage').all()) assert.equal(await button.isDisabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({path: join(evidence, 'git-rebase-blocked-720x900.png')});
    } finally { await context.close(); rebaseInProgress = false; }
  });
} finally {
  await browser?.close();
  await vite?.close();
  // The Vite cache this run made goes; the screenshots stay (printed below). With an evidence folder elsewhere, nothing of the run is left.
  await rm(process.env.WORKROOM_GIT_EVIDENCE_DIR ? scratch : join(scratch, 'node_modules'), {recursive: true, force: true});
}
console.log(`evidence: ${evidence}`);
if (failed) { console.error(`${failed} failed`); process.exit(1); }
