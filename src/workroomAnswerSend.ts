/**
 * M3 (2026-12-05), journey ②: what happened to an answer the phone sent from the labeled answer card. Pure; browser-safe.
 *
 * A tap first checks that the question on screen is still the one the card showed (`workroomAnswerMayTap`); otherwise
 * nothing is sent and the card is drawn again. The key then goes once through the existing key path. The card stays
 * hidden for that session while the answer is unsettled (sending, sent, unknown) — before, a cursor or spinner change
 * could bring the same question's card back after 1.5 s and a second tap would type the digit twice.
 *
 * Evidence, with no clock conversion: the Mac's live record from `workroom.turns.v5` — its state left needs-answer
 * (delivered), or it is a different question (`since` ≠ the S0 kept at the tap). An older Mac's evidence is the screen:
 * the choices are gone and it says the AI works. After 「다시 답하기」 that evidence may be the earlier answer's, so it
 * confirms the newer one only after its own written receipt (round 3 S6). An answer with a written receipt and no evidence
 * 30 s after the tap (or after a late receipt) ends with 「보냄 · 화면에서 확인하세요」; one with no receipt 30 s after the tap
 * is unknown (review M3-2).
 * Nothing here ever sends again: an unknown result is said so, and 「다시 답하기」 is a person's choice after a warning.
 */
import type {WorkroomSessionLiveState} from './workroomPhoneTurnsProtocol';

export const WORKROOM_ANSWER_EVIDENCE_MS = 30_000;

export type WorkroomAnswerSend =
  /** `afterUnsettled`: 「다시 답하기」 left an earlier answer whose result is unknown (round 3 S6). */
  | {phase: 'idle'; afterUnsettled?: true}
  /**
   * `promptKey`: the question the card showed; `since0`: the Mac's needs-answer `since` at the tap (null: no v5);
   * `attempt`: the tap's own time, the identity a receipt must carry to settle it (re-review R5/R11). `afterUnsettled`: sent
   * after 「다시 답하기」 while an earlier answer's result was unknown — the Mac's record or the screen may show that earlier
   * answer, so they confirm this one only after its own written receipt (round 3 S6).
   */
  | {phase: 'sending' | 'sent' | 'unknown'; key: string; promptKey: string; since0: number | null; at: number; attempt: number; /** unknown only: no receipt within the wait. */ timedOut?: boolean; afterUnsettled?: true}
  | {phase: 'confirmed'; outcome: 'working' | 'finished' | 'other'; promptKey: string; at: number}
  | {phase: 'unconfirmed'; promptKey: string; at: number};

export const WORKROOM_ANSWER_IDLE: WorkroomAnswerSend = {phase: 'idle'};

/**
 * One step for one session's answer, kept per session (round 3 S5/S16): a receipt, a timer or a tap for one session never
 * touches another's — before, one shared slot let A's late receipt wipe B's unsettled answer. Unchanged: the same map;
 * idle: the session leaves the map.
 */
export function stepWorkroomAnswerFor(sends: ReadonlyMap<string, WorkroomAnswerSend>, sessionId: string, step: (state: WorkroomAnswerSend) => WorkroomAnswerSend): ReadonlyMap<string, WorkroomAnswerSend> {
  const state = sends.get(sessionId) ?? WORKROOM_ANSWER_IDLE, next = step(state);
  if (next === state) return sends;
  const copy = new Map(sends);
  if (next === WORKROOM_ANSWER_IDLE) copy.delete(sessionId); else copy.set(sessionId, next);
  return copy;
}

/** The question still matches the card: the same parsed choices and the same text around them. */
export function workroomAnswerMayTap(shown: {promptKey: string; context: string}, current: {promptKey: string; context: string}): boolean {
  return !!shown.promptKey && shown.promptKey === current.promptKey && shown.context === current.context;
}

/** `from`: this session's state before the tap; after 「다시 답하기」 the new answer is marked `afterUnsettled`. */
export function beginWorkroomAnswer(key: string, promptKey: string, since0: number | null, now: number, from?: WorkroomAnswerSend): WorkroomAnswerSend {
  const afterUnsettled = !!from && ('afterUnsettled' in from && from.afterUnsettled || from.phase === 'unknown');
  return {phase: 'sending', key, promptKey, since0, at: now, attempt: now, ...afterUnsettled ? {afterUnsettled: true as const} : {}};
}

/** 「다시 답하기」, after the warning: the card shows again, and the earlier answer stays unsettled in the next one's view. */
export function workroomAnswerAgain(state: WorkroomAnswerSend): WorkroomAnswerSend {
  return state.phase === 'unknown' || (state.phase === 'idle' && state.afterUnsettled) ? {phase: 'idle', afterUnsettled: true} : WORKROOM_ANSWER_IDLE;
}

/** The key path refused to send (offline, no permission): nothing went; the card stays. */
export function refusedWorkroomAnswer(state: WorkroomAnswerSend): WorkroomAnswerSend {
  return state.phase === 'sending' ? WORKROOM_ANSWER_IDLE : state;
}

/**
 * The Mac said whether it took the key (written) or the result is unknown — for the answer begun at `attempt` only: a late
 * receipt for an earlier answer (timed out, then 「다시 답하기」) never settles a newer one (re-review R5/R11). A receipt that
 * comes after the wait already turned its send into 「확인 안 됨」 still counts (review M3-2): written moves it to
 * 「답 보냄 · 확인 중」 from now; a failure leaves it unknown.
 */
export function settleWorkroomAnswer(state: WorkroomAnswerSend, attempt: number, written: boolean, now?: number): WorkroomAnswerSend {
  if (!('attempt' in state) || state.attempt !== attempt) return state;
  if (state.phase === 'sending') return {...state, phase: written ? 'sent' : 'unknown'};
  if (state.phase === 'unknown' && state.timedOut && written) return {phase: 'sent', key: state.key, promptKey: state.promptKey, since0: state.since0, at: now ?? state.at, attempt, ...state.afterUnsettled ? {afterUnsettled: true as const} : {}};
  return state;
}

export type WorkroomAnswerEvidence =
  | {kind: 'live'; state: WorkroomSessionLiveState; since: number}
  | {kind: 'screen'; choicesShown: boolean; working: boolean};

/**
 * One piece of evidence. A different question returns to idle (its own card shows); unrelated evidence changes nothing.
 * After 「다시 답하기」 the evidence may be the earlier answer's, so it confirms only an answer whose own receipt said written.
 */
export function observeWorkroomAnswer(state: WorkroomAnswerSend, evidence: WorkroomAnswerEvidence, now: number): WorkroomAnswerSend {
  if (state.phase !== 'sending' && state.phase !== 'sent' && state.phase !== 'unknown') return state;
  if (evidence.kind === 'live') {
    if (evidence.state === 'needs-answer') return state.since0 !== null && evidence.since !== state.since0 ? WORKROOM_ANSWER_IDLE : state;
    if (state.afterUnsettled && state.phase !== 'sent') return state;
    return {phase: 'confirmed', outcome: evidence.state === 'working' ? 'working' : evidence.state === 'turn-finished' || evidence.state === 'idle' ? 'finished' : 'other', promptKey: state.promptKey, at: now};
  }
  // The screen is evidence only where the Mac sends no live record.
  if (state.since0 !== null || (state.afterUnsettled && state.phase !== 'sent')) return state;
  return !evidence.choicesShown && evidence.working ? {phase: 'confirmed', outcome: 'working', promptKey: state.promptKey, at: now} : state;
}

/**
 * Time passing. An answer the Mac took (`sent`) but never proved ends as 「보냄 · 화면에서 확인하세요」. One with no receipt
 * yet (`sending`) is not 「보냄」: it becomes unknown — the card stays hidden, 「다시 답하기」 is behind a warning, and a late
 * receipt still settles it (review M3-2). Unknown stays unknown. Nothing is ever sent again here.
 */
export function expireWorkroomAnswer(state: WorkroomAnswerSend, now: number): WorkroomAnswerSend {
  if ((state.phase !== 'sending' && state.phase !== 'sent') || now - state.at < WORKROOM_ANSWER_EVIDENCE_MS) return state;
  return state.phase === 'sent' ? {phase: 'unconfirmed', promptKey: state.promptKey, at: now} : {...state, phase: 'unknown', timedOut: true};
}

/** The card stays hidden for this session while the answer is unsettled, whatever the screen does. */
export function workroomAnswerHidesCard(state: WorkroomAnswerSend): boolean {
  return state.phase === 'sending' || state.phase === 'sent' || state.phase === 'unknown';
}

/** The line under the composer, or null. */
export function workroomAnswerStatusText(state: WorkroomAnswerSend): string | null {
  switch (state.phase) {
    case 'sending': return '답 보내는 중…';
    case 'sent': return '답 보냄 · 확인 중';
    case 'unknown': return '보냈는지 확인 안 됨 · 다시 보내지 않았습니다';
    case 'confirmed': return state.outcome === 'working' ? '전달됨 · AI가 다시 일합니다' : state.outcome === 'finished' ? '전달됨 · 턴이 끝났습니다' : '전달됨';
    case 'unconfirmed': return '보냄 · 화면에서 확인하세요';
    default: return null;
  }
}
