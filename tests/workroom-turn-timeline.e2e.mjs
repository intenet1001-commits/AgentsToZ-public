/**
 * The desktop Workroom's turn timeline (mission 6, 2026-12-01), in the real App on a Vite dev server (port 9500-9519).
 *
 *  - pop-out rail at 1280×800: 「⋯」 → 턴 기록 opens the drawer over the terminal; the rows show the request, time,
 *    duration and outcome this Mac recorded (seeded turn log + the live activity snapshot); ↑/↓/Home/End move,
 *    Enter jumps — to the request on screen (selected), or says it is not on screen; Escape closes.
 *  - ⌘K finder: 「턴 기록 보기」 is one of the session's actions.
 *  - 저장된 대화 in the main app's session directory: 「턴 보기」 shows a past conversation's turns inline, and a row of a
 *    session whose output is still on this Mac opens it and jumps there.
 *
 *  - files changed (mission 8): the turn whose end this window sees is asked for once (`turnChanges`, counted — no polling),
 *    its row shows «파일 3개 · +12 −4 이상», and a click lists the files the host answered.
 *
 * Isolated: synthetic APIs from tests/fixtures/workroom-rail-fixture.mjs plus a 저장된 대화 list; no 3001, no CLI.
 * Screenshots: WORKROOM_TURNS_EVIDENCE_DIR (default: a temp folder, printed).
 *   bun tests/workroom-turn-timeline.e2e.mjs      (WORKROOM_TURNS_PORT_FROM=9720 picks another 20-port range)
 */
import assert from 'node:assert/strict';
import {mkdtemp, mkdir} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {S, P, SESSIONS, POPOUT, fixtureWorkspaceAnswer} from './fixtures/workroom-rail-fixture.mjs';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';

const root = resolve(import.meta.dirname, '..');
const scratch = await mkdtemp(join(tmpdir(), 'agentstoz-turns-'));
const evidence = process.env.WORKROOM_TURNS_EVIDENCE_DIR || join(scratch, 'evidence');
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
const ON_SCREEN = '워크룸 레이아웃을 정리하고 세션 상태를 사이드바에 보여 줘';
/** State indexes follow WORKROOM_ACTIVITY_STATE_NAMES (1 working · 3 turn-finished · 5 exited). What this Mac recorded for session alpha: a finished turn whose request scrolled away, then the request on screen
 *  (still open — the activity snapshot says it waits for an answer), and a crashed earlier session's turn for echo. */
const LOG = {
  [S.a]: {updatedAt: NOW, events: [[1, minutes(31), 1, 1, null, -1], [3, minutes(28.5), 1, 1, null, -1], [1, minutes(6), 2, 1, null, -1]],
    requests: [[minutes(31) - 400, '로그인 오류 문구를 고쳐 줘'], [minutes(6) - 300, ON_SCREEN]]},
  [S.e]: {updatedAt: NOW, events: [[1, minutes(80), 1, 1, null, -1], [3, minutes(77), 1, 1, null, -1], [1, minutes(70), 2, 1, null, -1], [5, minutes(69), 2, 1, 1, 0]],
    requests: [[minutes(80) - 200, ON_SCREEN], [minutes(70) - 200, '배포 스크립트를 고쳐 줘']]},
};
/** What the host counted for alpha's first turn (src/workroomTurnChanges.ts): keyed by the turn's start. */
const TURN_CHANGES = [{startedAt: minutes(31), at: minutes(28.5), files: 3, added: 12, deleted: 4, exactLines: false, committed: false, list: [
  {path: 'src/auth/LoginForm.tsx', added: 9, deleted: 4},
  {path: 'src/auth/loginMessages.ts', added: null, deleted: null, note: 'carried'},
  {path: 'tests/login-messages.test.ts', added: 3, deleted: 0, note: 'new'},
]}];
let turnChangeAsks = 0;
const SCREEN = ['~/product/AgentsToZ_byCS · main', '', `> ${ON_SCREEN}`, '', '● Read src/AiTerminalPanel.tsx', ...Array.from({length: 60}, (_, i) => `  출력 ${i + 1}`), '? 이 변경을 적용할까요?', ''].join('\r\n') + '\r\n';
const HISTORY_RECORD = {id: 'logical-conversation-echo-01', targetId: P.song, agent: 'codex', accountId: 'host-default', accountLabel: '현재 CLI 계정', title: '배포 스크립트 정리',
  createdAt: new Date(minutes(81)).toISOString(), updatedAt: new Date(minutes(69)).toISOString(), revision: 3, archived: false, state: 'ended', sessionId: S.e, binding: 'verified'};
/** M5 review R6: a saved conversation whose session is gone, so the rail lists it under 「지난 대화」. */
const PAST_RECORD = {...HISTORY_RECORD, id: 'logical-conversation-past-02', targetId: P.shadow, agent: 'claude', title: '지난 블로그 정리', sessionId: 'fixture-session-gone-02',
  createdAt: new Date(minutes(260)).toISOString(), updatedAt: new Date(minutes(200)).toISOString(), state: 'detached'};
const PAST_TURNS = {kind: 'turns', conversationId: PAST_RECORD.id, revision: 3, answers: true, nextBefore: null, segments: [{startedAt: minutes(260), endedAt: minutes(200), source: 'recorded', missing: null, earlier: 0,
  turns: [{index: 1, request: '목록 정렬 기준 바꾸기', startedAt: minutes(255), endedAt: minutes(254), endExact: true, outcome: 'finished', files: null, answer: '작성일 순으로 바꿨습니다.', answerTruncated: false}]}]};

/** Desk review 3921 ⑥b: session charlie is a reopen — the journal holds it as the live segment of a conversation whose first
 *  session (before the app restarted) took three turns, then one reopen that never got a request. */
const C_STARTED = Date.parse(SESSIONS.find(s => s.id === S.c).createdAt);
// The window keeps 14 days of turns (WORKROOM_TURN_LOG_MAX_AGE_MS), so the live turns sit near now; the segment keeps its start.
const MCP_STARTED = minutes(20);
const REOPENED_RECORD = {...HISTORY_RECORD, id: 'logical-conversation-reopen-3', targetId: P.shadow, agent: 'claude', title: '', sessionId: S.c, state: 'running',
  createdAt: new Date(C_STARTED - 3600e3).toISOString(), updatedAt: new Date(C_STARTED).toISOString()};
const EARLIER_TURN = (index, request, at, files) => ({index, request, startedAt: at, endedAt: at + 90e3, endExact: true, outcome: 'finished', files, answer: null, answerTruncated: false});
const REOPENED_TURNS = {kind: 'turns', conversationId: REOPENED_RECORD.id, revision: 4, answers: true, nextBefore: null, segments: [
  {startedAt: C_STARTED - 3600e3, endedAt: C_STARTED - 600e3, source: 'recorded', missing: null, earlier: 0, turns: [
    EARLIER_TURN(1, '테스트 픽스처에 파일 하나 추가', C_STARTED - 3500e3, 1), EARLIER_TURN(2, '그 파일의 문구를 고쳐 줘', C_STARTED - 3300e3, 2), EARLIER_TURN(3, '세 번째 변경을 커밋 전까지', C_STARTED - 3000e3, 3)]},
  {startedAt: C_STARTED - 300e3, endedAt: C_STARTED - 120e3, source: 'missing', missing: 'not-recorded', earlier: 0, turns: []},
  // The live segment as the Mac keeps it: one request an MCP send_workroom_instruction wrote (this window never typed it).
  {startedAt: C_STARTED, endedAt: null, source: 'recorded', missing: null, earlier: 0, turns: [EARLIER_TURN(1, 'MCP로 보낸 요청: 배너 위치 고치기', MCP_STARTED, null)]},
]};
/** Charlie's own turns as this window saw them: two turns, neither typed in this window's composer (no request lines). */
const MCP_LOG = {...LOG, [S.c]: {updatedAt: NOW, events: [[1, MCP_STARTED, 1, 1, null, -1], [3, minutes(18), 1, 1, null, -1], [1, minutes(10), 2, 1, null, -1], [3, minutes(9), 2, 1, null, -1]], requests: []}};
/** Alpha is a fresh session: its conversation has only its own (live) segment. */
const FRESH_RECORD = {...HISTORY_RECORD, id: 'logical-conversation-fresh-4', targetId: P.app, agent: 'claude', sessionId: S.a, state: 'running'};
const FRESH_TURNS = {kind: 'turns', conversationId: FRESH_RECORD.id, revision: 1, answers: true, nextBefore: null, segments: [
  {startedAt: Date.parse(SESSIONS.find(s => s.id === S.a).createdAt), endedAt: null, source: 'recorded', missing: null, earlier: 0, turns: []}]};
const historyAsks = [];

async function open(width, height, path, log = LOG) {
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 1});
  await context.addInitScript(log => {
    try {
      localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
      localStorage.setItem('agentstoz-appearance-theme', 'dark');
      localStorage.setItem('agentstoz-workroom-turn-log', JSON.stringify(log));
    } catch {}
  }, log);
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
      if (body.operation === 'activity') {
        if (body.after) await new Promise(r => setTimeout(r, 1500));
        return json({activity: {bootId: '00000000-0000-4000-8000-000000000001', cursor: 1, reset: !body.after, events: [], sessions: [
          {sessionId: S.a, targetId: P.app, agent: 'claude', state: 'needs-answer', since: minutes(4), turn: 2, source: 'screen', exact: false, lastOutputAt: minutes(4)},
        ]}});
      }
      if (body.operation === 'seen') return json({ok: true});
      if (body.operation === 'turnChanges') { turnChangeAsks++; return json({turnChanges: {sessionId: body.sessionId, turns: body.sessionId === S.a ? TURN_CHANGES : []}}); }
      if (body.operation === 'list') return json({sessions: SESSIONS});
      if (body.operation === 'accounts') return json({accounts: {agent: body.agent, selectedAccountId: 'host-default', items: [{id: 'host-default', agent: body.agent, label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'}]}});
      if (body.operation === 'workspace') { const answer = fixtureWorkspaceAnswer(body.workspace); if (answer.unexpected) errors.push(`unmodelled workspace action ${answer.unexpected}`); return route.fulfill({status: answer.status, json: answer.body}); }
      const current = SESSIONS.find(s => s.id === body.sessionId);
      if (!current) return route.fulfill({status: 404, json: {error: 'unknown session'}});
      if (body.operation === 'read') return json({session: current, chunks: body.after ? [] : [{seq: 1, text: SCREEN}], nextCursor: 1, truncated: false, hasMore: false});
      // A resize only fits the PTY to the window; the real host answers it with the session (r9: refusing it put the
      // composer's 「요청을 처리하지 못했어요」 on the pop-out).
      if (body.operation === 'resize') return json({session: current});
      return route.fulfill({status: 500, json: {error: 'The harness never changes a session'}});
    }
    if (u.pathname === '/api/agent-runtime/terminals/history' && request.method() === 'POST') {
      const body = request.postDataJSON() ?? {};
      const base = {protocolVersion: 'workroom-history-v1', storeInstanceId: 'turns-history-store-001'};
      historyAsks.push(body);
      if (body.operation === 'list') return json({...base, records: body.archived ? [] : [HISTORY_RECORD, PAST_RECORD], nextBefore: null});
      if (body.operation === 'sessions.get') return json({...base, records: [REOPENED_RECORD, FRESH_RECORD].filter(record => body.sessions.some(item => item.sessionId === record.sessionId && item.targetId === record.targetId))});
      if (body.operation === 'turns' && body.conversationId === REOPENED_RECORD.id) return json({...base, turns: REOPENED_TURNS});
      if (body.operation === 'turns' && body.conversationId === FRESH_RECORD.id) return json({...base, turns: FRESH_TURNS});
      if (body.operation === 'restart.list') return json({...base, restart: null});
      if (body.operation === 'turns' && [PAST_RECORD.id, HISTORY_RECORD.id].includes(body.conversationId)) return json({...base, turns: {...PAST_TURNS, conversationId: body.conversationId}});
      return route.fulfill({status: 500, json: {error: 'The harness never resumes'}});
    }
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
      '/api/agent-runtime/terminals/history': {protocolVersion: 'workroom-history-v1', storeInstanceId: 'turns-history-store-001', restart: null},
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
const S_A = S.a;
const focusedTurn = page => page.evaluate(() => { const el = document.activeElement; return el?.getAttribute('data-testid') === 'workroom-turn' ? [...el.closest('ol').querySelectorAll('[data-testid="workroom-turn"]')].indexOf(el) : -1; });

/** The fixture answers like the real host, so no fixture-made failure may reach the screen (r9): an invalid
 *  `workroom.status` body showed 「워크룸 저장 상태 응답 오류」, and a request the fixture refused showed the composer's
 *  「요청을 처리하지 못했어요」 — evidence screenshots then looked broken for a reason no real Mac has. */
const assertNoFixtureRefusals = async page => {
  const text = await page.locator('body').innerText();
  for (const phrase of ['워크룸 저장 상태 응답 오류', '요청을 처리하지 못했어요', '응답 형식 오류']) assert.ok(!text.includes(phrase), `The fixture made the page show 「${phrase}」`);
};

let origin = '';
try {
  // Our own port in 9500-9519 (or WORKROOM_TURNS_PORT_FROM..+9 when parallel runs share the Mac), never 3001.
  const portFrom = Number(process.env.WORKROOM_TURNS_PORT_FROM) || 9500, portTo = process.env.WORKROOM_TURNS_PORT_FROM ? portFrom + 9 : 9519;
  for (let port = portFrom; port <= portTo && !vite; port++) {
    try {
      const server = await createServer({configFile: join(root, 'vite.config.ts'), root, envDir: scratch, cacheDir: join(scratch, 'node_modules/.vite'), logLevel: 'warn',
        server: {host: '127.0.0.1', port, strictPort: true, fs: {allow: [root, realpathSync(join(root, 'node_modules')), scratch]}, watch: {ignored: ['**/.agentstoz/**', '**/.claude/**']}}});
      await server.listen(); vite = server; origin = `http://127.0.0.1:${port}`;
    } catch (error) { if (!String(error).includes('in use')) throw error; }
  }
  assert.ok(vite, `No free port in ${portFrom}-${portTo}`);
  browser = await chromium.launch({headless: true});

  await check('pop-out rail: 턴 기록 lists the recorded turns, moves by keyboard and jumps', async () => {
    const {page, context, errors} = await open(1280, 800, POPOUT);
    try {
      await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
      await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
      await until(async () => (await page.locator('.xterm-rows').first().textContent() ?? '').replace(/\s+/g, '').includes('이변경을적용'), 'The screen never drew');
      await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
      await page.getByRole('menuitem', {name: '턴 기록'}).click();
      const drawer = page.getByTestId('workroom-turns');
      await drawer.waitFor();
      const rows = drawer.getByTestId('workroom-turn');
      assert.equal(await rows.count(), 2);
      assert.deepEqual(await rows.evaluateAll(list => list.map(el => el.getAttribute('data-outcome'))), ['finished', 'needs-answer']);
      assert.match(await rows.nth(0).innerText(), /로그인 오류 문구를 고쳐 줘[\s\S]*2분 30초[\s\S]*완료/);
      assert.match(await rows.nth(1).innerText(), /워크룸 레이아웃[\s\S]*답 필요/);
      assert.doesNotMatch(await rows.nth(1).innerText(), /초/, 'An open turn shows no duration');
      // Opened from the menu: focus lands on the latest turn.
      await until(async () => (await focusedTurn(page)) === 1, 'Focus is not on the latest turn');
      // Files changed: asked once when the ended turn is seen; the open turn has no count.
      const chips = drawer.getByTestId('workroom-turn-files');
      await until(async () => (await chips.count()) === 1, 'The finished turn shows no file count');
      assert.equal((await chips.first().innerText()).replace(/\s+/g, ' ').trim(), '파일 3개 · +12 −4 이상 ▸');
      assert.equal(await chips.first().getAttribute('aria-expanded'), 'false');
      const asksBefore = turnChangeAsks;
      await new Promise(r => setTimeout(r, 2500));
      assert.equal(turnChangeAsks, asksBefore, 'The file count is asked on a turn end, never on a timer');
      // Only numbers are kept in browser storage — no path.
      const stored = await page.evaluate(() => localStorage.getItem('agentstoz-workroom-turn-log'));
      assert.ok(JSON.parse(stored)[S_A].changes.some(change => change[1] === 3 && change[2] === 12 && change[3] === 4), 'The count was not kept in the turn log');
      assert.doesNotMatch(stored, /LoginForm|loginMessages/, 'A path reached browser storage');
      await chips.first().click();
      const files = drawer.getByTestId('workroom-turns-files');
      await files.waitFor();
      assert.equal(await chips.first().getAttribute('aria-expanded'), 'true');
      const listed = (await files.getByTestId('workroom-turn-file').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
      assert.deepEqual(listed, ['src/auth/LoginForm.tsx +9 −4', 'src/auth/loginMessages.ts 턴 전부터 수정 중 · 줄 수 미상', 'tests/login-messages.test.ts +3 −0 · 새 파일']);
      assert.match(await files.innerText(), /합계는 최소값/);
      // The drawer keeps its own width: the list scrolls inside, the page does not grow sideways.
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({path: join(evidence, 'turns-rail-files-1280x800.png')});
      await chips.first().click();
      await until(async () => (await files.count()) === 0, 'The file list did not close');
      await rows.nth(1).focus();
      await page.screenshot({path: join(evidence, 'turns-rail-1280x800.png')});
      await page.keyboard.press('ArrowUp'); assert.equal(await focusedTurn(page), 0);
      await page.keyboard.press('End'); assert.equal(await focusedTurn(page), 1);
      await page.keyboard.press('Home'); assert.equal(await focusedTurn(page), 0);
      await page.keyboard.press('Enter');
      assert.match(await page.getByTestId('workroom-turns-status').innerText(), /턴 1의 요청을 화면 기록에서 찾지 못했습니다/);
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
      assert.match(await page.getByTestId('workroom-turns-status').innerText(), /턴 2의 요청 위치로 이동했습니다/);
      await until(async () => (await page.locator('.xterm-selection div').count()) > 0, 'The request was not selected on screen');
      // The selection covers the whole request in cells (a Hangul character is 2 cells), not only its first string characters.
      const covered = await page.evaluate(() => {
        const rows = document.querySelector('.xterm-rows');
        // One cell's width, from a row of one-cell characters.
        const ascii = [...rows.children].find(row => row.textContent.startsWith('~/product/'));
        const range = document.createRange(); range.selectNodeContents(ascii);
        const cell = range.getBoundingClientRect().width / ascii.textContent.length;
        // xterm draws a selection as a first-row, a middle block (zero height when there is none) and a last-row element;
        // count each one's cells times the rows it spans.
        const boxes = [...document.querySelectorAll('.xterm-selection div')].map(div => div.getBoundingClientRect()).filter(box => box.height > 0);
        const rowHeight = Math.min(...boxes.map(box => box.height));
        return Math.round(boxes.reduce((sum, box) => sum + box.width / cell * Math.round(box.height / rowHeight), 0));
      });
      const cells = [...ON_SCREEN].reduce((sum, ch) => sum + (/[ᄀ-ᇿ㄰-㆏가-힣]/.test(ch) ? 2 : 1), 0);
      assert.ok(Math.abs(covered - cells) <= 1, `The selection covers ${covered} cells; the request takes ${cells}`);
      // It scrolled back: the request row (in the scrollback at first) is now on screen.
      assert.ok((await page.locator('.xterm-rows').first().textContent()).replace(/\s+/g, '').includes('워크룸레이아웃'), 'The jump did not scroll to the request');
      await page.screenshot({path: join(evidence, 'turns-rail-jump-1280x800.png')});
      await page.keyboard.press('Escape');
      await until(async () => (await drawer.count()) === 0, 'Escape did not close the timeline');
      await assertNoFixtureRefusals(page);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await check('a reopened session (⑥b): 턴 기록 shows the earlier session\'s turns read-only, asked once per open', async () => {
    const {page, context, errors} = await open(1280, 800, `/?workroom-popout=1&session=${S.c}&target=${P.shadow}&agent=claude&bypass=0`);
    try {
      await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
      await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
      const asked = () => historyAsks.filter(body => body.operation === 'turns' && body.conversationId === REOPENED_RECORD.id).length;
      const before = asked();
      await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
      await page.getByRole('menuitem', {name: '턴 기록'}).click();
      const drawer = page.getByTestId('workroom-turns');
      await drawer.waitFor();
      const group = drawer.getByTestId('workroom-turns-earlier');
      await group.waitFor({timeout: 10_000});
      const rows = group.getByTestId('workroom-turn-earlier');
      assert.equal(await rows.count(), 3);
      assert.match(await rows.nth(0).innerText(), /테스트 픽스처에 파일 하나 추가[\s\S]*1분 30초[\s\S]*완료/);
      assert.deepEqual((await group.getByTestId('workroom-turn-earlier-files').allInnerTexts()).map(text => text.trim()), ['파일 1개', '파일 2개', '파일 3개']);
      assert.match(await group.innerText(), /다시 열기 전 세션 · 턴 3개/);
      assert.match(await group.getByTestId('workroom-turns-earlier-quiet').innerText(), /요청 기록이 없는 이전 세션 1개/);
      // The live list is this session's own: empty, and it says so without claiming nothing was ever recorded.
      assert.equal(await drawer.getByTestId('workroom-turn').count(), 0);
      assert.equal(await drawer.getByTestId('workroom-turns-empty').innerText(), '이 세션에서 보낸 요청은 아직 없습니다. 위는 다시 열기 전 세션의 기록입니다.');
      assert.doesNotMatch(await drawer.innerText(), /이 Mac에 기록된 턴이 없습니다/);
      // Read-only: a row is not a button and a click does not jump.
      assert.equal(await rows.nth(0).evaluate(el => el.tagName), 'DIV');
      await rows.nth(0).click();
      assert.equal(await drawer.getByTestId('workroom-turns-status').count(), 0);
      // One sessions.get and one turns per open; nothing on a timer.
      await page.waitForTimeout(2500);
      assert.equal(asked() - before, 1, 'one turns request per open');
      await page.screenshot({path: join(evidence, 'turns-reopened-1280x800.png')});
      await page.keyboard.press('Escape');
      await until(async () => (await drawer.count()) === 0, 'Escape did not close the timeline');
      await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
      await page.getByRole('menuitem', {name: '턴 기록'}).click();
      await drawer.getByTestId('workroom-turns-earlier').waitFor({timeout: 10_000});
      assert.equal(asked() - before, 2, 'opened again: asked again, once');
      // The record of this window's own turn log never gets the earlier rows.
      assert.doesNotMatch(await page.evaluate(() => localStorage.getItem('agentstoz-workroom-turn-log') ?? ''), /테스트 픽스처/);
      await assertNoFixtureRefusals(page);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await check('an MCP-sent turn (⑥b): the drawer shows the line the Mac kept for exactly that start, and stores nothing', async () => {
    const {page, context, errors} = await open(1280, 800, `/?workroom-popout=1&session=${S.c}&target=${P.shadow}&agent=claude&bypass=0`, MCP_LOG);
    try {
      await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
      await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
      const asked = () => historyAsks.filter(body => body.operation === 'turns' && body.conversationId === REOPENED_RECORD.id).length;
      const before = asked();
      await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
      await page.getByRole('menuitem', {name: '턴 기록'}).click();
      const drawer = page.getByTestId('workroom-turns');
      await drawer.waitFor();
      const live = drawer.getByTestId('workroom-turn');
      await until(async () => (await live.count()) === 2 && /MCP로 보낸 요청/.test(await live.nth(0).innerText()), 'The MCP-sent turn never showed the Mac\'s line');
      assert.match(await live.nth(0).innerText(), /MCP로 보낸 요청: 배너 위치 고치기/);
      // The second turn has no line on either side: it still says so — nothing is guessed from a neighbour.
      assert.match(await live.nth(1).innerText(), /요청 문구 기록 없음/);
      // The earlier session's group is unchanged (the live segment's line is never drawn as «earlier»).
      assert.equal(await drawer.getByTestId('workroom-turn-earlier').count(), 3);
      assert.doesNotMatch(await drawer.getByTestId('workroom-turns-earlier').innerText(), /MCP로 보낸 요청/);
      await page.waitForTimeout(2500);
      assert.equal(asked() - before, 1, 'one turns request per open');
      // Drawn only: this window's own record keeps no line it did not type.
      assert.doesNotMatch(await page.evaluate(() => localStorage.getItem('agentstoz-workroom-turn-log') ?? ''), /MCP로 보낸 요청/);
      await page.screenshot({path: join(evidence, 'turns-mcp-line-1280x800.png')});
      await assertNoFixtureRefusals(page);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await check('a fresh session (only its own segment) draws no earlier group', async () => {
    const {page, context, errors} = await open(1280, 800, POPOUT);
    try {
      await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
      await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
      const asked = () => historyAsks.filter(body => body.operation === 'turns' && body.conversationId === FRESH_RECORD.id).length;
      const before = asked();
      await page.getByRole('button', {name: '세션 도구 더 보기'}).click();
      await page.getByRole('menuitem', {name: '턴 기록'}).click();
      const drawer = page.getByTestId('workroom-turns');
      await drawer.waitFor();
      await until(async () => asked() > before, 'The drawer never asked the Mac for the conversation');
      await page.waitForTimeout(300);
      assert.equal(await drawer.getByTestId('workroom-turns-earlier').count(), 0);
      assert.equal(await drawer.getByTestId('workroom-turn').count(), 2);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await check('⌘K finder offers 턴 기록 보기 for the session', async () => {
    const {page, context} = await open(1280, 800, POPOUT);
    try {
      await page.getByTestId('ai-terminal-panel').waitFor({timeout: 60_000});
      await page.locator('.xterm-rows').first().waitFor({timeout: 20_000});
      await page.keyboard.press('Meta+k');
      const finder = page.locator('dialog[open]').filter({has: page.locator('input')}).first();
      await finder.waitFor();
      await page.keyboard.type('턴');
      const option = finder.getByRole('option', {name: /턴 기록 보기/});
      await option.waitFor();
      await page.screenshot({path: join(evidence, 'turns-finder-1280x800.png')});
      await option.click();
      await page.getByTestId('workroom-turns').waitFor();
    } finally { await context.close(); }
  });

  await check('저장된 대화: 턴 보기 shows a past conversation and a turn opens its kept output at that request', async () => {
    const {page, context, errors} = await open(1280, 800, '/');
    try {
      await page.evaluate(() => { window.open = () => null; });
      await page.locator('#tab-terminal').click({timeout: 60_000});
      const saved = page.getByTestId('session-directory-saved').first();
      await saved.waitFor({timeout: 30_000});
      if (!(await saved.evaluate(el => el.open))) await saved.locator('summary').click();
      const row = page.getByTestId('history-row').first();
      await row.waitFor({timeout: 20_000});
      await row.getByTestId('history-turns-toggle').click();
      const turns = row.getByTestId('history-turns');
      await turns.waitFor();
      const items = turns.getByTestId('workroom-turn');
      assert.equal(await items.count(), 2);
      assert.deepEqual(await items.evaluateAll(list => list.map(el => el.getAttribute('data-outcome'))), ['finished', 'error']);
      assert.match(await items.nth(1).innerText(), /배포 스크립트를 고쳐 줘[\s\S]*1분[\s\S]*오류/);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({path: join(evidence, 'turns-saved-1280x800.png')});
      await items.nth(0).click();
      await page.locator('dialog.workroom-session-dialog[open]').waitFor({timeout: 15_000});
      const status = page.locator('dialog.workroom-session-dialog[open]').getByTestId('workroom-turns-status');
      await status.waitFor({timeout: 15_000});
      assert.match(await status.innerText(), /턴 1의 요청 위치로 이동했습니다/);
      await page.screenshot({path: join(evidence, 'turns-saved-jump-1280x800.png')});
      await assertNoFixtureRefusals(page);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  await check('directory Workroom: Escape closes 「지난 대화 보기」 only — the dialog stays open (M5 review R6)', async () => {
    const {page, context, errors} = await open(1280, 800, '/');
    try {
      await page.evaluate(() => { window.open = () => null; });
      await page.locator('#tab-terminal').click({timeout: 60_000});
      const row = page.getByTestId('session-directory-row').first();
      await row.waitFor({timeout: 30_000});
      await row.click();
      const dialog = page.locator('dialog.workroom-session-dialog[open]');
      await dialog.waitFor({timeout: 15_000});
      const past = dialog.getByTestId('workroom-rail-past-row').filter({hasText: '지난 블로그 정리'});
      await past.waitFor({timeout: 20_000});
      await past.click();
      const view = dialog.getByTestId('workroom-past-view');
      await view.waitFor({timeout: 15_000});
      try { await until(async () => (await view.innerText()).includes('작성일 순으로 바꿨습니다.'), 'The past view shows no turns'); }
      catch (error) { throw new Error(`${error.message}: ${(await view.innerText()).replace(/\s+/g, ' ')}`); }
      await page.keyboard.press('Escape');
      await view.waitFor({state: 'detached', timeout: 5000});
      await page.waitForTimeout(300);
      assert.equal(await page.locator('dialog.workroom-session-dialog[open]').count(), 1, 'Escape closed the whole directory Workroom');
      await page.screenshot({path: join(evidence, 'past-view-escape-dialog-1280x800.png')});
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
} finally {
  await browser?.close();
  await vite?.close();
}
console.log(`evidence: ${evidence}`);
if (failed) { console.error(`${failed} failed`); process.exit(1); }
