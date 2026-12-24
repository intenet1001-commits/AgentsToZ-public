// wr-hosts (2026-12-01, src/remoteHostLink.ts): each paired Mac's device glyph and an honest link on the phone portal —
// Home's 「연결한 Mac」 rows, the Workroom tab's Mac tabs and the cross-Mac waiting card. Three real E2EE fake Macs behind one
// fake relay (the tests/remote-fleet-waiting.e2e.mjs fixture, plus a reply delay and a last-seen age per Mac):
//   A 「아젠투지 MacBook Pro」 — selected; answers at once (fast);
//   B 「사무실 iMac」 — after pairing its relay holds each answer 4 s (a fair link); one session needs an answer;
//   C 「Mac mini」 — stops stamping the relay after pairing (12 min ago): offline.
// Checks (MODE=ui, the default):
//   - Home rows (folded: name and one word; under 「자세히」 since uxp-pb): glyphs laptop / desktop / compact; A 「왕복 …」 fast, B 「왕복 4…초」 fair (measured, not guessed), C 「오프라인」
//     with 「마지막 신호 12분 전」 and no round trip;
//   - the cross-Mac waiting card names B with its glyph and the same link chip;
//   - Workroom tab: A and B tabs carry their round trip, C's says 「오프라인 · 응답 없음」 with no round trip; tabs ≥ 44px;
//   - nothing wider than the phone, no page errors; screenshots per step.
// The read count (both modes): RPCs per Mac by name on Home after pairing, for COUNT_WINDOW_MS (default 35 s; the numbers in
// docs/claude/remote-control.md were taken with COUNT_WINDOW_MS=60000). Run it with MODE=count against a build of the base
// branch and against this build, same window: the measurement must add no relay call (docs/claude/remote-relay.md budget).
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no network, no 3001, no live Supabase.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// MODE=lazy-panels checks cold-load, failed stylesheet recovery and a delayed Workroom import across two paired Macs.
// Run:   [MODE=count|lazy-panels] bun tests/remote-host-link.e2e.mjs <dir> [chromium|webkit] [screenshotDir] [390x844]
import { chromium, webkit } from 'playwright';
import { checkDeferredPhoneWorkroom, trackLazyPhoneRelay } from './fixtures/deferred-phone-workroom.mjs';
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
const MODE = ['count', 'lazy-panels'].includes(process.env.MODE) ? process.env.MODE : 'ui';
const WINDOW_MS = Number(process.env.COUNT_WINDOW_MS || 35_000);
if (shots) mkdirSync(shots, { recursive: true });
const SUPABASE = 'fixture-offline.supabase.co';
// The lazy-panel case cancels assets and intentionally reloads the document. Use one intercepted origin
// so WebKit navigation cancellation cannot introduce a synthetic relay preflight failure. The normal
// link and read-count modes still exercise a cross-origin relay.
const PAGE = MODE === 'lazy-panels' ? `https://${SUPABASE}` : 'https://portal.test';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const DAY = 86_400_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uuid = (digit, tail) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${tail}`;
const cid = (c, n) => c.repeat(42) + String(n);

async function fixtureMac({ n, name, activity = null, sessionStates = [] }) {
  const ids = { host: uuid('1', `00000000000${n}`), pairing: uuid('2', `00000000000${n}`), session: uuid('3', `00000000000${n}`), controller: uuid('4', `00000000000${n}`) };
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const projects = [{ controlId: cid('P', n), name: `${name} 블로그`, kind: 'main', status: 'stopped', port: 4300 + n, actions: ['start', 'folder.open'] }];
  const agents = ['claude', 'codex', 'agy', 'hermes'];
  const sessions = sessionStates.map((_, i) => ({ id: uuid('5', `0000000000${n}${i}`), targetId: projects[0].controlId, agent: agents[i % agents.length], state: 'running',
    createdAt: new Date(Date.now() - (i + 1) * 60_000).toISOString(), exitCode: null, cols: 80, rows: 24 }));
  const since = Date.now() - 30_000;
  const state = { hostSend: null, hostReceive: null, hostSequence: 0, deliveries: [], accepted: new Set(), resizes: 0, inputs: [],
    ops: [], terminalMutations: [], activityAt: [], sessions, lastSeenAgo: 0, replyDelayMs: 0, rpcCounts: {},
    activity: sessionStates.map((s, i) => ({ sessionId: sessions[i].id, state: s, since: since + i, exact: true })) };
  const reply = async message => {
    state.hostSequence += 1;
    const seq = state.hostSequence;
    state.deliveries.push({ visibleAt: Date.now() + state.replyDelayMs, relaySequence: seq, envelope: await encryptRemoteControlRelayEnvelope({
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
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return send({ ...base, ok: true, supportedFeatures: ['workspace-v1'] });
      if (message.action === 'projects.list') return send({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return send({ ...base, ok: true, workspaceRoots: [] });
      return send({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request;
      const op = req.operation === 'list' && req.capabilities ? 'list+capabilities' : req.operation;
      state.ops.push(op);
      if (op === 'start' || op === 'input' || (op === 'submission' && !['status', 'recent'].includes(req.submission?.phase))) {
        state.terminalMutations.push(op === 'submission' ? 'submission.' + req.submission?.phase : op);
      }
      const ok = body => send({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => send({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      if (req.operation === 'list') return ok(req.capabilities ? { sessions: state.sessions, features: ['terminal-submission-v1', ...(activity ? ['terminal-activity-v1'] : [])] } : { sessions: state.sessions });
      if (req.operation === 'activity' && activity && req.waitMs === 0 && !('after' in req)) { state.activityAt.push(Date.now()); return ok({ activity: state.activity }); }
      if (req.operation === 'read') {
        const session = state.sessions.find(s => s.id === req.sessionId) ?? state.sessions[0];
        return ok({ session, chunks: (req.after ?? 0) < 1 ? [{ seq: 1, text: `${name} 화면\r\n> 계속할까요? 1. 예  2. 아니요\r\n` }] : [], nextCursor: 1, truncated: false, hasMore: false });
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
      revoked_at: null, host_last_seen_at: new Date(Date.now() - state.lastSeenAgo).toISOString() }],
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
      .filter(d => d.relaySequence > Number(args.p_after_relay_seq) && d.visibleAt <= Date.now())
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

const A = await fixtureMac({ n: 1, name: '아젠투지 MacBook Pro', activity: true, sessionStates: ['idle'] });
const B = await fixtureMac({ n: 2, name: '사무실 iMac', activity: true, sessionStates: ['needs-answer', 'working'] });
const C = await fixtureMac({ n: 3, name: 'Mac mini', activity: true, sessionStates: ['idle'] });
const MACS = MODE === 'lazy-panels' ? [A, B] : [A, B, C];
const byHost = new Map(MACS.map(mac => [mac.ids.host, mac]));
const byPairing = new Map(MACS.map(mac => [mac.ids.pairing, mac]));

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
  if (MODE === 'lazy-panels') await page.addInitScript(trackLazyPhoneRelay, PAGE);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    const relayPath = url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/auth/v1/');
    if (url.origin === PAGE && !(MODE === 'lazy-panels' && relayPath)) {
      const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      if (!path.startsWith(root + '/')) return route.abort();
      const file = Bun.file(path);
      return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname === SUPABASE) {
      // The normal link and read-count modes send relay requests across origins.
      const headers = {
        'access-control-allow-origin': PAGE,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] || 'apikey, authorization, content-type, x-client-info',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const name = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      const args = route.request().postDataJSON() ?? {};
      if (name === 'portmgr_is_member') return route.fulfill({ headers, json: true });
      const mac = byHost.get(args.p_host_id) ?? byPairing.get(args.p_pairing_id);
      if (name && mac) mac.state.rpcCounts[name] = (mac.state.rpcCounts[name] ?? 0) + 1;
      if (name && mac?.rpc[name]) return route.fulfill({ headers, json: await mac.rpc[name](args) });
      if (url.pathname === '/auth/v1/user') return route.fulfill({ headers, json: { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } });
      return route.fulfill({ headers, json: [] });
    }
    return route.abort();
  });

  const step = async (label, run) => {
    const started = Date.now();
    try { await run(); results.push({ label, ok: true }); console.log(`PASS ${label} (${Date.now() - started} ms)`); }
    catch (error) { results.push({ label, ok: false }); console.log(`FAIL ${label}\n  ${String(error?.message ?? error).split('\n').join('\n  ')}`); throw error; }
  };
  const home = () => page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
  const row = mac => page.locator(`[data-testid="remote-fleet-row"][data-host="${mac.ids.host}"]`);

  await step(MODE === 'lazy-panels' ? 'two Macs paired on one phone, A selected' : 'three Macs paired on one phone, A selected; C then stops stamping the relay', async () => {
    for (const mac of [...MACS].reverse()) {
      if (MODE === 'lazy-panels' && page.url() !== 'about:blank') await page.evaluate(() => window.__fixtureDrainLazyPhoneRelay());
      await page.goto(mac.pairingUrl('?tab=workroom'));
      await connected(page);
    }
    await page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, MACS.length, { timeout: 25_000 });
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', A.ids.host, { timeout: 10_000 });
    // After pairing (a page reload per QR): B's relay starts holding each answer 4 s, C stops stamping the relay.
    if (MODE !== 'lazy-panels') {
      B.state.replyDelayMs = 4_000;
      C.state.lastSeenAgo = 12 * 60_000;
    }
    await home();
    errors.length = 0;
  });

  if (MODE === 'lazy-panels') await checkDeferredPhoneWorkroom({ page, context, root, origin: PAGE, A, B, step, errors });
  else await step(`read count: RPCs per Mac by name over ${WINDOW_MS / 1000} s on Home`, async () => {
    const start = Object.fromEntries(MACS.map(mac => [mac.name, { ...mac.state.rpcCounts }]));
    const opsStart = Object.fromEntries(MACS.map(mac => [mac.name, mac.state.ops.length]));
    await sleep(WINDOW_MS);
    const counts = Object.fromEntries(MACS.map(mac => {
      const rpc = {};
      for (const [name, value] of Object.entries(mac.state.rpcCounts)) {
        const d = value - (start[mac.name][name] ?? 0);
        if (d) rpc[name.replace('portmgr_remote_control_', '')] = d;
      }
      const ops = {};
      for (const op of mac.state.ops.slice(opsStart[mac.name])) ops[op] = (ops[op] ?? 0) + 1;
      return [mac.name, { rpc, terminalOps: ops }];
    }));
    console.log('COUNTS ' + JSON.stringify(counts));
  });

  if (MODE === 'ui') {
    await step('Home rows: glyphs, measured round trips, offline said as offline', async () => {
      // Folded, a Mac row is its name and one word (uxp-pb, 2026-12-01): the round trip and relay line open under 「자세히」.
      assert.equal(await page.locator('[data-testid="remote-fleet-row"] [data-testid="remote-fleet-link"]').count(), 0, 'the link line shows on a folded card');
      assert.equal(await page.locator('[data-testid="remote-fleet-row"] [data-testid="remote-fleet-heard"]').count(), 0, 'the heard line shows on a folded card');
      assert.match(await row(A).getByTestId('remote-fleet-state').innerText(), /^(연결됨|느림)$/);
      await page.getByTestId('remote-fleet-toggle').click();
      const quality = (host, want) => page.waitForFunction(([h, q]) => document.querySelector(`[data-testid="remote-fleet-row"][data-host="${h}"] [data-testid="remote-fleet-link-chip"]`)?.getAttribute('data-quality') === q, [host, want], { timeout: 40_000 });
      await quality(B.ids.host, 'fair');
      await quality(A.ids.host, 'good');
      assert.equal(await row(A).getByTestId('remote-host-glyph').getAttribute('data-glyph'), 'laptop');
      assert.equal(await row(B).getByTestId('remote-host-glyph').getAttribute('data-glyph'), 'desktop');
      assert.equal(await row(C).getByTestId('remote-host-glyph').getAttribute('data-glyph'), 'compact');
      const aChip = row(A).getByTestId('remote-fleet-link-chip'), bChip = row(B).getByTestId('remote-fleet-link-chip'), cChip = row(C).getByTestId('remote-fleet-link-chip');
      assert.match((await aChip.innerText()).trim(), /^왕복 (\d+ms|\d\.\d초)$/);
      const aMs = Number(await aChip.getAttribute('data-mac-ms')), bMs = Number(await bChip.getAttribute('data-mac-ms'));
      assert.ok(aMs > 0 && aMs <= 2_500, `A measured ${aMs} ms`);
      // B's answers are held 4 s by its relay; what is shown is that wait, measured — never under it.
      assert.ok(bMs >= 4_000 && bMs <= 6_000, `B measured ${bMs} ms`);
      assert.match((await bChip.innerText()).trim(), /^왕복 [45]\.\d초$/);
      assert.match(await row(B).getByTestId('remote-fleet-link').innerText(), /인터넷 중계 · 왕복 [45]\.\d초\(보통, .+ 측정\) · 중계 \d+ms · 마지막 신호/);
      assert.equal(await cChip.getAttribute('data-quality'), 'offline');
      assert.equal((await cChip.innerText()).trim(), '오프라인');
      assert.equal(await cChip.getAttribute('data-mac-ms'), null, 'no round trip for an offline Mac');
      assert.match(await row(C).getByTestId('remote-fleet-link').innerText(), /오프라인 · 마지막 신호 12분 전/);
      await row(A).scrollIntoViewIfNeeded();
      await shot(page, 'host-link-home');
    });

    await step('the cross-Mac waiting card names B with its glyph and link', async () => {
      const mac = page.locator(`[data-testid="remote-fleet-waiting-home"] [data-testid="remote-fleet-waiting-mac"][data-host="${B.ids.host}"]`);
      await mac.waitFor({ state: 'attached', timeout: 45_000 }).catch(async error => {
        const card = await page.getByTestId('remote-fleet-waiting-home').innerText().catch(() => '(no card)');
        throw new Error(`${error.message}\ncard: ${card}\nB ops: ${JSON.stringify(B.state.ops)}`);
      });
      assert.equal(await mac.getByTestId('remote-host-glyph').getAttribute('data-glyph'), 'desktop');
      assert.equal(await mac.getByTestId('remote-fleet-waiting-link').getAttribute('data-quality'), 'fair');
      assert.match(await page.getByTestId('remote-fleet-waiting-home').getByTestId('remote-fleet-waiting-row').first().innerText(), /응답 필요 · 사무실 iMac/);
      await page.getByTestId('remote-fleet-waiting-home').scrollIntoViewIfNeeded();
      await shot(page, 'host-link-waiting');
    });

    await step('Workroom tab: A and B tabs carry their round trip; C says offline with none', async () => {
      await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
      const tab = mac => page.getByTestId(`remote-host-tab-${mac.ids.host}`);
      await tab(B).getByTestId('remote-host-tab-link').waitFor({ timeout: 10_000 });
      assert.equal(await tab(A).getByTestId('remote-host-tab-link').getAttribute('data-quality'), 'good');
      assert.equal(await tab(B).getByTestId('remote-host-tab-link').getAttribute('data-quality'), 'fair');
      assert.equal(await tab(C).getByTestId('remote-host-tab-link').count(), 0);
      assert.equal((await tab(C).getByTestId('remote-host-tab-mac-silent').innerText()).trim(), '오프라인 · 응답 없음');
      assert.equal(await tab(A).getByTestId('remote-host-glyph').getAttribute('data-glyph'), 'laptop');
      // The tab keeps only the figure so the name keeps its room; the chip's title says the whole line.
      assert.match((await tab(B).getByTestId('remote-host-tab-link').innerText()).trim(), /^[45]\.\d초$/);
      assert.match(await tab(B).getByTestId('remote-host-tab-link').getAttribute('title'), /^인터넷 중계 · 왕복/);
      const heights = await page.evaluate(() => [...document.querySelectorAll('.remote-host-tab-select')].map(el => el.getBoundingClientRect().height));
      for (const h of heights) assert.ok(h >= 44, `a Mac tab ${h}px tall`);
      await page.evaluate(() => { window.scrollTo(0, 0); const tabs = document.querySelector('[data-testid="remote-host-tabs"]'); if (tabs) tabs.scrollLeft = 0; });
      await shot(page, 'host-link-workroom');
    });

    await step('nothing wider than the phone; no page errors', async () => {
      for (const tab of ['workroom', 'home']) {
        await page.locator(`nav.workspace-navigation [data-workspace-tab="${tab}"]`).click();
        await sleep(300);
        const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
        assert.ok(wide <= WIDTH, `${tab}: page ${wide}px on a ${WIDTH}px phone`);
      }
      assert.deepEqual(errors, []);
    });
  }
  await context.close();
} catch {
  // Reported by `step`.
} finally {
  await browser.close();
}
const expected = MODE === 'ui' ? 6 : MODE === 'lazy-panels' ? 3 : 2;
const failed = results.filter(r => !r.ok).length;
console.log(JSON.stringify({ engine: ENGINE.name(), size: `${WIDTH}x${HEIGHT}`, mode: MODE, passed: results.length - failed, failed, steps: expected }));
if (failed || results.length !== expected) process.exit(1);
