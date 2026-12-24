// journey ④ (M3 C9–C11; src/useWorkroomPushTaps.ts, src/workroomPushTap.ts): a tapped lock-screen Workroom notice opens exactly
// that session on the page, cold or warm. One phone, three real E2EE fake Macs behind one fake relay (the
// tests/remote-fleet-waiting.e2e.mjs fixture), and a fake `agentstozWorkroomPush` bridge (addInitScript, like
// tests/remote-phone-layout.e2e.mjs's live-push bridge) that logs every body and hands over a queue on `ready`:
//   A 「아젠투지 1호」 answers push.identity with 'a'×64;  B 「아젠투지 2호」 with 'b'×64;
//   C 「아젠투지 3호」 is an older Mac: push.identity is refused with the relay agent's coded frame
//     {type:'error', code:'TERMINAL_REQUEST_INVALID'} (what a real older Mac sends), other workspace actions with its sentence.
// Cases:
//   1 push-cold   — the envelope is seeded before the load: B's session opens with no further tap; bind a and b, never c;
//                    exactly one ack. In that page life C is asked push.identity exactly once and no error shows (case 6).
//   2 push-warm   — a draft in the composer on a B session (and in 「새 작업」), then needs-answer for another running session
//                    on B: that session opens aimed at its answer keys; 「새 작업」 still holds its draft and, back on the first
//                    session, so does its composer (a session's draft belongs to that session on the phone).
//   3 other-mac   — a tap for B while A is selected switches to B and opens it; a tap for an unknown Mac says NO_MAC,
//                    opens nothing and keeps the selection.
//   4 duplicate   — the same envelope delivered twice: one ack; after the person moves away, the repeat does not navigate.
//   5 ended       — a hash not in B's list: B's overview with NOT_FOUND.
//   8 return      — 「앱을 열면 보던 세션으로」 on, a fresh record of B's session B1, and a cold open (a new history entry) with a
//                    tap for B2 whose Mac answers its identity 3 s late: the tap's session opens and B1 never shows first.
//   7 no bridge   — another context without the bridge (three more fake Macs): no push.identity to any Mac, no page error.
// Every case: no page errors and no horizontal overflow.
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no network, no 3001, no live Supabase.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-workroom-push-tap.e2e.mjs <dir> [chromium|webkit] [screenshotDir] [390x844]
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { AI_TERMINAL_REQUEST_INVALID_CODE } from '../src/aiTerminalProtocol.ts';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../src/remoteControlRelayContract.ts';
import { screenWorkroomHostId } from '../src/screenWorkroomDirectProtocol.ts';
import { SCREEN_WORKROOM_BRIDGE_ERROR_CODES } from '../src/screenWorkroomDirectContracts.ts';
import {
  decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto.ts';

const root = resolve(process.argv[2] || 'dist-portal');
const ENGINE = process.argv[3] === 'webkit' ? webkit : chromium;
const shots = process.argv[4] || '';
const [WIDTH, HEIGHT] = (process.argv[5] || '390x844').split('x').map(Number);
if (shots) mkdirSync(shots, { recursive: true });
const PAGE = 'https://portal.test';
const SUPABASE = 'fixture-offline.supabase.co';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const DAY = 86_400_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Case 10 moves its page's clock forward (an app left in the background); its Mac stamps envelopes on that clock.
let pageAhead = 0;
const uuid = (digit, tail) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${tail}`;
const cid = (c, n) => c.repeat(42) + String(n);
const OLDER_MAC = '모바일 작업 요청 형식이 올바르지 않습니다.';
const OLDER_MAC_FRAME = { type: 'error', code: AI_TERMINAL_REQUEST_INVALID_CODE, message: '터미널 요청 형식이 올바르지 않습니다.' };
const NOTICES = {
  waiting: '알림의 작업 세션을 여는 중입니다.',
  notFound: '알림의 작업 세션을 이 휴대폰의 목록에서 찾지 못했습니다. 이미 끝났거나 이 휴대폰에 허용되지 않은 프로젝트입니다.',
  noMac: '알림을 보낸 Mac을 이 작업 공간의 연결에서 확인하지 못해 열지 않았습니다.',
};
const sessionHash = id => createHash('sha256').update('agentstoz workroom push session v1\n' + id, 'utf8').digest('hex').slice(0, 32);
const envelope = (mac, sessionId, kind, turn = '3') => ({ id: randomBytes(16).toString('hex'), tap: { mac, session: sessionHash(sessionId), turn, kind } });

async function fixtureMac({ n, name, identity, sessions: count = 1, hostId, features = ['workspace-v1'], automation = false }) {
  const ids = { host: hostId ?? uuid('1', `00000000000${n}`), pairing: uuid('2', `00000000000${n}`), session: uuid('3', `00000000000${n}`), controller: uuid('4', `00000000000${n}`) };
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const projects = [{ controlId: cid('P', n), name: `${name} 블로그`, kind: 'main', status: 'stopped', port: 4300 + n, actions: ['start', 'folder.open'] }];
  const agents = ['claude', 'codex', 'agy', 'hermes'];
  const sessions = Array.from({ length: count }, (_, i) => ({ id: uuid('5', `0000000000${n}${i}`), targetId: projects[0].controlId, agent: agents[i % agents.length], state: 'running',
    createdAt: new Date(Date.now() - (i + 1) * 60_000).toISOString(), exitCode: null, cols: 80, rows: 24 }));
  const state = { hostSend: null, hostReceive: null, hostSequence: 0, deliveries: [], accepted: new Set(), resizes: 0, inputs: [], identityAsks: 0, lists: 0, identityDelay: 0, sessions };
  const reply = async message => {
    state.hostSequence += 1;
    const seq = state.hostSequence;
    state.deliveries.push({ relaySequence: seq, envelope: await encryptRemoteControlRelayEnvelope({
      key: state.hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId: ids.session,
        controllerId: ids.controller, sequence: seq, expiresAt: new Date(Date.now() + pageAhead + 9 * 60_000).toISOString() },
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
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return send({ ...base, ok: true, supportedFeatures: features });
      if (message.action === 'projects.list') return send({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return send({ ...base, ok: true, workspaceRoots: [] });
      return send({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request;
      const ok = body => send({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => send({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      if (req.operation === 'workspace' && req.workspace?.action === 'push.identity') {
        state.identityAsks += 1;
        // Exactly the action: an extra workspace key would be refused by a real Mac too.
        assert.deepEqual(Object.keys(req.workspace), ['action']);
        // A real older Mac's strict terminal-request check refuses the unknown action before any handler, with the
        // relay agent's coded frame (src/remoteControlInternetAgent.ts: {type:'error', code:TERMINAL_REQUEST_INVALID}).
        if (identity === 'old') return send(OLDER_MAC_FRAME);
        if (state.identityDelay) await sleep(state.identityDelay);
        return ok({ kind: 'workspace', action: 'push.identity', screenFingerprint: identity });
      }
      if (req.operation === 'list') {
        if (!req.capabilities) state.lists += 1;
        return ok(req.capabilities ? { sessions: state.sessions, features: ['terminal-submission-v1'] } : { sessions: state.sessions });
      }
      if (req.operation === 'read') {
        const session = state.sessions.find(s => s.id === req.sessionId) ?? state.sessions[0];
        return ok({ session, chunks: (req.after ?? 0) < 1 ? [{ seq: 1, text: `${name} 화면 ${session.id.slice(-2)}\r\n> 계속할까요? 1. 예  2. 아니요\r\n` }] : [], nextCursor: 1, truncated: false, hasMore: false });
      }
      if (req.operation === 'resize') { state.resizes += 1; return ok({ session: state.sessions.find(s => s.id === req.sessionId) }); }
      if (req.operation === 'input' || req.operation === 'submission') { state.inputs.push(req); return fail('이 테스트 Mac은 입력을 받지 않습니다.'); }
      // Case 10's Mac knows 「현황 → 자동화」 (an empty list); every other fixture stays an older Mac for it.
      if (automation && req.operation === 'workspace' && req.workspace?.action === 'automation.list') return ok({ kind: 'workspace', action: 'automation.list', automations: { rows: [], ended: 0, partial: false } });
      if (req.operation === 'workspace' && req.workspace?.action) return fail(OLDER_MAC);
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
      revoked_at: null, host_last_seen_at: new Date(Date.now() + pageAhead).toISOString() }],
    portmgr_remote_control_controller_send_message: async args => {
      const sealed = { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
        controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at,
        nonce: args.p_nonce, ciphertext: args.p_ciphertext };
      if (state.accepted.has(sealed.messageId)) return [{ accepted: true }];
      state.accepted.add(sealed.messageId);
      await run(JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: state.hostReceive, envelope: sealed }))));
      return [{ accepted: true }];
    },
    portmgr_remote_control_controller_receive_messages: args => state.deliveries
      .filter(d => d.relaySequence > Number(args.p_after_relay_seq))
      .map(({ relaySequence, envelope: e }) => ({ relay_seq: String(relaySequence), message_id: e.messageId, session_id: e.sessionId,
        controller_id: e.controllerId, sender_sequence: String(e.sequence), envelope_expires_at: e.expiresAt,
        nonce: e.nonce, ciphertext: e.ciphertext })),
    portmgr_remote_control_controller_ack_messages: () => 0,
  };
  const pairingUrl = query => buildRemoteControlRelayPairingUrl(`${PAGE}/remote/`, {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId: ids.host, pairingId: ids.pairing,
    pairingSecret: Buffer.alloc(32, n).toString('base64url'), hostPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString(),
  }).replace('/remote/#', `/remote/${query}#`);
  return { ids, name, state, rpc, pairingUrl, projects, hostPublicKey };
}

/** What the native Screen bridge forwards for an open connection (cases 9 and 10): the fake Mac's relay calls, as its results. */
async function screenRpc(mac, request) {
  const {ids, rpc, state, hostPublicKey} = mac;
  const ok = result => ({v:1,ok:true,result});
  switch (request.method) {
    case 'claim': {
      const [claim] = await rpc.portmgr_remote_control_claim_pairing({p_controller_public_key:request.params.controllerPublicKey});
      return ok({sessionId:ids.session,controllerId:ids.controller,hostId:ids.host,hostName:mac.name,hostPublicKey,
        hostPublicKeyFingerprint:claim.host_public_key_fingerprint,approvalState:'pending',expiresAt:claim.expires_at});
    }
    case 'status': {
      const [status] = rpc.portmgr_remote_control_session_status();
      return ok({sessionId:ids.session,controllerId:ids.controller,approvalState:'approved',
        hostEnabled:true,hostExpiresAt:status.host_expires_at,sessionExpiresAt:status.session_expires_at,
        revokedAt:null,hostLastSeenAt:status.host_last_seen_at});
    }
    case 'send': {
      const e = request.params.envelope;
      await rpc.portmgr_remote_control_controller_send_message({p_message_id:e.messageId,p_session_id:e.sessionId,
        p_controller_id:e.controllerId,p_sender_sequence:e.sequence,p_envelope_expires_at:e.expiresAt,p_nonce:e.nonce,p_ciphertext:e.ciphertext});
      return ok(null);
    }
    case 'receive':
      return ok(state.deliveries.filter(row=>row.relaySequence>Number(request.params.afterRelaySequence))
        .map(row=>({...row,relaySequence:String(row.relaySequence)})));
    case 'ack': return ok(null);
    default: throw new Error('Unexpected native Screen method: '+request.method);
  }
}

const MAC_A = 'a'.repeat(64), MAC_B = 'b'.repeat(64), MAC_E = 'e'.repeat(64), MAC_F = 'f'.repeat(64), MAC_D = 'd'.repeat(64);
const A = await fixtureMac({ n: 1, name: '아젠투지 1호', identity: MAC_A });
const B = await fixtureMac({ n: 2, name: '아젠투지 2호', identity: MAC_B, sessions: 3 });
const C = await fixtureMac({ n: 3, name: '아젠투지 3호', identity: 'old' });
// The no-bridge context pairs three Macs of its own (a fresh pairing would replay the first context's deliveries).
const A2 = await fixtureMac({ n: 4, name: '아젠투지 4호', identity: MAC_A });
const B2 = await fixtureMac({ n: 5, name: '아젠투지 5호', identity: MAC_B });
const C2 = await fixtureMac({ n: 6, name: '아젠투지 6호', identity: 'old' });
const ALL = [A, B, C, A2, B2, C2];
const byHost = new Map(ALL.map(mac => [mac.ids.host, mac]));
const byPairing = new Map(ALL.map(mac => [mac.ids.pairing, mac]));
const [B0, B1, B2s] = B.state.sessions;

const browser = await ENGINE.launch();
const results = [];
const shot = async (page, file) => { if (shots) await page.screenshot({ path: `${shots}/push-${file}-${ENGINE.name()}-${WIDTH}x${HEIGHT}.png`, fullPage: false }); };
const connected = page => page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 25_000 });

async function newPhone({ bridge, direct, signedIn = !direct }) {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, serviceWorkers: 'block', locale: 'ko-KR', timezoneId: 'Asia/Seoul', hasTouch: true, isMobile: ENGINE === chromium });
  const page = await context.newPage();
  const errors = [], bodies = [];
  page.on('pageerror', e => { errors.push(e.message); if (process.env.PUSH_DEBUG) console.log('pageerror', e.stack); });
  if (bridge) {
    await page.exposeFunction('__pushLog', body => { bodies.push({ at: Date.now(), ...body }); });
    if (direct) await page.exposeFunction('__screenWorkroom', direct);
    await page.addInitScript(({screen}) => {
      const queue = [];
      try {
        const seed = sessionStorage.getItem('__pushSeed');
        if (seed) { sessionStorage.removeItem('__pushSeed'); queue.push(...JSON.parse(seed)); }
      } catch { /* no seed */ }
      let inFlight = null;
      window.webkit = { messageHandlers: { agentstozWorkroomPush: { postMessage: async body => {
        await window.__pushLog?.(body);
        if (body.operation === 'bind') return true;
        if (body.operation === 'ready') { const next = queue.shift() ?? null; inFlight = next?.id ?? null; return next; }
        if (body.operation === 'ack') { const taken = body.id === inFlight; if (taken) inFlight = null; return taken; }
        throw new Error('워크룸 알림 요청을 확인하세요.');
      } } } };
      if (screen) {
        window.agentstozBundledPortal = {
          portalOrigin: 'https://portal.test', supabaseUrl: 'https://fixture-offline.supabase.co',
          supabaseAnonKey: 'sb_publishable_offline_test_fixture_1234',
        };
        window.__agentstozScreenWorkroomV1 = true;
        window.webkit.messageHandlers.agentstozScreenWorkroom = { postMessage: body => window.__screenWorkroom(body) };
      }
      window.__deliver = env => { queue.push(env); window.dispatchEvent(new Event('agentstoz-workroom-push')); };
    }, {screen:!!direct});
  }
  if (signedIn) await page.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === PAGE) {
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
  return { context, page, errors, bodies };
}

// PUSH_TAP_ONLY=10 runs the cases whose label starts with that number (a quicker loop while working on one); default: all.
const ONLY = process.env.PUSH_TAP_ONLY || '';
const step = async (label, body) => {
  if (ONLY && !label.startsWith(ONLY + ' ')) return;
  const started = Date.now();
  try { await body(); results.push({ label, ok: true }); console.log(`PASS ${label} (${Date.now() - started} ms)`); }
  catch (error) { results.push({ label, ok: false }); console.log(`FAIL ${label}\n  ${String(error?.message ?? error).split('\n').join('\n  ')}`); throw error; }
};
const selectedHost = (page, host) => page.waitForFunction(h => document.querySelector(`[data-testid="remote-host-tab-${h}"]`)?.getAttribute('aria-pressed') === 'true', host, { timeout: 15_000 });
const openSession = (page, id) => page.waitForFunction(id => document.querySelector('[data-testid="workroom-session-view"]')?.getAttribute('data-session-id') === id, id, { timeout: 50_000 });
const noticeText = page => page.evaluate(() => document.querySelector('[data-testid="remote-notice"] span')?.textContent ?? '');
const waitNotice = (page, text, timeout = 50_000) => page.waitForFunction(t => document.querySelector('[data-testid="remote-notice"] span')?.textContent === t, text, { timeout });
const tabOf = page => page.evaluate(() => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab') ?? '');
const noOverflow = async page => {
  const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  assert.ok(wide <= WIDTH, `page ${wide}px on a ${WIDTH}px phone`);
};
const acksOf = (bodies, id) => bodies.filter(b => b.operation === 'ack' && b.id === id).length;
const leaveSessionView = async page => {
  if (await page.getByTestId('workroom-session-view').count()) {
    await page.getByTestId('workroom-session-view-back').click();
    await page.getByTestId('workroom-session-view').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  }
};

try {
  const { context, page, errors, bodies } = await newPhone({ bridge: true });

  await step('three Macs paired on one phone (bridge present, nothing queued), A selected', async () => {
    for (const mac of [C, B, A]) { await page.goto(mac.pairingUrl('?tab=workroom')); await connected(page); }
    await page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, 3, { timeout: 25_000 });
    await selectedHost(page, A.ids.host);
    errors.length = 0;
  });

  const cold = envelope(MAC_B, B0.id, 'turn-finished', '7');
  await step('1 push-cold: the seeded tap opens B\'s session with no further tap; bind a and b, never c; one ack', async () => {
    const before = bodies.length, cAsks = C.state.identityAsks;
    await page.evaluate(seed => sessionStorage.setItem('__pushSeed', JSON.stringify(seed)), [cold]);
    await page.reload();
    await openSession(page, B0.id);
    await selectedHost(page, B.ids.host);
    await page.waitForFunction(() => /아젠투지 2호 화면/.test(document.querySelector('[data-testid="workroom-session-view"]')?.textContent ?? ''), null, { timeout: 15_000 });
    const life = bodies.slice(before);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !(life.some(b => b.operation === 'bind' && b.mac === MAC_A) && life.some(b => b.operation === 'bind' && b.mac === MAC_B))) {
      await sleep(250); life.splice(0, life.length, ...bodies.slice(before));
    }
    const binds = life.filter(b => b.operation === 'bind').map(b => b.mac);
    assert.ok(binds.includes(MAC_A) && binds.includes(MAC_B), `binds: ${JSON.stringify(binds)}`);
    assert.ok(!binds.some(mac => mac !== MAC_A && mac !== MAC_B), `bound something else: ${JSON.stringify(binds)}`);
    for (const b of life.filter(x => x.operation === 'bind')) assert.deepEqual(Object.keys(b).sort(), ['at', 'mac', 'operation']);
    // case 6: the older Mac C is asked once in this page life, refuses, and no error is shown for it.
    await sleep(4_000);
    assert.equal(C.state.identityAsks - cAsks, 1, `C asked ${C.state.identityAsks - cAsks} times in one page life`);
    assert.equal(acksOf(bodies.slice(before), cold.id), 1);
    // The fixture Macs refuse 「ops.status」 (tests/remote-fleet-waiting.e2e.mjs shows that line too); nothing about C's refusal.
    const alerts = await page.getByTestId('remote-alert').allInnerTexts();
    for (const text of alerts) {
      assert.doesNotMatch(text, /모바일 작업 요청 형식|터미널 요청 형식|TERMINAL_REQUEST_INVALID|지원하지 않는 모바일 작업|알림 확인|아젠투지 3호/, `an error line about the older Mac: ${text}`);
      assert.match(text, /이 Mac에서는 할 수 없는 동작입니다/, `an unexpected error line: ${text}`);
    }
    assert.notEqual(await noticeText(page), NOTICES.noMac);
    assert.equal(B.state.inputs.length + A.state.inputs.length + C.state.inputs.length, 0, 'something was sent to a session');
    assert.deepEqual(errors, []);
    await noOverflow(page);
    await shot(page, 'cold');
  });

  await step('2 push-warm: drafts on B, then needs-answer for another running B session opens it and loses no draft', async () => {
    // The session composer's draft belongs to its session (AiTerminalPanel `draftState.owner`); the 「새 작업」 request is
    // what `keepDraft` keeps (src/aiTerminalEntry.ts). Both are written, neither may be lost or sent.
    const composer = page.locator('[data-testid="workroom-session-view"] textarea[aria-label="워크룸 입력"]');
    await composer.waitFor({ timeout: 15_000 });
    await composer.fill('아직 보내지 않은 요청');
    await leaveSessionView(page);
    await page.getByTestId('workroom-new-task').click();
    const request = page.locator('[data-testid="workroom-new-task-sheet"] textarea[aria-label="터미널에 전달할 작업"]');
    await request.waitFor({ timeout: 10_000 });
    await request.fill('새 작업 초안');
    await request.press('Escape');
    await page.getByTestId('workroom-new-task-draft').waitFor({ timeout: 5_000 });
    const warm = envelope(MAC_B, B1.id, 'needs-answer', '12');
    const before = bodies.length;
    await page.evaluate(env => {
      window.__answerFocus = false;
      document.addEventListener('focusin', event => {
        const target = event.target;
        if (target instanceof Element && target.matches('.ai-terminal-key, .workroom-phone-answer-choice') && target.closest('[data-testid="workroom-session-view"]')) window.__answerFocus = true;
      }, true);
      window.__deliver(env);
    }, warm);
    await openSession(page, B1.id);
    await page.waitForFunction(tail => (document.querySelector('[data-testid="workroom-session-view"]')?.textContent ?? '').includes(`아젠투지 2호 화면 ${tail}`), B1.id.slice(-2), { timeout: 15_000 });
    // 「답하기」: a question on a running session aims at its answer keys (the panel focuses one; a screen that arrives
    // later may redraw the keys, so the focus itself is recorded rather than required to stay).
    await page.waitForFunction(() => window.__answerFocus === true, null, { timeout: 10_000 });
    assert.equal(acksOf(bodies.slice(before), warm.id), 1);
    assert.equal(await page.getByTestId('workroom-new-task-draft').count() > 0 || await page.locator('textarea[aria-label="터미널에 전달할 작업"]').evaluateAll(els => els.some(el => el.value === '새 작업 초안')), true, 'the 「새 작업」 draft was lost');
    await shot(page, 'warm');
    // Back on B0 its own draft is still there.
    await page.locator('[data-testid="workroom-session-view"] select').first().selectOption(B0.id);
    await openSession(page, B0.id);
    const back = page.locator('[data-testid="workroom-session-view"] textarea[aria-label="워크룸 입력"]');
    await back.waitFor({ timeout: 10_000 });
    assert.equal(await back.inputValue(), '아직 보내지 않은 요청', 'the session draft was lost');
    assert.equal(A.state.inputs.length + B.state.inputs.length + C.state.inputs.length, 0, 'a draft was sent');
    assert.deepEqual(errors, []);
    await noOverflow(page);
    await back.fill('');
    await leaveSessionView(page);
    await page.getByTestId('workroom-new-task').click();
    await request.fill('');
    await request.press('Escape');
  });

  await step('3 other Mac: a tap for B while A is selected opens it on B; an unknown Mac says NO_MAC and changes nothing', async () => {
    await leaveSessionView(page);
    await page.locator(`[data-testid="remote-host-tab-${A.ids.host}"]`).click();
    await selectedHost(page, A.ids.host);
    const tap = envelope(MAC_B, B2s.id, 'turn-finished', '4');
    await page.evaluate(env => window.__deliver(env), tap);
    await selectedHost(page, B.ids.host);
    await openSession(page, B2s.id);
    const lists = A.state.lists + B.state.lists + C.state.lists;
    await page.evaluate(env => window.__deliver(env), envelope(MAC_E, B0.id, 'needs-answer'));
    await waitNotice(page, NOTICES.noMac, 10_000);
    await sleep(1_000);
    assert.equal(await page.getByTestId('workroom-session-view').getAttribute('data-session-id'), B2s.id, 'another session opened');
    await selectedHost(page, B.ids.host);
    assert.equal(A.state.lists + B.state.lists + C.state.lists, lists, 'a Mac was asked for its list for an unknown Mac');
    assert.deepEqual(errors, []);
    await noOverflow(page);
    await shot(page, 'no-mac');
  });

  await step('4 duplicate: the same envelope twice is acknowledged once; after moving away the repeat does not navigate back', async () => {
    await leaveSessionView(page);
    const twice = envelope(MAC_B, B0.id, 'turn-finished', '9');
    const before = bodies.length;
    await page.evaluate(env => { window.__deliver(env); window.__deliver(env); }, twice);
    await openSession(page, B0.id);
    await sleep(1_500);
    assert.equal(acksOf(bodies.slice(before), twice.id), 1, 'acknowledged more than once');
    assert.equal(bodies.slice(before).filter(b => b.operation === 'ready').length >= 2, true, 'the second delivery was not pulled');
    await leaveSessionView(page);
    await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
    await page.waitForFunction(() => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab') === 'home', null, { timeout: 5_000 });
    const lists = B.state.lists;
    await page.evaluate(env => window.__deliver(env), twice);
    await sleep(3_000);
    assert.equal(await tabOf(page), 'home', 'the repeat navigated back');
    assert.equal(await page.getByTestId('workroom-session-view').count(), 0, 'the repeat opened the session');
    assert.equal(B.state.lists, lists, 'the repeat listed sessions');
    assert.equal(acksOf(bodies.slice(before), twice.id), 1, 'the repeat was acknowledged');
    assert.deepEqual(errors, []);
    await noOverflow(page);
  });

  await step('5 ended session: a hash not in B\'s list shows B\'s overview with NOT_FOUND', async () => {
    await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
    await page.locator(`[data-testid="remote-host-tab-${A.ids.host}"]`).click();
    await selectedHost(page, A.ids.host);
    const ended = envelope(MAC_B, uuid('9', '000000000099'), 'exited', '2');
    await page.evaluate(env => window.__deliver(env), ended);
    await waitNotice(page, NOTICES.notFound, 50_000);
    await selectedHost(page, B.ids.host);
    // The notice is set after the switch (selectHost clears it) and stays.
    await sleep(1_000);
    assert.equal(await noticeText(page), NOTICES.notFound);
    assert.equal(await tabOf(page), 'workroom');
    assert.equal(await page.getByTestId('workroom-session-view').count(), 0, 'a session opened for an ended session');
    assert.deepEqual(errors, []);
    await noOverflow(page);
    await shot(page, 'not-found');
  });

  await step('8 return: a waiting tap wins over 「앱을 열면 보던 세션으로」 — its session opens, the remembered one never shows', async () => {
    // Review 2026-12-07: the setting's check ran at the first selected Mac, after the tap was taken but before it set an entry,
    // and moved the page to 워크룸, where the w11 restore opened the remembered session first.
    const before = bodies.length;
    const tap = envelope(MAC_B, B2s.id, 'turn-finished', '9');
    await page.evaluate(([record, id, seed]) => {
      localStorage.setItem('agentstoz:return-last-session:v1', '1');
      localStorage.setItem(record, JSON.stringify({ id, at: Date.now() }));
      sessionStorage.setItem('__pushSeed', JSON.stringify(seed));
    }, [`agentstoz:workroom-open-session:v1:${B.ids.host}`, B1.id, [tap]]);
    await page.addInitScript(() => {
      window.__viewed = [];
      new MutationObserver(() => {
        const id = document.querySelector('[data-testid="workroom-session-view"]')?.getAttribute('data-session-id');
        if (id && window.__viewed.at(-1) !== id) window.__viewed.push(id);
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-session-id'] });
    });
    B.state.identityDelay = 3_000;
    errors.length = 0;
    try {
      // A cold open: a new document whose history entry names no tab, so the setting would apply.
      await page.goto(`${PAGE}/remote/?open=push-return`);
      await openSession(page, B2s.id);
    } finally { B.state.identityDelay = 0; }
    await sleep(2_500);
    assert.deepEqual(await page.evaluate(() => window.__viewed), [B2s.id], 'another session showed before or after the tapped one');
    assert.equal(await tabOf(page), 'workroom');
    assert.equal(acksOf(bodies.slice(before), tap.id), 1);
    assert.equal(B.state.inputs.length + A.state.inputs.length + C.state.inputs.length, 0, 'something was sent to a session');
    // WebKit reports relay fetches a navigation cut off as page errors ("… due to access control checks"): this step's own load.
    assert.deepEqual(errors.filter(message => !/due to access control checks/.test(message)), []);
    await noOverflow(page);
    await page.evaluate(() => localStorage.removeItem('agentstoz:return-last-session:v1'));
  });
  await context.close();

  await step('7 no bridge: no push.identity to any Mac, no page error', async () => {
    const phone = await newPhone({ bridge: false });
    const asks = () => ALL.reduce((sum, mac) => sum + mac.state.identityAsks, 0);
    const start = asks();
    for (const mac of [C2, B2, A2]) { await phone.page.goto(mac.pairingUrl('?tab=workroom')); await connected(phone.page); }
    await phone.page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, 3, { timeout: 25_000 });
    await phone.page.reload();
    await connected(phone.page);
    await sleep(8_000);
    assert.equal(asks() - start, 0, 'push.identity was sent without the bridge');
    assert.equal(await phone.page.evaluate(() => typeof window.webkit), 'undefined');
    assert.deepEqual(phone.errors, []);
    await noOverflow(phone.page);
    await phone.context.close();
  });

  await step('9 signed-out Screen taps: cold connect and reauthenticate, opening only the requested sessions', async () => {
    const mac = await fixtureMac({ n: 7, name: '화면 등록 시험 Mac', identity: MAC_E, sessions: 2, hostId: await screenWorkroomHostId(MAC_E) });
    const {ids, rpc, state, hostPublicKey} = mac;
    const calls = [];
    let connectionId = 'fixtureConnection1';
    let reauthRequired = false;
    let approvedController;
    const policy = {readOnly:false,idleMs:60_000,absoluteMs:600_000};
    const bridge = async request => {
      calls.push(request);
      if (request.op === 'list') return {v:1,ok:true,macs:[
        {macFp:MAC_A,name:'다른 등록 Mac',discovery:'workroom'},
        {macFp:MAC_E,name:mac.name,discovery:'workroom'},
      ]};
      if (request.op === 'open') {
        assert.equal(request.macFp,MAC_E);
        if (request.mode === 'rebind') {
          assert.equal(request.sessionId,ids.session);
          assert.equal(request.controllerKey,approvedController);
          connectionId = 'fixtureConnection2';
          reauthRequired = false;
          return {v:1,ok:true,connectionId,mode:'rebind',sessionId:ids.session,policy,pairing:null};
        }
        assert.equal(request.mode,'new');
        approvedController = request.controllerKey;
        return {v:1,ok:true,connectionId,mode:'new',sessionId:null,policy,pairing:{
          hostId:ids.host,pairingId:ids.pairing,pairingSecret:Buffer.alloc(32,7).toString('base64url'),hostPublicKey,
          expiresAt:new Date(Date.now()+60_000).toISOString(),
        }};
      }
      if (request.op === 'close') return {v:1,ok:true};
      assert.equal(request.connectionId,connectionId);
      if (reauthRequired) return {v:1,ok:false,error:{code:SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth}};
      return screenRpc(mac, request);
    };
    const phone = await newPhone({bridge:true,direct:bridge});
    try {
      await phone.page.goto(PAGE+'/remote/');
      await phone.page.waitForFunction(()=>typeof window.__deliver==='function');
      const tapped = envelope(MAC_E, state.sessions[1].id, 'needs-answer');
      await phone.page.evaluate(value=>window.__deliver(value),tapped);
      await openSession(phone.page,state.sessions[1].id);
      const nextTap = envelope(MAC_E,state.sessions[0].id,'needs-answer');
      reauthRequired = true;
      await phone.page.evaluate(value=>window.__deliver(value),nextTap);
      await openSession(phone.page,state.sessions[0].id);
      assert.deepEqual(calls.filter(call=>call.op==='open').map(call=>[call.macFp,call.mode]),[[MAC_E,'new'],[MAC_E,'rebind']]);
      assert.ok(state.identityAsks>=1);
      assert.deepEqual(state.inputs,[]);
      assert.equal(acksOf(phone.bodies,tapped.id),1);
      assert.equal(acksOf(phone.bodies,nextTap.id),1);
      assert.deepEqual(phone.errors,[]);
      await noOverflow(phone.page);
    } finally { await phone.context.close(); }
  });

  // 10 locked — a Screen-registered Workroom locked while the app was away, in the state the dead buttons were seen in
  //   (iPhone 13, build 4194): the lock landed on a request the page was sending, eleven minutes passed, and the controller
  //   left 「연결됨」 for its error state while the bridge refuses every call. Home, 워크룸 and 현황 say the lock in the lock's
  //   words and no connection error; 「+ 새 작업」, 「지난 대화」 and 「워크룸 예약 관리」 each show the authenticate card (as
  //   「워크룸 설정」 does) instead of doing nothing, and after the person authenticates what they tapped is there without
  //   another search. A cancelled Face ID keeps the lock, and nothing reaches the Mac until the bridge opens.
  await step('10 locked Screen Workroom: 새 작업·지난 대화·예약 관리 ask to authenticate; the lock is never worded as a connection error', async () => {
    const LOCK = '잠겨 있음', FACE_ID = '생체 인증으로 이어 열기';
    const CONNECTION_FAULT = /연결 오류|연결하지 못했습니다|연결이 끊겼습니다|Mac 연결 끊김|응답 없음/;
    // One phone with one Screen-registered Mac, its Workroom opened by a tapped notice (as case 9) and left on the session list.
    const lockedPhone = async ({ n, fp, name }) => {
      const mac = await fixtureMac({ n, name, identity: fp, hostId: await screenWorkroomHostId(fp),
        features: ['workspace-v1', 'workroom-history-v1'], automation: true });
      const {ids, state, hostPublicKey} = mac;
      const policy = {readOnly:false,idleMs:3_600_000,absoluteMs:43_200_000};
      const native = { connection: 0, locked: false, faceId: 'ok', refused: 0, opens: [], approved: undefined };
      const id = () => `lockFixtureConnection${n}x${native.connection}`;
      const bridge = async request => {
        if (request.op === 'list') return {v:1,ok:true,macs:[{macFp:fp,name:mac.name,discovery:'workroom'}]};
        if (request.op === 'open') {
          native.opens.push(request.mode);
          if (native.faceId === 'cancel') return {v:1,ok:false,reason:'face-id-cancelled'};
          native.connection += 1; native.locked = false;
          if (request.mode === 'rebind') {
            assert.equal(request.sessionId,ids.session);
            assert.equal(request.controllerKey,native.approved);
            return {v:1,ok:true,connectionId:id(),mode:'rebind',sessionId:ids.session,policy,pairing:null};
          }
          native.approved = request.controllerKey;
          return {v:1,ok:true,connectionId:id(),mode:'new',sessionId:null,policy,pairing:{
            hostId:ids.host,pairingId:ids.pairing,pairingSecret:Buffer.alloc(32,n).toString('base64url'),hostPublicKey,
            expiresAt:new Date(Date.now()+60_000).toISOString(),
          }};
        }
        if (request.op === 'close') return {v:1,ok:true};
        // The lock lands on a request the page was sending (`arming` → `sends`): that envelope stays in the page's outbox, and
        // until the next poll's status call native still answers what was already allowed (`sends`); then everything is refused.
        if (native.locked === 'arming' && request.method === 'send') native.locked = 'sends';
        const refuse = native.locked === true || (native.locked === 'sends' && request.method !== 'status') || request.connectionId !== id();
        if (refuse) { native.refused += 1; return {v:1,ok:false,error:{code:SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth}}; }
        return screenRpc(mac, request);
      };
      const phone = await newPhone({bridge:true,direct:bridge,signedIn:true});
      const page = phone.page;
      // The page's clock is moved forward below (an app left in the background); until then it runs as usual.
      await page.clock.install({ time: new Date() });
      const goTab = async tab => {
        await page.locator(`nav.workspace-navigation [data-workspace-tab="${tab}"]`).click();
        await page.waitForFunction(t => document.querySelector('nav.workspace-navigation [aria-current="page"]')?.getAttribute('data-workspace-tab') === t, tab, { timeout: 10_000 });
      };
      // `features`: what the Mac can do is known (「지난 대화」 and 현황's tabs are drawn from it; after a reopen the page asks again).
      const idleLocked = async ({ features = true } = {}) => {
        if (await tabOf(page) !== 'workroom') await goTab('workroom');
        if (features) await page.getByTestId('remote-workroom-past-chip').waitFor({ timeout: 30_000 });
        await sleep(1_500);
        native.locked = 'arming'; native.faceId = 'cancel';
        for (let waited = 0; native.locked === 'arming' && waited < 15_000; waited += 100) await sleep(100);
        assert.equal(native.locked, 'sends', 'no request was in flight when the lock landed');
        await sleep(1_500);
        pageAhead += 11 * 60_000;
        await page.clock.fastForward(11 * 60_000);
        await sleep(3_000);
        native.locked = true;
        await page.waitForFunction(text => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === text, `${LOCK} · 이어 열기`, { timeout: 25_000 });
        await page.getByTestId('remote-screen-workroom-reauth').waitFor({ timeout: 15_000 });
      };
      const authenticateOn = async card => {
        native.faceId = 'ok';
        await card.getByRole('button', { name: FACE_ID }).click();
      };
      await page.goto(PAGE+'/remote/');
      await page.waitForFunction(()=>typeof window.__deliver==='function');
      await page.evaluate(value=>window.__deliver(value),envelope(fp, state.sessions[0].id, 'needs-answer'));
      await openSession(page,state.sessions[0].id);
      await leaveSessionView(page);
      await page.getByTestId('workroom-new-task').waitFor({ timeout: 10_000 });
      return { phone, page, mac, ids, state, native, goTab, idleLocked, authenticateOn };
    };

    const first = await lockedPhone({ n: 8, fp: MAC_F, name: '잠금 시험 Mac' });
    try {
      const { page, ids, state, native, goTab, idleLocked, authenticateOn } = first;
      // ── Home, locked ──────────────────────────────────────────────────────────────────────────────────────────────
      await idleLocked();
      await goTab('home');
      await page.getByTestId('remote-home-status').waitFor({ timeout: 15_000 });
      await sleep(1_500);
      await shot(page, 'locked-home');
      // One wording for the lock (iPhone 13, build 4194: 「…에 연결하지 못했습니다」, 「연결이 끊겼습니다」, 「Mac 연결 끊김」 and an
      // orange 「… 연결 오류」 for the same lock). Whatever Home shows says the lock and no connection fault.
      assert.match(await page.getByTestId('remote-home-status').innerText(), new RegExp(`${LOCK} · 워크룸을 열면`));
      assert.doesNotMatch(await page.locator('body').innerText(), CONNECTION_FAULT);
      if (await page.getByTestId('remote-agents-stale').count()) assert.match(await page.getByTestId('remote-agents-stale').innerText(), new RegExp(`^${LOCK} · `));

      // ── 워크룸, locked: the tab tap asks Face ID once by itself (screenWorkroomOpensOnTabTap); cancelled, the card stays ──
      const asked = native.opens.length;
      await goTab('workroom');
      const inline = page.getByTestId('remote-screen-workroom-reauth');
      await inline.waitFor({ timeout: 15_000 });
      for (let waited = 0; native.opens.length === asked && waited < 10_000; waited += 100) await sleep(100);
      assert.equal(native.opens.length, asked + 1, 'the 워크룸 tab tap asks Face ID once');
      await inline.getByRole('button', { name: FACE_ID }).and(page.locator(':enabled')).waitFor({ timeout: 10_000 });
      await shot(page, 'locked-workroom');
      assert.equal(await page.getByTestId('remote-connection-state').innerText(), `${LOCK} · 이어 열기`);
      assert.doesNotMatch(await page.locator('body').innerText(), CONNECTION_FAULT);

      // ── 「지난 대화」, locked: the card comes into view and says what waits; authenticated, 대화 기록 opens by itself ───
      const listsBefore = state.lists;
      await page.getByTestId('remote-workroom-past-chip').click();
      const wanted = page.getByTestId('remote-screen-workroom-reauth-wanted');
      await wanted.waitFor({ timeout: 5_000 });
      await sleep(700);
      await shot(page, 'locked-past-conversations');
      assert.match(await wanted.innerText(), /지난 대화/);
      assert.ok(await inline.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= window.innerHeight; }), 'the authenticate card is on screen after the tap');
      assert.equal(state.lists, listsBefore, 'a locked Workroom reached the Mac');
      await authenticateOn(inline);
      await page.waitForFunction(() => document.querySelector('[data-testid="remote-workroom-history"]')?.open === true, null, { timeout: 30_000 });
      await sleep(700);
      await shot(page, 'unlocked-past-conversations');
      assert.equal(await page.getByTestId('remote-screen-workroom-reauth').count(), 0);

      // ── 「+ 새 작업」, locked again: its sheet opens with the authenticate card; a cancelled Face ID keeps both ─────────
      await idleLocked({ features: false });
      const inputsBefore = state.inputs.length, listsLocked = state.lists;
      await page.getByTestId('workroom-new-task').click();
      const sheet = page.getByTestId('workroom-new-task-sheet');
      await sheet.waitFor({ timeout: 5_000 });
      const sheetCard = sheet.getByTestId('remote-screen-workroom-reauth-session');
      await sheetCard.waitFor({ timeout: 5_000 });
      await sleep(500);
      await shot(page, 'locked-new-task');
      assert.ok(await sheetCard.evaluate(node => node.contains(document.activeElement)), 'the authenticate button has the focus, not the request box');
      await sheetCard.getByRole('button', { name: FACE_ID }).click();
      await sheetCard.getByTestId('remote-screen-workroom-reauth-notice').waitFor({ timeout: 10_000 });
      assert.equal(await sheet.count(), 1);
      assert.equal(state.lists, listsLocked, 'a locked Workroom reached the Mac');
      // Authenticated: the sheet the person opened is still there, now without the card — no second 「+ 새 작업」.
      await authenticateOn(sheetCard);
      await sheet.getByTestId('remote-screen-workroom-reauth-session').waitFor({ state: 'detached', timeout: 20_000 });
      await connected(page);
      await sheet.getByTestId('workroom-new-task-request').waitFor({ timeout: 15_000 });
      await shot(page, 'unlocked-new-task');
      assert.equal(state.inputs.length, inputsBefore);
      await sheet.getByTestId('workroom-new-task-close').click();
      await sheet.waitFor({ state: 'detached', timeout: 5_000 });

      assert.ok(native.refused > 0, 'the fixture never refused a call');
      assert.deepEqual(state.inputs, []);
      assert.deepEqual(first.phone.errors, []);
      await noOverflow(page);
    } finally { await first.phone.context.close(); }

    // ── 「워크룸 예약 관리」 on another phone and Mac, locked: enabled, shows the card in place; authenticated, the manager ──
    const second = await lockedPhone({ n: 9, fp: MAC_D, name: '예약 시험 Mac' });
    try {
      const { page, state, native, goTab, idleLocked, authenticateOn } = second;
      await idleLocked();
      await goTab('usage');
      await page.getByTestId('remote-status-automation').click();
      const manage = page.getByTestId('mobile-schedule-open');
      await manage.waitFor({ timeout: 15_000 });
      await sleep(800);
      await shot(page, 'locked-automation');
      assert.doesNotMatch(await page.locator('body').innerText(), CONNECTION_FAULT);
      assert.equal(await manage.isEnabled(), true, '「워크룸 예약 관리」 is dead while locked');
      const listsLocked = state.lists;
      await manage.click();
      const scheduleCard = page.getByTestId('remote-screen-workroom-reauth-schedule');
      await scheduleCard.waitFor({ timeout: 5_000 });
      await scheduleCard.scrollIntoViewIfNeeded();
      await shot(page, 'locked-schedule');
      assert.match(await scheduleCard.innerText(), /예약/);
      assert.equal(await page.getByTestId('mobile-schedule-manager').count(), 0, 'the schedule manager opened while locked');
      assert.equal(state.lists, listsLocked, 'a locked Workroom reached the Mac');
      await authenticateOn(scheduleCard);
      await page.getByTestId('mobile-schedule-manager').waitFor({ timeout: 30_000 });
      await scheduleCard.waitFor({ state: 'detached', timeout: 10_000 });
      await page.getByTestId('mobile-schedule-manager').scrollIntoViewIfNeeded();
      await shot(page, 'unlocked-schedule');
      assert.equal(await tabOf(page), 'usage');
      assert.ok(native.refused > 0, 'the fixture never refused a call');
      assert.deepEqual(state.inputs, []);
      assert.deepEqual(second.phone.errors, []);
      await noOverflow(page);
    } finally { await second.phone.context.close(); }
  });
} catch {
  // Reported by `step`.
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok).length;
const steps = ONLY ? Math.max(1, results.length) : 10;
console.log(JSON.stringify({ engine: ENGINE.name(), size: `${WIDTH}x${HEIGHT}`, passed: results.length - failed, failed, steps }));
if (failed || results.length !== steps) process.exit(1);
