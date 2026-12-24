/**
 * Workroom pop-out windows — the route contract (VOC 2026-09-25).
 *
 * A pop-out is the same app bundle opened with a query that renders only the
 * Workroom. The URL carries opaque ids only (session, registered target, agent,
 * the launch bypass default): never a path, token or prompt. The Rust command
 * `open_workroom_window` re-validates the same grammar against the shared golden
 * table `tests/fixtures/workroom-popout-golden.json`.
 */
import {genericAgentCliRecord} from './genericAgentCli';
import {aiTerminalLocalAgent, type AiTerminalAgent} from './aiTerminalProtocol';

export const WORKROOM_POPOUT_PARAM = 'workroom-popout';
/** Tauri window labels are `workroom-<n>`; the pop-out capability is scoped to this glob. */
export const WORKROOM_POPOUT_LABEL_GLOB = 'workroom-*';
/**
 * One window (2026-12-01): opening a session while a Workroom window exists focuses that window and selects the session
 * in its rail. Rust (`focus_workroom_window`) or the web opener dispatches this page event with the session's ids.
 */
export const WORKROOM_SELECT_EVENT = 'agentstoz-workroom-select';

export interface WorkroomPopoutRoute {
  sessionId: string;
  targetId: string;
  agent: AiTerminalAgent;
  /** Default for a new terminal opened from the pop-out (not a secret). */
  bypassPermissions: boolean;
  /** Optional sixth key: `browser` starts the session in its browser view (src/workroomBrowserPlacement.ts). */
  view?: 'browser';
}

const ID = /^[A-Za-z0-9_-]{8,160}$/;
const KEYS = [WORKROOM_POPOUT_PARAM, 'session', 'target', 'agent', 'bypass'] as const;
/** The one optional key and its one value. An old five-key query stays valid. */
const VIEW = 'view', BROWSER_VIEW = 'browser' as const;

export function buildWorkroomPopoutQuery(route: WorkroomPopoutRoute): string {
  if (!ID.test(route.sessionId) || !ID.test(route.targetId) || !aiTerminalLocalAgent(route.agent)) {
    throw new Error('분리할 워크룸 세션 정보가 올바르지 않습니다.');
  }
  // Ids are [A-Za-z0-9_-] only, so no encoding is needed and Rust can compare byte for byte.
  if (route.view !== undefined && route.view !== BROWSER_VIEW) throw new Error('분리할 워크룸 세션 정보가 올바르지 않습니다.');
  return `${WORKROOM_POPOUT_PARAM}=1&session=${route.sessionId}&target=${route.targetId}&agent=${route.agent}&bypass=${route.bypassPermissions ? '1' : '0'}${route.view ? `&${VIEW}=${BROWSER_VIEW}` : ''}`;
}

/** Web fallback: the app entry (`/`) on the current origin, pop-out query, no hash. */
export function buildWorkroomPopoutUrl(currentHref: string, route: WorkroomPopoutRoute): string {
  const url = new URL(currentHref);
  url.pathname = '/';
  url.search = '?' + buildWorkroomPopoutQuery(route);
  url.hash = '';
  return url.toString();
}

/** Strict: exactly the five keys, each once, plus at most `view=browser`, or it is not a pop-out. */
export function parseWorkroomPopout(search: string): WorkroomPopoutRoute | null {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (!raw || /[#%+]/.test(raw)) return null;
  const values = new Map<string, string>();
  for (const pair of raw.split('&')) {
    const at = pair.indexOf('=');
    if (at <= 0) return null;
    const key = pair.slice(0, at), value = pair.slice(at + 1);
    if (!((KEYS as readonly string[]).includes(key) || key === VIEW) || values.has(key)) return null;
    values.set(key, value);
  }
  const view = values.get(VIEW);
  if (view !== undefined && view !== BROWSER_VIEW) return null;
  if (values.size !== KEYS.length + (view === undefined ? 0 : 1) || values.get(WORKROOM_POPOUT_PARAM) !== '1') return null;
  const sessionId = values.get('session')!, targetId = values.get('target')!, agent = values.get('agent')!, bypass = values.get('bypass')!;
  if (!ID.test(sessionId) || !ID.test(targetId) || !aiTerminalLocalAgent(agent)) return null;
  if (bypass !== '0' && bypass !== '1') return null;
  return {sessionId, targetId, agent: agent as AiTerminalAgent, bypassPermissions: bypass === '1', ...(view ? {view: BROWSER_VIEW} : {})};
}

export function isWorkroomPopoutLabel(label: string): boolean {
  return /^workroom-[1-9][0-9]{0,5}$/.test(label);
}

export const WORKROOM_AGENT_NAMES: Record<AiTerminalAgent, string> = {codex: 'Codex CLI', claude: 'Claude Code', agy: 'Antigravity', hermes: 'Hermes', ...genericAgentCliRecord(cli => cli.label)};

const titleText = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * A Workroom window's title. With the session's own name (the name the person gave it in 「지난 대화」, C30 2026-12-12) it
 * is 「세션 이름 — 프로젝트 · AI」, so the window says the same name as the session chip and follows a rename; without one it
 * stays 「프로젝트 · AI — 워크룸」.
 */
export function workroomPopoutTitle(projectLabel: string, agent: AiTerminalAgent, sessionName?: string): string {
  const label = titleText(projectLabel, 80) || '프로젝트';
  const name = sessionName ? titleText(sessionName, 60) : '';
  return (name ? `${name} — ${label} · ${WORKROOM_AGENT_NAMES[agent]}` : `${label} · ${WORKROOM_AGENT_NAMES[agent]} — 워크룸`).slice(0, 120);
}

/** What a Workroom panel reports about the session it shows (AiTerminalPanel `onActiveSessionChange`). */
export interface WorkroomShownSession {
  id?: string;
  /** The project's label. */
  label: string;
  agent: AiTerminalAgent;
  /** The session's own name, when it has one. */
  name?: string;
  /** 「총괄(기기)」 — set only when the session's target is that device's OPS project (src/workroomSessionOwner.ts). */
  owner?: string;
}

/**
 * The pop-out window's title for the session it shows: activity mark, then 「총괄(…) · 」 only for an OPS session (C31: every
 * pop-out used to say 「총괄(이 Mac)」, OPS or not), then {@link workroomPopoutTitle}. No session: 「워크룸」.
 */
export function workroomPopoutWindowTitle(shown: WorkroomShownSession | null, activityPrefix = ''): string {
  if (!shown) return '워크룸';
  const owner = shown.owner ? `${titleText(shown.owner, 40)} · ` : '';
  return `${activityPrefix}${owner}${workroomPopoutTitle(shown.label, shown.agent, shown.name)}`;
}

/**
 * The local transport is stateless per request (a fresh request id each time,
 * the sidecar fences and queues per session), so any number of windows can use
 * it. The remote transports are not: pairing keys, SAS approval and the relay
 * session live in this one page's memory, so a second window would have none.
 */
export function workroomPopoutAvailability({remote}: {remote: boolean; tauri: boolean}): {available: boolean; reason: string} {
  if (remote) {
    return {available: false, reason: '휴대폰·원격 연결은 이 화면 하나에만 묶여 있어 새 창으로 분리할 수 없습니다. Mac 앱의 워크룸에서 분리해 주세요.'};
  }
  return {available: true, reason: '이 작업 세션을 앱 밖의 별도 창으로 엽니다. 창을 닫아도 세션은 계속 실행됩니다.'};
}

export interface WorkroomSelectRequest {sessionId: string; targetId: string; agent: AiTerminalAgent; /** Also show that session's browser view. */ view?: 'browser'}
/** The detail of {@link WORKROOM_SELECT_EVENT}: opaque ids and a known agent (and the one optional view), or null. */
export function workroomSelectRequest(detail: unknown): WorkroomSelectRequest | null {
  if (!detail || typeof detail !== 'object') return null;
  const {sessionId, targetId, agent, view} = detail as Record<string, unknown>;
  if (typeof sessionId !== 'string' || typeof targetId !== 'string' || typeof agent !== 'string') return null;
  if (!ID.test(sessionId) || !ID.test(targetId) || !aiTerminalLocalAgent(agent)) return null;
  return {sessionId, targetId, agent: agent as AiTerminalAgent, ...(view === 'browser' ? {view} : {})};
}

/**
 * A select request also waits on the window itself, under this property: a window that has loaded its page but not yet
 * mounted its listener would otherwise drop the event while the opener reports 「focused」. The sender sets it and then
 * dispatches the event; the listener clears it when it handles the event, and reads what is still there when it mounts.
 * Rust's `select_session_script` writes the same property (workroom_popout.rs).
 */
export const WORKROOM_SELECT_PENDING = '__agentstozWorkroomSelect';
type SelectHolder = {[WORKROOM_SELECT_PENDING]?: unknown};
/** Sender: leaves the request on `target` and dispatches the event there. */
export function deliverWorkroomSelect(target: Window, detail: WorkroomSelectRequest): void {
  (target as unknown as SelectHolder)[WORKROOM_SELECT_PENDING] = detail;
  const Event = (target as Window & typeof globalThis).CustomEvent;
  target.dispatchEvent(new Event(WORKROOM_SELECT_EVENT, {detail}));
}
/** Listener: the request still waiting on `target` (sent before the listener existed), cleared. Null when none. */
export function takePendingWorkroomSelect(target: object): WorkroomSelectRequest | null {
  const holder = target as SelectHolder, pending = holder[WORKROOM_SELECT_PENDING];
  if (pending === undefined) return null;
  delete holder[WORKROOM_SELECT_PENDING];
  return workroomSelectRequest(pending);
}
