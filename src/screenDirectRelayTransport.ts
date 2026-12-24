/**
 * The in-memory relay of the Screen-registered Workroom (C5): the second `RemoteControlInternetAgent` speaks to it as its
 * host transport, and the listener (C6) carries each phone's controller RPCs to it over one authenticated connection.
 * Nothing here touches Supabase, the disk or the network. It holds the canonical record of every Screen-registered session
 * (`ScreenWorkroomSessionRecord`, memory only, like the host key) and enforces, by itself:
 * - approval only inside `claim`, of a pairing a verified `authorize` bound to one device and one controller key (constant
 *   time; a wrong key burns the pairing). The host-side `approveSession` (the SAS path) always refuses;
 * - one claim per pairing, within its two minutes, on the one connection it was bound to;
 * - at most eight live sessions, counted apart from the QR relay's (this relay and its agent's core are their own);
 * - one live session per device: a new claim ends the device's older session as `replaced` once the claim is done;
 * - idle sixty minutes (moved by the phone's RPCs only) and absolute twelve hours from the first authorize;
 * - every RPC on a connection names its own session; another session id is `REMOTE_CONTROL_SESSION_NOT_FOUND`.
 * Error codes follow the relay's (`REMOTE_CONTROL_*`), so the portal's controller reads them as it reads the relay's.
 *
 * Restart-kept sessions (2026-12-17): the relay never holds a resume token itself, only its SHA-256 (the record's
 * `resumeToken` field is that verifier here). `snapshot()` hands the live sessions — verifiers, never tokens — to the resume
 * store (src/screenWorkroomResumeStore.ts), which writes them ahead of every change a restarted Mac must know (a claim, a
 * token rotation, an end, a relay-sequence reservation, the idle clock by the minute); `restoreSnapshot` brings them back
 * in the next process. Relay sequence numbers are reserved in blocks ahead of use, so a restored relay never reuses one.
 */
import { createHash, randomUUID } from 'node:crypto';
import type {
  RemoteControlInternetHostRegistration,
  RemoteControlInternetHostTransport,
  RemoteControlInternetPairingRegistration,
  RemoteControlInternetPairingRow,
  RemoteControlInternetReceivedEnvelope,
  RemoteControlInternetRelayMessageType,
  RemoteControlInternetSessionRow,
} from './remoteControlInternetAgent';
import { REMOTE_CONTROL_MAX_SESSIONS } from './remoteControlProtocol';
import { decodeRemoteControlRelayBase64Url, type RemoteControlRelayEnvelope } from './remoteControlRelayContract';
import { fingerprintRemoteControlRelayPublicKey } from './remoteControlRelayCrypto';
import type { RemoteControlRelayClaimResult, RemoteControlRelayControllerSessionStatus } from './remoteControlRelayRpcClient';
import {
  screenWorkroomCheckRebind,
  screenWorkroomCheckResume,
  type ScreenWorkroomSessionRecord,
} from './screenWorkroomDirectContracts';
import {
  parseScreenWorkroomRpcRequest,
  SCREEN_WORKROOM_DIRECT_LIMITS,
  screenWorkroomConstantTimeEqual,
  type ScreenWorkroomEndedReason,
  type ScreenWorkroomRpcMethod,
  type ScreenWorkroomRpcResults,
} from './screenWorkroomDirectProtocol';

export const SCREEN_DIRECT_RELAY_MAX_SESSIONS = REMOTE_CONTROL_MAX_SESSIONS;
/** Unclaimed pairings kept at once (the relay's rule); the oldest is retired to make room. */
export const SCREEN_DIRECT_RELAY_MAX_PAIRINGS = REMOTE_CONTROL_MAX_SESSIONS;
/** Messages one direction of one session may store per minute (the relay's limit), and how many may wait at once. */
export const SCREEN_DIRECT_RELAY_MESSAGES_PER_MINUTE = 60;
export const SCREEN_DIRECT_RELAY_MAX_QUEUED = 256;
/** Ended records kept so a late RPC hears 「revoked」 rather than 「not found」. */
const ENDED_RECORDS_KEPT = 32;
const MINUTE_MS = 60_000;
/** Relay sequence numbers reserved (written ahead) at once: a restored relay starts past every number it may have used. */
export const SCREEN_DIRECT_RELAY_SEQUENCE_RESERVE = 1024;
/** Stored envelopes a snapshot carries at most, in bytes of their JSON (past it the queues are left out — 「결과 모름」). */
export const SCREEN_DIRECT_RELAY_SNAPSHOT_QUEUE_BYTES = 1024 * 1024;

/** What a restarted Mac needs of one live session (no token: `resumeVerifier` is the SHA-256 of the current one). */
export interface ScreenDirectRelaySnapshotSession {
  sessionId: string;
  deviceFp: string;
  macFp: string;
  epoch: number;
  controllerKeyHash: string;
  resumeVerifier: string;
  authorizedAt: number;
  absoluteDeadline: number;
  idleDeadline: number;
  pairingId: string;
  controllerId: string;
  controllerName: string;
  controllerPublicKey: string;
  controllerKeyFingerprint: string;
  createdAt: number;
  lastControllerAt: number;
  claim: RemoteControlRelayClaimResult;
  toHost: ScreenDirectRelaySnapshotDirection;
  toPhone: ScreenDirectRelaySnapshotDirection;
}

export interface ScreenDirectRelaySnapshotDirection {
  highestSenderSequence: number;
  queue: Array<{ relaySequence: number; messageId: string; senderSequence: number; expiresAt: number; envelope: RemoteControlRelayEnvelope }>;
}

/** The relay as a restarted process gets it back. The host secret is not here: it comes with the agent's record. */
export interface ScreenDirectRelaySnapshot {
  hostId: string;
  hostName: string;
  hostPublicKey: string;
  hostPublicKeyFingerprint: string;
  hostExpiresAt: number;
  /** Every relay sequence number at or below this may have been used. */
  relaySequence: number;
  sessions: ScreenDirectRelaySnapshotSession[];
}

/** Why a session ended. The listener tells the phone the protocol's reason; `ended-by-phone` is the phone's own revoke. */
export type ScreenDirectRelayEndReason = ScreenWorkroomEndedReason | 'ended-by-phone';

export interface ScreenDirectRelayEnded {
  sessionId: string;
  deviceFp: string;
  reason: ScreenDirectRelayEndReason;
}

export type ScreenDirectRelayErrorCode =
  | 'REMOTE_CONTROL_HOST_UNAVAILABLE'
  | 'REMOTE_CONTROL_HOST_ACCESS_DENIED'
  | 'REMOTE_CONTROL_SCREEN_BOUND_APPROVAL_ONLY'
  | 'REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED'
  | 'REMOTE_CONTROL_SESSION_LIMIT'
  | 'REMOTE_CONTROL_SESSION_NOT_FOUND'
  | 'REMOTE_CONTROL_SESSION_REVOKED'
  | 'REMOTE_CONTROL_DEDUPE_MISMATCH'
  | 'REMOTE_CONTROL_SENDER_SEQUENCE_REPLAYED'
  | 'REMOTE_CONTROL_RATE_LIMITED'
  | 'REMOTE_CONTROL_ENVELOPE_INVALID'
  | 'REMOTE_CONTROL_REQUEST_INVALID';

export class ScreenDirectRelayError extends Error {
  readonly code: ScreenDirectRelayErrorCode;
  constructor(code: ScreenDirectRelayErrorCode) {
    super(code);
    this.name = 'ScreenDirectRelayError';
    this.code = code;
  }
}

/** One authenticated listener connection. Opaque: only this module reads or changes what it is bound to. */
export interface ScreenDirectRelayConnection {
  readonly id: string;
}

/** What the listener binds after a verified `authorize{new}`: the pairing it hands out, and who alone may claim it. */
export interface ScreenDirectRelayNewBinding {
  pairingId: string;
  deviceFp: string;
  controllerKeyHash: Uint8Array;
  /** The Screen identity and epoch of the verdict the authorize was checked under. */
  macFp: string;
  epoch: number;
  /** The token `authorized{new}` carries; it belongs to the session from the claim on. */
  resumeToken: Uint8Array;
  authorizedAt: number;
}

/** A verified `authorize{rebind}` (Face ID) or a `resume` (token), continuing a live session on a new connection. */
export type ScreenDirectRelayAttach =
  | { mode: 'rebind'; sessionId: string; deviceFp: string; controllerKeyHash: Uint8Array }
  | { mode: 'resume'; sessionId: string; deviceFp: string; resumeToken: Uint8Array };

/** A live session as the Mac's own screen shows it (C7). No key, token or envelope. */
export interface ScreenDirectRelaySessionSummary {
  sessionId: string;
  deviceFp: string;
  controllerName: string;
  authorizedAt: number;
  absoluteDeadline: number;
  idleDeadline: number;
}

export interface ScreenDirectRelayOptions {
  now?: () => number;
  randomUuid?: () => string;
  /** When given, the only host id this relay registers (`screenWorkroomHostId(macFp)`). */
  hostId?: string;
}

interface HostState {
  hostId: string;
  hostSecret: Uint8Array;
  hostName: string;
  hostPublicKey: string;
  hostPublicKeyFingerprint: string;
  expiresAt: number;
  lastSeenAt: number;
}

interface PairingState {
  pairingId: string;
  secretHash: Uint8Array;
  createdAt: number;
  expiresAt: number;
  binding: (ScreenDirectRelayNewBinding & { connection: ConnectionState }) | null;
}

interface StoredMessage {
  relaySequence: number;
  sessionId: string;
  messageId: string;
  senderSequence: number;
  expiresAt: number;
  envelope: RemoteControlRelayEnvelope;
}

interface DirectionState {
  queue: StoredMessage[];
  /** Never lowered, even after the rows are acknowledged and gone: a spent number stays spent. */
  highestSenderSequence: number;
  recent: number[];
}

interface SessionState {
  record: ScreenWorkroomSessionRecord;
  pairingId: string;
  controllerId: string;
  controllerName: string;
  controllerPublicKey: string;
  controllerKeyFingerprint: string;
  createdAt: number;
  endedAt: number | null;
  lastControllerAt: number;
  claim: RemoteControlRelayClaimResult;
  toHost: DirectionState;
  toPhone: DirectionState;
}

interface ConnectionState {
  handle: ScreenDirectRelayConnection;
  mode: 'new' | 'session';
  pairingId: string | null;
  sessionId: string | null;
  /** A `new` connection's claim, once made (the same claim again is answered the same way; any other is refused). */
  claimed: { pairingId: string; controllerName: string; controllerPublicKey: string } | null;
  /** This connection can claim nothing (its pairing was burned or retired). */
  spent: boolean;
  /** A later rebind or resume attached another connection to the same session; this one may no longer call. */
  superseded: boolean;
  closed: boolean;
}

const textEncoder = new TextEncoder();

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
}

/** The resume verifier: the relay keeps the SHA-256 of a resume token, never the token. */
function resumeVerifier(token: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(token).digest());
}

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function fromB64u32(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = new Uint8Array(Buffer.from(value, 'base64url'));
  return bytes.byteLength === 32 && b64u(bytes) === value ? bytes : null;
}

async function sha256HexBytes(value: string): Promise<Uint8Array> {
  const digest = await sha256(textEncoder.encode(value));
  return textEncoder.encode(Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''));
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function copyRecord(record: ScreenWorkroomSessionRecord): ScreenWorkroomSessionRecord {
  return { ...record, controllerKeyHash: new Uint8Array(record.controllerKeyHash), resumeToken: new Uint8Array(record.resumeToken) };
}

function emptyDirection(): DirectionState {
  return { queue: [], highestSenderSequence: 0, recent: [] };
}

function decimalAfter(value: string): number {
  if (!/^(0|[1-9]\d{0,15})$/.test(value)) throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
  return parsed;
}

export class ScreenDirectRelayTransport implements RemoteControlInternetHostTransport {
  readonly #now: () => number;
  readonly #randomUuid: () => string;
  readonly #expectedHostId: string | null;
  #host: HostState | null = null;
  readonly #pairings = new Map<string, PairingState>();
  readonly #sessions = new Map<string, SessionState>();
  readonly #connections = new WeakMap<ScreenDirectRelayConnection, ConnectionState>();
  /** The open connections, so a session's can be found (a WeakMap cannot be walked). Closed ones leave it. */
  readonly #openConnections = new Set<ConnectionState>();
  readonly #messageIds = new Map<string, StoredMessage>();
  readonly #endedListeners = new Set<(event: ScreenDirectRelayEnded) => void>();
  readonly #activityListeners = new Set<() => void>();
  readonly #persistListeners = new Set<() => void>();
  #relaySequence = 0;
  /** Relay sequence numbers up to here are reserved (a snapshot says so); past it, a new block is reserved first. */
  #reservedThrough = 0;

  constructor(options: ScreenDirectRelayOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#randomUuid = options.randomUuid ?? randomUUID;
    this.#expectedHostId = options.hostId ?? null;
  }

  /** The registered host id, or null before `registerHost` and after `disableHost`. */
  get hostId(): string | null {
    return this.#host?.hostId ?? null;
  }

  // ── the agent's side (RemoteControlInternetHostTransport) ────────────────────────────────────────────────────────

  async registerHost(input: RemoteControlInternetHostRegistration): Promise<{ expiresAt: string; hostPublicKeyFingerprint: string }> {
    if (this.#host) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    if (this.#expectedHostId !== null && input.hostId !== this.#expectedHostId) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    const hostPublicKeyFingerprint = await fingerprintRemoteControlRelayPublicKey(input.hostPublicKey);
    if (this.#host) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    const now = this.#now();
    this.#host = {
      hostId: input.hostId,
      hostSecret: textEncoder.encode(input.hostSecret),
      hostName: input.hostName,
      hostPublicKey: input.hostPublicKey,
      hostPublicKeyFingerprint,
      expiresAt: now + input.ttlSeconds * 1000,
      lastSeenAt: now,
    };
    return { expiresAt: iso(this.#host.expiresAt), hostPublicKeyFingerprint };
  }

  async renewHost(hostId: string, hostSecret: string, ttlSeconds: number): Promise<string> {
    const host = this.#authorizeHost(hostId, hostSecret);
    host.expiresAt = this.#now() + ttlSeconds * 1000;
    return iso(host.expiresAt);
  }

  async createPairing(input: RemoteControlInternetPairingRegistration): Promise<RemoteControlInternetPairingRow> {
    const host = this.#authorizeHost(input.hostId, input.hostSecret);
    if (!/^[0-9a-f]{64}$/.test(input.pairingSecretHash)) throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
    const now = this.#now();
    const retiredPairingIds: string[] = [];
    const unclaimed = [...this.#pairings.values()].sort((left, right) => left.createdAt - right.createdAt);
    while (unclaimed.length >= SCREEN_DIRECT_RELAY_MAX_PAIRINGS) {
      const retired = unclaimed.shift()!;
      this.#burnPairing(retired.pairingId);
      retiredPairingIds.push(retired.pairingId);
    }
    const pairingId = this.#randomUuid();
    const expiresAt = now + SCREEN_WORKROOM_DIRECT_LIMITS.pairingTtlMs;
    this.#pairings.set(pairingId, { pairingId, secretHash: textEncoder.encode(input.pairingSecretHash), createdAt: now, expiresAt, binding: null });
    return {
      pairingId,
      expiresAt: iso(expiresAt),
      hostPublicKey: host.hostPublicKey,
      hostPublicKeyFingerprint: host.hostPublicKeyFingerprint,
      ...(retiredPairingIds.length > 0 ? { retiredPairingIds } : {}),
    };
  }

  async listSessions(hostId: string, hostSecret: string): Promise<RemoteControlInternetSessionRow[]> {
    this.#authorizeHost(hostId, hostSecret);
    return [...this.#sessions.values()].filter(session => !session.record.ended).map(session => this.#row(session));
  }

  /** The SAS path. A Screen-registered session is approved only inside its claim, so this always refuses. */
  async approveSession(_hostId: string, _hostSecret: string, _sessionId: string): Promise<RemoteControlInternetSessionRow> {
    throw new ScreenDirectRelayError('REMOTE_CONTROL_SCREEN_BOUND_APPROVAL_ONLY');
  }

  /** The Mac ended a session (「끊기」, or the agent revoked it). */
  async revokeSession(hostId: string, hostSecret: string, sessionId: string): Promise<void> {
    this.#authorizeHost(hostId, hostSecret);
    this.endSession(sessionId, 'ended-at-mac');
  }

  async disableHost(hostId: string, hostSecret: string): Promise<void> {
    this.#authorizeHost(hostId, hostSecret);
    this.endAll('ended-at-mac');
    for (const pairingId of [...this.#pairings.keys()]) this.#burnPairing(pairingId);
    this.#host!.hostSecret.fill(0);
    this.#host = null;
  }

  async receiveEnvelopes(hostId: string, hostSecret: string, afterRelaySequence: string): Promise<RemoteControlInternetReceivedEnvelope[]> {
    this.#authorizeHost(hostId, hostSecret);
    const after = decimalAfter(afterRelaySequence);
    const now = this.#now();
    const rows: RemoteControlInternetReceivedEnvelope[] = [];
    for (const session of this.#sessions.values()) {
      if (session.record.ended) continue;
      for (const message of session.toHost.queue) {
        if (message.relaySequence > after && message.expiresAt > now) rows.push({ relaySequence: String(message.relaySequence), envelope: message.envelope });
      }
    }
    rows.sort((left, right) => Number(left.relaySequence) - Number(right.relaySequence));
    return rows.slice(0, SCREEN_WORKROOM_DIRECT_LIMITS.maxRpcReceiveRows);
  }

  async sendEnvelope(
    hostId: string,
    hostSecret: string,
    sessionId: string,
    _messageType: RemoteControlInternetRelayMessageType,
    envelope: RemoteControlRelayEnvelope,
  ): Promise<void> {
    this.#authorizeHost(hostId, hostSecret);
    const session = this.#sessions.get(sessionId);
    if (!session) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_NOT_FOUND');
    if (session.record.ended) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_REVOKED');
    this.#store(session, 'toPhone', envelope);
  }

  async acknowledge(hostId: string, hostSecret: string, sessionId: string, throughRelaySequence: string): Promise<void> {
    this.#authorizeHost(hostId, hostSecret);
    const through = decimalAfter(throughRelaySequence);
    const session = this.#sessions.get(sessionId);
    if (!session) return;
    this.#dropThrough(session.toHost, through);
  }

  /** The device a live session belongs to (the agent names its authority `screen:<deviceFp>` from this). */
  screenDeviceFp(sessionId: string): string | null {
    this.sweep();
    const session = this.#sessions.get(sessionId);
    return session && !session.record.ended ? session.record.deviceFp : null;
  }

  // ── the listener's side ───────────────────────────────────────────────────────────────────────────────────────────

  /** After a verified `authorize{new}`: bind the pairing just issued to one device and one controller key, on a new connection. */
  bindNew(binding: ScreenDirectRelayNewBinding): ScreenDirectRelayConnection {
    this.sweep();
    if (!this.#host) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_UNAVAILABLE');
    if (!/^[0-9a-f]{64}$/.test(binding.deviceFp) || !/^[0-9a-f]{64}$/.test(binding.macFp)
      || binding.controllerKeyHash.byteLength !== 32 || binding.resumeToken.byteLength !== 32
      || !Number.isSafeInteger(binding.epoch) || binding.epoch < 0 || !Number.isFinite(binding.authorizedAt)) {
      throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
    }
    const pairing = this.#pairings.get(binding.pairingId);
    if (!pairing || pairing.binding || pairing.expiresAt <= this.#now()) throw new ScreenDirectRelayError('REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED');
    const connection = this.#openConnection('new', binding.pairingId, null);
    pairing.binding = {
      ...binding,
      controllerKeyHash: new Uint8Array(binding.controllerKeyHash),
      // From here on only its verifier: the token itself goes to the phone and nowhere else.
      resumeToken: resumeVerifier(binding.resumeToken),
      connection: this.#connections.get(connection)!,
    };
    return connection;
  }

  /**
   * After a verified `authorize{rebind}` or a `resume`: attach a new connection to the live session the check names, and
   * replace its resume token before the listener sends `authorized`/`resumed` (single use). Earlier connections of that
   * session stop working. Every mismatch is `REMOTE_CONTROL_SESSION_NOT_FOUND`, which never says whose session an id is.
   */
  attach(request: ScreenDirectRelayAttach, nextResumeToken: Uint8Array): ScreenDirectRelayConnection {
    this.sweep();
    if (nextResumeToken.byteLength !== 32) throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
    const session = this.#sessions.get(request.sessionId) ?? null;
    const now = this.#now();
    let check;
    if (request.mode === 'rebind') {
      check = screenWorkroomCheckRebind(session?.record ?? null, request, now);
    } else {
      // The record holds the verifier: the presented token is compared by its hash (constant time, in the check).
      const presented = resumeVerifier(request.resumeToken);
      check = screenWorkroomCheckResume(session?.record ?? null, { ...request, resumeToken: presented }, now);
      presented.fill(0);
    }
    if (!check.ok || !session) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_NOT_FOUND');
    for (const state of this.#liveConnections(session.record.sessionId)) state.superseded = true;
    session.record.resumeToken.fill(0);
    session.record.resumeToken = resumeVerifier(nextResumeToken);
    // Written ahead of `authorized`/`resumed`: a Mac that restarts after this answer knows the token the phone now holds.
    this.#persistable();
    return this.#openConnection('session', null, session.record.sessionId);
  }

  /** The connection's socket closed. A `new` connection that never claimed takes its pairing with it. */
  closeConnection(connection: ScreenDirectRelayConnection): void {
    const state = this.#connections.get(connection);
    if (!state || state.closed) return;
    state.closed = true;
    this.#openConnections.delete(state);
    if (state.mode === 'new' && !state.claimed && state.pairingId) this.#burnPairing(state.pairingId);
  }

  /** One controller RPC on one connection, exactly as the phone sent it (parsed again here: unknown keys are refused). */
  async rpc<M extends ScreenWorkroomRpcMethod>(connection: ScreenDirectRelayConnection, request: unknown): Promise<ScreenWorkroomRpcResults[M]> {
    const state = this.#connections.get(connection);
    if (!state || state.closed || state.superseded) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_NOT_FOUND');
    let parsed;
    try {
      parsed = parseScreenWorkroomRpcRequest(request);
    } catch {
      throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
    }
    if (parsed.method === 'claim') return await this.#claim(state, parsed.params) as ScreenWorkroomRpcResults[M];
    const session = this.#boundSession(state, parsed.params.hostId, parsed.params.sessionId);
    switch (parsed.method) {
      case 'status':
        return this.#status(session) as ScreenWorkroomRpcResults[M];
      case 'send': {
        this.#requireLive(session);
        if (parsed.params.envelope.controllerId !== session.controllerId) throw new ScreenDirectRelayError('REMOTE_CONTROL_ENVELOPE_INVALID');
        this.#touch(session);
        this.#store(session, 'toHost', parsed.params.envelope);
        this.#notifyActivity();
        return null as ScreenWorkroomRpcResults[M];
      }
      case 'receive': {
        this.#requireLive(session);
        this.#touch(session);
        const after = decimalAfter(parsed.params.afterRelaySequence);
        const now = this.#now();
        return session.toPhone.queue
          .filter(message => message.relaySequence > after && message.expiresAt > now)
          .slice(0, SCREEN_WORKROOM_DIRECT_LIMITS.maxRpcReceiveRows)
          .map(message => ({ relaySequence: String(message.relaySequence), envelope: message.envelope })) as ScreenWorkroomRpcResults[M];
      }
      case 'ack':
        this.#requireLive(session);
        this.#touch(session);
        this.#dropThrough(session.toPhone, decimalAfter(parsed.params.throughRelaySequence));
        return null as ScreenWorkroomRpcResults[M];
      case 'revoke':
        this.endSession(session.record.sessionId, 'ended-by-phone');
        return null as ScreenWorkroomRpcResults[M];
    }
    throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
  }

  /** The session record (a copy), or null. Ended records stay a while, with their resume token wiped. */
  session(sessionId: string): ScreenWorkroomSessionRecord | null {
    this.sweep();
    const session = this.#sessions.get(sessionId);
    return session ? copyRecord(session.record) : null;
  }

  /** The live sessions, oldest first, for the Mac's own screen. */
  liveSessions(): ScreenDirectRelaySessionSummary[] {
    this.sweep();
    return [...this.#sessions.values()]
      .filter(session => !session.record.ended)
      .sort((left, right) => left.createdAt - right.createdAt)
      .map(session => ({
        sessionId: session.record.sessionId,
        deviceFp: session.record.deviceFp,
        controllerName: session.controllerName,
        authorizedAt: session.record.authorizedAt,
        absoluteDeadline: session.record.absoluteDeadline,
        idleDeadline: session.record.idleDeadline,
      }));
  }

  endSession(sessionId: string, reason: ScreenDirectRelayEndReason): boolean {
    const session = this.#sessions.get(sessionId);
    if (!session || session.record.ended) return false;
    session.record.ended = true;
    session.record.resumeToken.fill(0);
    session.endedAt = this.#now();
    for (const direction of [session.toHost, session.toPhone]) {
      for (const message of direction.queue) this.#messageIds.delete(message.messageId);
      direction.queue = [];
    }
    this.#pruneEnded();
    this.#persistable();
    this.#emitEnded({ sessionId, deviceFp: session.record.deviceFp, reason });
    return true;
  }

  /** End every live session of one device (its row left the verdict, or `workroom:false`). Returns how many ended. */
  endDevice(deviceFp: string, reason: ScreenDirectRelayEndReason): number {
    let ended = 0;
    for (const session of [...this.#sessions.values()]) {
      if (session.record.deviceFp === deviceFp && this.endSession(session.record.sessionId, reason)) ended += 1;
    }
    return ended;
  }

  endAll(reason: ScreenDirectRelayEndReason): number {
    let ended = 0;
    for (const session of [...this.#sessions.values()]) {
      if (this.endSession(session.record.sessionId, reason)) ended += 1;
    }
    return ended;
  }

  /** Idle and absolute limits, and expired pairings. Every call runs it; the agent's poll keeps it running without phones. */
  sweep(): void {
    const now = this.#now();
    for (const session of [...this.#sessions.values()]) {
      if (session.record.ended) continue;
      if (now >= session.record.absoluteDeadline) this.endSession(session.record.sessionId, 'absolute-expired');
      else if (now >= session.record.idleDeadline) this.endSession(session.record.sessionId, 'idle-expired');
    }
    for (const pairing of [...this.#pairings.values()]) {
      if (pairing.expiresAt <= now) this.#burnPairing(pairing.pairingId);
    }
  }

  onEnded(listener: (event: ScreenDirectRelayEnded) => void): () => void {
    this.#endedListeners.add(listener);
    return () => { this.#endedListeners.delete(listener); };
  }

  /**
   * Something a restarted Mac must know changed (a claim, a token rotation, an end, a sequence reservation, the idle clock by
   * the minute). Called synchronously, before the change is answered: the resume store writes ahead from here.
   */
  onPersistable(listener: () => void): () => void {
    this.#persistListeners.add(listener);
    return () => { this.#persistListeners.delete(listener); };
  }

  /**
   * The live sessions and the host as a restarted process needs them. Verifiers only, never a token. The idle deadline is
   * rounded down to the minute (a restored session may idle out up to a minute early, never late). Queued envelopes are
   * end-to-end sealed; they are left out past `SCREEN_DIRECT_RELAY_SNAPSHOT_QUEUE_BYTES`. Null before `registerHost`.
   */
  snapshot(): ScreenDirectRelaySnapshot | null {
    this.sweep();
    const host = this.#host;
    if (!host) return null;
    const live = [...this.#sessions.values()].filter(session => !session.record.ended)
      .sort((left, right) => left.createdAt - right.createdAt);
    let queueBytes = 0;
    for (const session of live) {
      for (const message of [...session.toHost.queue, ...session.toPhone.queue]) queueBytes += JSON.stringify(message.envelope).length;
    }
    const withQueues = queueBytes <= SCREEN_DIRECT_RELAY_SNAPSHOT_QUEUE_BYTES;
    const direction = (state: DirectionState): ScreenDirectRelaySnapshotDirection => ({
      highestSenderSequence: state.highestSenderSequence,
      queue: withQueues ? state.queue.map(message => ({
        relaySequence: message.relaySequence, messageId: message.messageId, senderSequence: message.senderSequence,
        expiresAt: message.expiresAt, envelope: { ...message.envelope },
      })) : [],
    });
    return {
      hostId: host.hostId,
      hostName: host.hostName,
      hostPublicKey: host.hostPublicKey,
      hostPublicKeyFingerprint: host.hostPublicKeyFingerprint,
      hostExpiresAt: host.expiresAt,
      relaySequence: Math.max(this.#reservedThrough, this.#relaySequence),
      sessions: live.map(session => ({
        sessionId: session.record.sessionId,
        deviceFp: session.record.deviceFp,
        macFp: session.record.macFp,
        epoch: session.record.epoch,
        controllerKeyHash: b64u(session.record.controllerKeyHash),
        resumeVerifier: b64u(session.record.resumeToken),
        authorizedAt: session.record.authorizedAt,
        absoluteDeadline: session.record.absoluteDeadline,
        idleDeadline: Math.floor(session.record.idleDeadline / MINUTE_MS) * MINUTE_MS,
        pairingId: session.pairingId,
        controllerId: session.controllerId,
        controllerName: session.controllerName,
        controllerPublicKey: session.controllerPublicKey,
        controllerKeyFingerprint: session.controllerKeyFingerprint,
        createdAt: session.createdAt,
        lastControllerAt: session.lastControllerAt,
        claim: { ...session.claim },
        toHost: direction(session.toHost),
        toPhone: direction(session.toPhone),
      })),
    };
  }

  /**
   * A new process takes the snapshot an earlier one stored (with the host secret from the agent's record). Only into an empty
   * relay bound to the same host id. Sessions past their idle or absolute limit end at once (the sweep); nothing else about
   * them is decided here — the caller checks every restored session against a fresh verdict before it is used.
   */
  restoreSnapshot(snapshot: ScreenDirectRelaySnapshot, hostSecret: string): void {
    if (this.#host || this.#sessions.size > 0) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    if (this.#expectedHostId !== null && snapshot.hostId !== this.#expectedHostId) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    if (!/^[A-Za-z0-9_-]{43}$/.test(hostSecret) || !Number.isSafeInteger(snapshot.relaySequence) || snapshot.relaySequence < 0
      || !Number.isFinite(snapshot.hostExpiresAt)) {
      throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
    }
    const restored = new Map<string, SessionState>();
    const messageIds = new Map<string, StoredMessage>();
    const now = this.#now();
    for (const row of snapshot.sessions) {
      const controllerKeyHash = fromB64u32(row.controllerKeyHash);
      const verifier = fromB64u32(row.resumeVerifier);
      if (!controllerKeyHash || !verifier || !/^[0-9a-f]{64}$/.test(row.deviceFp) || !/^[0-9a-f]{64}$/.test(row.macFp)
        || !Number.isSafeInteger(row.epoch) || row.epoch < 0 || restored.has(row.sessionId)
        || row.absoluteDeadline !== row.authorizedAt + SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs
        || !(row.idleDeadline <= now + SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs)
        || row.claim.sessionId !== row.sessionId || row.claim.controllerId !== row.controllerId || row.claim.hostId !== snapshot.hostId) {
        throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
      }
      const direction = (state: ScreenDirectRelaySnapshotDirection): DirectionState => {
        const queue: StoredMessage[] = [];
        for (const message of state.queue) {
          if (message.relaySequence > snapshot.relaySequence || messageIds.has(message.messageId)) throw new ScreenDirectRelayError('REMOTE_CONTROL_REQUEST_INVALID');
          const stored: StoredMessage = { ...message, sessionId: row.sessionId, envelope: { ...message.envelope } };
          queue.push(stored);
          messageIds.set(message.messageId, stored);
        }
        return { queue, highestSenderSequence: state.highestSenderSequence, recent: [] };
      };
      restored.set(row.sessionId, {
        record: {
          sessionId: row.sessionId, deviceFp: row.deviceFp, macFp: row.macFp, epoch: row.epoch, controllerKeyHash,
          resumeToken: verifier, authorizedAt: row.authorizedAt, absoluteDeadline: row.absoluteDeadline, idleDeadline: row.idleDeadline,
          ended: false,
        },
        pairingId: row.pairingId,
        controllerId: row.controllerId,
        controllerName: row.controllerName,
        controllerPublicKey: row.controllerPublicKey,
        controllerKeyFingerprint: row.controllerKeyFingerprint,
        createdAt: row.createdAt,
        endedAt: null,
        lastControllerAt: row.lastControllerAt,
        claim: { ...row.claim },
        toHost: direction(row.toHost),
        toPhone: direction(row.toPhone),
      });
    }
    this.#host = {
      hostId: snapshot.hostId,
      hostSecret: textEncoder.encode(hostSecret),
      hostName: snapshot.hostName,
      hostPublicKey: snapshot.hostPublicKey,
      hostPublicKeyFingerprint: snapshot.hostPublicKeyFingerprint,
      expiresAt: snapshot.hostExpiresAt,
      lastSeenAt: now,
    };
    for (const [sessionId, session] of restored) this.#sessions.set(sessionId, session);
    for (const [messageId, message] of messageIds) this.#messageIds.set(messageId, message);
    this.#relaySequence = snapshot.relaySequence;
    this.#reservedThrough = snapshot.relaySequence;
    this.sweep();
  }

  /** A phone stored a message or claimed: the listener wakes the agent instead of waiting for its next poll. */
  onControllerActivity(listener: () => void): () => void {
    this.#activityListeners.add(listener);
    return () => { this.#activityListeners.delete(listener); };
  }

  // ── internals ─────────────────────────────────────────────────────────────────────────────────────────────────────

  #authorizeHost(hostId: string, hostSecret: string): HostState {
    const host = this.#host;
    const now = this.#now();
    if (!host || host.expiresAt <= now) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_UNAVAILABLE');
    const sameId = host.hostId === hostId;
    const sameSecret = screenWorkroomConstantTimeEqual(host.hostSecret, textEncoder.encode(hostSecret));
    if (!sameId || !sameSecret) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_ACCESS_DENIED');
    host.lastSeenAt = now;
    this.sweep();
    return host;
  }

  #openConnection(mode: 'new' | 'session', pairingId: string | null, sessionId: string | null): ScreenDirectRelayConnection {
    const handle = Object.freeze({ id: this.#randomUuid() });
    const state: ConnectionState = { handle, mode, pairingId, sessionId, claimed: null, spent: false, superseded: false, closed: false };
    this.#connections.set(handle, state);
    this.#openConnections.add(state);
    return handle;
  }

  #liveConnections(sessionId: string): ConnectionState[] {
    return [...this.#openConnections].filter(state => !state.closed && state.sessionId === sessionId);
  }

  #burnPairing(pairingId: string): void {
    const pairing = this.#pairings.get(pairingId);
    if (!pairing) return;
    pairing.secretHash.fill(0);
    if (pairing.binding) {
      pairing.binding.resumeToken.fill(0);
      if (!pairing.binding.connection.claimed) pairing.binding.connection.spent = true;
    }
    this.#pairings.delete(pairingId);
  }

  async #claim(state: ConnectionState, params: { pairingId: string; pairingSecret: string; controllerName: string; controllerPublicKey: string }): Promise<RemoteControlRelayClaimResult> {
    const keyHash = await sha256(decodeRemoteControlRelayBase64Url(params.controllerPublicKey, 'controller public key'));
    const secretHash = await sha256HexBytes(params.pairingSecret);
    const controllerKeyFingerprint = await fingerprintRemoteControlRelayPublicKey(params.controllerPublicKey);
    this.sweep();
    const used = () => new ScreenDirectRelayError('REMOTE_CONTROL_PAIRING_EXPIRED_OR_USED');
    if (state.mode !== 'new' || state.closed) throw used();
    if (state.claimed) {
      // The same claim again (its answer was lost on the way): the same answer, while the session lives. Anything else: used.
      const same = state.claimed.pairingId === params.pairingId && state.claimed.controllerName === params.controllerName
        && state.claimed.controllerPublicKey === params.controllerPublicKey;
      const session = state.sessionId ? this.#sessions.get(state.sessionId) : undefined;
      if (same && session && !session.record.ended) return { ...session.claim };
      throw used();
    }
    if (state.spent) throw used();
    const pairing = this.#pairings.get(params.pairingId);
    const binding = pairing?.binding ?? null;
    if (!pairing || !binding || binding.connection !== state || state.pairingId !== params.pairingId || pairing.expiresAt <= this.#now()) throw used();
    const secretMatches = screenWorkroomConstantTimeEqual(secretHash, pairing.secretHash);
    const keyMatches = screenWorkroomConstantTimeEqual(keyHash, binding.controllerKeyHash);
    if (!secretMatches || !keyMatches) {
      // Not the key the Face ID signature named: the pairing is gone for everyone, and this connection can claim nothing.
      this.#burnPairing(pairing.pairingId);
      state.spent = true;
      throw used();
    }
    const host = this.#host;
    if (!host || host.expiresAt <= this.#now()) throw new ScreenDirectRelayError('REMOTE_CONTROL_HOST_UNAVAILABLE');
    const others = [...this.#sessions.values()].filter(session => !session.record.ended && session.record.deviceFp !== binding.deviceFp);
    if (others.length >= SCREEN_DIRECT_RELAY_MAX_SESSIONS) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_LIMIT');
    const now = this.#now();
    const sessionId = this.#randomUuid();
    const controllerId = this.#randomUuid();
    const absoluteDeadline = binding.authorizedAt + SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs;
    const claim: RemoteControlRelayClaimResult = {
      sessionId,
      controllerId,
      hostId: host.hostId,
      hostName: host.hostName,
      hostPublicKey: host.hostPublicKey,
      hostPublicKeyFingerprint: host.hostPublicKeyFingerprint,
      // The relay's claim always says pending; the status that follows says approved.
      approvalState: 'pending',
      expiresAt: iso(absoluteDeadline),
    };
    const session: SessionState = {
      record: {
        sessionId,
        deviceFp: binding.deviceFp,
        macFp: binding.macFp,
        epoch: binding.epoch,
        controllerKeyHash: new Uint8Array(binding.controllerKeyHash),
        resumeToken: new Uint8Array(binding.resumeToken),
        authorizedAt: binding.authorizedAt,
        absoluteDeadline,
        idleDeadline: now + SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs,
        ended: false,
      },
      pairingId: pairing.pairingId,
      controllerId,
      controllerName: params.controllerName,
      controllerPublicKey: params.controllerPublicKey,
      controllerKeyFingerprint,
      createdAt: now,
      endedAt: null,
      lastControllerAt: now,
      claim,
      toHost: emptyDirection(),
      toPhone: emptyDirection(),
    };
    this.#sessions.set(sessionId, session);
    this.#burnPairing(pairing.pairingId);
    this.#persistable();
    state.claimed = { pairingId: params.pairingId, controllerName: params.controllerName, controllerPublicKey: params.controllerPublicKey };
    state.sessionId = sessionId;
    // One live session per device: the older one ends now that the new claim is complete.
    for (const older of [...this.#sessions.values()]) {
      if (older !== session && !older.record.ended && older.record.deviceFp === binding.deviceFp) this.endSession(older.record.sessionId, 'replaced');
    }
    this.#notifyActivity();
    return { ...claim };
  }

  #boundSession(state: ConnectionState, hostId: string, sessionId: string): SessionState {
    this.sweep();
    if (!state.sessionId || state.sessionId !== sessionId || this.#host?.hostId !== hostId) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_NOT_FOUND');
    const session = this.#sessions.get(sessionId);
    if (!session) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_NOT_FOUND');
    return session;
  }

  #requireLive(session: SessionState): void {
    if (session.record.ended) throw new ScreenDirectRelayError('REMOTE_CONTROL_SESSION_REVOKED');
  }

  #touch(session: SessionState): void {
    const now = this.#now();
    const minuteBefore = Math.floor(session.record.idleDeadline / MINUTE_MS);
    session.lastControllerAt = now;
    session.record.idleDeadline = now + SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs;
    // The stored idle clock moves by the minute: a restarted Mac must not idle a session out that the phone kept using.
    if (Math.floor(session.record.idleDeadline / MINUTE_MS) !== minuteBefore) this.#persistable();
  }

  #status(session: SessionState): RemoteControlRelayControllerSessionStatus {
    if (!session.record.ended) this.#touch(session);
    const host = this.#host;
    const now = this.#now();
    return {
      sessionId: session.record.sessionId,
      controllerId: session.controllerId,
      approvalState: session.record.ended ? 'revoked' : 'approved',
      hostEnabled: !!host && host.expiresAt > now,
      hostExpiresAt: iso(host?.expiresAt ?? now),
      sessionExpiresAt: iso(session.record.absoluteDeadline),
      revokedAt: session.endedAt === null ? null : iso(session.endedAt),
      hostLastSeenAt: host ? iso(host.lastSeenAt) : null,
    };
  }

  #row(session: SessionState): RemoteControlInternetSessionRow {
    return {
      sessionId: session.record.sessionId,
      pairingId: session.pairingId,
      controllerId: session.controllerId,
      controllerName: session.controllerName,
      controllerPublicKey: session.controllerPublicKey,
      controllerKeyFingerprint: session.controllerKeyFingerprint,
      approvalState: 'approved',
      createdAt: iso(session.createdAt),
      expiresAt: iso(session.record.absoluteDeadline),
      approvedAt: iso(session.createdAt),
      revokedAt: null,
      controllerLastSeenAt: iso(session.lastControllerAt),
    };
  }

  /** The relay's store rule: an identical retry is accepted once, a reused number is refused, and the rate is bounded. */
  #store(session: SessionState, which: 'toHost' | 'toPhone', envelope: RemoteControlRelayEnvelope): void {
    const now = this.#now();
    const expiresAt = Date.parse(envelope.expiresAt);
    if (envelope.sessionId !== session.record.sessionId || envelope.controllerId !== session.controllerId
      || !Number.isFinite(expiresAt) || expiresAt <= now) {
      throw new ScreenDirectRelayError('REMOTE_CONTROL_ENVELOPE_INVALID');
    }
    const existing = this.#messageIds.get(envelope.messageId);
    if (existing) {
      if (existing.sessionId === session.record.sessionId && JSON.stringify(existing.envelope) === JSON.stringify(envelope)) return;
      throw new ScreenDirectRelayError('REMOTE_CONTROL_DEDUPE_MISMATCH');
    }
    const direction = session[which];
    if (direction.queue.some(message => message.senderSequence === envelope.sequence)) throw new ScreenDirectRelayError('REMOTE_CONTROL_DEDUPE_MISMATCH');
    if (envelope.sequence <= direction.highestSenderSequence) throw new ScreenDirectRelayError('REMOTE_CONTROL_SENDER_SEQUENCE_REPLAYED');
    direction.recent = direction.recent.filter(at => now - at < MINUTE_MS);
    if (direction.recent.length >= SCREEN_DIRECT_RELAY_MESSAGES_PER_MINUTE || direction.queue.length >= SCREEN_DIRECT_RELAY_MAX_QUEUED) {
      throw new ScreenDirectRelayError('REMOTE_CONTROL_RATE_LIMITED');
    }
    if (this.#relaySequence + 1 > this.#reservedThrough) {
      // Reserve the next block before using a number of it (write-ahead: a restarted relay starts past the reservation).
      this.#reservedThrough = this.#relaySequence + SCREEN_DIRECT_RELAY_SEQUENCE_RESERVE;
      this.#persistable();
    }
    this.#relaySequence += 1;
    const message: StoredMessage = {
      relaySequence: this.#relaySequence,
      sessionId: session.record.sessionId,
      messageId: envelope.messageId,
      senderSequence: envelope.sequence,
      expiresAt,
      envelope: { ...envelope },
    };
    direction.queue.push(message);
    direction.highestSenderSequence = envelope.sequence;
    direction.recent.push(now);
    this.#messageIds.set(envelope.messageId, message);
  }

  #dropThrough(direction: DirectionState, through: number): void {
    const kept: StoredMessage[] = [];
    for (const message of direction.queue) {
      if (message.relaySequence <= through) this.#messageIds.delete(message.messageId);
      else kept.push(message);
    }
    direction.queue = kept;
  }

  #pruneEnded(): void {
    const ended = [...this.#sessions.values()].filter(session => session.record.ended)
      .sort((left, right) => (left.endedAt ?? 0) - (right.endedAt ?? 0));
    while (ended.length > ENDED_RECORDS_KEPT) {
      const oldest = ended.shift()!;
      this.#sessions.delete(oldest.record.sessionId);
    }
    for (const state of [...this.#openConnections]) {
      if (state.sessionId && !this.#sessions.has(state.sessionId)) this.#openConnections.delete(state);
    }
  }

  #emitEnded(event: ScreenDirectRelayEnded): void {
    for (const listener of [...this.#endedListeners]) {
      try { listener(event); } catch { /* one listener's failure must not keep the others from hearing it */ }
    }
  }

  #persistable(): void {
    for (const listener of [...this.#persistListeners]) {
      try { listener(); } catch { /* the store fails closed by itself (it removes what it cannot keep current) */ }
    }
  }

  #notifyActivity(): void {
    for (const listener of [...this.#activityListeners]) {
      try { listener(); } catch { /* the agent's own poll still runs */ }
    }
  }
}
