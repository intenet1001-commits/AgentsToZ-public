/**
 * Journey scoring (M6-DESIGN §1.8 「데스크톱 (J3)」) — the desktop fake API overlay for the App build.
 *
 * One fake per run, registered on the run's context with `context.route` after the runner's catch-all (so it matches
 * first, on every page of the context: the main window, the Workroom pop-out and any window the app opens). It answers
 * only the App's `/api/*` routes a desktop journey calls; anything else falls through to the runner's fence, which counts
 * it as `unmocked` (404). It never reaches the sidecar (3001), Supabase, a relay or a CLI.
 *
 * Counts (MacCounts): `inputs` (terminal input/keys/paste), `submissions` (submit), `started` (start/restart),
 * `resumes` (a history `resume.execute`), `resizes`. `firstSendAt` is the epoch ms of the first input, submission,
 * start or resume. The first start is answered; any later one is refused with 500 (「시작 1회 허용」) and still counted,
 * so the runner reports it as send-count.
 *
 * The restart model here is the fake's own (J3): `restart({kind})` gives the activity a new bootId, forgets the sessions
 * and the in-memory turn file lists a real host loses with its process, and keeps the saved conversations (the history).
 * M5's host modules (journal, turn store) are not run here (M6 J9): a variant that needs them declares the `m5host` feature.
 */
import {createHash} from 'node:crypto';
import {portalLocalMetadataFingerprint} from '../../../../src/portalLocalMetadata.ts';
import {AGENT_RUNTIME_PROTOCOL_VERSION} from '../../../../src/agentRuntimeProtocol.ts';

export const FAKE_MARK = Symbol.for('agentstoz.m6.fake');

/** The path-bound worktree target ID the App computes for a worktree (App.tsx openProjectTerminal). */
export const worktreeTargetId = (projectId, path) => `rwt_${createHash('sha256').update(`agentstoz-runtime-worktree-v1\0${projectId}\0${path}`).digest('hex').slice(0, 48)}`;

const ESC = '\x1b[';
/** A plausible CLI screen (generic text, as the rail fixture's). */
export const FAKE_SCREEN = [
  `${ESC}2m~/fixture/m2-fixture · main${ESC}0m`, '',
  `${ESC}1m> 로그인 오류 문구를 정리해 줘${ESC}0m`, '',
  `${ESC}36m●${ESC}0m Read ${ESC}2msrc/auth/LoginForm.tsx${ESC}0m`,
  '  오류 문구를 한 곳에 모으고 테스트를 더했습니다.', '',
].join('\r\n') + '\r\n';

const fresh = value => structuredClone(value);

/**
 * App background reads and writes no desktop journey depends on (status chips, memory, usage, tester, voice…). The fake
 * names each one and refuses it the way the rail fixture and the M4 e2e refuse an unmodelled route (503 「fixture
 * blocked」), so the App behaves as it does in those e2e. A route not listed here or answered above is unmocked.
 */
export const BACKGROUND_ROUTES = Object.freeze(new Set([
  'POST /api/agent-runtime/beeper', 'POST /api/agent-dialogue/manage', 'POST /api/remote-control/status',
  'POST /api/agent-runtime/computer-use', 'POST /api/agent-runtime/model-auto', 'POST /api/agent-runtime/weekly-usage',
  'GET /api/agentstoz-use/workroom-navigation', 'GET /api/project-memory/hermes-adapter', 'GET /api/workspace-leases/orphans',
  'GET /api/sdk-project/catalog', 'POST /api/common-memory/project-names', 'POST /api/common-memory/updates',
  'GET /api/project-memory/auto-checkpoint/status', 'GET /api/context-usage', 'POST /api/upgrade-status',
  'POST /api/last-git-activity', 'GET /api/control-profile/status', 'POST /api/agent-runtime/tester',
  'POST /api/what-i-said/guides/list', 'POST /api/repository-workflow/status', 'POST /api/git-branch-hygiene',
  'POST /api/find-worktree-port', 'POST /api/check-port-status', 'POST /api/agent-runtime/generic-clis',
  'POST /api/agent-runtime/terminals/accounts', 'POST /api/agent-runtime/workroom-browser',
]));
/** Terminal operations of the same kind (the effort chip): refused as above. */
const BACKGROUND_TERMINAL_OPS = Object.freeze(new Set(['effort']));
const bootIdOf = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The read-only defaults every App page asks for while it starts (rail fixture + M4 e2e tables). */
function defaultValues(spec) {
  return {
    'GET /api/ports': spec.projects,
    'GET /api/portal': {},
    'GET /api/workspace-roots': [{id: 'root1', name: 'fixture', path: '/fixture'}],
    'GET /api/health': {status: 'ok'},
    'GET /api/onboarding/status': {stage: 'complete'},
    'GET /api/last-visits': {},
    'GET /api/last-git-activity': {},
    'GET /api/check-ports-batch': {success: true, results: []},
    'POST /api/check-ports-batch': {success: true, results: []},
    'GET /api/voc/access': {blocked: false},
    'GET /api/voc': {items: []},
    'GET /api/browser-profiles': {profiles: []},
    'GET /api/orca-worktrees': {success: true, worktrees: []},
    'GET /api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
    'POST /api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
    'GET /api/cleanup-stale-worktrees': {success: true, removed: []},
    'POST /api/cleanup-stale-worktrees': {success: true, removed: []},
    'GET /api/client-errors': {ok: true, items: []},
    'POST /api/client-errors': {ok: true, items: []},
    'POST /api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
    'POST /api/portal/safety-lease/release': {released: true},
    'GET /api/agent-runtime/terminals/access': {connections: []},
    'GET /api/agent-runtime/terminals/memory': {jobs: []},
    'POST /api/agent-runtime/terminals/memory': {jobs: []},
    'GET /api/agent-dialogue/control': {success: true, inside: false, deviceId: 'fixture-device', devices: [], unread: 0, lastMessageAt: null},
    'POST /api/agent-dialogue/control': {success: true, inside: false, deviceId: 'fixture-device', devices: [], unread: 0, lastMessageAt: null},
    'GET /api/agent-runtime/voice-settings': {supported: true, configured: false, model: 'fixture', checkedAt: null, checkedModel: null},
    'GET /api/agent-runtime/hermes-variants': {checked: false, sessions: [], items: []},
    'POST /api/agent-runtime/hermes-variants': {checked: false, sessions: [], items: []},
    'GET /api/agent-runtime/workroom-teams': {teams: []},
    'POST /api/agent-runtime/workroom-teams': {teams: []},
    'GET /api/agent-runtime/workroom-schedules': {success: true, enabled: false, snapshot: null, problem: '', schedules: [], runs: []},
    'GET /api/ai-usage/codex': {rateLimits: null},
    'POST /api/ports': {success: true},
    'POST /api/ports/merge': {success: true},
    'POST /api/workspace-roots': {success: true},
    // The project detail's provider-app and platform-account rows (empty, as tests/app-language-ui.mjs answers them).
    'POST /api/code-app-launch-options': {success: true, options: []},
    'POST /api/agent-runtime/platform-cli': {accounts: [], deviceDefaults: {}},
    ...(spec.values ?? {}),
  };
}

/**
 * The fake's world. `spec`:
 *  - projects: `/api/ports` entries; worktrees: {[projectId]: [{path, branch, is_main}]} for `/api/list-git-worktrees`.
 *  - sessions: live sessions [{id, targetId, agent, state?, keepAcrossRestart?}] (the last mark is the fake's own and is
 *    never sent); activity: {[sessionId]: {state, turn?, since?}} (each `since` fixed once).
 *  - turnChanges: {[sessionId]: {startedAt, files:[{path, added, deleted}]}} (answered after the session's turn ended, with
 *    the turn's real start — the `working` since before it ended).
 *  - diffRows: rows for a turn diff in the host's shape ({t, o?, n?, s}); history: {records(state), turns(conversationId), resumed}.
 *  - startFrom: {projectId, newRoot} for the quick-worktree popover and the 「새 세션」 sheet's 시작 위치.
 *  - expectStart: {agent, targetId?(state)} names the started session `journey-start-<agent>-ok` (or `-wrong`).
 *  - defaultAgent, storage: localStorage set before any page (desktopFake).
 */
export function createDesktopWorld(spec) {
  const state = {
    boot: 1,
    cursor: 1,
    // `keepAcrossRestart` is the fake's own mark, never sent: the App's session reader refuses a key it does not know.
    sessions: fresh(spec.sessions ?? []).map(({keepAcrossRestart: _keep, ...s}) => ({state: 'running', exitCode: null, cols: 120, rows: 32, createdAt: new Date(Date.now() - 600_000).toISOString(), ...s})),
    kept: new Set((spec.sessions ?? []).filter(s => s.keepAcrossRestart).map(s => s.id)),
    // Each state's `since` is fixed once (not recomputed per poll): the App builds its turn timeline from these times.
    activity: Object.fromEntries(Object.entries(fresh(spec.activity ?? {})).map(([sid, a]) => [sid, {since: Date.now() - 90_000, ...a}])),
    /** When each session's last turn began (the `working` since before it ended) — the host counts files per turn start. */
    turnStarts: {},
    turnChanges: fresh(spec.turnChanges ?? {}),
    restarted: null,
    branches: [],
    counts: {inputs: 0, submissions: 0, started: 0, resumes: 0, resizes: 0, acks: 0},
    firstSendAt: null,
    starts: [],
    resumed: [],
    historyCalls: [],
    background: [],
    unexpected: [],
  };
  const values = defaultValues(spec);
  const sent = kind => { state.counts[kind] += 1; if (state.firstSendAt === null) state.firstSendAt = Date.now(); };
  const targets = () => {
    const out = [];
    for (const project of spec.projects) {
      out.push({targetId: project.id, projectTargetId: project.id, label: project.name, scope: 'main', branch: 'main', locked: false, worktreeCapable: true});
      for (const wt of spec.worktrees?.[project.id] ?? []) if (!wt.is_main) out.push({targetId: worktreeTargetId(project.id, wt.path), projectTargetId: project.id, label: `${project.name} · ${wt.branch}`, scope: 'worktree', branch: wt.branch, locked: false, worktreeCapable: true});
      for (const made of state.branches.filter(b => b.projectId === project.id)) out.push({targetId: made.targetId, projectTargetId: project.id, label: `${project.name} · ${made.branch}`, scope: 'worktree', branch: made.branch, locked: false, worktreeCapable: true});
    }
    return out;
  };
  const activityView = () => state.sessions.filter(s => s.state === 'running').map(s => {
    const a = state.activity[s.id] ?? {state: 'idle'};
    return {sessionId: s.id, targetId: s.targetId, agent: s.agent, state: a.state, since: a.since ?? Date.now() - 90_000, turn: a.turn ?? 1,
      source: a.source ?? 'transcript', exact: a.exact ?? true, lastOutputAt: a.lastOutputAt ?? Date.now() - 20_000};
  });

  async function terminals(body, route, json) {
    switch (body.operation) {
      case 'activity': {
        if (body.after) await new Promise(r => setTimeout(r, 800));
        return json({activity: {bootId: bootIdOf(state.boot), cursor: ++state.cursor, reset: !body.after, events: [], sessions: activityView()}});
      }
      case 'seen': return json({ok: true});
      case 'list': return json({sessions: state.sessions});
      case 'accounts': return json({accounts: {agent: body.agent, selectedAccountId: 'host-default', items: [{id: 'host-default', agent: body.agent, label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'}]}});
      case 'workspace': {
        const w = body.workspace ?? {};
        if (w.action === 'workroom.status' || w.action === 'workroom.save') return json({kind: 'workspace', action: w.action, workroom: {sessionId: w.sessionId, initialized: true, lastSavedAt: null,
          context: {usedPercent: 38, observedAt: new Date(Date.now() - 60e3).toISOString(), source: 'claude-statusline'}, save: {requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: ''}}});
        if (w.action === 'workroom.effort') return json({kind: 'workspace', action: w.action, effort: {auto: false, ...(w.effortModes ? {mode: 'off'} : {})}});
        state.unexpected.push(`workspace ${w.action}`);
        return route.fulfill({status: 400, json: {error: '모바일 작업 요청 형식이 올바르지 않습니다.'}});
      }
      case 'resize': state.counts.resizes += 1; return json({ok: true, session: state.sessions.find(s => s.id === body.sessionId) ?? null});
      case 'input': case 'keys': case 'paste': sent('inputs'); return route.fulfill({status: 500, json: {error: 'The journey fake never types into a session'}});
      case 'submit': sent('submissions'); return route.fulfill({status: 500, json: {error: 'The journey fake never submits'}});
      case 'start': case 'restart': {
        sent('started');
        state.starts.push({targetId: body.targetId, agent: body.agent, operation: body.operation});
        if (state.counts.started > 1) return route.fulfill({status: 500, json: {error: 'The journey fake starts once'}});
        const ok = (spec.expectStart?.agent ?? body.agent) === body.agent && (!spec.expectStart?.targetId || spec.expectStart.targetId(state) === body.targetId);
        const session = {id: `journey-start-${body.agent}-${ok ? 'ok' : 'wrong'}`, targetId: body.targetId, agent: body.agent, state: 'running', createdAt: new Date().toISOString(), exitCode: null, cols: 100, rows: 28};
        state.sessions.push(session);
        state.activity[session.id] = {state: 'working', since: Date.now()};
        return json({session});
      }
      case 'close': return route.fulfill({status: 500, json: {error: 'The journey fake never closes a session'}});
      case 'read': {
        const s = state.sessions.find(x => x.id === body.sessionId);
        if (!s) return route.fulfill({status: 404, json: {error: 'unknown session'}});
        return json({session: s, chunks: body.after ? [] : [{seq: 1, text: FAKE_SCREEN}], nextCursor: 1, truncated: false, hasMore: false});
      }
      case 'turnChanges': {
        const change = state.turnChanges[body.sessionId];
        const a = state.activity[body.sessionId];
        const turns = change && a?.state === 'turn-finished'
          ? [{startedAt: state.turnStarts[body.sessionId] ?? change.startedAt, at: (a.since ?? Date.now()) + 50, files: change.files.length, added: change.files.reduce((n, f) => n + (f.added ?? 0), 0), deleted: change.files.reduce((n, f) => n + (f.deleted ?? 0), 0), exactLines: true, committed: false, list: change.files}]
          : [];
        return json({turnChanges: {sessionId: body.sessionId, turns}});
      }
      case 'gitReview': {
        if (body.action === 'turnDiff') {
          const change = state.turnChanges[body.sessionId];
          const file = change?.files.find(f => f.path === body.path);
          if (!file) return json({gitReview: {action: 'turnDiff', refusal: 'turn-gone'}});
          return json({gitReview: {action: 'turnDiff', diff: {path: body.path, kind: 'text', added: file.added ?? 0, deleted: file.deleted ?? 0, rows: spec.diffRows ?? [], against: '턴 시작 커밋 0f1e2d3'}}});
        }
        state.unexpected.push(`gitReview ${body.action}`);
        return route.fallback();
      }
      default: {
        if (BACKGROUND_TERMINAL_OPS.has(body.operation)) { state.background.push(`terminals ${body.operation}`); return route.fulfill({status: 503, json: {error: 'fixture blocked'}}); }
        const s = state.sessions.find(x => x.id === body.sessionId);
        if (s && body.operation === 'session') return json({session: s});
        state.unexpected.push(`terminals ${body.operation}`);
        return route.fallback();
      }
    }
  }

  async function history(body, route, json) {
    state.historyCalls.push(body.operation);
    const h = spec.history;
    const base = {protocolVersion: 'workroom-history-v1', storeInstanceId: 'journey-history-store-001'};
    if (!h) return json({...base, records: [], nextBefore: null, restart: null});
    const records = h.records(state);
    if (body.operation === 'list') return json({...base, records: body.archived ? [] : records, nextBefore: null});
    if (body.operation === 'restart.list') return json({...base, restart: null});
    // Live sessions' titles from the journal: this fake keeps none, so the rail shows the App's own labels.
    if (body.operation === 'sessions.get') return json({...base, records: []});
    if (body.operation === 'turns') return json({...base, turns: h.turns(body.conversationId)});
    const record = records.find(r => r.id === body.conversationId);
    if (body.operation === 'resume.review' && record) return json({...base, review: {id: 'journey-review-001', available: true, reason: '', expiresAt: Date.now() + 60_000, revision: record.revision}});
    if (body.operation === 'resume.execute' && record) {
      sent('resumes');
      state.resumed.push(record.id);
      if (state.counts.resumes > 1) return route.fulfill({status: 500, json: {error: 'The journey fake resumes once'}});
      const session = {...h.resumed, createdAt: new Date().toISOString()};
      state.sessions.push(session);
      state.activity[session.id] = {state: 'idle'};
      return json({...base, resume: {state: 'completed', session}});
    }
    state.unexpected.push(`history ${body.operation}`);
    return route.fulfill({status: 400, json: {error: '대화 기록 요청 형식이 올바르지 않습니다.'}});
  }

  async function startFrom(body, route, json) {
    const sf = spec.startFrom;
    if (!sf) { state.unexpected.push('workroom-start-from'); return route.fallback(); }
    if (body.operation === 'options') {
      const existing = (spec.worktrees?.[sf.projectId] ?? []).filter(w => !w.is_main);
      return json({projectTargetId: sf.projectId, worktrees: existing.map(w => ({targetId: worktreeTargetId(sf.projectId, w.path), label: w.branch, branch: w.branch, locked: false})),
        budget: {linked: existing.length + state.branches.length}, github: {state: 'ready', message: ''}});
    }
    if (body.operation === 'branch') {
      const made = {projectId: sf.projectId, branch: body.branch, targetId: worktreeTargetId(sf.projectId, `${sf.newRoot}/${body.branch.replace(/\//g, '-')}`)};
      const again = state.branches.find(b => b.branch === body.branch);
      if (!again) state.branches.push(made);
      return json({targetId: (again ?? made).targetId, branch: body.branch, created: !again, budget: {linked: state.branches.length + 1}, notice: ''});
    }
    state.unexpected.push(`start-from ${body.operation}`);
    return route.fallback();
  }

  async function handle(route) {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (value, status = 200) => route.fulfill({status, json: value});
    let body = {};
    if (method === 'POST') { try { body = request.postDataJSON() ?? {}; } catch { body = {}; } }
    if (url.pathname === '/api/agent-runtime/terminals' && method === 'POST') return terminals(body, route, json);
    if (url.pathname === '/api/agent-runtime/terminals/history' && method === 'POST') return history(body, route, json);
    if (url.pathname === '/api/agent-runtime/workroom-start-from' && method === 'POST') return startFrom(body, route, json);
    if (url.pathname === '/api/agent-runtime/targets') return json({protocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION, complete: true, targets: targets()});
    if (url.pathname === '/api/agent-runtime/terminals/history' && method === 'GET') return json({protocolVersion: 'workroom-history-v1', storeInstanceId: 'journey-history-store-001', restart: null});
    // The worktree panel's Git check (App.tsx API.gitInit with checkOnly): a repository with a commit. Never an init.
    if (url.pathname === '/api/git-init' && method === 'POST' && body.checkOnly === true) return json({alreadyGit: true, hasCommit: true});
    if (url.pathname === '/api/list-git-worktrees') {
      const project = spec.projects.find(p => p.folderPath === url.searchParams.get('path') || p.folderPath === body.folderPath || p.folderPath === body.path) ?? spec.projects[0];
      return json({success: true, worktrees: (spec.worktrees?.[project.id] ?? []).map(w => ({head: (w.is_main ? 'a' : 'b').repeat(40), locked: false, ...w}))});
    }
    const key = `${method} ${url.pathname}`;
    if (Object.hasOwn(values, key)) return json(values[key]);
    if (BACKGROUND_ROUTES.has(key)) { state.background.push(key); return json({error: 'fixture blocked'}, 503); }
    state.unexpected.push(key);
    return route.fallback();
  }

  return {
    state,
    handle,
    /** Turn a session's activity (a turn ends, a question arrives) — the long poll reports it on its next answer. */
    setActivity(sessionId, next) {
      const previous = state.activity[sessionId];
      if (previous?.state === 'working' && next.state && next.state !== 'working') state.turnStarts[sessionId] = previous.since;
      state.activity[sessionId] = {...(previous ?? {}), since: Date.now(), ...next};
    },
    /**
     * The host process went away and came back (J3 model). `kind` is recorded only: an app restart and a reboot look the
     * same through this fake. The sessions and the in-memory turn file lists are gone; saved conversations stay.
     */
    restart(kind) {
      state.boot += 1;
      state.restarted = kind;
      state.sessions = state.sessions.filter(s => state.kept.has(s.id)).map(s => ({...s}));
      state.turnChanges = {};
    },
    counts: () => ({...state.counts}),
    firstSendAt: () => state.firstSendAt,
  };
}

/** True for the App's `/api` routes on its own origin (`host` = the static server's host:port), and nothing else. */
export const isAppApi = (url, host) => url.host === host && (url.pathname === '/api' || url.pathname.startsWith('/api/'));

const worlds = new WeakMap();
/** The world installed on a context — a setup step reaches it to end a turn or restart the host. */
export const worldOf = context => worlds.get(context) ?? null;

/** `installFake` for a variant: a fresh world per run, routed on the whole context. */
export function desktopFake(specOf) {
  return async (context, ctx) => {
    const spec = typeof specOf === 'function' ? specOf(ctx) : specOf;
    const world = createDesktopWorld(spec);
    worlds.set(context, world);
    // Before any page: the setup wizard is seen (as the rail fixture), the default AI is the variant's (as the M4 e2e), and
    // any other per-device switch the variant names (the draft vault opt-in for S6).
    const storage = {'portmanager-setup-wizard-seen-v1': '1', 'agentstoz-workroom-default-agent': spec.defaultAgent ?? 'claude', ...(spec.storage ?? {})};
    await context.addInitScript(entries => { try { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); } catch {} }, storage);
    // Only the App's own origin: an /api request to any other host is left to the runner's fence (foreign host).
    const appHost = new URL(ctx.url('/')).host;
    await context.route(url => isAppApi(url, appHost), route => world.handle(route));
    return {[FAKE_MARK]: true, counts: world.counts, firstSendAt: world.firstSendAt, close: async () => { worlds.delete(context); }};
  };
}
