/**
 * 「압축」 in the Workroom (2026-12-05, phone UX quick win 2): `/compact` from a button beside the context reading, on the
 * phone (next to its input) and on the desktop (beside the footer's context chip). Pure; browser-safe.
 *
 * - It types `/compact` + Enter through the surface's ordinary input path (the same one the slash favorites use), only on a
 *   person's second tap (「압축」 → 「압축 보내기」). Nothing here ever sends: a state only says what the person may press.
 * - What became of it is judged the way the dock judges its own /compact (src/contextCommandOutcome.ts,
 *   `advanceContextCommandTrack`): a context reading this device first saw after the send that is lower than the one the
 *   person saw when pressing. No evidence within CONTEXT_COMPACT_WAIT_MS → 「보냄 · 확인 안 됨」. The Workroom has no
 *   compaction row to read here (that evidence lives on the Mac's `/api/context-usage`), so 「요약 완료」 needs a reading.
 * - A send whose transport failed may still have been written: it is 「보냈는지 확인 안 됨」 and is waited on exactly like
 *   a sent one — never sent again on its own. Until an attempt is settled (evidence, or the wait ran out) the button stays off.
 * - Off while the AI works (the CLI would queue it behind the turn) or waits for an answer (the keys would answer the question),
 *   with the reason in words. Hidden for an agent without a compact command (only Claude Code and Codex have `/compact`).
 * - M3 C8 (2026-12-05): on a Mac that answers `workroom.turns.v5`, the transcript's compaction mark is evidence too. At the
 *   second tap the panel keeps C0 — the strip's last `live.compaction` (null: none seen) — and where the Mac's time at the tap
 *   is known (the strip's clock offset — after a small clock step it can run ahead of the Mac by up to 30 s for a few readings, and a
 *   mark written in that span is then taken as older than the tap and waits for the other evidence), that too. A mark other than C0, not older than the
 *   tap, settles it as 「압축됨 · 152k → 18k 토큰」. Whichever evidence comes first settles it, once; an unknown send is
 *   settled the same way and still never sent again. Without a v5 reading at the tap the mark is not used (no C0 to tell old
 *   from new). The blocking decision takes a fresh v5 state first (`workroomCompactBlocking`) and the screen only without it.
 */
import {advanceContextCommandTrack, CONTEXT_COMPACT_WAIT_MS, type ContextCommandRow, type ContextCommandTrack} from './contextCommandOutcome';
import {parseWorkroomAnswerChoices} from './workroomAnswerChoices';
import type {WorkroomCompactionMark, WorkroomSessionLiveState} from './workroomPhoneTurnsProtocol';

export const WORKROOM_COMPACT_COMMAND = '/compact';
/** The agents whose CLI takes `/compact` typed into its composer (src/workroomCliCommands.ts lists it for exactly these). */
export function workroomCompactCommand(agent: string | undefined): typeof WORKROOM_COMPACT_COMMAND | null {
  return agent === 'claude' || agent === 'codex' ? WORKROOM_COMPACT_COMMAND : null;
}

/** The context reading the footer shows, and when this device first saw that exact reading (its own clock). */
export interface WorkroomContextReading {
  sessionId: string;
  /** Used %, or null when not measured. */
  percent: number | null;
  /** What makes a reading new: Claude's statusline capture time, Codex's footer value. */
  key: string | null;
  seenAt: number;
}

export type WorkroomCompactState =
  | {phase: 'idle'}
  | {phase: 'confirm'; sessionId: string}
  | {phase: 'sending'; sessionId: string; startedAt: number; beforePercent: number | null; markBase?: WorkroomCompactMarkBase}
  /** `sent`: the Mac took the input. `unknown`: the send failed in a way that may still have written it. */
  | {phase: 'sent' | 'unknown'; track: ContextCommandTrack; markBase?: WorkroomCompactMarkBase};

/** C0 at the second tap: the strip's last compaction mark, and the Mac's time at the tap when the offset is known. */
export interface WorkroomCompactMarkBase {
  mark: WorkroomCompactionMark | null;
  macTapAt: number | null;
}

/** What the strip last read, for C0 and as evidence: its compaction mark and the Mac's clock offset (src/useWorkroomLive.ts). */
export interface WorkroomCompactLive {
  sessionId: string;
  mark: WorkroomCompactionMark | null;
  offset: number | null;
}

export const WORKROOM_COMPACT_IDLE: WorkroomCompactState = {phase: 'idle'};

export interface WorkroomCompactAvailability {
  shown: boolean;
  enabled: boolean;
  /** Why it is off, in words beside it; '' when on. */
  reason: string;
  /** The same in a few words, for a one-line footer; '' when on. */
  short: string;
}

export const WORKROOM_COMPACT_REASON = {
  running: 'AI가 일하는 중입니다. 이 턴이 끝난 뒤 압축할 수 있습니다.',
  waiting: 'AI가 답을 기다립니다. 질문에 먼저 답한 뒤 압축할 수 있습니다.',
  pending: '보낸 압축의 결과를 기다리는 중입니다. 다시 보내지 않습니다.',
} as const;
const SHORT = {running: '턴이 끝난 뒤', waiting: '답한 뒤', pending: '결과 기다리는 중'} as const;

/** An attempt still waiting for its evidence (or for its wait to run out). */
export function workroomCompactPending(state: WorkroomCompactState): boolean {
  return state.phase === 'sending' || ((state.phase === 'sent' || state.phase === 'unknown') && !state.track.outcome);
}

export function workroomCompactAvailability(input: {agent: string | undefined; sessionRunning: boolean; running: boolean; waiting: boolean; state: WorkroomCompactState}): WorkroomCompactAvailability {
  if (!workroomCompactCommand(input.agent) || !input.sessionRunning) return {shown: false, enabled: false, reason: '', short: ''};
  const off = (why: keyof typeof SHORT): WorkroomCompactAvailability => ({shown: true, enabled: false, reason: WORKROOM_COMPACT_REASON[why], short: SHORT[why]});
  if (workroomCompactPending(input.state)) return off('pending');
  if (input.waiting) return off('waiting');
  if (input.running) return off('running');
  return {shown: true, enabled: true, reason: '', short: ''};
}

/** First tap: ask. Only from a settled state, and only when it may be pressed. */
export function requestWorkroomCompact(state: WorkroomCompactState, sessionId: string, availability: WorkroomCompactAvailability): WorkroomCompactState {
  return availability.enabled && !workroomCompactPending(state) ? {phase: 'confirm', sessionId} : state;
}

/** Second tap: the send starts now. Only from the question asked for this very session. */
export function beginWorkroomCompact(state: WorkroomCompactState, sessionId: string, reading: WorkroomContextReading | null, now: number, live: WorkroomCompactLive | null = null): WorkroomCompactState | null {
  if (state.phase !== 'confirm' || state.sessionId !== sessionId) return null;
  const markBase: WorkroomCompactMarkBase | undefined = live?.sessionId === sessionId ? {mark: live.mark, macTapAt: live.offset === null ? null : now + live.offset} : undefined;
  return {phase: 'sending', sessionId, startedAt: now, beforePercent: reading?.sessionId === sessionId ? reading.percent : null, ...(markBase ? {markBase} : {})};
}

function track(state: Extract<WorkroomCompactState, {phase: 'sending'}>, sentAt: number): ContextCommandTrack {
  return {id: `workroom-compact-${state.startedAt}`, sessionId: state.sessionId, command: 'compact', surface: 'workroom',
    startedAt: state.startedAt, sentAt, beforePercent: state.beforePercent, windowSize: null, workroomSessionId: state.sessionId};
}

/**
 * The send's answer. `written`: the Mac took it. `refused`: it was never handed over (offline, no permission — the panel
 * already said why), so nothing is pending. `failed`: the request went out and its answer did not come back as a success:
 * it may have been written, so it is waited on like a sent one.
 */
export function settleWorkroomCompactSend(state: WorkroomCompactState, result: 'written' | 'refused' | 'failed', now: number): WorkroomCompactState {
  if (state.phase !== 'sending') return state;
  if (result === 'refused') return WORKROOM_COMPACT_IDLE;
  return {phase: result === 'written' ? 'sent' : 'unknown', track: track(state, now), ...(state.markBase ? {markBase: state.markBase} : {})};
}

/** One step on a fresh reading or a clock tick. Never sends; only says what is now known. */
export function advanceWorkroomCompact(state: WorkroomCompactState, input: {reading: WorkroomContextReading | null; sessionRunning: boolean; now: number}): WorkroomCompactState {
  if (state.phase !== 'sent' && state.phase !== 'unknown') return state;
  const {reading} = input;
  const row: ContextCommandRow | null = reading && reading.sessionId === state.track.sessionId
    ? {sessionId: reading.sessionId, usedPercent: reading.percent, usedTokens: null, windowSize: null,
      capturedAt: new Date(reading.seenAt).toISOString(), surfacePresence: input.sessionRunning ? 'live' : 'gone'}
    : input.sessionRunning ? null : {sessionId: state.track.sessionId, usedPercent: null, usedTokens: null, windowSize: null, surfacePresence: 'gone'};
  const next = advanceContextCommandTrack(state.track, row ? [row] : [], input.now);
  return next === state.track ? state : {...state, track: next};
}

/**
 * The transcript's compaction mark as evidence (C8). Only against a C0 kept at the tap; the same mark as C0, one older than
 * the tap, or another session's is not evidence. A settled result is never replaced, so two evidences settle it once.
 */
export function observeWorkroomCompaction(state: WorkroomCompactState, live: WorkroomCompactLive | null, now: number): WorkroomCompactState {
  if ((state.phase !== 'sent' && state.phase !== 'unknown') || !state.markBase || !live || live.sessionId !== state.track.sessionId) return state;
  const outcome = state.track.outcome;
  if (outcome && outcome.kind !== 'unconfirmed') return state;
  const mark = live.mark, base = state.markBase;
  if (!mark || mark.at === base.mark?.at || (base.macTapAt !== null && mark.at < base.macTapAt)) return state;
  return {...state, track: {...state.track, outcome: {kind: 'compacted', at: now, source: 'record', fromPercent: state.track.beforePercent, toPercent: null,
    fromTokens: mark.beforeTokens, toTokens: mark.afterTokens}}};
}

/**
 * Whether the AI works or waits for an answer, for the blocking decision: a v5 state read within `freshMs` first; the
 * screen's guess only without one.
 */
export function workroomCompactBlocking(input: {live: {state: WorkroomSessionLiveState; at: number} | null; now: number; freshMs: number; screenRunning: boolean; screenWaiting: boolean}): {running: boolean; waiting: boolean} {
  const {live} = input;
  if (live && input.now - live.at <= input.freshMs) return {running: live.state === 'working' || live.state === 'starting', waiting: live.state === 'needs-answer'};
  return {running: input.screenRunning, waiting: input.screenWaiting};
}

const tokenText = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** The short line beside the button. `detail`: the full sentence (title / screen reader). */
export function workroomCompactStatus(state: WorkroomCompactState): {tone: 'waiting' | 'done' | 'unconfirmed'; text: string; detail: string} | null {
  if (state.phase === 'sending') return {tone: 'waiting', text: '압축 보내는 중…', detail: '/compact를 보내는 중입니다.'};
  if (state.phase !== 'sent' && state.phase !== 'unknown') return null;
  const outcome = state.track.outcome;
  if (!outcome) return state.phase === 'sent'
    ? {tone: 'waiting', text: '압축 보냄 · 확인 중', detail: '/compact를 보냈습니다. 컨텍스트가 줄어드는지 기다리는 중입니다.'}
    : {tone: 'waiting', text: '보냈는지 확인 안 됨 · 확인 중', detail: '/compact 전송의 응답을 받지 못했습니다. 쓰였을 수 있어 다시 보내지 않고, 컨텍스트가 줄어드는지 기다리는 중입니다.'};
  if (outcome.kind === 'compacted') {
    if (typeof outcome.fromTokens === 'number' && typeof outcome.toTokens === 'number') {
      const tokens = ` · ${tokenText(outcome.fromTokens)} → ${tokenText(outcome.toTokens)} 토큰`;
      return {tone: 'done', text: `압축됨${tokens}`, detail: `대화 기록에 압축 표식이 남았습니다${tokens}.`};
    }
    if (outcome.source === 'record') return {tone: 'done', text: '압축됨', detail: '대화 기록에 압축 표식이 남았습니다.'};
    const from = outcome.fromPercent, to = outcome.toPercent;
    const change = from !== null && to !== null ? ` · ${Math.round(from)}% → ${Math.round(to)}% 사용` : '';
    return {tone: 'done', text: `압축됨${change}`, detail: `압축 뒤 컨텍스트 사용량이 줄었습니다${change}.`};
  }
  return {tone: 'unconfirmed', text: '보냄 · 확인 안 됨',
    detail: `${CONTEXT_COMPACT_WAIT_MS / 60_000}분 안에 컨텍스트 감소가 보이지 않았습니다. 터미널에서 확인하세요. /compact는 다시 보내지 않았습니다.`};
}

/**
 * The phone's live sign that a turn runs: Claude Code and Codex both print 「esc to interrupt」 under their composer while
 * they work (src/externalCliEffort.ts reads the same words). Only the last rows count — an answer quoting the words sits
 * higher. The phone's activity states are not re-read while its session view is open, so they alone would go stale.
 */
export function workroomScreenSaysWorking(screen: string): boolean {
  const rows = screen.split('\n').filter(row => row.trim()).slice(-8);
  return rows.some(row => /(?:^|[\s(·•])esc to interrupt\b/i.test(row));
}

/**
 * The phone's live sign that a question waits (round 3 follow-up): the numbered choices the CLI draws at the bottom of the
 * screen the phone holds now — the reading its answer card uses (src/workroomAnswerChoices.ts). Like 「esc to interrupt」 it
 * is read from the screen each time. The activity state a full-screen view was opened with, and the answer keys aimed from
 * its 「응답 필요」 row, are not re-read there: after the question they still said needs-answer and kept 「압축」 off.
 */
export function workroomScreenAsks(screen: string): boolean {
  return parseWorkroomAnswerChoices(screen) !== null;
}

/** A phone's activity state read this long ago still says what the session is doing; older ones are not trusted to block. */
export const WORKROOM_COMPACT_ACTIVITY_FRESH_MS = 20_000;
