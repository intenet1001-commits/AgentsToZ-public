/**
 * The Mac's in-memory record of each Workroom session's turns, for the phone's 「대화」 view (r11, src/workroomPhoneTurnsProtocol.ts).
 *
 * The desktop keeps its own copy in browser storage (src/workroomTurnLog.ts), fed by what one window happened to see. The
 * host sees every transition (the activity board tells it each one as it logs it) and every request it writes, so its
 * record has no gaps while the session lives. Memory only, bounded per session and in sessions; nothing is written to
 * disk, and a restart of the app starts it empty (the phone then shows fewer turns, never invented ones).
 *
 * Same narrowing as the desktop log: a line written while the session was asking a question (an answer — possibly a code
 * or a token) is never recorded; only the first line of a request is kept (src/workroomRequestPreview.ts); an answer is
 * kept only as the CLI recorded it at an exact turn end, cut to the r9 reply budget.
 */
import type {WorkroomActivity} from './aiTerminalActivity';
import {WORKROOM_REPLY_TEXT_BYTES, workroomReplyWireBytes} from './workroomLastReplyProtocol';
import {workroomPreviewLine} from './workroomRequestPreview';
import type {WorkroomTurnChangeSummary} from './workroomTurnChangesProtocol';
import {buildWorkroomTurnTimeline, type WorkroomTurn, type WorkroomTurnChange, type WorkroomTurnEvent, type WorkroomTurnRequest} from './workroomTurnModel';
import type {WorkroomHistoryTurnRow} from './workroomHistoryTurnsHost';
import {workroomConversationWire, type WorkroomConversation} from './workroomPhoneTurnsProtocol';
import type {WorkroomTurnRuntime} from './workroomTurnRuntime';

export const WORKROOM_PHONE_TURNS_SESSIONS = 48;
export const WORKROOM_PHONE_TURNS_EVENTS = 240;
export const WORKROOM_PHONE_TURNS_REQUESTS = 80;
export const WORKROOM_PHONE_TURNS_ANSWERS = 24;

interface Record {
  events: WorkroomTurnEvent[];
  requests: WorkroomTurnRequest[];
  answers: {revision: number; text: string}[];
  runtimes: {revision: number; endedAt: number; runtime: WorkroomTurnRuntime}[];
}

function cut(text: string): string {
  const trimmed = text.trim();
  if (workroomReplyWireBytes(trimmed) <= WORKROOM_REPLY_TEXT_BYTES) return trimmed;
  let out = '', used = 0;
  for (const c of trimmed) { const size = workroomReplyWireBytes(c); if (used + size > WORKROOM_REPLY_TEXT_BYTES) break; out += c; used += size; }
  return out;
}

/** The host's counts for the timeline, each with the time its comparison was taken: a count belongs to the end before it. */
function counts(changes: readonly WorkroomTurnChangeSummary[]): WorkroomTurnChange[] {
  return changes.flatMap((change): WorkroomTurnChange[] => {
    if (change.skipped) return [{startedAt: change.startedAt, at: change.at, skipped: change.skipped}];
    if (typeof change.files !== 'number') return [];
    return [{startedAt: change.startedAt, at: change.at, files: change.files, added: change.added ?? 0, deleted: change.deleted ?? 0, exactLines: change.exactLines !== false, committed: !!change.committed}];
  });
}

/** Each finished turn's answer by its start: the answer kept under the revision whose latest exact end is that turn's end. */
function answersOf(record: Record, turns: readonly WorkroomTurn[]): Map<number, string> {
  const endOf = new Map<number, number>();
  for (const event of record.events) if (event.state === 'turn-finished' && event.exact) endOf.set(event.turn, event.since);
  const revisionAt = new Map<number, number>();
  for (const [revision, since] of endOf) revisionAt.set(since, revision);
  const answers = new Map<number, string>();
  for (const turn of turns) {
    if (turn.endedAt === null || turn.outcome !== 'finished' || !turn.endExact) continue;
    const revision = revisionAt.get(turn.endedAt);
    const answer = revision === undefined ? undefined : record.answers.find(item => item.revision === revision);
    if (answer) answers.set(turn.startedAt, answer.text);
  }
  return answers;
}

/**
 * M5-6: told after each change, synchronously, so the encrypted turn store can keep the session (src/workroomTurnStore.ts).
 * `urgent`: a turn started or ended, or a request or an answer came — written at once; anything else is gathered.
 * `ended`: a turn (or the session) ended — its file count arrives later, so the store asks again.
 */
export type WorkroomTurnsChange = (sessionId: string, urgent: boolean, ended: boolean) => void;

export class WorkroomPhoneTurnsRecorder {
  #sessions = new Map<string, Record>();
  constructor(private readonly onChange?: WorkroomTurnsChange) {}
  #changed(sessionId: string, urgent: boolean, ended = false) {
    try { this.onChange?.(sessionId, urgent, ended); } catch { /* the store is a convenience; recording never waits for it */ }
  }

  #record(sessionId: string, create: boolean): Record | undefined {
    let record = this.#sessions.get(sessionId);
    if (record) { this.#sessions.delete(sessionId); this.#sessions.set(sessionId, record); return record; }
    if (!create) return undefined;
    record = {events: [], requests: [], answers: [], runtimes: []};
    this.#sessions.set(sessionId, record);
    while (this.#sessions.size > WORKROOM_PHONE_TURNS_SESSIONS) this.#sessions.delete(this.#sessions.keys().next().value!);
    return record;
  }

  /** Every transition the activity board logs (its `onTransition`). Must return at once. */
  observe(event: WorkroomActivity & {sessionId: string}): void {
    const record = this.#record(event.sessionId, true)!;
    record.events.push({state: event.state, since: event.since, turn: event.turn, exact: event.exact,
      ...(event.exitCode !== undefined ? {exitCode: event.exitCode} : {}), ...(event.cause ? {cause: event.cause} : {})});
    if (record.events.length > WORKROOM_PHONE_TURNS_EVENTS) this.#trim(record, record.events[record.events.length - WORKROOM_PHONE_TURNS_EVENTS]!.since);
    const ended = event.state === 'turn-finished' || event.state === 'exited';
    this.#changed(event.sessionId, ended || (event.state === 'working' && event.exact), ended);
  }

  /** A request written to the CLI. `answering`: the session was asking a question — the line is an answer, not recorded. */
  request(sessionId: string, text: string, at: number, answering = false): void {
    const line = workroomPreviewLine(text);
    if (!sessionId || !line || answering) return;
    const record = this.#record(sessionId, true)!;
    record.requests.push({at, line});
    if (record.requests.length > WORKROOM_PHONE_TURNS_REQUESTS) this.#trim(record, record.requests[record.requests.length - WORKROOM_PHONE_TURNS_REQUESTS]!.at);
    this.#changed(sessionId, true);
  }

  /** The answer the CLI recorded at the exact end of input revision `revision` (a later text for the same revision replaces it). */
  answer(sessionId: string, revision: number, text: string): void {
    const kept = cut(text);
    if (!kept) return;
    const record = this.#record(sessionId, true)!;
    record.answers = [...record.answers.filter(answer => answer.revision !== revision), {revision, text: kept}].slice(-WORKROOM_PHONE_TURNS_ANSWERS);
    this.#changed(sessionId, true);
  }

  /** An exact end with no text for `revision`: an answer kept earlier for it is not this turn's. */
  noAnswer(sessionId: string, revision: number): void {
    const record = this.#record(sessionId, false);
    if (record) { record.answers = record.answers.filter(answer => answer.revision !== revision); this.#changed(sessionId, false); }
  }

  /** Evidence from the exact turn-end event. A later answer without the same native binding clears the evidence. */
  runtime(sessionId: string, revision: number, endedAt: number, runtime?: WorkroomTurnRuntime): void {
    const record = this.#record(sessionId, !!runtime);
    if (!record) return;
    record.runtimes = record.runtimes.filter(item => item.revision !== revision);
    if (runtime) record.runtimes.push({revision, endedAt, runtime});
    if (record.runtimes.length > WORKROOM_PHONE_TURNS_ANSWERS) record.runtimes.shift();
  }

  forget(sessionId: string): void { this.#sessions.delete(sessionId); }

  /** Drops events and requests older than `from` together, so an old row never keeps its request without its outcome. */
  #trim(record: Record, from: number) {
    record.events = record.events.filter(event => event.since >= from);
    record.requests = record.requests.filter(request => request.at >= from);
    record.runtimes = record.runtimes.filter(item => item.endedAt >= from);
  }

  /**
   * The session's conversation for the phone. `changes`: the host's per-turn file counts (src/workroomTurnChanges.ts).
   * An answer belongs to the finished turn whose exact transcript end carried the same input revision (the revision the
   * host recorded the answer under — a keystroke during the turn, such as answering a permission menu, moves it past the
   * request's own revision), and only the latest such end of that revision takes it.
   */
  /**
   * M5: every turn this boot holds for the session, oldest first, each with its whole kept answer (≤ the reply budget) —
   * for a saved conversation's earlier turns (src/workroomHistoryTurnsHost.ts) and the encrypted turn store. Null when this
   * boot never saw the session. Read-only.
   */
  history(sessionId: string, changes: readonly WorkroomTurnChangeSummary[] = []): WorkroomHistoryTurnRow[] | null {
    const record = this.#sessions.get(sessionId);
    if (!record) return null;
    const turns = buildWorkroomTurnTimeline({events: record.events, requests: record.requests, changes: counts(changes)});
    const answers = answersOf(record, turns);
    return turns.map(turn => ({request: turn.request, startedAt: turn.startedAt, endedAt: turn.endedAt, endExact: turn.endExact, outcome: turn.outcome,
      files: turn.changes && !('skipped' in turn.changes) ? turn.changes.files : null, answer: answers.get(turn.startedAt) ?? null}));
  }

  /** M5 review 3 MR2: how many turns this boot holds for the session (null: never saw it) — no counts, no answers, no wait. */
  held(sessionId: string): number | null {
    const record = this.#sessions.get(sessionId);
    return record ? buildWorkroomTurnTimeline({events: record.events, requests: record.requests}).length : null;
  }

  conversation(sessionId: string, changes: readonly WorkroomTurnChangeSummary[] = [], withRuntime = false,
    active?: {startedAt: number; runtime: WorkroomTurnRuntime}, pending?: {revision: number; endedAt: number},
    fit: {budget?: number; limit?: number} = {}): WorkroomConversation {
    const record = this.#sessions.get(sessionId);
    if (!record) return {turns: [], earlier: 0};
    const turns = buildWorkroomTurnTimeline({events: record.events, requests: record.requests, changes: counts(changes)});
    // The latest exact turn end of each revision, by its time.
    const endOf = new Map<number, number>();
    for (const event of record.events) if (event.state === 'turn-finished' && event.exact) endOf.set(event.turn, event.since);
    const revisionAt = new Map<number, number>();
    for (const [revision, since] of endOf) revisionAt.set(since, revision);
    const answers = new Map<number, string>();
    const runtime = withRuntime ? new Map<number, WorkroomTurnRuntime>() : undefined;
    const ambiguousEnds = new Set<number>();
    if (runtime) {
      const seen = new Set<number>();
      for (const turn of turns) {
        if (turn.endedAt === null) continue;
        if (seen.has(turn.endedAt)) ambiguousEnds.add(turn.endedAt);
        seen.add(turn.endedAt);
      }
    }
    let pendingIndex: number | undefined;
    for (const turn of turns) {
      if (turn.endedAt === null || turn.outcome !== 'finished' || !turn.endExact) continue;
      const revision = revisionAt.get(turn.endedAt);
      const answer = revision === undefined ? undefined : record.answers.find(item => item.revision === revision);
      if (answer) answers.set(turn.startedAt, answer.text);
      if (runtime && !ambiguousEnds.has(turn.endedAt)) {
        const item = record.runtimes.find(item => item.revision === revision && item.endedAt === turn.endedAt);
        if (item) runtime.set(turn.index, item.runtime);
        else if (answer && pending?.revision === revision && pending?.endedAt === turn.endedAt) pendingIndex = turn.index;
      }
    }
    if (runtime && active) {
      const matching = turns.filter(turn => turn.startedAt === active.startedAt);
      const turn = matching.length === 1 ? matching[0] : undefined;
      if (turn && turn.endedAt === null && (turn.outcome === 'running' || turn.outcome === 'needs-answer')) runtime.set(turn.index, active.runtime);
    }
    return workroomConversationWire(turns, answers, runtime, !!active, pendingIndex, fit);
  }
}
