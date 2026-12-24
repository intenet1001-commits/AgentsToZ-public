/**
 * M3 (2026-12-05): the phone's live read of one open Workroom session — `workroom.turns.v5` with `latestOnly` — for the
 * progress strip (src/WorkroomLiveStrip.tsx), the answer card's evidence and the follow-up/compaction checks. It reads only.
 *
 * When it reads (`workroomLiveNextRead`, pure):
 *  1. at once when the view opens, and on a `wake` (a written request receipt, an answer key sent, a compaction sent, the
 *     page shown again);
 *  2. when the screen changes (`changeKey`), at most every 1.2 s;
 *  3. once more 4 s after the last change — waiting for an answer (1.5 s still) and a finished turn (3 s quiet) are decided
 *     on the Mac only after the screen stops, so a read on change alone would miss them;
 *  4. every 10 s while the AI works (the note and the count) or a question waits (the answer card holds a needs-answer
 *     reading until a newer successful reading says otherwise, two minutes at most — re-review R6 — so a still question
 *     screen must keep being read, review M3-1);
 *  5. never while the page is hidden or the hook is off (offline, another view).
 * One read at a time. A Mac that does not answer v5 is told once (`old-mac`) and never asked again by this view; the
 * caller then falls back to the activity look (src/useRemoteWorkroomActivity.ts).
 */
import {useEffect, useRef, useState} from 'react';
import {workroomEffortUnsupported} from './workroomEffortView';
import {workroomConversationIsLive, type WorkroomConversation, type WorkroomConversationLive} from './workroomPhoneTurnsProtocol';
import {workroomHostClockOffset, workroomKeepHostClockOffset, type WorkroomHostClock} from './workroomTurnElapsed';

export const WORKROOM_LIVE_CHANGE_MS = 1_200;
export const WORKROOM_LIVE_SETTLE_MS = 4_000;
export const WORKROOM_LIVE_WORKING_MS = 10_000;

/** Thrown by the caller's read when negotiation reaches an action older than v5: the strip has nothing to read there. */
export const WORKROOM_LIVE_UNAVAILABLE = '이 Mac은 진행 띠를 보내지 않습니다.';

export interface WorkroomLiveCadence {
  /** When the last read started (null: none yet). */
  lastReadAt: number | null;
  /** The last screen change (null: none since the view opened). */
  changedAt: number | null;
  /** A receipt or other wake still needs a new read, even when it shares the last read's clock tick. */
  wakePending: boolean;
  /** The last answer said the AI works or waits for an answer: read every 10 s (`workroomLivePeriodic`). */
  working: boolean;
}

/** When the next read is due (epoch ms; `now` or earlier means at once), or null when none is. Pure. */
export function workroomLiveNextRead(c: WorkroomLiveCadence, now: number): number | null {
  if (c.lastReadAt === null) return now;
  const due: number[] = [];
  if (c.wakePending) due.push(now);
  if (c.changedAt !== null) {
    if (c.changedAt > c.lastReadAt) due.push(Math.max(c.changedAt, c.lastReadAt + WORKROOM_LIVE_CHANGE_MS));
    else if (c.lastReadAt < c.changedAt + WORKROOM_LIVE_SETTLE_MS) due.push(c.changedAt + WORKROOM_LIVE_SETTLE_MS);
  }
  if (c.working) due.push(c.lastReadAt + WORKROOM_LIVE_WORKING_MS);
  return due.length ? Math.min(...due) : null;
}

/** Whether a state is read every 10 s: the AI works, or a question waits (the card needs a fresh reading). */
export function workroomLivePeriodic(state: string | undefined): boolean {
  return state === 'working' || state === 'needs-answer';
}

/** After one read: the effect that sent it plans the next; a closed one hands over to the live effect, if any (same session). */
export function workroomLiveAfterRead(closed: boolean, sameSession: boolean, planOwn: () => void, planCurrent: () => void): void {
  if (!closed) planOwn();
  else if (sameSession) planCurrent();
}

/**
 * How long a needs-answer reading keeps the answer card up (re-review R6). A failed read keeps the last reading, and a read
 * over the relay can take seconds, so a 20 s freshness from its arrival dropped the card while the question still waited.
 * Now only a newer successful reading that is not needs-answer ends it, or two minutes with no reading at all. A stale card
 * cannot send a wrong answer: a tap checks the question on screen first (src/workroomAnswerSend.ts).
 */
export const WORKROOM_LIVE_ANSWER_HOLD_MS = 120_000;

export function workroomLiveAnswerWaiting(found: {live: {state: string} | null; at: number} | null, now: number): boolean {
  return !!found && found.live?.state === 'needs-answer' && now - found.at <= WORKROOM_LIVE_ANSWER_HOLD_MS;
}

export type WorkroomLiveState =
  | {status: 'unknown'}
  | {status: 'old-mac'}
  /** `offset`: the Mac's clock minus this device's (src/workroomTurnElapsed.ts); `at`: when this answer arrived here. */
  | {status: 'found'; live: WorkroomConversationLive; offset: number; at: number; failed: boolean};

/** What one read's failure means: an older Mac (stop for good), or a passing failure (keep the last answer). */
export function workroomLiveRefused(error: unknown): boolean {
  return workroomEffortUnsupported(error) || (error instanceof Error && error.message === WORKROOM_LIVE_UNAVAILABLE);
}

export function useWorkroomLive({enabled, sessionKey, ask, changeKey, wake}: {
  /** Reads only while true (a remote session view on screen, online). Off keeps the last answer. */
  enabled: boolean;
  /** The session the reads belong to; another one starts over. */
  sessionKey: string;
  /** One v5 read with `latestOnly`. */
  ask: () => Promise<WorkroomConversation>;
  /** Changes when the session's screen changed. */
  changeKey: string;
  /** Bumped by the caller to read at once (a written receipt, an answer key, a compaction). */
  wake: number;
}): WorkroomLiveState {
  const [state, setState] = useState<WorkroomLiveState>({status: 'unknown'});
  const askRef = useRef(ask); askRef.current = ask;
  const cadence = useRef<WorkroomLiveCadence>({lastReadAt: null, changedAt: null, wakePending: false, working: false});
  const control = useRef({session: sessionKey, generation: 0, reading: false, refused: false, clock: null as WorkroomHostClock | null});
  const kick = useRef<() => void>(() => {});
  // Another session: forget everything this one learned (the negotiation itself belongs to the host and stays).
  if (control.current.session !== sessionKey) {
    control.current = {session: sessionKey, generation: control.current.generation + 1, reading: false, refused: false, clock: null};
    cadence.current = {lastReadAt: null, changedAt: null, wakePending: false, working: false};
  }
  const [shownFor, setShownFor] = useState(sessionKey);
  if (shownFor !== sessionKey) { setShownFor(sessionKey); setState({status: 'unknown'}); }
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined, closed = false;
    const c = control.current;
    const read = async () => {
      timer = undefined;
      if (closed || c.reading || c.refused || document.hidden) return;
      const mine = c.generation;
      c.reading = true;
      cadence.current = {...cadence.current, lastReadAt: Date.now(), wakePending: false};
      try {
        const conversation = await askRef.current();
        if (mine !== control.current.generation) return;
        if (!workroomConversationIsLive(conversation)) { c.refused = true; setState({status: 'old-mac'}); return; }
        const at = Date.now(), measured = workroomHostClockOffset(conversation.now, at);
        // The largest recent offset lost the least time in transit; a clock step leaves it within a few readings (src/workroomTurnElapsed.ts).
        if (measured !== null) c.clock = workroomKeepHostClockOffset(c.clock, measured);
        cadence.current = {...cadence.current, working: workroomLivePeriodic(conversation.live?.state)};
        setState({status: 'found', live: conversation, offset: c.clock?.offset ?? 0, at, failed: false});
      } catch (error) {
        if (mine !== control.current.generation) return;
        if (workroomLiveRefused(error)) { c.refused = true; setState({status: 'old-mac'}); return; }
        setState(previous => previous.status === 'found' ? {...previous, failed: true} : previous);
      } finally {
        if (mine === control.current.generation) c.reading = false;
        // Turned off and on while this read was out: the newer effect's planner found it reading and set no timer, so it
        // plans now (review M3-8). `kick` is a no-op while the hook is off.
        workroomLiveAfterRead(closed, mine === control.current.generation, plan, () => kick.current());
      }
    };
    const plan = () => {
      clearTimeout(timer); timer = undefined;
      if (closed || c.reading || c.refused || document.hidden) return;
      const now = Date.now(), due = workroomLiveNextRead(cadence.current, now);
      if (due !== null) timer = setTimeout(read, Math.max(0, due - now));
    };
    kick.current = plan;
    const onVisible = () => { if (document.visibilityState === 'visible') { cadence.current = {...cadence.current, wakePending: true}; plan(); } else { clearTimeout(timer); timer = undefined; } };
    document.addEventListener('visibilitychange', onVisible);
    plan();
    return () => { closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); kick.current = () => {}; };
  }, [enabled, sessionKey]);
  const firstChange = useRef(true);
  useEffect(() => {
    if (firstChange.current) { firstChange.current = false; return; }
    cadence.current = {...cadence.current, changedAt: Date.now()};
    kick.current();
  }, [changeKey]);
  const firstWake = useRef(true);
  useEffect(() => {
    if (firstWake.current) { firstWake.current = false; return; }
    cadence.current = {...cadence.current, wakePending: true};
    kick.current();
  }, [wake]);
  return shownFor === sessionKey ? state : {status: 'unknown'};
}
