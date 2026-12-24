// The fake Mac of the workroom restart and history (tests/remote-workroom-restart.e2e.mjs), moved here unchanged so the journey runner
// (scripts/perf/journeys/scenarios/phone.mjs) drives the same Mac. Only additions: openPortal takes the portal build (`root`)
// and its dialog handling (`dialogs`), and fixtureMac takes the relay ids it answers to (`hostIds`).
import { resolve } from 'node:path';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../../../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../../../src/remoteControlRelayContract.ts';
import { decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope, exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair, importRemoteControlRelayPublicKey } from '../../../src/remoteControlRelayCrypto.ts';
import { handleDialogs } from './dialogs.mjs';

export const PAGE = 'https://portal.test';
export const SUPABASE = 'fixture-offline.supabase.co';
export const ids = { host: '11111111-1111-4111-8111-111111111111', pairing: '22222222-2222-4222-8222-222222222222',
  session: '33333333-3333-4333-8333-333333333333', controller: '44444444-4444-4444-8444-444444444444' };
export const encoder = new TextEncoder(), decoder = new TextDecoder();
export const DAY = 86_400_000;
export const now = () => new Date().toISOString();
export const cid = c => c.repeat(42) + '1';
export const OPS = cid('O'), BLOG = cid('B'), SHOP = cid('S');
export const projects = [
  { controlId: OPS, name: 'AgentsToZ-OPS', role: 'ops', kind: 'main', status: 'unknown', port: null, branch: 'main', actions: ['folder.open'] },
  { controlId: BLOG, name: '블로그', kind: 'main', status: 'stopped', port: 5173, branch: 'main', actions: ['folder.open'] },
  { controlId: SHOP, name: '쇼핑몰', kind: 'main', status: 'stopped', port: 3000, branch: 'main', actions: ['folder.open'] },
];
// M5-4: five projects for the turns scenarios, so the conversation read is in a project that is not projects[0].
export const DOCS = cid('D'), APP = cid('A');
export const turnsProjects = [...projects,
  { controlId: DOCS, name: '문서', kind: 'main', status: 'stopped', port: 4000, branch: 'main', actions: ['folder.open'] },
  { controlId: APP, name: '앱', kind: 'main', status: 'stopped', port: 4100, branch: 'main', actions: ['folder.open'] },
];
export const OLD_MAC_REFUSAL = '모바일 작업 요청 형식이 올바르지 않습니다.';
export const BASE_FEATURES = ['workspace-v1', 'workroom-history-v1', 'voc-v1', 'voc-inbox-v1', 'terminal-refs-v1', 'tester-v1', 'terminal-submission-v1', 'terminal-start-submission-v1'];
export const SESS = { blog: '55555555-5555-4555-8555-555555555551', ops: '55555555-5555-4555-8555-555555555552' };
export const CONV = { blog: 'conv_restart_blog_0000000001', shop: 'conv_restart_shop_0000000002', hermes: 'conv_restart_hermes_000000003' };

/** `restart`: whether the Mac advertises workroom-restart-v1; `grant`: the phone has ‘저장된 대화 이어 열기’; `read`: it has
 *  ‘워크룸 대화 기록 보기’ (without it the Mac answers a count only); `twins`: two sessions of one project and AI;
 *  `turns` (M5-4): the Mac answers `history.turns.v1` — without it the Mac is older and refuses it with its fixed sentence. */
export async function fixtureMac({ restart = true, grant = true, read = true, twins = false, turns = false, hostIds = ids } = {}) {
  const ids = hostIds;
  const macProjects = turns ? turnsProjects : projects;
  // Two earlier segments with three turns: what the conversation and the area above a resumed session show.
  const pastTurns = () => {
    const t0 = Date.now() - 5 * 3_600_000;
    const turn = (index, at, request, answer) => ({ index, request, startedAt: at, endedAt: at + 90_000, endExact: true, outcome: 'finished', files: null, answer, answerTruncated: false });
    return { kind: 'turns', conversationId: CONV.blog, revision: 3, answers: true, nextBefore: null, segments: [
      { startedAt: t0, endedAt: t0 + 3_600_000, source: 'recorded', missing: null, earlier: 0, turns: [
        turn(1, t0 + 60_000, '목록 페이지 정렬 기준 바꾸기', '작성일 순으로 바꿨습니다.'), turn(2, t0 + 600_000, '페이지당 20개로', '페이지당 20개로 맞췄습니다.')] },
      { startedAt: t0 + 7_200_000, endedAt: t0 + 9_000_000, source: 'recorded', missing: null, earlier: 0, turns: [
        turn(1, t0 + 7_260_000, '빈 목록 문구 추가', '「글이 없습니다」 문구를 넣었습니다.')] },
    ] };
  };
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const state = { hostSequence: 0, deliveries: [], accepted: new Set(), actions: [], resumed: new Set(), dismissed: false, started: [] };
  const offerRows = () => (twins ? [
    { id: CONV.blog, project: SHOP, title: '', agent: 'codex', bypass: false, startedAgo: 7_200_000 },
    { id: CONV.shop, project: SHOP, title: '', agent: 'codex', bypass: false, startedAgo: 1_800_000 },
  ] : [
    { id: CONV.blog, project: BLOG, title: '블로그 글 목록 페이지 정리', agent: 'claude', bypass: true, startedAgo: 3_600_000 },
    { id: CONV.shop, project: SHOP, title: '', agent: 'codex', bypass: false, startedAgo: 1_800_000 },
    { id: CONV.hermes, project: OPS, title: 'Hermes 채널 점검', agent: 'hermes', bypass: null, startedAgo: 900_000 },
  ]).map(({ startedAgo, ...row }) => ({ ...row, revision: 3, createdAt: new Date(Date.now() - startedAgo).toISOString(), updatedAt: new Date(Date.now() - 600_000).toISOString(),
    availability: row.agent === 'hermes' ? 'unsupported' : state.resumed.has(row.id) ? 'running' : grant ? 'ready' : 'grant' }));
  const offer = () => {
    if (state.dismissed) return null;
    const rows = offerRows();
    // Like the Mac: nothing left to open (resumed or never resumable) finishes the offer.
    if (!rows.some(row => ['ready', 'check', 'grant'].includes(row.availability))) return null;
    const base = { offerId: '66666666-6666-4666-8666-666666666666', revision: 2, update: true, more: false };
    // Without the read grant the Mac says how many, never which.
    if (!read) return { ...base, complete: false, closable: false, unlisted: rows.length, rows: [] };
    return { ...base, complete: true, closable: grant, unlisted: 0, rows };
  };
  const sessions = () => [
    { id: SESS.blog, targetId: BLOG, agent: 'claude', state: 'running', createdAt: new Date(Date.now() - 3_600_000).toISOString(), exitCode: null, cols: 100, rows: 28 },
    { id: SESS.ops, targetId: OPS, agent: 'codex', state: 'running', createdAt: new Date(Date.now() - 600_000).toISOString(), exitCode: null, cols: 100, rows: 28 },
    ...state.started,
  ];
  const reply = async message => {
    state.hostSequence += 1;
    state.deliveries.push({ relaySequence: state.hostSequence, envelope: await encryptRemoteControlRelayEnvelope({
      key: state.hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId: ids.session,
        controllerId: ids.controller, sequence: state.hostSequence, expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      plaintext: encoder.encode(JSON.stringify(message)),
    }) });
  };
  const run = async message => {
    if (message.type === 'controller.pair') {
      return reply({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: 'T'.repeat(43), hostName: '아젠투지1호 MacBook Pro',
        expiresAt: new Date(Date.now() + 29 * DAY).toISOString(), idleExpiresAt: new Date(Date.now() + 29 * DAY).toISOString(),
        projects: macProjects, projectCount: macProjects.length, nextPage: null });
    }
    if (message.type === 'action.request') {
      const base = { type: 'action.result', actionId: message.actionId };
      if (message.action === 'protocol.capabilities.extended') return reply({ ...base, ok: true, supportedFeatures: restart ? [...BASE_FEATURES, 'workroom-restart-v1'] : BASE_FEATURES });
      if (message.action === 'protocol.capabilities') return reply({ ...base, ok: true, supportedFeatures: BASE_FEATURES });
      if (message.action === 'projects.list') return reply({ ...base, ok: true, projects: macProjects, page: 0, projectCount: macProjects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return reply({ ...base, ok: true, workspaceRoots: [] });
      if (message.action === 'ops.status') return reply({ ...base, ok: true, ops: { state: 'ready', backend: 'app-data', pendingCount: 0, lastSavedAt: null, syncState: null } });
      return reply({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request; const op = req.operation;
      const ok = body => reply({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => reply({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      if (op === 'list') return ok(req.capabilities ? { sessions: sessions(), features: ['terminal-submission-v1', 'terminal-start-submission-v1'] } : { sessions: sessions() });
      if (op === 'read') return ok({ session: sessions().find(s => s.id === req.sessionId) ?? sessions()[0], chunks: [], nextCursor: req.after ?? 0, truncated: false, hasMore: false });
      if (op === 'submission') return req.submission.phase === 'recent' ? ok({ submissions: [] }) : fail('이 테스트 Mac에는 없는 요청입니다.');
      if (op === 'workspace') {
        const action = req.workspace.action, history = req.workspace.history;
        state.actions.push({ action, targetId: req.targetId, conversationId: history?.conversationId, sessionId: history?.sessionId, detail: history?.detail });
        const ws = extra => ok({ kind: 'workspace', action, ...extra });
        if (action === 'workroom.status') return ws({ workroom: { sessionId: req.workspace.sessionId, initialized: true, lastSavedAt: null, context: { usedPercent: null, observedAt: null, source: 'unavailable' },
          save: { requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: '' } } });
        if (action === 'community.status' || action === 'community.read') return ws({ community: { inside: false, roomId: null, unread: 0, members: [], devices: [], messages: [], nextSeq: 1 } });
        if (action === 'voc.inbox') return ws({ vocInbox: { total: 0, unreadable: 0, items: [] } });
        if (action === 'history.turns.v1') {
          if (!turns) return fail(OLD_MAC_REFUSAL);
          if (!history.conversationId && !history.sessionId) return ws({ history: { turns: { kind: 'recent', rows: [
            { id: CONV.blog, project: DOCS, title: '블로그 글 목록 페이지 정리', agent: 'claude', state: 'detached', resumable: grant && !state.resumed.has(CONV.blog), updatedAt: now(), revision: 3 },
            { id: CONV.hermes, project: OPS, title: 'Hermes 채널 점검', agent: 'hermes', state: 'ended', resumable: false, updatedAt: new Date(Date.now() - 3_600_000).toISOString(), revision: 3 },
          ] } } });
          return ws({ history: { turns: pastTurns() } });
        }
        // The live conversation of a session (M3): only the first version, like a Mac before v2–v5.
        if (action.startsWith('workroom.turns')) {
          if (action !== 'workroom.turns') return fail(OLD_MAC_REFUSAL);
          return ws({ conversation: { earlier: 0, turns: [{ index: 1, request: '이어서 상세 페이지도 정리', startedAt: Date.now() - 60_000, endedAt: Date.now() - 30_000,
            endExact: true, outcome: 'finished', files: null, answer: '상세 페이지를 정리했습니다.', answerTruncated: false }] } });
        }
        if (!restart && (action.startsWith('history.restart') || history?.detail)) return fail('대화 기록 요청 형식이 올바르지 않습니다.');
        if (action === 'history.restart') return ws({ history: { restart: offer() } });
        if (action === 'history.restart.dismiss') { state.dismissed = true; return ws({ history: { restart: null } }); }
        if (action === 'history.list') {
          const rows = [
            { id: CONV.blog, title: '블로그 글 목록 페이지 정리', agent: 'claude', state: 'detached', resumable: grant && !state.resumed.has(CONV.blog), updatedAt: now(), revision: 3 },
            { id: CONV.hermes, title: 'Hermes 채널 점검', agent: 'hermes', state: 'detached', resumable: false, updatedAt: now(), revision: 3 },
            { id: 'conv_restart_unsaved_00000004', title: '첫 요청 전에 끝난 작업', agent: 'codex', state: 'detached', resumable: false, updatedAt: now(), revision: 2 },
          ];
          const why = { [CONV.blog]: grant ? null : 'grant', [CONV.hermes]: 'unsupported', conv_restart_unsaved_00000004: 'unsaved' };
          return ws({ history: { records: rows.map(row => history?.detail ? { ...row, why: row.resumable ? null : why[row.id] } : row), nextBefore: null } });
        }
        if (action === 'history.resume.review') return ws({ history: { review: { id: 'review_' + crypto.randomUUID().replaceAll('-', ''), expiresAt: Date.now() + 60_000, available: true, reason: '', revision: 4 } } });
        if (action === 'history.resume.execute') {
          state.resumed.add(history.conversationId);
          const id = `55555555-5555-4555-8555-5555555556${String(state.started.length).padStart(2, '0')}`;
          state.started.push({ id, targetId: req.targetId, agent: 'claude', state: 'running', createdAt: now(), exitCode: null, cols: 100, rows: 30 });
          return ws({ history: { resume: { state: 'completed', sessionId: id } } });
        }
        return fail('이 테스트 Mac에는 없는 요청입니다.');
      }
      return fail('이 테스트 Mac에는 없는 요청입니다.');
    }
  };
  const rpc = {
    portmgr_is_member: () => true,
    portmgr_prompt_guides_read: () => ({ success: true, revision: 'r1', entries: [] }),
    portmgr_remote_control_claim_pairing: async args => {
      const peer = await importRemoteControlRelayPublicKey(args.p_controller_public_key);
      state.hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'controller-to-host', usages: ['decrypt'] });
      state.hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'host-to-controller', usages: ['encrypt'] });
      return [{ session_id: ids.session, controller_id: ids.controller, host_id: ids.host, host_name: '아젠투지1호 MacBook Pro', host_public_key: hostPublicKey,
        host_public_key_fingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey), approval_state: 'pending',
        expires_at: new Date(Date.now() + 29 * DAY).toISOString() }];
    },
    portmgr_remote_control_session_status: () => [{ session_id: ids.session, controller_id: ids.controller, approval_state: 'approved',
      host_enabled: true, host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(),
      revoked_at: null, host_last_seen_at: now() }],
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
      .filter(delivery => delivery.relaySequence > Number(args.p_after_relay_seq))
      .map(({ relaySequence, envelope }) => ({ relay_seq: String(relaySequence), message_id: envelope.messageId, session_id: envelope.sessionId,
        controller_id: envelope.controllerId, sender_sequence: String(envelope.sequence), envelope_expires_at: envelope.expiresAt,
        nonce: envelope.nonce, ciphertext: envelope.ciphertext })),
    portmgr_remote_control_controller_ack_messages: () => 0,
  };
  const pairingUrl = query => buildRemoteControlRelayPairingUrl(`${PAGE}/remote/`, {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId: ids.host, pairingId: ids.pairing,
    pairingSecret: Buffer.alloc(32, 7).toString('base64url'), hostPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString(),
  }).replace('/remote/#', `/remote/${query}#`);
  return { rpc, pairingUrl, state };
}

export function installProbe() {
  window.__probe = {
    shown(el) {
      if (!el || !el.isConnected || el.closest('[hidden]')) return false;
      const r = el.getBoundingClientRect(); return r.width > 0.5 && r.height > 0.5;
    },
    firstRunningRow() {
      const row = [...document.querySelectorAll('.remote-workroom-content .ai-terminal-session-list [role=tab]')].find(el => this.shown(el) && el.textContent.includes('실행 중'));
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { left: r.left + scrollX, top: r.top + scrollY, width: r.width, height: r.height, bottom: r.bottom + scrollY };
    },
    docWidth: () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    small(selector) {
      const out = [];
      for (const el of document.querySelectorAll(`${selector} button, ${selector} li`)) {
        if (!this.shown(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 43.5 || el.tagName === 'BUTTON' && r.width < 43.5) out.push(`${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') ?? ''}] ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      return out;
    },
  };
}

export async function openPortal(browser, engineName, viewport, fixture, { root, dialogs = 'accept' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true, isMobile: engineName === 'chromium', serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  handleDialogs(page, dialogs);
  await page.addInitScript(installProbe);
  await page.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  const mac = await fixtureMac(fixture);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === PAGE) {
      const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      if (!path.startsWith(root + '/')) return route.abort();
      const file = Bun.file(path);
      return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname === SUPABASE) {
      const rpcName = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } });
      if (rpcName && mac.rpc[rpcName]) return route.fulfill({ json: await mac.rpc[rpcName](route.request().postDataJSON() ?? {}) });
      return route.fulfill({ json: [] });
    }
    foreign.push(url.origin); return route.abort();
  });
  await page.goto(mac.pairingUrl('?tab=workroom'));
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 30_000 });
  await page.locator('.remote-workroom-content .ai-terminal-session-list [role=tab]').first().waitFor({ timeout: 20_000 });
  return { context, page, errors, foreign, mac };
}
