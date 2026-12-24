// What the phone says in states that are not errors and not "all good" (production audit 2026-10-16).
// Each case drives the real portal bundle with a real E2EE fake Mac behind a fake relay, as
// tests/remote-phone-offline.e2e.mjs does, and checks the words and tones on the screen:
//   silent-mac       — a Mac that stopped answering is not 「연결됨」 with a green check, and the stale-pairing card
//                      names a control that exists (the tab × went away in 7e1642e2)
//   list-loading     — the workroom does not say 「실행 중인 작업 세션이 없습니다」 before the first list answers, nor
//                      「…확인하고 있습니다」 when no list is being asked (no Mac)
//   community-states — no 「Mac 앱 업데이트 필요」 when no Mac is connected, or while the Mac's features are unknown
//   community-failure — a community gate refusal the Mac sent names that Mac, not 「이 기기」 (this phone), and the next step;
//                      the phone's own 「이 기기」 sentences stay as they are (M1, 2026-11-05)
//   member-timeout   — a slow membership check is the network's card (no raw code, no migrations) and recovers;
//                      a verified page is kept through it
//   action-copy      — confirms and notices are sentences per action, not 「Pull 기능을 실행할까요?」/「Pull 요청을 완료」
//   ops-dates        — one Korean date format, also on an English-region phone
//   korean-labels    — no 「MAC APPROVAL REQUIRED」 or 「PROJECT」 badge
//   community-rooms  — the phone's one 「아젠투지 대화」 (the Mac's 「전체방 + 기기별 방」) from the same closed DTO: one chip per
//                      device without the endpoint suffix, a device room leads with 「<기기>에 작업 맡기기」 (that device's
//                      channel) and shows its lines, a device that joins gets a chip and one that left keeps its room without
//                      an action (2026-11-08)
//   rooms-newest-line — opening 「아젠투지 대화」 on iPhone 17 puts the room's newest line above the 「아젠투지 호출」 dock and the tab
//                      bar; a later line moves only the room's box, not the page (2026-11-09)
//   rooms-ask-all    — 전체방's one composer is the Mac's 「모든 OPS에 묻기」: a question goes to the connected Mac under an ID the
//                      phone keeps (an unknown outcome is asked again under the same ID), each device's answer is its own line
//                      in a card placed by time among the room's lines, the field is 16px and the idle dock steps aside
//                      while typing; an older Mac shows no composer and no error (2026-11-09)
//   rooms-own-mac    — a Mac without an OPS scope, or one outside the community, still offers 「작업 맡기기」 on the connected
//                      Mac's own channel in 「아젠투지 대화」 (the old 「커뮤니티」 pane always had it; review 2026-11-09)
//   records-checking — 기록 → 공통기억 on a current Mac whose extended feature answer has not come in says 「확인하는 중」, not
//                      「Mac 앱을 업데이트」, and a reopened page asks again instead of keeping the legacy list (2026-11-01)
//   remote-work      — 「작업」 on a synced project row opens that project's 워크룸 on the Mac that has it; a name no Mac has
//                      says so with the list filtered to it — never 「작업 기기와 해당 프로젝트를 선택하세요」 (2026-11-08)
//   workroom-community-only — an iPhone paired through the community only: 원격 작업 says what the community opens (not the Workroom), shows the
//                      Mac's real steps for the one-time direct connection and one scan button (the existing scanner); signed
//                      out, the sign-in comes first; an app that does not report the enrollment keeps the old guide (2026-12-06)
//   workroom-recheck — the no-direct-Mac guide keeps its open 「이미 등록한 Mac이 있나요?」 through 「저장된 워크룸 연결 다시 확인」 and
//                      says what it found in place; the note says the other tabs work; 「더보기」 names only what it holds (wave 2 HT-01/02/03)
//   screen-workroom-states — a Screen-registered Mac on the iPhone app: 가능 / not-enabled / screen-off / safety-not-ready / 업데이트
//                      필요 / held / 멈춤 / 끝 in their own words, and no relay fallback line while it opens (design §6.1, 2026-12-07)
//   projects-device-loading — 프로젝트·폴더 with no Mac: the remembered device and one loading line while the device list loads (no
//                      「기기 선택」/「0개 프로젝트」), 「워크룸으로 이동」, and the picker's case, scroll cue, stale mark and outside tap (3921)
//   no-mac-next-step — with no Mac, 현황's segments and 기록 → 내가 한 말 each offer 「워크룸에서 Mac 연결하기」 (opens 워크룸), and 기록
//                      opens on 장기기억 until the person picks a source (3921 HT-07)
//   paired-records-default — with a paired Mac, a reload on 기록 keeps 내가 한 말 while the Mac reconnects (HT-07 review)
//   home-status      — Home (402×874, iPhone 17 Pro) says where things stand in one line with one next step, lists the Mac
//                      with one 「열기」, repeats no bottom tab, shows the offline banner too, and the 6-digit wait and the
//                      no-Mac case name their next step (phone audit 2026-11-08)
//   usage-tab        — 사용량 (PLAN §11 M1): every registered account is a card with a 5시간 and a 7일 bar under its CLI, the
//                      bar reads used percent, nothing scrolls sideways at 390px with six tabs; an older Mac that refuses
//                      `usage.limits` gets the weekly card it always had and one line on what an update adds (2026-11-29)
//   agents-saved-first — a cold open of 홈 draws the 「에이전트」 list this Mac gave last time at once, marked as saved, without
//                      titles and not pressable; the Mac's answer replaces it; a reopen whose saved project id the Mac
//                      refuses (S5 hint) keeps the saved list with no error; disconnecting that Mac forgets it (2026-11-24)
//   older-mac-reopen — a reopened phone on a Mac without workspace-v1: the extended probe the screen waits on goes right
//                      after the connect path (under the gate's 4 s), the sweep follows, and the older feeds show (2026-12-05)
//   cold-path-timeline — a reopened phone (홈, saved list) marks its cold stages in order (atz:cold:saved → projects/live →
//                      tappable, then workroom-list) and asks the Mac in the cold-start order (「에이전트」 with the saved id,
//                      page 0, then the extended probe, roots and the weekly card); times are printed, never asserted.
//                      REPEAT=30 runs the reopen 30 times with a jittered Mac and needs 29 of 30 (GOAL:47, M6 stage) (2026-12-05)
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no real
// network, no 3001, no live Supabase.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-copy-states.e2e.mjs <dir> [chromium|webkit] [case] [screenshotDir]
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlProtocol.ts';
import { REMOTE_COLD_REST_AFTER_PROJECTS_MS } from '../src/remoteColdStart.ts';
import { communityControlFailureText } from '../src/communityControlFailureText.ts';
import { BOT_SEND_UNKNOWN_TEXT } from '../src/remoteBotChatText.ts';
import {
  SCREEN_WORKROOM_OUT_OF_REACH_BANNER, SCREEN_WORKROOM_PAUSED_BANNER, STORED_CONNECTIONS_RECHECKED_NONE, WORKROOM_COMMUNITY_STILL_WORKS, WORKROOM_DIRECT_NEEDED_TITLE,
  WORKROOM_DIRECT_NEEDED_WHY, WORKROOM_DIRECT_PAIRING_STEPS, screenWorkroomOpenFailureText, workroomViewOnlyNote,
} from '../src/remoteControlScreenText.ts';
import { screenWorkroomHostId } from '../src/screenWorkroomDirectProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../src/remoteControlRelayContract.ts';
import {
  decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto.ts';

// On a phone the 원격 작업 pane buttons sit behind 「더 보기」 after the sessions (w11): opened first when closed.
const openMore = async page => {
  const toggle = page.getByTestId('remote-workroom-more-toggle');
  if (await toggle.count() && await toggle.isVisible() && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
};
/** A phone's one project list is the 「프로젝트·폴더」 tab: the connected Mac's live list (2026-11-24). */
const openProjectList = async page => {
  await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
  await page.getByTestId('remote-project-source-live').waitFor({ state: 'visible', timeout: 15_000 });
};
// A tap that starts before a layout move and ends after it is pressed on one thing and released on another, so nothing is
// clicked. Right after 「연결됨」 the 원격 작업 header still settles: the Mac tabs row leaves about 15 ms after 「더 보기」 opens and
// moves 「아젠투지 대화」 up 38px (measured 2026-12-07). rooms-burst-catch-up lost that tap once under load — no rooms, and
// 30 s later no 'room-report-1'. Aim only at a control that has stood still for a moment, as a finger would.
const tapWhenStill = async locator => {
  await locator.waitFor({ state: 'visible', timeout: 15_000 });
  await locator.evaluate(el => new Promise((resolve, reject) => {
    const end = performance.now() + 10_000;
    let at = '', since = 0;
    const look = () => {
      const r = el.getBoundingClientRect(), now = performance.now(), here = `${Math.round(r.left + scrollX)},${Math.round(r.top + scrollY)}`;
      if (here !== at) { at = here; since = now; }
      if (el.isConnected && now - since >= 300) resolve();
      else if (now > end) reject(new Error(`${el.dataset.testid ?? el.tagName} kept moving or left the page for 10 s`));
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }));
  await locator.click();
};
// On a phone the rooms button sits in the folded 「더보기」: wait for that toggle first. Right after `connected` it may not be drawn
// yet, and openMore would then skip it and leave the rooms button hidden (a WebKit flake, 2026-11-09).
const openRooms = async page => {
  const more = page.getByTestId('remote-workroom-more-toggle');
  await more.waitFor({ state: 'visible', timeout: 15_000 });
  if ((await more.getAttribute('aria-expanded')) === 'false') await tapWhenStill(more);
  await tapWhenStill(page.getByTestId('remote-rooms-toggle'));
};

const root = resolve(process.argv[2] || 'dist-portal');
const ENGINE = process.argv[3] === 'webkit' ? webkit : chromium;
const ONLY = process.argv[4] || '';
const shots = process.argv[5] || '';
import {
  DAY, PAGE, SESSION_ID, SUPABASE, decoder, encoder, fixtureMac, ids, openPortal as openFixturePortal, project, sleep,
} from './fixtures/remote-phone/copy-states.mjs';
const openPortal = (browser, mac, options = {}) => openFixturePortal(browser, mac, { ...options, root, dialogs: 'accept' });

const text = async l => (await l.textContent())?.trim() ?? '';
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
const connected = page => page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 20_000 });
// WebKit reports an old document's in-flight fixture RPC as a page error on navigation. The relay polls about once a second, so
// any reload can catch one (rooms-original-question-after-reload failed 1 of 12 WebKit runs on 2026-12-06 with only this error).
// Only that exact report is set aside, only in WebKit and only across the reload: an error before it, or any other error, still fails.
async function reloadPage(page, errors, options) {
  assert.deepEqual(errors.splice(0), []);
  await page.reload(options);
  for (const error of errors.splice(0)) {
    assert.ok(ENGINE === webkit && /^\/fixture-offline\.supabase\.co\/rest\/v1\/rpc\/portmgr_remote_control_controller_\w+ due to access control checks\.$/.test(error), error);
  }
}

const results = [];
async function scenario(name, body) {
  if (ONLY && ONLY !== name) return;
  const started = Date.now();
  try { await body(); results.push({ name, ok: true, ms: Date.now() - started }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, ok: false, error: String(error?.message ?? error) }); console.log(`FAIL ${name}\n  ${String(error?.message ?? error).split('\n').join('\n  ')}`); }
}

const browser = await ENGINE.launch();
try {
  await scenario('workroom-vault-recovery', async () => {
    const mac = await fixtureMac({ noPairing: true });
    const originalClaim = mac.rpc.portmgr_remote_control_claim_pairing;
    let claims = 0;
    mac.rpc.portmgr_remote_control_claim_pairing = args => { claims++; return originalClaim(args); };
    const { context, page, openPage, errors } = await openPortal(browser, mac);
    try {
      await page.getByTestId('remote-view-only').waitFor();
      assert.equal(await page.getByTestId('remote-view-only-scan').count(), 1);
      await page.close();
      // Fault only enumeration. The fixture retains the real IndexedDB stores and non-extractable keys.
      await context.addInitScript(() => {
        window.blockedVaults = new Set(JSON.parse(sessionStorage.getItem('blocked-vaults') || '["session"]'));
        const cursor = IDBObjectStore.prototype.openCursor;
        IDBObjectStore.prototype.openCursor = function (...args) {
          const name = this.transaction.db.name;
          for (const store of window.blockedVaults) {
            if (name === 'agentstoz-remote-control-' + store + '-v1') throw new DOMException('Suspended', 'UnknownError');
          }
          return cursor.apply(this, args);
        };
      });
      const work = await openPage(mac.pairingUrl('?tab=workroom'));
      const reopen = () => reloadPage(work, errors);
      // A session-store failure must not bury a healthy bootstrap.
      await connected(work);
      assert.equal(claims, 1);
      const partial = work.getByText('저장된 워크룸 연결 일부를 확인하지 못했습니다.', {exact:false});
      await partial.waitFor();
      await work.evaluate(() => sessionStorage.setItem('blocked-vaults', '["session","bootstrap"]'));
      await reopen();
      await work.getByTestId('remote-vault-unavailable').waitFor();
      assert.equal(await work.getByTestId('remote-view-only').count(), 0);
      assert.equal(await work.getByTestId('remote-portal-scan').count(), 0);
      await work.evaluate(() => window.blockedVaults.delete('session'));
      await work.getByRole('button', {name:'저장된 워크룸 연결 다시 확인'}).click();
      // Conversely, an unreadable bootstrap must not prevent resuming an approved session.
      await connected(work);
      await partial.waitFor();
      await work.evaluate(() => window.blockedVaults.clear());
      await work.getByRole('button', {name:'저장된 워크룸 연결 다시 확인'}).click();
      await partial.waitFor({state:'detached'});
      await connected(work);
      await work.evaluate(() => sessionStorage.setItem('blocked-vaults', '[]'));
      mac.state.memberHangMs = 1800;
      await reopen();
      await work.getByRole('heading', {name:'보안 연결을 확인하고 있습니다'}).waitFor();
      assert.equal(await work.getByTestId('remote-portal-scan').count(), 0, 'pending authentication is not a new pairing');
      await connected(work);
      await context.setOffline(true);
      await work.getByTestId('remote-phone-offline').waitFor();
      assert.equal(await work.getByTestId('remote-portal-scan').count(), 0);
      assert.equal(await work.getByTestId('remote-view-only').count(), 0);
      await openMore(work);
      await work.locator('.workspace-connection-details summary').click();
      await work.getByTestId('remote-portal-scan-more').waitFor();
      await context.setOffline(false);
      await connected(work);
      assert.equal(claims, 1, 'local rechecks, offline and reloads kept the original pairing');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('silent-mac', async () => {
    const mac = await fixtureMac();
    const { page, context, dialogs, answer, errors } = await openPortal(browser, mac);
    try {
      await connected(page);
      const pill = page.getByTestId('remote-connection-state');
      const liveness = page.getByTestId('remote-host-liveness');
      assert.match(await pill.getAttribute('class'), /remote-state--online/);
      // The Mac stops stamping the relay (asleep, quit, or this phone holds an old host identity).
      mac.state.hostLastSeenAt = () => new Date(Date.now() - 10 * 60_000).toISOString();
      await page.waitForFunction(() => /응답 없음/.test(document.querySelector('[data-testid="remote-host-liveness"]')?.textContent ?? ''), null, { timeout: 15_000 });
      await page.getByTestId('remote-stale-pairing').waitFor();
      const pillText = await text(pill);
      assert.notEqual(pillText, '연결됨', 'the pill does not say 연결됨 beside 「10분째 응답 없음」');
      assert.match(pillText, /응답 없음/);
      assert.match(await pill.getAttribute('class'), /remote-state--mac-silent/);
      assert.match(await page.locator('.remote-host-dot').first().getAttribute('class'), /remote-host-dot--mac-silent/);
      assert.equal(await page.getByTestId(`remote-host-tab-${ids.host}`).getAttribute('title'), `테스트 Mac · ${pillText}`);
      assert.match(await text(page.getByTestId('remote-host-tab-mac-silent')), /응답 없음/);
      assert.equal(await liveness.getAttribute('data-reach'), 'mac-silent', 'the liveness line is the warning tone');
      assert.doesNotMatch(await page.locator('[data-testid="remote-host-liveness"] svg').getAttribute('class'), /circle-check/, 'no green check beside 「응답 없음」');
      // The card names controls that exist: the tab × was removed (7e1642e2).
      const card = page.getByTestId('remote-stale-pairing');
      assert.doesNotMatch(await text(card), /×/);
      assert.equal(await page.locator('.remote-host-tab button').count(), 1, 'the tab still has only its select chip');
      const disconnect = card.getByTestId('remote-stale-pairing-disconnect');
      await disconnect.waitFor();
      answer('dismiss');
      await disconnect.click();
      await sleep(300);
      const asked = dialogs.at(-1)?.message ?? '';
      assert.match(asked, /연결만 해제할까요/, `the card's button asks first: ${asked}`);
      assert.equal(await page.locator('.remote-host-tab').count(), 1, 'declining keeps the Mac');
      // The settings summary names where the QR comes from: the Mac, not 「이 기기」 (this phone).
      const summary = await text(page.getByTestId('remote-connection-settings'));
      assert.doesNotMatch(summary, /이 기기에서 새 QR/);
      assert.match(summary, /Mac에서 새 QR/);
      await shot(page, `silent-mac-${ENGINE.name()}`);
      // Back to answering: back to 연결됨.
      mac.state.hostLastSeenAt = () => new Date().toISOString();
      await connected(page);
      assert.equal(await liveness.getAttribute('data-reach'), 'checked');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('list-loading', async () => {
    for (const withSession of [true, false]) {
      const mac = await fixtureMac({ withSession });
      // ?tab=workroom opens the Workroom itself (w11): its first list is slow from the start.
      mac.state.listDelayMs = 3_000;
      const { page, context } = await openPortal(browser, mac);
      try {
        await connected(page);
        await openMore(page);
        // A phone opens 워크룸 on its sessions; 「대화 세션」 is offered only as the way back from another pane (2026-11-24).
        assert.equal(await page.getByRole('button', { name: '대화 세션', exact: true }).count(), 0, '더 보기 offers no button for the pane already shown');
        const seen = [];
        for (let i = 0; i < 40; i += 1) {
          const noSessions = await page.getByTestId('workroom-remote-no-sessions').count();
          const loading = await page.getByTestId('workroom-remote-sessions-loading').count();
          const tabs = await page.locator('.ai-terminal-tab').count();
          const count = await page.getByTestId('workroom-session-count').first().textContent().catch(() => null);
          seen.push({ noSessions, loading, tabs, count });
          if (tabs || (!withSession && noSessions)) break;
          if (i === 3) await shot(page, `list-loading-${ENGINE.name()}`);
          await sleep(250);
        }
        assert.ok(seen.length > 4, 'the list reply really was slow');
        const before = seen.slice(0, -1);
        assert.ok(before.every(s => s.noSessions === 0), `no 「실행 중인 작업 세션이 없습니다」 before the first list answers: ${JSON.stringify(before.slice(0, 4))}`);
        assert.ok(before.some(s => s.loading === 1), 'a loading line is shown meanwhile');
        // No 「작업 세션 0」 before the Mac answered (iPhone, 2026-11-23).
        assert.ok(before.filter(s => s.loading === 1).every(s => s.count === null || s.count === '…'), `no session count while loading: ${JSON.stringify(before.slice(0, 4))}`);
        if (withSession) {
          assert.equal(seen.at(-1).tabs, 1, 'the running session appears');
        } else {
          assert.equal(seen.at(-1).noSessions, 1, 'an empty answer then says there are none');
          assert.match(await text(page.getByTestId('workroom-remote-no-sessions')), /실행 중인 작업 세션이 없습니다/);
        }
        assert.equal(await page.getByTestId('workroom-remote-sessions-loading').count(), 0, 'and the loading line is gone');
      } finally { await context.close(); }
    }
    // No Mac paired: the panel sends no list, so it must not say it is checking one (review 2026-10-16: the line
    // stayed up forever above 「작업할 기기를 연결하세요」).
    {
      const mac = await fixtureMac({ noPairing: true });
      const { page, context } = await openPortal(browser, mac);
      try {
        await openMore(page);
        // A phone opens 워크룸 on its sessions; 「대화 세션」 is offered only as the way back from another pane (2026-11-24).
        assert.equal(await page.getByRole('button', { name: '대화 세션', exact: true }).count(), 0, '더 보기 offers no button for the pane already shown');
        await page.getByTestId('remote-view-only').waitFor({ timeout: 10_000 });
        await sleep(2_500);
        // T6 (2026-11-30): the connect guide comes first on 워크룸 and carries the tab's one QR button — it stood under an
        // empty session card with the same button repeated at the top.
        const order = await page.evaluate(() => {
          const guide = document.querySelector('[data-testid="remote-view-only"]'), card = document.querySelector('.remote-workroom-content');
          const scans = [...document.querySelectorAll('button')].filter(b => /QR 스캔/.test(b.textContent || '') && b.getClientRects().length && !b.closest('[hidden]'));
          return { guideFirst: !card || !!(guide.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING), scans: scans.length };
        });
        assert.ok(order.guideFirst, 'the connect guide is visible on the workroom tab');
        assert.equal(await page.locator('.remote-workroom-content').count(), 0, 'there is no session panel without a direct Mac');
        assert.equal(await page.getByRole('button', {name:'작업 세션 새로고침',exact:true}).count(), 0, 'the connection guide owns the available recovery actions');
        assert.equal(order.scans, 1, `one QR button on the 워크룸 tab, in the guide (${order.scans})`);
        assert.equal(await page.getByTestId('remote-view-only-scan').count(), 1);
        assert.equal(await page.getByTestId('workroom-remote-sessions-loading').count(), 0,
          'no 「…작업 세션을 확인하고 있습니다」 when nothing is being checked');
        assert.equal(await page.getByTestId('workroom-remote-no-sessions').count(), 0, 'nor 「없습니다」 — nothing was listed');
        await shot(page, `list-loading-no-mac-${ENGINE.name()}`);
      } finally { await context.close(); }
    }
  });

  await scenario('records-checking', async () => {
    // A current Mac: the legacy eight never carry 공통기억 (goal-common-memory-v1); the extended answer fails once.
    const legacy = ['workspace-v1', 'meta-memory-v1'];
    const mac = await fixtureMac({ features: legacy, extendedFeatures: [...legacy, 'goal-common-memory-v1', 'device-memory-v1'], extendedFailures: 1 });
    const { page, context, errors } = await openPortal(browser, mac);
    const openCommon = async () => {
      await page.locator('.workspace-navigation [data-workspace-tab="records"]').click();
      await page.getByRole('group', { name: '기록 종류' }).getByRole('button', { name: '공통기억', exact: true }).click();
      return page.getByTestId('remote-cloud-common-memory');
    };
    try {
      await connected(page);
      const panel = await openCommon();
      await page.waitForFunction(() => /확인하는 중/.test(document.querySelector('[data-testid="remote-cloud-common-memory"]')?.textContent ?? ''), null, { timeout: 10_000 })
        .catch(async error => { throw new Error(`${error.message}\n${await text(panel)}`); });
      assert.doesNotMatch(await text(panel), /업데이트/, 'a current Mac is not told to update');
      await shot(page, `records-checking-${ENGINE.name()}`);
      // Reopened (an iPhone app back from the background): the stored legacy list is not the last word.
      await reloadPage(page, errors);
      // The pill lives on 원격 작업; the reopened page may land elsewhere, so the panel's own words are the check.
      const reopened = await openCommon();
      await page.waitForFunction(() => /연결한 Mac: 테스트 Mac/.test(document.querySelector('[data-testid="remote-cloud-common-memory"]')?.textContent ?? ''), null, { timeout: 25_000 })
        .catch(async error => { throw new Error(`${error.message}\n${await text(reopened)}`); });
      assert.doesNotMatch(await text(reopened), /업데이트하면/);
      assert.ok(mac.state.messages.filter(m => m.action === 'protocol.capabilities.extended').length >= 2, 'the extended manifest was asked again');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('community-states', async () => {
    // No Mac paired: not 「Mac 앱 업데이트 필요」.
    {
      const mac = await fixtureMac({ noPairing: true });
      const { page, context } = await openPortal(browser, mac);
      try {
        await openMore(page);
        await page.getByTestId('remote-rooms-toggle').click();
        await page.getByTestId('remote-community-offline').waitFor({ timeout: 15_000 });
        assert.equal(await page.getByTestId('remote-community-update-required').count(), 0);
        assert.match(await text(page.getByTestId('remote-community-offline')), /Mac에 연결하면/);
        await shot(page, `community-no-mac-${ENGINE.name()}`);
      } finally { await context.close(); }
    }
    // Connected, but the features probe did not get an answer: checking, not 「update required」.
    {
      const mac = await fixtureMac({ capabilityFailures: 4, features: [] });
      const { page, context } = await openPortal(browser, mac);
      try {
        await connected(page);
        await openMore(page);
        await page.getByTestId('remote-rooms-toggle').click();
        await page.getByTestId('remote-community-checking').waitFor({ timeout: 5_000 }).catch(async error => {
          throw new Error(`${error.message}\n${(await page.locator('[data-testid^="remote-community"]').allTextContents()).join(' | ')}`);
        });
        assert.equal(await page.getByTestId('remote-community-update-required').count(), 0, 'unknown is not old');
      } finally { await context.close(); }
    }
    // A Mac that answered without the workspace feature is the one to update.
    {
      const mac = await fixtureMac({ features: [] });
      const { page, context } = await openPortal(browser, mac);
      try {
        await connected(page);
        await openMore(page);
        await page.getByTestId('remote-rooms-toggle').click();
        await page.getByTestId('remote-community-update-required').waitFor({ timeout: 10_000 });
        assert.equal(await page.getByTestId('remote-community-checking').count(), 0);
      } finally { await context.close(); }
    }
  });

  await scenario('community-failure', async () => {
    const refusal = communityControlFailureText('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED', 'agent');
    assert.ok(refusal?.startsWith('이 기기에 '), 'the Mac sentence this case relies on');
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], communityError: refusal });
    const { page, context } = await openPortal(browser, mac);
    try {
      await connected(page);
      await openMore(page);
      await page.getByTestId('remote-rooms-toggle').click();
      const alert = page.getByTestId('remote-community-error');
      await alert.waitFor({ timeout: 15_000 }).catch(async error => {
        throw new Error(`${error.message}\n${(await page.locator('[data-testid^="remote-community"]').allTextContents()).join(' | ')}`);
      });
      const said = await text(alert);
      assert.match(said, /^연결한 Mac\(테스트 Mac\)에 「에이전트 통신」 기능이 승인되지 않았습니다\./, said);
      assert.match(said, /그 Mac의 AgentsToZ Viewer 「커뮤니티 기기 등록·승인」에서 「에이전트 통신」을 요청하고 관리 기기에서 승인하세요\./, said);
      assert.doesNotMatch(said, /이 기기|Cloudflare/, said);
      await shot(page, `community-failure-${ENGINE.name()}`);
    } finally { await context.close(); }
  });

  await scenario('project-catalog-retry', async () => {
    const mac = await fixtureMac({initialCatalogIncomplete: true, project: {role: 'ops'}, features: ['workspace-v1'],
      community: {inside: false, devices: [], messages: []}});
    mac.state.failProjectList = true;
    const {page, context, errors} = await openPortal(browser, mac);
    try {
      await connected(page).catch(async error => {
        throw new Error(`${error.message} · connection=${await page.getByTestId('remote-connection-state').allTextContents()} · browser=${errors.join(', ')} · UI=${(await page.locator('body').innerText()).slice(0, 800)}`);
      });
      await openRooms(page);
      const stalled = page.getByTestId('remote-community-ops-stalled');
      await stalled.waitFor({timeout: 40_000});
      assert.equal(await page.getByTestId('remote-community-ops-missing').count(), 0);
      mac.state.requireFirstPage = true;
      mac.state.failProjectList = false;
      const messagesBeforeRetry = mac.state.messages.length;
      await stalled.getByRole('button', {name:'다시 시도'}).click();
      await page.getByTestId('remote-community-state').waitFor({timeout:20_000});
      assert.equal(await stalled.count(), 0);
      assert.deepEqual(mac.state.messages.slice(messagesBeforeRetry).filter(message=>message.type==='action.request' && message.action==='projects.list').map(message=>message.page).slice(-2), [0,1]);
    } finally { await context.close(); }
  });

  await scenario('mobile-bot-chat', async () => {
    const id='bot_'+ 'c'.repeat(24);
    const initialId='chat_previous';
    const first={id:initialId,title:'Mac에서 시작한 대화',revision:3,state:'completed'};
    let conversation=first,sent=[],failOnce=true;
    const messages=[{id:'message_previous',seq:1,role:'assistant',kind:'result',text:'Mac에서 남긴 답변',delivery:'written'}];
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],extendedFeatures:['workspace-v1'],community:{devices:[],messages:[]},requestAlerts:true,botChat:(body,requestId)=>{
      switch(body.kind){
        case 'availability':return {kind:body.kind};
        case 'list':return {kind:body.kind,bots:[{id,name:'모바일 운영 봇',agent:'claude',enabled:true,repliesInChat:true}],nextOffset:null};
        case 'conversations':return {kind:body.kind,conversations:[conversation],nextOffset:null};
        case 'receipt':return {kind:body.kind,delivery:sent.includes(body.requestId)?'written':'missing'};
        case 'read':return {kind:body.kind,page:{conversation,messages,nextBefore:null,sending:false}};
        case 'send':
          assert.equal(body.conversationId,initialId);
          assert.equal(body.expectedRevision,3);
          sent.push(requestId);
          messages.push({id:requestId,seq:2,role:'user',kind:'reply',text:body.text,delivery:'written'});
          messages.push({id:'memory_confirmed',seq:3,role:'system',kind:'notice',text:'이 봇의 기억에 저장했습니다.',delivery:'written'});
          messages.push({id:'assistant_follow_up',seq:4,role:'assistant',kind:'result',text:'휴대폰에서 보낸 요청을 확인했습니다.',delivery:'written'});
          conversation={...first,revision:4};
          if(failOnce){failOnce=false;return {error:'전송 결과 연결이 끊겼습니다.'};}
          return {kind:body.kind,page:{conversation,messages,nextBefore:null,sending:false}};
      }
      throw Error('unexpected bot chat request');
    }});
    const {page,context,errors}=await openPortal(browser,mac);
    const openBot=async()=>{
      await connected(page).catch(async error=>{
        throw Error(`${error.message} · URL=${page.url()} · browser=${errors.join(', ')} · UI=${(await page.locator('body').innerText()).slice(0,950)}`);
      });
      await openRooms(page);
      // The bots run on the connected Mac: the entry names that Mac, never 「이 기기」 (which, on a phone, is the phone).
      const entry=await text(page.getByTestId('mobile-bot-chat-open'));
      assert.match(entry,/^.+의 봇$/);
      assert.notEqual(entry,'이 기기의 봇');
      await page.getByTestId('mobile-bot-chat-open').click();
      const panel=page.getByTestId('mobile-bot-chat');
      assert.equal(await text(panel.getByTestId('mobile-bot-chat-host')),`이 봇들은 「${entry.replace(/의 봇$/,'')}」에서 실행됩니다.`);
      await panel.getByRole('button',{name:/모바일 운영 봇/}).click();
      await panel.getByRole('button',{name:/Mac에서 시작한 대화/}).click();
      await panel.getByText('Mac에서 남긴 답변',{exact:true}).waitFor();
      return panel;
    };
    try{
      const panel=await openBot();
      await panel.getByRole('textbox',{name:'메시지'}).fill('기억해: 모바일 검증을 한다.');
      assert.equal(await panel.getByRole('textbox',{name:'메시지'}).evaluate(el=>getComputedStyle(el).fontSize),'16px');
      await panel.getByRole('button',{name:'보내기',exact:true}).click();
      await panel.getByText(/전송 결과 연결이 끊겼습니다/).waitFor();
      // An unknown outcome offers a check only: it says not to send again, and there is no resend button.
      await panel.getByText(BOT_SEND_UNKNOWN_TEXT,{exact:false}).waitFor();
      assert.equal(await panel.getByRole('button',{name:'같은 요청 다시 보내기'}).count(),0);
      assert.equal(await panel.getByRole('button',{name:'전송 결과 확인',exact:true}).count(),1);
      assert.equal(sent.length,1);
      // 진행 알림 is per phone and OFF by default: the switch says so, and nothing was registered on the Mac.
      const alertsOf=()=>mac.state.messages.filter(m=>m.request?.workspace?.action==='request.alerts').map(m=>m.request.workspace.requestAlerts);
      assert.equal(await panel.getByTestId('request-alerts-toggle').isChecked(),false);
      assert.match(await text(panel.getByTestId('request-alerts-consent')),/기본은 꺼짐/);
      assert.deepEqual(alertsOf(),[]);
      await reloadPage(page,errors);
      const restored=await openBot();
      // Turned on here; the next request the Mac acknowledges registers one watch for this conversation.
      await restored.getByTestId('request-alerts-toggle').check();
      assert.equal(await restored.getByTestId('request-alerts-toggle').isChecked(),true);
      const receipt=restored.getByRole('button',{name:'전송 결과 확인',exact:true});
      await receipt.click();
      await receipt.waitFor({state:'detached',timeout:8000}).catch(async error=>{throw Error(`${error.message} · UI=${(await restored.innerText()).slice(0,1500)} · msgs=${JSON.stringify(mac.state.messages.filter(m=>m.request?.workspace).map(m=>[m.request.workspace.action,m.request.workspace.botChat?.kind]).slice(-8))}`);});
      for(let i=0;i<50&&!alertsOf().length;i++)await sleep(100);
      assert.equal(alertsOf().length,1);
      assert.deepEqual(alertsOf()[0].watch,{kind:'bot',botId:id,conversationId:initialId});
      await restored.getByTestId('request-alerts-note').getByText(/등록 기기 1대/).waitFor();
      // The ladder: the conversation finished, every earlier step passed, the words the Mac uses.
      const ladder=restored.getByTestId('request-ladder');
      await ladder.waitFor();
      assert.equal(await ladder.getAttribute('data-step'),'finished');
      assert.deepEqual(await ladder.locator('li .request-ladder__label').allInnerTexts(),['기록됨','Mac이 받음','작업 중','끝남']);
      assert.equal(await ladder.locator('li[data-step="finished"]').getAttribute('data-state'),'current');
      await restored.getByText('휴대폰에서 보낸 요청을 확인했습니다.',{exact:true}).waitFor();
      await restored.getByText('이 봇의 기억에 저장했습니다.',{exact:true}).waitFor();
      assert.equal(await restored.getByText('기억해: 모바일 검증을 한다.',{exact:true}).count(),1);
      assert.equal(await restored.getByText('기억에 더하기',{exact:true}).count(),0);
      assert.deepEqual(sent.length,1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
      await shot(page,`mobile-bot-chat-${ENGINE.name()}`);
      // Turning it off tells the Mac to drop this phone's watches (the same device name as the registration).
      await restored.getByTestId('request-alerts-toggle').uncheck();
      for(let i=0;i<50&&alertsOf().length<2;i++)await sleep(100);
      assert.deepEqual(alertsOf()[1],{device:alertsOf()[0].device,off:true});
      assert.deepEqual(errors,[]);
    }finally{await context.close();}

    const olderMac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[],messages:[]}});
    const legacy=await openPortal(browser,olderMac);
    try{
      await connected(legacy.page);
      await openRooms(legacy.page);
      for(let i=0;i<60&&!olderMac.state.messages.some(item=>item.request?.workspace?.action==='bots.chat');i++)await sleep(100);
      assert.ok(olderMac.state.messages.some(item=>item.request?.workspace?.botChat?.kind==='availability'));
      await legacy.page.getByTestId('remote-community-rooms').waitFor();
      assert.equal(await legacy.page.getByTestId('mobile-bot-chat-open').count(),0);
      assert.equal(await legacy.page.getByText('터미널 요청 형식이 올바르지 않습니다.',{exact:true}).count(),0);
      assert.deepEqual(legacy.errors,[]);
    }finally{await legacy.context.close();}
  });

  await scenario('community-rooms', async () => {
    // The Mac's 「아젠투지 대화」 rooms on the phone, from the same closed DTO: chips per device (one per device, without
    // the endpoint suffix), a device room is that device's side of the chat, sending there addresses it, a device that
    // joins later gets a chip and one that left keeps its room without an action.
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const dev = (ref, name, kind = 'ops') => ({ ref: ref.repeat(16).slice(0, 16), name, kind });
    const three = {...dev('3', '아젠투지3호-회사 / 아젠투지(OPS)'),platform:'darwin'};
    const two = {...dev('2', '아젠투지2호 / 아젠투지(OPS)'),platform:'win32'}, four = dev('4', '아젠투지4호 / 아젠투지(OPS)');
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 2,
      // One row per device, as the Mac sends it (src/communityDeviceRef.ts `communityDeviceRows`: a device that has both an OPS
      // and a project endpoint is listed once, by its OPS). A second row under 3호's name would be a second device — a twin.
      devices: [three, two],
      messages: [
        { seq: 1, from: three.name, self: false, kind: 'message', text: '배포 끝', at },
        { seq: 2, from: two.name, self: false, kind: 'message', text: '윈도우 빌드 중', at },
        { seq: 3, from: '테스트 Mac / 아젠투지(OPS)', self: true, kind: 'message', text: '@아젠투지3호-회사 로그 보내줘', at },
        { seq: 4, from: '테스트 Mac / 아젠투지(OPS)', self: true, kind: 'message', text: '다들 수고', at },
        { seq: 5, from: two.name, self: false, kind: 'message', text: '@아젠투지3호-회사 나도 봤어', at },
      ] } });
    const { page, context, errors } = await openPortal(browser, mac);
    const chips = () => page.getByTestId('remote-community-room').evaluateAll(list => list.map(b => [b.dataset.room, b.querySelector('span')?.textContent, b.dataset.left ?? '']));
    const seqText = () => page.locator('[data-testid="remote-community-messages"] article p').allTextContents();
    const noSideScroll = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `no horizontal scroll: ${label}`);
    try {
      await connected(page);
      await openRooms(page);
      await page.getByTestId('remote-community-rooms').waitFor({ timeout: 15_000 }).catch(async error => {
        throw new Error(`${error.message}\n${(await page.locator('[data-testid^="remote-community"]').allTextContents()).join(' | ')}`);
      });
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-messages"] article').length === 5, null, { timeout: 10_000 });
      // List order, one chip per device.
      assert.deepEqual(await chips(), [['all', '전체방', ''], ['device:아젠투지3호-회사', '아젠투지3호-회사', ''], ['device:아젠투지2호', '아젠투지2호', '']]);
      assert.equal(await text(page.locator('[data-room="all"] b')), '2', '전체방 carries the unread count');
      assert.equal(await page.getByTestId('remote-community-devices').count(), 0, 'the chips are the device list (no second list)');
      assert.match(await text(page.getByTestId('remote-community-readonly')), /「작업 맡기기」에서 기기의 프로젝트를 골라 맡깁니다/);
      await noSideScroll('전체방');
      await shot(page, `community-rooms-all-${ENGINE.name()}`);
      // 「방 목록」 (PLAN §11 M2, Orca's Bots list): one row per room with its last line; a pick opens that room and closes the list.
      await page.getByTestId('remote-community-bots-toggle').click();
      const rows = page.getByTestId('remote-community-bot');
      assert.equal(await page.getByRole('tablist',{name:'아젠투지 대화의 방'}).count(),0,'the detailed list is the only room selector while expanded');
      assert.match(await rows.nth(2).innerText(),/수신 준비 중/);
      assert.deepEqual(await rows.evaluateAll(list => list.map(row => [row.dataset.room, row.querySelector('.remote-community-bot-avatar')?.textContent,
        row.querySelector('.remote-community-bot-line')?.textContent])), [
        ['all', '전체', '@아젠투지3호-회사 나도 봤어'],
        ['device:아젠투지3호-회사', '3호', '@아젠투지3호-회사 나도 봤어'],
        ['device:아젠투지2호', '2호', '@아젠투지3호-회사 나도 봤어'],
      ]);
      assert.equal(await text(page.locator('[data-testid="remote-community-bot"][data-room="all"] .remote-community-bot-unread')), '2');
      assert.equal(await page.locator('[data-testid="remote-community-messages"]').count(), 0, 'the list stands in for the room');
      await noSideScroll('방 목록');
      await shot(page, `community-rooms-list-${ENGINE.name()}`);
      await page.getByTestId('remote-community-bots-toggle').click();
      assert.equal(await page.locator('[data-testid="remote-community-room"][data-room="all"]').getAttribute('aria-selected'),'true','back keeps the previous room');
      await page.getByTestId('remote-community-bots-toggle').click();
      await rows.nth(2).click();
      assert.equal(await page.getByTestId('remote-community-bots').count(), 0, 'a pick closes the list');
      assert.equal(await page.locator('[data-testid="remote-community-room"][data-room="device:아젠투지2호"]').getAttribute('aria-selected'), 'true');

      await page.locator('[data-room="device:아젠투지3호-회사"]').click();
      assert.deepEqual(await seqText(), ['배포 끝', '@아젠투지3호-회사 로그 보내줘', '@아젠투지3호-회사 나도 봤어']);
      assert.equal(await text(page.getByTestId('remote-community-room-task')), '3호-회사에게 작업 맡기기');
      assert.equal(await text(page.getByTestId('remote-community-room-drive')), '3호-회사 워크룸 열기');
      assert.doesNotMatch(await text(page.getByTestId('remote-community-room-head')), /@아젠투지3호-회사/, 'no sentence about @-addressing a chat nobody can write in');
      // No composer (2026-11-08, same as the Mac 전체방): reading only, and the way to give work is 「작업 맡기기」.
      assert.deepEqual([await page.getByTestId('remote-community-draft').count(), await page.getByTestId('remote-community-send').count()], [0, 0], 'no chat box');
      assert.deepEqual(mac.state.community.sent, [], 'nothing sent to the room');
      await noSideScroll('device room');
      await shot(page, `community-rooms-device-${ENGINE.name()}`);

      await page.locator('[data-room="device:아젠투지2호"]').click();
      assert.match(await text(page.getByTestId('remote-community-room-unavailable')), /Windows PC.*준비 중/);
      assert.deepEqual([await page.getByTestId('remote-community-room-drive').count(),await page.getByTestId('remote-community-room-task').count()],[0,0]);
      assert.deepEqual(await seqText(), ['윈도우 빌드 중', '@아젠투지3호-회사 나도 봤어']);
      await page.locator('[data-room="all"]').click();
      await page.getByTestId('remote-community-open-community').click();
      await page.getByRole('button',{name:'# 아젠투지2호'}).click();
      assert.match(await text(page.getByTestId('community-channel-unavailable')), /Windows PC.*준비 중/);
      assert.equal(await page.locator('select[aria-label="기준 프로젝트"]').count(),0);
      await page.getByTestId('remote-rooms-back').click();
      await page.getByTestId('remote-rooms-toggle').click();
      await page.getByTestId('remote-workroom-device-tab-'+two.ref).click();
      assert.match(await text(page.getByTestId('remote-workroom-device-unavailable')), /Windows PC.*준비 중/);
      assert.equal(mac.state.messages.filter(m=>m.type==='terminal.request'&&m.request.workspace?.deviceRef===two.ref).length,0);
      await openRooms(page);

      mac.state.community.devices=mac.state.community.devices.map(device=>device.ref===two.ref?{...device,opsReceiveReady:true}:device);
      mac.state.community.projectLists={[two.ref]:[{targetId:'windows-fixture-project',label:'2호 테스트 프로젝트'}]};
      await page.getByTestId('remote-community-refresh').click();
      await page.locator('[data-room="device:아젠투지2호"]').click();
      await page.getByTestId('remote-community-room-drive').waitFor({state:'visible',timeout:10_000});
      await page.getByTestId('remote-rooms-toggle').click();
      await page.getByTestId('remote-workroom-device-note').waitFor({state:'visible',timeout:10_000});
      assert.match(await text(page.getByTestId('remote-workroom-device-note')), /아젠투지2호/);
      assert.ok(mac.state.messages.some(m=>m.type==='terminal.request'&&m.request.workspace?.action==='community.projects'
        &&m.request.workspace.deviceRef===two.ref), 'the authenticated Windows device supplied its actual catalog');
      await openRooms(page);
      mac.state.community.devices=mac.state.community.devices.map(device=>device.ref===two.ref?two:device);
      await page.getByTestId('remote-community-refresh').click();
      await page.locator('[data-room="device:아젠투지2호"]').click();
      await page.getByTestId('remote-community-room-unavailable').waitFor({state:'visible',timeout:10_000});
      await page.getByTestId('remote-rooms-toggle').click();
      await page.getByTestId('remote-workroom-device-unavailable').waitFor({state:'visible',timeout:10_000});
      assert.equal(await page.getByTestId('remote-workroom-device-note').count(),0,'revocation clears the old Windows catalog');
      await openRooms(page);

      // 2호 leaves and 4호 joins: the next read moves the chips without an action for the one that left.
      mac.state.community.devices = [three, four];
      await page.getByTestId('remote-community-refresh').click();
      await page.locator('[data-room="device:아젠투지4호"]').waitFor({ timeout: 10_000 });
      assert.deepEqual(await chips(), [['all', '전체방', ''], ['device:아젠투지3호-회사', '아젠투지3호-회사', ''], ['device:아젠투지4호', '아젠투지4호', ''], ['device:아젠투지2호', '아젠투지2호', 'true']]);
      await page.locator('[data-room="device:아젠투지2호"]').click();
      assert.match(await text(page.getByTestId('remote-community-room-head')), /지금 기기 목록에 없습니다/);
      assert.deepEqual([await page.getByTestId('remote-community-room-drive').count(), await page.getByTestId('remote-community-room-task').count(),
        await page.getByTestId('remote-community-draft').count(), await page.getByTestId('remote-community-send').count()], [0, 0, 0, 0], 'no workroom, no task and no sending for a device that left');
      assert.deepEqual(await seqText(), ['윈도우 빌드 중', '@아젠투지3호-회사 나도 봤어'], 'what it said stays in its room');
      await noSideScroll('left room');
      await shot(page, `community-rooms-left-${ENGINE.name()}`);

      const asked = () => mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'community.projects').map(m => m.request.workspace.deviceRef);
      // 「<기기>에 작업 맡기기」 opens the channel/project screen on that device (its OPS entry), inside the same pane; the way
      // back is 「아젠투지 대화」.
      await page.locator('[data-room="device:아젠투지3호-회사"]').click();
      await page.getByTestId('remote-community-room-task').click();
      await page.getByTestId('community-workspace').waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByTestId('remote-rooms-toggle').getAttribute('aria-pressed'), 'true', 'still the one pane');
      assert.equal(await page.getByTestId('remote-community-rooms').isVisible(), false, 'the rooms give way to the task screen');
      for (let i = 0; i < 50 && !asked().includes(three.ref); i += 1) await sleep(100);
      assert.ok(asked().includes(three.ref), `the focused channel is 3호's OPS entry: ${JSON.stringify(asked())}`);
      await noSideScroll('task screen');
      await shot(page, `community-rooms-task-${ENGINE.name()}`);
      await page.getByTestId('remote-rooms-back').click();
      await page.getByTestId('remote-community-rooms').waitFor({ state: 'visible', timeout: 10_000 });
      // 전체방's 「작업 맡기기」 opens the same screen at the connected Mac's channel.
      await page.locator('[data-room="all"]').click();
      await page.getByTestId('remote-community-open-community').click();
      await page.getByTestId('community-workspace').waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.locator('.community-channels button[aria-pressed="true"]').getAttribute('aria-label'), '# 테스트 Mac');
      await page.getByTestId('remote-rooms-back').click();
      await page.getByTestId('remote-community-rooms').waitFor({ state: 'visible', timeout: 10_000 });

      const twenty=dev('e','아젠투지20호 / 아젠투지(OPS)');
      mac.state.community.devices=[three,four,two,twenty];
      mac.state.community.messages.push(
        {seq:6,from:'테스트 Mac',self:true,kind:'message',text:'@아젠투지20호 작업 기록',at},
        {seq:7,from:'테스트 Mac',self:true,kind:'message',text:'@2호 정확한 대상',at},
      );
      await page.getByTestId('remote-community-refresh').click();
      await page.getByRole('tab',{name:'아젠투지20호'}).waitFor({state:'visible'});
      await page.getByRole('tab',{name:'아젠투지20호'}).click();
      assert.deepEqual(await seqText(),['@아젠투지20호 작업 기록']);
      await page.locator('[data-room="device:아젠투지2호"]').click();
      assert.deepEqual(await seqText(),['윈도우 빌드 중','@아젠투지3호-회사 나도 봤어','@2호 정확한 대상']);

      // 「워크룸 열기」 in a device room drives that device (its own ref).
      const before = asked().length;
      await page.locator('[data-room="device:아젠투지4호"]').click();
      await page.getByTestId('remote-community-room-drive').click();
      for (let i = 0; i < 50 && asked().length === before; i += 1) await sleep(100);
      assert.deepEqual(asked().slice(before), [four.ref]);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('community-rooms-legacy-platform', async () => {
    const device={ref:'3'.repeat(16),name:'아젠투지3호 / 아젠투지(OPS)',kind:'ops'};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],legacyCommunityDevices:true,community:{devices:[device],messages:[]}});
    const {page,context,errors}=await openPortal(browser,mac);
    try{
      await connected(page);
      await openRooms(page);
      await page.locator('[data-room="device:아젠투지3호"]').click({timeout:15_000});
      assert.equal(await text(page.getByTestId('remote-community-room-task')),'3호에게 작업 맡기기');
      assert.equal(await page.getByTestId('remote-community-room-unavailable').count(),0);
      const reads=()=>mac.state.messages.filter(m=>m.type==='terminal.request'&&m.request.workspace?.action==='community.read');
      const options=({request:{workspace}})=>[workspace.devicePlatforms,workspace.opsReceiverStatus,workspace.messageDeviceRefs];
      assert.deepEqual(reads().slice(0,4).map(options),[
        [true,true,true],[true,true,undefined],[true,undefined,undefined],[undefined,undefined,undefined],
      ]);
      const count=reads().length;
      await page.getByTestId('remote-community-refresh').click();
      for(let i=0;i<50&&reads().length===count;i+=1)await sleep(100);
      assert.ok(reads().length>count,'expected another room read');
      for(const read of reads().slice(4))assert.deepEqual(options(read),[undefined,undefined,undefined]);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });

  await scenario('rooms-burst-catch-up', async () => {
    const device = {ref: '2'.repeat(16), name: '2호 / 아젠투지(OPS)', kind: 'ops'};
    const message = seq => ({seq, from: device.name, self: false, kind: 'message', text: 'room-report-' + seq, at: new Date().toISOString()});
    const mac = await fixtureMac({project: {role: 'ops'}, features: ['workspace-v1'], community: {devices: [device], messages: [message(1)]}});
    const {page, context} = await openPortal(browser, mac);
    try {
      await connected(page);
      await openRooms(page);
      await page.getByText('room-report-1', {exact: true}).first().waitFor();
      for (let seq = 2; seq <= 13; seq++) mac.state.community.messages.push(message(seq));
      const started = performance.now();
      await page.getByTestId('remote-community-refresh').click();
      const lines = page.getByTestId('remote-community-messages').locator('article');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-messages"] article').length === 13, null, {timeout: 32_000});
      const elapsed = Math.round(performance.now() - started);
      console.log(`room burst: 12 lines in ${elapsed} ms (${ENGINE.name()})`);
      assert.match(await lines.last().innerText(), /room-report-13/);
      assert.ok(elapsed < 10_000, 'a page of new messages waited for the next 12-second poll');
    } finally { await context.close(); }
  });

  await scenario('rooms-newest-line', async () => {
    // iPhone 17 (2026-11-09): 전체방 opened with its newest line under the 「아젠투지 호출」 dock until the page was scrolled.
    // Opening the rooms moves the page once so that line clears the dock and the tab bar; a line that arrives later moves
    // only the room's own box, never the page.
    const PHONE = { width: 402, height: 874 };
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const two = { ref: '2'.repeat(16), name: '아젠투지2호 / 아젠투지(OPS)', kind: 'ops' };
    const long = n => `${n}번째 보고 — 빌드와 테스트를 끝내고 결과를 정리했습니다. 실패 0건, 건너뜀 2건이며 설치본은 다음 확인 때 함께 보겠습니다.`;
    const messages = [1, 2, 3, 4, 5].map(seq => ({ seq, from: two.name, self: false, kind: 'message', text: long(seq), at }));
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 0, devices: [two], messages } });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: PHONE });
    const measure = () => page.evaluate(() => {
      const box = document.querySelector('[data-testid="remote-community-messages"]');
      const r = box.getBoundingClientRect();
      const floats = [...document.querySelectorAll('.az-voice-dock:not(.az-voice-dock--fullscreen), .workspace-navigation')]
        .map(el => el.getBoundingClientRect()).filter(f => f.width > 0 && f.height > 0 && f.left < r.right && f.right > r.left);
      return { top: r.top, bottom: r.bottom, floatTop: Math.min(innerHeight, ...floats.map(f => f.top)), floats: floats.length,
        atNewest: box.scrollHeight - box.scrollTop - box.clientHeight <= 24, scrollable: box.scrollHeight > box.clientHeight,
        lines: box.querySelectorAll('article').length, y: scrollY,
        newestBottom: [...box.querySelectorAll('article')].at(-1)?.getBoundingClientRect().bottom ?? null };
    });
    try {
      await connected(page);
      await openRooms(page);
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-messages"] article').length === 5, null, { timeout: 15_000 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      // WebKit lays the hall's cards out a moment later than Chromium, so the one page move lands later (measured
      // 2026-11-29: y 0 right after the 5th line, y 131 within 2 s). Wait for it, bounded; the checks below are unchanged.
      await page.waitForFunction(() => {
        const last = document.querySelector('[data-testid="remote-community-messages"]')?.lastElementChild?.getBoundingClientRect();
        const floats = [...document.querySelectorAll('.az-voice-dock:not(.az-voice-dock--fullscreen), .workspace-navigation')]
          .map(el => el.getBoundingClientRect()).filter(f => f.width > 0 && f.height > 0);
        return !!last && last.bottom <= Math.min(innerHeight, ...floats.map(f => f.top)) - 11;
      }, null, { timeout: 5_000 }).catch(() => {});
      const opened = await measure();
      assert.ok(opened.floats >= 1, `something floats over the room: ${JSON.stringify(opened)}`);
      // 전체방's box flows with the page since 2026-11-15 (f22cba9ea, `--hall`: no own scroll). Either way the newest line is what
      // must clear the dock and the tab bar when the rooms open.
      assert.ok(opened.atNewest, `the box opens on its newest line: ${JSON.stringify(opened)}`);
      assert.ok(opened.newestBottom !== null && opened.newestBottom <= opened.floatTop - 11, `the newest line clears the dock and the tab bar: ${JSON.stringify(opened)}`);
      assert.ok(opened.top >= 0, `the box's top stays on screen: ${JSON.stringify(opened)}`);
      await shot(page, `rooms-newest-line-${ENGINE.name()}`);
      // A line that arrives later moves the box, not the page.
      await page.evaluate(() => scrollTo(0, 0));
      mac.state.community.messages.push({ seq: 6, from: two.name, self: false, kind: 'message', text: long(6), at });
      await page.evaluate(() => document.querySelector('[data-testid="remote-community-refresh"]').click());
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-messages"] article').length === 6, null, { timeout: 15_000 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const later = await measure();
      assert.equal(later.y, 0, `a new line does not move the page: ${JSON.stringify(later)}`);
      assert.ok(later.atNewest, `the box follows the new line: ${JSON.stringify(later)}`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('workroom-threads-entry', async () => {
    const now = new Date().toISOString();
    const thread = { id: 'thread_mobile_1', title: '이전 업무 열기', agent: 'codex', sessionId: null,
      state: 'completed', revision: 1, createdAt: now, updatedAt: now };
    const mac = await fixtureMac({ features: ['workspace-v1'], thread });
    const { page, context, errors } = await openPortal(browser, mac);
    try {
      await connected(page);
      // T6 (2026-11-30): on a phone 업무 스레드 sits in the one 「도구」 after the sessions.
      await page.getByTestId('remote-workroom-more-toggle').waitFor({ state: 'visible', timeout: 15_000 });
      await openMore(page);
      await page.getByRole('button', { name: '업무 스레드', exact: true }).click();
      const workspace = page.getByTestId('community-workspace');
      await workspace.getByRole('heading', { name: '업무 스레드', exact: true }).waitFor();
      await workspace.getByRole('textbox', { name: '프로젝트에 맡길 업무' }).waitFor();
      await workspace.getByRole('button', { name: /이전 업무 열기/ }).click();
      await workspace.getByTestId('community-task-thread').waitFor();
      const threadRequests = mac.state.messages.filter(item => item.type === 'terminal.request' && item.request.workspace?.action?.startsWith('workroom.threads.'));
      assert.ok(threadRequests.some(item => item.request.workspace.action === 'workroom.threads.read' && item.request.workspace.thread.threadId === thread.id));
      assert.ok(threadRequests.every(item => ['workroom.threads.list','workroom.threads.read'].includes(item.request.workspace.action)));
      await workspace.getByRole('button', { name: '대화 세션', exact: true }).click();
      await openMore(page);
      await page.getByTestId('remote-workroom-threads-entry').waitFor();
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('native-remote-work-entry', async () => {
    const now = new Date().toISOString();
    const thread = { id: 'thread_mobile_1', title: '기존 작업에서 이어가기', agent: 'codex', sessionId: null,
      state: 'completed', revision: 1, createdAt: now, updatedAt: now };
    const mac = await fixtureMac({ features: ['workspace-v1'], thread });
    const { page, context, errors } = await openPortal(browser, mac, { nativeWork: true });
    try {
      await connected(page);
      const tab = page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]');
      // The tab is the web workroom itself (2026-11-23); the native Face ID sheet opens only from its own chip.
      await tab.click();
      // One row of Macs (2026-11-23, 「아래 한 줄만」): the workroom's own row carries the chip; 「직접 연결한 Mac」 is not drawn.
      await page.getByTestId('remote-workroom-device-switch').waitFor();
      assert.equal(await page.getByTestId('remote-host-tabs').count(), 0, 'no second row of Macs on 워크룸');
      assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), [], 'the 워크룸 tab opens no native sheet');
      await page.getByTestId('remote-native-remote-work').click();
      assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), ['open']);
      assert.equal(await page.getByTestId('community-workspace').isVisible(), false);
      const returnToPortal = pane => page.evaluate(detail => window.dispatchEvent(new CustomEvent('agentstoz-open-workroom', { detail })), pane);
      await returnToPortal({ pane: 'threads', device: 'elsewhere' });
      assert.equal(await page.getByTestId('community-workspace').isVisible(), false);
      await returnToPortal('threads');
      const workspace = page.getByTestId('community-workspace');
      await workspace.getByRole('button', { name: /기존 작업에서 이어가기/ }).click();
      await workspace.getByTestId('community-task-thread').waitFor();
      await returnToPortal('sessions');
      await page.getByTestId('remote-workroom-more-toggle').waitFor({ state: 'visible' });
      await openMore(page);
      await page.getByTestId('remote-workroom-threads-entry').waitFor();
      const requests = mac.state.messages.filter(item => item.type === 'terminal.request' && item.request.workspace?.action?.startsWith('workroom.threads.'));
      assert.ok(requests.some(item => item.request.workspace.action === 'workroom.threads.read' && item.request.workspace.thread.threadId === thread.id));
      assert.ok(requests.every(item => ['workroom.threads.list','workroom.threads.read'].includes(item.request.workspace.action)));
      assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), ['open'], 'returning opens only the existing portal pane');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('dock-opens-native-fleet', async () => {
    const one = { ref: '1'.repeat(16), name: '아젠투지1호 / 아젠투지(OPS)', kind: 'ops' };
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 0, devices: [one], messages: [] } });
    const { page, context, errors } = await openPortal(browser, mac, { nativeFleet: true });
    try {
      await connected(page);
      const workroom = page.getByTestId('remote-workroom-device-switch');
      await workroom.getByRole('group', { name: '워크룸 기기' }).waitFor();
      // One row of Macs on 워크룸 (2026-11-23): the community row; 「직접 연결한 Mac」 is not drawn beside it.
      assert.equal(await page.getByRole('navigation', { name: '직접 연결한 Mac' }).count(), 0);
      assert.equal(await workroom.getByTestId('remote-workroom-device-tab-local').count(), 1);
      assert.equal(await workroom.getByRole('button', { name: '아젠투지1호', exact: true }).count(), 1);
      // The idle dock is on 홈 (2026-11-23).
      await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
      await page.getByTestId('voice-dock-settings').click();
      await page.getByTestId('voice-dock-menu-multi-device').click();
      assert.deepEqual(await page.evaluate(() => window.fleetAskMessages), ['open']);
      assert.equal(await page.getByTestId('voice-dock-menu-multi-device').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('project-form-clears-dock', async () => {
    const mac = await fixtureMac({ catalog: [{ name: '테스트 프로젝트' }] });
    const { page, context, errors } = await openPortal(browser, mac);
    try {
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
      await page.getByTestId('remote-project-source-saved').click();
      await page.getByRole('button', { name: '기기 선택', exact: true }).last().click();
      await page.locator('.portal-device-picker__popover').getByRole('button', { name: /테스트 Mac/ }).first().click();
      // The idle dock is on 홈 only (2026-11-23): nothing floats over the project list or its dialog.
      const dock = page.getByTestId('voice-dock');
      assert.equal(await dock.isVisible(), false, 'the idle dock stays on 홈');
      await page.getByRole('button', { name: '목록에 등록', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '프로젝트 목록에 등록' });
      await dialog.waitFor();
      await dialog.getByPlaceholder('프로젝트 이름').fill('한글 이름');
      await page.setViewportSize({ width: 390, height: 540 });
      assert.equal(await dock.isVisible(), false);
      await dialog.getByPlaceholder('한 줄 설명').fill('아래쪽 필드');
      assert.equal(await dialog.getByRole('button', { name: '추가', exact: true }).isEnabled(), true);
      await dialog.getByRole('button', { name: '취소', exact: true }).click();
      assert.equal(await dock.isVisible(), false, 'still not over the list');
      await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
      await dock.waitFor();
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('rooms-ask-all', async () => {
    // 「전체방 대화창은 없는거같은데 모바일에서」 → 「Mac과 똑같이」 (2026-11-09).
    const PHONE = { width: 402, height: 874 };
    const two = { ref: '2'.repeat(16), name: '아젠투지2호 / 아젠투지(OPS)', kind: 'ops' };
    const messages = [{ seq: 1, from: two.name, self: false, kind: 'message', text: '빌드 2689를 설치했습니다.', at: new Date(Date.now() - 10 * 60_000).toISOString() }];
    const earlier = { fanoutId: '70000000-0000-4000-8000-000000000001', question: '지금 각 Mac의 앱 버전은?', at: Date.now() - 20 * 60_000,
      label: '답 1/1 · 모든 기기 답 확인', tone: 'ok', settled: true, canResend: false,
      devices: [{ name: '아젠투지2호', label: '완료 · claude', tone: 'ok', result: '2호는 2689입니다.', evidence: 'Info.plist' }], skipped: [] };
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 0, devices: [two], messages }, asks: [earlier] });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: PHONE });
    const cards = () => page.getByTestId('remote-community-ask');
    try {
      await connected(page);
      await openRooms(page);
      await page.getByTestId('remote-community-ask-compose').waitFor({ timeout: 15_000 });
      // The earlier question sits before the later line, by time; its device answers on its own line.
      const order = await page.evaluate(() => [...document.querySelectorAll('[data-testid="remote-community-messages"] > article')].map(a => a.dataset.testid ?? 'line'));
      assert.deepEqual(order, ['remote-community-ask', 'line']);
      assert.equal(await cards().first().getByTestId('remote-community-ask-device').innerText().then(t => t.includes('2호는 2689입니다.')), true);
      assert.equal(await page.getByTestId('remote-community-ask-draft').getAttribute('placeholder'), '@3호처럼 부르면 그 기기에만 묻습니다 · 각 기기 OPS가 자기 장기기억과 git 기록으로 답합니다 · 고치지 말고 읽기만 하도록 요청합니다');
      assert.equal(await page.getByTestId('remote-community-ask-draft').evaluate(el => getComputedStyle(el).fontSize), '16px');
      assert.equal(await page.getByTestId('remote-community-ask-send').isDisabled(), true, 'nothing to ask yet');
      // The idle dock steps aside while the question is typed.
      await page.getByTestId('remote-community-ask-draft').focus();
      const dock = await page.evaluate(() => [...document.querySelectorAll('.az-voice-dock[data-active="false"]')].map(d => getComputedStyle(d).visibility));
      assert.ok(dock.every(v => v === 'hidden'), `the idle dock hides while typing: ${JSON.stringify(dock)}`);
      await page.getByTestId('remote-community-ask-draft').fill('각 Mac에서 어제 고친 것을 알려 줘');
      assert.equal(await page.getByTestId('remote-community-ask-send').innerText(),'묻기','the destination is still determined by the host');
      await shot(page, `rooms-ask-all-draft-${ENGINE.name()}`);
      await page.getByTestId('remote-community-ask-send').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-ask"]').length === 2, null, { timeout: 15_000 });
      assert.equal(mac.state.asks.sent.length, 1);
      // This Mac predates 「room.post」: a post that names nobody went the old way (one refused post, then community.ask).
      assert.equal(mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'room.post').length, 1);
      assert.match(mac.state.asks.sent[0].fanoutId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(mac.state.asks.sent[0].question, '각 Mac에서 어제 고친 것을 알려 줘');
      assert.equal(await page.getByTestId('remote-community-ask-draft').inputValue(), '', 'the draft clears once the Mac holds the question');
      const last = await page.evaluate(() => { const all = [...document.querySelectorAll('[data-testid="remote-community-messages"] > article')]; return all.at(-1)?.dataset.fanout; });
      assert.equal(last, mac.state.asks.sent[0].fanoutId, 'the new question is the newest entry in the box');
      // An unknown outcome keeps the draft; pressing again asks under the same ID, so no Mac makes a second task.
      mac.state.asks.failNext = '상대 기기가 제때 답하지 않았습니다. 보냈는지 확인하지 못했습니다. 그대로 다시 보내면 기기마다 같은 요청 ID로 묻습니다.';
      await page.getByTestId('remote-community-ask-draft').fill('테스트는 통과했나요?');
      assert.equal(await page.getByTestId('remote-community-ask-send').innerText(),'모든 OPS에 묻기','the older host confirmed its fan-out-only route');
      await page.getByTestId('remote-community-ask-send').click();
      await page.getByTestId('remote-community-ask-error').waitFor({ timeout: 15_000 });
      assert.match(await page.getByTestId('remote-community-ask-error').innerText(), /같은 요청 ID로 묻습니다/);
      assert.equal(await page.getByTestId('remote-community-ask-draft').inputValue(), '테스트는 통과했나요?');
      const receiptReads=()=>mac.state.messages.filter(message=>message.type==='terminal.request'
        &&message.request.workspace?.action==='community.asks').length;
      const readsBeforeCheck=receiptReads();
      await page.getByTestId('remote-community-ask-send').click();
      const deadline=Date.now()+4000;
      while(receiptReads()===readsBeforeCheck&&mac.state.asks.sent.length===2&&Date.now()<deadline)await delay(30);
      assert.equal(mac.state.asks.sent.length,2,'checking the hall must not ask again');
      assert.ok(receiptReads()>readsBeforeCheck,'checking reads the original question from the host');
      await page.getByTestId('remote-community-ask-resend').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-ask"]').length === 3, null, { timeout: 15_000 });
      const [, second, third] = mac.state.asks.sent;
      assert.equal(second.fanoutId, third.fanoutId, 'asked again under the same fan-out ID');
      assert.equal(await page.getByTestId('remote-community-ask-error').count(), 0);
      await page.evaluate(() => document.activeElement?.blur());
      const failedId='70000000-0000-4000-8000-000000000002';
      mac.state.asks.list.unshift({fanoutId:failedId,question:'다른 Mac에 도착했는지 확인',at:Date.now()+1,
        label:'답 0/1 · 보내지 않음 1',tone:'warn',settled:true,canResend:true,devices:[{name:'아젠투지1호',label:'보내지 않음',tone:'warn',
          note:'보내는 Mac에서 커뮤니티 제어 연결을 확인하지 못했습니다. 연결을 확인한 후 같은 질문을 다시 보내세요.'}],skipped:[]});
      mac.state.asks.list=mac.state.asks.list.slice(0,3);
      await page.getByTestId('remote-community-refresh').click();
      const failed=page.locator(`[data-fanout="${failedId}"]`);
      await failed.getByText(/커뮤니티 제어 연결을 확인하지 못했습니다/).waitFor();
      assert.equal(await page.getByTestId('remote-community-messages').evaluate(el=>getComputedStyle(el).overflowY),'visible');
      await failed.getByTestId('remote-community-ask-device').evaluate(el=>el.scrollIntoView({block:'center'}));
      assert.ok(await failed.getByTestId('remote-community-ask-device').evaluate(el=>{
        // Above whatever floats there: the call dock where it is drawn, else the tab bar (the idle dock is on 홈 only).
        const box=el.getBoundingClientRect(),floats=[...document.querySelectorAll('.az-voice-dock, .workspace-navigation')].map(f=>f.getBoundingClientRect()).filter(f=>f.height>0);
        return box.top>=0&&box.bottom<=Math.min(window.innerHeight,...floats.map(f=>f.top));
      }), 'the device reason can be revealed by the page scroll above the call dock and the tab bar');
      await shot(page, `rooms-ask-all-${ENGINE.name()}`);
      await page.getByTestId('remote-community-ask-draft').fill('@2호 상태 알려줘');
      assert.equal(await page.getByTestId('remote-community-ask-send').isDisabled(),true);
      assert.match(await page.getByTestId('remote-community-ask-route').innerText(),/연결한 Mac을 업데이트/);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
    // A Mac that predates the actions: the room stays read-only, without an error.
    const older = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 0, devices: [two], messages } });
    const second = await openPortal(browser, older, { viewport: PHONE });
    try {
      await connected(second.page);
      await openRooms(second.page);
      await second.page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-messages"] article').length === 1, null, { timeout: 15_000 });
      await second.page.waitForFunction(() => document.querySelector('[data-testid="remote-community-readonly"] p')?.textContent?.startsWith('전체방은 기기들이 남긴 글(빌드 기록'), null, { timeout: 15_000 });
      await new Promise(done => setTimeout(done, 800));
      assert.equal(await second.page.getByTestId('remote-community-ask-compose').count(), 0);
      assert.equal(await second.page.getByTestId('remote-community-ask-read-error').count(), 0);
      assert.ok(older.state.messages.some(m => m.type === 'terminal.request' && m.request.workspace?.action === 'community.asks'), 'the phone asked once');
      assert.deepEqual(second.errors, []);
    } finally { await second.context.close(); }
  });

  await scenario('device-room-keeps-original-task', async () => {
    const two={ref:'2'.repeat(16),name:'아젠투지2호',kind:'ops'};
    const three={ref:'3'.repeat(16),name:'아젠투지3호',kind:'ops'};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[two,three],messages:[]},asks:[],roomPost:true});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:402,height:874}});
    try {
      await connected(page);
      await openRooms(page);
      const room=name=>page.getByRole('tab',{name,exact:true});
      const composer=page.getByTestId('remote-device-room-draft');
      const original='@모두 운영 결과를 정리해 주세요';
      await room(two.name).click();
      await composer.fill(original,{timeout:4000});
      await room(three.name).click();
      assert.equal(await composer.inputValue(),'');
      await composer.fill('3호 방에서 이어 쓰는 초안');
      await room(two.name).click();
      assert.equal(await composer.inputValue(),original);
      await context.setOffline(true);
      await page.getByTestId('remote-community-offline').waitFor();
      assert.equal(await page.getByTestId('remote-device-room-send').count(),0);
      await context.setOffline(false);
      await composer.waitFor({timeout:15_000});
      assert.equal(await room(two.name).getAttribute('aria-selected'),'true');
      assert.equal(await composer.inputValue(),original);
      assert.equal(mac.state.posts.length,0);
      mac.state.roomDeviceAckLost=two.ref;
      mac.state.pendingRoomTaskText=original;
      await page.getByTestId('remote-device-room-send').click();
      await page.getByTestId('remote-device-room-send-error').getByText('작업 접수 응답이 끊겼습니다.').waitFor();
      const [first]=mac.state.posts;
      assert.deepEqual(first,{postId:first.postId,text:original,postMode:'task',deviceRef:two.ref});
      const receiptReads=id=>mac.state.messages.filter(message=>message.type==='terminal.request'
        &&message.request.workspace?.action==='room.tasks'&&message.request.workspace.taskIds.length===1
        &&message.request.workspace.taskIds[0]===id).length;
      const checkOriginal=async id=>{
        const postsBefore=mac.state.posts.length,readsBefore=receiptReads(id);
        await page.getByTestId('remote-device-room-send').click();
        const deadline=Date.now()+4000;
        while(receiptReads(id)===readsBefore&&mac.state.posts.length===postsBefore&&Date.now()<deadline)await delay(30);
        assert.equal(mac.state.posts.length,postsBefore,'checking the original request must not send a work request');
        assert.ok(receiptReads(id)>readsBefore,'checking reads the original request ID alone');
      };
      await checkOriginal(first.postId);
      assert.equal(await composer.inputValue(),original);
      await room(three.name).click();
      assert.equal(await composer.inputValue(),'3호 방에서 이어 쓰는 초안');
      assert.equal(await page.getByTestId('remote-room-task').count(),0);
      mac.state.pendingRoomTaskText=null;
      await room(two.name).click();
      await page.getByTestId('remote-room-task').getByText('2호의 원래 요청 작업이 끝났습니다.').waitFor();
      assert.equal(await page.getByTestId('remote-room-task').getAttribute('data-request-id'),first.postId);
      // 진행 단계: the same ladder as the Mac's rooms window, read from the task's label; 끝남 is current.
      const taskLadder=page.getByTestId('remote-room-task').getByTestId('request-ladder');
      assert.equal(await taskLadder.getAttribute('data-step'),'finished');
      assert.equal(await taskLadder.locator('li[data-step="recorded"] time').count(),1,'기록됨 carries the Mac record time');
      assert.equal(await taskLadder.locator('li[data-state="current"] .request-ladder__label').innerText(),'끝남');
      // 진행 알림 stays OFF by default here: nothing was registered on the Mac.
      assert.equal(await page.getByTestId('request-alerts-toggle').isChecked(),false);
      assert.equal(mac.state.messages.filter(m=>m.request?.workspace?.action==='request.alerts').length,0);
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-device-room-draft"]')?.value==='');
      assert.equal(mac.state.posts.length,1,'the original receipt did not submit a second task');
      assert.equal(mac.state.asks.sent.length,0,'text starting with @ never reroutes from a device room');
      await room(three.name).click();
      assert.equal(await composer.inputValue(),'3호 방에서 이어 쓰는 초안');
      assert.equal(await page.getByTestId('remote-room-task').count(),0);

      await room(two.name).click();
      await composer.fill('교체 전 기기에 묶인 초안');
      const replacement={...two,ref:'4'.repeat(16)};
      mac.state.community.devices=[replacement,three];
      await page.getByTestId('remote-community-refresh').click();
      await page.getByTestId('remote-community-room-replaced').waitFor();
      assert.equal(await composer.count(),0);
      assert.equal(await page.getByTestId('remote-room-task').count(),0);
      assert.equal(mac.state.posts.length,1);
      mac.state.community.devices=[two,replacement,three];
      await page.getByTestId('remote-community-refresh').click();
      await page.getByTestId('remote-community-room-unavailable').getByText(/똑같은 이름의 기기가 2대/).waitFor();
      assert.equal(await page.getByTestId('remote-device-room-send').count(),0);
      mac.state.community.devices=[replacement,three];
      mac.state.rejectDeviceRoomPost=true;
      await page.getByTestId('remote-community-refresh').click();
      await page.getByTestId('remote-community-room-replaced').waitFor();
      await room(two.name).click();
      assert.equal(await composer.inputValue(),'');
      await composer.fill('이전 버전에서 대상 없는 질문으로 바뀌면 안 되는 글');
      await page.getByTestId('remote-device-room-send').click();
      await page.getByTestId('remote-device-room-send-error').getByText(/연결한 Mac을 업데이트/).waitFor();
      assert.equal(mac.state.posts.length,1);
      assert.equal(mac.state.asks.sent.length,0);

      await room(three.name).click();
      const originalThree='3호의 원래 작업';
      const editedThree='별도로 쓴 다음 작업 초안';
      mac.state.rejectDeviceRoomPost=false;
      await composer.fill('3호에서 먼저 완료한 작업');
      await page.getByTestId('remote-device-room-send').click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-device-room-draft"]')?.value==='');
      const earlierThree=mac.state.posts.at(-1);
      await room(two.name).click();
      await room(three.name).click();
      const earlierResult=page.locator(`[data-testid="remote-room-task"][data-request-id="${earlierThree.postId}"]`);
      await earlierResult.getByText('3호의 원래 요청 작업이 끝났습니다.').waitFor();
      await composer.fill(originalThree);
      mac.state.roomDeviceAckLost=three.ref;
      mac.state.pendingRoomTaskText=originalThree;
      await page.getByTestId('remote-device-room-send').click();
      await page.getByTestId('remote-device-room-send-error').getByText('작업 접수 응답이 끊겼습니다.').waitFor();
      await page.getByRole('button',{name:'전송 상태 확인',exact:true}).waitFor();
      const originalPost=mac.state.posts.at(-1);
      assert.equal(originalPost.text,originalThree);
      await checkOriginal(originalPost.postId);
      assert.equal(await earlierResult.count(),1,'checking one request keeps the earlier result');
      await shot(page,'device-room-delivery-unconfirmed');
      await composer.fill(editedThree);
      await page.getByTestId('remote-device-room-resend').click();
      await page.getByTestId('remote-device-room-receipt').waitFor();
      assert.deepEqual(mac.state.posts,[first,earlierThree,originalPost,originalPost]);
      assert.equal(await page.getByTestId('remote-device-room-receipt').getAttribute('data-request-id'),originalPost.postId);
      assert.equal(await composer.inputValue(),editedThree);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });

  await scenario('device-room-follows-renamed-ref',async()=>{
    const original={ref:'2'.repeat(16),name:'아젠투지2호 작업실',kind:'ops',platform:'darwin'};
    const renamed={...original,name:'아젠투지2호 개발팀'};
    const replacement={...original,ref:'7'.repeat(16)};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],roomPost:true,
      community:{devices:[original],messages:[]},asks:[]});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:402,height:874}});
    try{
      await connected(page);await openRooms(page);
      const tab=name=>page.getByTestId('remote-community-room').filter({has:page.getByText(name,{exact:true})});
      const draft=page.getByTestId('remote-device-room-draft');
      const submitted='원래 기기에 점검을 맡깁니다';
      const nextDraft='이전 작업 결과를 확인한 뒤 계속할 한국어 초안';
      await tab(original.name).click();
      await draft.fill(submitted);
      mac.state.roomDeviceAckLost=original.ref;
      mac.state.pendingRoomTaskText=submitted;
      await page.getByTestId('remote-device-room-send').click();
      await page.getByTestId('remote-device-room-send-error').getByText('작업 접수 응답이 끊겼습니다.').waitFor();
      await draft.fill(nextDraft);
      const [first]=mac.state.posts;
      await context.setOffline(true);
      await page.getByTestId('remote-community-offline').waitFor();
      // The old name now names a different endpoint. Only the original ref can carry the pending task.
      mac.state.community.devices=[replacement,renamed];
      await context.setOffline(false);
      await tab(renamed.name).waitFor({timeout:20_000});
      assert.equal(await tab(renamed.name).getAttribute('aria-selected'),'true');
      assert.equal(await tab(replacement.name).getAttribute('aria-selected'),'false');
      assert.equal(await draft.inputValue(),nextDraft);
      await page.getByRole('button',{name:'전송 상태 확인',exact:true}).waitFor();
      const exactReads=()=>mac.state.messages.filter(message=>message.request?.workspace?.action==='room.tasks'
        &&message.request.workspace.taskIds.length===1&&message.request.workspace.taskIds[0]===first.postId).length;
      const readsBefore=exactReads();
      await page.getByRole('button',{name:'전송 상태 확인',exact:true}).click();
      const deadline=Date.now()+4000;
      while(exactReads()===readsBefore&&Date.now()<deadline)await delay(25);
      assert.ok(exactReads()>readsBefore);
      assert.equal(mac.state.posts.length,1);
      await tab(replacement.name).click();
      assert.equal(await draft.inputValue(),'');
      assert.equal(await page.getByTestId('remote-device-room-resend').count(),0);
      await tab(renamed.name).click();
      assert.equal(await draft.inputValue(),nextDraft);
      await page.getByTestId('remote-device-room-resend').click();
      await page.getByTestId('remote-device-room-receipt').waitFor();
      assert.deepEqual(mac.state.posts,[first,first]);
      assert.equal(first.deviceRef,original.ref);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });

  await scenario('device-room-uses-attested-message-sender',async()=>{
    const current={ref:'7'.repeat(16),name:'아젠투지2호',kind:'ops',platform:'darwin'};
    const previousText='이 이름을 먼저 쓰던 기기의 전체방 메시지';
    const currentText='현재 기기가 보낸 전체방 메시지';
    const base={from:current.name,self:false,kind:'message'};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],attestMessageSenders:true,
      community:{devices:[current],messages:[
        {...base,seq:1,at:'2026-12-02T01:00:00Z',text:previousText,senderRef:null},
        {...base,seq:2,at:'2026-12-02T01:01:00Z',text:currentText,senderRef:current.ref},
      ]}});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:402,height:874}});
    try{
      await connected(page);await openRooms(page);
      const messages=page.getByTestId('remote-community-messages');
      const visibleLines=()=>messages.locator('article p').allTextContents();
      await messages.getByText(currentText,{exact:true}).waitFor({timeout:15_000});
      assert.deepEqual(await visibleLines(),[previousText,currentText]);
      await page.getByRole('tab',{name:current.name,exact:true}).click();
      await messages.getByText(currentText,{exact:true}).waitFor();
      assert.deepEqual(await visibleLines(),[currentText],'a matching display name cannot assign a departed sender to this device');
      await page.getByRole('tab',{name:'전체방',exact:true}).click();
      await messages.getByText(previousText,{exact:true}).waitFor();
      assert.deepEqual(await visibleLines(),[previousText,currentText]);
      const operations=mac.state.messages.filter(message=>message.type==='terminal.request').map(message=>message.request.workspace);
      const reads=operations.filter(request=>request?.action==='community.read');
      assert.ok(reads.length>0);
      assert.ok(reads.every(request=>request.messageDeviceRefs===true),'room history requests opt in to the attested sender field');
      assert.equal(operations.filter(request=>['community.send','room.post','community.ask'].includes(request?.action)).length,0);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });

  await scenario('device-room-requires-replacement-selection',async()=>{
    const original={ref:'2'.repeat(16),name:'아젠투지2호',kind:'ops',platform:'darwin'};
    const replacement={...original,ref:'7'.repeat(16)};
    const message=(seq,text)=>({seq,from:original.name,self:false,kind:'message',text,at:new Date().toISOString()});
    const oldLine='원래 기기가 전체방에 남긴 글',newLine='교체 기기가 전체방에 남긴 글';
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],roomPost:true,
      community:{devices:[original],messages:[message(1,oldLine)]},asks:[]});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:402,height:874}});
    try{
      await connected(page);await openRooms(page);
      const tab=page.getByRole('tab',{name:original.name,exact:true});
      const draft=page.getByTestId('remote-device-room-draft');
      const block=page.getByTestId('remote-community-room-replaced');
      const refresh=()=>page.getByTestId('remote-community-refresh').click();
      await tab.click();
      await page.getByTestId('remote-community-messages').getByText(oldLine,{exact:true}).waitFor();
      mac.state.roomDeviceAckLost=original.ref;
      mac.state.pendingRoomTaskText='원래 기기에 맡긴 작업';
      await draft.fill(mac.state.pendingRoomTaskText);
      await page.getByTestId('remote-device-room-send').click();
      await page.getByTestId('remote-device-room-send-error').getByText('작업 접수 응답이 끊겼습니다.').waitFor();
      const [posted]=mac.state.posts;
      const edited='응답을 기다리며 원래 방에서 편집한 한국어 초안';
      await draft.fill(edited);
      mac.state.community.devices=[replacement];
      mac.state.community.messages.push(message(2,newLine));
      await refresh();await block.waitFor({timeout:10_000});
      assert.equal(await tab.getAttribute('aria-selected'),'false');
      for(const testId of ['remote-device-room-compose','remote-device-room-resend','remote-room-task-results',
        'remote-community-room-task','remote-community-room-drive','remote-community-room-ops-voice','remote-community-messages'])
        assert.equal(await page.getByTestId(testId).count(),0,testId);
      await page.getByTestId('remote-community-bots-toggle').click();
      const chip=page.getByTestId('remote-community-bot').filter({has:page.getByText(original.name,{exact:true})});
      await chip.getByText('이 이름의 대화 기록은 전체방에서 확인하세요.').waitFor();
      assert.equal(await chip.getByText(newLine,{exact:true}).count(),0);
      assert.equal(await chip.getByLabel(/읽지 않음/).count(),0);
      const hall=page.getByTestId('remote-community-bot').filter({has:page.getByText('전체방',{exact:true})});
      await hall.getByText(newLine,{exact:true}).waitFor();
      await page.getByTestId('remote-community-bots-toggle').click();
      mac.state.community.devices=[original];await refresh();
      await draft.waitFor();
      assert.equal(await draft.inputValue(),edited);
      await page.getByTestId('remote-device-room-resend').waitFor();
      assert.equal(await page.getByTestId('remote-community-messages').count(),0);
      assert.deepEqual(mac.state.posts,[posted]);
      mac.state.community.devices=[replacement];await refresh();await block.waitFor();
      await tab.click();
      await draft.waitFor();
      assert.equal(await draft.inputValue(),'');
      assert.equal(await page.getByTestId('remote-device-room-resend').count(),0);
      assert.equal(await page.getByTestId('remote-room-task-results').count(),0);
      assert.equal(await page.getByTestId('remote-community-messages').count(),0);
      await draft.fill('새 기기에 명시적으로 보내는 새 작업');
      await page.getByTestId('remote-device-room-send').click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-device-room-draft"]')?.value==='');
      assert.equal(mac.state.posts.length,2);
      assert.equal(mac.state.posts[1].deviceRef,replacement.ref);
      assert.notEqual(mac.state.posts[1].postId,posted.postId);
      assert.ok(mac.state.messages.filter(row=>row.request?.workspace?.action==='community.read')
        .every(row=>!('deviceRef' in row.request.workspace)));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });

  await scenario('rooms-catalog-refresh-keeps-draft', async () => {
    const mac = await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[],messages:[]},asks:[]});
    const {page,context,errors}=await openPortal(browser,mac);
    let finishCatalog;
    try {
      await connected(page);
      await openRooms(page);
      const draft=page.getByTestId('remote-community-ask-draft');
      const question='같은 요청 아젠투지 상태를 확인해 주세요';
      const missingReply='질문 접수 응답이 끊겼습니다.';
      await draft.fill(question);
      mac.state.asks.failNext=missingReply;
      await page.getByTestId('remote-community-ask-send').click();
      await page.getByText(missingReply,{exact:true}).waitFor({timeout:15_000});
      assert.equal(mac.state.asks.sent.length,1);

      mac.state.refreshCatalog={nextPage:new Promise(resolve=>{finishCatalog=resolve;}),ops:true};
      await page.getByTestId('remote-refresh').click();
      await page.getByTestId('remote-community-ops-pending').waitFor({timeout:15_000});
      assert.equal(await page.getByTestId('remote-community-ask-send').count(),0,'incomplete catalog cannot send');
      assert.equal(mac.state.asks.sent.length,1);
      finishCatalog();
      await draft.waitFor({timeout:15_000});
      assert.equal(await draft.inputValue(),question,'same pairing and OPS keep the draft');
      await page.getByTestId('remote-community-ask-resend').click();
      await page.getByTestId('remote-community-ask').getByText(question).waitFor({timeout:15_000});
      assert.deepEqual(mac.state.asks.sent.map(a=>a.fanoutId),[mac.state.asks.sent[0].fanoutId,mac.state.asks.sent[0].fanoutId]);

      await draft.fill('권한 삭제와 함께 지울 초안');
      mac.state.refreshCatalog={nextPage:null,ops:false};
      await page.getByTestId('remote-refresh').click();
      await page.getByTestId('remote-community-ops-missing').waitFor({timeout:15_000});
      assert.equal(await page.getByTestId('remote-community-ask-send').count(),0);
      mac.state.refreshCatalog=null;
      await page.getByTestId('remote-refresh').click();
      await draft.waitFor({timeout:15_000});
      assert.equal(await draft.inputValue(),'','a fully removed OPS cannot revive the previous draft');
      assert.deepEqual(errors,[]);
    } finally {finishCatalog?.();await context.close();}
  });

  await scenario('rooms-next-task-receipt', async () => {
    const ops = {ref:'2'.repeat(16),name:'아젠투지2호',kind:'ops',platform:'win32',opsReceiveReady:true};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[ops],messages:[]},asks:[],roomPost:true});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:402,height:874}});
    const draft=page.getByTestId('remote-community-ask-draft');
    const send=page.getByTestId('remote-community-ask-send');
    const cards=page.getByTestId('remote-room-task');
    const receipt=page.getByTestId('remote-community-ask-task');
    try {
      await connected(page);
      await openRooms(page);
      await page.getByTestId('remote-community-ask-mode-task').click();
      await draft.fill('@2호 첫 작업');
      await send.click();
      await cards.first().waitFor({timeout:15_000});
      const first=mac.state.posts[0].postId;
      assert.equal(await cards.first().getAttribute('data-request-id'),first);

      mac.state.pendingRoomTaskText='@2호 두 번째 작업';
      await draft.fill(mac.state.pendingRoomTaskText);
      await send.click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-community-ask-draft"]')?.value==='',null,{timeout:15_000});
      await receipt.waitFor({timeout:5000});
      const second=mac.state.posts[1].postId;
      assert.equal(await receipt.getAttribute('data-request-id'),second);
      assert.equal(await cards.count(),1);
      assert.equal(await cards.first().getAttribute('data-request-id'),first);
      assert.match(await receipt.innerText(),/2호.*작업 기록/);
      assert.match(await page.locator('.remote-community-ask-cost').innerText(),/전체방/);

      mac.state.pendingRoomTaskText=undefined;
      await page.getByTestId('remote-community-refresh').click();
      await page.locator(`[data-testid="remote-room-task"][data-request-id="${second}"]`).waitFor({timeout:15_000});
      assert.equal(await receipt.count(),0);
      assert.equal(mac.state.posts.length,2,'checking the result sends no additional task');

      const originalText='@2호 응답이 끊긴 작업';
      mac.state.pendingRoomTaskText=originalText;
      mac.state.roomHallTaskAckLost=originalText;
      await draft.fill(originalText);
      await send.click();
      await page.getByTestId('remote-community-ask-error').getByText('작업 접수 응답이 끊겼습니다.').waitFor();
      const original=mac.state.posts.at(-1);
      const receiptReads=()=>mac.state.messages.filter(message=>message.type==='terminal.request'
        &&message.request.workspace?.action==='room.tasks'&&message.request.workspace.taskIds.length===1
        &&message.request.workspace.taskIds[0]===original.postId).length;
      const readsBefore=receiptReads();
      await send.click();
      const deadline=Date.now()+4000;
      while(receiptReads()===readsBefore&&mac.state.posts.length===3&&Date.now()<deadline)await delay(30);
      assert.equal(mac.state.posts.length,3,'checking an unconfirmed task does not dispatch work');
      assert.ok(receiptReads()>readsBefore,'checking reads only the original task ID');
      assert.equal(await cards.count(),2,'checking that task keeps earlier results visible');

      const replacement={...ops,ref:'4'.repeat(16),name:'아젠투지2호-교체'};
      mac.state.community.devices=[replacement];
      await page.getByTestId('remote-community-refresh').click();
      const replacementTab=page.getByTestId('remote-community-room').filter({hasText:replacement.name});
      await replacementTab.waitFor();
      await page.getByTestId('remote-community-ask-resend').click();
      await page.getByTestId('remote-community-ask-error').getByText(/수신 기기가 바뀌었습니다/).waitFor();
      assert.equal(mac.state.posts.length,3,'a replacement device cannot receive a resend');
      mac.state.community.devices=[ops];
      await page.getByTestId('remote-community-refresh').click();
      await replacementTab.getByText('목록에 없음').waitFor();
      await page.getByTestId('remote-community-ask-mode-ask').click();
      await draft.fill('다음 한국어 질문 초안');
      await page.getByTestId('remote-community-ask-resend').click();
      await receipt.waitFor();
      assert.deepEqual(mac.state.posts.slice(2),[original,original]);
      assert.equal(await receipt.getAttribute('data-request-id'),original.postId);
      assert.equal(await draft.inputValue(),'다음 한국어 질문 초안');
      assert.equal(await page.getByTestId('remote-community-ask-mode-ask').getAttribute('aria-checked'),'true');
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });

  await scenario('rooms-question-receipt-after-lost-ack', async () => {
    const two = {ref:'2'.repeat(16),name:'아젠투지2호',kind:'ops',platform:'win32',opsReceiveReady:true};
    const mac = await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[two],messages:[]},asks:[],roomPost:true});
    const {page,context,errors} = await openPortal(browser,mac,{viewport:{width:402,height:874}});
    let releaseRead;
    try {
      await connected(page);
      await openRooms(page);
      const draft = page.getByTestId('remote-community-ask-draft');
      const failure = page.getByTestId('remote-community-ask-error');
      const text = '@2호 검사가 끝났나요?';
      await draft.fill(text);
      const receiptRead = Promise.withResolvers();
      mac.state.roomQuestionAckLost = {text,started:receiptRead.resolve,wait:new Promise(resolve=>{releaseRead=resolve;})};
      await page.getByTestId('remote-community-ask-send').click();
      await page.getByText('질문 접수 응답이 끊겼습니다.',{exact:true}).waitFor();
      assert.equal(await draft.inputValue(),text,'the unconfirmed question remains in the composer');
      assert.equal(await Promise.race([receiptRead.promise.then(()=>true),delay(5_000,false,{ref:false})]),true,
        'an unconfirmed named question gets an automatic receipt read before the idle poll');
      const [posted] = mac.state.posts;
      const [record] = mac.state.asks.list;
      assert.equal(record.fanoutId,posted.postId);
      const exactReads=()=>mac.state.messages.filter(message=>message.type==='terminal.request'
        &&message.request.workspace?.action==='community.asks'&&message.request.workspace.fanoutId===posted.postId);
      mac.state.asks.older=[record];
      mac.state.asks.list=Array.from({length:3},(_,index)=>({
        ...record,fanoutId:`71000000-0000-4000-8000-${String(index).padStart(12,'0')}`,
        question:`나중에 보낸 질문 ${index}`,at:record.at+index+1,label:'답 1/1 · 완료',tone:'ok',settled:true,devices:[],
      }));
      record.label='답 1/1 · 완료';
      record.tone='ok';
      record.settled=true;
      record.devices=[{name:'아젠투지2호',label:'답변 완료',tone:'ok',result:'2호 시험 결과가 돌아왔습니다.'}];
      await draft.fill('이어 쓰는 새 한국어 질문');
      releaseRead();
      const receipt = page.locator(`[data-fanout="${posted.postId}"]`);
      await receipt.getByText('2호 시험 결과가 돌아왔습니다.',{exact:true}).waitFor({timeout:8000});
      assert.equal(exactReads().length,1,'the receipt lookup uses the original fan-out ID');
      await failure.waitFor({state:'hidden'});
      assert.equal(await draft.inputValue(),'이어 쓰는 새 한국어 질문','a late receipt cannot clear the new draft');
      assert.equal(mac.state.posts.length,1,'receipt recovery never dispatches the question again');
      assert.equal(mac.state.asks.sent.length,0,'receipt recovery does not use the older send operation');
      await page.getByTestId('remote-community-refresh').click();
      await page.getByText('나중에 보낸 질문 2',{exact:true}).waitFor();
      assert.equal(await receipt.getByText('2호 시험 결과가 돌아왔습니다.',{exact:true}).count(),1);
      assert.deepEqual(errors,[]);
    } finally {releaseRead?.();await context.close();}
  });

  await scenario('rooms-original-question-after-reload',async()=>{
    const peer={ref:'2'.repeat(16),name:'아젠투지2호',kind:'ops',platform:'darwin'};
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],roomPost:true,
      community:{devices:[peer],messages:[]},asks:[]});
    const {page,context,errors}=await openPortal(browser,mac);
    const beforeReload=Promise.withResolvers(),afterReload=Promise.withResolvers();
    try{
      await connected(page);await openRooms(page);
      const question='@2호 원래 보낸 한국어 질문입니다';
      const nextDraft='완료되면 다음 한국어 입력도 확인해 주세요';
      const editor=page.getByTestId('remote-community-ask-draft');
      await editor.fill(question);
      const started=Promise.withResolvers();
      mac.state.roomQuestionAckLost={text:question,started:started.resolve,wait:beforeReload.promise};
      await page.getByTestId('remote-community-ask-send').click();
      await page.getByText('질문 접수 응답이 끊겼습니다.',{exact:true}).waitFor();
      await started.promise;
      const [original]=mac.state.asks.list;
      const receiptSlots=()=>page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('agentstoz.hallQuestion.'))
        .map(key=>sessionStorage.getItem(key)));
      assert.deepEqual(await receiptSlots(),[original.fanoutId]);
      const slot=await page.evaluate(()=>Object.keys(sessionStorage).find(key=>key.startsWith('agentstoz.hallQuestion.')));
      mac.state.asks.older=[{...original,settled:true,tone:'ok',label:'답변 완료',
        devices:[{name:peer.name,label:'답변 완료',tone:'ok',result:'원래 질문에 대한 2호의 답입니다.'}]}];
      mac.state.asks.list=Array.from({length:3},(_,index)=>({...original,fanoutId:crypto.randomUUID(),question:'다른 최신 질문 '+index,
        at:original.at+index+1,settled:true,canResend:false,devices:[],tone:'ok',label:'완료'}));
      const readsBefore=mac.state.messages.filter(message=>message.request?.workspace?.fanoutId===original.fanoutId).length;
      mac.state.asks.holdExact={id:original.fanoutId,wait:afterReload.promise};
      await reloadPage(page,errors,{waitUntil:'domcontentloaded'});
      beforeReload.resolve();
      await connected(page);
      if(!(await editor.isVisible()))await openRooms(page);
      await page.getByTestId('remote-community-restored-question').waitFor({timeout:20_000});
      assert.equal(await editor.inputValue(),'');
      await editor.fill(nextDraft);
      afterReload.resolve();
      const receipt=page.locator('[data-fanout="'+original.fanoutId+'"]');
      await receipt.getByText('원래 질문에 대한 2호의 답입니다.').waitFor({timeout:8000});
      const readsAfter=mac.state.messages.filter(message=>message.request?.workspace?.fanoutId===original.fanoutId).length;
      assert.ok(readsAfter>readsBefore);
      await page.getByTestId('remote-community-restored-question').waitFor({state:'hidden'});
      assert.equal(await editor.inputValue(),nextDraft);
      assert.deepEqual(await receiptSlots(),[]);
      assert.equal(mac.state.posts.length,1,'recovering a question only reads the original ID');
      assert.equal(mac.state.asks.sent.length,0);

      // A syntactically valid answer for someone else's question cannot satisfy or discard this lookup.
      const wrong={...original,fanoutId:crypto.randomUUID(),question:'원래 질문과 무관한 영수증'};
      mac.state.asks.wrongExact=wrong;
      await page.evaluate(({key,id})=>sessionStorage.setItem(key,id),{key:slot,id:original.fanoutId});
      await reloadPage(page,errors,{waitUntil:'domcontentloaded'});
      await connected(page);
      if(!(await editor.isVisible()))await openRooms(page);
      await page.getByTestId('remote-community-ask-read-error').getByText('원래 질문과 다른 영수증을 받았습니다.').waitFor({timeout:15_000});
      assert.deepEqual(await receiptSlots(),[original.fanoutId]);
      assert.equal(await page.locator('[data-fanout="'+wrong.fanoutId+'"]').count(),0);
      assert.equal(mac.state.posts.length,1);
      assert.equal(mac.state.asks.sent.length,0);
      mac.state.asks.wrongExact=null;
      await page.getByTestId('remote-community-restored-question').getByRole('button',{name:'전송 상태 확인'}).click();
      await receipt.getByText('원래 질문에 대한 2호의 답입니다.').waitFor({timeout:8000});
      assert.deepEqual(await receiptSlots(),[]);

      // A downgraded Mac can still list the public hall. That list cannot confirm a private pairing-bound lookup.
      const unresolved=crypto.randomUUID();
      mac.state.asks.rejectExact=true;
      await page.evaluate(({key,id})=>sessionStorage.setItem(key,id),{key:slot,id:unresolved});
      await reloadPage(page,errors,{waitUntil:'domcontentloaded'});
      await connected(page);
      if(!(await editor.isVisible()))await openRooms(page);
      const unknown=page.getByTestId('remote-community-restored-question');
      await unknown.getByText(/이 Mac은 원래 질문 조회를 지원하지 않습니다/).waitFor({timeout:15_000});
      assert.deepEqual(await receiptSlots(),[unresolved]);
      assert.equal(await unknown.getByRole('button').count(),0);
      assert.equal(mac.state.posts.length,1);
      assert.equal(mac.state.asks.sent.length,0,'a downgrade never replays a send on the old transport');

      const exactReads=id=>mac.state.messages.filter(message=>message.request?.workspace?.fanoutId===id).length;
      const priorReads=exactReads(unresolved);
      await context.addInitScript(()=>{
        const get=Storage.prototype.getItem;
        Storage.prototype.getItem=function(key){
          if(key.startsWith('agentstoz.hallQuestion.'))throw new DOMException('fixture blocks receipt storage','SecurityError');
          return get.call(this,key);
        };
      });
      await reloadPage(page,errors,{waitUntil:'domcontentloaded'});
      await connected(page);
      if(!(await editor.isVisible()))await openRooms(page);
      await editor.waitFor({timeout:15_000});
      assert.equal(await unknown.count(),0);
      assert.equal(exactReads(unresolved),priorReads,'blocked receipt storage cannot recover an ID from a different source');
      assert.equal(mac.state.posts.length,1);
      assert.deepEqual(errors,[]);
    }finally{beforeReload.resolve();afterReload.resolve();await context.close();}
  });

  await scenario('rooms-post-router', async () => {
    // P3: 전체방 from the phone routes by @ on the connected Mac (room.post); 질문 is the default, 작업 goes to one device.
    const PHONE = { width: 402, height: 874 };
    const two = { ref: '2'.repeat(16), name: '아젠투지2호 / 아젠투지(OPS)', kind: 'ops', platform:'win32' };
    const five = { ref: '5'.repeat(16), name: '아젠투지5호-집', kind: 'ops' };
    const mac = await fixtureMac({ project: { role: 'ops' }, features: ['workspace-v1'], community: { unread: 0, devices: [two, five], messages: [] }, asks: [], roomPost: true, roomTaskAckLost: true });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: PHONE });
    try {
      await connected(page);
      await openRooms(page);
      await page.getByTestId('remote-community-ask-compose').waitFor({ timeout: 15_000 });
      assert.equal(await page.getByTestId('remote-community-ask-mode-ask').getAttribute('aria-checked'), 'true', '질문 is the default');
      const draft = page.getByTestId('remote-community-ask-draft');
      await draft.fill('@');
      assert.deepEqual(await page.getByTestId('remote-community-ask-mention').allInnerTexts(), ['@5호-집', '@모두']);
      assert.ok(await page.getByTestId('remote-community-ask-mention').first().evaluate(el => el.getBoundingClientRect().height >= 36), 'chips are tappable');
      await page.getByTestId('remote-community-ask-mention').first().click();
      assert.equal(await draft.inputValue(), '@5호-집 ');
      await draft.fill('@5호 빌드 번호 알려줘');
      assert.equal(await page.getByTestId('remote-community-ask-route').innerText(), '받는 기기: 5호-집');
      assert.equal(await page.getByTestId('remote-community-ask-send').innerText(), '묻기');
      await shot(page, `rooms-post-mention-${ENGINE.name()}`);
      await page.getByTestId('remote-community-ask-send').click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-community-ask"]').length === 1, null, { timeout: 15_000 });
      assert.deepEqual(mac.state.posts.map(p => [p.text, p.postMode]), [['@5호 빌드 번호 알려줘', 'ask']], 'the Mac gets the post as typed and routes it');
      assert.equal(mac.state.asks.sent.length, 0, 'not the old ask-everyone path');
      assert.equal(await draft.inputValue(), '');
      await draft.fill('@7호 상태');
      assert.match(await page.getByTestId('remote-community-ask-route').innerText(), /「@7호」에 맞는 기기가 없습니다/);
      assert.equal(await page.getByTestId('remote-community-ask-route').getAttribute('data-error'), 'true');
      assert.equal(await page.getByTestId('remote-community-ask-send').isDisabled(),true);
      assert.equal(mac.state.posts.length, 1, 'nothing sent for an unknown name');
      await page.getByTestId('remote-community-ask-mode-task').click();
      await draft.fill('로그 정리해 줘');
      assert.match(await page.getByTestId('remote-community-ask-route').innerText(), /선임/);
      assert.equal(await page.getByTestId('remote-community-ask-send').isEnabled(),true,'the connected Mac owns implicit routing');
      await draft.fill('@2호 로그 정리해 줘');
      assert.match(await page.getByTestId('remote-community-ask-route').innerText(),/2호 · Windows · 작업은 아직 못 받음/);
      assert.equal(await draft.getAttribute('aria-describedby'),await page.getByTestId('remote-community-ask-route').getAttribute('id'));
      assert.equal(await page.getByTestId('remote-community-ask-send').isDisabled(),true);
      assert.equal(mac.state.posts.length,1,'the unready receiver gets no attempt');
      mac.state.community.devices=[{...two,opsReceiveReady:true},five];
      await page.getByTestId('remote-community-refresh').click();
      await page.getByTestId('remote-community-ask-route').filter({hasText:'그 기기 방에 작업으로 남습니다'}).waitFor({timeout:10_000});
      assert.equal(await page.getByTestId('remote-community-ask-route').innerText(), '받는 기기: 2호 · 그 기기 방에 작업으로 남습니다');
      assert.equal(await page.getByTestId('remote-community-ask-send').innerText(), '작업 맡기기');
      await page.getByTestId('remote-community-ask-send').click();
      const result = page.getByTestId('remote-room-task');
      await result.getByText('2호의 원래 요청 작업이 끝났습니다.').waitFor({ timeout: 15_000 });
      assert.equal(await result.getAttribute('data-request-id'), mac.state.posts.at(-1).postId);
      const taskReads = mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'room.tasks');
      assert.ok(taskReads.some(m => m.request.workspace.taskIds.includes(mac.state.posts.at(-1).postId)), 'looks up the original ID');
      assert.equal(mac.state.posts.filter(p => p.postMode === 'task').length, 1, 'reading its answer never sends a new task');
      assert.deepEqual(mac.state.posts.at(-1).postMode, 'task');
      assert.equal(await draft.inputValue(), '');
      await shot(page, `rooms-post-task-${ENGINE.name()}`);
      await page.getByTestId('remote-community-ask-mode-ask').click();
      await draft.fill('선임에게 상태를 확인합니다');
      await page.getByTestId('remote-community-ask-send').click();
      await page.getByText('선임이 원래 질문에 답했습니다.').waitFor({timeout:20_000});
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-community-ask-draft"]')?.value==='',null,{timeout:8_000});
      const implicit = mac.state.posts.filter(post=>post.text==='선임에게 상태를 확인합니다');
      assert.equal(implicit.length,1,'a lost admission answer is recovered by reading, without resending');
      assert.equal(await page.getByText('선임이 원래 질문에 답했습니다.').locator('..').getAttribute('data-request-id'),implicit[0].postId);
      await page.getByTestId('remote-community-ask-mode-task').click();
      mac.state.community.devices=[two];
      await page.getByTestId('remote-community-refresh').click();
      await page.getByTestId('remote-community-room').filter({hasText:'2호'}).getByText('수신 준비 중').waitFor({timeout:10_000});
      await draft.fill('선임에게 맡길 테스트');
      await page.getByTestId('remote-community-ask-send').click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="remote-community-ask-draft"]')?.value==='');
      assert.deepEqual(mac.state.posts.map(post=>[post.text,post.postMode]).at(-1),['선임에게 맡길 테스트','task'],'the host receives the original unaddressed post even with no known ready peer');
      mac.state.community.devices=[five,{...five,ref:'6'.repeat(16)}];
      await page.getByTestId('remote-community-refresh').click();
      await draft.fill('@5호-집 작업');
      await page.getByTestId('remote-community-ask-route').filter({hasText:'맞는 기기가 여럿'}).waitFor({timeout:10_000});
      assert.equal(await page.getByTestId('remote-community-ask-send').isDisabled(),true,'distinct receivers with the same display name cannot be silently collapsed');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('rooms-hall-live', async () => {
    const mac=await fixtureMac({project:{role:'ops'},features:['workspace-v1'],community:{devices:[],messages:[]},asks:[]});
    const {page,context,errors}=await openPortal(browser,mac);
    const reads=()=>mac.state.messages.filter(m=>m.type==='terminal.request'&&m.request.workspace?.action==='community.asks').length;
    const settled=(number,question)=>({fanoutId:'70000000-0000-4000-8000-'+String(number).padStart(12,'0'),
      question,at:Date.now(),label:'답 1/1',tone:'ok',settled:true,canResend:false,devices:[{name:'3호',label:'완료',tone:'ok',result:'시험 완료'}],skipped:[]});
    try {
      await connected(page);
      await openRooms(page);
      await page.getByTestId('remote-community-ask-compose').waitFor({timeout:15_000});
      assert.equal(reads(),1);
      mac.state.asks.list.push(settled(51,'데스크톱에서 새로 물은 질문'));
      await page.getByText('데스크톱에서 새로 물은 질문',{exact:true}).waitFor({timeout:42_000});
      assert.equal(reads(),2,'an empty hall picked up the new completed desktop question on its next idle read');
      await page.evaluate(()=>{
        Object.defineProperty(document,'hidden',{configurable:true,value:true});
        document.dispatchEvent(new Event('visibilitychange'));
      });
      mac.state.asks.list.push(settled(52,'복귀 뒤에 보일 질문'));
      await sleep(31_500);
      assert.equal(reads(),2,'even the idle interval does not read a hidden page');
      await page.evaluate(()=>{
        Object.defineProperty(document,'hidden',{configurable:true,value:false});
        for(let i=0;i<4;i++)document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.getByText('복귀 뒤에 보일 질문',{exact:true}).waitFor({timeout:10_000});
      assert.equal(reads(),3,'foreground recovery coalesces overlapping read triggers');
      assert.deepEqual(mac.state.asks.sent,[]);
      assert.deepEqual(mac.state.posts,[]);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });

  await scenario('rooms-own-mac', async () => {
    // Before 2026-11-08 the phone's 「커뮤니티」 pane was the channel/project screen, whose first channel is the connected Mac
    // itself — usable without OPS or the community. Merged into 「아젠투지 대화」, it must stay one tap away in both states.
    const cases = [
      ['no OPS scope', { features: ['workspace-v1'] }, 'remote-community-ops-missing'],
      ['outside the community', { project: { role: 'ops' }, features: ['workspace-v1'], community: { inside: false, devices: [], messages: [] } }, 'remote-community'],
    ];
    for (const [label, options, pane] of cases) {
      const mac = await fixtureMac(options);
      const { page, context, errors } = await openPortal(browser, mac);
      try {
        await connected(page);
        await openMore(page);
        await page.getByTestId('remote-rooms-toggle').click();
        await page.getByTestId(pane).waitFor({ timeout: 15_000 });
        if (pane === 'remote-community') {
          await page.waitForFunction(() => /입장하지 않았습니다/.test(document.querySelector('[data-testid="remote-community-state"]')?.textContent ?? ''), null, { timeout: 15_000 })
            .catch(async error => { throw new Error(`${label}: ${error.message}\n${(await page.locator('[data-testid^="remote-community"]').allTextContents()).join(' | ')}`); });
        }
        const give = page.getByTestId('remote-community-open-community');
        await give.waitFor({ timeout: 10_000 }).catch(() => { throw new Error(`${label}: no 「작업 맡기기」 for the connected Mac`); });
        assert.match(await text(page.getByTestId('remote-community-own-mac-task')), /이 Mac의 프로젝트에는 「작업 맡기기」로/, label);
        await give.click();
        await page.getByTestId('community-workspace').waitFor({ state: 'visible', timeout: 10_000 });
        assert.equal(await page.locator('.community-channels button[aria-pressed="true"]').getAttribute('aria-label'), '# 테스트 Mac', `${label}: the connected Mac's channel`);
        await page.getByTestId('remote-rooms-back').click();
        await page.getByTestId(pane).waitFor({ state: 'visible', timeout: 10_000 });
        await shot(page, `rooms-own-mac-${pane}-${ENGINE.name()}`);
        assert.deepEqual(errors, [], label);
      } finally { await context.close(); }
    }
  });

  await scenario('member-timeout', async () => {
    // Cold load on a slow network: the network card, no raw code, no migrations — and it recovers by itself.
    {
      const mac = await fixtureMac();
      mac.state.memberHangMs = 14_000;
      const { page, context } = await openPortal(browser, mac);
      try {
        await page.waitForSelector('[data-testid="remote-membership-error"], [data-testid="remote-membership-network"]', { timeout: 30_000 });
        assert.equal(await page.getByTestId('remote-membership-error').count(), 0, 'a slow answer is not the locked card');
        const card = page.getByTestId('remote-membership-network');
        const cardText = await text(card);
        assert.doesNotMatch(cardText, /PORTAL_AUTH_|마이그레이션/, cardText);
        assert.doesNotMatch(cardText, /이 기기 로그인 초기화/);
        await shot(page, `member-timeout-${ENGINE.name()}`);
        mac.state.memberHangMs = 0;
        await connected(page).catch(async () => { throw new Error(`no recovery after the network got fast: ${await page.locator('main').innerText()}`); });
      } finally { await context.close(); }
    }
    // A verified page: a slow re-check keeps it.
    {
      const mac = await fixtureMac();
      const { page, context } = await openPortal(browser, mac);
      try {
        await connected(page);
        mac.state.memberHangMs = 14_000;
        const before = mac.state.memberChecks;
        await page.evaluate(() => new BroadcastChannel('portmgr-auth').postMessage({ event: 'SIGNED_IN', session: JSON.parse(localStorage.getItem('portmgr-auth')) }));
        for (let i = 0; i < 50 && mac.state.memberChecks === before; i += 1) await sleep(100);
        assert.ok(mac.state.memberChecks > before, 'the re-check really ran');
        await sleep(12_000);
        assert.equal(await page.getByTestId('remote-membership-error').count(), 0, 'a verified page is not thrown out for a slow answer');
        assert.equal(await page.getByTestId('remote-connection-state').count(), 1);
      } finally { await context.close(); }
    }
  });

  await scenario('action-copy', async () => {
    const mac = await fixtureMac();
    const { page, context, dialogs } = await openPortal(browser, mac);
    try {
      await connected(page);
      // 「더 보기」: its two pane buttons start the row together. One auto margin each had left 「아젠투지 대화」 mid-row and
      // 「대직」 at the row's end (실기 2026-11-24).
      await page.getByTestId('remote-workroom-more-toggle').waitFor({ state: 'visible', timeout: 15_000 });
      await openMore(page);
      const paneRow = await page.locator('.workspace-more-content > .workspace-project-source').boundingBox();
      const roomsBox = await page.getByTestId('remote-rooms-toggle').boundingBox();
      const dutyBox = await page.getByTestId('remote-duty-toggle').boundingBox();
      assert.ok(roomsBox.x - paneRow.x <= 1, `「아젠투지 대화」 starts the row (${roomsBox.x - paneRow.x}px in)`);
      assert.ok(dutyBox.x - (roomsBox.x + roomsBox.width) <= 12, `「대직」 sits next to it (${dutyBox.x - (roomsBox.x + roomsBox.width)}px apart)`);
      await openProjectList(page);
      await page.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true; }));
      const checks = [
        { label: 'Pull', confirm: /git pull/, done: /git pull/ },
        { label: 'Finder', confirm: /Finder에서/, done: /Finder에서 .*열었습니다/ },
        { label: '브라우저', confirm: /브라우저에서/, done: /브라우저에서 .*열었습니다/ },
      ];
      for (const check of checks) {
        const button = page.locator('button', { hasText: new RegExp(`^\\s*${check.label}\\s*$`) }).first();
        await button.waitFor({ timeout: 10_000 });
        // The result must not move what was pressed, and must be on screen where the person is: in the page flow it opened
        // above a scrolled list and pushed every control down by its height (실기 2026-11-24, iOS has no scroll anchoring).
        await button.scrollIntoViewIfNeeded();
        const pressedAt = await button.boundingBox();
        const asked = dialogs.length;
        await button.click();
        for (let i = 0; i < 40 && dialogs.length === asked; i += 1) await sleep(50);
        const question = dialogs.at(-1)?.message ?? '';
        assert.doesNotMatch(question, /기능을 실행할까요/, `confirm for ${check.label}: ${question}`);
        assert.match(question, check.confirm, `confirm for ${check.label}: ${question}`);
        await page.waitForFunction(() => /습니다/.test(document.querySelector('.remote-notice')?.textContent ?? '') && !/기다리는 중/.test(document.querySelector('.remote-notice')?.textContent ?? ''), null, { timeout: 10_000 });
        const notice = await text(page.locator('.remote-notice').first());
        assert.doesNotMatch(notice, /요청을 완료했습니다/, `notice for ${check.label}: ${notice}`);
        assert.match(notice, check.done, `notice for ${check.label}: ${notice}`);
        const stillAt = await button.boundingBox();
        assert.ok(Math.abs(stillAt.y - pressedAt.y) <= 2, `${check.label}: the pressed button moved ${stillAt.y - pressedAt.y}px when its result appeared`);
        const noticeBox = await page.getByTestId('remote-notice').boundingBox();
        const tabBar = await page.locator('nav.workspace-navigation').boundingBox();
        assert.ok(noticeBox.y >= 0 && noticeBox.y + noticeBox.height <= tabBar.y + 1, `${check.label}: the result is on screen above the tab bar (${JSON.stringify(noticeBox)})`);
        if (check !== checks.at(-1)) {
          await page.getByTestId('remote-notice-close').click();
          assert.equal(await page.getByTestId('remote-notice').count(), 0, 'the notice closes when asked');
        }
      }
      await shot(page, `action-copy-${ENGINE.name()}`);
      // A result belongs to the tab it happened on: it does not follow the person onto another tab.
      assert.equal(await page.getByTestId('remote-notice').count(), 1);
      await page.locator('nav.workspace-navigation [data-workspace-tab="bookmarks"]').click();
      assert.equal(await page.getByTestId('remote-notice').count(), 0, 'the notice does not follow onto another tab');
    } finally { await context.close(); }
  });

  await scenario('ops-dates', async () => {
    for (const locale of ['ko-KR', 'en-US']) {
      const created = '2026-10-15T23:40:00.000Z';
      const mac = await fixtureMac({
        ops: { state: 'ready', backend: 'app-data', pendingCount: 2, lastSavedAt: '2026-10-16T05:04:05.000Z', syncState: 'current' },
        opsCandidates: { revision: 'a'.repeat(64), candidates: [
          { id: 'cand-1', title: '휴대폰 원격 제어 결정', body: '`bun test`를 커밋 전에 돌린다.', evidence: '세션', baseRevision: 'b'.repeat(64), createdAt: created },
        ] },
      });
      const { page, context } = await openPortal(browser, mac, { locale });
      try {
        await connected(page);
        await openProjectList(page);
        await page.getByTestId('remote-ops-controls').waitFor({ timeout: 30_000 });
        await page.getByTestId('remote-ops-review').click();
        await page.getByTestId('remote-ops-memory-candidates').waitFor({ timeout: 15_000 });
        const status = await text(page.getByTestId('remote-ops-status'));
        // 2026-10-16T05:04:05Z is 14:04 in Seoul; the year is this year's, so it is left out.
        const year = new Date().getFullYear() === 2026 ? '' : '2026년 ';
        assert.ok(status.endsWith(`마지막 저장 ${year}10월 16일 14:04`), `${locale}: ${status}`);
        const candidate = await text(page.locator('.remote-ops-candidate summary small').first());
        assert.equal(candidate, `${year}10월 16일 08:40`, `${locale}: ${candidate}`);
        await shot(page, `ops-dates-${locale}-${ENGINE.name()}`);
      } finally { await context.close(); }
    }
  });

  await scenario('korean-labels', async () => {
    {
      const mac = await fixtureMac({ approval: 'pending' });
      const { page, context } = await openPortal(browser, mac);
      try {
        await page.getByTestId('internet-remote-approval').waitFor({ timeout: 20_000 });
        const approval = await text(page.getByTestId('internet-remote-approval'));
        assert.doesNotMatch(approval, /APPROVAL|REQUIRED/, approval);
        assert.match(approval, /Mac 승인 필요/);
      } finally { await context.close(); }
    }
    {
      const mac = await fixtureMac();
      const { page, context } = await openPortal(browser, mac);
      try {
        await connected(page);
        await openProjectList(page);
        const badge = page.locator('.remote-project-title span').first();
        await badge.waitFor({ timeout: 10_000 });
        assert.equal(await text(badge), '프로젝트');
      } finally { await context.close(); }
    }
  });

  await scenario('remote-work', async () => {
    const mac = await fixtureMac({ catalog: [{ name: '테스트 프로젝트', port: 4317 }, { name: '다른 Mac의 프로젝트' }] });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: { width: 402, height: 874 } });
    // The innermost block holding both the name and a 「작업」 button is that project's row.
    // Each row's 「작업」 is named for its project (6c3f609a7: 「<프로젝트> 작업 · 워크룸에서 열기」), so a row is found by that name.
    const row = name => page.getByRole('button', { name: `${name} 작업 · 워크룸에서 열기`, exact: true });
    try {
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
      // With a Mac connected the tab opens on that Mac's live list (2026-11-24): nothing of the saved catalog is drawn under it.
      await page.getByTestId('remote-project-source-live').waitFor({ timeout: 10_000 });
      assert.equal(await page.getByTestId('remote-project-source-live').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.workspace-catalog').count(), 0, 'opening the live list does not mount or fetch the saved list');
      // The tab is the list: none of 워크룸's own entries (업무 스레드, 더 보기, 연결 정보) is drawn over it.
      for (const leaked of ['[data-testid="remote-workroom-threads-entry"]', '[data-testid="remote-workroom-more"]', '.workspace-connection-details'])
        assert.equal(await page.locator(leaked).count(), 0, `${leaked} is drawn in the 프로젝트·폴더 tab`);
      await page.locator('#remote-project-search').waitFor({ state: 'visible', timeout: 10_000 });
      await page.getByTestId('remote-project-source-saved').click();
      assert.equal(await page.locator('#remote-project-search').isVisible(), false, 'the live list is not drawn under the saved one');
      // The catalog asks which synced device to show first.
      await page.getByRole('button', { name: '기기 선택', exact: true }).last().click();
      await page.locator('.portal-device-picker__popover').getByRole('button', { name: /테스트 Mac/ }).first().click();
      await row('테스트 프로젝트').waitFor({ timeout: 20_000 }).catch(async error => {
        await shot(page, `remote-work-debug-${ENGINE.name()}`);
        throw new Error(`${error.message}\n${(await page.locator('main.portal-main').innerText()).slice(0, 1500)}`);
      });
      await row('테스트 프로젝트').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="internet-remote-controller"]')?.getAttribute('data-remote-pane') === 'workroom', null, { timeout: 5_000 });
      assert.equal(await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').getAttribute('aria-current'), 'page');
      const notice = async () => (await page.locator('.remote-notice').count()) ? await text(page.locator('.remote-notice')) : '';
      assert.doesNotMatch(await notice(), /선택하세요/, 'no dead-end notice');
      // No session yet on that project: its 워크룸 opens the new-task dialog for it.
      const dialog = page.locator('div[role="dialog"]', { has: page.getByTestId('workroom-new-task-start') });
      await dialog.waitFor({ timeout: 10_000 });
      assert.match(await text(dialog), /테스트 프로젝트/);
      await shot(page, `remote-work-open-${ENGINE.name()}`);
      await page.waitForFunction(() => !!document.activeElement?.closest('[data-testid="workroom-new-task-sheet"]'));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached', timeout: 5_000 });
      // A project no connected Mac has: the next step, with the list filtered to its name.
      await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
      await row('다른 Mac의 프로젝트').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="internet-remote-controller"]')?.getAttribute('data-remote-pane') === 'projects', null, { timeout: 5_000 });
      assert.match(await notice(), /연결된 Mac에서 「다른 Mac의 프로젝트」 프로젝트를 찾지 못했습니다/);
      assert.equal(await page.locator('#remote-project-search').inputValue(), '다른 Mac의 프로젝트');
      await shot(page, `remote-work-${ENGINE.name()}`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  // 프로젝트·폴더 on a phone with no Mac (TestFlight 3921 HT-05/08/11): while the device list loads, the remembered device's name
  // and one neutral line — never 「기기 선택」·「위에서 기기를 고르세요.」·「0개 프로젝트」; the button names the 워크룸 tab; the picker's
  // group header keeps its case, says when more rows are below, marks a device months old, and closes on a tap in the page header.
  await scenario('projects-device-loading', async () => {
    const fresh = new Date().toISOString();
    const catalogDevices = [
      { id: 'dev-1', name: '테스트 Mac', last_push_at: fresh },
      { id: 'dev-2', name: '테스트  Mac', last_push_at: new Date(Date.now() - 120 * DAY).toISOString() },
      ...[3, 4, 5, 6, 7, 8].map(n => ({ id: `dev-${n}`, name: `보조 Mac ${n}`, last_push_at: fresh })),
    ];
    const mac = await fixtureMac({ noPairing: true, catalog: [{ name: '테스트 프로젝트' }], catalogDevices });
    let release = () => {};
    mac.state.devicesGate = new Promise(resolve => { release = resolve; });
    const { page: first, context, openPage, errors } = await openPortal(browser, mac);
    try {
      await first.close();
      await context.addInitScript(() => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('portalSelectedDevice', 'dev-1');
        localStorage.setItem('portalSelectedDeviceName', '테스트 Mac');
      });
      const page = await openPage(`${PAGE}/remote/?tab=workroom`);
      await page.locator('nav.workspace-navigation [data-workspace-tab="projects"]').click();
      const note = page.locator('.workspace-catalog .workspace-inventory-note');
      await note.waitFor({ timeout: 15_000 });
      const trigger = page.locator('.workspace-catalog .portal-catalog-toolbar .portal-device-picker > button');
      assert.equal((await trigger.innerText()).trim(), '테스트 Mac', 'the remembered name, not 「기기 선택」, while the list loads');
      assert.match(await text(note), /^테스트 Mac · 기기 목록을 불러오는 중…/);
      const body = await page.locator('.workspace-catalog').innerText();
      assert.doesNotMatch(body, /위에서 기기를 고르세요|0개 프로젝트/);
      // HT-11: the button names the tab it opens.
      assert.equal(await note.getByRole('button', { name: '워크룸으로 이동', exact: true }).count(), 1);
      assert.equal(await page.getByText('원격 작업으로 이동').count(), 0);
      release();
      await page.waitForFunction(() => /^테스트 Mac · (?!기기 목록)/.test(document.querySelector('.workspace-catalog .workspace-inventory-note p')?.textContent ?? ''), null, { timeout: 15_000 });
      await trigger.click();
      const popover = page.locator('.workspace-catalog .portal-catalog-toolbar .portal-device-picker__popover');
      await popover.waitFor();
      const header = popover.getByText('Mac·Windows · 8대', { exact: true });
      await header.waitFor();
      assert.equal(await header.evaluate(el => getComputedStyle(el).textTransform), 'none', 'the group header keeps its case');
      assert.equal(await header.innerText(), 'Mac·Windows · 8대');
      const list = popover.getByTestId('portal-device-picker-list');
      const more = popover.getByTestId('portal-device-picker-more');
      await more.waitFor({ timeout: 5_000 });
      await list.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
      await more.waitFor({ state: 'detached', timeout: 5_000 });
      // Only the 120-day-old twin (its name differs by a space) is marked.
      const staleMarks = popover.getByTestId('portal-device-long-stale');
      assert.equal(await staleMarks.count(), 1);
      assert.equal(await staleMarks.textContent(), ' · 오래된 현황', 'a plain tag, not 「오래전 현황」');
      assert.equal(await staleMarks.evaluate(el => el.closest('button')?.querySelector('span.truncate')?.textContent), '테스트  Mac');
      // A tap on the page's own header (outside the catalog) closes the picker.
      const box = await page.locator('.remote-shell').boundingBox();
      await page.mouse.click(box.x + 12, box.y + 12);
      await popover.waitFor({ state: 'detached', timeout: 5_000 });
      await shot(page, `projects-device-loading-${ENGINE.name()}`);
      assert.deepEqual(errors, []);
    } finally { release(); await context.close(); }
  });

  // No Mac (TestFlight 3921 HT-07): 현황's three segments and 기록 → 내가 한 말 each offer one step, 「워크룸에서 Mac 연결하기」, which opens
  // 워크룸 (its connect guide); 기록 opens on 장기기억, which works without a Mac, until the person picks a source.
  await scenario('no-mac-next-step', async () => {
    const mac = await fixtureMac({ noPairing: true, catalog: [{ name: '테스트 프로젝트' }] });
    const { page, context, errors } = await openPortal(browser, mac);
    const tab = name => page.locator(`nav.workspace-navigation [data-workspace-tab="${name}"]`);
    const action = page.getByRole('button', { name: '워크룸에서 Mac 연결하기', exact: true });
    try {
      await page.getByTestId('remote-view-only').waitFor({ timeout: 20_000 });
      for (const segment of ['사용량', '자동화', '통계']) {
        await tab('usage').click();
        await page.getByTestId('remote-status-segments').getByRole('tab', { name: segment, exact: true }).click();
        await action.waitFor({ timeout: 5_000 });
        assert.equal(await action.count(), 1, `${segment}: one action`);
        await action.click();
        assert.equal(await tab('workroom').getAttribute('aria-current'), 'page', `${segment}: the action opens 워크룸`);
      }
      await tab('records').click();
      const sources = page.getByRole('group', { name: '기록 종류' });
      await sources.waitFor();
      assert.equal(await sources.getByRole('button', { name: '장기기억', exact: true }).getAttribute('aria-pressed'), 'true', '기록 opens on 장기기억 without a Mac');
      await sources.getByRole('button', { name: '내가 한 말', exact: true }).click();
      await action.waitFor({ timeout: 5_000 });
      // The heading stays for screen readers only (sr-only: a 1px box), so it does not repeat the pressed source on screen.
      assert.ok(await page.getByRole('heading', { name: '내가 한 말', exact: true }).evaluate(el => el.getBoundingClientRect().width <= 1), 'no heading repeats the pressed source');
      await action.click();
      assert.equal(await tab('workroom').getAttribute('aria-current'), 'page');
      // The person picked 내가 한 말: coming back keeps it.
      await tab('records').click();
      assert.equal(await sources.getByRole('button', { name: '내가 한 말', exact: true }).getAttribute('aria-pressed'), 'true');
      // 공통기억 and 아젠투지별 기억 said 「…연결하면…」 with no way forward (iPhone 13, build 4048, N5): the same one action.
      for (const [source, sentence] of [['공통기억', '관리할 Mac에 연결하면 그 Mac과 같은 클라우드의 공통기억을 사용할 수 있습니다.'], ['아젠투지별 기억', '연결 후 기기 기억을 확인할 수 있습니다.']]) {
        await tab('records').click();
        await sources.getByRole('button', { name: source, exact: true }).click();
        await page.getByText(sentence, { exact: true }).waitFor({ timeout: 5_000 });
        await action.waitFor({ timeout: 5_000 });
        assert.equal(await action.count(), 1, `${source}: one action`);
        assert.ok(await action.evaluate((button, text) => {
          const line = [...document.querySelectorAll('p')].find(p => p.textContent === text && p.getBoundingClientRect().height > 0);
          return !!line && button.getBoundingClientRect().top >= line.getBoundingClientRect().bottom;
        }, sentence), `${source}: the action is under its sentence`);
        if (source === '공통기억') await shot(page, `no-mac-common-memory-${ENGINE.name()}`);
        await action.click();
        assert.equal(await tab('workroom').getAttribute('aria-current'), 'page', `${source}: the action opens 워크룸`);
      }
      await tab('records').click();
      // 장기기억 is read from the account, not a Mac: no connect action there.
      await sources.getByRole('button', { name: '장기기억', exact: true }).click();
      assert.equal(await action.count(), 0, '장기기억 needs no Mac');
      await sources.getByRole('button', { name: '내가 한 말', exact: true }).click();
      await shot(page, `no-mac-next-step-${ENGINE.name()}`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  // A paired Mac is not 「no Mac」 (review of HT-07): its connection starts idle and connecting, so 기록 opened then — a reload that
  // restores the tab, or a resume while the relay reconnects — must stay on 내가 한 말, during and after the reconnect.
  await scenario('paired-records-default', async () => {
    const mac = await fixtureMac({ catalog: [{ name: '테스트 프로젝트' }] });
    const { page, context, errors } = await openPortal(browser, mac);
    const tab = name => page.locator(`nav.workspace-navigation [data-workspace-tab="${name}"]`);
    const sources = page.getByRole('group', { name: '기록 종류' });
    const pressed = () => sources.locator('button[aria-pressed="true"]').innerText();
    try {
      await connected(page);
      await tab('records').click();
      await sources.waitFor();
      assert.equal(await pressed(), '내가 한 말', 'online: 기록 opens on 내가 한 말');
      // Let 기록's membership check answer first: WebKit reports an RPC cut by the reload as a page error.
      for (const end = Date.now() + 10_000; !mac.state.memberChecks;) { assert.ok(Date.now() < end, 'membership checked'); await sleep(100); }
      await sleep(500);
      const sent = mac.state.messages.length;
      await reloadPage(page, errors);
      await sources.waitFor({ timeout: 20_000 });
      assert.equal(await pressed(), '내가 한 말', 'right after a reload on 기록, before the Mac reconnects');
      // 기록 draws no connection badge: the reloaded page talking to the Mac again is the reconnect.
      for (const end = Date.now() + 20_000; mac.state.messages.length === sent;) {
        assert.ok(Date.now() < end, 'the reloaded page reached the Mac'); await sleep(200);
      }
      await sleep(1_000);
      assert.equal(await pressed(), '내가 한 말', 'after the Mac reconnected');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('home-status', async () => {
    const PHONE = { width: 402, height: 874 };
    const home = page => page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
    const status = page => page.getByTestId('remote-home-status');
    const says = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-testid="remote-home-status"]')?.textContent ?? ''), pattern.source, { timeout: 20_000 });
    const width = async page => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    {
      const mac = await fixtureMac();
      const { page, context, errors } = await openPortal(browser, mac, { viewport: PHONE });
      try {
        await connected(page);
        await home(page);
        await says(page, /테스트 Mac 연결됨/);
        assert.equal(await status(page).getAttribute('data-tone'), 'ok');
        assert.equal(await page.getByTestId('remote-home-status-action').count(), 0, 'nothing to do: no button');
        // The Mac is listed with one 「열기」 without opening anything.
        assert.equal(await page.getByTestId('remote-fleet-row').count(), 1);
        assert.match(await text(page.getByTestId('remote-fleet-state')), /연결됨/);
        for (const name of ['프로젝트 현황', '원격 작업 이어가기', '기록 찾기']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, `no Home button repeats a tab: ${name}`);
        assert.equal(await page.getByTestId('remote-voc-inbox-entry').count(), 0, 'one VOC entry (the header)');
        assert.ok(await width(page) <= PHONE.width, `page ${await width(page)}px on a ${PHONE.width}px phone`);
        await shot(page, `home-status-${ENGINE.name()}`);
        // The Mac goes quiet: the line says so, not 연결됨.
        mac.state.hostLastSeenAt = () => new Date(Date.now() - 10 * 60_000).toISOString();
        await says(page, /응답 없음/);
        assert.equal(await status(page).getAttribute('data-tone'), 'warn');
        mac.state.hostLastSeenAt = () => new Date().toISOString();
        await says(page, /연결됨/);
        // This phone offline: Home shows the shared banner too (it lived on 원격 작업 only) and says this side first.
        await context.setOffline(true);
        await page.getByTestId('remote-phone-offline').waitFor({ timeout: 10_000 });
        await says(page, /휴대폰이 오프라인/);
        await context.setOffline(false);
        await says(page, /연결됨/);
        // 「열기」 opens that Mac's 원격 작업.
        await page.getByTestId('remote-fleet-open').click();
        assert.equal(await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').getAttribute('aria-current'), 'page');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
    {
      const mac = await fixtureMac({ approval: 'pending' });
      const { page, context } = await openPortal(browser, mac, { viewport: PHONE });
      try {
        await page.getByTestId('internet-remote-approval').waitFor({ timeout: 20_000 });
        await home(page);
        await says(page, /6자리 코드를 확인하세요/);
        const next = page.getByTestId('remote-home-status-action');
        assert.equal(await text(next), '코드 보기');
        await next.click();
        await page.getByTestId('internet-remote-approval').waitFor({ state: 'visible', timeout: 5_000 });
      } finally { await context.close(); }
    }
    {
      const mac = await fixtureMac({ noPairing: true });
      const { page, context } = await openPortal(browser, mac, { viewport: PHONE });
      try {
        await page.getByTestId('remote-view-only').waitFor({ timeout: 20_000 });
        await home(page);
        await says(page, /연결한 Mac이 없습니다/);
        // Home's status section (moved out of `.workspace-home` into `.workspace-home-connection` on 2026-11-25, 19e942b4e).
        assert.equal(await page.locator('.workspace-home-connection [data-testid="remote-portal-scan"]').count(), 1, 'the QR scan is the one button');
        assert.equal(await page.getByTestId('remote-portal-scan').count(), 1, 'and it is not drawn twice');
        // 「더 보기」 promises only what it holds: no Mac, no weekly card, so no 「이 Mac의 주간 잔여」 (TestFlight 3921 HT-04).
        assert.equal(await text(page.locator('[data-testid="remote-home-more-toggle"] .workspace-more-summary')), '자주 쓰는 프롬프트');
        // Signed in: the fold holds the chips, so no line stands in for them.
        await page.getByTestId('remote-home-more-toggle').click();
        assert.equal(await page.getByTestId('remote-home-more-prompts-note').count(), 0);
      } finally { await context.close(); }
    }
    {
      // Signed out (build 4048 audit, D15): the chips come from the member's account, so the fold opened onto nothing while its
      // summary promised them. It says the sign-in is needed, in the summary and inside; the status line above holds the one step.
      const { page, context, errors } = await openPortal(browser, await fixtureMac({ noPairing: true }), { viewport: PHONE, signedOut: true });
      try {
        await home(page);
        await says(page, /로그인이 필요합니다/);
        const toggle = page.getByTestId('remote-home-more-toggle');
        assert.equal(await text(toggle.locator('.workspace-more-summary')), '자주 쓰는 프롬프트 · 로그인 필요');
        const note = page.getByTestId('remote-home-more-prompts-note');
        assert.equal(await note.isVisible(), false, 'folded');
        await toggle.click();
        await note.waitFor({ state: 'visible', timeout: 5_000 });
        assert.equal(await text(note), '자주 쓰는 프롬프트는 로그인하면 볼 수 있습니다.');
        assert.equal(await page.getByTestId('prompt-guide-bar').count(), 0, 'no chips without the sign-in');
        const fold = await page.locator('#remote-home-more-content').evaluate(el => el.getBoundingClientRect().height);
        assert.ok(fold >= 30, `the open fold is not blank (${fold}px)`);
        // The step is the status line's, right above the fold and on screen with it; the fold adds no second button.
        assert.equal(await page.locator('#remote-home-more-content button').count(), 0, 'one way to each place');
        const next = page.getByTestId('remote-home-status-action');
        assert.equal(await text(next), '로그인');
        assert.ok(await next.evaluate((button, line) => {
          const rect = button.getBoundingClientRect(), under = document.querySelector(`[data-testid="${line}"]`).getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= under.top && under.bottom <= innerHeight;
        }, 'remote-home-more-prompts-note'), 'the step and the line are on screen together');
        await shot(page, `home-more-signed-out-${ENGINE.name()}`);
        await next.click();
        assert.equal(await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').getAttribute('aria-current'), 'page');
        await page.getByRole('heading', { name: /로그인$/ }).waitFor({ timeout: 5_000 });
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });

  await scenario('home-saved-workspace-recovery', async () => {
    {
      const mac = await fixtureMac({noPairing:true});
      let claims = 0;
      const originalClaim = mac.rpc.portmgr_remote_control_claim_pairing;
      mac.rpc.portmgr_remote_control_claim_pairing = args => { claims++; return originalClaim(args); };
      const {page, context, errors} = await openPortal(browser, mac, {nativeSavedWorkspace:false, nativeScreenMac:true, nativeWork:true});
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
        const status = page.getByTestId('remote-home-status');
        await status.filter({hasText:'화면용 Mac 등록됨 · 워크룸 연결은 확인되지 않았습니다'}).waitFor({timeout:5000});
        assert.equal(await page.getByTestId('remote-portal-scan').count(),0);
        await page.getByTestId('remote-home-status-action').click();
        const guide = page.getByTestId('remote-view-only');
        await guide.getByRole('heading',{name:'워크룸 연결을 확인하세요'}).waitFor();
        assert.equal(await guide.getByTestId('remote-view-only-scan').isVisible(),false);
        assert.equal(await page.locator('.remote-workroom-content').count(), 0, 'Screen registration does not expose local Workroom sessions');
        assert.equal(await page.getByTestId('remote-native-remote-work').count(), 1);
        assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), [], 'opening the unpaired Workroom never opens the native sheet');
        await guide.getByTestId('remote-native-remote-work').click();
        assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), ['open']);
        await page.evaluate(() => { window.alternateWorkspace = true; });
        await guide.getByRole('button',{name:'저장된 워크룸 연결 다시 확인',exact:true}).click();
        const saved = guide.getByTestId('remote-saved-workspaces');
        await saved.waitFor();
        await saved.click();
        assert.deepEqual(await page.evaluate(() => window.savedWorkspaceMessages),['summary','summary','open']);
        assert.equal(claims,0,'the native Screen registration and a workspace check cannot claim a Workroom QR');
        assert.deepEqual(errors,[]);
      } finally { await context.close(); }
    }
    for (const available of [true, null, false]) {
      const mac = await fixtureMac({noPairing:true});
      let claims = 0;
      const originalClaim = mac.rpc.portmgr_remote_control_claim_pairing;
      mac.rpc.portmgr_remote_control_claim_pairing = args => { claims++; return originalClaim(args); };
      const {page, context, errors} = await openPortal(browser, mac, {nativeSavedWorkspace:available});
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
        const status = page.getByTestId('remote-home-status');
        const qr = page.getByTestId('remote-portal-scan');
        if (available === true) {
          await status.filter({hasText:'이 iPhone에 저장된 다른 작업 공간이 있습니다'}).waitFor();
          assert.equal(await qr.count(), 0);
          const saved = page.getByTestId('remote-home-saved-workspaces');
          await saved.click();
          assert.deepEqual(await page.evaluate(() => window.savedWorkspaceMessages), ['available','open']);
          await page.evaluate(() => { window.savedWorkspaceChooserOK = false; });
          await saved.click();
          await page.getByTestId('remote-saved-workspaces').waitFor();
          await page.getByText('오른쪽 위 Mac 메뉴의 연결 설정에서 다른 작업 공간을 확인하세요.', {exact:true}).waitFor();
        } else if (available === null) {
          await status.filter({hasText:'저장된 작업 공간을 확인하지 못했습니다'}).waitFor();
          assert.equal(await qr.count(), 0);
          await page.getByTestId('remote-home-status-action').click();
          await page.getByRole('button', {name:'저장된 작업 공간 다시 확인',exact:true}).waitFor();
        } else {
          await status.filter({hasText:'연결한 Mac이 없습니다'}).waitFor();
          await qr.waitFor();
        }
        assert.equal(claims, 0, 'reading or opening a saved workspace does not claim a QR');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });

  // 2026-12-06 (package E): an iPhone paired to a Mac through the community only. 원격 작업 says why there is no Workroom (the
  // community opens the sheet's features, not the Workroom), shows the three direct-connection steps with the Mac's real labels and one scan button that opens
  // the existing scanner; the community sheet stays one tap away. Nothing is claimed and no session panel appears. Signed out,
  // the sign-in comes first and the guide follows. An app that does not report the enrollment keeps the existing guide.
  await scenario('workroom-community-only', async () => {
    const PHONE = { width: 402, height: 874 };
    {
      const mac = await fixtureMac({noPairing:true});
      let claims = 0;
      const originalClaim = mac.rpc.portmgr_remote_control_claim_pairing;
      mac.rpc.portmgr_remote_control_claim_pairing = args => { claims++; return originalClaim(args); };
      const {page, context, errors} = await openPortal(browser, mac, {viewport:PHONE, nativeSavedWorkspace:false, nativeWork:true, nativeCommunityPaired:true});
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
        const status = page.getByTestId('remote-home-status');
        await status.filter({hasText:'이 iPhone에 커뮤니티 등록 기록이 있습니다 · 이 작업 공간의 Mac 직접 연결을 확인하세요'}).waitFor({timeout:10_000});
        assert.equal(await page.getByTestId('remote-portal-scan').count(), 0, 'Home names the guide, not a bare QR button');
        const next = page.getByTestId('remote-home-status-action');
        assert.equal(await text(next), '직접 연결 안내');
        await next.click();
        const guide = page.getByTestId('remote-view-only');
        await guide.getByRole('heading', {name:WORKROOM_DIRECT_NEEDED_TITLE}).waitFor({timeout:10_000});
        assert.equal(await guide.getAttribute('data-guide'), 'community-only');
        assert.equal(await text(guide.getByTestId('remote-workroom-direct-needed')), WORKROOM_DIRECT_NEEDED_WHY);
        assert.deepEqual(await guide.getByTestId('remote-view-only-steps').locator('li').allTextContents(), [...WORKROOM_DIRECT_PAIRING_STEPS]);
        assert.equal(await text(guide.getByTestId('remote-workroom-community-still-works')), WORKROOM_COMMUNITY_STILL_WORKS);
        assert.equal(await guide.getByText('이미 등록한 Mac이 있나요?').count(), 0, 'the community case does not send the person looking for a saved Mac');
        assert.equal(await page.locator('.remote-workroom-content').count(), 0, 'a community enrollment exposes no Workroom sessions');
        const scans = await page.evaluate(() => [...document.querySelectorAll('button')]
          .filter(b => /QR 스캔/.test(b.textContent || '') && b.getClientRects().length && !b.closest('[hidden]')).length);
        assert.equal(scans, 1, `one QR button on 원격 작업, in the guide (${scans})`);
        await shot(page, `workroom-community-only-${ENGINE.name()}`);
        // The community sheet stays one tap away; opening 원격 작업 did not open it.
        assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), []);
        await guide.getByTestId('remote-native-remote-work').click();
        assert.deepEqual(await page.evaluate(() => window.remoteWorkMessages), ['open']);
        // The one button is the existing direct-pairing scanner.
        await guide.getByTestId('remote-view-only-scan').click();
        const scanner = page.locator('.portal-qr-scanner[role="dialog"]');
        await scanner.waitFor({timeout:5_000});
        await page.getByRole('button', {name:'QR 스캐너 닫기'}).click();
        await scanner.waitFor({state:'detached', timeout:5_000});
        assert.equal(claims, 0, 'nothing is claimed without a scanned QR');
        // A headless browser has no camera; the scanner says so on its own screen. Anything else is a failure.
        assert.deepEqual(errors.filter(e => !/getUserMedia|NotAllowedError|NotFoundError|NotSupportedError|camera/i.test(e)), []);
      } finally { await context.close(); }
    }
    {
      // No 회원 login on this phone: the sign-in comes first on 원격 작업, the guide after it.
      const mac = await fixtureMac({noPairing:true});
      const {page, context} = await openPortal(browser, mac, {viewport:PHONE, nativeSavedWorkspace:false, nativeWork:true, nativeCommunityPaired:true, signedOut:true});
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
        const login = page.getByRole('heading', {name:/로그인$/}).first();
        await login.waitFor({timeout:15_000});
        const guide = page.getByTestId('remote-view-only');
        await guide.waitFor();
        assert.equal(await guide.getAttribute('data-guide'), 'login');
        const loginFirst = await page.evaluate(() => {
          const heading = [...document.querySelectorAll('h2')].find(h => /로그인$/.test(h.textContent || '') && h.getClientRects().length);
          const guide = document.querySelector('[data-testid="remote-view-only"]');
          return !!heading && !!(heading.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        assert.ok(loginFirst, 'the sign-in is drawn before the connect guide');
        await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
        await page.getByTestId('remote-home-status').filter({hasText:'로그인이 필요합니다'}).waitFor();
      } finally { await context.close(); }
    }
    {
      // An app build that does not report the enrollment (no key): the existing guide, unchanged.
      const mac = await fixtureMac({noPairing:true});
      const {page, context} = await openPortal(browser, mac, {viewport:PHONE, nativeSavedWorkspace:false, nativeWork:true});
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
        const guide = page.getByTestId('remote-view-only');
        await guide.getByTestId('remote-view-only-scan').waitFor({timeout:10_000});
        assert.equal(await guide.getAttribute('data-guide'), 'pair');
        assert.equal(await guide.getByTestId('remote-workroom-direct-needed').count(), 0);
        assert.equal(await guide.getByTestId('remote-workroom-community-still-works').count(), 0);
        assert.deepEqual(await guide.getByTestId('remote-view-only-steps').locator('li').allTextContents(), [...WORKROOM_DIRECT_PAIRING_STEPS]);
      } finally { await context.close(); }
    }
  });

  // The no-direct-Mac guide (phone wave 2, HT-01/02/03): 「저장된 워크룸 연결 다시 확인」 keeps the guide and its open 「이미 등록한 Mac이
  // 있나요?」 up while it reads (no 「보안 연결을 확인하고 있습니다」 page in between) and says what it found in place; a signed-in
  // person reads that their other tabs already work; 「더보기」 names only what it holds without a direct Mac.
  await scenario('workroom-recheck', async () => {
    const mac = await fixtureMac({ noPairing: true });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: { width: 402, height: 874 } });
    try {
      await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
      const guide = page.getByTestId('remote-view-only');
      await guide.waitFor({ timeout: 20_000 });
      assert.equal(await text(guide.getByTestId('remote-view-only-note')), workroomViewOnlyNote('signed-in'));
      await page.evaluate(() => {
        window.__guideGone = false; window.__securingShown = false;
        new MutationObserver(() => {
          if (!document.querySelector('[data-testid="remote-view-only"]')) window.__guideGone = true;
          if (document.body.textContent.includes('보안 연결을 확인하고 있습니다')) window.__securingShown = true;
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      const details = guide.locator('details');
      await details.locator('summary').click();
      assert.equal(await details.evaluate(el => el.open), true);
      await details.getByRole('button', { name: '저장된 워크룸 연결 다시 확인', exact: true }).click();
      await guide.getByTestId('remote-recheck-status').filter({ hasText: STORED_CONNECTIONS_RECHECKED_NONE }).waitFor({ timeout: 10_000 });
      assert.equal(await details.evaluate(el => el.open), true, 'the opened 「이미 등록한 Mac이 있나요?」 stays open through the recheck');
      assert.deepEqual(await page.evaluate(() => [window.__guideGone, window.__securingShown]), [false, false], 'the guide stays; no securing page');
      await shot(page, `workroom-recheck-${ENGINE.name()}`);
      const more = page.getByTestId('remote-workroom-more-toggle');
      await more.waitFor({ timeout: 10_000 });
      assert.equal(await text(more.locator('.workspace-more-summary')), '아젠투지 대화 · 연결 정보 · 설정', 'no 대화 기록 / 파일·변경 / 업무 스레드 without a direct Mac');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
    // The iPhone app (HT-01 was reported there): the recheck also asks the app's saved-workspace bridge again. While it asks, the
    // guide keeps its heading, its button and its one status line beside that button (review 2026-12-07) — the heading never
    // turns to 「저장된 작업 공간을 확인하고 있습니다」 with the line hidden in a closed details. And a fresh guide shows no stale result.
    for (const variant of [
      { name: 'screen-mac', options: { nativeSavedWorkspace: false, nativeScreenMac: true }, heading: '워크룸 연결을 확인하세요', button: '저장된 워크룸 연결 다시 확인' },
      { name: 'unconfirmed', options: { nativeSavedWorkspace: null }, heading: '저장된 작업 공간을 확인하지 못했습니다', button: '저장된 작업 공간 다시 확인' },
    ]) {
      const bridged = await openPortal(browser, await fixtureMac({ noPairing: true }), { viewport: { width: 402, height: 874 }, ...variant.options });
      try {
        const { page } = bridged;
        await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
        const guide = page.getByTestId('remote-view-only');
        await guide.getByRole('heading', { name: variant.heading }).waitFor({ timeout: 20_000 });
        assert.equal(await page.getByTestId('remote-recheck-status').count(), 0, `${variant.name}: a fresh guide shows no recheck result`);
        await page.evaluate(() => {
          window.savedWorkspaceDelayMs = 1_200; window.__headingChanged = false;
          const heading = document.querySelector('[data-testid="remote-view-only"] h2')?.textContent;
          new MutationObserver(() => {
            if (document.querySelector('[data-testid="remote-view-only"] h2')?.textContent !== heading) window.__headingChanged = true;
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        });
        const button = guide.locator('> button', { hasText: variant.button });
        await button.click();
        const line = page.getByTestId('remote-recheck-status');
        await line.filter({ hasText: STORED_CONNECTIONS_RECHECKED_NONE }).waitFor({ timeout: 10_000 });
        assert.equal(await line.count(), 1, `${variant.name}: one status line`);
        assert.equal(await line.isVisible(), true, `${variant.name}: the line is beside the pressed button, not in a closed details`);
        await page.waitForFunction(() => window.savedWorkspaceMessages.length >= 2, null, { timeout: 10_000 });
        await page.waitForTimeout(1_500);
        assert.equal(await page.evaluate(() => window.__headingChanged), false, `${variant.name}: the heading held while the app answered`);
        assert.equal(await button.count(), 1, `${variant.name}: the pressed button stayed`);
        assert.equal(await line.count(), 1);
        assert.deepEqual(bridged.errors, []);
      } finally { await bridged.context.close(); }
    }
    // Signed out, the note says the tabs open after a sign-in.
    const signedOut = await openPortal(browser, await fixtureMac({ noPairing: true }), { viewport: { width: 402, height: 874 }, signedOut: true });
    try {
      await signedOut.page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
      const note = signedOut.page.getByTestId('remote-view-only-note');
      await note.waitFor({ timeout: 10_000 });
      assert.equal(await text(note), workroomViewOnlyNote('signed-out'));
      assert.equal(await signedOut.page.getByTestId('remote-open-native-mac-list').count(), 0);
    } finally { await signedOut.context.close(); }
  });

  await scenario('screen-mac-registration', async () => {
    for (const macs of [[], [{ macFp: 'ab'.repeat(32), name: 'Fixture Mac', discovery: 'workroom' }]]) {
      const mac = await fixtureMac({ noPairing: true });
      const { page, context, errors } = await openPortal(browser, mac, { viewport: { width: 402, height: 874 },
        nativeScreenWorkroom: { macs }, nativeScreenRegistration: true });
      try {
        await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
        const screenList = page.getByRole('button', { name: 'Mac 목록 열기', exact: true });
        await screenList.waitFor({ timeout: 15_000 });
        const guide = page.getByTestId(macs.length ? 'remote-screen-workroom' : 'remote-view-only');
        assert.equal(await guide.getByTestId('remote-screen-workroom-open').count(), macs.length);
        if (!macs.length) assert.match(await text(guide), /등록한 Mac의 워크룸을 열거나 새 Mac을 추가/);
        const legacyScanner = guide.getByTestId('remote-view-only-scan');
        assert.equal(await legacyScanner.isVisible(), false);
        assert.deepEqual(await page.evaluate(() => window.screenRegistrationMessages), []);
        await screenList.click();
        assert.deepEqual(await page.evaluate(() => window.screenRegistrationMessages), ['open']);
        assert.deepEqual(await page.evaluate(() => window.__screenCalls.map(call => call.op)), ['list']);
        await guide.locator('summary').filter({ hasText: '워크룸 전용 QR로 연결' }).click();
        await legacyScanner.waitFor();
        assert.deepEqual(await guide.getByTestId('remote-view-only-steps').locator('li').allTextContents(), [...WORKROOM_DIRECT_PAIRING_STEPS]);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });

  // A Screen-registered Mac on the iPhone app (design §6.1, B4): 가능 / not-enabled / screen-off / safety-not-ready / 업데이트 필요 /
  // held / 멈춤 / 끝 each in its own words, on the card or as one banner; the relay's fallback line never shows while it opens (B3).
  await scenario('screen-workroom-states', async () => {
    const macFp = 'ab'.repeat(32);
    const hostKeys = await generateRemoteControlRelayKeyPair();
    const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
    const nativeScreenWorkroom = {
      macs: [{ macFp, name: 'Fixture Mac', discovery: 'workroom' }, { macFp: 'cd'.repeat(32), name: 'Old Mac', discovery: 'screen-only' }],
      hostId: await screenWorkroomHostId(macFp), hostPublicKey, hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey),
    };
    const mac = await fixtureMac({ noPairing: true });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: { width: 402, height: 874 }, nativeScreenWorkroom });
    try {
      await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
      const card = page.getByTestId('remote-screen-workroom-open').filter({ hasText: 'Fixture Mac' });
      await card.waitFor({ timeout: 15_000 });
      // 가능: the card, and no 「직접 연결된 Mac이 없습니다」 guide beside it.
      assert.equal(await text(card), '화면 제어로 등록된 Fixture Mac — 워크룸 열기');
      assert.equal(await page.getByTestId('remote-view-only').count(), 0);
      // 업데이트 필요: an older Mac app, or no phone switched on there — one sentence on that Mac's card.
      await page.getByTestId('remote-screen-workroom-card').filter({ hasText: 'Old Mac' })
        .getByText('Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다', { exact: true }).waitFor();
      const notice = page.getByTestId('remote-screen-workroom-notice');
      const alertCause = page.getByTestId('remote-alert-cause');
      for (const reason of ['not-enabled', 'screen-off', 'safety-not-ready', 'screen-outdated']) {
        await page.evaluate(value => { window.__screenRefusal = value; }, reason);
        await card.click();
        await notice.filter({ hasText: screenWorkroomOpenFailureText(reason) }).waitFor({ timeout: 10_000 });
        assert.equal(await alertCause.count(), 0, `${reason}: the card says it, no banner`);
        if (reason === 'not-enabled') await shot(page, `screen-workroom-not-enabled-${ENGINE.name()}`);
      }
      assert.equal(await text(notice), screenWorkroomOpenFailureText('screen-outdated'));
      assert.equal(screenWorkroomOpenFailureText('not-enabled'), 'Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다');
      // held, with the approval poll failing for a while on a RELAY_* code as the session opens: the controller's 「외부 원격제어
      // 연결을 처리하지 못했습니다.」 never shows. That failure moves the controller to 'error' itself (review B3), and the page's own
      // error masks the controller's line — so the page's error is closed with ✕ first, leaving only the controller's line to show.
      // (tests/remote-control-screen-direct.test.ts drives the same path through the real controller.)
      await page.evaluate(() => {
        window.__fallbackShown = false;
        new MutationObserver(() => { if (document.body.textContent.includes('외부 원격제어 연결을 처리하지 못했습니다')) window.__fallbackShown = true; })
          .observe(document.body, { childList: true, subtree: true, characterData: true });
        window.__screenOpen = 'open'; window.__screenReadOnly = true;
        window.__screenRpcError = 'RELAY_CONNECTION_FAILED'; window.__screenRpcErrorMethod = 'status';
      });
      await card.click();
      await page.waitForFunction(() => window.__screenCalls.filter(call => call.method === 'status').length >= 1, null, { timeout: 15_000 });
      await alertCause.filter({ hasText: SCREEN_WORKROOM_OUT_OF_REACH_BANNER }).waitFor({ timeout: 15_000 });
      await page.getByRole('heading', { name: 'Mac 연결을 확인하지 못했습니다' }).waitFor({ timeout: 15_000 });
      await page.getByTestId('remote-alert-close').click();
      await alertCause.filter({ hasText: SCREEN_WORKROOM_OUT_OF_REACH_BANNER }).waitFor({ state: 'detached', timeout: 5_000 });
      // Still failing, page error closed: the controller's 'error' state stands alone for at least one more poll.
      const statusCalls = await page.evaluate(() => window.__screenCalls.filter(call => call.method === 'status').length);
      await page.waitForFunction(seen => window.__screenCalls.filter(call => call.method === 'status').length > seen, statusCalls, { timeout: 15_000 });
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.__fallbackShown), false, 'with the page error closed, the fallback line does not stand for the failed open');
      await page.evaluate(() => { window.__screenRpcError = null; window.__screenRpcErrorMethod = undefined; });
      await page.getByRole('heading', { name: 'Mac이 승인했습니다' }).waitFor({ timeout: 15_000 });
      await page.getByTestId('remote-notice').filter({ hasText: 'Mac에서 입력을 막아 두어 보기만 됩니다' }).waitFor({ timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.__fallbackShown), false, 'the relay fallback line never stood for the opening state');
      assert.equal(await page.getByTestId('internet-remote-approval').count(), 0, 'no 6자리 for a Screen-registered Mac');
      await shot(page, `screen-workroom-held-${ENGINE.name()}`);
      // 멈춤: one banner in its own words, gone once the Mac answers again.
      await page.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED'; });
      await alertCause.filter({ hasText: SCREEN_WORKROOM_PAUSED_BANNER }).waitFor({ timeout: 15_000 });
      assert.equal(await alertCause.count(), 1);
      assert.doesNotMatch(await text(alertCause), /인터넷|릴레이|REMOTE_CONTROL_|RELAY_/);
      await shot(page, `screen-workroom-paused-${ENGINE.name()}`);
      await page.evaluate(() => { window.__screenRpcError = null; });
      await alertCause.waitFor({ state: 'detached', timeout: 15_000 });
      // 끝: the Mac ended the session — the card says so, no banner, no Face ID by itself.
      const opens = await page.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length);
      await page.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SESSION_REVOKED'; });
      await notice.filter({ hasText: 'Mac이 이 워크룸 연결을 끝냈습니다. 다시 열려면 아래 버튼을 누르세요' }).waitFor({ timeout: 15_000 });
      assert.equal(await alertCause.count(), 0, 'ended: the card alone');
      assert.equal(await page.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length), opens);
      await shot(page, `screen-workroom-ended-${ENGINE.name()}`);
      assert.equal(await page.evaluate(() => window.__fallbackShown), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
    // With another Mac connected (build 4048 audit, D17): the guide's cards are not on the page, so a restarted or ended
    // Screen-registered Workroom was dropped, the page moved to the other Mac and nothing said so or offered to reopen it.
    // The Mac's own card now does: the sentence, the same button (the only thing that asks for Face ID) and 「닫기」.
    {
      const second = await openPortal(browser, await fixtureMac(), { viewport: { width: 402, height: 874 }, nativeScreenWorkroom });
      const two = second.page;
      const opened = () => two.evaluate(() => window.__screenCalls.filter(call => call.op === 'open').length);
      try {
        await connected(two);
        await two.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
        assert.equal(await two.getByTestId('remote-screen-workroom').count(), 0, 'with a Mac connected the no-Mac guide is not drawn');
        const own = two.getByTestId('remote-screen-workroom-notice-card');
        assert.equal(await own.count(), 0, 'nothing to say yet');
        // 「워크룸」 on that Mac's row in the app opens it (Face ID on the native side).
        await two.evaluate(() => { window.__screenOpen = 'open'; });
        await two.evaluate(fp => window.dispatchEvent(new CustomEvent('agentstoz-open-screen-workroom', { detail: fp })), macFp);
        await two.getByRole('heading', { name: 'Mac이 승인했습니다' }).waitFor({ timeout: 15_000 });
        assert.equal(await opened(), 1);
        assert.equal(await own.count(), 0, 'an open Workroom needs no card');
        // The Mac app restarted: its session is gone here, and the page is back on the other Mac.
        await two.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SESSION_NOT_FOUND'; });
        await own.waitFor({ timeout: 15_000 });
        assert.equal(await text(own.getByTestId('remote-screen-workroom-notice')), 'Mac 앱이 다시 시작되어 다시 확인이 필요합니다');
        // Two Macs are on the page now: the sentence names the one it is about.
        assert.equal(await text(own.getByRole('status')), 'Fixture Mac · Mac 앱이 다시 시작되어 다시 확인이 필요합니다');
        const reopen = own.getByTestId('remote-screen-workroom-open');
        assert.equal(await text(reopen), '화면 제어로 등록된 Fixture Mac — 워크룸 열기');
        assert.equal(await two.getByTestId('remote-screen-workroom-notice').count(), 1, 'said once');
        assert.equal(await two.getByTestId('remote-alert-cause').count(), 0, 'restarted: the card alone, no banner');
        assert.equal(await opened(), 1, 'a restart never raises Face ID by itself');
        await connected(two);
        await shot(two, `screen-workroom-restarted-second-mac-${ENGINE.name()}`);
        // The button reopens it (a new session: the restart ended the old one) and the card goes.
        await two.evaluate(() => { window.__screenRpcError = null; });
        await reopen.click();
        await two.waitForFunction(() => window.__screenCalls.filter(call => call.op === 'open').length === 2, null, { timeout: 15_000 });
        assert.equal((await two.evaluate(() => window.__screenCalls.filter(call => call.op === 'open')))[1].mode, 'new');
        await own.waitFor({ state: 'detached', timeout: 15_000 });
        await two.getByRole('heading', { name: 'Mac이 승인했습니다' }).waitFor({ timeout: 15_000 });
        // The Mac ended the session: the same card with that sentence; 「닫기」 puts it away without opening anything.
        await two.evaluate(() => { window.__screenRpcError = 'REMOTE_CONTROL_SESSION_REVOKED'; });
        await own.waitFor({ timeout: 15_000 });
        assert.equal(await text(own.getByTestId('remote-screen-workroom-notice')), 'Mac이 이 워크룸 연결을 끝냈습니다. 다시 열려면 아래 버튼을 누르세요');
        assert.ok(await own.evaluate(card => {
          const sentence = card.querySelector('[data-testid="remote-screen-workroom-notice"]').getBoundingClientRect();
          const button = card.querySelector('[data-testid="remote-screen-workroom-open"]').getBoundingClientRect();
          return button.top >= sentence.bottom;
        }), '「아래 버튼」: the button is below the sentence');
        await own.getByTestId('remote-screen-workroom-notice-close').click();
        await own.waitFor({ state: 'detached', timeout: 5_000 });
        assert.equal(await opened(), 2, '닫기 opens nothing');
        assert.deepEqual(second.errors, []);
      } finally { await second.context.close(); }
    }
  });

  await scenario('automation-workroom', async () => {
    const items=new Map(),writes=[],archivedRuns=[];
    const completed={state:'completed',at:Date.now()-60_000,reason:'원래 실행 응답을 확인했습니다.'};
    const firstCreate=Promise.withResolvers(),releaseFirstReply=Promise.withResolvers();
    let loseCreate=true,loseBeforeCreate=false,loseRemoval=true,changeBeforeRemoval=false,reverseSessions=false;
    const alternateId='66666666-6666-4666-8666-666666666666';
    const withoutPrompt=({prompt:_,...item})=>item;
    const mac=await fixtureMac({withSession:true,features:['workspace-v1'],automations:()=>({rows:[],ended:0,partial:false}),
      sessions:primary=>{
        const alternate={...primary,id:alternateId,agent:'codex'};
        return reverseSessions?[alternate,primary]:[primary,alternate];
      },
      workroomSchedule:async(request,targetId)=>{
        assert.equal(targetId,project().controlId);
        assert.equal(request.sessionId,SESSION_ID);
        const {id,operation}=request;
        if(operation==='list')return {operation,eligible:true,items:[...items.values()].map(withoutPrompt),nextOffset:null,archivedRuns};
        const previous=items.get(id);
        if(operation==='detail')return previous?{operation,item:withoutPrompt(previous),prompt:previous.prompt,runs:[completed]}:'이 기기에서 만든 워크룸 예약을 찾을 수 없습니다.';
        writes.push({id,operation,previous:!!previous,nextAt:request.nextAt,expiresAt:request.expiresAt});
        if(operation==='create'&&loseBeforeCreate){loseBeforeCreate=false;return '저장 응답이 끊겼습니다.';}
        if(operation==='remove'){
          assert.equal(request.expectedRevision,previous.revision);
          assert.equal(request.confirmed,true);
          if(changeBeforeRemoval){changeBeforeRemoval=false;previous.revision++;return '예약이 변경되었습니다. 다시 확인하세요.';}
          items.delete(id);archivedRuns.push(completed);
          if(loseRemoval){loseRemoval=false;return '제거 응답이 끊겼습니다.';}
          return {operation,id};
        }
        assert.equal(request.consent,true);
        if(operation==='edit')assert.equal(request.expectedRevision,previous.revision);
        const item=operation==='create'&&previous?previous:{id,title:request.title,prompt:request.prompt,state:'active',revision:operation==='edit'?previous.revision+1:1,
          nextAt:request.nextAt,expiresAt:request.expiresAt,intervalMs:request.intervalMs,maxRuns:request.maxRuns,runCount:0};
        items.set(id,item);
        if(operation==='create'&&loseCreate){
          loseCreate=false;firstCreate.resolve();await releaseFirstReply.promise;
          return '저장 응답이 끊겼습니다.';
        }
        return {operation,item:withoutPrompt(item)};
      }});
    const {page,context,errors}=await openPortal(browser,mac,{viewport:{width:390,height:844}});
    try{
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="usage"]').click();
      await page.getByTestId('remote-status-automation').click();
      await page.getByTestId('mobile-schedule-open').click();
      const manager=page.getByTestId('mobile-schedule-manager');
      await manager.getByRole('button',{name:'예약 추가'}).click();
      await manager.getByLabel('예약 이름').fill('아침 점검');
      await manager.getByLabel('예약할 작업').fill('시험 환경 상태를 읽어 주세요.');
      const save=manager.getByRole('button',{name:'예약 저장'});
      assert.equal(await save.isDisabled(),true);
      await manager.getByRole('checkbox').check();
      await context.setOffline(true);
      await page.getByTestId('remote-automation').getByText('휴대폰이 오프라인입니다 · 마지막으로 받은 값입니다',{exact:true}).waitFor();
      assert.equal(await save.isDisabled(),true,'saving must be disabled as soon as the phone reports offline');
      await manager.getByTestId('mobile-schedule-offline').waitFor();
      assert.equal(await manager.getByLabel('예약 이름').inputValue(),'아침 점검');
      await manager.getByLabel('예약할 작업').fill('시험 환경 상태를 읽어 주세요. 오프라인에서 보완한 초안입니다.');
      await manager.getByRole('checkbox').check();
      await manager.locator('form').dispatchEvent('submit');
      assert.equal(writes.length,0,'an offline submit must never admit a scheduled write');
      reverseSessions=true;
      await context.setOffline(false);
      await manager.getByTestId('mobile-schedule-offline').waitFor({state:'detached'});
      await page.waitForFunction(id=>document.querySelector('[data-testid="mobile-schedule-manager"] select')?.options[0]?.value===id,alternateId);
      assert.equal(await manager.getByLabel('예약할 워크룸').inputValue(),SESSION_ID,'reconnect must retain the selected session even when inventory order changes');
      assert.equal(await manager.getByLabel('예약할 작업').inputValue(),'시험 환경 상태를 읽어 주세요. 오프라인에서 보완한 초안입니다.');
      assert.equal(writes.length,0,'reconnect reads the schedule without resending the draft');
      await save.click();
      assert.equal(await Promise.race([firstCreate.promise.then(()=>true),delay(8_000,false,{ref:false})]),true,'the first create reached the host');
      assert.equal(items.size,1);
      reverseSessions=false;
      await page.getByTestId('mobile-schedule-open').click();
      await manager.waitFor({state:'hidden'});
      releaseFirstReply.resolve();
      await page.getByTestId('remote-status-stats').click();
      await page.getByTestId('remote-status-automation').click();
      await page.getByTestId('mobile-schedule-open').click();
      const check=manager.getByRole('button',{name:'같은 예약 결과 확인'});
      await check.waitFor({timeout:5000});
      assert.ok(await manager.getByRole('button',{name:'예약 추가'}).isDisabled(),'a lost reply still prevents a second create after reopening');
      assert.equal(writes.length,1,'navigation never sends another mutation');
      await check.click();
      await manager.getByText('저장한 예약을 확인했습니다.').waitFor();
      assert.equal(writes.length,1,'a verified original create receipt needs no new write');
      assert.ok(mac.state.messages.some(message=>{
        const schedule=message.request?.workspace?.schedule;
        return schedule?.operation==='detail'&&schedule.id===writes[0].id;
      }), 'the read confirms the original schedule ID');
      const scheduled=items.get(writes[0].id);
      scheduled.nextAt+=19_840;
      scheduled.expiresAt+=740;
      const storedTimes=[scheduled.nextAt,scheduled.expiresAt];
      await manager.getByRole('button',{name:'수정',exact:true}).click();
      assert.equal(await manager.getByLabel('예약할 작업').inputValue(),'시험 환경 상태를 읽어 주세요. 오프라인에서 보완한 초안입니다.');
      await manager.getByLabel('예약 이름').fill('아침 점검 이후 요약');
      await manager.getByRole('checkbox').check();
      await save.click();
      await manager.getByText('아침 점검 이후 요약',{exact:true}).waitFor();
      assert.deepEqual([writes[1].nextAt,writes[1].expiresAt],storedTimes,'a title-only edit keeps the exact host timestamps');
      await manager.getByRole('button',{name:'제거',exact:true}).click();
      await manager.getByRole('button',{name:'취소',exact:true}).click();
      assert.equal(items.size,1);
      await manager.getByRole('button',{name:'제거',exact:true}).click();
      await manager.getByRole('button',{name:'목록 새로고침'}).click();
      await manager.getByRole('button',{name:'예약 제거 확인',disabled:false}).waitFor();
      const revised=items.get(writes[0].id);
      revised.prompt='다른 단말에서 변경한 점검 작업';
      revised.revision++;
      await manager.getByRole('button',{name:'목록 새로고침'}).click();
      await manager.getByText('예약이 변경되었습니다. 새 내용을 확인한 뒤 제거를 다시 선택하세요.').waitFor();
      assert.equal(await manager.getByRole('button',{name:'예약 제거 확인'}).count(),0,'a new prompt needs a new removal confirmation even when the visible title stays the same');
      assert.equal(writes.filter(row=>row.operation==='remove').length,0);
      await manager.getByRole('button',{name:'제거',exact:true}).click();
      await manager.getByRole('button',{name:'예약 제거 확인'}).click();
      await manager.getByText('제거 응답이 끊겼습니다.').waitFor();
      await check.click();
      await manager.getByText('이 예약이 제거된 것을 확인했습니다.').waitFor();
      await manager.getByText('이 기기가 이 워크룸에 만든 예약이 없습니다.').waitFor();
      const archive=manager.getByText('제거한 예약의 실행 기록',{exact:true});
      await archive.waitFor({timeout:5000});
      await archive.click();
      await manager.getByText(/응답 완료 · 원래 실행 응답을 확인했습니다/).waitFor({timeout:5000});
      await page.getByTestId('mobile-schedule-open').click();
      await manager.waitFor({state:'hidden'});
      await page.getByTestId('mobile-schedule-open').click();
      await archive.click();
      await manager.getByText(/응답 완료 · 원래 실행 응답을 확인했습니다/).waitFor({timeout:5000});
      assert.deepEqual(writes.map(row=>row.operation),['create','edit','remove']);
      assert.ok(writes.every(row=>row.id===writes[0].id));

      loseBeforeCreate=true;
      await manager.getByRole('button',{name:'예약 추가'}).click();
      await manager.getByLabel('예약 이름').fill('아직 저장되지 않은 점검');
      await manager.getByLabel('예약할 작업').fill('시험 환경을 다시 확인해 주세요.');
      await manager.getByRole('checkbox').check();
      await save.click();
      await manager.getByText('저장 응답이 끊겼습니다.').waitFor();
      assert.equal(items.size,0);
      await check.click();
      await manager.getByText('예약을 저장했습니다.').waitFor();
      assert.equal(items.size,1);
      assert.deepEqual(writes.slice(3).map(row=>[row.operation,row.id]),[['create',writes[3].id],['create',writes[3].id]]);

      changeBeforeRemoval=true;
      await manager.getByRole('button',{name:'제거',exact:true}).click();
      await manager.getByRole('button',{name:'예약 제거 확인'}).click();
      await manager.getByText('예약이 변경되었습니다. 다시 확인하세요.').waitFor();
      await check.click();
      await manager.getByText('다른 화면에서 예약이 변경되었습니다. 현재 예약을 확인하세요.').waitFor();
      assert.equal(writes.filter(row=>row.id===writes[3].id&&row.operation==='remove').length,1,'a stale removal is not retried after a concurrent edit');
      assert.equal(items.size,1);
      await manager.getByRole('button',{name:'제거',exact:true}).click();
      await manager.getByRole('button',{name:'예약 제거 확인'}).click();
      await manager.getByText('예약을 제거했습니다.').waitFor();
      assert.equal(items.size,0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.deepEqual(errors,[]);
    }finally{releaseFirstReply.resolve();await context.close();}
  });

  await scenario('status-connection-recovery', async () => {
    const mac = await fixtureMac({ features: ['workspace-v1'] });
    const { page, context, errors } = await openPortal(browser, mac, { viewport: { width: 390, height: 844 } });
    try {
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="usage"]').click();
      const retry = page.getByTestId('remote-status-retry-connection');
      assert.equal(await retry.count(), 0);
      let statusReads = 0, backOnline = false;
      mac.state.hostLastSeenAt = () => {
        statusReads += 1;
        return new Date(Date.now() - (backOnline ? 0 : 10 * 60_000)).toISOString();
      };
      await retry.waitFor({ timeout: 15_000 });
      for (const tab of ['usage', 'stats', 'automation']) {
        await page.getByTestId(`remote-status-${tab}`).click();
        assert.equal(await retry.count(), 1);
        assert.equal(await page.getByTestId(`remote-${tab}-refresh`).isDisabled(), true, 'individual refresh is fenced while the Mac is silent');
      }
      const asks = () => mac.state.messages.filter(message => message.type === 'action.request' && message.action === 'projects.list').length;
      const before = asks(), beforeStatus = statusReads;
      await retry.click();
      for(let step = 0; step < 40 && statusReads === beforeStatus; step++) await sleep(100);
      assert.ok(statusReads > beforeStatus, 'the retry checks the selected Mac immediately');
      assert.equal(asks(), before, 'while the Mac is still silent, no encrypted catalog request is sent');
      backOnline = true;
      await retry.click();
      for(let step = 0; step < 40 && asks() === before; step++) await sleep(100);
      assert.ok(asks() > before, 'after the Mac answers, the retry reads its catalog');
      assert.equal(await page.locator('main[data-workspace-tab]').getAttribute('data-workspace-tab'), 'usage');
      await retry.waitFor({ state: 'detached', timeout: 15_000 });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('usage-tab', async () => {
    const PHONE = { width: 390, height: 844 };
    const sec = () => Math.floor(Date.now() / 1000), at = () => Date.now() - 20_000;
    const rows = () => [
      { provider: 'claude', label: '이 Mac 원래 로그인', macDefault: true, state: 'ready', session: { remaining: 100, reset: null }, weekly: { remaining: 52, reset: sec() + (40 * 60 + 5) * 60 }, at: at() },
      { provider: 'claude', label: '회사 계정 — 아주 긴 이름이 줄을 넘겨도 옆으로 밀리지 않아야 합니다', macDefault: false, state: 'waiting', session: null, weekly: null, at: null },
      { provider: 'codex', label: '이 Mac 원래 로그인', macDefault: true, state: 'ready', session: { remaining: 100, reset: sec() + 4 * 3600 }, weekly: { remaining: 8, reset: sec() + (6 * 60 + 53) * 60 + 30 }, at: at() },
      { provider: 'codex', label: '업무용', macDefault: false, state: 'ready', session: { remaining: 30, reset: sec() + 3600 }, weekly: { remaining: 70, reset: sec() + 3 * 86400 }, at: at() },
    ];
    for (const old of [false, true]) {
      let pausedOnMac = false;
      const automations = () => ({ ended: 1, partial: false, rows: [
        { kind: 'workroom', id: 'sched_running1', revision: pausedOnMac ? 5 : 4, title: '저녁 테스트 돌리기', agent: 'codex', state: pausedOnMac ? 'paused' : 'active', everyMinutes: 1440,
          nextAt: pausedOnMac ? null : Date.now() + 2 * 3600_000, runs: 0, maxRuns: 30, note: pausedOnMac ? '다음 실행을 일시정지했습니다. 진행 중인 AI 작업은 취소하지 않습니다.' : '' },
        { kind: 'workroom', id: 'sched_aaaaaaaa', revision: 3, title: '아침 빌드 확인', agent: 'claude', state: 'needs-human', everyMinutes: 360, nextAt: null, runs: 2, maxRuns: 10, note: '로그인이 필요합니다' },
        { kind: 'hall', id: 'hall', revision: 0, title: '전체방 정기 업무보고', agent: null, state: 'active', everyMinutes: 360, nextAt: Date.now() + 3600_000, runs: 1, maxRuns: null, note: '다른 Mac 1/2 응답 · 수집 종료 · 마지막 집계 · 아젠투지 대화 › 전체방' },
        { kind: 'bot', id: 'rout_bbbbbbbb', revision: 7, title: '주간 회고 정리 — 이름이 길어도 줄을 넘겨 옆으로 밀리지 않습니다', agent: null, state: 'paused', everyMinutes: 10080, nextAt: null, runs: 1, maxRuns: 4, note: '' },
      ] });
      const day = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      const stats = () => ({ days: [6, 5, 4, 3, 2, 1, 0].map((n, i) => ({ day: day(n), runs: [0, 2, 1, 0, 4, 1, 3][i] })),
        agents: { claude: 4, codex: 6, hermes: 1, agy: 0 }, runs: 11, ended: 3, endedMinutes: 125, running: 1, partial: false });
      const mac = await fixtureMac({ features: ['workspace-v1'], usageLimits: old ? 'refuse' : rows, automations, stats });
      const { page, context, errors } = await openPortal(browser, mac, { viewport: PHONE });
      try {
        await connected(page);
        await page.locator('nav.workspace-navigation [data-workspace-tab="usage"]').click();
        const tab = page.getByTestId('remote-usage');
        if (old) {
          await page.getByTestId('remote-usage-old-mac').waitFor({ timeout: 20_000 });
          await tab.getByText('Codex').first().waitFor({ timeout: 20_000 });
          assert.equal(await tab.locator('[role="meter"]').count(), 0, 'no five-hour bars from an older Mac');
          await page.waitForTimeout(800);
          assert.equal(await tab.locator('[role="alert"]').count(), 0, 'an older Mac is not an error');
          const asked = mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'usage.limits').length;
          await page.getByTestId('remote-usage-old-mac').waitFor();
          assert.equal(asked, 1, 'an older Mac is asked once');
          await shot(page, `usage-tab-old-mac-${ENGINE.name()}`);
        } else {
          await tab.getByTestId('remote-usage-codex-1').waitFor({ timeout: 20_000 });
          const textAll = await tab.innerText();
          for (const want of ['Claude Code', 'Codex', 'Mac 기본', '5시간', '7일', '48%', '92%', '1일 16시간 뒤 초기화', '6시간 53분 뒤 초기화', '이 계정으로 Claude를 쓰면 표시됩니다'])
            assert.ok(textAll.includes(want), `사용량 shows ${want}`);
          assert.equal(await tab.locator('.workspace-usage-account').count(), 4);
          assert.equal(await tab.locator('[role="meter"]').count(), 6);
          assert.equal(await tab.locator('.workspace-usage-bar[data-tone="danger"]').count(), 1, 'Codex at 8% left is red');
          // The heading says the tab, and the bar has six tabs that each fit.
          assert.equal(await text(page.locator('.remote-heading h1')), '현황');
          assert.equal(await page.locator('nav.workspace-navigation button').count(), 6);
          // 「새로고침」 asks again (a press, not a timer).
          const before = mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'usage.limits').length;
          await page.getByTestId('remote-usage-refresh').click();
          await page.waitForFunction(() => !document.querySelector('[data-testid="remote-usage"]')?.getAttribute('aria-busy')?.includes('true'));
          await page.waitForTimeout(500);
          const after = mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'usage.limits').length;
          assert.equal(after, before + 1, 'one read per press');
          await shot(page, `usage-tab-${ENGINE.name()}`);
        }
        // 자동화: the second segment of 현황 (PLAN §11 M3).
        await page.getByTestId('remote-status-automation').click();
        const automation = page.getByTestId('remote-automation');
        if (old) {
          await page.getByTestId('remote-automation-old-mac').waitFor({ timeout: 20_000 });
          await page.waitForTimeout(500);
          assert.equal(await automation.locator('[role="alert"]').count(), 0, 'an older Mac is not an error');
        } else {
          await automation.getByTestId('remote-automation-bot-rout_bbbbbbbb').waitFor({ timeout: 20_000 });
          const manage = await page.getByTestId('mobile-schedule-open').boundingBox();
          const firstReservation = await automation.locator('.workspace-automation-row').first().boundingBox();
          assert.ok(manage && firstReservation && manage.y + manage.height <= firstReservation.y,
            'Workroom reservation management is reachable before scrolling through the reservation list');
          const all = await automation.innerText();
          for (const want of ['예약됨 4', '아침 빌드 확인', '6시간마다 · Claude', '확인 필요', '로그인이 필요합니다', '전체방 정기 업무보고', '매일 06·12·18·24시 · 전체방',
            '다른 Mac 1/2 응답', '마지막 집계', '아젠투지 대화 › 전체방', '매주 · 아젠투지봇 루틴', '일시 중지됨', '1/4회', '끝난 예약 1개', '워크룸 예약 관리'])
            assert.ok(all.includes(want), `자동화 shows ${want}`);
          await page.getByRole('button',{name:'워크룸 예약 관리'}).waitFor();
          assert.equal(await automation.locator('[role="switch"], input[type="checkbox"]').count(), 0, 'no on switch');
          // Only the running workroom schedule offers 「일시 중지」 (the hall report follows the 선임 seat; paused ones resume on the Mac).
          assert.equal(await automation.locator('[data-testid^="remote-automation-pause-"]').count(), 1);
          await shot(page, `automation-${ENGINE.name()}`);
          pausedOnMac = true;
          await automation.getByTestId('remote-automation-pause-sched_running1').click();
          await automation.getByTestId('remote-automation-notice').waitFor({ timeout: 20_000 });
          assert.equal(await text(automation.getByTestId('remote-automation-notice')), '「저녁 테스트 돌리기」을 일시 중지했습니다.');
          assert.deepEqual(mac.state.paused, ['workroom:sched_running1:4'], 'one press, one pause, of the revision the phone saw');
          assert.equal(await automation.locator('[data-testid^="remote-automation-pause-"]').count(), 0, 'nothing left to pause');
          assert.equal(await text(automation.locator('[data-testid="remote-automation-workroom-sched_running1"] .workspace-automation-state')), '일시 중지됨');
          await shot(page, `automation-paused-${ENGINE.name()}`);
        }
        // 통계: the third segment (PLAN §11 M4) — counts only, time only from recorded ends.
        await page.getByTestId('remote-status-stats').click();
        const statsView = page.getByTestId('remote-stats');
        if (old) {
          await page.getByTestId('remote-stats-old-mac').waitFor({ timeout: 20_000 });
          assert.equal(await statsView.locator('[role="alert"]').count(), 0, 'an older Mac is not an error');
        } else {
          await statsView.getByTestId('remote-stats-time').waitFor({ timeout: 20_000 });
          assert.equal(await statsView.locator('[data-testid^="remote-stats-day-"]').count(), 7);
          const all = await statsView.innerText();
          for (const want of ['지난 7일 워크룸 11번', 'Claude', 'Codex', 'Hermes', '지금 실행 중 1개',
            '끝난 시각이 기록된 3번 기준 2시간 5분 · 앱 종료 등으로 끝난 시각이 없는 7번은 시간에서 뺐습니다'])
            assert.ok(all.includes(want), `통계 shows ${want}`);
          assert.equal(await statsView.getByTestId('remote-stats-agent-agy').count(), 0, 'an AI with no runs is not listed');
          await shot(page, `stats-${ENGINE.name()}`);
        }
        const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
        assert.ok(width <= PHONE.width, `page ${width}px on a ${PHONE.width}px phone`);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });

  await scenario('agents-saved-first', async () => {
    // iPhone, 2026-11-23: on a cold open the 홈 「에이전트」 list appeared after about 21 s (a sleeping Mac is asked over the relay).
    const PHONE = { width: 402, height: 874 };
    const KEY = `agentstoz-remote-agents-list:v1:${ids.host}`;
    const WR = '55555555-5555-4555-8555-555555555551', EXT = `ag_${'a'.repeat(32)}`, PROJECT = 'C'.repeat(43);
    const agents = () => [
      { ref: WR, kind: 'workroom', projectId: PROJECT, project: '테스트 프로젝트', agent: 'claude', surface: 'workroom', state: 'working', title: '결제 오류 원인 찾기', branch: 'feature/pay', ageSeconds: 30, open: 'workroom' },
      { ref: EXT, kind: 'external', projectId: PROJECT, project: '테스트 프로젝트', agent: 'codex', surface: 'cmux', state: 'idle', title: null, branch: 'main', ageSeconds: 600, open: 'window' },
    ];
    const mac = await fixtureMac({ features: ['workspace-v1'], agents });
    const { page: firstPage, context, errors, openPage } = await openPortal(browser, mac, { viewport: PHONE });
    let page = firstPage;
    const home = () => page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
    let list = page.getByTestId('remote-agents-list'), note = page.getByTestId('remote-agents-saved');
    const asked = () => mac.state.messages.filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'agents.list').length;
    const stored = () => page.evaluate(key => localStorage.getItem(key), KEY);
    try {
      await connected(page);
      await home();
      await list.getByTestId(`remote-agent-${WR}`).waitFor({ timeout: 20_000 });
      assert.equal(await note.count(), 0, 'a live list carries no saved note');
      // Kept on the phone: what each agent is — no conversation title, branch, session id, agent ref or project id.
      const kept = await stored();
      assert.ok(kept, 'the live list was saved for this Mac');
      for (const secret of ['결제 오류', 'feature/pay', 'main', WR, EXT, PROJECT]) assert.ok(!kept.includes(secret), `${secret} is not kept at rest`);
      // A fresh page in the same phone context keeps its saved data and pairing. Close
      // the old receiver before opening Home so its pending poll cannot race a reload.
      mac.state.agentsDelayMs = 4_000;
      const before = asked();
      await page.close();
      page = await openPage(`${PAGE}/remote/?tab=home`);
      list = page.getByTestId('remote-agents-list');
      note = page.getByTestId('remote-agents-saved');
      await note.waitFor({ timeout: 20_000 });
      assert.match(await text(note), /^지난번에 받은 에이전트 목록입니다 \(\d+월 \d+일 \d{2}:\d{2}\) · 연결한 Mac이 새 목록을 보내면 바뀝니다\.$/);
      assert.equal(await list.locator('.workspace-agents__row').count(), 2);
      assert.equal(await list.locator('.workspace-agents__row[data-saved="true"]:disabled').count(), 2, 'a saved row cannot be pressed');
      const savedText = await list.innerText();
      assert.match(savedText, /테스트 프로젝트 · Claude/);
      assert.match(savedText, /테스트 프로젝트 · Codex/);
      for (const absent of ['결제 오류', 'feature/pay', '브랜치 없음', '워크룸 대화']) assert.ok(!savedText.includes(absent), `a saved row does not say ${absent}`);
      assert.equal(await list.getByTestId(`remote-agent-${WR}`).count(), 0, 'a saved row carries no session id');
      const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
      assert.ok(width <= PHONE.width, `page ${width}px on a ${PHONE.width}px phone`);
      await shot(page, `agents-saved-first-${ENGINE.name()}`);
      // The Mac answers: its list replaces the saved one, with titles and pressable rows.
      await list.getByTestId(`remote-agent-${WR}`).waitFor({ timeout: 30_000 });
      assert.ok(asked() > before, 'the Mac was asked again after the reopen');
      assert.equal(await note.count(), 0, 'the note goes with the saved list');
      assert.match(await list.innerText(), /결제 오류 원인 찾기/);
      assert.equal(await list.locator('.workspace-agents__row[data-saved]').count(), 0);
      assert.equal(await list.locator('.workspace-agents__row:disabled').count(), 0);
      await shot(page, `agents-saved-then-live-${ENGINE.name()}`);
      // S5 (src/remoteColdStart.ts): a reopen reads 「에이전트」 first with the project id this phone saved last time. Here the
      // Mac no longer knows that id (it restarted and issued new ones): the refusal clears nothing and shows nothing — the
      // saved list stays — and page 0's id brings the live list with a new read.
      const OPTIONS_KEY = `agentstoz-remote-project-options:v1:${ids.host}`, STALE = 'Z'.repeat(43);
      const options = JSON.parse(await page.evaluate(key => localStorage.getItem(key), OPTIONS_KEY) ?? '[]');
      assert.ok(options.length > 0, 'the project list was saved for this Mac');
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [OPTIONS_KEY, JSON.stringify([{ ...options[0], controlId: STALE }, ...options.slice(1)])]);
      mac.state.agentsRefuseTarget = STALE;
      mac.state.replyDelayMs = 700;
      const fromStale = mac.state.messages.length;
      await page.close();
      page = await openPage(`${PAGE}/remote/?tab=home`);
      list = page.getByTestId('remote-agents-list');
      note = page.getByTestId('remote-agents-saved');
      await note.waitFor({ timeout: 20_000 });
      const listReads = () => mac.state.messages.slice(fromStale).filter(m => m.type === 'terminal.request' && m.request.workspace?.action === 'agents.list');
      for (let wait = 0; wait < 200 && !listReads().some(m => m.request.targetId === STALE); wait += 1) await new Promise(resume => setTimeout(resume, 50));
      assert.ok(listReads()[0]?.request.targetId === STALE, `the first 「에이전트」 read uses the saved id: ${JSON.stringify(listReads().map(m => m.request.targetId))}`);
      // Right after the refusal: still the saved list, no error line.
      await new Promise(resume => setTimeout(resume, 900));
      const afterRefusal = await list.innerText();
      for (const shown of ['이 휴대폰에 허용된 프로젝트가 없습니다', '에이전트 목록을 확인하지 못했습니다']) assert.ok(!afterRefusal.includes(shown), `no error after the refused hint: ${afterRefusal}`);
      assert.ok(await stored(), 'the saved list is kept after the refused hint');
      await list.getByTestId(`remote-agent-${WR}`).waitFor({ timeout: 30_000 });
      const reads = listReads();
      assert.ok(reads.length >= 2 && reads[1].request.targetId !== STALE, `a new read with page 0's id: ${JSON.stringify(reads.map(m => m.request.targetId))}`);
      assert.equal(new Set(reads.map(m => m.request.requestId)).size, reads.length, 'no request was sent twice');
      const staleOrder = mac.state.messages.slice(fromStale).map(m => m.type === 'action.request' ? `${m.action}#${m.page ?? 0}` : m.request?.workspace?.action ?? m.type);
      assert.ok(staleOrder.indexOf('projects.list#0') > staleOrder.indexOf('agents.list'), `page 0 after the hint: ${staleOrder.join(' → ')}`);
      assert.equal(await note.count(), 0, 'the live list replaced the saved one');
      mac.state.agentsRefuseTarget = null;
      mac.state.replyDelayMs = 0;
      // Disconnecting this Mac forgets its saved list with the rest of what the phone kept for it.
      mac.state.agentsDelayMs = 0;
      assert.ok(await stored(), 'still saved while the Mac is connected');
      await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
      mac.state.hostLastSeenAt = () => new Date(Date.now() - 10 * 60_000).toISOString();
      const disconnect = page.getByTestId('remote-stale-pairing-disconnect');
      await disconnect.waitFor({ timeout: 20_000 });
      await disconnect.click();
      await page.waitForFunction(key => localStorage.getItem(key) === null, KEY, { timeout: 10_000 });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('older-mac-reopen', async () => {
    // A Mac that predates the workspace (no workspace-v1, refuses the extended manifest), reopened from a saved session: the
    // restored features are known but say nothing about the workspace, so 「에이전트」 is 「checking」 until the extended answer.
    // That probe must go right after the connect path — not behind the cold-start gate's 4 s — and the older Mac's sweep at
    // once after it (review 2026-12-05).
    const mac = await fixtureMac({ features: ['meta-memory-v1'], initialCatalogIncomplete: true });
    const { page: firstPage, context, errors, openPage } = await openPortal(browser, mac, { viewport: { width: 402, height: 874 } });
    let page = firstPage;
    const label = m => m.type === 'action.request' ? `${m.action}${m.action === 'projects.list' ? `#${m.page ?? 0}` : ''}` : m.type;
    try {
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
      await page.getByTestId('remote-workroom-feed').waitFor({ timeout: 20_000 });
      const from = mac.state.messages.length;
      await page.close();
      page = await openPage(`${PAGE}/remote/?tab=home`);
      const seenAt = {};
      const started = Date.now();
      while (Date.now() - started < 30_000 && !(seenAt['protocol.capabilities.extended'] && seenAt['projects.list#1'])) {
        for (const message of mac.state.messages.slice(from)) seenAt[label(message)] ??= Date.now();
        await sleep(25);
      }
      const order = mac.state.messages.slice(from).map(label);
      assert.ok(seenAt['projects.list#0'] && seenAt['protocol.capabilities.extended'], `page 0 and the extended probe were asked: ${order.join(' → ')}`);
      const probeAfterPage0 = seenAt['protocol.capabilities.extended'] - seenAt['projects.list#0'];
      console.log(`  older-mac-reopen ${ENGINE.name()}: extended probe ${probeAfterPage0} ms after page 0; ${order.join(' → ')}`);
      assert.ok(probeAfterPage0 < REMOTE_COLD_REST_AFTER_PROJECTS_MS, `the extended probe did not wait for the gate: ${probeAfterPage0} ms after page 0`);
      assert.ok(seenAt['projects.list#1'] && seenAt['projects.list#1'] - seenAt['projects.list#0'] < REMOTE_COLD_REST_AFTER_PROJECTS_MS + 2_000,
        `the older Mac's sweep went once the probe answered: ${order.join(' → ')}`);
      await page.getByTestId('remote-workroom-feed').waitFor({ timeout: 20_000 });
      assert.equal(new Set(mac.state.messages.slice(from).map(m => m.actionId ?? m.request?.requestId).filter(Boolean)).size,
        mac.state.messages.slice(from).filter(m => m.actionId ?? m.request?.requestId).length, 'no request was sent twice');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  await scenario('cold-path-timeline', async () => {
    // The real portal bundle, a restored phone, a fake Mac that answers each request after its own poll (jittered per reopen).
    const PHONE = { width: 402, height: 874 };
    const WR = '55555555-5555-4555-8555-555555555552', PROJECT = 'C'.repeat(43);
    const agents = () => [{ ref: WR, kind: 'workroom', projectId: PROJECT, project: '테스트 프로젝트', agent: 'claude', surface: 'workroom',
      state: 'working', title: '냉시작 시간표', branch: 'main', ageSeconds: 30, open: 'workroom' }];
    const mac = await fixtureMac({ features: ['workspace-v1'], agents });
    const { page: firstPage, context, errors, openPage } = await openPortal(browser, mac, { viewport: PHONE });
    const REPEAT = Math.max(1, Number(process.env.REPEAT) || 1);
    let seed = 20_261_205;
    const random = () => { seed = (seed * 1_664_525 + 1_013_904_223) >>> 0; return seed / 2 ** 32; };
    const label = m => m.type === 'action.request' ? `${m.action}${m.action === 'projects.list' ? `#${m.page ?? 0}` : ''}`
      : m.type === 'terminal.request' ? (m.request.workspace?.action ?? m.request.operation) : m.type;
    const marks = page => page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark')
      .filter(mark => mark.name.startsWith('atz:cold:')).map(mark => [mark.name.slice('atz:cold:'.length), Math.round(mark.startTime)])));
    const waitMarks = (page, names, timeout) => page.waitForFunction(wanted => wanted.every(name =>
      performance.getEntriesByName(`atz:cold:${name}`, 'mark').length), names, { timeout });
    let page = firstPage;
    const runs = [];
    try {
      // First open: pair and receive a live list, which this phone keeps for the next cold open.
      await connected(page);
      await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
      await page.getByTestId(`remote-agent-${WR}`).waitFor({ timeout: 20_000 });
      for (let index = 0; index < REPEAT; index += 1) {
        mac.state.replyDelayMs = 300 + Math.floor(random() * 700);
        mac.state.agentsDelayMs = Math.floor(random() * 1_500);
        const from = mac.state.messages.length;
        await page.close();
        page = await openPage(`${PAGE}/remote/?tab=home`);
        const run = { index, replyDelayMs: mac.state.replyDelayMs, agentsDelayMs: mac.state.agentsDelayMs };
        try {
          await waitMarks(page, ['saved', 'projects', 'live', 'tappable'], 30_000);
          await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
          await waitMarks(page, ['workroom-list'], 30_000);
          run.marks = await marks(page);
          run.order = mac.state.messages.slice(from).map(label);
          const m = run.marks;
          // The saved list is drawn before any answer from the Mac; a row is pressable only once it is live and page 0 is in.
          // With the saved anchor (S5) the live list comes before page 0.
          assert.ok(m.saved < m.projects && m.saved < m.live, `saved first: ${JSON.stringify(m)}`);
          assert.ok(m.live <= m.projects, `live before page 0: ${JSON.stringify(m)}`);
          // Page 0 and the pressable rows land in one render; the list's effect (a child) marks before the portal's, so
          // `projects` can trail `tappable` by a millisecond or two of the same commit.
          assert.ok(m.live <= m.tappable && m.projects <= m.tappable + 20, `tappable last: ${JSON.stringify(m)}`);
          assert.ok(m.tappable <= m['workroom-list'], `workroom list after: ${JSON.stringify(m)}`);
          // The cold-start order (src/remoteColdStart.ts): with the features known, 「에이전트」 first with the id this phone saved
          // (S5), then page 0; the extended probe, the roots read and Home's 주간 잔여 card wait behind the screen's first read (S2).
          const page0 = run.order.indexOf('projects.list#0'), agentsAt = run.order.indexOf('agents.list');
          assert.ok(agentsAt >= 0 && page0 > agentsAt, `order: ${run.order.join(' → ')}`);
          for (const later of ['workspace-roots.list', 'usage.weekly', 'protocol.capabilities.extended']) {
            const at = run.order.indexOf(later);
            assert.ok(at === -1 || at > agentsAt, `${later} after 「에이전트」: ${run.order.join(' → ')}`);
          }
          run.ok = true;
        } catch (error) { run.ok = false; run.error = String(error?.message ?? error).split('\n')[0]; }
        runs.push(run);
        console.log(`  cold-path ${ENGINE.name()} #${index}: ${JSON.stringify(run)}`);
        await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click().catch(() => {});
      }
      const passed = runs.filter(run => run.ok).length;
      const needed = REPEAT - Math.floor(REPEAT / 30);
      assert.ok(passed >= needed, `${passed}/${REPEAT} reopens kept the stage and request order (need ${needed}): ${JSON.stringify(runs.filter(run => !run.ok))}`);
      assert.deepEqual(errors, []);
    } finally { mac.state.replyDelayMs = 0; await context.close(); }
  });
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ engine: ENGINE.name(), passed: results.length - failed.length, failed: failed.length }, null, 0));
if (failed.length) process.exit(1);
