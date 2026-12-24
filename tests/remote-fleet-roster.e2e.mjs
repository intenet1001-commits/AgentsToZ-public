// The phone's device roster under the audit's two complaints (2026-12-12, A-3 · A-4): one device drawn as two rows
// (「아젠투지2호」 beside 「아젠투지 2호」) and a 「확인」 time that stayed as if it were now. Drives the real portal bundle with
// two real E2EE fake Macs behind one fake relay, like tests/remote-fleet-card.e2e.mjs:
//   A 「아젠투지 1호」 — answers; its OPS lists four community devices: 「아젠투지2호」 (Mac B, written without the space),
//     「아젠투지4호」 and 「아젠투지 4호」 (two different devices under one name), and 「아젠투지 5호」;
//   B 「아젠투지 2호」 — paired here and answering.
// Checks (src/RemoteFleetCard.tsx `fleetRoster`, src/readingFreshness.ts):
//   - Mac B is one row: its community row is folded into the paired row, which says which community name it was read as;
//   - the two 4호 devices stay two rows, each with a warning that tells it apart (구분 + its own ref); 5호 has none;
//   - a fresh reading has no stale mark; twelve minutes later (the page's clock moved, no request made for it) the same
//     reading is shown by its age in the warning tone, and the community list says how old it is;
//   - 390x844 and 844x390: every control at least 44px, no sideways scroll;
//   - the 방 목록 of 「아젠투지 대화」 marks the same-named rooms.
// Screenshots: <screenshotDir>/<label>-<name>-<engine>.png. With `record` as the last argument (the bundle from before
// the change) nothing new is asserted: the pictures and the row texts are the record.
//
// Isolated: a portal build with fixture VITE_* values, every request routed by Playwright; no real network, no 3001,
// no live Supabase, no Mac.
// Build: VITE_SUPABASE_URL=https://fixture-offline.supabase.co VITE_SUPABASE_ANON_KEY=<jwt-shaped> \
//          ./node_modules/.bin/vite build --config vite.portal.config.ts --outDir <dir>
// Run:   bun tests/remote-fleet-roster.e2e.mjs <dir> [chromium|webkit] [screenshotDir] [label] [record]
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
const LABEL = process.argv[5] || 'after';
// 「record」: the bundle from before the change — screenshots and what it shows are written down, nothing is asserted.
const RECORD = process.argv[6] === 'record';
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
        if ((action === 'community.status' || action === 'community.read') && ops) return ok({ kind: 'workspace', action, community: { inside: true, roomId: '66666666-6666-4666-8666-666666666666', unread: 0,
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
    portmgr_remote_control_session_status: () => (state.lastStatusAt = Date.now(), [{ session_id: ids.session, controller_id: ids.controller, approval_state: 'approved',
      host_enabled: true, host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(),
      revoked_at: null, host_last_seen_at: state.hostLastSeenAt() }]),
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
      .map((delivery, _index) => (state.lastDeliveryAt = Date.now(), delivery))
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
const shot = async (page, file) => { if (shots) await page.screenshot({ path: `${shots}/${LABEL}-${file}-${ENGINE.name()}.png`, fullPage: true }); };
const connected = page => page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 25_000 });
const counts = macs => Object.fromEntries(macs.map(mac => [mac.name, { ...mac.state.counts }]));
const reset = macs => { for (const mac of macs) for (const key of Object.keys(mac.state.counts)) mac.state.counts[key] = 0; };

const A = await fixtureMac({ n: 1, name: '아젠투지 1호', running: 2, ops: true, communityDevices: [
  { ref: 'aaaa456789abcdef', name: '아젠투지2호 / 아젠투지(OPS)', kind: 'ops' },
  { ref: 'bbbb456789abcdef', name: '아젠투지4호 / 아젠투지(OPS)', kind: 'ops' },
  { ref: 'cccc456789abcdef', name: '아젠투지 4호 / 아젠투지(OPS)', kind: 'ops' },
  { ref: 'dddd456789abcdef', name: '아젠투지 5호 / 아젠투지(OPS)', kind: 'ops' },
] });
const B = await fixtureMac({ n: 2, name: '아젠투지 2호' });
const MACS = [A, B];
const byHost = new Map(MACS.map(mac => [mac.ids.host, mac]));
const byPairing = new Map(MACS.map(mac => [mac.ids.pairing, mac]));
const STEPS = RECORD ? 5 : 7;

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
  const row = mac => page.locator(`[data-testid="remote-fleet-row"][data-host="${mac.ids.host}"]`);
  const communityRows = () => page.getByTestId('remote-fleet-community-row');
  const pageWidth = () => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  const smallTargets = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="remote-fleet-card"] button')]
    .filter(el => el.getBoundingClientRect().width > 0)
    .map(el => ({ name: el.getAttribute('data-testid') ?? el.textContent, w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }))
    .filter(item => item.w < 43.5 || item.h < 43.5));

  await step('two Macs paired on one phone', async () => {
    for (const mac of [B, A]) { await page.goto(mac.pairingUrl('?tab=workroom')); await connected(page); }
    await page.waitForFunction(count => document.querySelectorAll('.remote-host-tab').length === count, MACS.length, { timeout: 25_000 });
    errors.length = 0;
  });

  await step('자세히: the roster, read once', async () => {
    await page.locator('nav.workspace-navigation [data-workspace-tab="home"]').click();
    await page.getByTestId('remote-fleet-card').waitFor({ timeout: 10_000 });
    await page.getByTestId('remote-fleet-toggle').click();
    await page.waitForFunction(host => /2개 실행 중/.test(document.querySelector(`[data-testid="remote-fleet-row"][data-host="${host}"] [data-testid="remote-fleet-sessions"]`)?.textContent ?? ''), A.ids.host, { timeout: 20_000 });
    await communityRows().first().waitFor({ timeout: 15_000 });
    await sleep(800);
    console.log(`  paired rows: ${await page.getByTestId('remote-fleet-row').count()} · community rows: ${JSON.stringify(await communityRows().allTextContents())}`);
    await shot(page, 'roster-portrait');
  });

  if (!RECORD) await step('one row per device: Mac B folded, the two 4호 kept apart with a warning each', async () => {
    assert.equal(await page.getByTestId('remote-fleet-row').count(), 2);
    const texts = await communityRows().allTextContents();
    assert.equal(texts.length, 3, `4호, 4호 and 5호 — Mac B is not listed again: ${JSON.stringify(texts)}`);
    assert.ok(texts.every(t => !/아젠투지2호/.test(t)), `Mac B's community row is folded: ${JSON.stringify(texts)}`);
    assert.match(await text(row(B).getByTestId('remote-fleet-folded')), /커뮤니티 목록의 「아젠투지2호」와 같은 이름으로 보고 한 줄로 표시합니다/);
    assert.equal(await row(A).getByTestId('remote-fleet-folded').count(), 0);
    const warnings = await page.getByTestId('remote-fleet-community-twin').allTextContents();
    assert.equal(warnings.length, 2, JSON.stringify(warnings));
    for (const warning of warnings) assert.match(warning, /이름이 같은 기기가 2대 있습니다\. 서로 다른 기기입니다/);
    assert.deepEqual(warnings.map(w => /구분 ([0-9a-f]{4})/.exec(w)?.[1]).sort(), ['bbbb', 'cccc'], 'each row carries its own mark');
    const five = communityRows().filter({ hasText: '아젠투지 5호' });
    assert.equal(await five.count(), 1);
    assert.equal(await five.getByTestId('remote-fleet-community-twin').count(), 0, 'a name of its own is not warned about');
    assert.equal(await page.getByTestId('remote-fleet-paired-twin').count(), 0, 'the two paired Macs have different names');
    // A reading made just now is said as before, with no stale mark.
    for (const mac of MACS) {
      const line = row(mac).getByTestId('remote-fleet-read-at');
      assert.equal(await line.getAttribute('data-stale'), null);
      assert.match(await text(line), /확인$/);
    }
    assert.equal(await page.getByTestId('remote-fleet-community-read-at').count(), 0, 'a list read just now needs no age');
  });

  await step('portrait and landscape: 44px targets, no sideways scroll', async () => {
    assert.deepEqual(await smallTargets(), []);
    assert.ok(await pageWidth() <= 390, `page ${await pageWidth()}px on a 390px phone`);
    await page.setViewportSize({ width: 844, height: 390 });
    await sleep(400);
    assert.deepEqual(await smallTargets(), []);
    assert.ok(await pageWidth() <= 844, `page ${await pageWidth()}px on an 844px-wide phone`);
    await shot(page, 'roster-landscape');
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
  });

  await step('twelve minutes later the same reading is shown by its age', async () => {
    // Both Macs keep stamping the relay through the twelve minutes (their stamps are ahead by then), so this is the case
    // the owner saw: a Mac that still reads 「연결됨」 beside a time nobody has refreshed. One background status poll (20 s)
    // carries the stamp to the page before its clock moves.
    for (const mac of MACS) { mac.state.hostLastSeenAt = () => new Date(Date.now() + 12 * 60_000 + 30_000).toISOString(); mac.state.lastStatusAt = 0; }
    // The page stamps a Mac 「heard now」 on every message it receives and takes the relay's stamp on every status poll:
    // the clock moves only once each Mac's latest word to the page is a status poll, so both still read 「연결됨」.
    const settled = () => MACS.every(mac => mac.state.lastStatusAt > (mac.state.lastDeliveryAt ?? 0) && Date.now() - mac.state.lastStatusAt > 250);
    for (let waited = 0; !settled(); waited += 50) { assert.ok(waited < 90_000, 'both Macs were polled for status after their last message'); await sleep(50); }
    reset(MACS);
    // The page's own clock moves; the display clock redraws on visibility (src/RemoteHostGlyph.tsx `useLinkClock`).
    await page.evaluate(() => { const real = Date.now; window.__realNow = real; Date.now = () => real.call(Date) + 12 * 60_000; document.dispatchEvent(new Event('visibilitychange')); });
    if (!RECORD) {
      // One snapshot of the first redraw: a message arriving after it would stamp that Mac by the moved clock.
      const snap = await page.waitForFunction(count => {
        const lines = [...document.querySelectorAll('[data-testid="remote-fleet-read-at"][data-stale="true"]')];
        const list = document.querySelector('[data-testid="remote-fleet-community-read-at"][data-stale="true"]');
        if (lines.length !== count || !list) return null;
        return { list: list.textContent, width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
          rows: lines.map(el => { const row = el.closest('[data-testid="remote-fleet-row"]'); return { host: row.getAttribute('data-host'), line: el.textContent,
            colour: getComputedStyle(el).color, plain: getComputedStyle(row).color, state: row.querySelector('[data-testid="remote-fleet-state"]')?.textContent,
            sessions: row.querySelector('[data-testid="remote-fleet-sessions"]')?.textContent }; }) };
      }, MACS.length, { timeout: 10_000 }).then(handle => handle.jsonValue());
      for (const item of snap.rows) {
        assert.match(item.line, /12분 전 확인 · /, item.line);
        assert.notEqual(item.colour, item.plain, 'the stale line is drawn in the warning tone');
        assert.match(item.sessions, /\(12분 전\)/, `a count from an old reading says so: ${item.sessions}`);
      }
      // Connected, with a reading nobody refreshed: the case that read as 「now」 for hours.
      for (const item of snap.rows) {
        assert.equal(item.state, '연결됨', JSON.stringify(snap.rows));
        assert.match(item.line, /^12분 전 확인 · .+ · 새로 고침하면 다시 읽습니다$/, item.line);
      }
      assert.match(snap.list, /^목록 12분 전 확인 · /);
      assert.ok(snap.width <= 390, `page ${snap.width}px on a 390px phone`);
      const seen = counts(MACS);
      for (const mac of MACS) assert.equal(seen[mac.name]['community.status'], 0, `no read was made to redraw the age ${JSON.stringify(seen)}`);
    } else await sleep(1_200);
    await shot(page, 'stale-portrait');
    await page.setViewportSize({ width: 844, height: 390 });
    await sleep(400);
    if (!RECORD) assert.ok(await pageWidth() <= 844, `page ${await pageWidth()}px on an 844px-wide phone`);
    await shot(page, 'stale-landscape');
    await page.setViewportSize({ width: 390, height: 844 });
    // The clock goes back before anything else is asked of the page.
    for (const mac of MACS) mac.state.hostLastSeenAt = () => new Date().toISOString();
    await page.evaluate(() => { Date.now = window.__realNow; document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(300);
  });

  await step('아젠투지 대화: the same-named rooms are marked', async () => {
    await page.locator('nav.workspace-navigation [data-workspace-tab="workroom"]').click();
    const more = page.getByTestId('remote-workroom-more-toggle');
    await more.waitFor({ state: 'visible', timeout: 20_000 });
    if ((await more.getAttribute('aria-expanded')) === 'false') await more.click();
    await page.getByTestId('remote-rooms-toggle').click();
    await page.getByTestId('remote-community-rooms').waitFor({ timeout: 20_000 }).catch(async error => {
      throw new Error(`${error.message}\n${(await page.locator('[data-testid^="remote-community"]').evaluateAll(els => els.map(el => `${el.getAttribute('data-testid')}: ${el.textContent?.slice(0, 80)}`))).join(' | ')}`);
    });
    await sleep(600);
    console.log(`  rooms: ${JSON.stringify(await page.getByTestId('remote-community-room').allTextContents())}`);
    if (!RECORD) {
      const marks = await page.getByTestId('remote-community-room-twin').allTextContents();
      assert.equal(marks.length, 2, JSON.stringify(marks));
      assert.deepEqual(marks.map(m => /구분 ([0-9a-f]{4})/.exec(m)?.[1]).sort(), ['bbbb', 'cccc']);
      assert.ok(await pageWidth() <= 390, `page ${await pageWidth()}px on a 390px phone`);
    }
    await shot(page, 'rooms-portrait');
  });

  if (!RECORD) await step('no page error', async () => { assert.deepEqual(errors, []); });
  await context.close();
} catch {
  // Reported by `step`.
} finally {
  await browser.close();
}
const failed = results.filter(r => !r.ok).length;
console.log(JSON.stringify({ engine: ENGINE.name(), label: LABEL, record: RECORD, passed: results.length - failed, failed, steps: STEPS }));
if (failed || results.length !== STEPS) process.exit(1);
