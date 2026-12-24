// The fake Mac of the phone layout (tests/remote-phone-layout.e2e.mjs), moved here unchanged so the journey runner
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
export const OPS = cid('O'), LONG = cid('L'), BLOG = cid('B'), UNBROKEN = cid('U');
// The first four projects are the 홈 tab's recent rows; the unbroken snake_case name is the one that widened the page.
export const projects = [
  { controlId: OPS, name: 'AgentsToZ-OPS', role: 'ops', kind: 'main', status: 'unknown', port: null, branch: 'main',
    actions: ['folder.open', 'agent.claude', 'agent.codex'] },
  { controlId: LONG, name: 'AgentsToZ_byCS · 휴대폰워크룸레이아웃점검용아주긴프로젝트이름', role: 'dev', kind: 'main', status: 'running',
    port: 4317, branch: 'codex/remote-workroom-layout_0123456789abcdef', actions: ['stop', 'folder.open', 'agent.claude', 'agent.codex'] },
  { controlId: BLOG, name: '블로그', kind: 'main', status: 'stopped', port: 5173, branch: 'main', actions: ['start', 'folder.open', 'agent.claude'] },
  { controlId: UNBROKEN, name: 'ExampleRepo_ab_super_long_unbreakable_identifier_0123456789abcdefghijklmnop', kind: 'main', status: 'stopped',
    port: 3000, actions: ['start', 'folder.open'] },
];
// No `conversations-v1`: no phone screen uses it since 「저장된 Codex 대화」 was removed (phone audit 2026-11-08).
export const FEATURES = ['workspace-v1', 'workroom-threads-v1', 'workroom-history-v1', 'voc-v1', 'voc-inbox-v1', 'terminal-refs-v1', 'tester-v1', 'terminal-submission-v1', 'terminal-start-submission-v1'];
export const SESS = { long: '55555555-5555-4555-8555-555555555551', ops: '55555555-5555-4555-8555-555555555552', blog: '55555555-5555-4555-8555-555555555553' };
export const sessions = () => [
  { id: SESS.long, targetId: LONG, agent: 'claude', state: 'running', createdAt: new Date(Date.now() - 3_600_000).toISOString(), exitCode: null, cols: 100, rows: 28 },
  { id: SESS.ops, targetId: OPS, agent: 'codex', state: 'running', createdAt: new Date(Date.now() - 600_000).toISOString(), exitCode: null, cols: 100, rows: 28 },
  // An ended session keeps 「종료된 세션 보기」 in the list, as it does on a real Mac until dismissed.
  { id: SESS.blog, targetId: BLOG, agent: 'agy', state: 'exited', createdAt: new Date(Date.now() - 7_200_000).toISOString(), exitCode: 0, cols: 100, rows: 28 },
];
export const screen = '> 휴대폰 화면에서 워크룸 레이아웃을 확인합니다.\r\n\r\n'
  + Array.from({ length: 18 }, (_, i) => `  line ${i + 1}: 출력 내용 ${'가나다라마바사 '.repeat(3)}\r\n`).join('') + '\r\n› ';
export const community = () => ({ inside: true, roomId: '66666666-6666-4666-8666-666666666666', unread: 0,
  members: [{ name: '아젠투지1호 MacBook Pro', kind: 'ops', self: true }, { name: '아젠투지2호 Windows 데스크톱', kind: 'ops', self: false }],
  devices: [{ ref: '0123456789abcdef', name: '아젠투지2호 Windows 데스크톱', kind: 'ops' }, { ref: 'fedcba9876543210', name: '아젠투지3호 Mac mini 거실', kind: 'ops' }],
  messages: [], nextSeq: 1 });
export const workroomStatus = (sessionId, usedPercent = 42) => ({ sessionId, initialized: true, lastSavedAt: null, context: { usedPercent, observedAt: now(), source: 'claude-statusline' },
  save: { requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: '' } });

/** `pagedProjects`: the Mac lists two projects first and its second page fails once (RATE_LIMITED), then answers 3 s late —
 *  the portal's automatic sweep retries that page while a session may be open (w7 review). */
/** `activity`: the Mac advertises terminal-activity-v1 and answers its snapshot from `state.activity` (2026-11-30). An array
 * is that snapshot from the start: the overview takes its first look the moment the list arrives, before a case gets control. */
/** `agentsList: false`: a Mac that refuses 「에이전트」 (agents.list), so 홈 shows the older Workroom feed instead. */
export async function fixtureMac({ pagedProjects = false, nativeLivePush = false, activity = false, agentsList = true,
  hostIds = ids, hostLabel = '아젠투지1호 MacBook Pro', withoutCommunity = false } = {}) {
  const ids = hostIds;
  const keys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  // `failSend`: the relay send RPC fails at the network level (the phone keeps the request and sends it once later).
  // w11: `chunks` — the terminal output (a test appends to it); `exited` — sessions the Mac reports as ended;
  // `launchHide` — how many list answers after a launch leave the new session out; `submissionDelayMs` — a whole-request
  // submission answered late; `dropSubmission` — its answer is lost (the receive RPC fails from then on, `failReceive`);
  // `silentSubmission` — the Mac writes it but never answers it, nor a status read of it (reads keep working), so the
  // phone's own uncertain-result wait (60 polls, ~60 s) is what ends the send: a genuinely unknown outcome.
  const state = { hostSequence: 0, deliveries: [], accepted: new Set(), started: [], inputs: [], reads: 0, resizes: [], failSend: false, page1: 0,
    chunks: [{ seq: 1, text: screen }], exited: new Set(), launchHide: 0, submissionDelayMs: 0, dropSubmission: false, silentSubmission: false, failReceive: false,
    receipts: new Map(), submissions: [], hidden: new Map(), saidSearches: [], report:null, reportOpened:new Set(), reportRequests:[], reportTasks:[],
    activity: Array.isArray(activity) ? activity : [], activityReads: 0, inputRequests: 0, failInput: '', ops: [],
    // r9 「마지막 답만」: what this Mac's CLI recorded as the last answer — a reply object, null (none), or 'old' (an older Mac).
    lastReply: null, replyRequests: [],
    // r11 「대화」: the Mac's turn record for `workroom.turns` — a conversation object, or 'old' (an older Mac refuses it).
    conversation: { turns: [], earlier: 0 }, conversationRuntime: false, conversationRequests: [],
    // M3 v5: a Mac that answers `workroom.turns.v5` (only with conversationRuntime === true), its clock lead over the
    // phone in ms, and the board's live record (null: the board no longer knows the session).
    conversationLive: false, macClockLead: 0, live: null,
    // 「압축」 (tp-*): the Claude statusline's used % this Mac reports in `workroom.status`, and how many status reads it answered.
    contextPercent: 42, statusReads: 0,
    // 「지금 기억하기」 (workroom.save): the Mac admits it and answers 'saving' at once; saveDelayMs holds that answer back (the
    // window in which the footer's own 세션 종료 is off). The next status reads name that request as saved.
    saveDelayMs: 0, saves: [],
    // 「변경 보기」 (2026-12-07): every file/change read the phone asked for, in order.
    fileRequests: [] };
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
      return reply({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: 'T'.repeat(43), hostName: hostLabel,
        expiresAt: new Date(Date.now() + 29 * DAY).toISOString(), idleExpiresAt: new Date(Date.now() + 29 * DAY).toISOString(),
        projects: pagedProjects ? projects.slice(0, 2) : projects, projectCount: projects.length, nextPage: pagedProjects ? 1 : null });
    }
    if (message.type === 'action.request') {
      const base = { type: 'action.result', actionId: message.actionId };
      if (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended') return reply({ ...base, ok: true, supportedFeatures: FEATURES });
      if (message.action === 'projects.list' && pagedProjects) {
        if ((message.page ?? 0) === 0) return reply({ ...base, ok: true, projects: projects.slice(0, 2), page: 0, projectCount: projects.length, nextPage: 1 });
        state.page1 += 1;
        if (state.page1 === 1) return reply({ ...base, ok: false, error: { code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.' } });
        setTimeout(() => void reply({ ...base, ok: true, projects: projects.slice(2), page: 1, projectCount: projects.length, nextPage: null }), 3_000);
        return;
      }
      if (message.action === 'projects.list') return reply({ ...base, ok: true, projects, page: message.page ?? 0, projectCount: projects.length, nextPage: null });
      if (message.action === 'workspace-roots.list') return reply({ ...base, ok: true, workspaceRoots: [] });
      if (message.action === 'ops.status') return reply({ ...base, ok: true, ops: { state: 'ready', backend: 'app-data', pendingCount: 0, lastSavedAt: null, syncState: null } });
      // 「실행」 is refused: the red alert with 「오류 정보 복사」 and the two VOC buttons is what is measured.
      return reply({ ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } });
    }
    if (message.type === 'terminal.request') {
      const req = message.request; const op = req.operation; state.ops.push(op);
      const ok = body => reply({ type: 'terminal.result', requestId: req.requestId, ok: true, body });
      const fail = error => reply({ type: 'terminal.result', requestId: req.requestId, ok: false, error });
      const all = [...sessions(), ...state.started].map(item => state.exited.has(item.id) ? { ...item, state: 'exited', exitCode: 0 } : item);
      const hiding = id => { const left = state.hidden.get(id) ?? 0; if (left > 0) state.hidden.set(id, left - 1); return left > 0; };
      const list = op === 'list' ? all.filter(item => !hiding(item.id)) : all;
      if (op === 'start') {
        // 「작업 시작」 without a request: a plain start, answered with the new session.
        const created = { id: `55555555-5555-4555-8555-5555555555${String(state.started.length).padStart(2, '0')}`, targetId: req.targetId, agent: req.agent,
          state: 'running', createdAt: now(), exitCode: null, cols: req.cols ?? 100, rows: req.rows ?? 28 };
        state.started.push(created);
        return ok({ session: created });
      }
      if (op === 'input' && state.failInput) { state.inputRequests += 1; return fail(state.failInput); }
      if (op === 'input') { state.inputRequests += 1; state.inputs.push(req.data); state.onInput?.(req.data); return ok({ session: list.find(item => item.id === req.sessionId) ?? list[0] }); }
      if (op === 'list') return ok(req.capabilities ? { sessions: list, features: ['terminal-submission-v1', 'terminal-start-submission-v1', ...(activity ? ['terminal-activity-v1'] : [])] } : { sessions: list });
      if (op === 'activity' && activity && req.waitMs === 0) { state.activityReads += 1; return ok({ activity: state.activity }); }
      if (op === 'read') {
        state.reads += 1;
        if (state.readReplyGate) await state.readReplyGate;
        const session = list.find(item => item.id === req.sessionId) ?? list[0];
        const scoped = state.chunksBySession?.get(req.sessionId);
        const source = (scoped ?? state.chunks).filter(chunk => chunk.seq > (req.after ?? 0));
        const chunks = scoped ? source.slice(0,1) : source;
        return ok({ session, chunks, nextCursor: chunks.at(-1)?.seq ?? req.after ?? 0, truncated: false, hasMore: chunks.length < source.length });
      }
      if (op === 'submission') {
        const sub = req.submission;
        const receipt = (id, extra = {}) => ({ id, storeId: 'store-fixture1', epoch: 'epoch-fixture1', revision: 1, state: 'written', ...extra });
        if (sub.phase === 'recent') return ok({ submissions: [] });
        if (state.trackSubmissionWrites && sub.phase !== 'status') state.unexpectedSubmissionWrite = sub.phase;
        if (sub.phase === 'status' && state.silentSubmission) return;
        if (sub.phase === 'status') { const found = state.receipts.get(sub.id); return found ? ok({ submission: found }) : fail('같은 호스트 저장소의 제출 기록을 확인하지 못했습니다. 자동 재전송하지 않습니다.'); }
        if (sub.phase !== 'single') return fail('이 테스트 Mac에는 없는 요청입니다.');
        state.submissions.push({ id: sub.id, launch: sub.launch ?? null, text: Buffer.from(sub.data, 'base64').toString() });
        if (sub.launch) {
          // A launch receipt names the new session; the answer carries no `session` (the panel finds it by listing).
          const created = { id: `55555555-5555-4555-8555-5555555556${String(state.started.length).padStart(2, '0')}`, targetId: sub.launch.targetId, agent: sub.launch.agent,
            state: 'running', createdAt: now(), exitCode: null, cols: sub.launch.cols, rows: sub.launch.rows };
          state.started.push(created);state.hidden.set(created.id, state.launchHide);
          const done = receipt(sub.id, { sessionId: created.id, targetId: created.targetId, agent: created.agent });
          state.receipts.set(sub.id, done);
          return ok({ submission: done });
        }
        // M3 C7: `submissionState` — the receipt's state (default written); `onSubmission` — the Mac records the request.
        const done = receipt(sub.id, state.submissionState ? { state: state.submissionState } : {});
        state.receipts.set(sub.id, done);
        state.onSubmission?.(sub);
        if (state.silentSubmission) return;
        if (state.dropSubmission) { state.failReceive = true; return; }
        if (state.submissionDelayMs) { setTimeout(() => void ok({ submission: done }), state.submissionDelayMs); return; }
        return ok({ submission: done });
      }
      if (op === 'resize') { state.resizes.push({ sessionId: req.sessionId, cols: req.cols, rows: req.rows }); return ok({ session: list.find(item => item.id === req.sessionId) ?? list[0] }); }
      if (op === 'workspace') {
        const action = req.workspace.action;
        const ws = extra => ok({ kind: 'workspace', action, ...extra });
        if (action === 'said.list') {
          state.saidSearches.push({targetId: req.targetId, query: req.workspace.query});
          return ws({ records: [], source: 'local' });
        }
        if (action === 'workroom.status') {
          state.statusReads += 1;
          const status = workroomStatus(req.workspace.sessionId ?? SESS.long, state.contextPercent);
          const saved = state.saves.at(-1);
          return ws({ workroom: saved ? { ...status, lastSavedAt: now(), save: { requestId: saved, state: 'saved', localSaved: true, backupSaved: true, message: '' } } : status });
        }
        if (action === 'workroom.save') {
          const saving = { ...workroomStatus(req.workspace.sessionId ?? SESS.long, state.contextPercent), save: { requestId: req.requestId, state: 'saving', localSaved: false, backupSaved: false, message: '' } };
          const admit = () => { state.saves.push(req.requestId); return ws({ workroom: saving }); };
          if (state.saveDelayMs) { setTimeout(() => void admit(), state.saveDelayMs); return; }
          return admit();
        }
        if (action === 'workroom.reply') {
          state.replyRequests.push({ sessionId: req.workspace.sessionId, targetId: req.targetId });
          if (state.lastReply === 'old') return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
          return ws({ reply: state.lastReply });
        }
        if (['workroom.turns','workroom.turns.v2','workroom.turns.v3','workroom.turns.v4','workroom.turns.v5'].includes(action)) {
          state.conversationRequests.push({ action, sessionId: req.workspace.sessionId, targetId: req.targetId, ...(req.workspace.latestOnly ? {latestOnly: true} : {}) });
          const data = state.conversationsBySession?.get(req.workspace.sessionId) ?? state.conversation;
          if (data === 'old' || (action !== 'workroom.turns' && !state.conversationRuntime) ||
              (action === 'workroom.turns.v4' && state.conversationRuntime === 'v3') ||
              (action === 'workroom.turns.v5' && (state.conversationRuntime !== true || !state.conversationLive))) return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
          // A v4 Mac refuses the unknown key, as the real request normalizer does.
          if (action !== 'workroom.turns.v5' && req.workspace.latestOnly !== undefined) return fail('모바일 작업 요청 형식이 올바르지 않습니다.');
          const pending = action === 'workroom.turns.v4' || action === 'workroom.turns.v5';
          let turns = data.turns.map(({runtime, runtimePending, ...turn}) => ({
            ...turn, ...(action !== 'workroom.turns' && runtime ? {runtime} : {}),
            ...(pending && runtimePending ? {runtimePending} : {}),
          }));
          let earlier = data.earlier;
          if (req.workspace.latestOnly && turns.length > 1) { earlier += turns.length - 1; turns = turns.slice(-1); }
          const conversation = action === 'workroom.turns.v5'
            ? {turns, earlier, now: Date.now() + state.macClockLead, live: typeof state.live === 'function' ? state.live() : state.live}
            : {...data, turns, earlier};
          return ws({ conversation });
        }
        if (action === 'workroom.threads.list') return ws({threads:{threads:[],nextThreadId:null}});
        if (action === 'changes.list' || action === 'changes.read' || action === 'files.list' || action === 'files.read') {
          state.fileRequests.push({ action, targetId: req.targetId });
          if (action.endsWith('.list')) return ws({ files: { entries: [{ id: 'c'.repeat(64), label: 'src/app.ts', staged: 'unchanged', worktree: 'modified' }], more: false } });
          return ws({ files: { content: { label: 'src/app.ts', state: 'ready', text: '@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d', truncated: false } } });
        }
        if (action === 'voice') {
          (state.voiceActions??=[]).push(req.workspace.voice?.action);
          if(req.workspace.voice?.action==='capabilities')return ws({voice:{configured:false,model:'gpt-realtime-2.1',voice:'marin'}});
        }
        if (action === 'workroom.threads.reports') {
          const {threadId,consent,notificationMac,push}=req.workspace.thread;
          state.reportRequests.push({threadId,consent,notificationMac,targetId:req.targetId});
          if(push?.operation==='status'&&nativeLivePush)return ws({threads:{push:{state:'enabled',mac:'a'.repeat(64)}}});
          if (!threadId) {
            const report=state.report;
            if(!report||state.reportOpened.has(report.threadId))return ws({threads:{reports:[]}});
            const {text,agent,sessionId,...summary}=report;
            return ws({threads:{reports:[summary]}});
          }
          if (threadId!==state.report?.threadId||(notificationMac?notificationMac!=='a'.repeat(64):req.targetId!==state.report?.targetId)) return fail('보고 대상을 확인하세요.');
          if (consent) state.reportOpened.add(threadId);
          return ws({threads:{report:state.report}});
        }
        if((action==='workroom.threads.read'&&req.workspace.thread.threadId===state.report?.threadId)||action==='workroom.threads.create'){
          const report=state.report;
          const init=action==='workroom.threads.create';
          if(init)state.reportTasks.push(req.workspace.thread);
          const thread={id:init?req.requestId:report.threadId,title:init?req.workspace.thread.text:report.title,agent:'claude',
            sessionId:init?null:report.sessionId,state:init?'starting':'completed',revision:1,createdAt:now(),updatedAt:now()};
          const messages=init?[]:[{id:'fixture_report_result',seq:1,role:'assistant',kind:'result',text:report.text,at:now(),delivery:'recorded'}];
          return ws({threads:{thread,messages,nextBefore:null}});
        }
        if (action === 'history.list') return ws({ history: { records: [], nextBefore: null } });
        if (action === 'community.status' || action === 'community.read') return ws({ community: withoutCommunity ? {...community(),devices:[]} : community() });
        if (action === 'voc.inbox') return ws({ vocInbox: { total: 0, unreadable: 0, items: [] } });
        // 「에이전트」 on 홈: three Workrooms and two other apps' agents, with the longest project, title and branch.
        if (action === 'agents.list' && !agentsList) return fail('Mac 앱 업데이트 필요 — 에이전트 목록을 지원하지 않습니다.');
        if (action === 'agents.list') {
          const row = (ref, kind, projectId, project, agent, surface, state, title, branch, ageSeconds, open) => ({ ref, kind, projectId, project, agent, surface, state, title, branch, ageSeconds, open });
          const long = projects[1];
          return ws({ agents: { rows: [
            row(SESS.long, 'workroom', LONG, long.name, 'claude', 'workroom', 'needs-answer', '휴대폰 워크룸 레이아웃을 점검하고 긴 이름이 줄바꿈되는지 확인하는 아주 긴 대화 제목입니다 (390px에서 두 줄로 잘려야 함)', long.branch, 40, 'workroom'),
            row('ag_' + 'a'.repeat(32), 'external', LONG, long.name, 'codex', 'cmux', 'working', 'ExampleRepo_ab_super_long_unbreakable_identifier_0123456789abcdefghijklmnop_refactor', 'feature/super_long_unbreakable_branch_name_0123456789abcdefghijklmnopqrstu', 90, 'window'),
            row(SESS.ops, 'workroom', OPS, 'AgentsToZ-OPS', 'codex', 'workroom', 'working', null, 'main', 120, 'workroom'),
            row(SESS.blog, 'workroom', BLOG, '블로그', 'claude', 'workroom', 'idle', '새 글 초안', 'main', 3600, 'workroom'),
            row('ag_' + 'b'.repeat(32), 'external', BLOG, '블로그', 'claude', 'background', 'idle', null, null, 7200, 'screen'),
          ] } });
        }
        // 「에이전트 화면」: a long text screen for any row (the longest rows wrap; the view keeps the newest at the bottom).
        if (action === 'agents.screen') return ws({ agentScreen: { status: 'text', truncated: true, capturedAt: now(),
          lines: Array.from({ length: 60 }, (_, i) => i % 7 ? `${i} ● 작업 중 — ExampleRepo_super_long_unbreakable_identifier_0123456789abcdefghij` : String(i)) } });
        // 「주간 잔여」 and 「기기 전체 브리핑」 on 홈: three CLIs, agy with three buckets — the longest weekly line.
        if (action === 'usage.weekly') return ws({ weeklyUsage: [
          { provider: 'claude', buckets: [{ label: '주간', remainingPercent: 63, resetsAt: null }], checkedAt: now(), source: 'statusline', connected: true },
          { provider: 'codex', buckets: [{ label: '주간', remainingPercent: 18.5, resetsAt: null }], checkedAt: now(), source: 'live', connected: true },
          { provider: 'agy', buckets: [{ label: 'Gemini', remainingPercent: 80, resetsAt: null }, { label: 'Claude/GPT', remainingPercent: 45, resetsAt: null }, { label: '추가 한도', remainingPercent: 100, resetsAt: null }],
            checkedAt: now(), source: 'live', connected: true },
        ] });
        return fail('이 테스트 Mac에는 없는 요청입니다.');
      }
      return fail('이 테스트 Mac에는 없는 요청입니다.');
    }
  };
  const rpc = {
    portmgr_is_member: () => true,
    // Four pinned prompts: three chips and 「+1」, with two short titles that must stay readable.
    portmgr_prompt_guides_read: () => ({ success: true, revision: 'r1', entries: [
      { id: 'g1', title: 'VOC 처리', body: 'VOC를 처리해 주세요', pinned: true, updatedAt: now() },
      { id: 'g2', title: '깃허브 최신화 후 테스트까지 한번에 진행하는 아주 긴 프롬프트 제목', body: '최신화', pinned: true, updatedAt: now() },
      { id: 'g3', title: '세션 기억하기', body: '기억', pinned: true, updatedAt: now() },
      { id: 'g4', title: '리뷰', body: '리뷰해 주세요', pinned: true, updatedAt: now() },
    ] }),
    portmgr_remote_control_claim_pairing: async args => {
      const peer = await importRemoteControlRelayPublicKey(args.p_controller_public_key);
      state.hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'controller-to-host', usages: ['decrypt'] });
      state.hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: keys.privateKey, peerPublicKey: peer,
        sessionId: ids.session, controllerId: ids.controller, direction: 'host-to-controller', usages: ['encrypt'] });
      return [{ session_id: ids.session, controller_id: ids.controller, host_id: ids.host, host_name: hostLabel, host_public_key: hostPublicKey,
        host_public_key_fingerprint: await fingerprintRemoteControlRelayPublicKey(hostPublicKey), approval_state: 'pending',
        expires_at: new Date(Date.now() + 29 * DAY).toISOString() }];
    },
    // Approved at once: the SAS step is not what this test is about.
    portmgr_remote_control_session_status: () => [{ session_id: ids.session, controller_id: ids.controller, approval_state: 'approved',
      host_enabled: true, host_expires_at: new Date(Date.now() + 29 * DAY).toISOString(), session_expires_at: new Date(Date.now() + 29 * DAY).toISOString(),
      revoked_at: null, host_last_seen_at: now() }],
    portmgr_remote_control_controller_send_message: async args => {
      const envelope = { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
        controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at,
        nonce: args.p_nonce, ciphertext: args.p_ciphertext };
      if (state.accepted.has(envelope.messageId)) return [{ accepted: true }];
      const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({key:state.hostReceive, envelope})));
      if (state.holdScreenRead && message.type === 'terminal.request' && message.request.operation === 'read') {
        state.holdScreenRead.started = true;
        await state.holdScreenRead.release;
        return 'screen-read-network-loss';
      }
      state.accepted.add(envelope.messageId);
      await run(message);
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
  return { rpc, pairingUrl, state, ids };
}

// The 프로젝트 tab reads synced tables; one device, no selection yet, so its device picker opens by itself.
export const DEVICE = '77777777-7777-4777-8777-777777777777';
export const tables = {
  portmgr_devices: [{ id: DEVICE, name: '아젠투지1호 MacBook Pro', last_push_at: now() }],
  portmgr_ports: [
    { id: 'p1', device_id: DEVICE, device_name: '아젠투지1호 MacBook Pro', name: '블로그', port: 5173, folder_path: '/Users/x/blog', favorite: false },
    { id: 'p2', device_id: DEVICE, device_name: '아젠투지1호 MacBook Pro', name: 'ExampleRepo_ab_super_long_unbreakable_identifier_0123456789abcdefghijklmnop', port: null, folder_path: '/Users/x/ExampleRepo', favorite: false },
  ],
  // 북마크: three bookmarks in one category draw three list rows; four categories fill the landscape rail.
  portmgr_portal_items: ['클로드', '노트북LM', '퍼플렉시티'].map((name, index) => ({ id: `item-${index}`, device_id: '__shared__', name, type: 'web',
    url: `https://example.com/${index}`, path: null, category: 'cat-ai', description: null, pinned: false, visit_count: index, last_visited: null, created_at: now() })),
  portmgr_portal_categories: [['cat-ai', 'AI 도구', 'purple'], ['cat-dev', '개발', 'blue'], ['cat-work', '업무', 'green'], ['cat-folder', '폴더', 'amber']]
    .map(([id, name, color], order) => ({ id, device_id: '__shared__', name, color, order })),
};

/** In-page measurements, installed before the app runs. Everything is measured against the device's own width
 *  (`W`), never innerWidth. */
export function installLayoutProbe() {
  const shown = el => {
    if (!el.isConnected || el.closest('[hidden]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect(); return r.width > 0.5 && r.height > 0.5;
  };
  const name = el => {
    if (!el) return 'nothing';
    const id = el.getAttribute?.('data-testid');
    const text = (el.innerText || el.getAttribute?.('aria-label') || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${text ? ` "${text}"` : ''}`;
  };
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const hitsSelf = el => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { ok: !!hit && (hit === el || el.contains(hit) || (el.labels && [...el.labels].some(label => label.contains(hit)))), hit: name(hit) };
  };
  const VIEW = '[data-testid="workroom-session-view"]';
  /** Where `selector` is drawn, what a finger at its centre hits: 'covered' (the session view), 'absent'/'hidden', or the
   *  element that took the tap. */
  const coveredBy = selector => {
    const el = [...document.querySelectorAll(selector)].find(shown);
    if (!el) return document.querySelector(selector) ? 'hidden' : 'absent';
    const r = el.getBoundingClientRect();
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    return hit?.closest(VIEW) ? 'covered' : name(hit);
  };
  /** What of `el` can be seen: its box clipped by every ancestor that clips (a sideways chip row, a scrolling list). */
  const clippedBox = el => {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const c = node.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, c.left); right = Math.min(right, c.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }
    }
    return { left, top: Math.max(top, 0), right, bottom: Math.min(bottom, innerHeight) };
  };
  window.__layout = {
    name, box, shown, hitsSelf, coveredBy, clippedBox,
    /** Where the navigation starts over the page column: its top as a bottom bar, the bottom of the screen when it is a rail
     *  beside the page (a short landscape touch screen — real-device QA 2026-11-10, H2). */
    navFloor() {
      const nav = [...document.querySelectorAll('nav.workspace-navigation')].find(shown);
      if (!nav) return innerHeight;
      const n = nav.getBoundingClientRect(), page = document.querySelector('main.remote-shell')?.getBoundingClientRect();
      return page && (n.right <= page.left + 0.5 || n.left >= page.right - 0.5) ? innerHeight : n.top;
    },
    /** The session view and what it leaves of the page. */
    sessionView() {
      const view = document.querySelector(VIEW);
      if (!view) return null;
      const surface = view.querySelector('.ai-terminal-surface');
      const screen = view.querySelector('.ai-terminal-screen');
      const composer = view.querySelector('textarea[aria-label="워크룸 입력"]');
      return {
        view: box(view), surface: surface ? box(surface) : null, screen: screen ? box(screen) : null, composer: composer && shown(composer) ? box(composer) : null,
        role: view.getAttribute('role'), modal: view.getAttribute('aria-modal'), title: view.querySelector('.ai-terminal-current-label')?.textContent ?? '',
        focusInside: view.contains(document.activeElement),
        header: coveredBy('.remote-header'), hostTabs: coveredBy('.remote-host-tabs'), nav: coveredBy('nav.workspace-navigation'), dock: coveredBy('[data-testid="voice-dock-call"]'),
      };
    },
    /** What the 원격 작업 overview shows of a session: rows, and no terminal or session composer of its own. */
    overview() {
      const content = document.querySelector('.remote-workroom-content');
      const rows = [...document.querySelectorAll('.remote-workroom-content .ai-terminal-session-list [role=tab]')].map(row => ({
        id: row.getAttribute('data-session-id'), text: row.textContent.replace(/\s+/g, ' ').trim(), height: row.getBoundingClientRect().height,
        focused: row === document.activeElement }));
      return { rows, active: name(document.activeElement), surface: !!content?.querySelector('.ai-terminal-surface'), xterm: document.querySelectorAll('.xterm').length,
        composer: document.querySelectorAll('textarea[aria-label="워크룸 입력"]').length, view: !!document.querySelector(VIEW) };
    },
    docWidth: () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    /** Controls under `selectors` smaller than 44px. A checkbox counts through its label (the label is what a finger
     *  hits); a native-looking select in desktop WebKit ignores min-height (iOS honours it), so it is only noted. */
    smallTargets(selectors, webkitEngine) {
      const small = [], noted = [];
      const seen = new Set();
      for (const scope of selectors.flatMap(selector => [...document.querySelectorAll(selector)])) {
        for (const el of scope.querySelectorAll('button, select, summary, [role=tab], input[type=checkbox], input[type=radio], a[href]')) {
          if (seen.has(el) || !shown(el) || el.matches('.sr-only, .xterm-helper-textarea')) continue;
          seen.add(el);
          if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue;
          const r = el.getBoundingClientRect();
          if (el.matches('input[type=checkbox], input[type=radio]')) {
            const label = el.closest('label');
            const l = label?.getBoundingClientRect();
            if (!l || l.height < 43.5 || r.width < 19.5) small.push(`${name(el)} ${Math.round(r.width)}x${Math.round(r.height)} in a ${l ? Math.round(l.height) : 0}px label`);
            continue;
          }
          if (webkitEngine && el.tagName === 'SELECT') {
            const style = getComputedStyle(el);
            if ((style.appearance || style.webkitAppearance) !== 'none') { noted.push(`${name(el)} ${Math.round(r.height)}px (native select)`); continue; }
          }
          if (r.height < 43.5 || r.width < 43.5) small.push(`${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
      }
      return { small, noted };
    },
  };
}

export async function openPortal(browser, engineName, viewport, { touch = true, fixture = {}, root, dialogs = 'accept' } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch && engineName === 'chromium', serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [], foreign = [];
  page.on('pageerror', error => errors.push(error.message));
  handleDialogs(page, dialogs);
  await page.addInitScript(installLayoutProbe);
  if(fixture.nativeLivePush)await page.addInitScript(()=>{
    window.fixtureLivePush=null;
    window.fixtureLiveAcks=[];
    window.webkit={messageHandlers:{agentstozLivePush:{postMessage:async request=>{
      if(request.operation==='pending')return window.fixtureLivePush;
      if(request.operation==='ack'){
        window.fixtureLiveAcks.push(request);
        if(window.fixtureLivePush?.report===request.report&&window.fixtureLivePush?.mac===request.mac)window.fixtureLivePush=null;
        return true;
      }
      return null;
    }}}};
  });
  await page.addInitScript(() => {
    const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86_400;
    const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
    const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
    if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
  });
  const mac = await fixtureMac({...fixture,withoutCommunity:!!fixture.secondReadingHost});
  const secondMac = fixture.secondReadingHost ? await fixtureMac({withoutCommunity:true,hostLabel:'읽기용 다른 Mac',
    hostIds:{host:'11111111-1111-4111-8111-111111111112',pairing:'22222222-2222-4222-8222-222222222223',
      session:'33333333-3333-4333-8333-333333333334',controller:'44444444-4444-4444-8444-444444444445'}}) : null;
  const secondMacIds=new Set(Object.values(secondMac?.ids??{}));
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
      const args=rpcName?(route.request().postDataJSON()??{}):{};
      const receiver=secondMac&&[args.p_host_id,args.p_pairing_id,args.p_session_id,args.p_controller_id].some(id=>secondMacIds.has(id))?secondMac:mac;
      if (rpcName === 'portmgr_remote_control_controller_send_message' && receiver.state.failSend) return route.abort('failed');
      if (rpcName === 'portmgr_remote_control_controller_receive_messages' && receiver.state.failReceive) return route.abort('failed');
      if (rpcName && receiver.rpc[rpcName]) {
        const result = await receiver.rpc[rpcName](args);
        if (result === 'screen-read-network-loss') return route.abort('failed');
        return route.fulfill({json:result});
      }
      const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : '';
      if (route.request().method() === 'GET' && tables[table]) {
        const other = { id: '77777777-7777-4777-8777-777777777778', name: '아젠투지2호 Windows', last_push_at: now() };
        const entries = fixture.secondSavedDevice && table === 'portmgr_devices' ? [...tables[table], other]
          : fixture.secondSavedDevice && table === 'portmgr_ports' ? [...tables[table], {
            id: 'p3', device_id: other.id, device_name: other.name, name: '다른 기기 프로젝트', port: 5174,
            folder_path: '/fixture/device-b/project', favorite: false,
          }] : tables[table];
        return route.fulfill({ json: entries });
      }
      return route.fulfill({ json: [] });
    }
    foreign.push(url.origin); return route.abort();
  });
  for(const target of secondMac?[secondMac,mac]:[mac]){
    await page.goto(target.pairingUrl('?tab=workroom'));
    await page.waitForFunction(() => document.querySelector('[data-testid="remote-connection-state"]')?.textContent === '연결됨', null, { timeout: 30_000 });
  }
  return { context, page, errors, foreign, mac, secondMac };
}
