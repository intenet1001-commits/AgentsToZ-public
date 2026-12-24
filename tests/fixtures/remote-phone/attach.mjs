// The fake Mac of the workroom attachments (tests/remote-workroom-attach.e2e.mjs), moved here unchanged so the journey runner
// (scripts/perf/journeys/scenarios/phone.mjs) drives the same Mac. Only additions: openPortal takes the portal build (`root`)
// and its dialog handling (`dialogs`), and fixtureMac takes the relay ids it answers to (`hostIds`).
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../../../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../../../src/remoteControlRelayContract.ts';
import { decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope, exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair, importRemoteControlRelayPublicKey } from '../../../src/remoteControlRelayCrypto.ts';
import { decryptTransitBlob, sha256Hex } from '../../../src/vocAttachments.ts';
import { normalizeMobileWorkspaceRequest } from '../../../src/mobileWorkspaceProtocol.ts';
import { normalizeWorkroomSubmission } from '../../../src/workroomSubmissionProtocol.ts';
import { WORKROOM_REMOTE_ATTACHMENT_MAX_BYTES } from '../../../src/workroomRemoteAttachmentProtocol.ts';
import { handleDialogs } from './dialogs.mjs';

export const PAGE = 'https://portal.test';
export const SUPABASE = 'fixture-offline.supabase.co';
export const BUCKET = 'portmgr-voc-transit';
export const ids = { host: '11111111-1111-4111-8111-111111111111', pairing: '22222222-2222-4222-8222-222222222222',
  session: '33333333-3333-4333-8333-333333333333', controller: '44444444-4444-4444-8444-444444444444' };
export const encoder = new TextEncoder(), decoder = new TextDecoder();
export const DAY = 86_400_000;
export const now = () => new Date().toISOString();
export const cid = c => c.repeat(42) + '1';
export const DEV = cid('D'), BLOG = cid('B'), OPS = cid('O'), REMOTE_PROJECT = cid('R');
// The OPS project is what the portal reads the community (and so the device tabs) through.
export const projects = [
  { controlId: OPS, name: 'AgentsToZ-OPS', role: 'ops', kind: 'main', status: 'unknown', port: null, branch: 'main', actions: ['folder.open'] },
  { controlId: DEV, name: 'AgentsToZ_byCS', role: 'dev', kind: 'main', status: 'running', port: 4317, branch: 'main', actions: ['stop', 'folder.open'] },
  { controlId: BLOG, name: '블로그', kind: 'main', status: 'stopped', port: 5173, branch: 'main', actions: ['start', 'folder.open'] },
];
export const ATTACH = 'workroom-attach-v1';
export const BASE_FEATURES = ['workspace-v1', 'voc-v1', 'terminal-refs-v1', 'terminal-submission-v1', 'terminal-start-submission-v1'];
export const SESSION = '55555555-5555-4555-8555-555555555551';
export const DEVICE_REF = '0123456789abcdef';
export const DEVICE_SESSION = '55555555-5555-4555-8555-555555555599';

// ── bytes ─────────────────────────────────────────────────────────────────────────────────────────────
export const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
/** A real, decodable 8×8 RGB PNG: createImageBitmap has to read it. */
export function png() {
  const w = 8, h = 8, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 200; raw[o + 1] = x * 30; raw[o + 2] = y * 30; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export const PNG = png();
export const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
export const isImage = bytes => (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x89 && bytes[1] === 0x50);
/** The file part of a storage-js multipart upload (name "", filename "blob"). */
export function multipartFile(body, contentType) {
  const boundary = /boundary=([^;]+)/.exec(contentType || '')?.[1];
  if (!boundary) return body;
  const marker = Buffer.from('--' + boundary);
  let at = 0;
  for (;;) {
    const start = body.indexOf(marker, at);
    if (start < 0) return null;
    const headEnd = body.indexOf('\r\n\r\n', start);
    if (headEnd < 0) return null;
    const head = body.subarray(start, headEnd).toString();
    const next = body.indexOf(Buffer.concat([Buffer.from('\r\n'), marker]), headEnd);
    if (/filename=/.test(head)) return body.subarray(headEnd + 4, next);
    at = next;
  }
}

// ── the fake Mac ──────────────────────────────────────────────────────────────────────────────────────
export async function fixtureMac({ features = [...BASE_FEATURES, ATTACH], failAttach = null, community = false, launchUncertain = false, refuseIds = false, hostIds = ids } = {}) {
  const ids = hostIds;
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const state = { hostSequence: 0, deliveries: [], accepted: new Set(), started: [], inputs: [], receipts: new Map(), submissions: [],
    objects: new Map(), tokens: new Map(), uploads: [], deletes: [], storageCalls: [], jobs: new Map(), issues: [], received: [], minted: 0, sent: new Map(),
    consumed: new Set(), bound: new Map(), rebinds: [], releases: [] };
  const reply = async message => {
    state.hostSequence += 1;
    state.deliveries.push({ relaySequence: state.hostSequence, envelope: await encryptRemoteControlRelayEnvelope({
      key: state.hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId: ids.session,
        controllerId: ids.controller, sequence: state.hostSequence, expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      plaintext: encoder.encode(JSON.stringify(message)),
    }) });
  };
  const session = (id, targetId, agent = 'claude') => ({ id, targetId, agent, state: 'running', createdAt: new Date(Date.now() - 600_000).toISOString(), exitCode: null, cols: 100, rows: 28 });
  const run = async message => {
    if (message.type === 'controller.pair') {
      return reply({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: 'T'.repeat(43), hostName: '아젠투지1호 MacBook Pro',
        expiresAt: new Date(Date.now() + 29 * DAY).toISOString(), idleExpiresAt: new Date(Date.now() + 29 * DAY).toISOString(), projects, projectCount: projects.length, nextPage: null });
    }
    if (message.type === 'action.request') {
      const base = { type: 'action.result', actionId: message.actionId };
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return reply({ ...base, ok: true, supportedFeatures: features });
      if (message.action === 'projects.list') return reply({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return reply({ ...base, ok: true, workspaceRoots: [] });
      if (message.action === 'ops.status') return reply({ ...base, ok: true, ops: { state: 'ready', backend: 'app-data', pendingCount: 0, lastSavedAt: null, syncState: null } });
      return reply({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type !== 'terminal.request') return;
    const req = message.request, op = req.operation;
    const ok = body => reply({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
    const fail = error => reply({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
    // Another AgentsToZ's session, reached through this Mac.
    if (message.device) {
      const remote = [session(DEVICE_SESSION, REMOTE_PROJECT)];
      if (op === 'list') return ok(req.capabilities ? { sessions: remote, features: ['terminal-submission-v1'] } : { sessions: remote });
      if (op === 'read') return ok({ session: remote[0], chunks: [], nextCursor: req.after ?? 0, truncated: false, hasMore: false });
      return ok({ session: remote[0] });
    }
    const all = [session(SESSION, DEV), ...state.started];
    if (op === 'list') return ok(req.capabilities ? { sessions: all, features: ['terminal-submission-v1', 'terminal-start-submission-v1'] } : { sessions: all });
    if (op === 'read') return ok({ session: all.find(s => s.id === req.sessionId) ?? all[0], chunks: req.after ? [] : [{ seq: 1, text: '› 준비됨\r\n' }], nextCursor: 1, truncated: false, hasMore: false });
    if (op === 'resize' || op === 'input') { if (op === 'input') state.inputs.push(req.data); return ok({ session: all.find(s => s.id === req.sessionId) ?? all[0] }); }
    if (op === 'submission') {
      let sub;
      try { sub = normalizeWorkroomSubmission(req.submission); } catch (error) { state.issues.push('submission refused by the wire normalizer: ' + error.message); return fail('제출 내용을 확인하지 못했습니다.'); }
      const receipt = (id, extra = {}) => ({ id, storeId: 'store-fixture1', epoch: 'epoch-fixture1', revision: 1, state: 'written', ...extra });
      if (sub.phase === 'recent') return ok({ submissions: [] });
      if (sub.phase === 'status') { state.statusCalls = (state.statusCalls ?? 0) + 1; const found = state.receipts.get(sub.id); return found ? ok({ submission: found }) : fail('같은 호스트 저장소의 제출 기록을 확인하지 못했습니다. 자동 재전송하지 않습니다.'); }
      if (sub.phase !== 'single') return fail('이 테스트 Mac에는 없는 요청입니다.');
      // The Mac refuses the ids at begin (its own sentence, src/workroomRemoteAttachments.server.ts): nothing is prepared.
      if (refuseIds && (sub.attachments ?? []).length) { state.refused = (state.refused ?? 0) + 1; return fail('첨부 1개를 찾을 수 없거나 만료되었습니다 — 첨부를 다시 넣어 주세요. 작성 내용은 유지했습니다.'); }
      // Single use, as on the real Mac: a new request naming an id another written request consumed is refused.
      const reused = (sub.attachments ?? []).filter(name => state.consumed.has(name));
      if (reused.length && !state.receipts.has(sub.id)) return fail(`첨부 ${reused.length}개를 찾을 수 없거나 만료되었습니다 — 첨부를 다시 넣어 주세요. 작성 내용은 유지했습니다.`);
      const known = (sub.attachments ?? []).filter(id => [...state.jobs.values()].some(job => job.items.some(item => item.id === id)));
      if (known.length !== (sub.attachments ?? []).length) state.issues.push('a submission named an id this Mac never issued');
      state.submissions.push({ id: sub.id, launch: sub.launch ?? null, text: Buffer.from(sub.data, 'base64').toString(), attachments: sub.attachments ?? [] });
      for (const name of sub.attachments ?? []) state.consumed.add(name);
      if (sub.launch) {
        const created = session(`55555555-5555-4555-8555-5555555556${String(state.started.length).padStart(2, '0')}`, sub.launch.targetId, sub.launch.agent);
        state.started.push(created);
        const done = receipt(sub.id, { sessionId: created.id, targetId: created.targetId, agent: created.agent });
        // The first launch ran (its CLI is listed) but its answer was lost; its receipt still says write_started.
        if (launchUncertain && state.started.length === 1) { state.receipts.set(sub.id, { ...done, state: 'write_started' }); state.uncertainId = sub.id; return fail('터미널 응답을 확인하지 못했습니다. 입력은 전달되었을 수 있으므로 화면을 확인한 뒤 다시 시도하세요.'); }
        state.receipts.set(sub.id, done);
        return ok({ submission: done });
      }
      const done = receipt(sub.id);
      state.receipts.set(sub.id, done);
      return ok({ submission: done });
    }
    if (op === 'workspace') {
      try { normalizeMobileWorkspaceRequest(req); } catch (error) { state.issues.push(`${req.workspace?.action} refused by the wire normalizer: ${error.message}`); return fail('모바일 작업 요청 형식이 올바르지 않습니다.'); }
      const action = req.workspace.action;
      const ws = extra => ok({ kind: 'workspace', action, ...extra });
      if (action === 'workroom.status') return ws({ workroom: { sessionId: req.workspace.sessionId ?? SESSION, initialized: true, lastSavedAt: null, context: { usedPercent: null, observedAt: null, source: 'unavailable' }, save: { requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: '' } } });
      if (action === 'history.list') return ws({ history: { records: [], nextBefore: null } });
      if (action === 'community.status' || action === 'community.read') return ws({ community: { inside: community, roomId: '66666666-6666-4666-8666-666666666666', unread: 0,
        members: [{ name: '아젠투지1호 MacBook Pro', kind: 'ops', self: true }], devices: community ? [{ ref: DEVICE_REF, name: '아젠투지2호 Windows 데스크톱', kind: 'ops' }] : [], messages: [], nextSeq: 1 } });
      if (action === 'community.projects') return ws({ communityProjects: { deviceName: '아젠투지2호 Windows 데스크톱', opsTargetId: null, projects: [{ targetId: REMOTE_PROJECT, label: '원격 프로젝트' }], page: 0, hasMore: false, total: 1 } });
      if (action === 'attachments.receive') {
        const body = req.workspace.attachments;
        if (!projects.some(project => project.controlId === req.targetId)) state.issues.push('a receive for a project this Mac does not have');
        const job = { targetId: req.targetId, items: [] };
        for (const item of body.items) {
          const stored = state.objects.get(item.path);
          const issue = text => state.issues.push(`${item.name ?? item.kind}: ${text}`);
          if (!item.path.startsWith(ids.host + '/')) issue('the transit path is not under this Mac\'s host id');
          if (state.tokens.get(item.path) !== item.token) issue('the relayed token is not the one the bucket signed');
          let plain = null;
          if (!stored) issue('nothing was uploaded at that path');
          else { try { plain = Buffer.from(await decryptTransitBlob(stored, item.key, WORKROOM_REMOTE_ATTACHMENT_MAX_BYTES)); } catch { issue('the relayed key does not open the upload'); } }
          if (plain && await sha256Hex(plain) !== item.sha256) issue('sha256 mismatch');
          if (plain && plain.length !== item.bytes) issue('size mismatch');
          if (plain && item.kind === 'image' && !isImage(plain)) issue('a photo that is not an image');
          state.received.push({ kind: item.kind, name: item.name ?? null, plain });
          job.items.push({ kind: item.kind, name: item.name, plain, failed: !!failAttach && (item.name ?? '') === failAttach });
        }
        state.jobs.set(body.receiveId, job);
        return ws({ workroomAttachments: { receiveId: body.receiveId, items: body.items.map(() => ({ state: 'pending' })) } });
      }
      if (action === 'attachments.status') {
        const job = state.jobs.get(req.workspace.attachments.receiveId);
        if (!job) return fail('첨부 전달 기록을 찾지 못했습니다 — 첨부를 다시 넣어 주세요 (WORKROOM_ATTACH_NOT_FOUND)');
        return ws({ workroomAttachments: { receiveId: req.workspace.attachments.receiveId, items: job.items.map(item => {
          if (item.failed || !item.plain) return { state: 'failed', code: 'WORKROOM_ATTACH_HASH_MISMATCH', message: '파일이 전달 중에 손상되었습니다. 다시 넣어 주세요.', removed: false };
          if (!item.id) { item.id = 'wa_' + String(++state.minted).padStart(32, 'Z'); state.bound.set(item.id, job.targetId); }
          // removed:false — this fake Mac has no service_role: the phone deletes the transit object itself.
          return { state: 'ready', id: item.id, kind: item.kind, bytes: item.plain.length, lineBytes: 72, expiresInMs: 3_600_000, removed: false };
        }) } });
      }
      if (action === 'attachments.rebind') {
        const body = req.workspace.attachments;
        state.rebinds.push({ targetId: req.targetId, ids: body.ids });
        return ws({ workroomAttachments: { receiveId: body.receiveId, items: body.ids.map(name => {
          if (!state.bound.has(name) || state.consumed.has(name)) return { state: 'failed', code: 'WORKROOM_ATTACH_NOT_FOUND', message: 'Mac에서 이 첨부를 찾지 못했습니다. 다시 넣어 주세요.', removed: true };
          state.bound.set(name, req.targetId);
          return { state: 'ready', id: name, kind: 'file', bytes: 10, lineBytes: 72, expiresInMs: 3_600_000, removed: true };
        }) } });
      }
      if (action === 'attachments.release') {
        const body = req.workspace.attachments;
        for (const name of body.ids) { state.releases.push(name); state.bound.delete(name); }
        return ws({ workroomAttachments: { receiveId: body.receiveId, items: body.ids.map(() => ({ state: 'failed', code: 'WORKROOM_ATTACH_RELEASED', message: '첨부를 뺐습니다.', removed: true })) } });
      }
      return fail('이 테스트 Mac에는 없는 요청입니다.');
    }
    return fail('이 테스트 Mac에는 없는 요청입니다.');
  };
  const rpc = {
    portmgr_is_member: () => true,
    portmgr_remote_control_claim_pairing: async args => {
      const peer = await importRemoteControlRelayPublicKey(args.p_controller_public_key);
      state.hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'controller-to-host', usages: ['decrypt'] });
      state.hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'host-to-controller', usages: ['encrypt'] });
      return [{ session_id: ids.session, controller_id: ids.controller, host_id: ids.host, host_name: '아젠투지1호 MacBook Pro', host_public_key: hostPublicKey,
        host_public_key_fingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey), approval_state: 'pending', expires_at: new Date(Date.now() + 29 * DAY).toISOString() }];
    },
    portmgr_remote_control_session_status: () => [{ session_id: ids.session, controller_id: ids.controller, approval_state: 'approved', host_enabled: true,
      host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), revoked_at: null, host_last_seen_at: now() }],
    portmgr_remote_control_controller_send_message: async args => {
      const envelope = { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
        controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at, nonce: args.p_nonce, ciphertext: args.p_ciphertext };
      if (state.accepted.has(envelope.messageId)) return [{ accepted: true }];
      state.accepted.add(envelope.messageId);
      await run(JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: state.hostReceive, envelope }))));
      return [{ accepted: true }];
    },
    portmgr_remote_control_controller_receive_messages: args => state.deliveries.filter(d => d.relaySequence > Number(args.p_after_relay_seq))
      .map(({ relaySequence, envelope }) => ({ relay_seq: String(relaySequence), message_id: envelope.messageId, session_id: envelope.sessionId,
        controller_id: envelope.controllerId, sender_sequence: String(envelope.sequence), envelope_expires_at: envelope.expiresAt, nonce: envelope.nonce, ciphertext: envelope.ciphertext })),
    portmgr_remote_control_controller_ack_messages: () => 0,
  };
  /** The transit bucket, in memory: upload, sign, delete, list. */
  const storage = async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    state.storageCalls.push(`${method} ${url.pathname}`);
    const sign = `/storage/v1/object/sign/${BUCKET}/`, object = `/storage/v1/object/${BUCKET}/`;
    if (method === 'POST' && url.pathname.startsWith(sign)) {
      const path = decodeURIComponent(url.pathname.slice(sign.length));
      const token = `fixture.${crypto.randomUUID().replaceAll('-', '')}.sig`;
      state.tokens.set(path, token);
      return route.fulfill({ json: { signedURL: `/object/sign/${BUCKET}/${path}?token=${token}` } });
    }
    if (method === 'POST' && url.pathname.startsWith(object)) {
      const path = decodeURIComponent(url.pathname.slice(object.length));
      // Playwright leaves a multipart Blob out of postData: the page's own copy of what it sent (below) is the body.
      const body = state.sent.get(path) ?? multipartFile(request.postDataBuffer() ?? Buffer.alloc(0), request.headers()['content-type']);
      state.objects.set(path, body);
      state.uploads.push({ path, body });
      return route.fulfill({ json: { Key: `${BUCKET}/${path}`, Id: crypto.randomUUID() } });
    }
    if (method === 'DELETE' && url.pathname === `/storage/v1/object/${BUCKET}`) {
      const prefixes = request.postDataJSON()?.prefixes ?? [];
      for (const path of prefixes) { state.objects.delete(path); state.deletes.push(path); }
      return route.fulfill({ json: prefixes.map(name => ({ name })) });
    }
    if (method === 'POST' && url.pathname === `/storage/v1/object/list/${BUCKET}`) return route.fulfill({ json: [] });
    return route.fulfill({ status: 400, json: { message: 'unexpected storage call' } });
  };
  const pairingUrl = query => buildRemoteControlRelayPairingUrl(`${PAGE}/remote/`, {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId: ids.host, pairingId: ids.pairing,
    pairingSecret: Buffer.alloc(32, 7).toString('base64url'), hostPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString(),
  }).replace('/remote/#', `/remote/${query}#`);
  return { rpc, storage, pairingUrl, state };
}

export async function openPortal(browser, engineName, viewport, { touch = true, fixture = {}, root, dialogs = 'accept' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch && engineName === 'chromium', serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  handleDialogs(page, dialogs);
  await page.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  const mac = await fixtureMac(fixture);
  // What the page actually uploads: Playwright does not expose a multipart Blob in postData, so the page hands the bytes it is
  // about to send (the FormData's Blob, as is) to the test before the request leaves. The request itself still goes out.
  await page.exposeFunction('__transitUpload', (pathname, b64) => { mac.state.sent.set(decodeURIComponent(pathname.replace(/^\/storage\/v1\/object\/portmgr-voc-transit\//, '')), Buffer.from(b64, 'base64')); });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async function (input, init) {
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const body = init?.body;
        if (/\/storage\/v1\/object\/portmgr-voc-transit\//.test(url) && !/\/object\/sign\//.test(url) && body instanceof FormData) {
          for (const [, value] of body.entries()) if (value instanceof Blob && value.size) {
            const bytes = new Uint8Array(await value.arrayBuffer());
            let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            await window.__transitUpload(new URL(url).pathname, btoa(text));
          }
        }
      } catch { /* a test instrument never stops the page */ }
      return original.apply(this, arguments);
    };
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    // A blob: URL carries the page's origin; it is the photo thumbnail, served by the browser itself.
    if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue();
    if (url.origin === PAGE) {
      const path = resolve(root, '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      if (!path.startsWith(root + '/')) return route.abort();
      const file = Bun.file(path);
      return await file.exists() ? route.fulfill({ body: Buffer.from(await file.arrayBuffer()), contentType: file.type }) : route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname === SUPABASE) {
      if (url.pathname.startsWith('/storage/v1/')) return mac.storage(route);
      const rpcName = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } });
      if (rpcName && mac.rpc[rpcName]) return route.fulfill({ json: await mac.rpc[rpcName](route.request().postDataJSON() ?? {}) });
      return route.fulfill({ json: [] });
    }
    foreign.push(url.origin); return route.abort();
  });
  await page.goto(mac.pairingUrl('?tab=workroom'));
  await page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 30_000 });
  return { context, page, errors, foreign, mac };
}
