/** 「에이전트」 on the phone (2026-11-21, asked for on 11-16 and again on 11-21 with Orca Mobile's Agents screen):
 *  one list of every AI working on the connected Mac — its Workrooms and the agents in other apps (Orca, cmux, a
 *  terminal, the Claude or ChatGPT app) — for the projects this phone may already drive.
 *
 *  A Workroom row opens that Workroom on the phone. Any other row asks the Mac to bring that agent forward — its own
 *  window where the Mac can prove which one it is, otherwise its app — and the phone then opens AgentsToZ Viewer on that
 *  Mac, so the person always lands on the agent. New actions, not new keys on older replies: phone normalizers reject
 *  unknown keys, and an older Mac refuses these actions outright (the phone then keeps its older feeds). */
export const MOBILE_AGENTS_ACTION = 'agents.list' as const;
export const MOBILE_AGENT_OPEN_ACTION = 'agents.open' as const;
/** P1 of the agent screen (2026-11-23): a bounded text copy of one listed agent's terminal screen — a Workroom's headless
 *  screen, an Orca or cmux terminal — and a typed 「미리보기 없음」 for everything else. No capture, no new permission. */
export const MOBILE_AGENT_SCREEN_ACTION = 'agents.screen' as const;
export type MobileAgentsAction = typeof MOBILE_AGENTS_ACTION | typeof MOBILE_AGENT_OPEN_ACTION | typeof MOBILE_AGENT_SCREEN_ACTION;
export const isMobileAgentsAction = (action: unknown): action is MobileAgentsAction =>
  action === MOBILE_AGENTS_ACTION || action === MOBILE_AGENT_OPEN_ACTION || action === MOBILE_AGENT_SCREEN_ACTION;

export const MOBILE_AGENTS_UPDATE_REQUIRED = 'Mac 앱 업데이트 필요 — 에이전트 목록을 지원하지 않습니다.';
export const MOBILE_AGENTS_COMMUNITY_REFUSAL = '다른 Mac의 에이전트는 휴대폰에서 그 Mac을 골라 확인하세요.';
export const MOBILE_AGENTS_PERMISSION = '이 휴대폰에 허용된 프로젝트가 없습니다. Mac의 QR 원격제어에서 프로젝트를 허용하세요.';

export const MOBILE_AGENT_KINDS = ['workroom', 'external'] as const;
export const MOBILE_AGENT_NAMES = ['claude', 'codex', 'hermes', 'agy', 'gemini', 'other'] as const;
export const MOBILE_AGENT_SURFACES = ['workroom', 'orca', 'cmux', 'iterm', 'terminal', 'vscode', 'desktop-app', 'background', 'unknown'] as const;
/** `working`: output or a turn within the last few minutes; `needs-answer`: a Workroom waits for the person. */
export const MOBILE_AGENT_STATES = ['working', 'needs-answer', 'idle'] as const;
/** What a press does: `workroom` continues it on the phone; `window` brings its exact window forward; `app` brings its
 *  app forward; `screen` changes nothing on the Mac. Every non-Workroom press then opens the Viewer. */
export const MOBILE_AGENT_OPENS = ['workroom', 'window', 'app', 'screen'] as const;
export type MobileAgentKind = typeof MOBILE_AGENT_KINDS[number];
export type MobileAgentName = typeof MOBILE_AGENT_NAMES[number];
export type MobileAgentSurface = typeof MOBILE_AGENT_SURFACES[number];
export type MobileAgentState = typeof MOBILE_AGENT_STATES[number];
export type MobileAgentOpen = typeof MOBILE_AGENT_OPENS[number];

export interface MobileAgentRow {
  /** A Workroom's session id, or an opaque Mac-minted `ag_…` ref for another agent. */
  ref: string;
  kind: MobileAgentKind;
  /** The phone's project id (control id) the agent belongs to. */
  projectId: string;
  project: string;
  agent: MobileAgentName;
  surface: MobileAgentSurface;
  state: MobileAgentState;
  /** The conversation's title (Claude's own `ai-title`, Codex's thread title), when the Mac has one. */
  title: string | null;
  branch: string | null;
  /** Since the last observed activity (or the Workroom's last state change). */
  ageSeconds: number;
  open: MobileAgentOpen;
}
export interface MobileAgents { rows: MobileAgentRow[] }
export function mobileAgentStatusLabel(row:Pick<MobileAgentRow,'kind'|'state'>):string {
  if(row.state==='needs-answer')return '답 필요';
  if(row.state==='idle')return '대기 중';
  return row.kind==='workroom'?'작업 중':'최근 활동';
}
export const MOBILE_AGENT_LIMIT = 40;
export const MOBILE_AGENT_TITLE_MAX = 120;
export const MOBILE_AGENT_BRANCH_MAX = 80;
export const MOBILE_AGENT_PROJECT_MAX = 80;
/** Another agent's ref lives two minutes and only for the phone it was minted for. */
export const MOBILE_AGENT_REF_TTL_MS = 2 * 60_000;
export const MOBILE_AGENT_REF = /^ag_[0-9a-f]{32}$/;
const WORKROOM_REF = /^[A-Za-z0-9_-]{8,160}$/;
export const isMobileAgentWorkroomRef = (value: unknown): value is string => typeof value === 'string' && WORKROOM_REF.test(value) && !MOBILE_AGENT_REF.test(value);
const CONTROL_ID = /^[A-Za-z0-9_-]{8,160}$/;
export const isMobileAgentRef = (value: unknown): value is string => typeof value === 'string' && MOBILE_AGENT_REF.test(value);

/** One line of display text: no control, bidi or zero-width characters, collapsed spaces, bounded. */
export function mobileAgentText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, names: readonly string[]) =>
  Object.keys(v).length === names.length && names.every(name => Object.hasOwn(v, name));
const ROW_KEYS = ['ref', 'kind', 'projectId', 'project', 'agent', 'surface', 'state', 'title', 'branch', 'ageSeconds', 'open'] as const;
const bounded = (v: unknown, max: number) => typeof v === 'string' && mobileAgentText(v, max) === v;

/** Strict both ways: a row is either a Workroom (opens on the phone) or another agent (a Mac-minted ref). */
export function normalizeMobileAgents(value: unknown): MobileAgents {
  const fail = (): never => { throw Error('에이전트 목록 응답 형식이 올바르지 않습니다.'); };
  if (!plain(value) || !exactKeys(value, ['rows']) || !Array.isArray(value.rows) || value.rows.length > MOBILE_AGENT_LIMIT) return fail();
  const refs = new Set<string>();
  const rows = value.rows.map((r: unknown): MobileAgentRow => {
    if (!plain(r) || !exactKeys(r, ROW_KEYS)) return fail();
    const kind = r.kind as MobileAgentKind;
    if (!MOBILE_AGENT_KINDS.includes(kind)) return fail();
    if (kind === 'workroom' ? !(typeof r.ref === 'string' && WORKROOM_REF.test(r.ref)) || r.surface !== 'workroom' || r.open !== 'workroom'
      : !isMobileAgentRef(r.ref) || r.surface === 'workroom' || r.open === 'workroom') return fail();
    if (refs.has(r.ref as string)) return fail();
    refs.add(r.ref as string);
    if (typeof r.projectId !== 'string' || !CONTROL_ID.test(r.projectId) || !bounded(r.project, MOBILE_AGENT_PROJECT_MAX)) return fail();
    if (!MOBILE_AGENT_NAMES.includes(r.agent as MobileAgentName) || !MOBILE_AGENT_SURFACES.includes(r.surface as MobileAgentSurface)
      || !MOBILE_AGENT_STATES.includes(r.state as MobileAgentState) || !MOBILE_AGENT_OPENS.includes(r.open as MobileAgentOpen)) return fail();
    if (r.state === 'needs-answer' && kind !== 'workroom' && r.surface !== 'desktop-app') return fail();
    if (r.title !== null && !bounded(r.title, MOBILE_AGENT_TITLE_MAX)) return fail();
    if (r.branch !== null && !bounded(r.branch, MOBILE_AGENT_BRANCH_MAX)) return fail();
    if (!Number.isSafeInteger(r.ageSeconds) || (r.ageSeconds as number) < 0 || (r.ageSeconds as number) > 7 * 86_400) return fail();
    return {
      ref: r.ref as string, kind, projectId: r.projectId, project: r.project as string, agent: r.agent as MobileAgentName,
      surface: r.surface as MobileAgentSurface, state: r.state as MobileAgentState, title: r.title as string | null,
      branch: r.branch as string | null, ageSeconds: r.ageSeconds as number, open: r.open as MobileAgentOpen,
    };
  });
  return { rows };
}

/** Every refusal of an open. The phone shows its own sentence for each; no host error, path or title crosses. */
export const MOBILE_AGENT_OPEN_CODES = [
  'ref-expired',     // unknown, expired, or minted for another phone
  'session-ended',   // no longer observed on the Mac
  'session-moved',   // now in another project, outside this phone's projects, or on another surface
  'request-reused',  // this requestId already answered another ref
  'busy',            // another open is switching windows right now
] as const;
export type MobileAgentOpenCode = typeof MOBILE_AGENT_OPEN_CODES[number];
/** `brought`: what the Mac brought forward (`screen`: nothing — no window or app it could name). `screenFingerprint`: this
 *  Mac's AgentsToZ Screen identity for the phone's Viewer, or null when Screen is not set up here. */
export type MobileAgentOpenResult =
  | { status: 'opened'; brought: Exclude<MobileAgentOpen, 'workroom'>; screenFingerprint: string | null }
  | { status: 'refused'; code: MobileAgentOpenCode };
export function normalizeMobileAgentOpen(value: unknown): MobileAgentOpenResult {
  const fail = (): never => { throw Error('에이전트 열기 응답 형식이 올바르지 않습니다.'); };
  if (!plain(value)) return fail();
  if (value.status === 'opened') {
    if (!exactKeys(value, ['status', 'brought', 'screenFingerprint']) || !['window', 'app', 'screen'].includes(value.brought as string)
      || value.screenFingerprint !== null && !(typeof value.screenFingerprint === 'string' && /^[0-9a-f]{64}$/.test(value.screenFingerprint))) return fail();
    return { status: 'opened', brought: value.brought as 'window' | 'app' | 'screen', screenFingerprint: value.screenFingerprint as string | null };
  }
  if (value.status === 'refused' && exactKeys(value, ['status', 'code']) && MOBILE_AGENT_OPEN_CODES.includes(value.code as MobileAgentOpenCode))
    return { status: 'refused', code: value.code as MobileAgentOpenCode };
  return fail();
}
export const MOBILE_AGENT_OPEN_TEXT: Record<MobileAgentOpenCode, string> = {
  'ref-expired': '목록이 오래되었습니다. 새로고침한 뒤 다시 누르세요.',
  'session-ended': '이 에이전트는 Mac에서 더 이상 보이지 않습니다. 끝났을 수 있습니다.',
  'session-moved': '이 에이전트의 프로젝트나 실행 위치가 바뀌었습니다. 새로고침한 뒤 다시 누르세요.',
  'request-reused': '같은 요청이 다른 에이전트에 이미 쓰였습니다. 다시 누르세요.',
  'busy': 'Mac이 다른 창을 여는 중입니다. 잠시 후 다시 누르세요.',
};

export const MOBILE_AGENT_LABEL: Record<MobileAgentName, string> = {
  claude: 'Claude', codex: 'Codex', hermes: 'Hermes', agy: 'Antigravity', gemini: 'Gemini', other: 'AI',
};
export const MOBILE_AGENT_SURFACE_LABEL: Record<MobileAgentSurface, string> = {
  workroom: '워크룸', orca: 'Orca', cmux: 'cmux', iterm: 'iTerm', terminal: '터미널', vscode: 'VS Code',
  'desktop-app': '데스크톱 앱', background: '백그라운드', unknown: '다른 앱',
};

/** 「에이전트 화면」: what one screen read answers. `text` is the newest rows of the agent's terminal as plain text (no
 *  escape sequences, control or bidi characters), bounded in rows, columns and bytes; `capturedAt` is when the Mac read it.
 *  `unavailable` names why there is no text: `no-preview` — the agent runs where the Mac has no text screen to read (a
 *  desktop app, iTerm, Terminal, VS Code, a background agent); `unreadable` — Orca/cmux/the Workroom did not give one now. */
export const MOBILE_AGENT_SCREEN_ROWS = 80;
export const MOBILE_AGENT_SCREEN_COLS = 160;
/** The rows' share of one reply: the workspace frame is 8,500 bytes with its envelope (docs/claude/remote-control.md). */
export const MOBILE_AGENT_SCREEN_BYTES = 7_200;
export const MOBILE_AGENT_SCREEN_UNAVAILABLE = ['no-preview', 'unreadable'] as const;
export const MOBILE_AGENT_SCREEN_CODES = ['ref-expired', 'session-ended', 'session-moved', 'busy'] as const;
export type MobileAgentScreenUnavailable = typeof MOBILE_AGENT_SCREEN_UNAVAILABLE[number];
export type MobileAgentScreenCode = typeof MOBILE_AGENT_SCREEN_CODES[number];
export type MobileAgentScreenResult =
  | { status: 'text'; lines: string[]; truncated: boolean; capturedAt: string }
  | { status: 'unavailable'; reason: MobileAgentScreenUnavailable; capturedAt: string }
  | { status: 'refused'; code: MobileAgentScreenCode };

const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][^\u001b]*\u001b\\|[@-_])/g;
/** One screen row for the phone: escape sequences gone, tabs as spaces, no control/bidi/zero-width characters, trailing
 *  spaces trimmed, at most MOBILE_AGENT_SCREEN_COLS characters. */
export function mobileAgentScreenRow(value: string): string {
  const plainRow = value.replace(ANSI, '').replace(/\t/g, '  ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+$/, '');
  const chars = [...plainRow];
  return chars.length <= MOBILE_AGENT_SCREEN_COLS ? plainRow : chars.slice(0, MOBILE_AGENT_SCREEN_COLS).join('').replace(/\s+$/, '');
}
/** The newest rows that fit: blank rows at the end dropped, then the oldest rows cut until rows and bytes fit. */
export function mobileAgentScreenLines(rows: readonly string[]): {lines: string[]; truncated: boolean} {
  const all = rows.flatMap(row => row.split(/\r?\n|\r/)).map(mobileAgentScreenRow);
  while (all.length && !all[all.length - 1]) all.pop();
  let start = Math.max(0, all.length - MOBILE_AGENT_SCREEN_ROWS), bytes = 0;
  const encoder = new TextEncoder();
  for (let i = all.length - 1; i >= start; i--) {
    const size = encoder.encode(JSON.stringify(all[i])).length + 1;
    if (bytes + size > MOBILE_AGENT_SCREEN_BYTES) { start = i + 1; break; }
    bytes += size;
  }
  const lines = all.slice(start);
  while (lines.length && !lines[0]) lines.shift();
  return {lines, truncated: start > 0};
}
const isoTime = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));
export function normalizeMobileAgentScreen(value: unknown): MobileAgentScreenResult {
  const fail = (): never => { throw Error('에이전트 화면 응답 형식이 올바르지 않습니다.'); };
  if (!plain(value)) return fail();
  if (value.status === 'text') {
    if (!exactKeys(value, ['status', 'lines', 'truncated', 'capturedAt']) || typeof value.truncated !== 'boolean' || !isoTime(value.capturedAt)
      || !Array.isArray(value.lines) || value.lines.length > MOBILE_AGENT_SCREEN_ROWS
      || !value.lines.every(line => typeof line === 'string' && mobileAgentScreenRow(line) === line)) return fail();
    if (new TextEncoder().encode(JSON.stringify(value.lines)).length > MOBILE_AGENT_SCREEN_BYTES + 2) return fail();
    return { status: 'text', lines: [...value.lines as string[]], truncated: value.truncated, capturedAt: value.capturedAt };
  }
  if (value.status === 'unavailable') {
    if (!exactKeys(value, ['status', 'reason', 'capturedAt']) || !MOBILE_AGENT_SCREEN_UNAVAILABLE.includes(value.reason as MobileAgentScreenUnavailable) || !isoTime(value.capturedAt)) return fail();
    return { status: 'unavailable', reason: value.reason as MobileAgentScreenUnavailable, capturedAt: value.capturedAt };
  }
  if (value.status === 'refused' && exactKeys(value, ['status', 'code']) && MOBILE_AGENT_SCREEN_CODES.includes(value.code as MobileAgentScreenCode))
    return { status: 'refused', code: value.code as MobileAgentScreenCode };
  return fail();
}
export const MOBILE_AGENT_SCREEN_TEXT: Record<MobileAgentScreenUnavailable | MobileAgentScreenCode, string> = {
  'no-preview': '미리보기 없음 — 이 앱의 화면은 Mac 화면으로 보세요.',
  'unreadable': '지금은 이 터미널의 화면을 읽지 못했습니다. 잠시 후 다시 확인합니다.',
  'ref-expired': '목록이 오래되었습니다. 목록으로 돌아가 새로고침하세요.',
  'session-ended': '이 에이전트는 Mac에서 더 이상 보이지 않습니다. 끝났을 수 있습니다.',
  'session-moved': '이 에이전트의 프로젝트나 실행 위치가 바뀌었습니다. 목록으로 돌아가 새로고침하세요.',
  'busy': 'Mac이 다른 화면을 읽는 중입니다. 잠시 후 다시 확인합니다.',
};
