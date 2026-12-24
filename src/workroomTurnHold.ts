/**
 * The turn hold (real run 2026-12-13, after F4): an instruction another AI or a host service wrote
 * (`workroomDeliveryWaitsForTurnEnd`) that arrives while the CLI's own screen shows a turn still running is not typed into
 * the CLI's native queue — there it ran right after a 7.5-minute max turn at that turn's Opus · max, although it was a
 * routine request (Sonnet · low). AgentsToZ holds it itself: in arrival order per session, delivered one at a time once the
 * screen shows the turn ended (no running marker, an empty composer, no question open), so each request gets its own
 * model and effort decision exactly as if it had arrived while idle.
 *
 * Bounds: `WORKROOM_TURN_HOLD_MAX_MS` from arrival, then not sent with a reason (never typed late). The session exiting or
 * closing, or the service shutting down: not sent. A person's text in the composer at turn end keeps it held (never
 * cleared or overwritten), within the same bound. The queue is this app's memory only: an app restart drops what it held,
 * untyped. An outcome is kept per (owner, session, id), so the same id asked again answers the same held / not-sent state
 * and a delivered one answers its durable receipt — nothing is ever delivered twice.
 *
 * D4 (real run 2026-12-13 09:40, v4304, Claude 2.1.346): Esc during a max turn's thinking interrupts it, and Claude puts the
 * interrupted prompt back into the composer — but for a moment between the interrupt and the restore the composer is empty.
 * The hold released in that gap, the delivery then found the restored text and was refused, and the held instruction ended
 * although nothing had been typed. Now the screen must read ready on `WORKROOM_TURN_HOLD_READY_POLLS` consecutive looks
 * before release, and a delivery refused because the composer was busy (`WorkroomTurnHoldNotReady` — nothing typed,
 * proven by its receipt) goes back to the head of its queue and waits again, within the same bound. Its receipt id is
 * spent (a refused id is never written later), so the next attempt uses the next derived id (`attempt`). Any other refusal,
 * and every unknown outcome, still ends it — never a second delivery.
 */
export const WORKROOM_TURN_HOLD_MAX_MS = 30 * 60_000;
/** How often a held instruction looks at the session's screen. */
export const WORKROOM_TURN_HOLD_POLL_MS = 400;
/**
 * The screen shows no running turn and an empty composer, yet the activity tracker has not called the turn over: after this
 * long the CLI's own screen is taken as the end of the turn (a tracker that missed the turn's end must not hold for 30 min).
 */
export const WORKROOM_TURN_HOLD_SCREEN_SETTLED_MS = 8_000;
/** The settled wait in polls (counted, not clocked: the screen is read at this pace whatever the host clock says). */
const SETTLED_POLLS = Math.ceil(WORKROOM_TURN_HOLD_SCREEN_SETTLED_MS / WORKROOM_TURN_HOLD_POLL_MS);
/** Finished outcomes kept for a same-id retry, oldest first out. */
const OUTCOME_LIMIT = 512;
/**
 * Consecutive ready looks (one poll apart) before a held instruction goes (D4): a composer that is empty only for the moment
 * between Claude's interrupt and its restore of the interrupted prompt is not a turn end.
 */
export const WORKROOM_TURN_HOLD_READY_POLLS = 2;
/** Delivery attempts per held instruction: a busy composer at delivery sends it back to wait at most this many times. */
export const WORKROOM_TURN_HOLD_ATTEMPTS = 8;

/**
 * Thrown by a delivery that typed nothing because the session was not ready after all (a person's text in the composer, as
 * Claude restores an interrupted prompt — D4). The held instruction waits again in its place. `spent`: the attempt's receipt
 * id now answers this refusal for good, so the next attempt must use the next id.
 */
export class WorkroomTurnHoldNotReady extends Error {
  constructor(message: string, readonly spent: boolean) { super(message); this.name = 'WorkroomTurnHoldNotReady'; }
}
/**
 * The write path refused a request because the CLI's composer is not proven empty (src/aiTerminalService.ts): nothing of the
 * request was typed. The message stays the person-facing one; the class lets a held delivery tell this refusal apart.
 */
export class WorkroomComposerBusyError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkroomComposerBusyError'; }
}

/** What the session's screen says right now. */
export type WorkroomTurnHoldProbe =
  | 'gone' // exited, closing, or the service is shutting down
  | 'running' // the CLI's own rows (or its activity tracker) say a turn runs
  | 'busy' // a question is open, or a person has text in the composer: keep holding, never type over it
  | 'settling' // the screen is clean but the activity tracker still says the turn runs
  | 'ready';

export type WorkroomTurnHoldState =
  | {state: 'waiting-for-turn'; position: number; heldAt: number; until: number}
  | {state: 'not-sent'; reason: string}
  | {state: 'delivered'; attempt: number};

type Outcome = {intent: string; state: 'delivered'; attempt: number} | {intent: string; state: 'not-sent'; reason: string};

interface Held<T> {
  key: string; sessionId: string; intent: string; heldAt: number; until: number;
  /** The delivery attempt this item is on (0 first); a spent busy refusal moves it to the next. */
  attempt: number;
  deliver: (attempt: number) => Promise<T>;
  resolve: (value: T) => void; reject: (error: unknown) => void;
  promise: Promise<T>;
}

export class WorkroomTurnHold<T> {
  #queues = new Map<string, Held<T>[]>();
  #workers = new Set<string>();
  #outcomes = new Map<string, Outcome>();
  /** The item being delivered now, per session: still found by its id (position 1) until its outcome is known. */
  #delivering = new Map<string, Held<T>>();
  #closed = false;
  constructor(private readonly deps: {
    now: () => number;
    probe: (sessionId: string) => Promise<WorkroomTurnHoldProbe>;
    sleep?: (ms: number) => Promise<void>;
    /** Tests only: a faster screen pace (the settled wait keeps its count of polls). */
    pollMs?: number;
  }) {}

  /** Whether this session already holds something: a later instruction goes behind it, whatever the screen says. */
  holds(sessionId: string): boolean { return (this.#queues.get(sessionId)?.length ?? 0) > 0; }
  pending(sessionId: string): number { return this.#queues.get(sessionId)?.length ?? 0; }

  /** The same id asked again: its place while held, its not-sent reason, or delivered (its receipt is durable). */
  find(key: string): (WorkroomTurnHoldState & {intent: string; promise?: Promise<T>}) | null {
    for (const [, queue] of this.#queues) {
      const index = queue.findIndex(item => item.key === key);
      if (index >= 0) {
        const item = queue[index]!;
        return {state: 'waiting-for-turn', position: index + 1, heldAt: item.heldAt, until: item.until, intent: item.intent, promise: item.promise};
      }
    }
    for (const [, item] of this.#delivering) if (item.key === key)
      return {state: 'waiting-for-turn', position: 1, heldAt: item.heldAt, until: item.until, intent: item.intent, promise: item.promise};
    const done = this.#outcomes.get(key);
    return done ? {...done} : null;
  }

  /** Holds one instruction at the end of its session's queue; the promise settles with its delivery or refusal. */
  hold(input: {key: string; sessionId: string; intent: string; deliver: (attempt: number) => Promise<T>}): {position: number; heldAt: number; until: number; promise: Promise<T>} {
    if (this.#closed) throw Error('워크룸 서버가 종료 중이라 지시를 보관하지 않았습니다.');
    const heldAt = this.deps.now();
    let resolve!: (value: T) => void, reject!: (error: unknown) => void;
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
    // A caller that does not wait for the outcome must not see an unhandled rejection.
    promise.catch(() => {});
    const item: Held<T> = {...input, heldAt, until: heldAt + WORKROOM_TURN_HOLD_MAX_MS, attempt: 0, resolve, reject, promise};
    const queue = this.#queues.get(input.sessionId) ?? [];
    queue.push(item);
    this.#queues.set(input.sessionId, queue);
    void this.#run(input.sessionId);
    return {position: queue.length, heldAt, until: item.until, promise};
  }

  /** Every held instruction is refused (the service is shutting down): nothing is typed later. */
  close(reason = '워크룸 서버가 종료되어 보관한 지시를 입력하지 않았습니다.') {
    this.#closed = true;
    for (const [sessionId] of this.#queues) this.#refuseAll(sessionId, reason);
  }

  #remember(key: string, outcome: Outcome) {
    this.#outcomes.delete(key);
    this.#outcomes.set(key, outcome);
    while (this.#outcomes.size > OUTCOME_LIMIT) this.#outcomes.delete(this.#outcomes.keys().next().value!);
  }
  #refuse(item: Held<T>, reason: string) {
    this.#remember(item.key, {intent: item.intent, state: 'not-sent', reason});
    item.reject(Error(reason));
  }
  #refuseAll(sessionId: string, reason: string) {
    const queue = this.#queues.get(sessionId) ?? [];
    this.#queues.delete(sessionId);
    for (const item of queue) this.#refuse(item, reason);
  }

  async #run(sessionId: string) {
    if (this.#workers.has(sessionId)) return;
    this.#workers.add(sessionId);
    const sleep = this.deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    let settled = 0, readyLooks = 0;
    try {
      while (!this.#closed) {
        const queue = this.#queues.get(sessionId);
        const head = queue?.[0];
        if (!head) break;
        const now = this.deps.now();
        // Oldest first, so a later one never goes ahead of an expired head.
        for (const item of [...queue!]) if (now >= item.until) {
          queue!.splice(queue!.indexOf(item), 1);
          this.#refuse(item, '30분 동안 지금 턴이 끝나지 않아 보관한 지시를 입력하지 않았습니다. 필요하면 세션을 확인한 뒤 새 requestId로 다시 보내세요.');
        }
        if (!queue!.length) { this.#queues.delete(sessionId); break; }
        let probe: WorkroomTurnHoldProbe;
        try { probe = await this.deps.probe(sessionId); } catch { probe = 'busy'; }
        if (probe === 'gone') { this.#refuseAll(sessionId, '세션이 종료되어 보관한 지시를 입력하지 않았습니다.'); break; }
        settled = probe === 'settling' ? settled + 1 : 0;
        const ready = probe === 'ready' || probe === 'settling' && settled >= SETTLED_POLLS;
        // D4: ready on consecutive looks, never on one frame alone.
        readyLooks = ready ? readyLooks + 1 : 0;
        if (readyLooks < WORKROOM_TURN_HOLD_READY_POLLS) { await sleep(this.deps.pollMs ?? WORKROOM_TURN_HOLD_POLL_MS); continue; }
        settled = 0; readyLooks = 0;
        const item = queue!.shift()!;
        if (!queue!.length) this.#queues.delete(sessionId);
        this.#delivering.set(sessionId, item);
        try {
          const value = await item.deliver(item.attempt);
          this.#remember(item.key, {intent: item.intent, state: 'delivered', attempt: item.attempt});
          item.resolve(value);
        } catch (error) {
          if (error instanceof WorkroomTurnHoldNotReady && !this.#closed
            && (!error.spent || item.attempt + 1 < WORKROOM_TURN_HOLD_ATTEMPTS)) {
            // Nothing typed: back to the head of its queue, in the same place, to wait for a ready screen again (the expiry
            // check above still ends it at its bound). The worker's own `finally` restarts a queue that emptied meanwhile.
            if (error.spent) item.attempt++;
            const again = this.#queues.get(sessionId) ?? [];
            again.unshift(item);
            this.#queues.set(sessionId, again);
            this.#delivering.delete(sessionId);
            await sleep(this.deps.pollMs ?? WORKROOM_TURN_HOLD_POLL_MS);
            continue;
          }
          // Refused before the write fence (nothing typed): the id answers this refusal from now on.
          const reason = error instanceof Error ? error.message : String(error);
          this.#remember(item.key, {intent: item.intent, state: 'not-sent', reason});
          item.reject(error);
        } finally {
          if (this.#delivering.get(sessionId) === item) this.#delivering.delete(sessionId);
        }
        // The delivered request starts a turn of its own: the next one waits for that turn to end. The CLI may draw its
        // spinner a moment after the Enter, so the next one first waits (bounded) to see that turn run at all.
        if (this.#queues.get(sessionId)?.length) {
            for (let look = 0; !this.#closed && look < SETTLED_POLLS; look++) {
            let next: WorkroomTurnHoldProbe;
            try { next = await this.deps.probe(sessionId); } catch { next = 'busy'; }
            if (next === 'running' || next === 'gone') break;
            await sleep(this.deps.pollMs ?? WORKROOM_TURN_HOLD_POLL_MS);
          }
        }
      }
      if (this.#closed) this.#refuseAll(sessionId, '워크룸 서버가 종료되어 보관한 지시를 입력하지 않았습니다.');
    } finally {
      this.#workers.delete(sessionId);
      // An instruction that arrived while this worker was leaving starts it again.
      if (!this.#closed && this.#queues.get(sessionId)?.length) void this.#run(sessionId);
    }
  }
}
