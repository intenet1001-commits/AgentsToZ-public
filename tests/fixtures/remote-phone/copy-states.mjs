import {remoteTerminalRequestRefusal} from '../../../src/remoteControlTerminalProtocol';
// The fake Mac of the phone copy states (tests/remote-copy-states.e2e.mjs), moved here unchanged so the journey runner
// (scripts/perf/journeys/scenarios/phone.mjs) drives the same Mac. Only additions: openPortal takes the portal build (`root`)
// and its dialog handling (`dialogs`), and fixtureMac takes the relay ids it answers to (`hostIds`).
import { resolve } from 'node:path';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../../../src/remoteControlProtocol.ts';
import { buildRemoteControlRelayPairingUrl, REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../../../src/remoteControlRelayContract.ts';
import { decryptRemoteControlRelayEnvelope, deriveRemoteControlRelaySessionKey, encryptRemoteControlRelayEnvelope, exportRemoteControlRelayPublicKey, fingerprintRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair, importRemoteControlRelayPublicKey } from '../../../src/remoteControlRelayCrypto.ts';

export const PAGE = 'https://portal.test';
export const SUPABASE = 'fixture-offline.supabase.co';
export const ids = { host: '11111111-1111-4111-8111-111111111111', pairing: '22222222-2222-4222-8222-222222222222',
  session: '33333333-3333-4333-8333-333333333333', controller: '44444444-4444-4444-8444-444444444444' };
export const encoder = new TextEncoder(), decoder = new TextDecoder();
export const DAY = 86_400_000;
export const SESSION_ID = '55555555-5555-4555-8555-555555555555';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function project(extra = {}) {
  return { controlId: 'C'.repeat(43), name: '테스트 프로젝트', port: 4317, kind: 'main', status: 'stopped',
    actions: ['start', 'folder.open', 'localhost.open', 'git.pull'], ...extra };
}

// `hostIds` (opt.hostIds): the relay ids this Mac answers to; the module's fixed ids by default.
export async function fixtureMac(opt = {}, { hostIds = ids } = opt) {
  const ids = hostIds;
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  const proj = project(opt.project);
  const firstPage = opt.initialCatalogIncomplete ? [project({controlId: 'D'.repeat(43), name: '첫 페이지 프로젝트'})] : [proj];
  const projects = opt.initialCatalogIncomplete ? [...firstPage, proj] : firstPage;
  const state = { hostSend: null, hostReceive: null, hostSequence: 0, deliveries: [], accepted: new Map(), messages: [],
    approval: opt.approval ?? 'approved', hostLastSeenAt: () => new Date().toISOString(), listDelayMs: 0,
    capabilityFailures: opt.capabilityFailures ?? 0, extendedFailures: opt.extendedFailures ?? 0, memberHangMs: 0, memberChecks: 0,
    community: opt.community ? { unread: 0, sent: [], ...opt.community } : null,
    // 「모든 OPS에 묻기」 (opt.asks: the Mac's newest cards). Without it this Mac predates the actions and refuses them.
    asks: opt.asks ? { list: [...opt.asks], sent: [], failNext: '' } : null, posts: [] };
  const roomPostDevice = ref => state.community?.devices?.find(device => device.ref === ref)?.name.replace(/^아젠투지/, '') ?? '2호';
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
  // Replies keep their order: a delayed reply holds the ones behind it, like the Mac answering one at a time.
  let chain = Promise.resolve();
  const later = (ms, message) => { chain = chain.then(() => sleep(ms)).then(() => reply(message)); return chain; };
  // `state.replyDelayMs`: a Mac that answers after its own poll (cold-path-timeline); 0 answers at once, as before.
  const now = message => { chain = chain.then(() => state.replyDelayMs ? sleep(state.replyDelayMs) : undefined).then(() => reply(message)); return chain; };
  const run = async message => {
    state.messages.push(message);
    if (message.type === 'controller.pair') {
      return now({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: 'T'.repeat(43), hostName: '테스트 Mac',
        expiresAt: new Date(Date.now() + 29 * DAY).toISOString(), idleExpiresAt: new Date(Date.now() + 29 * DAY).toISOString(),
        projects: firstPage, projectCount: projects.length, nextPage: opt.initialCatalogIncomplete ? 1 : null });
    }
    if (message.type === 'action.request') {
      const base = { type: 'action.result', actionId: message.actionId };
      // A probe that fails on the Mac's side (not 「unsupported」) leaves the features unknown on the phone.
      if (message.action.startsWith('protocol.capabilities') && state.capabilityFailures > 0) {
        state.capabilityFailures -= 1;
        return now({ ...base, ok: false, error: { code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.' } });
      }
      if (message.action === 'protocol.capabilities') return now({ ...base, ok: true, supportedFeatures: opt.features ?? [] });
      // Without `extendedFeatures` this fake is a Mac that predates the extended manifest (it refuses the read).
      if (message.action === 'protocol.capabilities.extended' && opt.extendedFeatures) {
        if (state.extendedFailures > 0) {
          state.extendedFailures -= 1;
          return now({ ...base, ok: false, error: { code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.' } });
        }
        return now({ ...base, ok: true, supportedFeatures: opt.extendedFeatures });
      }
      if (message.action === 'projects.list') {
        const page = message.page ?? 0;
        if (state.failProjectList || (state.requireFirstPage && page !== 0)) {
          return now({ ...base, ok: false, error: { code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.' } });
        }
        state.requireFirstPage = false;
        if (state.refreshCatalog) {
          const {nextPage, ops} = state.refreshCatalog;
          if (page === 0) return now({ ...base, ok: true, projects: [project({controlId:'D'.repeat(43),name:'첫 페이지 프로젝트'})], page, projectCount: nextPage ? 2 : 1, nextPage: nextPage ? 1 : null });
          await nextPage;
          return now({ ...base, ok: true, projects: ops ? [proj] : [], page, projectCount: ops ? 2 : 1, nextPage: null });
        }
        const more = opt.initialCatalogIncomplete && page === 0;
        return now({ ...base, ok: true, projects: more ? firstPage : [proj], page, projectCount: projects.length, nextPage: more ? 1 : null });
      }
      if (message.action === 'workspace-roots.list') return now({ ...base, ok: true, workspaceRoots: [] });
      if (message.action === 'ops.status') return now({ ...base, ok: true, ops: opt.ops ?? { state: 'ready', backend: 'app-data', pendingCount: 0, lastSavedAt: null, syncState: null } });
      if (message.action === 'ops.memory.pending') return now({ ...base, ok: true, opsCandidates: opt.opsCandidates });
      if (['start', 'folder.open', 'localhost.open', 'git.pull'].includes(message.action)) return now({ ...base, ok: true, project: proj });
      return now({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const op = message.request.operation;
      const ok = body => ({ type: 'terminal.result', requestId: message.request.requestId, ok: true, body });
      if (op === 'list') {
        const primary = { id: SESSION_ID, targetId: proj.controlId, agent: 'claude', state: 'running',
          createdAt: new Date(Date.now() - 60_000).toISOString(), exitCode: null, cols: 80, rows: 24 };
        const body = ok({ sessions: opt.sessions ? opt.sessions(primary) : opt.withSession ? [primary] : [] });
        if (state.listDelayMs) { void later(state.listDelayMs, body); return; }
        return now(body);
      }
      // The paired Mac's community gate refused: the Mac sends only the sentence (terminal.result carries no code).
      if (op === 'workspace' && opt.communityError && String(message.request.workspace?.action).startsWith('community.')) {
        return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: opt.communityError });
      }
      const askAction = op === 'workspace' ? message.request.workspace?.action : null;
      if (askAction === 'bots.chat' && !opt.botChat) return now(remoteTerminalRequestRefusal());
      if (askAction === 'bots.chat' && opt.botChat) {
        const result = await opt.botChat(message.request.workspace.botChat, message.request.requestId);
        return now(result.error
          ? {type:'terminal.result',requestId:message.request.requestId,ok:false,error:result.error}
          : ok({kind:'workspace',action:'bots.chat',botChat:result}));
      }
      // 「진행 알림」 (src/requestAlerts.ts): a Mac with opt.requestAlerts records each registration; an older Mac refuses it.
      if (askAction === 'request.alerts') {
        if (!opt.requestAlerts) return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '모바일 작업 요청 형식이 올바르지 않습니다.' });
        const body = message.request.workspace.requestAlerts;
        state.requestAlerts = [...(state.requestAlerts ?? []), body];
        const watching = body.off ? 0 : state.requestAlerts.filter(item => item.device === body.device && item.watch).length;
        return now(ok({ kind: 'workspace', action: 'request.alerts', requestAlerts: { watching, screen: 'on', devices: 1 } }));
      }
      if (askAction === 'room.tasks') {
        const requests = message.request.workspace.taskIds;
        const matching = [...new Map(state.posts.filter(p => requests.includes(p.postId) && p.text !== state.pendingRoomTaskText
          && (p.postMode === 'task' || p === state.implicitRoomTask)).map(post=>[post.postId,post])).values()];
        return now(ok({ kind: 'workspace', action: 'room.tasks', roomTasks: matching.map(post => ({
          requestId: post.postId, device: post.postMode === 'task' ? roomPostDevice(post.deviceRef) : '선임',
          at: Date.now(), label: '완료', settled: true,
          result: post.postMode === 'task' ? `${roomPostDevice(post.deviceRef)}의 원래 요청 작업이 끝났습니다.` : '선임이 원래 질문에 답했습니다.',
        })) }));
      }
      // 전체방 post (P3). Without opt.roomPost this Mac predates it and refuses it as a real older Mac does; with it, the Mac
      // routes (here: records) the post and answers a question with its cards or a task with a receipt.
      if (askAction === 'room.post') {
        const fail = error => now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error });
        if (!opt.roomPost || !state.asks) return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
        const { postId, text, postMode, deviceRef } = message.request.workspace;
        if(deviceRef&&state.rejectDeviceRoomPost)return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
        state.posts.push({ postId, text, postMode, ...(deviceRef?{deviceRef}:{}) });
        if(deviceRef&&state.roomDeviceAckLost===deviceRef){
          state.roomDeviceAckLost=null;
          return fail('작업 접수 응답이 끊겼습니다.');
        }
        if(!deviceRef&&postMode==='task'&&state.roomHallTaskAckLost===text){
          state.roomHallTaskAckLost=null;
          return fail('작업 접수 응답이 끊겼습니다.');
        }
        if (postMode === 'task' || opt.roomTaskAckLost && !text.startsWith('@')) {
          if (postMode === 'ask' && opt.roomTaskAckLost && !text.startsWith('@')) {
            state.implicitRoomTask = state.posts.at(-1);
            return fail('작업 접수 응답이 끊겼습니다.');
          }
          return now(ok({ kind: 'workspace', action: 'room.post', roomPost: { mode: 'task', device: roomPostDevice(deviceRef), requestId: postId } }));
        }
        const a = state.asks;
        if (!a.list.some(card => card.fanoutId === postId)) {
          a.list.unshift({ fanoutId: postId, question: text.replace(/^(@\S+\s+)+/, ''), at: Date.now(), label: '답 0/1 · 기다리는 중', tone: 'pending', settled: false, canResend: false,
            devices: [{ name: '아젠투지2호', label: '처리 중', tone: 'pending' }], skipped: [] });
          a.list = a.list.slice(0, 3);
        }
        if (state.roomQuestionAckLost?.text === text) {
          a.nextRead = state.roomQuestionAckLost;
          state.roomQuestionAckLost = null;
          return fail('질문 접수 응답이 끊겼습니다.');
        }
        return now(ok({ kind: 'workspace', action: 'room.post', communityAsks: { asks: a.list } }));
      }
      if (askAction === 'community.ask' || askAction === 'community.asks') {
        const fail = error => now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error });
        if (!state.asks) return fail('지원하지 않는 모바일 작업입니다.');
        const a = state.asks;
        const exact = askAction === 'community.asks' ? message.request.workspace.fanoutId : null;
        if(exact&&(!opt.roomPost||a.rejectExact))return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
        if(exact&&a.holdExact?.id===exact)await a.holdExact.wait;
        if(exact&&a.wrongExact)return now(ok({kind:'workspace',action:askAction,communityAsks:{asks:[a.wrongExact]}}));
        if (askAction === 'community.asks' && a.nextRead) {
          const read = a.nextRead;
          a.nextRead = null;
          read.started();
          await read.wait;
        }
        if (askAction === 'community.ask') {
          const { fanoutId, question } = message.request.workspace;
          a.sent.push({ fanoutId, question });
          if (a.failNext) { const said = a.failNext; a.failNext = ''; return fail(said); }
          if (!a.list.some(card => card.fanoutId === fanoutId)) {
            a.list.unshift({ fanoutId, question, at: Date.now(), label: '답 0/1 · 기다리는 중', tone: 'pending', settled: false, canResend: false,
              devices: [{ name: '아젠투지2호', label: '처리 중', tone: 'pending' }], skipped: [] });
            a.list = a.list.slice(0, 3);
          }
        }
        const asks=exact?[...a.list,...a.older??[]].filter(record=>record.fanoutId===exact):a.list;
        return now(ok({ kind: 'workspace', action: askAction, communityAsks: { asks } }));
      }
      // A Mac inside the community (opt.community): reads give what came after the cursor (five at most, oldest first,
      // like the host's trim), a send lands as this Mac's own line, and 「워크룸 열기」 asks for that device's projects.
      const community = op === 'workspace' && state.community && String(message.request.workspace?.action).startsWith('community.')
        ? message.request.workspace : null;
      if (community) {
        const c = state.community;
        if(community.devicePlatforms&&opt.legacyCommunityDevices)
          return now({type:'terminal.result',requestId:message.request.requestId,ok:false,error:'모바일 작업 요청 형식이 올바르지 않습니다.'});
        if (community.action === 'community.projects') {
          const projects=c.projectLists?.[community.deviceRef]??[];
          return now(ok({ kind: 'workspace', action: 'community.projects', communityProjects: { deviceName: c.devices.find(d => d.ref === community.deviceRef)?.name ?? '?',
            opsTargetId: null, projects, page: 0, hasMore: false, total: projects.length } }));
        }
        if (community.action === 'community.send') {
          c.sent.push(community.text);
          c.messages.push({ seq: c.messages.length + 1, from: '테스트 Mac / 아젠투지(OPS)', self: true, kind: 'message', text: community.text, at: new Date().toISOString() });
        }
        const after = Number(community.afterSeq ?? 0);
        const fresh = c.messages.filter(m => m.seq > after).slice(0, 5).map(({senderRef,...message})=>
          opt.attestMessageSenders&&community.messageDeviceRefs===true&&senderRef!==undefined?{...message,senderRef}:message);
        const devices=c.devices.map(({platform,opsReceiveReady,...device})=>({...device,
          ...(community.devicePlatforms&&platform?{platform}:{}),...(community.opsReceiverStatus&&opsReceiveReady?{opsReceiveReady}:{})}));
        // `inside: false` is a Mac that has not joined the community (it still answers the read, with no rooms).
        return now(ok({ kind: 'workspace', action: community.action, community: { inside: c.inside ?? true, roomId: c.inside === false ? null : '66666666-6666-4666-8666-666666666666',
          unread: c.unread, members: [], devices, messages: fresh, nextSeq: fresh.at(-1)?.seq ?? after } }));
      }
      if (op === 'workspace' && opt.thread) {
        const { action } = message.request.workspace;
        if (action === 'workroom.threads.list') return now(ok({ kind: 'workspace', action, threads: { threads: [opt.thread] } }));
        if (action === 'workroom.threads.read') return now(ok({ kind: 'workspace', action, threads: { thread: opt.thread, messages: [] } }));
      }
      // 「에이전트」 on 홈 (opt.agents: its rows). `state.agentsDelayMs`: a Mac slow to answer, like one woken from sleep.
      // `state.agentsRefuseTarget`: an id this Mac no longer issues (it restarted) — refused as the Mac's gateway does.
      if (op === 'workspace' && opt.agents && message.request.workspace?.action === 'agents.list') {
        if (state.agentsRefuseTarget && message.request.targetId === state.agentsRefuseTarget) {
          void later(state.agentsDelayMs ?? 0, { type: 'terminal.result', requestId: message.request.requestId, ok: false,
            error: '이 휴대폰에 허용된 프로젝트가 없습니다. Mac의 QR 원격제어에서 프로젝트를 허용하세요.' });
          return;
        }
        void later(state.agentsDelayMs ?? 0, ok({ kind: 'workspace', action: 'agents.list', agents: { rows: opt.agents() } }));
        return;
      }
      // This fixture represents a v1 host. Explicitly refuse v2 so the new phone exercises the compatible fallback.
      if (op === 'workspace' && opt.usageLimits && message.request.workspace?.action === 'usage.limits.v2') return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '지원하지 않는 모바일 작업입니다.' });
      // 사용량 (opt.usageLimits: its rows, or 'refuse' for an older Mac that does not know the action).
      if (op === 'workspace' && opt.usageLimits && message.request.workspace?.action === 'usage.limits') {
        if (opt.usageLimits === 'refuse') return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '지원하지 않는 모바일 작업입니다.' });
        return now(ok({ kind: 'workspace', action: 'usage.limits', usageLimits: opt.usageLimits() }));
      }
      // 자동화 (opt.automations: its list). An older Mac (usageLimits 'refuse') does not know it either.
      if (op === 'workspace' && message.request.workspace?.action === 'automation.list' && (opt.automations || opt.usageLimits === 'refuse')) {
        if (opt.usageLimits === 'refuse') return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '지원하지 않는 모바일 작업입니다.' });
        return now(ok({ kind: 'workspace', action: 'automation.list', automations: opt.automations() }));
      }
      if (op === 'workspace' && message.request.workspace?.action === 'automation.workroom' && opt.workroomSchedule) {
        const schedule=await opt.workroomSchedule(message.request.workspace.schedule,message.request.targetId);
        if(typeof schedule==='string')return now({type:'terminal.result',requestId:message.request.requestId,ok:false,error:schedule});
        return now(ok({kind:'workspace',action:'automation.workroom',schedule}));
      }
      // 통계 (opt.stats: its answer). An older Mac (usageLimits 'refuse') does not know it either.
      if (op === 'workspace' && message.request.workspace?.action === 'stats.week' && (opt.stats || opt.usageLimits === 'refuse')) {
        if (opt.usageLimits === 'refuse') return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '지원하지 않는 모바일 작업입니다.' });
        return now(ok({ kind: 'workspace', action: 'stats.week', stats: opt.stats() }));
      }
      // 「일시 중지」: the fake Mac pauses the named row (revision must match) and answers the fresh list.
      if (op === 'workspace' && opt.automations && message.request.workspace?.action === 'automation.pause') {
        const target = message.request.workspace.automation;
        state.paused = [...(state.paused ?? []), `${target.kind}:${target.id}:${target.revision}`];
        return now(ok({ kind: 'workspace', action: 'automation.pause', automations: opt.automations() }));
      }
      // An older Mac knows neither `usage.limits` nor the per-account weekly read.
      if (op === 'workspace' && opt.usageLimits === 'refuse' && message.request.workspace?.action === 'usage.weekly.accounts') {
        return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '지원하지 않는 모바일 작업입니다.' });
      }
      if (op === 'workspace' && opt.usageLimits && opt.usageLimits !== 'refuse' && message.request.workspace?.action === 'usage.limits') {
        return now(ok({ kind: 'workspace', action: 'usage.limits', usageLimits: opt.usageLimits() }));
      }
      if (op === 'workspace' && opt.usageLimits && message.request.workspace?.action === 'usage.weekly') {
        const at = new Date(Date.now() - 60_000).toISOString();
        return now(ok({ kind: 'workspace', action: 'usage.weekly', weeklyUsage: [
          { provider: 'claude', buckets: [{ label: '주간', remainingPercent: 52, resetsAt: null }], checkedAt: at, source: 'statusline', connected: true },
          { provider: 'codex', buckets: [{ label: '주간', remainingPercent: 8, resetsAt: null }], checkedAt: at, source: 'live', connected: true },
          { provider: 'agy', buckets: [], checkedAt: null, source: 'unavailable', connected: false }] }));
      }
      if (opt.withSession && op === 'read') return now(ok({ chunks: [], nextCursor: message.request.after ?? 0 }));
      if (opt.withSession && (op === 'resize' || op === 'input')) return now(ok({}));
      return now({ type: 'terminal.result', requestId: message.request.requestId, ok: false, error: '이 테스트 Mac에는 없는 요청입니다.' });
    }
  };
  const rpc = {
    portmgr_is_member: () => { state.memberChecks += 1; return true; },
    portmgr_remote_control_claim_pairing: async args => {
      const peer = await importRemoteControlRelayPublicKey(args.p_controller_public_key);
      state.hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'controller-to-host', usages: ['decrypt'] });
      state.hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'host-to-controller', usages: ['encrypt'] });
      return [{ session_id: ids.session, controller_id: ids.controller, host_id: ids.host, host_name: '테스트 Mac', host_public_key: hostPublicKey,
        host_public_key_fingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey), approval_state: 'pending',
        expires_at: new Date(Date.now() + 29 * DAY).toISOString() }];
    },
    portmgr_remote_control_session_status: () => [{ session_id: ids.session, controller_id: ids.controller, approval_state: state.approval,
      host_enabled: true, host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(),
      revoked_at: null, host_last_seen_at: state.hostLastSeenAt() }],
    portmgr_remote_control_controller_send_message: async args => {
      const envelope = { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
        controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at,
        nonce: args.p_nonce, ciphertext: args.p_ciphertext };
      if (state.accepted.has(envelope.messageId)) return [{ accepted: true }];
      state.accepted.set(envelope.messageId, envelope);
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
    pairingSecret: Buffer.alloc(32, 7).toString('base64url'), hostPublicKey, expiresAt: new Date(Date.now() + DAY).toISOString(),
  }).replace('/remote/#', `/remote/${query}#`);
  // opt.catalogDevices: the synced device rows (default one fresh 「테스트 Mac」); state.devicesGate: a promise the device list waits on.
  return { state, rpc, pairingUrl, noPairing: !!opt.noPairing, catalog: opt.catalog ?? null, catalogDevices: opt.catalogDevices ?? null };
}

export async function openPortal(browser, mac, { locale = 'ko-KR', viewport = { width: 390, height: 844 }, nativeFleet = false, nativeWork = false, nativeSavedWorkspace, nativeScreenMac = false, nativeCommunityPaired, nativeScreenWorkroom, nativeScreenRegistration = false, signedOut = false, root, dialogs: dialogHandling = 'accept' } = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', locale, timezoneId: 'Asia/Seoul' });
  const errors = [], dialogs = [];
  let answer = dialogHandling;
  const openPage = async url => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', async d => { dialogs.push({ type: d.type(), message: d.message() }); await (answer === 'accept' ? d.accept() : d.dismiss()); });
    await page.goto(url);
    return page;
  };
  // A phone without its 회원 login (2026-12-06): nothing is seeded, so the portal starts signed out.
  if (signedOut) await context.addInitScript(() => { window.__fixtureSignedOut = true; });
  await context.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (window.__fixtureSignedOut) return;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  if (nativeFleet) await context.addInitScript(() => {
    window.fleetAskMessages = [];
    window.webkit = { messageHandlers: { agentstozFleetAsk: { postMessage: action => window.fleetAskMessages.push(action) } } };
  });
  if (nativeWork || nativeSavedWorkspace !== undefined) await context.addInitScript(({portalOrigin, supabaseUrl, available, screenMac, community, work}) => {
    const handlers = { ...window.webkit?.messageHandlers };
    if (work) {
      window.remoteWorkMessages = [];
      handlers.agentstozRemoteWork = {postMessage: action => window.remoteWorkMessages.push(action)};
    }
    if (available !== undefined) {
      window.agentstozBundledPortal = {portalOrigin, supabaseUrl, supabaseAnonKey:'sb_publishable_fixture_saved_workspace'};
      window.savedWorkspaceMessages = [];
      window.savedWorkspaceChooserOK = true;
      window.alternateWorkspace = available;
      // The summary bridge also answers whether a community enrollment is stored (presence only); null = an app that does not say.
      if (screenMac || community !== null) window.agentstozWorkroomRegistrationSummary = true;
      // window.savedWorkspaceDelayMs: the app takes that long to answer (a case watches the guide while it waits).
      handlers.agentstozSavedWorkspaces = {postMessage: async message => {
        window.savedWorkspaceMessages.push(message);
        if (window.savedWorkspaceDelayMs) await new Promise(resolve => setTimeout(resolve, window.savedWorkspaceDelayMs));
        if (message === 'summary') return {alternateWorkspace:window.alternateWorkspace, screenMacRegistered:screenMac, ...(community === null ? {} : {communityMacPaired:community})};
        return message === 'available' ? available : window.savedWorkspaceChooserOK;
      }};
    }
    window.webkit = {messageHandlers:handlers};
  }, {portalOrigin:PAGE, supabaseUrl:`https://${SUPABASE}`, available:nativeSavedWorkspace, screenMac:nativeScreenMac, community:nativeCommunityPaired ?? null, work:nativeWork});
  // The iPhone app's Screen-registered Workroom bridge (design §4.5, contract (b)), as tests/bundled-portal-linked.e2e.mjs drives it:
  // `list` names the Macs; `open`, each `rpc` and its error follow window.__screenOpen / __screenRefusal / __screenReadOnly /
  // __screenRpcError (set per step by the case). Every call is kept in window.__screenCalls.
  if (nativeScreenWorkroom) await context.addInitScript(([portalOrigin, supabaseUrl, fixture]) => {
    window.agentstozBundledPortal = {portalOrigin, supabaseUrl, supabaseAnonKey:'sb_publishable_fixture_screen_workroom'};
    window.__agentstozScreenWorkroomV1 = true;
    window.__screenCalls = [];
    window.__screenOpen = 'refuse';
    window.__screenRefusal = 'not-enabled';
    window.__screenReadOnly = false;
    window.__screenRpcError = null;
    const sessionId = '33333333-3333-4333-8333-333333333333', controllerId = '44444444-4444-4444-8444-444444444444';
    const pairingSecret = btoa(String.fromCharCode(...new Uint8Array(32).fill(9))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const handlers = { ...window.webkit?.messageHandlers };
    handlers.agentstozScreenWorkroom = { async postMessage(message) {
      window.__screenCalls.push(JSON.parse(JSON.stringify(message)));
      if (message.op === 'list') return { v: 1, ok: true, macs: fixture.macs };
      if (message.op === 'close') return { v: 1, ok: true };
      if (message.op === 'open') {
        if (window.__screenOpen === 'refuse') return { v: 1, ok: false, reason: window.__screenRefusal };
        return { v: 1, ok: true, connectionId: 'conn_fixture_000000001', mode: 'new', sessionId: null,
          policy: { readOnly: window.__screenReadOnly, idleMs: 3_600_000, absoluteMs: 43_200_000 },
          pairing: { hostId: fixture.hostId, pairingId: '22222222-2222-4222-8222-222222222222', pairingSecret,
            hostPublicKey: fixture.hostPublicKey, expiresAt: new Date(Date.now() + 110_000).toISOString() } };
      }
      if (window.__screenRpcError && (!window.__screenRpcErrorMethod || window.__screenRpcErrorMethod === message.method))
        return { v: 1, ok: false, error: { code: window.__screenRpcError } };
      const expiresAt = new Date(Date.now() + 43_200_000).toISOString();
      if (message.method === 'claim') return { v: 1, ok: true, result: { sessionId, controllerId, hostId: fixture.hostId, hostName: fixture.macs[0].name,
        hostPublicKey: fixture.hostPublicKey, hostPublicKeyFingerprint: fixture.hostPublicKeyFingerprint, approvalState: 'pending', expiresAt } };
      if (message.method === 'status') return { v: 1, ok: true, result: { sessionId, controllerId, approvalState: 'approved', hostEnabled: true,
        hostExpiresAt: expiresAt, sessionExpiresAt: expiresAt, revokedAt: null, hostLastSeenAt: new Date().toISOString() } };
      if (message.method === 'receive') return { v: 1, ok: true, result: [] };
      return { v: 1, ok: true, result: null };
    } };
    window.webkit = { messageHandlers: handlers };
  }, [PAGE, `https://${SUPABASE}`, nativeScreenWorkroom]);
  if (nativeScreenRegistration) await context.addInitScript(() => {
    window.screenRegistrationMessages = [];
    const handlers = { ...window.webkit?.messageHandlers };
    handlers.agentstozScreenMacs = { postMessage: action => window.screenRegistrationMessages.push(action) };
    window.webkit = { messageHandlers: handlers };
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
      const headers = {
        'access-control-allow-origin': PAGE,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'apikey, authorization, content-type, x-client-info',
      };
      // Model the cross-origin fixture endpoint explicitly, including on WebKit's preflight.
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const fulfillJson = json => route.fulfill({ json, headers });
      const name = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      if (name === 'portmgr_is_member' && mac.state.memberHangMs) {
        mac.state.memberChecks += 1;
        await sleep(mac.state.memberHangMs);
        return fulfillJson(true).catch(() => {});
      }
      if (name && mac.rpc[name]) return fulfillJson(await mac.rpc[name](route.request().postDataJSON() ?? {}));
      if (url.pathname === '/auth/v1/user') return fulfillJson({ id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' });
      // The synced project catalog (프로젝트·폴더 tab), when a case gives one: one device and its rows.
      if (mac.catalog && url.pathname === '/rest/v1/portmgr_devices') {
        if (mac.state.devicesGate) await mac.state.devicesGate;
        return fulfillJson(mac.catalogDevices ?? [{ id: 'dev-1', name: '테스트 Mac', last_push_at: new Date().toISOString() }]).catch(() => {});
      }
      if (mac.catalog && url.pathname === '/rest/v1/portmgr_ports') return fulfillJson(mac.catalog.map((row, i) => ({ id: `p-${i}`, device_id: 'dev-1', device_name: '테스트 Mac', port: null, ...row })));
      return fulfillJson([]);
    }
    return route.abort();
  });
  const page = await openPage(mac.noPairing ? `${PAGE}/remote/?tab=workroom` : mac.pairingUrl('?tab=workroom'));
  return { context, page, openPage, errors, dialogs, answer: value => { answer = value; } };
}
