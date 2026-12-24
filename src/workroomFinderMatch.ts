/**
 * The ⌘K finder's matching, without React (B0, 2026-12-06). The Workroom rail's 「세션 찾기」 (src/WorkroomSessionTabs.tsx)
 * imports it; the main window's command palette can use the same rules, so a word finds the same session in both.
 *
 * Order and wording are the finder's (docs/claude/workroom.md 「⌘K 찾기 창의 「동작」」): every typed word must match;
 * an action whose visible name matches comes before one that matches only by keyword. A live session matches its label,
 * project, parent project, agent and state, plus — on this Mac only — the first or last request typed into it. A saved
 * conversation that is running or already listed as a live session is not offered again.
 */
import {matchesSearchText, normalizeSearchText} from './searchText';
import {matchWorkroomRequest, type WorkroomRequestPreview} from './workroomRequestPreview';

/** One ⌘K finder action: a control the panel already has. Pure data plus the panel's own handler. */
export interface WorkroomFinderAction {
  id: string;
  label: string;
  /** More words that find it (English, other names); never shown. */
  keywords?: string;
  /** The key that does the same outside the finder, e.g. ⌘N; shown as a key cap. */
  shortcut?: string;
  /** Why it cannot run now. The row stays listed (so the reason is readable) and Enter only shows the reason. */
  disabledReason?: string;
  /** A destructive action: drawn in the danger tone. It still keeps its own confirmation. */
  danger?: boolean;
  run: () => void;
}

/** The typed words, lower-cased; an empty query has none. Pure. */
export function workroomFinderTokens(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * The finder's two ways of matching one text against the typed words. `keyboard` also finds Hangul initials and a word
 * typed in the other keyboard layout (the full-screen overview and past conversations); `exact` needs each word as typed
 * (the rail's live rows). No words match everything. Pure.
 */
export function workroomFinderMatcher(tokens: readonly string[], mode: 'keyboard' | 'exact'): (text: string) => boolean {
  if (mode === 'keyboard') return text => tokens.every(token => matchesSearchText(text, token));
  const exact = tokens.map(normalizeSearchText);
  return text => {
    if (!exact.length) return true;
    const normalized = normalizeSearchText(text);
    return exact.every(token => normalized.includes(token));
  };
}

/**
 * The actions matching every typed word. Those whose visible name alone matches come first (「브라우저」 → 보기: 브라우저 before
 * 보기: 나란히, which only lists it as a keyword), otherwise the panel's order. Pure.
 */
export function matchWorkroomFinderActions(actions: readonly WorkroomFinderAction[], tokens: readonly string[]): WorkroomFinderAction[] {
  const matching = (text: string) => tokens.every(token => matchesSearchText(text.toLocaleLowerCase(), token));
  const found = actions.filter(action => matching(`${action.label} ${action.keywords ?? ''}`));
  return [...found.filter(action => matching(action.label)), ...found.filter(action => !matching(action.label))];
}

export interface WorkroomFinderLiveMatch<S> {kind: 'live'; session: S; requestPreview?: string}
export interface WorkroomFinderPastMatch<R> {kind: 'past'; record: R; requestPreview?: string}

/**
 * Live sessions whose metadata (or this Mac's request preview) matches, in the given order. `previewOf` is absent for
 * another Mac or a phone: their sessions are never matched by this Mac's requests. Pure.
 */
export function matchWorkroomFinderLive<S extends {id: string}>(sessions: readonly S[], metadataOf: (session: S) => string,
  matches: (text: string) => boolean, previewOf?: (sessionId: string) => WorkroomRequestPreview | undefined): WorkroomFinderLiveMatch<S>[] {
  return sessions.flatMap(session => {
    const found = matchWorkroomRequest(metadataOf(session), previewOf?.(session.id), matches);
    return found ? [{kind: 'live' as const, session, ...found}] : [];
  });
}

/** Saved conversations worth offering: not running, and not the conversation of a session already listed. Pure. */
export function workroomFinderPastCandidates<R extends {state: string; sessionId: string}>(records: readonly R[], listed: readonly {id: string}[]): R[] {
  return records.filter(record => record.state !== 'running' && !listed.some(session => session.id === record.sessionId));
}

/** At most this many past conversations in the finder. */
export const WORKROOM_FINDER_PAST_LIMIT = 8;

/** Past conversations (see `workroomFinderPastCandidates`) whose metadata or request preview matches, at most eight. Pure. */
export function matchWorkroomFinderPast<R extends {state: string; sessionId: string}>(records: readonly R[], listed: readonly {id: string}[],
  metadataOf: (record: R) => string, matches: (text: string) => boolean,
  previewOf?: (sessionId: string) => WorkroomRequestPreview | undefined): WorkroomFinderPastMatch<R>[] {
  return workroomFinderPastCandidates(records, listed).flatMap(record => {
    const found = matchWorkroomRequest(metadataOf(record), previewOf?.(record.sessionId), matches);
    return found ? [{kind: 'past' as const, record, ...found}] : [];
  }).slice(0, WORKROOM_FINDER_PAST_LIMIT);
}

/**
 * The finder's order: with words, live → actions → past (⌘K, a name, Enter still opens the session); with none, past
 * conversations come before the actions (M5-5: right after a restart nothing runs, so ⌘K → Enter reopens the latest). Pure.
 */
export function orderWorkroomFinderItems<L, A, P>(tokens: readonly string[], live: readonly L[], actions: readonly A[], past: readonly P[]): (L | A | P)[] {
  return tokens.length ? [...live, ...actions, ...past] : [...live, ...past, ...actions];
}
