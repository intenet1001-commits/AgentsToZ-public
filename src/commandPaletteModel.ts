/**
 * The main window's 「찾기」 palette (⌘K on a Mac, the 「찾기」 button everywhere) — the pure part: which tabs exist,
 * which rows each tab shows in which order, and why an action is off. src/CommandPalette.tsx draws it.
 *
 * It sends nothing and reads nothing on its own. Projects come from the list the App already holds; actions are the
 * App's own buttons; sessions come only from a source the App passes in (the seam below). Without that source there
 * is no 「세션」 tab and the 「전체」 tab has no session rows.
 *
 * Integration seam (desktop plan #3, package A): `CommandPaletteExtensions`.
 *  - `sessions`: B0's session directory snapshot (src/sessionDirectorySnapshotCache.ts) adapted to `PaletteSessionSource`.
 *    Opening goes through the directory (requestWorkroomSessionOpen), never straight to a remote Mac.
 *  - `actions`: 「기록」(#4), 「자동화」(#5), 「워크트리 정리 검토」(#7). An extra action the App does not pass is hidden.
 */
import {matchesSearchText} from './searchText';
import {matchesProjectSearch, type ProjectSearchable} from './projectSearch';

export type PaletteTab = 'all' | 'projects' | 'sessions' | 'actions';
export const PALETTE_TAB_LABELS: Record<PaletteTab, string> = {all: '전체', projects: '프로젝트', sessions: '세션', actions: '동작'};

export interface PaletteProject {
  id: string;
  /** The name the sidebar shows. */
  name: string;
  category?: string;
  /** The folder the row names by its last two segments. */
  folderPath?: string;
  running?: boolean;
  /** Last visit or commit (ms), for 「최근 프로젝트」 when nothing is typed. */
  lastActivity?: number;
  /** Every field the sidebar search reads (aliases, codes, paths). */
  search: ProjectSearchable;
}

/** A registered project as the App holds it — the fields the palette row and the sidebar search read. */
export interface PaletteProjectSource extends ProjectSearchable {
  id: string;
  name: string;
  isRunning?: boolean;
}

/**
 * One palette row from a registered project. `shownName` is the name the sidebar shows (a project linked to long-term
 * memory shows the memory's name); the row carries that name, and the project's own name stays searchable as the
 * sidebar keeps it (src/App.tsx `searchFilteredPorts`).
 */
export function paletteProjectFrom(project: PaletteProjectSource, shownName: string | undefined, lastActivity?: number): PaletteProject {
  const name = shownName ?? project.name;
  const search: ProjectSearchable = name === project.name
    ? project
    : {...project, name, searchAliases: [...(project.searchAliases ?? []), project.name]};
  return {
    id: project.id, name, category: project.category, folderPath: project.worktreePath || project.folderPath,
    running: !!project.isRunning, lastActivity: lastActivity || undefined, search,
  };
}

/** Built-in actions are always listed; `EXTRA_ACTIONS` only when the App wires them (the integration step). */
export type PaletteActionId =
  | 'new-session' | 'new-project' | 'open-sessions' | 'history' | 'automations' | 'worktree-cleanup'
  | 'agentstoz-rooms' | 'ai-usage' | 'app-settings' | 'shortcuts';
export type PaletteExtraActionId = 'history' | 'automations' | 'worktree-cleanup' | 'agentstoz-rooms';
export const EXTRA_ACTIONS: readonly PaletteExtraActionId[] = ['history', 'automations', 'worktree-cleanup', 'agentstoz-rooms'];

interface ActionSpec {id: PaletteActionId; label: string; hint: string; keywords: readonly string[]}
const ACTION_CATALOG: readonly ActionSpec[] = [
  {id: 'new-session', label: '새 작업 세션', hint: '선택한 프로젝트에서 요청을 쓰기 시작합니다', keywords: ['워크룸', 'claude', 'codex', '시작']},
  {id: 'new-project', label: '새 프로젝트', hint: '새 폴더를 만들거나 기존 폴더를 등록합니다', keywords: ['추가', '등록', '폴더']},
  {id: 'open-sessions', label: '대화 세션 열기', hint: '모든 기기의 작업 세션 목록', keywords: ['워크룸', '세션 목록']},
  {id: 'agentstoz-rooms', label: '아젠투지 대화', hint: '전체방과 기기별 방을 엽니다', keywords: ['OPS 수신', 'Windows 등록', '커뮤니티', 'AgentsToZ Chat']},
  {id: 'history', label: '기록', hint: '모든 세션을 시간순으로 봅니다', keywords: ['지난 대화', '히스토리']},
  {id: 'automations', label: '자동화', hint: '예약 작업과 루틴을 한 목록에서 봅니다', keywords: ['예약', '루틴', '스케줄']},
  {id: 'worktree-cleanup', label: '워크트리 정리 검토', hint: '머지된 워크트리를 확인하고 정리합니다', keywords: ['브랜치', '정리', 'worktree']},
  {id: 'ai-usage', label: 'AI 사용량', hint: '주간 사용량과 열린 AI 세션', keywords: ['사용량', '한도', 'usage']},
  {id: 'app-settings', label: '앱 설정', hint: '일반 · 기본 AI · 계정 · 기기·동기화', keywords: ['설정', '테마', '언어', '동기화', '데이터 동기화']},
  {id: 'shortcuts', label: '단축키', hint: '앱이 쓰는 단축키 목록', keywords: ['키보드', '?']},
];

/** What the App says about one action: present = listed; a reason = listed but off, with that reason shown. */
export interface PaletteActionState {disabledReason?: string | null}
export type PaletteActionStates = Partial<Record<PaletteActionId, PaletteActionState>>;

export interface PaletteAction {id: PaletteActionId; label: string; hint: string; keywords: readonly string[]; disabledReason: string | null}

/** The catalog order, keeping only what the App passed. An extra action left out is hidden, never shown as broken. */
export function resolvePaletteActions(states: PaletteActionStates): PaletteAction[] {
  return ACTION_CATALOG.flatMap(spec => {
    const state = states[spec.id];
    if (!state) return [];
    const reason = typeof state.disabledReason === 'string' && state.disabledReason.trim() ? state.disabledReason.trim() : null;
    return [{...spec, disabledReason: reason}];
  });
}

/**
 * One session row as the palette shows it. Only screen text and an opaque key: the source keeps whatever it needs to
 * open the session (device, session ID) on its side, so nothing here can be sent anywhere.
 */
export interface PaletteSessionItem {
  key: string;
  kind: 'live' | 'past';
  title: string;
  project: string;
  /** 「이 Mac」 or the device's name. */
  device: string;
  /** 「실행 중」·「확인할 세션」·「종료」·「저장된 대화」. */
  status: string;
  /** Start (live) or last activity (past), ms; null when unknown. */
  at: number | null;
}

export interface PaletteSessionSource {
  items: readonly PaletteSessionItem[];
  /** Status lines under the list (「세션을 새로 읽는 중…」, 「기기 N대를 읽지 못했습니다 — …」). */
  notes?: readonly string[];
  /** Enter (alt: ⌥Enter). Live: open through the session directory; past: open its resume review only. */
  activate(item: PaletteSessionItem, alt: boolean): void;
  /** The palette tells the source what is on screen; the source alone decides whether a read is due. */
  demand?(state: {tab: PaletteTab; query: string}): void;
}

export interface PaletteExtraAction {run(): void; disabledReason?: string | null}
export interface CommandPaletteExtensions {
  sessions?: PaletteSessionSource;
  actions?: Partial<Record<PaletteExtraActionId, PaletteExtraAction>>;
}

export type PaletteRow =
  | {kind: 'project'; key: string; project: PaletteProject}
  | {kind: 'session'; key: string; session: PaletteSessionItem}
  | {kind: 'action'; key: string; action: PaletteAction};

export function paletteTabs(hasSessions: boolean): PaletteTab[] {
  return hasSessions ? ['all', 'projects', 'sessions', 'actions'] : ['all', 'projects', 'actions'];
}

/** How many projects 「전체」 shows when nothing is typed (the most recent ones). */
export const RECENT_PROJECT_COUNT = 6;

/** 0: the visible name matches, 1: another name (alias, AI name), 2: any other field (path, command, code). */
function projectRank(project: PaletteProject, query: string): number {
  if (matchesSearchText(project.name, query)) return 0;
  const names = [project.search.aiName, ...(project.search.searchAliases ?? [])].filter((v): v is string => typeof v === 'string');
  return names.some(name => matchesSearchText(name, query)) ? 1 : 2;
}

const byRecent = (a: PaletteProject, b: PaletteProject) =>
  (b.lastActivity ?? 0) - (a.lastActivity ?? 0) || a.name.localeCompare(b.name, 'ko');

export function matchPaletteProjects(projects: readonly PaletteProject[], rawQuery: string): PaletteProject[] {
  const query = rawQuery.trim();
  if (!query) return [...projects].sort(byRecent);
  return projects
    .filter(project => matchesProjectSearch(project.search, query))
    .map(project => ({project, rank: projectRank(project, query)}))
    .sort((a, b) => a.rank - b.rank || byRecent(a.project, b.project))
    .map(entry => entry.project);
}

export function matchPaletteActions(actions: readonly PaletteAction[], rawQuery: string): PaletteAction[] {
  const query = rawQuery.trim();
  if (!query) return [...actions];
  return actions.filter(action => [action.label, action.hint, ...action.keywords].some(text => matchesSearchText(text, query)));
}

export function matchPaletteSessions(items: readonly PaletteSessionItem[], rawQuery: string): PaletteSessionItem[] {
  const query = rawQuery.trim();
  if (!query) return [...items];
  return items.filter(item => [item.title, item.project, item.device, item.status].some(text => matchesSearchText(text, query)));
}

export interface PaletteRowInput {
  tab: PaletteTab;
  query: string;
  projects: readonly PaletteProject[];
  actions: readonly PaletteAction[];
  sessions?: readonly PaletteSessionItem[];
}

/**
 * The rows of one tab, in order. 「전체」: with nothing typed — running sessions, then the most recent projects, then
 * actions (no past conversations); with a query — the session finder's order: live, projects, actions, past.
 */
export function buildPaletteRows({tab, query, projects, actions, sessions = []}: PaletteRowInput): PaletteRow[] {
  const typed = query.trim().length > 0;
  const projectRows = (list: readonly PaletteProject[]): PaletteRow[] => list.map(project => ({kind: 'project', key: `project:${project.id}`, project}));
  const actionRows = (list: readonly PaletteAction[]): PaletteRow[] => list.map(action => ({kind: 'action', key: `action:${action.id}`, action}));
  const sessionRows = (list: readonly PaletteSessionItem[]): PaletteRow[] => list.map(session => ({kind: 'session', key: `session:${session.key}`, session}));
  const matchedSessions = matchPaletteSessions(sessions, query);
  const live = matchedSessions.filter(item => item.kind === 'live');
  const past = matchedSessions.filter(item => item.kind === 'past');
  switch (tab) {
    case 'projects': return projectRows(matchPaletteProjects(projects, query));
    case 'actions': return actionRows(matchPaletteActions(actions, query));
    case 'sessions': return sessionRows([...live, ...past]);
    case 'all': {
      const matchedProjects = matchPaletteProjects(projects, query);
      if (!typed) return [...sessionRows(live), ...projectRows(matchedProjects.slice(0, RECENT_PROJECT_COUNT)), ...actionRows(actions)];
      return [...sessionRows(live), ...projectRows(matchedProjects), ...actionRows(matchPaletteActions(actions, query)), ...sessionRows(past)];
    }
  }
}

/** A disabled row stays visible with its reason; Enter on it does nothing. */
export function paletteRowDisabledReason(row: PaletteRow): string | null {
  return row.kind === 'action' ? row.action.disabledReason : null;
}

/** The folder's last two segments — enough to tell two checkouts apart without a full path. */
export function folderTail(folderPath: string | undefined): string {
  if (!folderPath) return '';
  const parts = folderPath.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/');
}

/** ↑/↓ wrap around; a list with nothing in it keeps no active row. */
export function movePaletteIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return (current + delta + length) % length;
}

/**
 * Which row stays highlighted after the list changes (streamed sessions, a saved-conversation page arriving). The same
 * row — by its key — while it is still among the shown rows; otherwise the nearest index to where the highlight was
 * (clamped to the list); 0 when nothing was pinned; -1 for an empty list. Enter then runs the row the person was looking
 * at, never the one that slid under the highlight.
 */
export function paletteActiveIndex(keys: readonly string[], pinnedKey: string | null, fallbackIndex: number, shown: number = keys.length): number {
  const length = Math.min(shown, keys.length);
  if (length <= 0) return -1;
  if (pinnedKey !== null) {
    const found = keys.indexOf(pinnedKey);
    if (found >= 0 && found < length) return found;
  }
  return Math.max(0, Math.min(fallbackIndex, length - 1));
}

/** 「‘{질의}’와 맞는 항목이 없습니다」, or the tab's own empty line when nothing is typed. */
export function paletteEmptyText(tab: PaletteTab, query: string): string {
  const typed = query.trim();
  if (typed) return `‘${typed}’와 맞는 항목이 없습니다`;
  if (tab === 'projects') return '등록된 프로젝트가 없습니다';
  if (tab === 'sessions') return '보이는 작업 세션이 없습니다';
  return '보여 줄 항목이 없습니다';
}
