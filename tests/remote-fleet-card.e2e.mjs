// 「연결한 Mac」 on the phone's Home (src/RemoteFleetCard.tsx, M2 · 2026-11-05; always listed since 2026-11-08). Drives the real portal bundle with
// three real E2EE fake Macs behind one fake relay, as tests/remote-copy-states.e2e.mjs does for one:
//   A 「아젠투지 1호」 — answers; two running sessions and one ended; its OPS lists two community devices (one is Mac C);
//   B 「아젠투지 2호」 — paired, then stops stamping the relay (2 minutes quiet: past 60 s, not yet the 5-minute line);
//   C 「아젠투지 3호」 — answers; an older Mac that refuses `usage.weekly` (「지원하지 않는 모바일 작업입니다.」) — asked twice on the first
//     read (with the extended-list flag, then without it), never again.
// Checks:
//   - closed (the default): every Mac is listed with its state and one 「열기」; Home's workroom feed may read the selected Mac,
//     no `usage.weekly` to B or C, no `community.status` — counted at the fake Macs over a full background poll cycle (only
//     the existing 「주간 잔여」 card may read A, the selected Mac, once);
//   - 「자세히」: A shows 「2개 실행 중」 and no weekly cell (Home's card has it — shown once), C 「1개 실행 중」 and
//     「업데이트 필요」, B is not 「연결됨」 and is asked nothing (「응답이 없어 묻지 않았습니다」);
//   - the community device not paired here shows name and kind with 「상태는 그 기기에 연결해야 보입니다」, Mac C is not
//     listed twice; this browser is not shown the iOS-only shortcut note;
//   - 「새로 고침」 asks A and C again (list), never C's refused `usage.weekly`, never B; closing stops all reads;
//   - every control in the card is at least 44px; the page is no wider than the phone;
//   - a row's 「열기」 opens that Mac's 원격 작업.
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no real network, no 3001,
// no live Supabase, no Mac.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-fleet-card.e2e.mjs <dir> [chromium|webkit] [screenshotDir]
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
import { FLEET_COMMUNITY_STATUS_HIDDEN, FLEET_QUIET_NOT_READ, FLEET_UPDATE_REQUIRED } from '../src/remoteControlScreenText.ts';

const root = resolve(process.argv[2] || 'dist-portal');
const ENGINE = process.argv[3] === 'webkit' ? webkit : chromium;
const shots = process.argv[4] || '';
if (shots) mkdirSync(shots, { recursive: true });
const PAGE = 'https://portal.test';
const SUPABASE = 'fixture-offline.supabase.co';
const encoder = new TextEncoder(), decoder = new TextDecoder();
const DAY = 86_400_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uuid = (digit, tail) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${tail}`;
const cid = (c, n) => c.repeat(42) + String(n);

async function fixtureMac({ n, name, weekly = 'ok', running = 1, ops = false, communityDevices = [] }) {
  const ids = { host: uuid('1', `00000000000${n}`), pairing: uuid('2', `00000000000${n}`), session: uuid('3', `00000000000${n}`), controller: uuid('4', `00000000000${n}`) };
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const projects = [
    ...(ops ? [{ controlId: cid('O', n), name: 'AgentsToZ-OPS', role: 'ops', kind: 'main', status: 'unknown', port: null, branch: 'main', actions: ['folder.open'] }] : []),
    { controlId: cid('P', n), name: `${name} 프로젝트`, kind: 'main', status: 'stopped', port: 4300 + n, actions: ['start', 'folder.open'] },
  ];
  const sessions = () => [
    ...Array.from({ length: running }, (_, i) => ({ id: uuid('5', `0000000000${n}${i}`), targetId: projects.at(-1).controlId, agent: 'claude', state: 'running',
      createdAt: new Date(Date.now() - 60_000).toISOString(), exitCode: null, cols: 80, rows: 24 })),
    { id: uuid('5', `0000000000${n}9`), targetId: projects.at(-1).controlId, agent: 'codex', state: 'exited', createdAt: new Date(Date.now() - 600_000).toISOString(), exitCode: 0, cols: 80, rows: 24 },
  ];
  const state = { hostSend: null, hostReceive: null, hostSequence: 0, deliveries: [], accepted: new Set(),
    hostLastSeenAt: () => new Date().toISOString(), counts: { list: 0, 'usage.weekly': 0, 'community.status': 0 } };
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
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return send({ ...base, ok: true, supportedFeatures: ['workspace-v1'] });
      if (message.action === 'projects.list') return send({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return send({ ...base, ok: true, workspaceRoots: [] });
      if (message.action === 'ops.status') return send({ ...base, ok: true, ops: { state: 'ready', backend: 'app-data', pendingCount: 0, lastSavedAt: null, syncState: null } });
      return send({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request;
      const ok = body => send({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => send({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      if (req.operation === 'list') { state.counts.list += 1; return ok({ sessions: sessions() }); }
      if (req.operation === 'read') return ok({ session: sessions()[0], chunks: [], nextCursor: req.after ?? 0, truncated: false, hasMore: false });
      if (req.operation === 'workspace') {
        const action = req.workspace.action;
        if (action in state.counts) state.counts[action] += 1;
        if (action === 'usage.weekly') {
          if (weekly === 'refuse') return fail('지원하지 않는 모바일 작업입니다.');
          return ok({ kind: 'workspace', action, weeklyUsage: [
            { provider: 'claude', buckets: [{ label: '주간', remainingPercent: 63, resetsAt: null }], checkedAt: new Date(Date.now() - 30_000).toISOString(), source: 'statusline', connected: true },
            { provider: 'codex', buckets: [{ label: '주간', remainingPercent: 18, resetsAt: null }], checkedAt: new Date(Date.now() - 30_000).toISOString(), source: 'live', connected: true },
          ] });
        }
        if (action === 'community.status' && ops) return ok({ kind: 'workspace', action, community: { inside: true, roomId: '66666666-6666-4666-8666-666666666666', unread: 0,
          members: [{ name, kind: 'ops', self: true }], devices: communityDevices, messages: [], nextSeq: 1 } });
        return fail('이 테스트 Mac에는 없는 요청입니다.');
      }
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
      revoked_at: null, host_last_seen_at: state.hostLastSeenAt() }],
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
  return { ids, name, state, rpc, pairingUrl };
}

const text = async l => (await l.textContent())?.trim() ?? '';
const shot = async (page, file) => { if (shots) await page.screenshot({ path: `${shots}/${file}-${ENGINE.name()}.png`, fullPage: true }); };
const connected = page => page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 25_000 });
const counts = macs => Object.fromEntries(macs.map(mac => [mac.name, { ...mac.state.counts }]));
const reset = macs => { for (const mac of macs) for (const key of Object.keys(mac.state.counts)) mac.state.counts[key] = 0; };

const A = await fixtureMac({ n: 1, name: '아젠투지 1호', running: 2, ops: true, communityDevices: [
  { ref: '0123456789abcdef', name: '아젠투지 4호 / OPS', kind: 'ops' },
  { ref: 'fedcba9876543210', name: '아젠투지 3호 / OPS', kind: 'ops' },
] });
const B = await fixtureMac({ n: 2, name: '아젠투지 2호' });
const C = await fixtureMac({ n: 3, name: '아젠투지 3호', weekly: 'refuse' });
const MACS = [A, B, C];
const byHost = new Map(MACS.map(mac => [mac.ids.host, mac]));
const byPairing = new Map(MACS.map(mac => [mac.ids.pairing, mac]));

const browser = await ENGINE.launch();
const results = [];
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', locale: 'ko-KR', timezoneId: 'Asia/Seoul', hasTouch: true });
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

  await step('three Macs paired on one phone', async () => {
    // B, C, then A: A — the Mac with the OPS and the community — is the one selected at the end.
    for (const mac of [B, C, A]) {
      await page.goto(mac.pairingUrl('?tab=workroom'));
      await connected(page);
    }
    await page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, MACS.length, { timeout: 25_000 });
    // WebKit reports a relay fetch cut off by `page.goto` (the next pairing link) as an 「access control」 page error;
    // those belong to the navigation, not to the page under test. Errors count from the last load on.
    errors.length = 0;
  });

  await step('closed: no list, no weekly read of other Macs, no community read', async () => {
    B.state.hostLastSeenAt = () => new Date(Date.now() - 2 * 60_000).toISOString();
    await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
    const card = page.getByTestId('remote-fleet-card');
    await card.waitFor({ timeout: 10_000 });
    assert.equal(await card.getAttribute('data-open'), 'false', 'closed by default');
    // B is polled in the background every 20 s: wait until its row says it went quiet.
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-fleet-row"][data-host="${host}"]`)?.getAttribute('data-reach') === 'quiet', B.ids.host, { timeout: 45_000 });
    assert.equal(await page.getByTestId('remote-fleet-row').count(), MACS.length, 'every Mac is listed while closed');
    assert.equal(await page.getByTestId('remote-fleet-open').count(), MACS.length, 'one 열기 per Mac');
    await sleep(1_500);
    reset(MACS);
    // A whole background poll cycle (20 s) plus margin, with the card closed.
    await sleep(22_000);
    const seen = counts(MACS);
    assert.ok(seen[A.name].list <= 1, `only the selected Mac's 30-second feed may read while closed ${JSON.stringify(seen)}`);
    for (const mac of [B,C]) assert.equal(seen[mac.name].list, 0, `${mac.name}: no list while closed ${JSON.stringify(seen)}`);
    for (const mac of MACS) assert.equal(seen[mac.name]['community.status'], 0, `${mac.name}: no community read while closed ${JSON.stringify(seen)}`);
    assert.equal(seen[B.name]['usage.weekly'] + seen[C.name]['usage.weekly'], 0, `no weekly read of the other Macs while closed ${JSON.stringify(seen)}`);
    assert.ok(seen[A.name]['usage.weekly'] <= 1, `only the existing 주간 잔여 card may read the selected Mac ${JSON.stringify(seen)}`);
    assert.equal(await page.getByTestId('remote-fleet-sessions').count(), 0, 'nothing that needs a read while closed');
    console.log(`  closed counts: ${JSON.stringify(seen)}`);
  });

  await step('자세히: one row per Mac with its own words', async () => {
    reset(MACS);
    await page.getByTestId('remote-fleet-toggle').click();
    const rows = page.getByTestId('remote-fleet-row');
    await page.waitForFunction(count => document.querySelectorAll('[data-testid="remote-fleet-row"]').length === count, MACS.length, { timeout: 10_000 });
    const row = mac => page.locator(`[data-testid="remote-fleet-row"][data-host="${mac.ids.host}"]`);
    await page.waitForFunction(host => /2개 실행 중/.test(document.querySelector(`[data-testid="remote-fleet-row"][data-host="${host}"] [data-testid="remote-fleet-sessions"]`)?.textContent ?? ''), A.ids.host, { timeout: 20_000 });
    await page.waitForFunction(([host, words]) => document.querySelector(`[data-testid="remote-fleet-row"][data-host="${host}"] [data-testid="remote-fleet-weekly"]`)?.textContent === words, [C.ids.host, FLEET_UPDATE_REQUIRED], { timeout: 20_000 });
    assert.equal(await rows.count(), 3);
    assert.equal(await text(row(A).getByTestId('remote-fleet-state')), '연결됨');
    // A is the selected Mac: its weekly allowance is Home's 「주간 잔여」 card, not repeated on its row.
    assert.equal(await row(A).getAttribute('data-selected'), 'true');
    assert.equal(await row(A).getByTestId('remote-fleet-weekly').count(), 0, 'the selected Mac\'s weekly is shown once, on its card');
    await page.waitForFunction(() => /63%/.test(document.querySelector('[data-testid="remote-weekly-usage"]')?.textContent ?? ''), null, { timeout: 20_000 });
    assert.equal(await text(row(C).getByTestId('remote-fleet-sessions')), '1개 실행 중');
    assert.equal(await text(row(C).getByTestId('remote-fleet-weekly')), FLEET_UPDATE_REQUIRED);
    // The quiet Mac: not 「연결됨」, its own last-heard line, nothing asked.
    assert.equal(await row(B).getAttribute('data-reach'), 'quiet');
    const bState = await text(row(B).getByTestId('remote-fleet-state'));
    assert.notEqual(bState, '연결됨', 'the quiet Mac is not shown as connected');
    assert.match(bState, /응답 없음/);
    assert.match(await text(row(B).getByTestId('remote-fleet-heard')), /2분째 응답 없음/);
    assert.equal(await text(row(B).getByTestId('remote-fleet-sessions')), FLEET_QUIET_NOT_READ);
    assert.equal(await text(row(B).getByTestId('remote-fleet-weekly')), FLEET_QUIET_NOT_READ);
    await page.getByTestId('remote-fleet-community-row').first().waitFor({ timeout: 15_000 });
    await sleep(500);
    const seen = counts(MACS);
    assert.deepEqual(seen[B.name], { list: 0, 'usage.weekly': 0, 'community.status': 0 }, `the quiet Mac is asked nothing ${JSON.stringify(seen)}`);
    assert.ok(seen[A.name].list >= 1 && seen[A.name].list <= 2, `fleet read and at most one selected-Mac feed read: ${JSON.stringify(seen)}`);
    assert.equal(seen[C.name].list, 1, JSON.stringify(seen));
    // Its one read asks with the extended-list flag (Grok Bot), then once without it after the refusal (src/weeklyUsageRemote.ts).
    assert.equal(seen[C.name]['usage.weekly'], 2, JSON.stringify(seen));
    assert.ok(seen[A.name]['usage.weekly'] <= 1, `the list does not read the selected Mac's weekly ${JSON.stringify(seen)}`);
    assert.equal(seen[A.name]['community.status'], 1, JSON.stringify(seen));
    console.log(`  open counts: ${JSON.stringify(seen)}`);
  });

  await step('community devices: name and kind only, paired Macs not repeated', async () => {
    const rows = page.getByTestId('remote-fleet-community-row');
    assert.equal(await rows.count(), 1, 'Mac C (paired here) is not listed again');
    const only = await text(rows.first());
    assert.match(only, /아젠투지 4호/);
    assert.match(only, /OPS/);
    assert.match(only, new RegExp(FLEET_COMMUNITY_STATUS_HIDDEN));
    assert.doesNotMatch(only, /\/ OPS|연결됨|실행 중|%/);
    // A browser cannot open the iOS app's 「Mac 화면」 sheet, and this portal reviews OPS memory candidates itself (phone audit
    // 2026-11-08): neither the native-shortcut note nor 「Mac에서만 승인」 is drawn here.
    assert.equal(await page.getByTestId('remote-fleet-native-note').count(), 0, 'Safari is not told to tap an iOS-only button');
    assert.doesNotMatch(await text(page.getByTestId('remote-fleet-card')), /Mac에서만 승인|오른쪽 위 「Mac 화면」/);
    await shot(page, 'fleet-open');
  });

  await step('44px targets and no sideways scroll', async () => {
    const small = await page.evaluate(() => [...document.querySelectorAll('[data-testid="remote-fleet-card"] button')]
      .filter(el => el.getBoundingClientRect().width > 0)
      .map(el => ({ name: el.getAttribute('data-testid') ?? el.textContent, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }))
      .filter(item => item.w < 43.5 || item.h < 43.5));
    assert.deepEqual(small, [], `targets under 44px: ${JSON.stringify(small)}`);
    const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
    assert.ok(wide <= 390, `page ${wide}px on a 390px phone`);
  });

  await step('새로 고침 asks again; a refused weekly is not asked again; closing stops reads', async () => {
    reset(MACS);
    await page.getByTestId('remote-fleet-refresh').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="remote-fleet-refresh"]')?.disabled, null, { timeout: 15_000 });
    await sleep(1_500);
    let seen = counts(MACS);
    assert.ok(seen[A.name].list >= 1 && seen[A.name].list <= 2, `fleet refresh and at most one selected-Mac feed read: ${JSON.stringify(seen)}`);
    assert.equal(seen[C.name].list, 1, JSON.stringify(seen));
    assert.equal(seen[C.name]['usage.weekly'], 0, `C's refusal is final for this page ${JSON.stringify(seen)}`);
    assert.deepEqual(seen[B.name], { list: 0, 'usage.weekly': 0, 'community.status': 0 }, JSON.stringify(seen));
    await page.getByTestId('remote-fleet-toggle').click();
    assert.equal(await page.getByTestId('remote-fleet-card').getAttribute('data-open'), 'false');
    reset(MACS);
    await sleep(22_000);
    seen = counts(MACS);
    assert.ok(seen[A.name].list <= 1 && seen[A.name]['community.status'] === 0, `closed: only selected-Mac feed read ${JSON.stringify(seen)}`);
    for (const mac of [B,C]) assert.equal(seen[mac.name].list + seen[mac.name]['community.status'], 0, `closed again: no reads on other Macs ${JSON.stringify(seen)}`);
    assert.equal(seen[B.name]['usage.weekly'] + seen[C.name]['usage.weekly'], 0, JSON.stringify(seen));
  });

  await step('열기 opens that Mac\'s 원격 작업', async () => {
    const link = page.locator(`[data-testid="remote-fleet-row"][data-host="${C.ids.host}"] [data-testid="remote-fleet-open"]`);
    await link.waitFor({ timeout: 10_000 });
    await link.click();
    await page.waitForFunction(host => document.querySelector(`[data-testid="remote-host-tab-${host}"]`)?.getAttribute('aria-pressed') === 'true', C.ids.host, { timeout: 10_000 });
    assert.equal(await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').getAttribute('aria-current'), 'page');
    assert.deepEqual(errors, []);
  });
  await context.close();
} catch {
  // Reported by `step`.
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok).length;
console.log(JSON.stringify({ engine: ENGINE.name(), passed: results.length - failed, failed, steps: 7 }));
if (failed || results.length !== 7) process.exit(1);
