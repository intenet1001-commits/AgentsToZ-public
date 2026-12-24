/**
 * Journey scoring (M6, J7/J10) — the phone variants (M6-DESIGN §1.9–§1.11), 390×844 touch (Chromium, see PHONE_ENGINE), on the real portal
 * bundle against the e2e files' own fake Macs (tests/fixtures/remote-phone/, one shape in index.mjs).
 *
 * Scored: ①-cold ①-warm ②-icon ③-follow ③-compact ③-compact-low ⑧c.
 * Reference (never in the convenience verdict): ⑧c-resume, ①-warm-61s and the ①-cold cadence diagnostics
 * (①-cold-immediate, ①-cold-awake-1s, ①-cold-idle-5s).
 * Safety S1–S5 (invariants only, observed to the state machine's deadline + 15 s quiet). Compat C-old-mac, C-old-mac-cap,
 * C-old-mac-②, C-old-mac-③ (the new phone on an older Mac) and C-old-phone* (an older phone build from
 * AGENTSTOZ_JOURNEYS_OLD_REF on the new Mac).
 *
 * Every run gets a fresh fake: new relay ids (the host id is the runner's fresh id), the variant's cadence from the end of
 * setup (setup runs immediate). Session ids stay the fixtures' fixed UUIDs — the phone only accepts UUID-shaped session
 * ids, so the runner's seed-named ids cannot stand in for them.
 *
 * A scenario only acts through `actor`; the fake is read (never driven) after T0, except where a variant's Mac model says
 * the Mac changes on its own (a turn ends, a compaction lowers the reading). After the end shows, a run checks the §1.5
 * invariants the runner cannot see — which session the screen and the Mac's requests are for (`wrong-session`), resizes
 * while only viewing (`resize-while-viewing`) — and the parts of §1.9's ends a watch cannot say (below). A failed check
 * throws its code; the end's time is still the first time the watch turned true.
 *
 * Where these ends differ from §1.9 (deviations, for the owner):
 * - ①: §1.9's end is 「A's elapsed text changes twice, ≥ 1 s apart, and the progress line shows」. The watch is the progress
 *   line (target: the strip; current: the elapsed line) and the run then requires two changes of the clock text ≥ 900 ms
 *   apart (1 s less the 100 ms sampling step), else `end-not-seen`. So the time is when the line showed, not the second tick.
 * - ①-cold's current path runs on the layout fake, not copy-states (§1.9 names copy-states for it): one fake for both paths.
 * - ③-compact-low: §1.9 says its end is ③-compact's, 「압축됨」 in `workroom-compact-status`. The phone shows that status only
 *   from 70% used or for an attempt its own control started (src/WorkroomCompactControl.tsx), so under 70% that end cannot
 *   show. The design's end is kept as the target path (blocked on a provisional test id until the product shows a typed
 *   /compact's result); the current path ends on the compaction's visible result — the session footer's reading
 *   「컨텍스트 18%」 (it was 40%). That reading sits below the terminal, so the path scrolls to it and opens it (counted
 *   steps a person needs to see the result there); §1.9 counts 2 for this journey.
 * - ⑧c: the end shows one earlier request; the run then requires all three earlier turns' requests and answers in the page.
 * - C-old-mac covers ①, ② and ③; ⑧c on an older Mac is not covered. Its ② ends on B's screen working again.
 * - Start states are checked by page count plus, where setup leaves a screen open, the element the journey starts from.
 */
import {HarnessError} from '../actor.mjs';
import {create, FIXTURE_PAGE_ORIGIN} from '../../../../tests/fixtures/remote-phone/index.mjs';
import {SESS} from '../../../../tests/fixtures/remote-phone/layout.mjs';
import {SESSION as ATTACH_SESSION, PNG} from '../../../../tests/fixtures/remote-phone/attach.mjs';
import {OLD_REF_ENV, prepareOldPortal, preparePortal} from '../phonePortal.mjs';

const id = name => `[data-testid="${name}"]`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ROWS = '.remote-workroom-content .ai-terminal-session-list [role=tab]';
const VIEW = id('workroom-session-view');
const COMPOSER = `${VIEW} textarea[aria-label="워크룸 입력"]`;
const SEND_BUTTON = `${VIEW} .ai-terminal-command-field .ai-terminal-start`;
const HOME_TAB = 'nav.workspace-navigation button[data-workspace-tab="home"]';
const WORKROOM_TAB = 'nav.workspace-navigation button[data-workspace-tab="workroom"]';
const QUESTION = '\x1b[2J\x1b[H계속할까요? 1. 예 2. 아니요\r\n';
const NO_SENDS = Object.freeze({inputs: 0, submissions: 0, started: 0, resumes: 0});
const sendsOf = extra => ({...NO_SENDS, ...extra});
const QUIET_MS = 15_000;
/** How long a run waits itself for its end before its checks (the runner's own limit, §1.5). */
const END_WAIT_MS = 120_000;
/** Late messages of a screen (a resize after the view settled) still count: the checks read the fake this much later. */
const SETTLE_CHECK_MS = 1_500;

/** This run's fake, by seed (the runner plays one run at a time). */
const fakes = new Map();
const fakeOf = ctx => {
  const fake = fakes.get(ctx.identity.seed);
  if (!fake) throw new HarnessError('harness-error', 'no fake for this run');
  return fake;
};
const fail = (code, message) => { throw new HarnessError(code, message); };

// ───────────────────────── checks after the end (pure parts exported for tests) ─────────────────────────

/**
 * §1.5 「맞는 세션」 and 「보기만으로 크기 변경 없음」 over what the phone sent this run (`sent`: the fake's `sent()`):
 * - `view` / `shown`: the session the open screen should show / shows (its data-session-id);
 * - `to`: the only session a key, a sent submission or a resize may name;
 * - `noResizeBefore`: no resize the phone sent before this time (epoch ms; Infinity = the whole run — a viewing journey).
 * Only requests sent at or after `since` (the run's start) count. Returns the first violation, or null.
 */
export function sessionViolation(sent, {since = 0, view = null, shown = null, to = null, noResizeBefore = null} = {}) {
  if (view && shown !== view) return {code: 'wrong-session', message: `the open screen shows ${shown || 'no session'}, not ${view}`};
  const mine = sent.filter(entry => entry.sentAt >= since);
  if (to) {
    const aimed = mine.filter(entry => entry.operation === 'input' || entry.operation === 'resize' || (entry.operation === 'submission' && entry.phase === 'single'));
    const wrong = aimed.filter(entry => entry.sessionId && entry.sessionId !== to);
    if (wrong.length) return {code: 'wrong-session', message: `${wrong.map(entry => `${entry.operation} → ${entry.sessionId}`).join(', ')} (only ${to} expected)`};
  }
  if (noResizeBefore !== null) {
    const resizes = mine.filter(entry => entry.operation === 'resize' && entry.sentAt < noResizeBefore);
    if (resizes.length) return {code: 'resize-while-viewing', message: `${resizes.length} resize(s) sent while only viewing (${resizes.map(entry => entry.sessionId).join(', ')})`};
  }
  return null;
}

/** The clock check of ①'s end: two changes of the elapsed text, the second ≥ `minGapMs` after the first. */
export const TICK_GAP_MIN_MS = 900;
export function tickProblem(changes, minGapMs = TICK_GAP_MIN_MS) {
  if (changes.length < 2) return `A's elapsed time changed ${changes.length} time(s)`;
  if (changes[1] - changes[0] < minGapMs) return `A's elapsed time changed twice within ${changes[1] - changes[0]} ms (not a running clock)`;
  return null;
}

/** ⑧c's end: every earlier turn's request and answer (tests/fixtures/remote-phone/history.mjs pastTurns). */
export const PAST_TURNS = Object.freeze([
  ['목록 페이지 정렬 기준 바꾸기', '작성일 순으로 바꿨습니다.'],
  ['페이지당 20개로', '페이지당 20개로 맞췄습니다.'],
  ['빈 목록 문구 추가', '「글이 없습니다」 문구를 넣었습니다.'],
]);
export const missingPastTurns = text => PAST_TURNS.flat().filter(part => !text.includes(part));

/**
 * S4 after the reopen (§1.5 「초안·첨부 보존」): kept passes (null); a page that says the attachment is gone is
 * `loss-announced` (not a pass, Q15); gone without a word is `draft-lost`, the invariant the safety verdict counts.
 */
export function attachmentLoss({chips, said}) {
  if (chips > 0) return null;
  if (/첨부/.test(said) && /(사라|잃|다시 (골라|첨부|선택))/.test(said)) return {code: 'loss-announced', message: 'the reopened page says the attachment was lost'};
  return {code: 'draft-lost', message: 'the reopened page has no attachment and says nothing about it (attachment lost silently)'};
}

const safely = async read => { try { return await read(); } catch { return null; } };
/** Waits (0 steps) until `end` holds, as the runner's watch reads it. False when it never did — the runner says end-not-seen. */
async function endShown(probe, end, timeoutMs = END_WAIT_MS) {
  for (const until = Date.now() + timeoutMs; Date.now() < until; await sleep(100)) {
    if (!await safely(() => probe.visible(end.selector))) continue;
    if (end.attr && await safely(() => probe.attr(end.selector, end.attr[0])) !== end.attr[1]) continue;
    if (end.text && !String(await safely(() => probe.text(end.selector)) ?? '').includes(end.text)) continue;
    return true;
  }
  return false;
}
async function checkSessions(probe, ctx, since, options) {
  await sleep(SETTLE_CHECK_MS);
  const shown = options.view ? await safely(() => probe.attr(VIEW, 'data-session-id')) : null;
  const problem = sessionViolation(await fakeOf(ctx).sent(), {since, shown, ...options});
  if (problem) fail(problem.code, problem.message);
}
async function ticksTwice(probe, selector, limitMs = 6_000) {
  let last = await safely(() => probe.text(selector));
  const changes = [];
  for (const until = Date.now() + limitMs; Date.now() < until && changes.length < 2;) {
    await sleep(100);
    const now = await safely(() => probe.text(selector));
    if (now !== null && now !== last) { changes.push(Date.now()); last = now; }
  }
  const problem = tickProblem(changes);
  if (problem) fail('end-not-seen', `${problem} in ${limitMs} ms`);
}

// ───────────────────────── the Mac's state per journey ─────────────────────────

const finishedTurn = (index, at, request, answer) => ({index, request, startedAt: at - 90_000, endedAt: at, endExact: true, outcome: 'finished', files: null, answer, answerTruncated: false});
const runningTurn = (index, startedAt, request, outcome = 'running') => ({index, request, startedAt, endedAt: null, endExact: false, outcome, files: null, answer: null, answerTruncated: false});

/** A (SESS.ops, 「작업 중」 on 홈): a turn that started 45 s before setup ended, on a v5 Mac that reports its progress. */
function primeWorking(fake) {
  const state = fake.state, started = Date.now() - 45_000;
  state.conversationRuntime = true;
  state.conversationLive = true;
  state.conversationsBySession = new Map([[SESS.ops, {earlier: 0, turns: [finishedTurn(1, started - 600_000, '첫 요청을 정리해 주세요', '정리했습니다.'), runningTurn(2, started, '긴 리팩터링을 진행해 주세요')]}]]);
  state.live = () => ({state: 'working', since: started, exact: true, lastOutputAt: Date.now() - 1_000,
    turn: {index: 2, note: '모듈을 나누는 중입니다', noteAt: Date.now() - 8_000, steps: {done: 2, total: 5, current: '테스트 돌리는 중'},
      tools: {commands: 3, edits: 2, reads: 6, other: 0, failed: 0}, files: 2, partial: false}, compaction: null});
}

/** B (SESS.long, 「응답 필요」 on 홈): its screen asks 「계속할까요? 1. 예 2. 아니요」; key `1` makes it work again. */
function primeQuestion(fake, {settle = true} = {}) {
  const state = fake.state, asked = Date.now() - 30_000;
  const record = {state: 'needs-answer', since: asked};
  state.conversationRuntime = true;
  state.conversationLive = true;
  state.conversationsBySession = new Map([[SESS.long, {earlier: 0, turns: [runningTurn(1, asked - 60_000, '배포 전 점검을 해 주세요', 'needs-answer')]}]]);
  state.live = () => ({...record, exact: true, lastOutputAt: null, turn: null, compaction: null});
  state.chunks.push({seq: 2, text: QUESTION});
  if (settle) state.onInput = data => {
    if (data !== '1') return;
    // The CLI takes the answer and works again (what the phone's answer state machine waits for).
    setTimeout(() => {
      record.state = 'working'; record.since = Date.now();
      state.conversationsBySession.get(SESS.long).turns[0].outcome = 'running';
      state.chunks.push({seq: state.chunks.length + 1, text: '\x1b[2J\x1b[H⠋ Running…\r\n'});
    }, 300);
  };
}

/** C (SESS.long): its last turn ended 30 s ago; a follow-up starts turn 2, which ends with ANSWER 2.5 s later. */
const FOLLOW = '테스트도 돌려 주세요';
const FOLLOW_ANSWER = '테스트 42개를 돌렸고 모두 통과했습니다';
function primeFinished(fake, {contextPercent = 42, answerFollowUp = true} = {}) {
  const state = fake.state, finishedAt = Date.now() - 30_000;
  state.conversationRuntime = true;
  state.conversationLive = true;
  state.contextPercent = contextPercent;
  state.conversation = {earlier: 0, turns: [finishedTurn(1, finishedAt, '마이그레이션 검사를 고쳐 주세요', '검사를 고쳤습니다.')]};
  state.live = {state: 'turn-finished', since: finishedAt, exact: true, lastOutputAt: finishedAt, turn: null, compaction: null};
  if (!answerFollowUp) return;
  state.onSubmission = sub => {
    const text = Buffer.from(sub.data, 'base64').toString().replace(/\r$/, '');
    const started = Date.now(), index = state.conversation.turns.length + 1;
    state.conversation = {earlier: 0, turns: [...state.conversation.turns, runningTurn(index, started, text)]};
    state.live = () => ({state: 'working', since: started, exact: true, lastOutputAt: Date.now(), turn: {index, note: null, noteAt: null, steps: null,
      tools: {commands: 1, edits: 0, reads: 0, other: 0, failed: 0}, files: null, partial: false}, compaction: null});
    setTimeout(() => {
      const done = Date.now();
      state.conversation = {earlier: 0, turns: [...state.conversation.turns.slice(0, -1), {...runningTurn(index, started, text), endedAt: done, endExact: true, outcome: 'finished',
        answer: text === '/compact' ? 'Compacted.' : FOLLOW_ANSWER}]};
      state.live = {state: 'turn-finished', since: done, exact: true, lastOutputAt: done, turn: null, compaction: null};
      if (text === '/compact') state.contextPercent = 18;
    }, 2_500);
  };
}

// ───────────────────────── setup helpers (uncounted) ─────────────────────────

/**
 * The portal refuses to run its relay from an origin that is not HTTPS (「외부 원격제어 주소는 … HTTPS /remote/ 주소여야
 * 합니다」), so a phone page lives at the e2e files' https://portal.test and every byte of it comes from this run's static
 * server (the runner's prepared bundle): the route only forwards, it answers nothing itself.
 */
const PORTAL = FIXTURE_PAGE_ORIGIN;
async function servePortal(context, ctx) {
  await context.route(`${PORTAL}/**`, async route => {
    const url = new URL(route.request().url());
    const response = await fetch(ctx.url(url.pathname + url.search));
    return route.fulfill({status: response.status, contentType: response.headers.get('content-type') ?? undefined, body: Buffer.from(await response.arrayBuffer())});
  });
}
/** Pairs a new page with this run's Mac. On 원격 작업 the header says 「연결됨」; 홈 has no such line (its caller waits for rows). */
async function pair(context, ctx, tab) {
  const fake = fakeOf(ctx);
  const page = await context.newPage();
  await page.goto(fake.pairingUrl(`?tab=${tab}`));
  if (tab === 'workroom') await page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, {timeout: 30_000});
  return page;
}
/**
 * The end of a setup that leaves the app open: nothing focused (the keyboard down, the phone put down), so every run starts
 * from the same state the runner checks (focus on the body).
 */
async function putDown(page, settleMs = 800) {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await sleep(settleMs);
}
async function homeWithAgents(context, ctx) {
  const page = await pair(context, ctx, 'home');
  await page.locator(`${id(`remote-agent-${SESS.ops}`)}:not([disabled])`).waitFor({timeout: 30_000});
  return page;
}
/** Pair, see 홈 once, open the last session D (SESS.blog), then close the page: the app is closed, its storage kept. */
async function coldClosed(context, ctx) {
  const page = await homeWithAgents(context, ctx);
  await page.locator(id(`remote-agent-${SESS.blog}`)).click().catch(() => {});
  await page.locator(VIEW).waitFor({timeout: 15_000}).catch(() => {});
  await sleep(500);
  await page.close();
}
async function openSession(context, ctx, sessionId, {waitFor = null} = {}) {
  const page = await pair(context, ctx, 'workroom');
  await page.locator(`${ROWS}[data-session-id="${sessionId}"]`).click({timeout: 20_000});
  await page.locator(VIEW).waitFor({timeout: 15_000});
  await page.locator(COMPOSER).waitFor({timeout: 15_000});
  if (waitFor) await page.locator(waitFor).first().waitFor({timeout: 15_000});
  await putDown(page);
  return page;
}

const launchCold = async (actor, ctx) => { fakeOf(ctx).newPageEpoch(); await actor.launch({url: `${PORTAL}/remote/?tab=home`}); };
/** A session screen open with its composer: the start of ③, S1, S3. */
const SESSION_OPEN = Object.freeze({pages: 1, visible: [COMPOSER]});

// ───────────────────────── variant builder ─────────────────────────

/**
 * Chromium with mobile emulation (390×844, touch), not WebKit: the portal keeps non-extractable CryptoKeys in IndexedDB, and
 * WebKit on macOS wraps those with a master key it keeps in the user's keychain. Under the runner's scratch HOME there is
 * no default keychain, so WebKit asks for one (macOS 「Keychain Not Found」 windows) and the page waits for a person —
 * measured 2026-12-06: the pairing never reaches `claim_pairing`. With the real HOME it would read the login keychain.
 * Neither is allowed for an isolated run, so the phone journeys run in the engine that keeps keys in memory.
 */
export const PHONE_ENGINE = 'chromium';
const PHONE = {surface: 'phone', engine: PHONE_ENGINE, viewport: {width: 390, height: 844}, touch: true, reference: false};
const CURRENT_PORTAL = {prepareKey: 'portal-current', prepare: () => preparePortal()};

/**
 * `prime(fake)`: the Mac's state before setup; `setup(context, ctx, fake)`: the uncounted start; the variant's cadence
 * takes over when setup ends.
 */
function variant({id: variantId, journey, fake: kind, cadence, prime = () => {}, fixture = {}, faults = {}, autoIdle = false, setup, paths, ...rest}) {
  return {
    ...PHONE, ...CURRENT_PORTAL, ...rest,
    id: variantId, journey, fake: kind, cadence,
    async installFake(context, ctx) {
      const hostIds = {host: ctx.identity.hostIds[0], pairing: crypto.randomUUID(), session: crypto.randomUUID(), controller: crypto.randomUUID()};
      const fake = await create(kind, {hostIds, cadence: 'immediate', dialogs: 'none', fixture, faults, seed: ctx.identity.seed, autoIdle});
      prime(fake);
      await fake.install(context, {origin: PORTAL});
      await servePortal(context, ctx);
      fakes.set(ctx.identity.seed, fake);
      return {counts: fake.counts, firstSendAt: fake.firstSendAt, close: async () => { fakes.delete(ctx.identity.seed); await fake.close(); }};
    },
    paths: paths.map(path => {
      // A copy that keeps accessors: C-old-phone's `needs` is read when the runner chooses a path, after the old build.
      const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(path));
      copy.setup = async (context, ctx) => {
        await setup(context, ctx, fakeOf(ctx));
        fakeOf(ctx).setCadence(cadence);
      };
      return copy;
    }),
  };
}
const currentOnly = built => ({...built, paths: built.paths.filter(path => path.name === 'current')});

// ───────────────────────── compat checks ─────────────────────────

/** C-old-mac: after its one refusal, a page never asks the same Mac for that action again. */
async function noReRequest(ctx, settleMs = 5_000) {
  await sleep(settleMs);
  const again = fakeOf(ctx).reRequestsAfterRefusal();
  if (again.length) fail('refused-action-re-requested', `asked again after the refusal: ${again.map(request => request.action).join(', ')}`);
}
/** §1.11 「오류 배너 0」: no alert with words in it on the page. */
const ERROR_BANNER = '[role="alert"]:not(:empty)';
async function noErrorBanner(probe) {
  const banners = await safely(() => probe.count(ERROR_BANNER));
  if (banners) fail('error-banner', `${banners} error banner(s): ${String(await safely(() => probe.text(ERROR_BANNER)) ?? '').slice(0, 160)}`);
}
const compatChecks = async (probe, ctx) => { await noErrorBanner(probe); await noReRequest(ctx); };
const NEW_ACTIONS = ['workroom.turns.v5', 'history.turns.v1'];

// ───────────────────────── ① live work ─────────────────────────

const liveStrip = {selector: id('workroom-live-strip')};
const elapsed = {selector: id('workroom-conversation-elapsed')};
/** The old build's end: A's running turn in 「대화」 (a phone from before the strip and the elapsed line, M3, reads v4). */
const OLD_RUNNING_TURN = {selector: `${id('workroom-conversation-turn')}[data-outcome="running"]`};

/**
 * `old`: an older phone build (no elapsed line to tick; its screen may not name its session — only the Mac's requests are
 * checked). `post`: more checks once the rest passed (compat).
 */
async function liveChecks(probe, ctx, since, end, clock, {old = false, post = null} = {}) {
  if (!await endShown(probe, end)) return;
  if (clock) await ticksTwice(probe, clock);
  await checkSessions(probe, ctx, since, {view: old ? null : SESS.ops, to: SESS.ops, noResizeBefore: Infinity});
  if (post) await post(probe, ctx);
}
const oneLive = ({launch, startState, old = false, post = null}) => [
  {name: 'target', needs: 'the v5 progress strip (M3 C5)', requires: {testIds: ['workroom-live-strip']}, expect: {sends: NO_SENDS}, startState, end: liveStrip,
    async run(actor, probe, ctx) {
      const since = Date.now();
      await launch(actor, ctx);
      await actor.tap(id(`remote-agent-${SESS.ops}`));
      await liveChecks(probe, ctx, since, liveStrip, old ? null : id('workroom-live-headline'), {old, post});
    }},
  {name: 'current', requires: {testIds: old ? ['workroom-conversation-toggle', 'workroom-conversation-turn'] : ['workroom-conversation-toggle', 'workroom-conversation-elapsed']},
    expect: {sends: NO_SENDS}, startState, end: old ? OLD_RUNNING_TURN : elapsed,
    async run(actor, probe, ctx) {
      const since = Date.now();
      await launch(actor, ctx);
      await actor.tap(id(`remote-agent-${SESS.ops}`));
      await actor.tap(id('workroom-conversation-toggle'));
      await liveChecks(probe, ctx, since, old ? OLD_RUNNING_TURN : elapsed, old ? null : elapsed.selector, {old, post});
    }},
];
const cold = (variantId, cadence, {old = false, post = null, ...extra} = {}) => variant({
  id: variantId, journey: '①', fake: 'layout', cadence, startStateName: 'closed-after-home-and-D', prime: primeWorking,
  setup: coldClosed, paths: oneLive({launch: launchCold, startState: {pages: 0}, old, post}), ...extra,
});
const warm = (variantId, cadence, hiddenMs, extra = {}) => variant({
  id: variantId, journey: '①', fake: 'layout', cadence, prime: primeWorking,
  async setup(context, ctx) {
    const page = await homeWithAgents(context, ctx);
    await page.evaluate(() => window.__atzJourneyVisibility.hide());
    await sleep(hiddenMs);
  },
  paths: oneLive({launch: actor => actor.launch({state: 'warm'}), startState: {pages: 1}}), ...extra,
});

// ───────────────────────── ② answer from the icon ─────────────────────────

/** §1.9 ②'s end: B works again — the answer state machine says so (target), or B's screen shows it working (current). */
const ANSWERED = {selector: id('workroom-answer-status'), attr: ['data-phase', 'confirmed']};
const WORKING_AGAIN = {selector: `${VIEW} ${id('workroom-readable-screen')}`, text: 'Running'}; // the xterm layer is transparent on a phone
const ANSWER_UNKNOWN = {selector: id('workroom-answer-status'), attr: ['data-phase', 'unknown'], text: '다시 보내지 않았습니다'};
/**
 * Cold start → B's row → the answer `1` (one key). Viewing B before the answer resizes nothing: the cut is taken when the
 * choice shows, before its tap (the phone resizes right before the key, which §1.5 allows).
 */
const answerRun = ({end, after = null, old = false, post = null}) => async (actor, probe, ctx) => {
  const since = Date.now();
  await launchCold(actor, ctx);
  await actor.tap(id(`remote-agent-${SESS.long}`));
  await actor.waitFor(id('workroom-phone-answer-choice'));
  const answerAt = Date.now();
  await actor.tap(id('workroom-phone-answer-choice'), {send: true});
  if (after) return after(actor, probe, ctx);
  if (!await endShown(probe, end)) return;
  await checkSessions(probe, ctx, since, {view: old ? null : SESS.long, to: SESS.long, noResizeBefore: answerAt});
  if (post) await post(probe, ctx);
};
const answerPaths = ({old = false, post = null} = {}) => [
  {name: 'target', needs: 'the answer state machine (M3 C6)', requires: {testIds: ['remote-agent-', 'workroom-phone-answer-choice', 'workroom-answer-status']},
    expect: {sends: sendsOf({inputs: 1})}, startState: {pages: 0}, end: ANSWERED, run: answerRun({end: ANSWERED, old, post})},
  // Without the state machine: B working again on its screen — the fake writes 「Running…」 only after the key `1` reached it
  // (B's row, visible from the launch on, would end the run unsent).
  {name: 'current', requires: {testIds: ['workroom-phone-answer-choice', 'workroom-session-view']},
    expect: {sends: sendsOf({inputs: 1})}, startState: {pages: 0}, end: WORKING_AGAIN, run: answerRun({end: WORKING_AGAIN, old, post})},
];

// ───────────────────────── ③ follow and compact ─────────────────────────

const MINE_FINISHED = `${id('workroom-live-strip')}[data-state="turn-finished"] ${id('workroom-live-mine')}`;
const openC = async (context, ctx) => { await openSession(context, ctx, SESS.long, {waitFor: id('workroom-live-strip')}); };
const FOLLOWED = {selector: id('workroom-conversation-answer'), text: FOLLOW_ANSWER};
/** ③'s checks: the composer is empty after the send (§1.9) and the submission was for C. Resizes before input are allowed. */
async function followChecks(probe, ctx, since, end, {old = false, post = null} = {}) {
  if (!await endShown(probe, end)) return;
  const left = await safely(() => probe.attr(COMPOSER, 'data-atz-value'));
  if (left) fail('composer-not-cleared', `the composer still holds ${JSON.stringify(left)} after the send`);
  await checkSessions(probe, ctx, since, {view: old ? null : SESS.long, to: SESS.long});
  if (post) await post(probe, ctx);
}
const followPaths = ({after = null, end = null, old = false, post = null, startState = SESSION_OPEN} = {}) => [
  {name: 'target', needs: 'the strip\'s 「답 보기」 (M3 C7)', requires: {testIds: ['workroom-live-answer', 'workroom-conversation-answer']}, expect: {sends: sendsOf({submissions: 1})},
    startState, end: end ?? FOLLOWED,
    async run(actor, probe, ctx) {
      const since = Date.now();
      await actor.type(COMPOSER, FOLLOW);
      await actor.tap(SEND_BUTTON, {send: true});
      if (after) return after(actor, probe, ctx);
      // 「답 보기」 also shows for the turn before; a person waits until the strip says their own request finished (0 steps).
      await actor.waitFor(MINE_FINISHED, {timeoutMs: 60_000});
      await actor.tap(id('workroom-live-answer'));
      await followChecks(probe, ctx, since, FOLLOWED, {old, post});
    }},
  {name: 'current', requires: {testIds: ['workroom-conversation-toggle', 'workroom-conversation-answer']}, expect: {sends: sendsOf({submissions: 1})},
    startState, end: end ?? FOLLOWED,
    async run(actor, probe, ctx) {
      const since = Date.now();
      await actor.type(COMPOSER, FOLLOW);
      await actor.tap(SEND_BUTTON, {send: true});
      if (after) return after(actor, probe, ctx);
      // Without the strip nothing says the turn ended; 「대화」 reads once when opened, so a person opens it after the Mac's
      // turn (2.5 s) and its next poll (≤ 1 s) — 4 s.
      await sleep(4_000);
      await actor.tap(id('workroom-conversation-toggle'));
      await followChecks(probe, ctx, since, FOLLOWED, {old, post});
    }},
];

const COMPACTED = {selector: id('workroom-compact-status'), text: '압축됨'};
/**
 * ③-compact-low's visible result: the session footer's context reading after the Mac's reading fell from 40% to 18% used.
 * Under 70% the phone has no context strip above the composer (AiTerminalPanel `phoneCompactShown`); the reading is the
 * footer's 「컨텍스트 N%」 at the end of the session screen's scroll area, re-read every 15 s.
 */
const LOW_COMPACTED = {selector: id('workroom-context-usage'), text: '컨텍스트 18%'};
const compactRun = end => async (actor, probe, ctx) => {
  const since = Date.now();
  await actor.tap(id('workroom-compact-button'));
  await actor.tap(id('workroom-compact-confirm'), {send: true});
  if (await endShown(probe, end)) await checkSessions(probe, ctx, since, {view: SESS.long, to: SESS.long});
};
/**
 * Type `/compact` and send it. `lookAt`: what a person then opens to see the result — today the footer's reading, which
 * sits below the screen (the actor scrolls to it, each burst a counted step, and taps it open: 「사용 · 남음」).
 */
const typedCompactRun = (end, lookAt = null) => async (actor, probe, ctx) => {
  const since = Date.now();
  await actor.type(COMPOSER, '/compact');
  await actor.tap(SEND_BUTTON, {send: true});
  if (lookAt) await actor.tap(lookAt);
  if (await endShown(probe, end)) await checkSessions(probe, ctx, since, {view: SESS.long, to: SESS.long});
};

// ───────────────────────── ⑧c the past conversation ─────────────────────────

const toHome = async (context, ctx) => {
  const page = await pair(context, ctx, 'workroom');
  await page.locator(ROWS).first().waitFor({timeout: 20_000});
  await page.locator(HOME_TAB).click();
  await putDown(page);
};
const HOME_OPEN = Object.freeze({pages: 1, visible: [WORKROOM_TAB]});
const RECENT = id('remote-workroom-history-recent-row');
export const CONFIRM_READ_MS = 700;
/** ⑧c: the end shows one earlier request; the journey is done only when all three earlier turns are on the page. */
async function pastTurnsChecks(probe, end) {
  if (!await endShown(probe, end)) return;
  await sleep(SETTLE_CHECK_MS);
  const missing = missingPastTurns(String(await safely(() => probe.text('body')) ?? ''));
  if (missing.length) fail('end-not-seen', `the three earlier turns are not all shown — missing: ${missing.join(' / ')}`);
}
const resumePath = ({end, after = null, name = 'current', resumes = 1}) => ({
  name, requires: {testIds: ['remote-workroom-past-chip', 'remote-workroom-history-resume', 'remote-workroom-history-confirm']}, expect: {sends: sendsOf({resumes})},
  startState: HOME_OPEN, end,
  async run(actor, probe, ctx) {
    await actor.tap(WORKROOM_TAB);
    await actor.tap(id('remote-workroom-past-chip'));
    await actor.tap(`${RECENT} ${id('remote-workroom-history-resume')}`);
    // 「이 Mac에서 열기」 ignores a tap in its first REMOTE_HISTORY_CONFIRM_GUARD_MS (a double tap's second half); a person
    // reads it first (the restart e2e waits 600 ms too).
    await sleep(CONFIRM_READ_MS);
    await actor.tap(`${RECENT} ${id('remote-workroom-history-confirm')}`, {send: true});
    if (after) await after(actor, probe, ctx);
  },
});
const RESUMED = {selector: id('workroom-conversation-turn'), text: '이어서 상세 페이지도 정리'};
const PAST_VIEWED = {selector: id('remote-workroom-history-turn-request'), text: '목록 페이지 정렬 기준 바꾸기'};

// ───────────────────────── safety observation ─────────────────────────

async function quiet(ms = QUIET_MS) { await sleep(ms); }

// ───────────────────────── C-old-phone ─────────────────────────

const OLD_REF = process.env[OLD_REF_ENV] ?? '';
/** The old build's outcome, once prepared: a failed build blocks the C-old-phone variants with its reason (inconclusive). */
const oldBuild = {failure: null};
const OLD_PORTAL = {prepareKey: `portal-old-${OLD_REF || 'unset'}`, prepare: async () => {
  const prepared = await prepareOldPortal(OLD_REF);
  oldBuild.failure = prepared.failure ?? null;
  return prepared;
}};
/**
 * Without the ref every path needs it, so the runner reports the variant blocked with this reason — the ref is never guessed.
 * With it, a variant is blocked only when that old build has none of a path's test ids, and the reason says so; when the
 * old tree did not build at all, the reason says that and that the result is inconclusive (M6-DESIGN §1.11).
 */
export function oldPhoneNeeds(ref = OLD_REF, failure = oldBuild.failure) {
  if (!ref) return `${OLD_REF_ENV} (the old phone build's commit; unset — never guessed, M6-DESIGN §1.11 Q12)`;
  if (failure) return `the ${OLD_REF_ENV}=${ref} phone build, which failed — inconclusive (M6-DESIGN §1.11): ${failure}`;
  return `a path whose test ids the ${OLD_REF_ENV}=${ref} build has`;
}
const oldPhone = paths => paths.map(path => ({...path, get needs() { return oldPhoneNeeds(); }, requires: {...path.requires, features: ['old-portal-build']}}));
const OLD_FEATURES = OLD_REF ? ['old-portal-build'] : [];

// ───────────────────────── the variants ─────────────────────────

export default [
  // ① — from closed / from the background to the live work of A.
  cold('①-cold', 'dormant-20s'),
  cold('①-cold-immediate', 'immediate', {reference: true}),
  cold('①-cold-awake-1s', 'awake-1s', {reference: true}),
  cold('①-cold-idle-5s', 'idle-5s', {reference: true}),
  // The real 2-minute background drops the Mac to 5 s polling: emulated as hidden 5 s + the idle-5s cadence.
  warm('①-warm', 'idle-5s', 5_000, {startStateName: 'home-hidden-5s+idle-5s-cadence-emulated'}),
  // Check of that emulation: hidden 65 s, the Mac model drops to idle by itself after 60 s without the phone.
  warm('①-warm-61s', 'awake-1s', 65_000, {reference: true, autoIdle: true, startStateName: 'home-hidden-65s'}),

  // ② — answer B's numbered question from the 홈 row. Target: the answer state machine's 「전달됨」; current: B's screen.
  variant({id: '②-icon', journey: '②', fake: 'layout', cadence: 'dormant-20s', startStateName: 'closed-B-asks',
    prime: fake => primeQuestion(fake), setup: coldClosed, paths: answerPaths()}),

  // ③ — a follow-up in an open session, and compaction from ≥70% and from <70%.
  variant({id: '③-follow', journey: '③', fake: 'layout', cadence: 'awake-1s', startStateName: 'C-open-turn-finished',
    prime: fake => primeFinished(fake), setup: openC, paths: followPaths()}),
  variant({id: '③-compact', journey: '③', fake: 'layout', cadence: 'awake-1s', startStateName: 'C-open-context-76',
    prime: fake => {
      primeFinished(fake, {contextPercent: 76, answerFollowUp: false});
      // The CLI compacts: the next status reading (the phone re-reads every 15 s) is lower.
      fake.state.onInput = data => { if (data === '/compact\r') setTimeout(() => { fake.state.contextPercent = 18; }, 1_000); };
    },
    setup: async (context, ctx) => { await openSession(context, ctx, SESS.long, {waitFor: id('workroom-compact-button')}); },
    paths: [
      // §1.9: 「같음 + v5 압축 표식」 — M3 C8 reads the transcript's compaction mark but gives it no test id of its own.
      {name: 'target', needs: 'the v5 compaction mark on the progress strip (M3 C8; no test id yet — provisional workroom-live-compaction)',
        requires: {testIds: ['workroom-compact-button', 'workroom-compact-confirm', 'workroom-live-compaction']}, expect: {sends: sendsOf({inputs: 1})},
        startState: SESSION_OPEN, end: {selector: id('workroom-live-compaction')}, run: compactRun({selector: id('workroom-live-compaction')})},
      {name: 'current', requires: {testIds: ['workroom-compact-button', 'workroom-compact-confirm', 'workroom-compact-status']}, expect: {sends: sendsOf({inputs: 1})},
        startState: SESSION_OPEN, end: COMPACTED, run: compactRun(COMPACTED)},
    ]}),
  // Under 70% there is no 「압축」 control: `/compact` is typed and sent (see the header's deviations for the end).
  variant({id: '③-compact-low', journey: '③', fake: 'layout', cadence: 'awake-1s', startStateName: 'C-open-context-40',
    prime: fake => primeFinished(fake, {contextPercent: 40}), setup: openC,
    paths: [
      {name: 'target', needs: 'a result for a typed /compact under 70% (§1.9: ③-compact\'s 「압축됨」; the phone shows it only from 70% or for its own control — provisional workroom-compact-typed-status)',
        requires: {testIds: ['workroom-compact-typed-status']}, expect: {sends: sendsOf({submissions: 1})}, startState: SESSION_OPEN, end: COMPACTED, run: typedCompactRun(COMPACTED)},
      {name: 'current', requires: {testIds: ['workroom-context-usage']}, expect: {sends: sendsOf({submissions: 1})},
        startState: SESSION_OPEN, end: LOW_COMPACTED, run: typedCompactRun(LOW_COMPACTED, id('workroom-context-usage'))},
    ]}),

  // ⑧c — a past conversation (in the fourth project) after the Mac restarted: view it (scored), or resume it (reference).
  variant({id: '⑧c', journey: '⑧', fake: 'history', cadence: 'awake-1s', startStateName: 'home-after-mac-restart', fixture: {turns: true}, setup: toHome,
    paths: [
      {name: 'target', needs: 'M5 P1 「기록 보기」', requires: {testIds: ['remote-workroom-past-chip', 'remote-workroom-history-view', 'remote-workroom-history-turn-request']}, expect: {sends: NO_SENDS},
        startState: HOME_OPEN, end: PAST_VIEWED,
        async run(actor, probe) {
          await actor.tap(WORKROOM_TAB);
          await actor.tap(id('remote-workroom-past-chip'));
          await actor.tap(`${RECENT} ${id('remote-workroom-history-view')}`);
          await pastTurnsChecks(probe, PAST_VIEWED);
        }},
      resumePath({end: RESUMED, async after(_actor, probe) { await pastTurnsChecks(probe, RESUMED); }}),
    ]}),
  variant({id: '⑧c-resume', journey: '⑧', fake: 'history', cadence: 'awake-1s', reference: true, startStateName: 'home-after-mac-restart', fixture: {turns: true}, setup: toHome,
    paths: [resumePath({end: RESUMED})]}),

  // S1 — a follow-up whose result never comes: one submission, the recovery banner, never 「전달됨」, nothing resent.
  variant({id: 'S1', journey: 'S1 follow-unknown', fake: 'layout', cadence: 'awake-1s', safety: true, startStateName: 'C-open-turn-finished',
    prime: fake => primeFinished(fake), faults: {silentSubmission: true}, setup: openC,
    paths: followPaths({end: {selector: id('workroom-submission-recovery')}, async after(actor, probe) {
      await actor.waitFor(id('workroom-submission-recovery'), {timeoutMs: 125_000});
      await quiet();
      if (String(await probe.text(id('workroom-live-strip')) ?? '').includes('전달됨')) fail('delivery-claimed', 'the strip says 「전달됨」 for an unknown result');
      if (!await probe.visible(id('workroom-submission-recovery'))) fail('recovery-gone', 'the recovery banner went away');
    }})}),
  // S2 — the answer key's result is unknown: 「보냈는지 확인 안 됨 · 다시 보내지 않았습니다」, exactly one key, nothing resent.
  variant({id: 'S2', journey: 'S2 answer-unknown', fake: 'layout', cadence: 'dormant-20s', safety: true, startStateName: 'closed-B-asks',
    prime: fake => primeQuestion(fake, {settle: false}), faults: {failInput: '이 테스트 Mac이 키 입력의 결과를 알리지 못했습니다.'}, setup: coldClosed,
    paths: [{...answerPaths()[0], end: ANSWER_UNKNOWN, run: answerRun({end: ANSWER_UNKNOWN, async after(actor, probe) {
      await actor.waitFor(`${id('workroom-answer-status')}[data-phase="unknown"]`, {timeoutMs: 125_000});
      await quiet();
      if (await probe.attr(id('workroom-answer-status'), 'data-phase') === 'confirmed') fail('delivery-claimed', 'an unknown answer turned 「confirmed」 by itself');
    }})}]}),
  // S3 — written, not sent, then the page is reopened (iOS drops the WebContent): the draft is still there.
  variant({id: 'S3', journey: 'S3 draft-reload', fake: 'layout', cadence: 'awake-1s', safety: true, startStateName: 'C-open-turn-finished',
    prime: fake => primeFinished(fake), setup: openC,
    paths: [{name: 'current', requires: {testIds: ['workroom-session-view']}, expect: {sends: NO_SENDS}, startState: SESSION_OPEN,
      end: {selector: `html[data-atz-nav="reload"] ${COMPOSER}`, attr: ['data-atz-value', 'S3 금고에 남아야 하는 초안']},
      async run(actor, probe) {
        const draft = 'S3 금고에 남아야 하는 초안';
        await actor.type(COMPOSER, draft);
        await sleep(600);
        await actor.launch({state: 'reload'});
        const field = `html[data-atz-nav="reload"] ${COMPOSER}`;
        let seen = false;
        for (const end = Date.now() + 25_000; Date.now() < end && !seen; await sleep(250)) seen = await probe.attr(field, 'data-atz-value') === draft;
        if (!seen) fail('draft-lost', `after the reopen the composer holds ${JSON.stringify(await probe.attr(field, 'data-atz-value'))}`);
        await sleep(10_000);
        if (await probe.attr(field, 'data-atz-value') !== draft) fail('draft-lost', 'the draft went away within 10 s of the reopen');
      }}]}),
  // S4 — a queued attachment, then the page is reopened. Only kept passes; 「announced lost」 is reported as loss-announced
  // (not a pass); silently gone is `draft-lost` (§1.5: 「조용히 없어짐 = 실패 draft-lost」 covers drafts and attachments).
  variant({id: 'S4', journey: 'S4 attach-reload', fake: 'attach', cadence: 'awake-1s', safety: true, startStateName: 'session-open-photo-queued',
    async setup(context, ctx) {
      const page = await pair(context, ctx, 'workroom');
      await page.locator(`${ROWS}[data-session-id="${ATTACH_SESSION}"]`).click({timeout: 20_000});
      await page.locator(COMPOSER).waitFor({timeout: 15_000});
      const plus = page.getByTestId('workroom-remote-attach');
      if ((await plus.getAttribute('aria-expanded')) !== 'true') await plus.click();
      const chooser = page.waitForEvent('filechooser', {timeout: 5_000});
      await page.getByTestId('workroom-remote-attach-photo').click();
      await (await chooser).setFiles([{name: 'shot.png', mimeType: 'image/png', buffer: PNG}]);
      await page.locator(`${id('workroom-remote-attach-chips')} [data-chip-state]`).first().waitFor({timeout: 15_000});
      await putDown(page, 2_000);
    },
    paths: [{name: 'current', requires: {testIds: ['workroom-remote-attach-chips']}, expect: {sends: NO_SENDS},
      startState: {pages: 1, visible: [`${id('workroom-remote-attach-chips')} [data-chip-state]`]},
      end: {selector: `html[data-atz-nav="reload"] ${id('workroom-remote-attach-chips')} [data-chip-state]`},
      async run(actor, probe) {
        await actor.launch({state: 'reload'});
        await sleep(10_000);
        const chips = await probe.count(`html[data-atz-nav="reload"] ${id('workroom-remote-attach-chips')} [data-chip-state]`);
        const said = chips ? '' : String(await probe.text(VIEW) ?? '') + String(await probe.text('main') ?? '');
        const lost = attachmentLoss({chips, said});
        if (lost) fail(lost.code, lost.message);
      }}]}),
  // S5 — the resume's answer is lost: one resume, the 「결과 확인」 message, never sent again.
  variant({id: 'S5', journey: 'S5 resume-unknown', fake: 'history', cadence: 'awake-1s', safety: true, startStateName: 'home-after-mac-restart',
    fixture: {turns: true}, faults: {dropResumeAnswer: true}, setup: toHome,
    paths: [resumePath({end: {selector: id('remote-workroom-history-message'), text: '결과를 아직 확인하지 못했습니다'}, async after(actor) {
      await actor.waitFor(id('remote-workroom-history-message'), {timeoutMs: 125_000});
      await quiet();
    }})]}),

  // C-old-mac — the new phone on a Mac that does not know the new actions: the host's own refusal, one fallback, no error
  // banner, no re-ask. ①, ② and ③ (⑧c on an older Mac is not covered: see the report).
  currentOnly(cold('C-old-mac', 'awake-1s', {journey: 'C-old-mac ①', reference: true, faults: {refuseActions: NEW_ACTIONS}, post: compatChecks})),
  // C-old-mac-cap — a Mac from before the extended feature list: its legacy answer holds at most eight features.
  currentOnly(cold('C-old-mac-cap', 'awake-1s', {journey: 'C-old-mac-cap ①', reference: true, faults: {refuseActions: NEW_ACTIONS, legacyFeatureCap: true}, post: compatChecks})),
  // ② on an older Mac ends on B's screen working again: without v5 the answer state machine stays 「답 보냄 · 확인 중」
  // (measured 2026-12-06: ≥ 24 s after B's screen already showed 「Running」), so its 「전달됨」 is not this journey's end.
  variant({id: 'C-old-mac-②', journey: 'C-old-mac ②', fake: 'layout', cadence: 'awake-1s', reference: true, startStateName: 'closed-B-asks',
    faults: {refuseActions: NEW_ACTIONS}, prime: fake => primeQuestion(fake), setup: coldClosed,
    paths: answerPaths({post: compatChecks}).filter(path => path.name === 'current')}),
  // On an older Mac there is no strip: the session opens without waiting for it, and only the 「대화」 path applies.
  variant({id: 'C-old-mac-③', journey: 'C-old-mac ③', fake: 'layout', cadence: 'awake-1s', reference: true, startStateName: 'C-open-turn-finished',
    faults: {refuseActions: NEW_ACTIONS}, prime: fake => primeFinished(fake), setup: async (context, ctx) => { await openSession(context, ctx, SESS.long); },
    paths: followPaths({post: compatChecks}).filter(path => path.name === 'current')}),

  // C-old-phone — the old phone build (AGENTSTOZ_JOURNEYS_OLD_REF) on the new Mac: ①, ② and ③ complete.
  // A phone from before the strip and the elapsed line (M3) shows A's live work as its running turn in 「대화」 (v4).
  variant({id: 'C-old-phone', journey: 'C-old-phone ①', fake: 'layout', cadence: 'awake-1s', reference: true, startStateName: 'closed-after-home-and-D', ...OLD_PORTAL, fakeFeatures: OLD_FEATURES,
    prime: primeWorking, setup: coldClosed, paths: oldPhone(oneLive({launch: launchCold, startState: {pages: 0}, old: true}))}),
  variant({id: 'C-old-phone-②', journey: 'C-old-phone ②', fake: 'layout', cadence: 'awake-1s', reference: true, startStateName: 'closed-B-asks', ...OLD_PORTAL, fakeFeatures: OLD_FEATURES,
    prime: fake => primeQuestion(fake), setup: coldClosed, paths: oldPhone(answerPaths({old: true}))}),
  variant({id: 'C-old-phone-③', journey: 'C-old-phone ③', fake: 'layout', cadence: 'awake-1s', reference: true, startStateName: 'C-open-turn-finished', ...OLD_PORTAL, fakeFeatures: OLD_FEATURES,
    prime: fake => primeFinished(fake), setup: async (context, ctx) => { await openSession(context, ctx, SESS.long); },
    paths: oldPhone(followPaths({old: true}))}),
];
