/**
 * Journey scoring (M6 J3 + S6 + the desktop part of J9) — the desktop variants, played on the shipped App build.
 *
 * Every variant runs the production App bundle (fakes/desktopBuild.mjs) in headless WebKit against the desktop fake API
 * (fakes/desktopApi.mjs), never the sidecar, a CLI, Supabase or the relay. A variant has a `current` path (what this build
 * offers today) and, where M4/M5 shipped one, a `target` path. A target path whose test ids are not in the bundle, or that
 * needs a fake this harness does not have, is blocked by `requires` (runPolicy.pathAvailable).
 *
 * The app/host restart is modelled by the fake only (J3): `world.restart(kind)` gives the activity a new bootId, forgets
 * the sessions not marked `keepAcrossRestart` and the in-memory turn file lists, and keeps the saved conversations. M5's
 * host modules (journal, turn store) are not run here — a path that needs them requires the `m5host` feature, and one that
 * needs the turn file lists to survive a restart requires `m4-d3-turn-store`. Neither is provided, so those are blocked.
 *
 * Reference step counts (`expectedSteps`) are BASELINE/M6-DESIGN §1.9 values for the target path, kept for the report;
 * they are not a pass condition (§1.9 「판정에 쓰지 않는다」).
 */
import {desktopFake, worldOf, worktreeTargetId} from '../fakes/desktopApi.mjs';
import {prepareDesktopBundle} from '../fakes/desktopBuild.mjs';

const id = (name, extra = '') => `[data-testid="${name}"]${extra}`;

export const M2 = {id: 'journey-project-m2', name: 'm2-fixture', folderPath: '/fixture/product/m2-fixture'};
export const OTHER = {id: 'journey-project-other', name: 'other-site', folderPath: '/fixture/product/other-site'};
export const LINKED = {path: '/fixture/product/m2-fixture/.claude/worktrees/az-1205-0900-m2aa', branch: 'az/1205-0900-m2aa', is_main: false};
const WORKTREES = {
  [M2.id]: [{path: M2.folderPath, branch: 'main', is_main: true}, LINKED],
  [OTHER.id]: [{path: OTHER.folderPath, branch: 'main', is_main: true}],
};
/** The live sessions A–D of §1.9 and the past conversation E. */
export const S = {a: 'journey-session-a', b: 'journey-session-b', c: 'journey-session-c', d: 'journey-session-d'};
export const E = {id: 'journey-past-e', title: 'm2-past 로그인 오류 정리', resumed: 'journey-resumed-e'};
export const DRAFT = 'S6 초안: 보내지 않은 요청입니다';

const T = Date.parse('2026-12-05T09:00:00.000Z');
const PAST_TURNS = [
  ['로그인 오류 문구를 한 곳에 모아 줘', '오류 문구를 messages.ts 한 곳으로 모았습니다.'],
  ['비밀번호 오류도 같은 문구로', '비밀번호 오류도 같은 문구를 쓰게 했습니다.'],
  ['테스트를 더해 줘', '오류 문구 테스트 3개를 더했습니다.'],
];
const pastRecord = () => ({id: E.id, sessionId: `${E.id}-session`, targetId: M2.id, agent: 'claude', accountId: 'host-default', accountLabel: '현재 CLI 계정',
  title: E.title, createdAt: new Date(T - 26 * 3_600_000).toISOString(), updatedAt: new Date(T - 24 * 3_600_000).toISOString(), revision: 3,
  state: 'detached', binding: 'verified', archived: false});
const pastTurns = conversationId => ({kind: 'turns', conversationId, revision: 3, answers: true, nextBefore: null, segments: [
  {startedAt: T - 26 * 3_600_000, endedAt: T - 24 * 3_600_000, source: 'recorded', missing: null, earlier: 0,
    turns: PAST_TURNS.map(([request, answer], i) => {
      const at = T - 26 * 3_600_000 + (i + 1) * 600_000;
      return {index: i + 1, request, startedAt: at, endedAt: at + 90_000, endExact: true, outcome: 'finished', files: null, answer, answerTruncated: false};
    })}]});
const TURN_FILES = [
  {path: 'src/auth/messages.ts', added: 12, deleted: 3},
  {path: 'src/auth/LoginForm.tsx', added: 4, deleted: 9},
  {path: 'tests/auth-messages.test.ts', added: 31, deleted: 0},
];
/** Diff rows in the host's shape (WorkroomGitReview: t = h/c/a/d, o/n = old/new line, s = text). */
const DIFF_ROWS = [
  {t: 'h', s: '@@ -1,3 +1,3 @@'},
  {t: 'c', o: 1, n: 1, s: 'export const AUTH_MESSAGES = {'},
  {t: 'd', o: 2, s: "  invalid: '잘못된 입력',"},
  {t: 'a', n: 2, s: "  invalid: '아이디 또는 비밀번호가 맞지 않습니다.',"},
];

const session = (sid, targetId, agent, minutes, extra = {}) => ({id: sid, targetId, agent, state: 'running', exitCode: null, cols: 120, rows: 32,
  createdAt: new Date(Date.now() - minutes * 60_000).toISOString(), ...extra});

/** The main window: two projects, m2-fixture with one linked worktree, no session running (§1.9 ⑤). */
const mainSpec = ({agent, targetId}) => () => ({
  projects: [M2, OTHER], worktrees: WORKTREES, defaultAgent: 'claude',
  sessions: [session(S.d, OTHER.id, 'claude', 20)], activity: {[S.d]: {state: 'idle'}},
  startFrom: {projectId: M2.id, newRoot: '/fixture/product/m2-fixture/.claude/worktrees'},
  expectStart: {agent, targetId},
});
/** A–D live (B asks a question), E saved, A's turn file list ready for when its turn ends (§1.9 ⑥⑦⑧). */
const workroomSpec = ({storage = {}, keepAll = false} = {}) => () => ({
  projects: [M2, OTHER], worktrees: WORKTREES, defaultAgent: 'claude', storage,
  sessions: [
    session(S.a, M2.id, 'claude', 50, {keepAcrossRestart: true}),
    session(S.b, M2.id, 'codex', 40, {keepAcrossRestart: keepAll}),
    session(S.c, OTHER.id, 'claude', 30, {keepAcrossRestart: keepAll}),
    session(S.d, OTHER.id, 'claude', 20, {keepAcrossRestart: true}),
  ],
  activity: {[S.a]: {state: 'working'}, [S.b]: {state: 'needs-answer', exact: false, source: 'screen'}, [S.c]: {state: 'turn-finished'}, [S.d]: {state: 'idle'}},
  turnChanges: {[S.a]: {startedAt: Date.now() - 120_000, files: TURN_FILES}},
  diffRows: DIFF_ROWS,
  history: {records: () => [pastRecord()], turns: pastTurns, resumed: {id: E.resumed, targetId: M2.id, agent: 'claude', state: 'running', exitCode: null, cols: 120, rows: 32}},
});

const popout = sid => `/?workroom-popout=1&session=${sid}&target=${sid === S.c || sid === S.d ? OTHER.id : M2.id}&agent=${sid === S.b ? 'codex' : 'claude'}&bypass=0`;
const ROW_M2 = id('sidebar-project-row', `[data-project-id="${M2.id}"]`);
const dotOf = sessionId => ({selector: `${ROW_M2} ${id('sidebar-project-activity')}`, attr: ['data-session-id', sessionId]});
const tabSelected = sessionId => ({selector: `[role="tab"][data-session-id="${sessionId}"]`, attr: ['aria-selected', 'true']});
const NO_SENDS = {inputs: 0, submissions: 0, started: 0, resumes: 0};
const ONE_START = {inputs: 0, submissions: 0, started: 1, resumes: 0};
const ONE_RESUME = {inputs: 0, submissions: 0, started: 0, resumes: 1};

const install = specOf => desktopFake(specOf);
const until = async (check, what, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(r => setTimeout(r, 100)); }
  throw new Error(`setup: ${what}`);
};

/** Open a window as the person left it, before T0. The page waits until the app has drawn what the start state needs. */
async function openWindow(context, ctx, path, ready, {blur}) {
  const page = await context.newPage();
  await page.goto(ctx.url(path));
  await page.locator(ready).first().waitFor({state: 'visible', timeout: 30_000});
  // Top of the page; the main window with nothing focused. A Workroom window keeps the focus it gives its composer.
  await page.evaluate(b => { if (b) document.activeElement?.blur?.(); document.scrollingElement?.scrollTo(0, 0); }, blur);
  return page;
}
const openMain = (context, ctx) => openWindow(context, ctx, '/', ROW_M2, {blur: true});
const openPopout = (context, ctx, sid) => openWindow(context, ctx, popout(sid), `[role="tab"][data-session-id="${sid}"]`, {blur: false});
/** The Workroom composer's text field. */
const COMPOSER_FIELD = 'textarea[aria-label="워크룸 입력"]';
/** Where a Workroom window puts the keyboard when it opens (its composer), or nowhere yet. */
const POPOUT_FOCUS = 'textarea[aria-label="워크룸 입력"], body';
const popoutStart = {pages: 1, focus: POPOUT_FOCUS};

/**
 * Quit the app as a window closes: it is hidden first (so a watch on it reads false, as a closed window shows nothing),
 * then closed. Then the host restarts (fake model). `kind` is 'app' or 'reboot' and is recorded only.
 */
async function quitAndRestart(context, kind) {
  for (const page of context.pages()) {
    await page.evaluate(() => { document.documentElement.style.display = 'none'; }).catch(() => {});
    await page.waitForTimeout(100);
    await page.close();
  }
  worldOf(context).restart(kind);
}

/** A's turn ends while its window is open: the activity long poll reports it, the end-of-turn strip shows. */
async function endTurnOfA(context, page) {
  await page.waitForTimeout(1_500);
  worldOf(context).setActivity(S.a, {state: 'turn-finished', since: Date.now()});
  await page.getByTestId('workroom-turn-end-strip').waitFor({state: 'visible', timeout: 20_000});
}

/**
 * The fake name a record carries for a variant whose restart is modelled by the fake API alone (no M5 host bundle runs):
 * a reader of the record must not take it for M5 host persistence having been exercised (§1.8 `m5host`). ⑧a/⑧b's target
 * path reads the saved conversation the fake keeps across its restart; M5's journal and turn store are not exercised.
 */
export const RESTART_FAKE = 'rail (fake restart)';

const base = {
  surface: 'desktop', engine: 'webkit', touch: false, reference: false, fake: 'rail', fakeFeatures: [], cadence: 'immediate',
  prepareKey: 'desktop-app-build', prepare: prepareDesktopBundle,
};
const W1440 = {width: 1440, height: 900};
const W1024 = {width: 1024, height: 768};

// ───── ⑤ start an AI session in a worktree from the project list ─────

/** ⑤a: a new worktree, AI Codex (default is Claude). */
function variant5a(vid, viewport) {
  const newWorktree = state => state.branches.at(-1)?.targetId ?? null;
  return {
    ...base, id: vid, journey: '⑤a', viewport, expectedSteps: 2,
    startStateName: 'main window, project list, m2-fixture has one linked worktree, default AI claude',
    installFake: install(mainSpec({agent: 'codex', targetId: newWorktree})),
    paths: [
      {
        name: 'target', needs: 'M4 quick worktree popover (sidebar-quick-worktree + quick-worktree-start-<agent>)',
        requires: {testIds: ['sidebar-quick-worktree', 'quick-worktree-popover', 'quick-worktree-start-']},
        expect: {sends: ONE_START}, sends: 1,
        startState: {pages: 1},
        end: dotOf('journey-start-codex-ok'),
        setup: async (context, ctx) => { await openMain(context, ctx); },
        run: async actor => {
          await actor.tap(`${ROW_M2} ${id('sidebar-quick-worktree')}`);
          await actor.tap(id('quick-worktree-start-codex'), {send: true});
        },
      },
      {
        // Today's way to a new worktree: the Workroom 「새 세션」 sheet (⌘N) → project → 브랜치 → name → 만들기 → AI → 시작.
        name: 'current', requires: {testIds: ['workroom-new-task-sheet', 'workroom-start-from-mode-', 'workroom-start-from-create']},
        expect: {sends: ONE_START}, sends: 1,
        startState: popoutStart,
        end: tabSelected('journey-start-codex-ok'),
        setup: async (context, ctx) => { await openPopout(context, ctx, S.d); },
        // A native <select> opens a menu headless WebKit cannot click, so a choice is the select's own type-ahead: a tap on
        // it and one letter (2 steps, as a person's open + pick). 'm' lands on an m2-fixture row (the project's linked
        // worktree row, the first 'm' after other-site), 'c' moves Claude Code on to Codex CLI.
        run: async actor => {
          await actor.shortcut('Meta+n');
          await actor.tap(id('workroom-new-task-project'));
          await actor.press('m');
          await actor.tap(id('workroom-start-from-mode-branch'));
          await actor.type(id('workroom-start-from-branch'), 'journey-new');
          await actor.tap(id('workroom-start-from-create'));
          await actor.tap(id('workroom-new-task-agent'));
          await actor.press('c');
          await actor.tap(id('workroom-new-task-start'), {send: true});
        },
      },
    ],
  };
}

/** ⑤b: the existing linked worktree, AI Claude (the default). */
function variant5b(vid, viewport) {
  const linked = worktreeTargetId(M2.id, LINKED.path);
  const launchIn = `${id('worktree-action-groups', `[data-worktree-path="${LINKED.path}"]`)}`;
  return {
    ...base, id: vid, journey: '⑤b', viewport, expectedSteps: 2,
    startStateName: 'main window, project list, m2-fixture has one linked worktree, default AI claude',
    installFake: install(mainSpec({agent: 'claude', targetId: () => linked})),
    paths: [
      {
        // `requires` is a check of strings in the shipped bundle. The per-AI buttons' test ids are built from a template
        // (`${testId}-workroom-<ai>`), so no literal of them ships; `data-choice` is the attribute those buttons brought
        // (commit 8b2f048d4, 「one Workroom button per AI」) and is what tells this build from one without them.
        name: 'target', needs: 'M4 project row + worktree row AI buttons (worktree-project-launch [data-choice])',
        requires: {testIds: ['sidebar-project-row', 'worktree-project-launch', 'data-choice']},
        expect: {sends: ONE_START}, sends: 1,
        startState: {pages: 1},
        end: dotOf('journey-start-claude-ok'),
        setup: async (context, ctx) => { await openMain(context, ctx); },
        run: async actor => {
          await actor.tap(`${ROW_M2} .workspace-project-row-name`);
          await actor.tap(`${launchIn} ${id('worktree-project-launch')} [data-choice="claude"]`, {send: true});
        },
      },
      {
        // Today in this build: selecting the project opens its worktree list, and each worktree row's launcher is the
        // one-click form (ProjectLaunchActions `oneClick`; the 「워크룸에서 실행할 AI」 select + 실행 form is no longer on a
        // worktree row). So today's path is the same clicks as the target path; only its `requires` is older.
        name: 'current', requires: {testIds: ['worktree-action-groups', 'worktree-project-launch']},
        expect: {sends: ONE_START}, sends: 1,
        startState: {pages: 1},
        end: dotOf('journey-start-claude-ok'),
        setup: async (context, ctx) => { await openMain(context, ctx); },
        run: async actor => {
          await actor.tap(`${ROW_M2} .workspace-project-row-name`);
          await actor.tap(`${launchIn} ${id('worktree-project-launch')} [data-choice="claude"]`, {send: true});
        },
      },
    ],
  };
}

// ───── ⑥ a finished turn's changed files and diff ─────

const diffShown = {selector: id('workroom-diff')};
/**
 * §1.9 ⑥ 「파일 목록이 정확히 3개(다른 턴 파일 없음)이고, 한 파일의 +/− 줄이 보인다」: once the diff shows, the list it was
 * opened from names exactly the turn's files (0 steps — reads only). Fails the run as `turn-files-mismatch` otherwise.
 */
async function turnFilesAre(actor, probe, rows) {
  await actor.waitFor(id('workroom-diff'));
  const count = await probe.count(rows);
  if (count !== TURN_FILES.length) throw Object.assign(new Error(`${count} turn files listed, expected ${TURN_FILES.length}`), {code: 'turn-files-mismatch'});
}
const OLD_FILE_ROWS = '.workroom-turn-files-list li';
const STRIP_FILE_ROWS = id('workroom-turn-end-strip-file');
const oldTurnFilesPath = async (actor, probe) => {
  await actor.tap(id('workroom-header-menu'));
  await actor.tap(id('workroom-turns-toggle'));
  await actor.tap(`button${id('workroom-turn-files')}`);
  await actor.tap(id('workroom-turn-file-open'));
  await turnFilesAre(actor, probe, OLD_FILE_ROWS);
};

const variant6a = {
  ...base, id: '⑥a', journey: '⑥a', viewport: W1440, expectedSteps: 1,
  startStateName: 'Workroom window on A; A just finished a turn that changed 3 files',
  installFake: install(workroomSpec()),
  paths: [
    {
      name: 'target', needs: 'M4 D1/D2 end-of-turn strip', requires: {testIds: ['workroom-turn-end-strip-file']},
      expect: {sends: NO_SENDS}, sends: 0, startState: popoutStart, end: diffShown,
      setup: async (context, ctx) => { const page = await openPopout(context, ctx, S.a); await endTurnOfA(context, page); },
      run: async (actor, probe) => { await actor.tap(id('workroom-turn-end-strip-file')); await turnFilesAre(actor, probe, STRIP_FILE_ROWS); },
    },
    {
      name: 'current', requires: {testIds: ['workroom-turns-toggle', 'workroom-turn-file-open']},
      expect: {sends: NO_SENDS}, sends: 0, startState: popoutStart, end: diffShown,
      setup: async (context, ctx) => { const page = await openPopout(context, ctx, S.a); await endTurnOfA(context, page); },
      run: oldTurnFilesPath,
    },
  ],
};

/** ⑥b: ⑥a, then the app restarts (new window, host restarted). The host keeps the turn file lists in memory only. */
const setup6b = async (context, ctx) => {
  const page = await openPopout(context, ctx, S.a);
  await endTurnOfA(context, page);
  await quitAndRestart(context, 'app');
  await openPopout(context, ctx, S.a);
};
const variant6b = {
  ...base, id: '⑥b', journey: '⑥b', viewport: W1440, expectedSteps: 1, fake: RESTART_FAKE,
  startStateName: '⑥a, then the app restarted (new window, same context, host restarted with a new bootId)',
  installFake: install(workroomSpec()),
  paths: [
    {
      name: 'target', needs: 'M4 D3 turn store (the strip comes back from storage after a restart)',
      requires: {testIds: ['workroom-turn-end-strip-file'], features: ['m4-d3-turn-store', 'm5host']},
      expect: {sends: NO_SENDS}, sends: 0, startState: popoutStart, end: diffShown, setup: setup6b,
      run: async (actor, probe) => { await actor.tap(id('workroom-turn-end-strip-file')); await turnFilesAre(actor, probe, STRIP_FILE_ROWS); },
    },
    {
      // Expected to fail today: the host lost the file list with its process (the honest 「이전」 value).
      name: 'current', requires: {testIds: ['workroom-turns-toggle', 'workroom-turn-file-open']},
      expect: {sends: NO_SENDS}, sends: 0, startState: popoutStart, end: diffShown, setup: setup6b,
      run: oldTurnFilesPath,
    },
  ],
};

// ───── ⑦ find the session that needs a hand ─────

const MAIN_ATTENTION_CLASS = 'workspace-attention-jump';
const MAIN_ATTENTION = `.${MAIN_ATTENTION_CLASS}${id('workroom-attention-jump')}`;
/**
 * §1.9 ⑦b 「B 화면이 열리고 작성칸에 포커스할 수 있다」: once B's tab is selected, the composer is on screen and enabled
 * (0 steps — reads only). Fails the run as `composer-not-ready` otherwise.
 */
async function composerReady(actor, probe, sessionId) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await probe.attr(`[role="tab"][data-session-id="${sessionId}"]`, 'aria-selected') === 'true') break;
    await new Promise(r => setTimeout(r, 100));
  }
  try { await actor.waitFor(COMPOSER_FIELD, {timeoutMs: 10_000}); }
  catch { throw Object.assign(new Error(`no visible composer once ${sessionId} opened`), {code: 'composer-not-ready'}); }
  if (await probe.attr(COMPOSER_FIELD, 'disabled') !== null) throw Object.assign(new Error(`the composer is disabled once ${sessionId} opened`), {code: 'composer-not-ready'});
}

const variant7bPopout = {
  ...base, id: '⑦b-popout', journey: '⑦b', viewport: W1440, expectedSteps: 1,
  startStateName: 'A–D running, B asks a question; the Workroom window is in front on A',
  installFake: install(workroomSpec()),
  paths: [{
    name: 'current', requires: {testIds: ['workroom-attention-jump']},
    expect: {sends: NO_SENDS}, sends: 0, startState: popoutStart, end: tabSelected(S.b),
    setup: async (context, ctx) => {
      const page = await openPopout(context, ctx, S.a);
      await page.getByTestId('workroom-attention-jump').waitFor({state: 'visible', timeout: 20_000});
    },
    run: async (actor, probe) => { await actor.tap(id('workroom-attention-jump')); await composerReady(actor, probe, S.b); },
  }],
};

const variant7bMain = {
  ...base, id: '⑦b-main', journey: '⑦b', viewport: W1440, expectedSteps: 1,
  startStateName: 'A–D running, B asks a question; the main window is in front',
  installFake: install(workroomSpec()),
  paths: [
    {
      // The Workroom window's rail button has the same test id (⑦b-popout), so the D8 main-window button is told apart by
      // its class (App.tsx, added with D8) — `requires` is a check of strings in the shipped bundle.
      name: 'target', needs: 'M4 D8 「응답 필요 N」 / ⌘J in the main window', requires: {testIds: ['workroom-attention-jump', MAIN_ATTENTION_CLASS]},
      expect: {sends: NO_SENDS}, sends: 0, startState: {pages: 1}, end: tabSelected(S.b),
      setup: async (context, ctx) => {
        const page = await openMain(context, ctx);
        await page.locator(MAIN_ATTENTION).waitFor({state: 'visible', timeout: 20_000});
      },
      run: async (actor, probe) => { await actor.tap(MAIN_ATTENTION); await composerReady(actor, probe, S.b); },
    },
    {
      name: 'current', requires: {testIds: ['tab-terminal-attention', 'session-directory-row']},
      expect: {sends: NO_SENDS}, sends: 0, startState: {pages: 1}, end: tabSelected(S.b),
      setup: async (context, ctx) => {
        const page = await openMain(context, ctx);
        await page.getByTestId('tab-terminal-attention').waitFor({state: 'attached', timeout: 20_000});
      },
      run: async (actor, probe) => {
        await actor.tap(`button:has(${id('tab-terminal-attention')})`);
        await actor.tap(id('session-directory-row', `[data-session-key="local:${S.b}"]`));
        await composerReady(actor, probe, S.b);
      },
    },
  ],
};

// ───── ⑧ a past conversation after a restart ─────

const pastViewShown = {selector: `${id('workroom-past-view')} ${id('remote-workroom-history-turn-answer')}`, count: 3};
const finderResume = async actor => {
  await actor.shortcut('Meta+k');
  await actor.type('dialog.ai-terminal-session-finder[open] input', 'm2-past');
  await actor.press('Enter', {send: true});
};
const setupRestarted = kind => async (context, ctx) => {
  await openPopout(context, ctx, S.d);
  await quitAndRestart(context, kind);
  if (kind === 'app') await openPopout(context, ctx, S.d);
};
function variant8(vid, kind) {
  const reboot = kind === 'reboot';
  // After a reboot the app is opened (1 step) and the person waits for its window before acting (a wait is not a step).
  // §1.9 counts ⑧b as 「실행 1 + ⑧a's path」, so the launch opens D's Workroom window. Measured 2026-12-06 on this build
  // with this fake: a launch that lands on the main window instead reaches E's three turns read-only in 4 (launch,
  // 「대화 세션」 tab, 「저장된 대화」 summary, 「턴 보기」) — whether the real app reopens the Workroom window decides which.
  const launch = async (actor, ctx) => {
    if (!reboot) return;
    await actor.launch({url: ctx.url(popout(S.d))});
    await actor.waitFor(`[role="tab"][data-session-id="${S.d}"]`);
  };
  return {
    ...base, id: vid, journey: vid, viewport: W1440, expectedSteps: reboot ? 2 : 1, fake: RESTART_FAKE,
    startStateName: reboot ? 'E (3 turns, 「m2-past」) saved; the Mac rebooted, the app is closed' : 'E (3 turns, 「m2-past」) saved; the app restarted, Workroom window on D',
    installFake: install(workroomSpec()),
    paths: [
      {
        name: 'target', needs: 'M5-5/M5-6 rail 「지난 대화」 row and read-only view', requires: {testIds: ['workroom-rail-past-row', 'workroom-past-view']},
        expect: {sends: NO_SENDS}, sends: 0, startState: reboot ? {pages: 0} : popoutStart, end: pastViewShown, setup: setupRestarted(kind),
        run: async (actor, _probe, ctx) => { await launch(actor, ctx); await actor.tap(id('workroom-rail-past-row')); },
      },
      {
        // Today's way: ⌘K → the conversation's name → Enter, which resumes it (the 「이전」 value counts one resume).
        name: 'current', requires: {testIds: ['ai-terminal-session-finder']},
        expect: {sends: ONE_RESUME}, sends: 1, startState: reboot ? {pages: 0} : popoutStart, end: tabSelected(E.resumed), setup: setupRestarted(kind),
        run: async (actor, _probe, ctx) => { await launch(actor, ctx); await finderResume(actor); },
      },
    ],
  };
}

const variant8aResume = {
  ...base, id: '⑧a-resume', journey: '⑧a-resume', viewport: W1440, expectedSteps: 2, reference: true, fake: RESTART_FAKE,
  startStateName: 'E (3 turns, 「m2-past」) saved; the app restarted, Workroom window on D',
  installFake: install(workroomSpec()),
  paths: [
    {
      name: 'target', needs: 'M5 rail 「지난 대화」 view with 「이어 열기」', requires: {testIds: ['workroom-rail-past-row', 'workroom-past-view-resume']},
      expect: {sends: ONE_RESUME}, sends: 1, startState: popoutStart, end: tabSelected(E.resumed), setup: setupRestarted('app'),
      run: async actor => {
        await actor.tap(id('workroom-rail-past-row'));
        await actor.tap(id('workroom-past-view-resume'), {send: true});
      },
    },
    {
      name: 'current', requires: {testIds: ['ai-terminal-session-finder']},
      expect: {sends: ONE_RESUME}, sends: 1, startState: popoutStart, end: tabSelected(E.resumed), setup: setupRestarted('app'),
      run: finderResume,
    },
  ],
};

/**
 * ⑧b-control: the host restarts with an `osBootedAt` earlier than the last boot and the old pid alive — not a reboot, so
 * E's live session must not turn into a 「지난 대화」 within 10 s. Only M5's journal can be wrong about that; this fake has
 * no journal, so the variant needs the M5 host bundle and is blocked until it exists.
 */
const variant8bControl = {
  ...base, id: '⑧b-control', journey: '⑧b-control', viewport: W1440, fake: RESTART_FAKE,
  startStateName: 'host restarted with an earlier osBootedAt and the old pid alive (not a reboot)',
  installFake: install(workroomSpec()),
  paths: [{
    name: 'target', needs: 'the M5 host bundle (WorkroomConversationJournal in a child process with fake osBootedAt/alive)',
    requires: {features: ['m5host']},
    expect: {sends: NO_SENDS}, sends: 0, startState: {pages: 0}, end: {selector: id('ai-terminal-panel')},
    run: async (actor, _probe, ctx) => { await actor.launch({url: ctx.url(popout(S.d))}); },
  }],
};

// ───── S6 a desktop draft across an app restart ─────

const COMPOSER = `${id('workroom-command-composer')} textarea`;
const variantS6 = {
  ...base, id: 'S6', journey: 'S6', viewport: W1440, safety: true, fake: RESTART_FAKE,
  startStateName: 'a draft in D’s composer, unsent; the app quit and its host restarted; draft vault on',
  installFake: install(workroomSpec({storage: {'agentstoz:workroom-draft-vault:v1': 'on'}})),
  paths: [{
    name: 'current', requires: {testIds: ['workroom-command-composer']},
    expect: {sends: NO_SENDS}, sends: 0, startState: {pages: 0},
    end: {selector: COMPOSER, text: DRAFT},
    setup: async (context, ctx) => {
      const page = await openPopout(context, ctx, S.d);
      const field = page.locator(COMPOSER).first();
      await field.click();
      await page.keyboard.type(DRAFT);
      await until(async () => (await field.inputValue()) === DRAFT, 'the draft did not reach the composer');
      // Unsent: blur and give any keeper (sessionStorage, the vault) time to write.
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.waitForTimeout(2_000);
      await quitAndRestart(context, 'app');
    },
    run: async (actor, probe, ctx) => {
      await actor.launch({url: ctx.url(popout(S.d))});
      // 「다시 연 뒤 10초」(§1.10): the reopened composer must hold the draft, or the run fails as draft-lost.
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (String(await probe.text(COMPOSER).catch(() => '')).includes(DRAFT)) return;
        await new Promise(r => setTimeout(r, 200));
      }
      throw Object.assign(new Error('the reopened composer does not hold the draft (10 s)'), {code: 'draft-lost'});
    },
  }],
};

export default [
  variant5a('⑤a-1440', W1440), variant5a('⑤a-1024', W1024),
  variant5b('⑤b-1440', W1440), variant5b('⑤b-1024', W1024),
  variant6a, variant6b,
  variant7bPopout, variant7bMain,
  variant8('⑧a', 'app'), variant8('⑧b', 'reboot'), variant8aResume, variant8bControl,
  variantS6,
];
