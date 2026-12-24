import {phoneDateTime} from './phoneTime';
import {
  MOBILE_AGENT_KINDS, MOBILE_AGENT_LIMIT, MOBILE_AGENT_NAMES, MOBILE_AGENT_PROJECT_MAX, MOBILE_AGENT_STATES, MOBILE_AGENT_SURFACES,
  mobileAgentText, type MobileAgentKind, type MobileAgentName, type MobileAgentRow, type MobileAgentState, type MobileAgentSurface,
} from './mobileAgents';

/**
 * The last 「에이전트」 list each paired Mac gave this phone, so 홈 can draw it at once on a cold open
 * (iPhone, 2026-11-23: the list appeared about 21 s after opening the app — a sleeping Mac is asked over the relay,
 * and until it answers the section was an empty progress line).
 *
 * What is kept is deliberately less than what the Mac sent. Per row: its kind, the project's name, which AI, where it
 * runs, its state and its age. **Never** the conversation title, the branch, the session id or `ag_…` ref, or the
 * project's control id:
 * - project names are already kept per Mac in this browser's storage (src/remoteProjectOptionsCache.ts), so a name here
 *   adds nothing new at rest;
 * - a conversation title is conversation content. The portal keeps content at rest only sealed and only when the person
 *   opted in (src/workroomDraftVault.ts), and its plain records say 「never titles, prompts or paths」
 *   (src/workroomHistoryRemoteProtocol.ts). This list is kept without asking, so it holds no content;
 * - the refs and control ids are what a press sends to the Mac. A saved row has none, so it cannot act: it is shown,
 *   not pressed, until the live list replaces it.
 *
 * Kept for one day — the list itself only covers the last day of work — per Mac, and dropped when that Mac is
 * disconnected (from the phone or by the Mac ending the session), when it says this phone holds no project any more, and
 * for every Mac when the person signs out. Lists past their day are deleted the next time the page opens.
 * A per-viewer convenience, nothing more: storage that is refused, full or cleared reads as no list.
 */
export const REMOTE_AGENTS_LIST_CACHE_PREFIX = 'agentstoz-remote-agents-list:v1:';
/** Older than this, the list is not shown at all: the Mac's own list only reaches back one day. */
export const REMOTE_AGENTS_LIST_CACHE_TTL_MS = 24 * 60 * 60_000;
const MAX_RAW_CHARS = 12_000;
const MAX_AGE_SECONDS = 7 * 86_400;

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'>;
type SweepStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/** One saved row: what an agent is, never what it is talking about and nothing a press could send. */
export interface SavedRemoteAgent {
  kind: MobileAgentKind;
  project: string;
  agent: MobileAgentName;
  surface: MobileAgentSurface;
  state: MobileAgentState;
  ageSeconds: number;
}
export interface SavedRemoteAgentsList { agents: SavedRemoteAgent[]; savedAt: number }

const SAVED_KEYS = ['kind', 'project', 'agent', 'surface', 'state', 'ageSeconds'] as const;
const keyOf = (hostId: string) => /^[A-Za-z0-9_-]{1,80}$/.test(hostId) ? REMOTE_AGENTS_LIST_CACHE_PREFIX + hostId : null;

function savedAgent(value: unknown): SavedRemoteAgent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  // Exactly the saved fields: a record carrying anything else (a title, a ref) was not written by this module.
  if (Object.keys(row).length !== SAVED_KEYS.length || !SAVED_KEYS.every(name => Object.hasOwn(row, name))) return null;
  const kind = row.kind as MobileAgentKind, agent = row.agent as MobileAgentName;
  const surface = row.surface as MobileAgentSurface, state = row.state as MobileAgentState;
  if (!MOBILE_AGENT_KINDS.includes(kind) || !MOBILE_AGENT_NAMES.includes(agent)
    || !MOBILE_AGENT_SURFACES.includes(surface) || !MOBILE_AGENT_STATES.includes(state)) return null;
  // The same shape rules the live list obeys (src/mobileAgents.ts): a Workroom runs in a Workroom, only one waits for an answer.
  if ((kind === 'workroom') !== (surface === 'workroom') || (state === 'needs-answer' && kind !== 'workroom')) return null;
  if (typeof row.project !== 'string' || mobileAgentText(row.project, MOBILE_AGENT_PROJECT_MAX) !== row.project) return null;
  const ageSeconds = row.ageSeconds;
  if (typeof ageSeconds !== 'number' || !Number.isSafeInteger(ageSeconds) || ageSeconds < 0 || ageSeconds > MAX_AGE_SECONDS) return null;
  return {kind, project: row.project, agent, surface, state, ageSeconds};
}

/** The saved list of one Mac, or null: nothing saved, older than a day, from the future, or not what this module wrote. */
export function readRemoteAgentsListCache(storage: ReadStorage | null | undefined, hostId: string, now: number): SavedRemoteAgentsList | null {
  const key = keyOf(hostId);
  if (!storage || !key) return null;
  let raw: string | null;
  try { raw = storage.getItem(key); } catch { return null; }
  if (!raw || raw.length > MAX_RAW_CHARS) return null;
  try {
    const value = JSON.parse(raw) as {savedAt?: unknown; agents?: unknown} | null;
    const savedAt = Number(value?.savedAt);
    if (!Number.isSafeInteger(savedAt) || savedAt > now + 60_000 || now - savedAt > REMOTE_AGENTS_LIST_CACHE_TTL_MS) return null;
    if (!Array.isArray(value?.agents) || value.agents.length > MOBILE_AGENT_LIMIT) return null;
    const agents: SavedRemoteAgent[] = [];
    for (const row of value.agents) {
      const agent = savedAgent(row);
      // One bad row means the record is not ours: show nothing rather than part of it.
      if (!agent) return null;
      agents.push(agent);
    }
    return {agents, savedAt};
  } catch { return null; }
}

/** Keeps what a live read just returned (an empty list too — 「no agents」 replaces the earlier rows). */
export function writeRemoteAgentsListCache(storage: WriteStorage | null | undefined, hostId: string, rows: readonly MobileAgentRow[], now: number): void {
  const key = keyOf(hostId);
  if (!storage || !key) return;
  const agents: SavedRemoteAgent[] = rows.slice(0, MOBILE_AGENT_LIMIT).map(row => ({
    kind: row.kind, project: row.project, agent: row.agent, surface: row.surface, state: row.state, ageSeconds: row.ageSeconds,
  }));
  try { storage.setItem(key, JSON.stringify({savedAt: now, agents})); } catch { /* private browsing or full storage: nothing kept */ }
}

/** A Mac this phone no longer connects to — or that no longer lets it see any project — keeps no list here. */
export function forgetRemoteAgentsListCache(storage: WriteStorage | null | undefined, hostId: string): void {
  const key = keyOf(hostId);
  if (!storage || !key) return;
  try { storage.removeItem(key); } catch { /* nothing to do */ }
}

/** Signing out forgets every Mac's list: the next person on this phone starts from nothing. */
export function forgetAllRemoteAgentsListCaches(storage: SweepStorage | null | undefined): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(REMOTE_AGENTS_LIST_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch { /* nothing to do */ }
}

/**
 * Deletes every saved list that would not be shown any more — past its day, or not what this module wrote — so 「kept for
 * one day」 is true of the storage and not only of the screen, also for a Mac this phone never opens again.
 */
export function pruneRemoteAgentsListCaches(storage: (SweepStorage & ReadStorage) | null | undefined, now: number): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(REMOTE_AGENTS_LIST_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      if (!readRemoteAgentsListCache(storage, key.slice(REMOTE_AGENTS_LIST_CACHE_PREFIX.length), now)) storage.removeItem(key);
    }
  } catch { /* nothing to do */ }
}

/**
 * Rows the list can draw from a saved copy. They carry no title, branch or project id, and their refs are placeholders
 * that name nothing on the Mac — the list never sends them (a saved row cannot be pressed).
 */
export function savedRemoteAgentRows(saved: SavedRemoteAgentsList): MobileAgentRow[] {
  return saved.agents.map((agent, index) => ({
    ref: `saved-${index}`, kind: agent.kind, projectId: '', project: agent.project, agent: agent.agent, surface: agent.surface,
    state: agent.state, title: null, branch: null, ageSeconds: agent.ageSeconds, open: agent.kind === 'workroom' ? 'workroom' : 'screen',
  }));
}

/** The line over saved rows: where the list came from and when, never whether those agents still run. */
export function remoteAgentsSavedNote(savedAt: number, now: number): string {
  const when = phoneDateTime(savedAt, now);
  return `지난번에 받은 에이전트 목록입니다${when ? ` (${when})` : ''} · 연결한 Mac이 새 목록을 보내면 바뀝니다.`;
}
