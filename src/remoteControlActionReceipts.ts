/**
 * Action receipts — what happened to a request whose result never reached the phone.
 *
 * The phone sends a mutating action over the relay and keeps it pending until the Mac answers. When the answer is
 * lost it had no way to ask, so it waited out the envelope's ten minutes plus a minute of grace and then said the
 * outcome was unknown. This module is the contract that lets it ask instead (docs/claude/remote-relay.md, 「영수증」).
 *
 * Wire shape (internet relay only, never the LAN page):
 *   phone → Mac  {type:'action.request', protocolVersion, sessionToken, actionId:'rcpt-<uuid>',
 *                 action:'action.receipt.v1', input:'<the action id being asked about>',
 *                 sentWith?:'<the session token that action went out with, when the phone still knows it>'}
 *   Mac → phone  {type:'action.result', actionId:'rcpt-<uuid>', ok:true, actionReceipt:{actionId, state, error?}}
 *
 * ⚠️ An older Mac answers an action it does not know with a bare `{type:'error'}`, and the phone releases every
 * pending lock on that. So the query is never sent on a guess: the phone first reads `protocol.codex-new-v2`
 * (answered with a matched `action.result` by every Mac that lists `codex-new-receipt-v1`) and asks only when that
 * answer names {@link ACTION_RECEIPT_FEATURE}. The sixteen-name extended list is full, which is why the feature is
 * announced there and not in `protocol.capabilities.extended`.
 *
 * When 「not-executed」 is said — only when every one of these holds; otherwise the answer is `unknown`:
 *  1. Sequence. Phone → Mac envelopes are accepted only at `highest + 1`. The query is a later envelope than the
 *     action it asks about, so by the time the Mac reads the query the action's envelope has been handled or can
 *     never be accepted again (a lower sequence is refused as stale; only a pairing checkpoint crosses a gap).
 *  2. Provenance. A session token is minted by one process and dies with it, so an action can only have been run by
 *     the process that minted the token it was sent with. The phone names that token in the query (`sentWith`), and
 *     a negative is given only when the answering process minted it itself. Whatever another process did with the
 *     session — the one before a restart, an older build that keeps no receipts, a second sidecar polling the same
 *     host — is never vouched for: not from an empty record, and not from a tombstone found on disk.
 *  3. Memory. That process records every such action in memory before it starts, so 「no fact」 means 「never
 *     started」 — unless a fact was let go. A session restored from disk, or one that lost a fact a phone could still
 *     ask about (the 64-entry cap, the 24-hour purge), gives no negative for {@link ACTION_RECEIPT_SETTLE_MS}, counted
 *     on a monotonic clock: longer than a phone keeps a request pending (11 minutes) plus the time a query can wait
 *     in the relay (10).
 *  4. Tombstone. Answering 「not-executed」 writes one: an envelope carrying that action id at or below the query's
 *     sequence is refused even if it somehow arrived. A later envelope is the phone's own fresh attempt and runs.
 * ⚠️ An envelope that arrives with a token this process did not mint is NOT evidence that the action never ran: the
 * process that minted the token may have run it and ended before its receipt (or even the receive cursor) was
 * stored, and the same envelope is then read again by the next process. Such an arrival records nothing.
 * What is stored on disk (inside the host record, so it is as durable as the sequence counters and disappears with
 * the session) carries only facts — started, finished, refused — and the tombstones. A write that failed, or a
 * record written by a build that drops the section, loses facts and turns an answer into `unknown` or
 * `interrupted`; rule 2 is what keeps it from turning into 「not-executed」.
 */

export const ACTION_RECEIPT_FEATURE = 'action-receipt-v1' as const;
export const ACTION_RECEIPT_QUERY_ACTION = 'action.receipt.v1' as const;
/** Every request the phone sends on its own for receipts carries this prefix, so its answer is never taken for a tap's. */
export const ACTION_RECEIPT_QUERY_ID_PREFIX = 'rcpt-';
/** Receipts kept per paired phone. A phone has one request pending at a time; this is room for its recent history. */
export const ACTION_RECEIPT_MAX_ENTRIES = 64;
export const ACTION_RECEIPT_MAX_AGE_MS = 24 * 60 * 60_000;
/**
 * How long a session's memory must have run unbroken before 「no record」 may be read as 「not executed」:
 * the phone's 11-minute pending limit + the relay's 10-minute envelope life + margin.
 */
export const ACTION_RECEIPT_SETTLE_MS = 30 * 60_000;
/** Session tokens remembered per paired phone as 「minted by this process」. An older one is no longer vouched for. */
export const ACTION_RECEIPT_MAX_TOKENS = 16;
/** Paired phones whose receipts are kept at once. The relay allows far fewer live sessions; this bounds the rest. */
export const ACTION_RECEIPT_MAX_SESSIONS = 32;
const FORGOTTEN_SESSION_LIMIT = 256;

const ACTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const ERROR_CODE_MAX = 80;
/** The same bound the phone puts on an action's own error message. */
const ERROR_MESSAGE_MAX = 240;

/**
 * Reads the phone releases by itself and never asks about (its READ_ONLY_RELAY_ACTIONS — a test keeps the two equal).
 * Everything else the Mac performs is recorded, so an action a newer phone treats as mutating is covered too.
 */
export const ACTION_RECEIPT_UNRECORDED_ACTIONS: ReadonlySet<string> = new Set([
  'projects.list', 'workspace-roots.list', 'protocol.capabilities', 'protocol.capabilities.extended',
  'protocol.codex-new-v2', 'codex.thread.review.v2', 'project.status', 'ops.status', 'ops.memory.pending',
]);

export function actionKeepsReceipt(action: string): boolean {
  return !ACTION_RECEIPT_UNRECORDED_ACTIONS.has(action);
}

export function isActionReceiptQueryId(actionId: string): boolean {
  return actionId.startsWith(ACTION_RECEIPT_QUERY_ID_PREFIX);
}

/**
 * - `completed`    the Mac ran it and it succeeded.
 * - `failed`       the Mac answered it with this error (it ran and failed, or was refused before running).
 * - `running`      started in the process that is answering and not finished yet.
 * - `interrupted`  started, and that process ended before recording how it finished — the outcome is not known.
 * - `not-executed` never ran and cannot run any more (see the header). Safe to send again.
 * - `unknown`      this Mac cannot say. The phone behaves as if it had not asked.
 */
export type ActionReceiptState = 'completed' | 'failed' | 'running' | 'interrupted' | 'not-executed' | 'unknown';
const ANSWER_STATES: ReadonlySet<string> = new Set(['completed', 'failed', 'running', 'interrupted', 'not-executed', 'unknown']);

export interface ActionReceiptAnswer {
  actionId: string;
  state: ActionReceiptState;
  error?: { code: string; message: string };
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function boundedText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value : null;
}

/** The phone's strict reader: an unknown key, state or shape rejects the whole answer. */
export function parseActionReceiptAnswer(value: unknown): ActionReceiptAnswer {
  const raw = plainObject(value);
  if (!raw) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  const actionId = raw.actionId;
  const state = raw.state;
  if (typeof actionId !== 'string' || !ACTION_ID_RE.test(actionId)
    || typeof state !== 'string' || !ANSWER_STATES.has(state)) {
    throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  }
  const keys = Object.keys(raw).sort().join();
  if (state === 'failed') {
    const error = plainObject(raw.error);
    if (keys !== 'actionId,error,state' || !error || Object.keys(error).sort().join() !== 'code,message') {
      throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    }
    const code = boundedText(error.code, ERROR_CODE_MAX);
    const message = boundedText(error.message, ERROR_MESSAGE_MAX);
    if (!code || !message) throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
    return { actionId, state, error: { code, message } };
  }
  if (keys !== 'actionId,state') throw new Error('REMOTE_CONTROL_RESPONSE_INVALID');
  return { actionId, state: state as ActionReceiptState };
}

export interface ActionReceiptQuery {
  sessionToken: string;
  /** The query's own id — the answer is addressed to it. */
  queryId: string;
  /** The action being asked about. */
  actionId: string;
  /**
   * The session token the phone sent that action with, when it still knows. Absent: the Mac cannot tell which
   * process the action was addressed to, so it never answers 「not-executed」.
   */
  sentWith?: string;
  protocolVersion: unknown;
}

const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const QUERY_KEYS = 'action,actionId,input,protocolVersion,sessionToken,type';
const QUERY_KEYS_WITH_TOKEN = 'action,actionId,input,protocolVersion,sentWith,sessionToken,type';

/**
 * The Mac's reader. Returns null for anything that is not a receipt query (the ordinary parser takes it) and throws
 * for a receipt query that is malformed — it must not fall through and be answered as some other action.
 */
export function parseActionReceiptQuery(value: unknown): ActionReceiptQuery | null {
  const raw = plainObject(value);
  if (!raw || raw.type !== 'action.request' || raw.action !== ACTION_RECEIPT_QUERY_ACTION) return null;
  const keys = Object.keys(raw).sort().join();
  if ((keys !== QUERY_KEYS && keys !== QUERY_KEYS_WITH_TOKEN)
    || typeof raw.sessionToken !== 'string' || !SESSION_TOKEN_RE.test(raw.sessionToken)
    || (keys === QUERY_KEYS_WITH_TOKEN && (typeof raw.sentWith !== 'string' || !SESSION_TOKEN_RE.test(raw.sentWith)))
    || typeof raw.actionId !== 'string' || !ACTION_ID_RE.test(raw.actionId) || !isActionReceiptQueryId(raw.actionId)
    || typeof raw.input !== 'string' || !ACTION_ID_RE.test(raw.input) || isActionReceiptQueryId(raw.input)) {
    throw new Error('ACTION_RECEIPT_QUERY_INVALID');
  }
  return {
    sessionToken: raw.sessionToken, queryId: raw.actionId, actionId: raw.input,
    ...(typeof raw.sentWith === 'string' ? { sentWith: raw.sentWith } : {}),
    protocolVersion: raw.protocolVersion,
  };
}

/** What the Mac keeps. `voided` = the phone was answered 「not-executed」: that action id is dead at or below `sequence`. */
export type ActionReceiptStoredState = 'started' | 'ok' | 'failed' | 'voided';
const STORED_STATES: ReadonlySet<string> = new Set(['started', 'ok', 'failed', 'voided']);

export interface ActionReceiptRecord {
  actionId: string;
  state: ActionReceiptStoredState;
  /** The phone → Mac envelope sequence the action arrived at (for `voided`: the highest sequence it is dead at). */
  sequence: number;
  /** Mac clock, ms. */
  at: number;
  code?: string;
  message?: string;
}

/**
 * Lenient on purpose: this rides inside the host identity record, and a damaged receipt must cost a receipt, never
 * the identity. Anything unreadable is dropped; the result is bounded.
 */
export function normalizeActionReceiptRecords(value: unknown): ActionReceiptRecord[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, ActionReceiptRecord>();
  for (const candidate of value.slice(-ACTION_RECEIPT_MAX_ENTRIES * 4)) {
    const raw = plainObject(candidate);
    if (!raw) continue;
    const { actionId, state, sequence, at } = raw;
    if (typeof actionId !== 'string' || !ACTION_ID_RE.test(actionId) || isActionReceiptQueryId(actionId)) continue;
    if (typeof state !== 'string' || !STORED_STATES.has(state)) continue;
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0) continue;
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) continue;
    const record: ActionReceiptRecord = { actionId, state: state as ActionReceiptStoredState, sequence, at };
    if (state === 'failed') {
      const code = boundedText(raw.code, ERROR_CODE_MAX);
      const message = boundedText(raw.message, ERROR_MESSAGE_MAX);
      if (!code || !message) continue;
      record.code = code;
      record.message = message;
    }
    byId.delete(actionId);
    byId.set(actionId, record);
  }
  return [...byId.values()].slice(-ACTION_RECEIPT_MAX_ENTRIES);
}

interface SessionLedger {
  controllerId: string;
  /**
   * Monotonic ms. null: this process has seen the session from its first envelope and has let no young fact go.
   * Otherwise when its memory last became incomplete (taken over from disk, or a fact a phone may still ask about
   * was dropped): 「no record」 proves nothing until {@link ACTION_RECEIPT_SETTLE_MS} after it.
   */
  quietSince: number | null;
  entries: Map<string, ActionReceiptRecord>;
  /** When this process last wrote each entry (monotonic ms). Absent: read from disk — how old it really is is not known. */
  written: Map<string, number>;
  /** Started in this process and not settled: the difference between `running` and `interrupted`. */
  live: Set<string>;
  /** How an earlier attempt of an id that is running again ended — put back if this attempt is turned away unrun. */
  prior: Map<string, ActionReceiptRecord>;
  /** When the relay session itself ends (ms). Its receipts are let go after that. */
  expiresAt: number;
  /** Session tokens this process minted for this phone, newest last. Memory only — never stored. */
  minted: string[];
}

export type ActionReceiptOutcome = { ok: true } | { ok: false; code: string; message: string };

function sameToken(candidate: string, expected: string): boolean {
  if (candidate.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < candidate.length; index += 1) difference |= candidate.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

function finiteExpiry(expiresAt: number): number {
  return Number.isFinite(expiresAt) ? expiresAt : Number.POSITIVE_INFINITY;
}

/**
 * The Mac's ledger, one per paired phone (relay session + controller). Pure memory: the host record carries
 * `records()` to disk and hands them back to `attach()` after a restart.
 */
export class RemoteControlActionReceiptLedger {
  readonly #now: () => number;
  readonly #monotonic: () => number;
  readonly #sessions = new Map<string, SessionLedger>();
  /** Sessions this ledger held and let go. Coming back, they are never 「seen from the first envelope」 again. */
  readonly #forgotten = new Set<string>();
  #forgotAll = false;

  /**
   * `now`: the wall clock, for what is stored (`at`) and for the session's own expiry. `monotonic`: a clock that
   * never jumps, for the quiet period — a wall clock set forward must not end it early. A caller that injects only
   * `now` (a test's clock) gets that one clock for both.
   */
  constructor(now: () => number = Date.now, monotonic?: () => number) {
    this.#now = now;
    this.#monotonic = monotonic ?? (now === Date.now ? () => performance.now() : now);
  }

  /**
   * Start keeping receipts for a session. `bornHere` — no other process can have handled an envelope of it (the
   * caller proves that; see the internet agent). For a session already attached only its expiry is taken.
   */
  attach(
    sessionId: string,
    controllerId: string,
    stored: readonly ActionReceiptRecord[] | undefined,
    bornHere: boolean,
    expiresAt = Number.POSITIVE_INFINITY,
  ): void {
    const existing = this.#sessions.get(sessionId);
    if (existing && existing.controllerId === controllerId) {
      existing.expiresAt = finiteExpiry(expiresAt);
      return;
    }
    const entries = new Map<string, ActionReceiptRecord>();
    for (const record of normalizeActionReceiptRecords(stored ?? [])) entries.set(record.actionId, { ...record });
    const complete = bornHere && entries.size === 0 && !existing && !this.#forgotAll && !this.#forgotten.has(sessionId);
    this.#sessions.set(sessionId, {
      controllerId, quietSince: complete ? null : this.#monotonic(), entries, written: new Map(), live: new Set(),
      prior: new Map(), expiresAt: finiteExpiry(expiresAt), minted: [],
    });
  }

  /**
   * The relay's current end of the session's life. It moves: a pending session ends in a day, approval gives it
   * thirty, a renewal more — so every listing brings it here, or receipts would be let go at the first date seen.
   */
  renew(sessionId: string, controllerId: string, expiresAt: number): void {
    const session = this.#session(sessionId, controllerId);
    if (session) session.expiresAt = finiteExpiry(expiresAt);
  }

  /** This process minted `token` for the session: an action sent with it can only have been run here. */
  issued(sessionId: string, controllerId: string, token: string): void {
    const session = this.#session(sessionId, controllerId);
    if (!session || session.minted.some(known => sameToken(known, token))) return;
    session.minted.push(token);
    if (session.minted.length > ACTION_RECEIPT_MAX_TOKENS) session.minted.splice(0, session.minted.length - ACTION_RECEIPT_MAX_TOKENS);
  }

  detach(sessionId: string): void {
    if (!this.#sessions.delete(sessionId) || this.#forgotAll) return;
    this.#forgotten.add(sessionId);
    if (this.#forgotten.size > FORGOTTEN_SESSION_LIMIT) {
      this.#forgotten.clear();
      this.#forgotAll = true;
    }
  }

  /** The host was turned off: nothing is owed to anyone. */
  clear(): void {
    this.#sessions.clear();
  }

  /**
   * Let go of sessions the relay no longer lists (`active` = the ones it does): at once when their own lifetime is
   * over, and oldest first when more than {@link ACTION_RECEIPT_MAX_SESSIONS} are held. A listed session is never
   * dropped, and one that only missed a listing keeps its receipts.
   */
  sweep(active: ReadonlySet<string>): void {
    const now = this.#now();
    for (const [sessionId, session] of [...this.#sessions]) {
      if (!active.has(sessionId) && session.expiresAt <= now) this.detach(sessionId);
    }
    for (const sessionId of [...this.#sessions.keys()]) {
      if (this.#sessions.size <= ACTION_RECEIPT_MAX_SESSIONS) break;
      if (!active.has(sessionId)) this.detach(sessionId);
    }
  }

  get sessionCount(): number {
    return this.#sessions.size;
  }

  /** What to store for this session; undefined when the ledger does not hold it (the caller keeps what it had). */
  records(sessionId: string, controllerId: string): ActionReceiptRecord[] | undefined {
    const session = this.#session(sessionId, controllerId);
    return session ? [...session.entries.values()].map(record => ({ ...record })) : undefined;
  }

  /** An envelope carrying this action id at this sequence must not run: the phone was told it never did. */
  voided(sessionId: string, controllerId: string, actionId: string, sequence: number): boolean {
    const entry = this.#session(sessionId, controllerId)?.entries.get(actionId);
    return entry?.state === 'voided' && sequence <= entry.sequence;
  }

  /**
   * Before the action starts. False when an attempt of the same id is already running in this process: that one's
   * record stands and this attempt records nothing (it shares the first one's outcome or is refused as a duplicate).
   */
  begin(sessionId: string, controllerId: string, actionId: string, sequence: number): boolean {
    const session = this.#session(sessionId, controllerId);
    if (!session || session.live.has(actionId)) return false;
    const earlier = session.entries.get(actionId);
    if (earlier && earlier.state !== 'voided') session.prior.set(actionId, earlier);
    this.#put(session, { actionId, state: 'started', sequence, at: this.#now() });
    session.live.add(actionId);
    return true;
  }

  /** When the action's own work settles (possibly after the reply was sent as timed out). True if the record changed. */
  settle(sessionId: string, controllerId: string, actionId: string, sequence: number, outcome: ActionReceiptOutcome): boolean {
    const session = this.#session(sessionId, controllerId);
    const entry = session?.entries.get(actionId);
    if (!session || !entry || entry.state !== 'started' || entry.sequence !== sequence || !session.live.has(actionId)) return false;
    session.live.delete(actionId);
    session.prior.delete(actionId);
    this.#put(session, outcome.ok ? { actionId, state: 'ok', sequence, at: this.#now() } : this.#failure(actionId, sequence, outcome));
    return true;
  }

  /**
   * The attempt this process began at `sequence` was turned away before it ran (too fast, another action in
   * progress, its session just expired). True if the record changed: it becomes that refusal — or goes back to how
   * an earlier attempt of the same id ended, which a refused repeat must not erase.
   *
   * Only an attempt begun here can be refused here. An envelope that was never begun (a token this process did not
   * mint) records nothing at all: it says nothing about what the process that minted the token did with it.
   */
  refuse(sessionId: string, controllerId: string, actionId: string, sequence: number, error: { code: string; message: string }): boolean {
    const session = this.#session(sessionId, controllerId);
    const entry = session?.entries.get(actionId);
    if (!session || entry?.state !== 'started' || entry.sequence !== sequence || !session.live.has(actionId)) return false;
    session.live.delete(actionId);
    const earlier = session.prior.get(actionId);
    session.prior.delete(actionId);
    this.#put(session, earlier ?? this.#failure(actionId, sequence, error));
    return true;
  }

  #failure(actionId: string, sequence: number, error: { code: string; message: string }): ActionReceiptRecord {
    return {
      actionId, state: 'failed', sequence, at: this.#now(),
      code: boundedText(error.code, ERROR_CODE_MAX) ?? 'REMOTE_CONTROL_FAILED',
      message: boundedText(String(error.message).slice(0, ERROR_MESSAGE_MAX), ERROR_MESSAGE_MAX) ?? '요청을 완료하지 못했습니다.',
    };
  }

  /**
   * Answer a query that arrived at `sequence`. `sentWith`: the session token the phone says it sent the action with.
   * May write a tombstone — store `records()` before sending the answer.
   */
  answer(sessionId: string, controllerId: string, actionId: string, sequence: number, sentWith?: string): ActionReceiptAnswer {
    const session = this.#session(sessionId, controllerId);
    if (!session) return { actionId, state: 'unknown' };
    const entry = session.entries.get(actionId);
    if (entry?.state === 'ok') return { actionId, state: 'completed' };
    if (entry?.state === 'failed') {
      return { actionId, state: 'failed', error: { code: entry.code ?? 'REMOTE_CONTROL_FAILED', message: entry.message ?? '요청을 완료하지 못했습니다.' } };
    }
    if (entry?.state === 'started') return { actionId, state: session.live.has(actionId) ? 'running' : 'interrupted' };
    // No fact (at most a tombstone, which may be older than a run this record lost). 「Never ran」 only when the
    // action was addressed to this very process and this process's memory of the session has no hole (see the header).
    const addressedHere = sentWith !== undefined && session.minted.some(token => sameToken(token, sentWith));
    if (!addressedHere) return { actionId, state: 'unknown' };
    if (session.quietSince !== null && this.#monotonic() - session.quietSince < ACTION_RECEIPT_SETTLE_MS) return { actionId, state: 'unknown' };
    this.#put(session, { actionId, state: 'voided', sequence: Math.max(sequence, entry?.sequence ?? 0), at: this.#now() });
    return { actionId, state: 'not-executed' };
  }

  #session(sessionId: string, controllerId: string): SessionLedger | null {
    const session = this.#sessions.get(sessionId);
    return session && session.controllerId === controllerId ? session : null;
  }

  #put(session: SessionLedger, record: ActionReceiptRecord): void {
    const now = this.#now();
    const monotonic = this.#monotonic();
    session.entries.delete(record.actionId);
    session.entries.set(record.actionId, record);
    session.written.set(record.actionId, monotonic);
    for (const entry of [...session.entries.values()]) {
      // A day old by the wall clock and not running here: past any phone's interest — unless the clock only says so.
      if (entry.actionId !== record.actionId && now - entry.at > ACTION_RECEIPT_MAX_AGE_MS && !session.live.has(entry.actionId)) {
        this.#forget(session, entry, monotonic);
      }
    }
    while (session.entries.size > ACTION_RECEIPT_MAX_ENTRIES) {
      // Tombstones first: losing one loses nothing (the sequence rule still holds, and a new query writes it again).
      // Then the oldest finished fact; a running one only when nothing else is left.
      let victim: ActionReceiptRecord | null = null;
      let running: ActionReceiptRecord | null = null;
      for (const entry of session.entries.values()) {
        if (entry.actionId === record.actionId) continue;
        if (entry.state === 'voided') { victim = entry; break; }
        if (session.live.has(entry.actionId)) running ??= entry;
        else victim ??= entry;
      }
      victim ??= running;
      if (!victim) break;
      this.#forget(session, victim, monotonic);
    }
  }

  /**
   * Drop an entry, whatever the reason (the cap, its age). A fact young enough for a phone to still ask about is
   * gone with it, so 「no record」 stops meaning 「never ran」 for a while. Young is measured on the monotonic clock
   * from when this process wrote it: a wall clock set a day forward makes a five-minute-old fact look expired, and
   * that must cost the certainty, never produce 「not-executed」. A fact read from disk has no such stamp and counts
   * as young.
   */
  #forget(session: SessionLedger, victim: ActionReceiptRecord, monotonic: number): void {
    const written = session.written.get(victim.actionId);
    session.entries.delete(victim.actionId);
    session.written.delete(victim.actionId);
    session.live.delete(victim.actionId);
    session.prior.delete(victim.actionId);
    if (victim.state !== 'voided' && (written === undefined || monotonic - written < ACTION_RECEIPT_SETTLE_MS)) {
      session.quietSince = monotonic;
    }
  }
}
