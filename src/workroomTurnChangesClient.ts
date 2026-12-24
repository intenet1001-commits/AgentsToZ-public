/**
 * The window's side of «files changed per turn»: asking this Mac's host (src/workroomTurnChanges.ts) and keeping the
 * counts in the turn log. No React here, so the asking rule can be tested on its own.
 *
 * Asked once per ended turn — when its end is seen — never on a timer. One exception, bounded: when the answer does not
 * yet hold that end's count (the host's read waits only WORKROOM_TURN_CHANGE_READ_WAIT_MS and a comparison can queue
 * behind other sessions'; or the host could not be asked), it is asked once more after WORKROOM_TURN_CHANGE_RETRY_MS.
 * Never a third time: a row then stays without a count rather than being polled for.
 *
 * The last answer per session stays in this window's memory (M4, 2026-12-05) so the 「이번 턴 변경」 strip under the
 * terminal (src/WorkroomTurnEndStrip.tsx) shows the files of an ended turn without asking a second time: the asks above
 * fill it, the strip only reads it. Memory only, like the host's — paths never reach browser storage.
 */
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {terminalLocalRequest} from './aiTerminalClient';
import {isDeployedWeb} from './lib/env';
import {recordWorkroomTurnChanges} from './workroomTurnLog';
import {normalizeWorkroomTurnChangesResponse, WORKROOM_TURN_CHANGES_OPERATION, type WorkroomTurnChangeSummary} from './workroomTurnChangesProtocol';

export const WORKROOM_TURN_CHANGE_RETRY_MS = 6_000;

type TurnChangesTransport = (sessionId: string) => Promise<unknown>;
const localTurnChanges: TurnChangesTransport = sessionId => terminalLocalRequest(AI_TERMINAL_PREFIX, {operation: WORKROOM_TURN_CHANGES_OPERATION, sessionId});
let turnChangesTransport: TurnChangesTransport = localTurnChanges;
/** Ended turns whose count was already asked for, by `session:start:end`. */
const askedTurnChanges = new Set<string>();
/** At most this many sessions' last answers are kept; the oldest read goes first. */
export const WORKROOM_TURN_CHANGE_MEMORY_SESSIONS = 32;
const lastAnswers = new Map<string, readonly WorkroomTurnChangeSummary[]>();
const answerListeners = new Set<() => void>();
export function setWorkroomTurnChangesTransportForTests(transport: TurnChangesTransport | null) {
  turnChangesTransport = transport ?? localTurnChanges; askedTurnChanges.clear(); lastAnswers.clear();
}

/** The host's last answer for `sessionId` in this window (with paths), or null when none was received. Asks nothing. */
export function lastWorkroomTurnChanges(sessionId: string): readonly WorkroomTurnChangeSummary[] | null {
  return lastAnswers.get(sessionId) ?? null;
}
/** Called after any session's answer changes in this window. */
export function subscribeWorkroomTurnChanges(listener: () => void): () => void {
  answerListeners.add(listener);
  return () => { answerListeners.delete(listener); };
}
function keepAnswer(sessionId: string, turns: readonly WorkroomTurnChangeSummary[]) {
  lastAnswers.delete(sessionId);
  lastAnswers.set(sessionId, turns);
  while (lastAnswers.size > WORKROOM_TURN_CHANGE_MEMORY_SESSIONS) lastAnswers.delete(lastAnswers.keys().next().value!);
  for (const listener of [...answerListeners]) { try { listener(); } catch { /* one screen's failure does not stop the others */ } }
}

/**
 * Asks the host what each turn of `sessionId` changed, keeps the counts in this Mac's turn log and returns the summaries
 * (with their paths). null when the host could not be asked — the caller shows that, it does not ask again by itself.
 * A received answer also replaces this window's last answer for the session; a failed ask keeps the previous one.
 */
export async function loadWorkroomTurnChanges(sessionId: string): Promise<WorkroomTurnChangeSummary[] | null> {
  if (isDeployedWeb()) return null;
  try {
    const {turns} = normalizeWorkroomTurnChangesResponse(await turnChangesTransport(sessionId));
    recordWorkroomTurnChanges(sessionId, turns);
    keepAnswer(sessionId, turns);
    return turns;
  } catch { return null; }
}

/**
 * Called with the ended turns a window shows. Asks for those not asked before; an end whose count the answer lacks
 * (missing, or counted before this end — a reopened turn's earlier count) gets the one later ask.
 */
export function askWorkroomTurnChanges(sessionId: string, ended: readonly {startedAt: number; endedAt: number}[],
  later: (work: () => void, ms: number) => void = (work, ms) => { setTimeout(work, ms); }): void {
  const wanted = ended.filter(turn => !askedTurnChanges.has(`${sessionId}:${turn.startedAt}:${turn.endedAt}`));
  if (!wanted.length) return;
  if (askedTurnChanges.size > 4000) askedTurnChanges.clear();
  for (const turn of wanted) askedTurnChanges.add(`${sessionId}:${turn.startedAt}:${turn.endedAt}`);
  void loadWorkroomTurnChanges(sessionId).then(answer => {
    if (wanted.every(turn => answer?.some(item => item.startedAt === turn.startedAt && item.at >= turn.endedAt))) return;
    later(() => { void loadWorkroomTurnChanges(sessionId); }, WORKROOM_TURN_CHANGE_RETRY_MS);
  });
}
