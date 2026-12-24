/**
 * The Workroom rail fixture (2026-11-07): an isolated Vite build served by Bun plus synthetic APIs for a pop-out with
 * four live sessions (응답 필요 · 작업 중 · 완료 · 대기) and one ended. It never reaches the real sidecar (3001),
 * Supabase or a CLI: every session-changing operation answers 500. Shared by tests/workroom-rail.e2e.mjs and
 * docs/research/2026-11-07-workroom-herdr/capture.mjs.
 */
import {join} from 'node:path';
import {portalLocalMetadataFingerprint} from '../../src/portalLocalMetadata.ts';

export const P = {
  app: 'fixture-project-agentstoz',
  shadow: 'fixture-project-shadowloop',
  ops: 'fixture-project-ops',
  song: 'fixture-project-song',
};
export const PROJECTS = [
  {targetId: P.app, label: 'AgentsToZ_byCS'},
  {targetId: P.shadow, label: 'ShadowLoop'},
  {targetId: P.ops, label: 'AgentsToZ-OPS'},
  {targetId: P.song, label: 'song-app'},
];
const PORTS = PROJECTS.map((p, i) => ({id: p.targetId, name: p.label, folderPath: `/fixture/product/${p.label}`, ...(i === 0 ? {role: 'dev'} : {}), ...(p.targetId === P.ops ? {role: 'ops'} : {})}));
/** The `workspace` answer a real host gives (api-server.ts `workroomStatus`, `workroom.effort`), in the shapes
 *  src/mobileWorkspaceProtocol.ts accepts. r9 (2026-12-01): the fixtures answered every action, `workroom.effort` too,
 *  with a `workroom` body, and one with `context: null`; the strict reader refused both, so screenshots showed
 *  「워크룸 저장 상태 응답 오류」 and 「요청을 처리하지 못했어요」 for a reason no real Mac has. An action this fixture does not
 *  model gets the refusal an older host gives, in Korean, and is returned in `unexpected` for the harness to assert. */
export function fixtureWorkspaceAnswer(workspace, {context = {usedPercent: null, observedAt: null, source: 'unavailable'}} = {}) {
  const action = workspace?.action;
  if (action === 'workroom.status' || action === 'workroom.save') return {status: 200, body: {kind: 'workspace', action, workroom: {sessionId: workspace.sessionId, initialized: true, lastSavedAt: null, context,
    save: {requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: ''}}}};
  if (action === 'workroom.effort') return {status: 200, body: {kind: 'workspace', action, effort: {auto: false, ...(workspace.effortModes ? {mode: 'off'} : {})}}};
  return {status: 400, unexpected: action, body: {error: '모바일 작업 요청 형식이 올바르지 않습니다.'}};
}
const T0 = Date.parse('2026-11-07T10:00:00.000Z');
export const S = {
  a: 'fixture-session-alpha',
  b: 'fixture-session-bravo',
  c: 'fixture-session-charlie',
  d: 'fixture-session-delta',
  e: 'fixture-session-echo',
};
const session = (id, targetId, agent, minutes, state = 'running') => ({id, targetId, agent, state, createdAt: new Date(T0 + minutes * 60e3).toISOString(), exitCode: state === 'exited' ? 0 : null, cols: 120, rows: 32});
export const SESSIONS = [
  session(S.a, P.app, 'claude', 50),
  session(S.b, P.app, 'codex', 40),
  session(S.c, P.shadow, 'claude', 30),
  session(S.d, P.ops, 'hermes', 20),
  session(S.e, P.song, 'codex', 10, 'exited'),
];
export const ACTIVITY = [
  {id: S.a, state: 'needs-answer', exact: false, source: 'screen'},
  {id: S.b, state: 'working', exact: true, source: 'transcript'},
  {id: S.c, state: 'turn-finished', exact: true, source: 'transcript'},
  {id: S.d, state: 'idle', exact: true, source: 'screen'},
];

// A plausible CLI screen. Generic text — no product's real UI is reproduced.
const ESC = '\x1b[';
const SCREEN = [
  `${ESC}2m~/product/AgentsToZ_byCS · main${ESC}0m`,
  '',
  `${ESC}1m> 워크룸 레이아웃을 정리하고 세션 상태를 사이드바에 보여 줘${ESC}0m`,
  '',
  `${ESC}36m●${ESC}0m Read ${ESC}2msrc/AiTerminalPanel.tsx (1882 lines)${ESC}0m`,
  `${ESC}36m●${ESC}0m Read ${ESC}2msrc/AiTerminalPanel.css (731 lines)${ESC}0m`,
  `${ESC}36m●${ESC}0m Search ${ESC}2m"ai-terminal-session-list" — 6 matches${ESC}0m`,
  '',
  '  세션 목록은 프로젝트별로 묶고, 상태는 모양으로 보여 주겠습니다.',
  '  응답이 필요한 세션만 알약 하나로 강조합니다.',
  '',
  `${ESC}32m●${ESC}0m Update ${ESC}2msrc/AiTerminalPanel.css${ESC}0m`,
  `   ${ESC}32m+ .ai-terminal-rail { display: grid; gap: 2px; }${ESC}0m`,
  `   ${ESC}31m- .ai-terminal-session-list h3 { font-size: 15px; }${ESC}0m`,
  '',
  `${ESC}33m?${ESC}0m ${ESC}1m이 변경을 적용할까요?${ESC}0m`,
  `  ${ESC}7m 1. 예 ${ESC}0m   2. 예, 이 세션 동안 묻지 않기   3. 아니요`,
  '',
].join('\r\n') + '\r\n';

/** Serves the built app; any unknown path falls back to index.html. */
export function serveDist(dist) {
  return Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: req => {
      const path = new URL(req.url).pathname;
      const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
      return file.size ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
    },
  });
}

/**
 * M5-5: this Mac's saved conversations for the rail's 「지난 대화」 — `list` gives `records`, `turns` gives `turns(id)`, and a
 * resume reviews, then opens `resumed` (added to the session list). Every history request is kept in `calls`, in order.
 */
export function fixtureHistory({records, turns, resumed}) {
  return {store: 'capture-history-store-001', records, turns, resumed, calls: []};
}

/** A new context on the fixture. Requests nothing mocks are refused (503) and recorded in `unmocked`. */
export async function openFixture(browser, server, {width, height, theme, path, unmocked = new Set(), sessions: listed = SESSIONS, history = null}) {
  const sessions = [...listed];
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 2});
  await context.addInitScript(t => {
    try {
      localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
      localStorage.setItem('agentstoz-appearance-theme', t);
    } catch {}
  }, theme);
  const page = await context.newPage();
  const now = Date.now();
  await page.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (u.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const json = body => route.fulfill({status: 200, json: body});
    if (u.pathname === '/api/agent-runtime/terminals') {
      const body = request.postDataJSON() ?? {};
      if (body.operation === 'activity') {
        if (body.after) await new Promise(r => setTimeout(r, 1500));
        return json({activity: {bootId: '00000000-0000-4000-8000-000000000001', cursor: 1, reset: !body.after, events: [], sessions: ACTIVITY.filter(a => sessions.some(x => x.id === a.id && x.state === 'running')).map(a => {
          const s = sessions.find(x => x.id === a.id);
          return {sessionId: s.id, targetId: s.targetId, agent: s.agent, state: a.state, since: now - 90e3, turn: 2, source: a.source, exact: a.exact, lastOutputAt: now - 40e3};
        })}});
      }
      if (body.operation === 'seen') return json({ok: true});
      if (body.operation === 'list') return json({sessions});
      if (body.operation === 'accounts') return json({accounts: {agent: body.agent, selectedAccountId: 'host-default', items: [{id: 'host-default', agent: body.agent, label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'}]}});
      if (body.operation === 'workspace') {
        const answer = fixtureWorkspaceAnswer(body.workspace, {context: {usedPercent: 38, observedAt: new Date(now - 60e3).toISOString(), source: 'claude-statusline'}});
        if (answer.unexpected) unmocked.add(`workspace ${answer.unexpected}`);
        return route.fulfill({status: answer.status, json: answer.body});
      }
      const current = sessions.find(s => s.id === body.sessionId);
      if (!current) return route.fulfill({status: 404, json: {error: 'unknown session'}});
      if (body.operation === 'read') return json({session: current, chunks: body.after ? [] : [{seq: 1, text: SCREEN}], nextCursor: 1, truncated: false, hasMore: false});
      if (['close', 'input', 'submit', 'start', 'restart'].includes(body.operation)) return route.fulfill({status: 500, json: {error: 'The capture never changes a session'}});
      return json({session: current});
    }
    if (history && u.pathname === '/api/agent-runtime/terminals/history' && request.method() === 'POST') {
      const body = request.postDataJSON() ?? {};
      history.calls.push(body);
      const base = {protocolVersion: 'workroom-history-v1', storeInstanceId: history.store};
      if (body.operation === 'list') return json({...base, records: body.archived ? [] : history.records, nextBefore: null});
      if (body.operation === 'restart.list') return json({...base, restart: null});
      if (body.operation === 'turns') return json({...base, turns: history.turns(body.conversationId)});
      const record = history.records.find(r => r.id === body.conversationId);
      if (body.operation === 'resume.review' && record) return json({...base, review: {id: 'fixture-review-id-001', available: true, reason: '', expiresAt: Date.now() + 60_000, revision: record.revision}});
      if (body.operation === 'resume.execute' && record && history.resumed) {
        sessions.push(history.resumed);
        return json({...base, resume: {state: 'completed', session: history.resumed}});
      }
      unmocked.add(`history ${body.operation}`);
      return route.fulfill({status: 400, json: {error: '대화 기록 요청 형식이 올바르지 않습니다.'}});
    }
    const values = {
      '/api/ports': PORTS,
      '/api/portal': {},
      '/api/workspace-roots': [{id: 'root1', name: 'product', path: '/fixture/product'}],
      '/api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
      '/api/portal/safety-lease/release': {released: true},
      '/api/health': {status: 'ok'},
      '/api/onboarding/status': {stage: 'complete'},
      '/api/last-visits': {},
      '/api/last-git-activity': {},
      '/api/check-ports-batch': {success: true, results: []},
      '/api/voc/access': {blocked: false},
      '/api/voc': {items: []},
      '/api/browser-profiles': {profiles: []},
      '/api/orca-worktrees': {success: true, worktrees: []},
      '/api/list-git-worktrees': {success: true, worktrees: []},
      '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
      '/api/cleanup-stale-worktrees': {success: true, removed: []},
      '/api/client-errors': {ok: true, items: []},
      '/api/agent-runtime/targets': {protocolVersion: 'agentstoz-tasks-v2', complete: true, targets: PROJECTS.map(p => ({...p, projectTargetId: p.targetId, scope: 'main', branch: 'main', locked: false, worktreeCapable: true}))},
      '/api/agent-runtime/terminals/access': {connections: []},
      '/api/agent-runtime/terminals/memory': {jobs: []},
      '/api/agent-runtime/terminals/history': {protocolVersion: 'workroom-history-v1', storeInstanceId: 'capture-history-store-001', restart: null},
      '/api/agent-dialogue/control': {success: true, inside: false, deviceId: 'fixture-device', devices: [], unread: 0, lastMessageAt: null},
      '/api/agent-runtime/voice-settings': {supported: true, configured: false, model: 'fixture', checkedAt: null, checkedModel: null},
      '/api/agent-runtime/hermes-variants': {checked: false, sessions: [], items: []},
      '/api/agent-runtime/workroom-teams': {teams: []},
      '/api/agent-runtime/workroom-schedules': {success: true, enabled: false, snapshot: null, problem: '', schedules: [], runs: []},
      '/api/ai-usage/codex': {rateLimits: null},
    };
    if (Object.hasOwn(values, u.pathname)) return json(values[u.pathname]);
    unmocked.add(`${request.method()} ${u.pathname}`);
    return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
  });
  await page.goto(`http://127.0.0.1:${server.port}${path}`);
  return {page, context};
}


export const POPOUT = `/?workroom-popout=1&session=${S.a}&target=${P.app}&agent=claude&bypass=0`;
