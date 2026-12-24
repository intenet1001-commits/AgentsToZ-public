// 「다른 Mac에서 기다리는 작업」 (wr-paseo-gap, 2026-11-30; src/remoteFleetActivity.ts, src/RemoteFleetWaiting.tsx). One phone,
// three real E2EE fake Macs behind one fake relay (the tests/remote-fleet-card.e2e.mjs fixture):
//   A 「아젠투지 1호」 — selected at the end; advertises terminal-activity-v1; one idle session;
//   B 「아젠투지 2호」 — advertises it; one session needs an answer, one finished its turn (exact), one is working;
//   C 「아젠투지 3호」 — an older Mac: its terminal list has no terminal-activity-v1.
// Checks:
//   - Home shows B's waiting work above the agents list: 응답 필요 first, then 완료, each naming B; 작업 중 is counted, not listed;
//   - reads: C is never asked for states (at most its own feed's probe plus none from this reader); B gets activity at most once per 15 s while hot and never
//     `seen`, `after` or a long-poll; nothing at all goes to C after its probe;
//   - the Workroom tab's Mac tabs carry 「응답 필요 1」 on B (not on the selected A);
//   - tapping B's 완료 row selects B, opens that session full screen without resizing the PTY, and acknowledges it on this phone:
//     back on A, B's strip shows only the question; tapping 응답 필요 lands on the answer keys of that session on B;
//   - rows are ≥ 44px tall, the page is no wider than the phone; no page errors.
// uxp-pb (2026-12-01), on the same fixture:
//   - the refused 「ops.status」 shows one error line ≤ 56px with a ✕ (44px) and no visible code until 「자세히」, where 오류 정보
//     복사 and both VOC actions are (2 taps); ✕ puts it away, and so does a tab change;
//   - Home's first block under the status line is 「기다리는 작업」, its first row inside the first screen, above 아젠투지 라이브;
//     Home's page height is printed (HOME_HEIGHT) and stays under 2,600px;
//   - the 에이전트 help shows on a fresh profile, goes on ✕ and stays gone after a reload, with an ⓘ in its place;
//   - Workroom overview: after the session list only 「더보기」 (with + 새 작업 and the search, at most 3 controls); 「지난 대화」 by
//     세션 찾기 is not under the tab bar and opens 대화 기록's list in one more tap (A advertises workroom-history-v1).
// 2026-12-07, on the same fixture:
//   - 「연결한 Mac」: B's folded row carries one badge 「응답 필요 1」 on the same line as its state, A (selected; its states come from
//     its 에이전트 list) and C (no states) carry none; 「자세히」's 워크룸 상태 says B's counts and A's 「기다리는 작업 없음」 with a time;
//   - Home's 「지난 대화」 opens 대화 기록's list on 워크룸 in one tap, also on a cold page where the Workroom pane mounts after the tap
//     and its module arrives 2 s late; a fresh record of A's open session does not reopen that session over 대화 기록;
//   - 「앱을 열면 보던 세션으로」: off, a fresh open stays on Home and the open-session record is untouched; on (set in 설정), a fresh
//     open goes to 워크룸 and reopens that session full screen without a resize; an explicit ?tab=home stays on Home.
// Run in both engines at 390×844 and 320×568.
// FLEET_FAILURES_ONLY=1 checks the first failed status read with all work counts empty, and idle recovery.
// FLEET_LATE_SESSION=1 checks the case where the first snapshot already knows turns the initial list did not contain.
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no network, no 3001, no live Supabase.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-fleet-waiting.e2e.mjs <dir> [chromium|webkit] [screenshotDir] [390x844]
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../src/remoteControlRelayContract.ts';
import {
  decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto.ts';

const root = resolve(process.argv[2] || 'dist-portal');
const ENGINE = process.argv[3] === 'webkit' ? webkit : chromium;
const shots = process.argv[4] || '';
const [WIDTH, HEIGHT] = (process.argv[5] || '390x844').split('x').map(Number);
const failuresOnly = process.env.FLEET_FAILURES_ONLY === '1';
const lateSessions = process.env.FLEET_LATE_SESSION === '1';
const lateCatalog = {tracked: false, listsBeforeActivity: 0, activityAt: null, repairedAt: null};
let workroomChunkDelay = 0;
if (shots) mkdirSync(shots, { recursive: true });
const PAGE = 'https://portal.test';
const SUPABASE = 'fixture-offline.supabase.co';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const DAY = 86_400_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uuid = (digit, tail) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${tail}`;
const cid = (c, n) => c.repeat(42) + String(n);

async function fixtureMac({ n, name, activity = null, sessionStates = [], history = false }) {
  const ids = { host: uuid('1', `00000000000${n}`), pairing: uuid('2', `00000000000${n}`), session: uuid('3', `00000000000${n}`), controller: uuid('4', `00000000000${n}`) };
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const projects = [{ controlId: cid('P', n), name: `${name} 블로그`, kind: 'main', status: 'stopped', port: 4300 + n, actions: ['start', 'folder.open'] }];
  const agents = ['claude', 'codex', 'agy', 'hermes'];
  const sessions = sessionStates.map((_, i) => ({ id: uuid('5', `0000000000${n}${i}`), targetId: projects[0].controlId, agent: agents[i % agents.length], state: 'running',
    createdAt: new Date(Date.now() - (i + 1) * 60_000).toISOString(), exitCode: null, cols: 80, rows: 24 }));
  const since = Date.now() - 30_000;
  const state = { hostSend: null, hostReceive: null, hostSequence: 0, deliveries: [], accepted: new Set(), resizes: 0, inputs: [], reads: [], failActivity: false,
    ops: [], activityAt: [], sessions,
    activity: sessionStates.map((s, i) => ({ sessionId: sessions[i].id, state: s, since: since + i, exact: true })) };
  const reply = async message => {
    state.hostSequence += 1;
    const seq = state.hostSequence;
    state.deliveries.push({ relaySequence: seq, envelope: await encryptRemoteControlRelayEnvelope({
      key: state.hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId: ids.session,
        controllerId: ids.controller, sequence: seq, expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      plaintext: encoder.encode(JSON.stringify(message)),
    }) });
  };
  let chain = Promise.resolve();
  const send = message => { chain = chain.then(() => reply(message)); return chain; };
  const run = async message => {
    if (message.type === 'controller.pair') {
      return send({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: 'T'.repeat(43), hostName: name,
        expiresAt: new Date(Date.now() + 29 * DAY).toISOString(), idleExpiresAt: new Date(Date.now() + 29 * DAY).toISOString(),
        projects, projectCount: projects.length, nextPage: null });
    }
    if (message.type === 'action.request') {
      const base = { type: 'action.result', actionId: message.actionId };
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return send({ ...base, ok: true, supportedFeatures: ['workspace-v1', ...(history ? ['workroom-history-v1'] : [])] });
      if (message.action === 'projects.list') return send({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return send({ ...base, ok: true, workspaceRoots: [] });
      return send({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request;
      const op = req.operation === 'list' && req.capabilities ? 'list+capabilities' : req.operation;
      state.ops.push(op);
      const ok = body => send({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => send({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      if (req.operation === 'list') {
        let listed = state.sessions;
        if (lateSessions && n === 2) {
          if (!lateCatalog.activityAt) {
            listed = [];
            if (lateCatalog.tracked) lateCatalog.listsBeforeActivity++;
          } else if (lateCatalog.repairedAt === null) lateCatalog.repairedAt = Date.now();
        }
        return ok(req.capabilities ? { sessions: listed, features: ['terminal-submission-v1', ...(activity ? ['terminal-activity-v1'] : [])] } : { sessions: listed });
      }
      if (req.operation === 'activity' && activity && req.waitMs === 0 && !('after' in req)) {
        state.activityAt.push(Date.now());
        if (lateSessions && n === 2 && lateCatalog.activityAt === null) {
          if (!lateCatalog.tracked || !lateCatalog.listsBeforeActivity) return ok({activity: []});
          lateCatalog.activityAt = Date.now();
        }
        return state.failActivity ? fail('이 테스트 Mac의 워크룸 상태를 확인하지 못했습니다.') : ok({ activity: state.activity });
      }
      if (req.operation === 'read') {
        state.reads.push(req.sessionId);
        const session = state.sessions.find(s => s.id === req.sessionId) ?? state.sessions[0];
        return ok({ session, chunks: (req.after ?? 0) < 1 ? [{ seq: 1, text: `${name} 화면\r\n> 계속할까요? 1. 예  2. 아니요\r\n` }] : [], nextCursor: 1, truncated: false, hasMore: false });
      }
      // A (2026-12-07) answers 「에이전트」 with its one Workroom, so the selected Mac's states reach 「연결한 Mac」 from that list.
      if (req.operation === 'workspace' && n === 1 && req.workspace?.action === 'agents.list') {
        return ok({ kind: 'workspace', action: 'agents.list', agents: { rows: state.sessions.map(session => ({ ref: session.id, kind: 'workroom', projectId: projects[0].controlId,
          project: projects[0].name, agent: session.agent, surface: 'workroom', state: 'idle', title: null, branch: null, ageSeconds: 60, open: 'workroom' })) } });
      }
      if (req.operation === 'workspace' && history && req.workspace?.action === 'history.list') {
        return ok({ kind: 'workspace', action: 'history.list', history: { nextBefore: null, records: [
          { id: 'conv_fleet_history_0000001', title: `${name} 지난 대화`, agent: 'claude', state: 'detached', resumable: true, updatedAt: new Date().toISOString(), revision: 1 },
        ] } });
      }
      if (req.operation === 'resize') { state.resizes += 1; return ok({ session: state.sessions.find(s => s.id === req.sessionId) }); }
      if (req.operation === 'input') { state.inputs.push(req.data); return ok({ session: state.sessions.find(s => s.id === req.sessionId) }); }
      return fail('이 테스트 Mac에는 없는 요청입니다.');
    }
  };
  const rpc = {
    portmgr_remote_control_claim_pairing: async args => {
      const peer = await importRemoteControlRelayPublicKey(args.p_controller_public_key);
      state.hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'controller-to-host', usages: ['decrypt'] });
      state.hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'host-to-controller', usages: ['encrypt'] });
      return [{ session_id: ids.session, controller_id: ids.controller, host_id: ids.host, host_name: name, host_public_key: hostPublicKey,
        host_public_key_fingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey), approval_state: 'pending',
        expires_at: new Date(Date.now() + 29 * DAY).toISOString() }];
    },
    portmgr_remote_control_session_status: () => [{ session_id: ids.session, controller_id: ids.controller, approval_state: 'approved',
      host_enabled: true, host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(),
      revoked_at: null, host_last_seen_at: new Date().toISOString() }],
    portmgr_remote_control_controller_send_message: async args => {
      const envelope = { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
        controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at,
        nonce: args.p_nonce, ciphertext: args.p_ciphertext };
      if (state.accepted.has(envelope.messageId)) return [{ accepted: true }];
      state.accepted.add(envelope.messageId);
      await run(JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: state.hostReceive, envelope }))));
      return [{ accepted: true }];
    },
    portmgr_remote_control_controller_receive_messages: args => state.deliveries
      .filter(d => d.relaySequence > Number(args.p_after_relay_seq))
      .map(({ relaySequence, envelope }) => ({ relay_seq: String(relaySequence), message_id: envelope.messageId, session_id: envelope.sessionId,
        controller_id: envelope.controllerId, sender_sequence: String(envelope.sequence), envelope_expires_at: envelope.expiresAt,
        nonce: envelope.nonce, ciphertext: envelope.ciphertext })),
    portmgr_remote_control_controller_ack_messages: () => 0,
  };
  const pairingUrl = query => buildRemoteControlRelayPairingUrl(`${PAGE}/remote/`, {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId: ids.host, pairingId: ids.pairing,
    pairingSecret: Buffer.alloc(32, n).toString('base64url'), hostPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString(),
  }).replace('/remote/#', `/remote/${query}#`);
  return { ids, name, state, rpc, pairingUrl, projects };
}

const shot = async (page, file) => { if (shots) await page.screenshot({ path: `${shots}/${file}-${ENGINE.name()}-${WIDTH}x${HEIGHT}.png`, fullPage: false }); };
const connected = page => page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 25_000 });

const A = await fixtureMac({ n: 1, name: '아젠투지 1호', activity: true, sessionStates: ['idle'], history: true });
const B = await fixtureMac({ n: 2, name: '아젠투지 2호', activity: true, sessionStates: failuresOnly ? ['idle'] : ['turn-finished', 'needs-answer', 'working'] });
B.state.failActivity = failuresOnly;
const C = await fixtureMac({ n: 3, name: '아젠투지 3호', activity: false, sessionStates: ['idle'] });
const MACS = [A, B, C];
const byHost = new Map(MACS.map(mac => [mac.ids.host, mac]));
const byPairing = new Map(MACS.map(mac => [mac.ids.pairing, mac]));
const [B_FINISHED, B_QUESTION] = B.state.sessions;

const browser = await ENGINE.launch();
const results = [];
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, serviceWorkers: 'block', locale: 'ko-KR', timezoneId: 'Asia/Seoul', hasTouch: true, isMobile: ENGINE === chromium });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); if (process.env.FLEET_DEBUG) console.log('pageerror', e.stack); });
  await page.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === PAGE) {
      if (lateSessions && route.request().isNavigationRequest() && url.searchParams.get('fleet-qa') === 'late-session') lateCatalog.tracked = true;
      // A slow Workroom module (cellular Safari): the 지난 대화 step holds it back well past a frame budget.
      if (workroomChunkDelay && /\/assets\/AiTerminalPanel-[^/]*\.js$/.test(url.pathname)) await sleep(workroomChunkDelay);
      const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      if (!path.startsWith(root + '/')) return route.abort();
      const file = Bun.file(path);
      return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname === SUPABASE) {
      const name = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      const args = route.request().postDataJSON() ?? {};
      if (name === 'portmgr_is_member') return route.fulfill({ json: true });
      const mac = byHost.get(args.p_host_id) ?? byPairing.get(args.p_pairing_id);
      if (name && mac?.rpc[name]) return route.fulfill({ json: await mac.rpc[name](args) });
      if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } });
      return route.fulfill({ json: [] });
    }
    return route.abort();
  });

  const step = async (label, body) => {
    const started = Date.now();
    try { await body(); results.push({ label, ok: true }); console.log(`PASS ${label} (${Date.now() - started} ms)`); }
    catch (error) { results.push({ label, ok: false }); console.log(`FAIL ${label}\n  ${String(error?.message ?? error).split('\n').join('\n  ')}`); throw error; }
  };
  const strip = place => page.getByTestId(`remote-fleet-waiting-${place}`);
  const rowsOf = place => strip(place).getByTestId('remote-fleet-waiting-row');
  const home = () => page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const alert = page.getByTestId('remote-alert');
  // The error line (uxp-pb): one line, ≤ 56px, a 44px ✕, no code on sight; 자세히 opens the code, the copy and both VOC actions.
  const checkAlertLine = async () => {
    await alert.waitFor({ timeout: 25_000 });
    const box = await alert.boundingBox();
    assert.ok(box && box.height <= 56, `the error line is ${box?.height}px tall`);
    assert.doesNotMatch(await alert.innerText(), /ACTION_NOT_ALLOWED/, 'the code is on sight before 자세히');
    assert.equal((await page.getByTestId('remote-alert-cause').innerText()).trim(), '이 Mac에서는 할 수 없는 동작입니다');
    const close = await page.getByTestId('remote-alert-close').boundingBox();
    assert.ok(close && close.width >= 44 && close.height >= 44, `✕ is ${close?.width}×${close?.height}`);
    await page.getByTestId('remote-alert-more').click();
    assert.match(await alert.innerText(), /ACTION_NOT_ALLOWED/);
    for (const id of ['error-voc-compose', 'error-voc-workroom']) assert.ok(await page.getByTestId(id).isVisible(), `${id} after 자세히`);
    assert.ok(await alert.getByRole('button', { name: '오류 정보 복사' }).isVisible(), '오류 정보 복사 after 자세히');
    await shot(page, 'alert-open');
  };

  await step('three Macs paired on one phone, A selected', async () => {
    for (const mac of [C, B, A]) {
      const query = lateSessions && mac === A ? '?tab=workroom&fleet-qa=late-session' : '?tab=workroom';
      await page.goto(mac.pairingUrl(query));
      await connected(page);
    }
    await page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, MACS.length, { timeout: 25_000 });
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', A.ids.host, { timeout: 10_000 });
    // A refuses 「ops.status」 (read once on its own): the error line.
    await checkAlertLine();
    await page.getByTestId('remote-alert-close').click();
    await alert.waitFor({ state: 'detached', timeout: 5_000 });
    errors.length = 0;
  });

  if (lateSessions) {
    await step('first snapshot: open B’s newly listed result without waiting for the next poll', async () => {
      await home();
      const finished = strip('home').locator(`[data-testid="remote-fleet-waiting-row"][data-session-id="${B_FINISHED.id}"]`);
      await finished.waitFor({timeout: 12_000}).catch(error => {
        throw new Error(`${error.message}\nfixture=${JSON.stringify(lateCatalog)} · B operations=${B.state.ops.join(',')}`);
      });
      const firstVisibleAt = Date.now();
      assert.ok(lateCatalog.listsBeforeActivity > 0 && lateCatalog.activityAt && lateCatalog.repairedAt, 'fixture must produce the stale list and its repair');
      assert.ok(lateCatalog.repairedAt - lateCatalog.activityAt < 8_000, 'opened only after waiting for the usual polling window');
      assert.equal(await finished.getAttribute('data-host'), B.ids.host);
      assert.equal(await rowsOf('home').count(), 2);
      const seen = B.state.reads.length;
      const resizes = B.state.resizes;
      await finished.click();
      await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', B.ids.host, {timeout: 10_000});
      await page.getByTestId('workroom-session-view').waitFor({timeout: 15_000});
      await page.waitForFunction(() => /아젠투지 2호 화면/.test(document.querySelector('[data-testid="workroom-session-view"]')?.textContent ?? ''), null, {timeout: 15_000});
      assert.ok(B.state.reads.slice(seen).includes(B_FINISHED.id));
      assert.ok(!A.state.reads.includes(B_FINISHED.id));
      assert.equal(B.state.resizes, resizes);
      assert.equal(B.state.inputs.length + A.state.inputs.length, 0);
      assert.deepEqual(errors, []);
      console.log(`LATE_FLEET ${JSON.stringify({repairMs:lateCatalog.repairedAt-lateCatalog.activityAt,visibleMs:firstVisibleAt-lateCatalog.activityAt})}`);
      await shot(page, 'late-session-result');
    });
  } else if (failuresOnly) {
    await step('Home and Workroom: a failed first read names only B and has no work counters', async () => {
      for (const place of ['home', 'workroom']) {
        await page.locator(`nav.workspace-navigation [data-workspace-tab="${place}"]`).click();
        const notice = strip(place).getByTestId('remote-fleet-waiting-stale');
        await notice.waitFor({ timeout: 9_000 });
        assert.equal(await notice.count(), 1);
        assert.equal(await notice.getAttribute('data-host'), B.ids.host);
        assert.equal(await notice.innerText(), '아젠투지 2호의 워크룸 상태를 확인하지 못했습니다.');
        assert.doesNotMatch(await strip(place).getByRole('heading').innerText(), /\d/);
        assert.equal(await rowsOf(place).count(), 0);
        assert.equal(await strip(place).getByTestId('remote-home-waiting-local-row').count(), 0);
        assert.equal(await strip(place).getByTestId('remote-fleet-waiting-working').count(), 0);
      }
      assert.ok(B.state.activityAt.length > 0);
      assert.equal(C.state.activityAt.length, 0);
    });
    await step('a fresh successful read of the idle Mac hides the empty strip', async () => {
      await connected(page);
      assert.equal(await page.locator('.remote-host-tab').count(), 3);
      await home();
      await strip('home').getByTestId('remote-fleet-waiting-stale').waitFor();
      const reads = B.state.activityAt.length;
      B.state.failActivity = false;
      // The fleet reader retries after 30 s. Recover the visible warning in the same document.
      await strip('home').waitFor({ state: 'detached', timeout: 45_000 });
      assert.ok(B.state.activityAt.length > reads, 'B did not return an idle snapshot');
      assert.deepEqual(errors, []);
    });
  } else {
  await step('Home: B\'s question and finished turn, B named, working counted', async () => {
    await home();
    await rowsOf('home').first().waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="remote-fleet-waiting-home"] [data-testid="remote-fleet-waiting-row"]').length === 2, null, { timeout: 30_000 });
    const rows = rowsOf('home');
    assert.equal(await rows.nth(0).getAttribute('data-session-id'), B_QUESTION.id, '응답 필요 first');
    assert.equal(await rows.nth(1).getAttribute('data-session-id'), B_FINISHED.id, '완료 second');
    assert.match(await rows.nth(0).innerText(), /응답 필요 · 아젠투지 2호/);
    assert.match(await rows.nth(1).innerText(), /완료 · 아젠투지 2호/);
    assert.match(await rows.nth(0).getAttribute('aria-label'), /아젠투지 2호.*응답 필요/);
    assert.match(await strip('home').getByTestId('remote-fleet-waiting-working').innerText(), /아젠투지 2호 1개/);
    for (const row of await rows.all()) assert.equal(await row.getAttribute('data-host'), B.ids.host, 'only B waits (A is selected, C has no states)');
    // The strip sits above the selected Mac's own work list.
    const order = await page.evaluate(() => {
      const s = document.querySelector('[data-testid="remote-fleet-waiting-home"]'), w = document.querySelector('[data-testid="remote-home-work"]');
      return !!s && !!w && !!(s.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.ok(order, 'the strip is above the selected Mac\'s work list');
    // 「기다리는 작업」 first (uxp-pb): the first block drawn under the status line, its first row on the first screen, above 아젠투지 라이브.
    assert.match(await strip('home').locator('h2').innerText(), /^기다리는 작업/);
    const first = await page.evaluate(() => {
      const status = document.querySelector('[data-testid="remote-home-status"]').closest('section');
      let next = status.nextElementSibling;
      while (next && next.getBoundingClientRect().height === 0) next = next.nextElementSibling;
      return next?.getAttribute('data-testid') ?? next?.className ?? '';
    });
    assert.equal(first, 'remote-fleet-waiting-home', `the first block under the status line is ${first}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    const rowTop = (await rows.nth(0).boundingBox()).y;
    assert.ok(rowTop >= 0 && rowTop < HEIGHT, `the first waiting row starts at ${rowTop}px`);
    const live = await page.getByText('아젠투지 라이브', { exact: true }).first().boundingBox();
    if (live) assert.ok(rowTop < live.y, `the waiting row (${rowTop}) is below 아젠투지 라이브 (${live.y})`);
    // The 에이전트 help: shown on a fresh profile; ✕ puts it away and an ⓘ shows it again.
    const note = page.locator('.workspace-agents__note');
    await note.waitFor({ timeout: 10_000 });
    const homeHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log(`HOME_HEIGHT ${homeHeight}`);
    assert.ok(homeHeight < 2_600, `Home is ${homeHeight}px tall`);
    await shot(page, 'fleet-waiting-home');
    if (shots) await page.screenshot({ path: `${shots}/fleet-waiting-home-full-${ENGINE.name()}-${WIDTH}x${HEIGHT}.png`, fullPage: true });
    await page.getByTestId('remote-agents-note-close').click();
    assert.equal(await note.count(), 0, 'the help stays after ✕');
    await page.getByTestId('remote-agents-note-info').click();
    await note.waitFor({ timeout: 5_000 });
    await page.getByTestId('remote-agents-note-info').click();
    assert.equal(await note.count(), 0);
  });

  await step('reads: C probed once and never asked for states; B at most once per 15 s; no seen, after or long-poll', async () => {
    const bStart = B.state.activityAt.length, cOps = C.state.ops.length;
    await sleep(31_000);
    // C was the selected Mac when it was paired first: its own home feed may have probed it once too (that feed keeps its
    // own probe). The other-Mac reader adds none when that answer is known, and never asks C for states.
    assert.ok(C.state.ops.filter(op => op === 'list+capabilities').length <= 2, `C probes: ${JSON.stringify(C.state.ops)}`);
    assert.ok(!C.state.ops.includes('activity'), `C was asked for states: ${JSON.stringify(C.state.ops)}`);
    assert.equal(C.state.ops.length, cOps, `nothing more to C: ${JSON.stringify(C.state.ops.slice(cOps))}`);
    const looks = B.state.activityAt.slice(bStart);
    assert.ok(looks.length >= 1 && looks.length <= 3, `B looks in 31 s: ${looks.length}`);
    for (let i = 1; i < looks.length; i++) assert.ok(looks[i] - looks[i - 1] >= 14_000, `B looked ${looks[i] - looks[i - 1]} ms apart`);
    for (const mac of MACS) assert.ok(!mac.state.ops.includes('seen'), `${mac.name} was sent seen`);
    assert.equal(B.state.ops.filter(op => op === 'list+capabilities').length, 1, `B probed once: ${JSON.stringify(B.state.ops)}`);
  });

  await step('44px rows, nothing wider than the phone', async () => {
    const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="remote-fleet-waiting-row"]')]
      .map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && (r.height < 43.5)).length);
    assert.equal(small, 0, 'a row under 44px');
    const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    assert.ok(wide <= WIDTH, `page ${wide}px on a ${WIDTH}px phone`);
  });

  await step('연결한 Mac: one badge per Mac from the states already read; 자세히 says the counts', async () => {
    await home();
    const row = host => page.locator(`[data-testid="remote-fleet-row"][data-host="${host}"]`);
    const badge = row(B.ids.host).getByTestId('remote-fleet-badge');
    await badge.waitFor({ timeout: 15_000 });
    assert.equal((await badge.innerText()).trim(), '응답 필요 1');
    // A's states arrive from its 에이전트 list (all idle: an entry with nothing to say); C has none.
    await page.waitForFunction(() => !!document.querySelector('[data-testid="remote-agents-list"] .workspace-agents__row'), null, { timeout: 20_000 });
    assert.equal(await row(A.ids.host).getByTestId('remote-fleet-badge').count(), 0, 'the selected Mac has nothing waiting');
    assert.equal(await row(C.ids.host).getByTestId('remote-fleet-badge').count(), 0, 'no states from C: no badge');
    // One line: the badge sits beside the state word; the row is no wider than the phone.
    const line = await row(B.ids.host).evaluate(el => {
      const state = el.querySelector('[data-testid="remote-fleet-state"]').getBoundingClientRect(), b = el.querySelector('[data-testid="remote-fleet-badge"]').getBoundingClientRect();
      return { dy: Math.abs((state.top + state.height / 2) - (b.top + b.height / 2)), right: el.getBoundingClientRect().right };
    });
    assert.ok(line.dy <= 6, `the badge is not on the state's line: ${JSON.stringify(line)}`);
    assert.ok(line.right <= WIDTH + 0.5, `the row is ${line.right}px wide`);
    const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    assert.ok(wide <= WIDTH, `page ${wide}px on a ${WIDTH}px phone`);
    await page.getByTestId('remote-fleet-toggle').click();
    const facts = host => row(host).getByTestId('remote-fleet-states');
    await facts(B.ids.host).waitFor({ timeout: 10_000 });
    assert.match(await facts(B.ids.host).innerText(), /^응답 필요 1 · 작업 중 1 · 완료 1 · .+ 확인$/);
    await facts(A.ids.host).waitFor({ timeout: 10_000 });
    assert.match(await facts(A.ids.host).innerText(), /^기다리는 작업 없음 · .+ 확인$/);
    assert.equal(await facts(C.ids.host).count(), 0);
    await shot(page, 'fleet-badges');
    await page.getByTestId('remote-fleet-toggle').click();
  });

  await step('Home\'s 지난 대화 opens 대화 기록 on 워크룸 in one tap', async () => {
    await home();
    const past = page.getByTestId('remote-home-past-conversations');
    await past.waitFor({ timeout: 10_000 });
    assert.match(await past.innerText(), /^지난 대화/);
    const box = await past.boundingBox();
    assert.ok(box.height >= 43.5, `지난 대화 is ${box.height}px tall`);
    await past.click();
    await page.waitForFunction(() => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab') === 'workroom', null, { timeout: 5_000 });
    await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 15_000 });
    assert.match(await page.getByTestId('remote-workroom-history-row').first().innerText(), /아젠투지 1호 지난 대화/);
    assert.equal(await page.locator('[data-testid="remote-workroom-history"]').evaluate(el => el.open), true);
    await shot(page, 'home-past-conversations');
    await page.getByTestId('remote-workroom-more-toggle').click();
    await home();
  });

  await step('Workroom tab: B\'s Mac tab says 응답 필요 1; the selected Mac carries none', async () => {
    await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
    const badge = page.locator(`[data-testid="remote-host-tab-${B.ids.host}"] [data-testid="remote-host-tab-waiting"]`);
    await badge.waitFor({ timeout: 10_000 });
    assert.equal((await badge.innerText()).trim(), '응답 필요 1');
    assert.equal(await page.locator(`[data-testid="remote-host-tab-${A.ids.host}"] [data-testid="remote-host-tab-waiting"]`).count(), 0);
    assert.equal(await page.locator(`[data-testid="remote-host-tab-${C.ids.host}"] [data-testid="remote-host-tab-waiting"]`).count(), 0);
    await strip('workroom').waitFor({ timeout: 10_000 });
    // A tab change put the error line away (it was closed in step 1; nothing new is refused here).
    assert.equal(await alert.count(), 0);
    await page.getByTestId('workroom-new-task').waitFor({ timeout: 15_000 });
    await page.locator('.ai-terminal-session-list').first().waitFor({ timeout: 15_000 });
    // After the session list only 「더보기」: + 새 작업, the search and 더보기 are the overview's controls (uxp-pb).
    const after = await page.evaluate(() => {
      const list = document.querySelector('.remote-workroom-content .ai-terminal-session-list');
      const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      return [...document.querySelectorAll('main button, main summary, main input, main select, main a[href]')]
        .filter(el => shown(el) && !list.contains(el) && !el.closest('nav.workspace-navigation, .az-voice-dock, [role="dialog"]')
          && !!(list.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
        .map(el => el.getAttribute('data-testid') || el.textContent.trim().slice(0, 20));
    });
    assert.deepEqual(after, ['remote-workroom-more-toggle'], `controls after the session list: ${JSON.stringify(after)}`);
    const search = await page.locator('.remote-workroom-content .ai-terminal-session-list input').count();
    assert.ok(1 + search + 1 <= 3, 'at most 3 top-level controls');
    // 「지난 대화」 by 세션 찾기: not under the tab bar, and one tap opens 대화 기록's list.
    const chip = page.getByTestId('remote-workroom-past-chip');
    await chip.waitFor({ timeout: 10_000 });
    const hit = await chip.evaluate(el => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (at === el || el.contains(at)); });
    assert.ok(hit, 'the 지난 대화 chip is covered');
    // In 세션 찾기's row, not a pill row of its own under the device tabs (uxp-pb fix).
    const row = await chip.evaluate(el => {
      const host = el.closest('[data-testid="workroom-session-finder-row"]');
      const search = host?.querySelector('.ai-terminal-session-finder-trigger');
      if (!host || !search) return null;
      const a = el.getBoundingClientRect(), b = search.getBoundingClientRect();
      return { dy: Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)), overlap: a.left < b.right && b.left < a.right, radius: getComputedStyle(el).borderRadius };
    });
    assert.ok(row, 'the 지난 대화 chip is not in 세션 찾기\'s row');
    assert.ok(row.dy <= 4 && !row.overlap, `the chip and 세션 찾기 are not side by side: ${JSON.stringify(row)}`);
    assert.notEqual(row.radius, '999px', 'the chip is styled like a device tab');
    await shot(page, 'fleet-waiting-workroom');
    await chip.click();
    await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 15_000 });
    assert.match(await page.getByTestId('remote-workroom-history-row').first().innerText(), /아젠투지 1호 지난 대화/);
    await shot(page, 'fleet-waiting-history');
    await page.getByTestId('remote-workroom-more-toggle').click();
  });

  await step('완료 row: selects B, opens that session full screen, no resize; acknowledged on this phone', async () => {
    const resizes = B.state.resizes;
    await rowsOf('workroom').filter({ hasText: '완료' }).first().click();
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', B.ids.host, { timeout: 10_000 });
    const view = page.getByTestId('workroom-session-view');
    await view.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => /아젠투지 2호 화면/.test(document.querySelector('[data-testid="workroom-session-view"]')?.textContent ?? ''), null, { timeout: 15_000 });
    assert.equal(B.state.resizes, resizes, 'opening the session resized the PTY before any input');
    const acks = await page.evaluate(() => JSON.parse(localStorage.getItem('agentstoz.remoteWorkroomAck.v1') ?? '{}'));
    assert.ok(acks[B.ids.host]?.[B_FINISHED.id] !== undefined, `not acknowledged on this phone: ${JSON.stringify(acks)}`);
    await shot(page, 'fleet-waiting-opened');
  });

  await step('back on A: only B\'s question is left; it lands on the answer keys of that session on B', async () => {
    await page.keyboard.press('Escape');
    await page.getByTestId('workroom-session-view').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    await page.locator(`[data-testid="remote-host-tab-${A.ids.host}"]`).click();
    await home();
    await page.waitForFunction(id => {
      const rows = [...document.querySelectorAll('[data-testid="remote-fleet-waiting-home"] [data-testid="remote-fleet-waiting-row"]')];
      return rows.length === 1 && rows[0].getAttribute('data-session-id') === id;
    }, B_QUESTION.id, { timeout: 35_000 });
    const resizes = B.state.resizes;
    await rowsOf('home').first().click();
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', B.ids.host, { timeout: 10_000 });
    await page.getByTestId('workroom-session-view').waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.classList.contains('ai-terminal-key') && !!document.activeElement.closest('[data-testid="workroom-session-view"]'), null, { timeout: 10_000 });
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'BUTTON', 'the composer did not take focus');
    assert.equal(B.state.resizes, resizes, 'no resize before input');
    const selected = await page.evaluate(() => document.querySelector('[data-testid="workroom-session-view"] select')?.value ?? '');
    assert.equal(selected, B_QUESTION.id, 'the question\'s session is the one open');
    assert.deepEqual(errors, []);
    // A second load: B (selected now) refuses 「ops.status」 again — a tab change puts the line away; the 에이전트 help stays closed.
    await page.reload();
    await connected(page);
    await alert.waitFor({ timeout: 25_000 });
    // The reload may reopen the session full screen over the tab bar: back to the list first.
    if (await page.getByTestId('workroom-session-view').count()) {
      await page.getByTestId('workroom-session-view-back').click();
      await page.getByTestId('workroom-session-view').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
    }
    const tab = await page.evaluate(() => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab'));
    await page.locator(`nav.workspace-navigation [data-workspace-tab="${tab === 'home' ? 'workroom' : 'home'}"]`).click();
    await alert.waitFor({ state: 'detached', timeout: 5_000 });
    if (tab !== 'home') {
      await page.getByTestId('remote-agents-list').waitFor({ timeout: 15_000 });
      assert.equal(await page.locator('.workspace-agents__note').count(), 0, 'the help came back after a reload');
      assert.equal(await page.getByTestId('remote-agents-note-info').count(), 1, 'no ⓘ after the help was closed');
    }
  });

  await step('앱을 열면 보던 세션으로: off stays on Home; on reopens the session; an explicit tab wins', async () => {
    const RECORD = `agentstoz:workroom-open-session:v1:${B.ids.host}`;
    const remember = () => page.evaluate(([key, id]) => localStorage.setItem(key, JSON.stringify({ id, at: Date.now() })), [RECORD, B_QUESTION.id]);
    const tab = () => page.evaluate(() => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab'));
    // A cold open: a new document whose history entry names no tab (a reload keeps the entry's tab, which counts as named).
    let opens = 0;
    const coldOpen = path => page.goto(`${PAGE}${path}${path.includes('?') ? '&' : '?'}open=${++opens}`);
    const homeConnected = () => page.waitForFunction(() => /연결됨/.test(document.querySelector('[data-testid="remote-home-status"]')?.textContent ?? ''), null, { timeout: 25_000 });
    const select = host => page.evaluate(id => localStorage.setItem('agentstoz-remote-control-selected-host', id), host);
    // First, Home's 지난 대화 on a cold page: the Workroom pane (and its module) mounts only after the tap; 대화 기록 still opens,
    // also when that module arrives long after a frame budget (review 2026-12-07). This phone had A's session open full screen
    // before (a fresh record, the setting off): choosing 대화 기록 forgets it, so the Workroom's w11 restore does not open that
    // session over 대화 기록 at its first list.
    const A_RECORD = `agentstoz:workroom-open-session:v1:${A.ids.host}`;
    await select(A.ids.host);
    await page.evaluate(([key, id]) => localStorage.setItem(key, JSON.stringify({ id, at: Date.now() })), [A_RECORD, A.state.sessions[0].id]);
    workroomChunkDelay = 2_000;
    await coldOpen('/remote/');
    await homeConnected();
    assert.equal(await tab(), 'home', 'off: the open stays on Home');
    await page.getByTestId('remote-home-past-conversations').click();
    await page.getByTestId('remote-workroom-history-row').first().waitFor({ timeout: 20_000 });
    workroomChunkDelay = 0;
    assert.equal(await page.locator('[data-testid="remote-workroom-history"]').evaluate(el => el.open), true, 'a panel mounted after the tap opens too');
    await sleep(2_500);
    assert.equal(await page.getByTestId('workroom-session-view').count(), 0, 'the restored session covered 대화 기록');
    assert.equal(await page.locator('[data-testid="remote-workroom-history"]').evaluate(el => el.open), true, '대화 기록 closed again');
    assert.equal(await page.evaluate(key => localStorage.getItem(key), A_RECORD), null, 'the record of the session not chosen is left');
    await select(B.ids.host);
    await remember();
    await page.evaluate(() => localStorage.removeItem('agentstoz:return-last-session:v1'));
    await coldOpen('/remote/');
    await homeConnected();
    await sleep(2_500);
    assert.equal(await tab(), 'home', 'off: a fresh open stays on Home');
    assert.ok(await page.evaluate(key => localStorage.getItem(key), RECORD), 'the record is left for the Workroom to decide');
    // The setting, in 설정: a 44px row, kept on this phone.
    await page.getByTestId('remote-settings').locator('summary').first().click();
    const setting = page.getByTestId('remote-settings-return-last-session');
    await setting.scrollIntoViewIfNeeded();
    assert.ok((await setting.boundingBox()).height >= 43.5, 'the setting row is under 44px');
    assert.match(await setting.innerText(), /앱을 열면 보던 세션으로/);
    await setting.locator('input[type="checkbox"]').check();
    assert.equal(await page.evaluate(() => localStorage.getItem('agentstoz:return-last-session:v1')), '1');
    const resizes = B.state.resizes;
    await remember();
    await coldOpen('/remote/');
    await page.getByTestId('workroom-session-view').waitFor({ timeout: 25_000 });
    assert.equal(await tab(), 'workroom');
    await page.waitForFunction(id => document.querySelector('[data-testid="workroom-session-view"] select')?.value === id, B_QUESTION.id, { timeout: 10_000 });
    assert.equal(B.state.resizes, resizes, 'returning resized the PTY');
    await shot(page, 'return-last-session');
    // A named tab wins.
    await remember();
    await coldOpen('/remote/?tab=home');
    await homeConnected();
    await sleep(2_500);
    assert.equal(await tab(), 'home', '?tab=home stays on Home');
    assert.equal(await page.getByTestId('workroom-session-view').count(), 0);
    // WebKit reports the relay fetches a navigation cut off as page errors ("… due to access control checks"): those are this
    // step's own page loads, not the page's.
    assert.deepEqual(errors.filter(message => !/due to access control checks/.test(message)), []);
    await page.evaluate(() => localStorage.removeItem('agentstoz:return-last-session:v1'));
  });
  }
  await context.close();
} catch {
  // Reported by `step`.
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok).length;
const steps = lateSessions ? 2 : failuresOnly ? 3 : 10;
console.log(JSON.stringify({ engine: ENGINE.name(), size: `${WIDTH}x${HEIGHT}`, passed: results.length - failed, failed, steps }));
if (failed || results.length !== steps) process.exit(1);
