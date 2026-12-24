import {MOBILE_BOT_CHAT_ACTION,normalizeMobileBotChatRequest} from './mobileBotChatProtocol';
import type { Server } from 'bun';
import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { decodeRemoteControlRelayBase64Url, encodeRemoteControlRelayBase64Url, parseRemoteControlRelayPairingUrl } from './remoteControlRelayContract';
import { isPrivateRemoteControlIpv4 } from './remoteControlLanServer';
import type { RemoteTerminalGrantBinding } from './remoteTerminalGrant';
import {
  SCREEN_DIRECT_RELAY_MAX_SESSIONS,
  ScreenDirectRelayError,
  ScreenDirectRelayTransport,
  type ScreenDirectRelayConnection,
  type ScreenDirectRelayEndReason,
} from './screenDirectRelayTransport';
import {
  formatScreenWorkroomBonjourTxt,
  screenWorkroomBonjourInstanceName,
  screenWorkroomConnectionNext,
  screenWorkroomDisposition,
  screenWorkroomEndedReasonFor,
  screenWorkroomNoteDue,
  screenWorkroomNoteFileName,
  screenWorkroomPolicyFor,
  screenWorkroomPrecheckAnswer,
  screenWorkroomRevokedDevices,
  serializeScreenWorkroomNote,
  SCREEN_WORKROOM_BONJOUR_DOMAIN,
  SCREEN_WORKROOM_BONJOUR_MAX_ADDRESSES,
  SCREEN_WORKROOM_BONJOUR_SERVICE_TYPE,
  type ScreenWorkroomConnectionState,
  type ScreenWorkroomDisposition,
  type ScreenWorkroomNote,
  type ScreenWorkroomNoteEvent,
  type ScreenWorkroomOracleOutcome,
} from './screenWorkroomDirectContracts';
import {
  deriveScreenWorkroomChannelKeys,
  generateScreenWorkroomEphemeral,
  parseScreenWorkroomChallenge,
  parseScreenWorkroomHello,
  parseScreenWorkroomPairing,
  parseScreenWorkroomSealedMessage,
  screenWorkroomHostId,
  screenWorkroomTranscriptHash,
  serializeScreenWorkroomMessage,
  verifyScreenWorkroomAuthorize,
  verifyScreenWorkroomPeerAuthorize,
  verifyScreenWorkroomPeerEnroll,
  screenWorkroomPeerOpenId,
  ScreenWorkroomDirectChannel,
  SCREEN_WORKROOM_DIRECT_CLOSE,
  SCREEN_WORKROOM_DIRECT_LIMITS,
  SCREEN_WORKROOM_DIRECT_WS_PATH,
  type ScreenWorkroomAuthorize,
  type ScreenWorkroomEndedReason,
  type ScreenWorkroomEphemeral,
  type ScreenWorkroomHello,
  type ScreenWorkroomPairing,
  type ScreenWorkroomPeerAuthorize,
  type ScreenWorkroomPeerEnroll,
  type ScreenWorkroomPolicy,
  type ScreenWorkroomRefusalReason,
  type ScreenWorkroomResume,
  type ScreenWorkroomRpcRequest,
  type ScreenWorkroomSealedMessage,
  type ScreenWorkroomUnavailableReason,
  parseScreenWorkroomAppWorkspace,
  type ScreenWorkroomAppWorkspace,
} from './screenWorkroomDirectProtocol';
import { ScreenWorkroomGrantStore, screenWorkroomDeviceOf } from './screenWorkroomGrantStore';
import type { RemoteControlHostRecord } from './remoteControlHostVault';
import type { ScreenWorkroomResumeStore } from './screenWorkroomResumeStore';
import { screenWorkroomPossessionKeyHash, type ScreenWorkroomPeerPort } from './screenWorkroomPeer';
import { screenWorkroomPeerOpenLabel } from './workroomPeerApprovalProtocol';
import type { ScreenPeerOpen } from './workroomPeerApprovalSettings';
import {
  SCREEN_WORKROOM_ORACLE_CACHE_MS,
  SCREEN_WORKROOM_ORACLE_POLL_MS,
  type ScreenWorkroomHostStatementResult,
  type ScreenWorkroomOracle,
} from './screenWorkroomOracle';

/**
 * The Mac side of the Screen-registered Workroom (design §4.2–4.4, C6): one WebSocket per phone on a private address, the
 * handshake host side, the per-request oracle gate, and the coordinator the API server asks (`binding`, `gate`, execution).
 * Nothing here is reachable over HTTP: the only route is the WebSocket upgrade, and a request with an `Origin` header (a
 * browser page on the LAN) is refused before it. Sessions live in the in-memory relay; with the resume store
 * (src/screenWorkroomResumeStore.ts) they and the host key are also kept in one private file, so a sidecar restart closes
 * with 4012 and the phone resumes without Face ID; without it (or when storing failed) a restart is 1012, as before.
 */

/** A message the connection table does not allow (contracts: `screenWorkroomConnectionNext`). Pre-session: no session made. */
export const SCREEN_WORKROOM_PROTOCOL_CLOSE = 1002;
/** Every RPC while the oracle says paused (design §4.4 table). */
export const SCREEN_WORKROOM_PAUSED_CODE = 'REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED';
/** What the gateways say while paused or read-only (Mac-wide facts, so they need no owner). */
export const SCREEN_WORKROOM_PAUSED_TEXT = 'Mac의 화면 제어가 지금 워크룸을 열 수 없는 상태라 요청을 실행하지 않았습니다.';
export const SCREEN_WORKROOM_READ_ONLY_TEXT = 'Mac에서 화면 제어를 잠시 막아 두어 지금은 읽기만 할 수 있습니다.';
/** A sync gate trusts the last oracle read at most this long (one poll and one cache window); older is paused. */
export const SCREEN_WORKROOM_GATE_FRESH_MS = SCREEN_WORKROOM_ORACLE_POLL_MS + SCREEN_WORKROOM_ORACLE_CACHE_MS;
/** While no listener runs, how often the supervisor asks the oracle again (no background spawn more often than this). */
export const SCREEN_WORKROOM_SUPERVISOR_MS = 120_000;
/** Session ids per device remembered for closing their terminals on revoke. */
const DEVICE_SESSION_MEMORY = 16;
/** How long `authorized` waits for a new device's default scope to be written (a slow project list must not stall Face ID). */
export const SCREEN_WORKROOM_DEFAULT_GRANT_WAIT_MS = 5_000;
const MAX_SOURCES_TRACKED = 256;
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const textEncoder = new TextEncoder();

export type ScreenWorkroomGate = 'open' | 'read-only' | 'paused';

/** Why a statement could not be had, as the phone hears it before any secret moved (`unavailable`, then close). */
export function screenWorkroomUnavailableFor(result: Exclude<ScreenWorkroomHostStatementResult, { kind: 'signed' }>): ScreenWorkroomUnavailableReason {
  if (result.kind === 'refused') {
    if (result.code === 'malformed') return 'screen-outdated';
    return result.code === 'no-identity' ? 'screen-not-running' : 'busy';
  }
  const cause = result.cause;
  if (cause === 'capability-missing' || cause === 'capability-newer' || cause === 'malformed') return 'screen-outdated';
  return cause === 'not-installed' || cause === 'signature' ? 'screen-not-running' : 'busy';
}

function gateOf(disposition: ScreenWorkroomDisposition): ScreenWorkroomGate | 'end' {
  return disposition.kind === 'open' ? 'open' : disposition.kind === 'read-only' ? 'read-only' : disposition.kind === 'paused' ? 'paused' : 'end';
}

// ── admission (design §4.2 listener defenses) ─────────────────────────────────────────────────────────────────────

export interface ScreenWorkroomAdmissionTicket {
  /** The connection reached `authorized`/`resumed`: it no longer counts as pre-auth. */
  authenticated(): void;
  release(): void;
}

/** At most four connections before authentication, and at most ten new ones per source address per minute. */
/** How long before a peer approval window ends the listener looks for an approval it was not woken for. */
export const SCREEN_WORKROOM_PEER_LATE_CHECK_MS = 2_000;

export class ScreenWorkroomAdmission {
  #preauth = 0;
  readonly #bySource = new Map<string, number[]>();
  constructor(private readonly now: () => number = Date.now) {}

  get preauth(): number {
    return this.#preauth;
  }

  admit(source: string): ScreenWorkroomAdmissionTicket | null {
    const now = this.now();
    const recent = (this.#bySource.get(source) ?? []).filter(at => now - at < 60_000 && at <= now);
    this.#bySource.delete(source);
    if (recent.length) this.#bySource.set(source, recent);
    if (recent.length >= SCREEN_WORKROOM_DIRECT_LIMITS.perSourcePerMinute || this.#preauth >= SCREEN_WORKROOM_DIRECT_LIMITS.maxPreauthConnections) return null;
    recent.push(now);
    this.#bySource.set(source, recent);
    while (this.#bySource.size > MAX_SOURCES_TRACKED) this.#bySource.delete(this.#bySource.keys().next().value!);
    this.#preauth += 1;
    let counted = true;
    const done = () => { if (counted) { counted = false; this.#preauth -= 1; } };
    return { authenticated: done, release: done };
  }
}

/** The HTTP side: only `GET <ws path>` upgrades, never with an `Origin` header (a browser on the LAN cannot reach it). */
export function screenWorkroomUpgradeDecision(request: { method: string; url: string; headers: { get(name: string): string | null } }): { ok: true } | { ok: false; status: 403 | 404 | 405 | 426 } {
  if (request.headers.get('origin') !== null) return { ok: false, status: 403 };
  let path: string;
  try { path = new URL(request.url).pathname; } catch { return { ok: false, status: 404 }; }
  if (path !== SCREEN_WORKROOM_DIRECT_WS_PATH) return { ok: false, status: 404 };
  if (request.method !== 'GET') return { ok: false, status: 405 };
  if ((request.headers.get('upgrade') ?? '').toLowerCase() !== 'websocket') return { ok: false, status: 426 };
  return { ok: true };
}

/** The private IPv4 addresses this Mac listens on: non-internal 10/8, 172.16/12, 192.168/16 only, at most four, sorted. */
export function screenWorkroomBindAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const addresses = new Set<string>();
  for (const rows of Object.values(interfaces)) {
    for (const row of rows ?? []) {
      if (row.family === 'IPv4' && !row.internal && isPrivateRemoteControlIpv4(row.address)) addresses.add(row.address);
    }
  }
  return [...addresses].sort().slice(0, SCREEN_WORKROOM_BONJOUR_MAX_ADDRESSES);
}

// ── one connection ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface ScreenWorkroomSocket {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  close(code: number): void;
}

/** What a connection needs from the host (the bound Mac, the relay and the oracle). */
export interface ScreenWorkroomConnectionHost {
  readonly macFp: string;
  readonly hostId: string;
  readonly hostKey: string;
  readonly relay: ScreenDirectRelayTransport;
  readonly oracle: Pick<ScreenWorkroomOracle, 'outcome' | 'hostStatement'>;
  now(): number;
  /** This connection's X25519 key (`generateScreenWorkroomEphemeral`). */
  ephemeral(): Promise<ScreenWorkroomEphemeral>;
  /** A new 32-byte resume token (wiped by the caller after use). */
  resumeToken(): Uint8Array;
  issuePairing(): Promise<ScreenWorkroomPairing>;
  /** The session cap is reached without this device's own session. */
  listenerFull(deviceFp: string): boolean;
  attachConnection(sessionId: string, deviceFp: string, connection: ScreenWorkroomConnection): void;
  detachConnection(connection: ScreenWorkroomConnection): void;
  /** A new session was authorized for a device: write its default scope if it has no grant row yet. Never throws. */
  ensureDefaultGrant(deviceFp: string): Promise<void>;
  /** A claim made a new session (the Mac notice and the Screen mailbox). */
  sessionOpened(sessionId: string, deviceFp: string): void;
  /** An existing session continued on this connection: re-authenticated (`rebind`) or with its resume token. */
  sessionContinued(sessionId: string, deviceFp: string, mode: 'rebind' | 'resume'): void;
  /** The statement came signed by another Screen identity: re-bind before the next connection. */
  identityChanged(): void;
  /**
   * Cross-device approval (2026-12-17). Absent ⇒ `peer.query` answers 「none」 and the other `peer.*` requests are refused.
   * `runId` names this listener run (a restart voids every waiting approval); `deviceName` is what the approver reads.
   */
  readonly peer?: ScreenWorkroomPeerPort;
  readonly runId?: string;
  deviceName?(deviceFp: string): string;
  /**
   * The app workspace from a registered Mac (2026-12-17): the PUBLIC values this Mac's phone-connection QR carries, or null
   * when it has none. Absent ⇒ `workspace.query` answers null. Read on each query (the owner may change the project).
   */
  appWorkspace?(): ScreenWorkroomAppWorkspace | null;
}

export interface ScreenWorkroomConnectionOptions {
  origin: string;
  ticket: ScreenWorkroomAdmissionTicket;
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * One phone's connection, socket-agnostic. Frames are handled one at a time in arrival order (the channel counters require it);
 * answers go out in the order their counters were taken. Every failure closes without touching a session: a session this
 * connection was attached to stays for a resume, unless the oracle or the relay ended it.
 */
export class ScreenWorkroomConnection {
  readonly #host: ScreenWorkroomConnectionHost;
  readonly #socket: ScreenWorkroomSocket;
  readonly #origin: string;
  readonly #ticket: ScreenWorkroomAdmissionTicket;
  readonly #clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  #state: ScreenWorkroomConnectionState = 'await-hello';
  #queue: Promise<void> = Promise.resolve();
  #sends: Promise<void> = Promise.resolve();
  #channel: ScreenWorkroomDirectChannel | null = null;
  #transcriptHash: Uint8Array | null = null;
  #precheckFp: string | null = null;
  #deviceFp: string | null = null;
  #relayConnection: ScreenDirectRelayConnection | null = null;
  #sessionId: string | null = null;
  /** The Screen identity and epoch a `new` connection was authorized under, until its claim makes a session. */
  #authorizedUnder: { macFp: string; epoch: number } | null = null;
  #preauthTimer: ReturnType<typeof setTimeout> | null;
  #closed = false;
  #socketClosed = false;
  /** A `peer.authorize` waiting for another device's approval (at most one per connection). */
  #peerWait: {
    open: ScreenPeerOpen; nonce: string | null; mode: 'new' | 'rebind'; sessionId: string | null; deviceFp: string;
    controllerKeyHash: Uint8Array; unsubscribe: () => void; timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  readonly #setTimer: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;

  constructor(host: ScreenWorkroomConnectionHost, socket: ScreenWorkroomSocket, options: ScreenWorkroomConnectionOptions) {
    this.#host = host;
    this.#socket = socket;
    this.#origin = options.origin;
    this.#ticket = options.ticket;
    this.#clearTimer = options.clearTimer ?? clearTimeout;
    this.#setTimer = options.setTimer ?? setTimeout;
    this.#preauthTimer = this.#setTimer(() => {
      this.#preauthTimer = null;
      // An earlier authorization may finish before the expiry reaches the front of the connection queue.
      this.#enqueue(async () => {
        if (this.#state !== 'open') this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
      });
    }, SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs);
  }

  get sessionId(): string | null {
    return this.#sessionId;
  }

  get state(): ScreenWorkroomConnectionState {
    return this.#state;
  }

  receive(data: string | Uint8Array): void {
    if (this.#closed) return;
    const copy = typeof data === 'string' ? data : new Uint8Array(data);
    this.#enqueue(() => this.#handle(copy));
  }

  /** The socket closed from the other end (or the server is going away). */
  peerClosed(): void {
    this.#enqueue(async () => this.#close(null));
  }

  /** The relay ended the session: tell the phone why (unless the phone itself revoked it), then 1008. */
  end(reason: ScreenDirectRelayEndReason): void {
    this.#enqueue(async () => {
      if (this.#closed) return;
      if (reason === 'ended-by-phone') return this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.normal);
      await this.#sendSealed({ type: 'screen-workroom.ended', reason: reason as ScreenWorkroomEndedReason }).catch(() => {});
      this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
    });
  }

  /** A newer connection took this session (rebind/resume): this one goes, the session stays. */
  supersede(): void {
    this.#enqueue(async () => this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.normal));
  }

  /** The host goes away: 4012 on a sidecar restart that kept its sessions, 1012 on one that could not. */
  closeWith(code: number): void {
    this.#enqueue(async () => this.#close(code));
  }

  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch(() => { this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE); });
  }

  #close(code: number | null): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#state = 'closed';
    if (this.#preauthTimer) { this.#clearTimer(this.#preauthTimer); this.#preauthTimer = null; }
    this.#endPeerWait();
    this.#ticket.release();
    if (this.#relayConnection) this.#host.relay.closeConnection(this.#relayConnection);
    this.#host.detachConnection(this);
    const channel = this.#channel;
    void this.#sends.finally(() => {
      this.#socketClosed = true;
      channel?.close();
      if (code !== null) { try { this.#socket.close(code); } catch { /* already gone */ } }
    });
  }

  #sendSealed(message: ScreenWorkroomSealedMessage): Promise<void> {
    const channel = this.#channel;
    if (!channel || this.#closed) return Promise.reject(new Error('no channel'));
    const plaintext = textEncoder.encode(serializeScreenWorkroomMessage(message));
    // The counter is taken in `seal` before its first await; chaining keeps the socket order equal to the counter order.
    // Anything queued before a close still goes out: the close waits for this chain.
    const sealed = channel.seal(plaintext);
    const sent = this.#sends.then(async () => { const frame = await sealed; if (!this.#socketClosed) this.#socket.sendBinary(frame); });
    this.#sends = sent.catch(() => {});
    return sent;
  }

  async #handle(data: string | Uint8Array): Promise<void> {
    if (this.#closed) return;
    if (typeof data === 'string') return this.#hello(data);
    if (!this.#channel || this.#state === 'await-hello') return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    let message: ScreenWorkroomSealedMessage;
    try {
      message = parseScreenWorkroomSealedMessage(JSON.parse(textDecoder.decode(await this.#channel.open(data))));
    } catch {
      return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    }
    const next = screenWorkroomConnectionNext(this.#state, message.type);
    if (next === null) return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    this.#state = next;
    switch (message.type) {
      case 'screen-workroom.precheck': return this.#precheck(message.deviceFp);
      case 'screen-workroom.authorize': return this.#authorize(message);
      case 'screen-workroom.resume': return this.#resume(message);
      case 'screen-workroom.rpc': return this.#rpc(message);
      case 'screen-workroom.peer.query': return this.#peerQuery(message.possessionKeyHash);
      case 'screen-workroom.peer.enroll': return this.#peerEnroll(message);
      case 'screen-workroom.peer.authorize': return this.#peerAuthorize(message);
      case 'screen-workroom.workspace.query': return this.#workspaceQuery();
      default: return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    }
  }

  async #hello(text: string): Promise<void> {
    if (this.#state !== 'await-hello' || textEncoder.encode(text).byteLength > SCREEN_WORKROOM_DIRECT_LIMITS.maxHandshakeTextBytes) {
      return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    }
    let hello: ScreenWorkroomHello;
    try { hello = parseScreenWorkroomHello(JSON.parse(text)); } catch { return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE); }
    // Another Mac's phone (or a scan): dropped before the Screen CLI runs.
    if (hello.screenFp !== this.#host.macFp) return this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
    this.#state = 'challenged';
    const ephemeral = await this.#host.ephemeral();
    const issuedAt = this.#host.now();
    const fields = {
      clientEph: hello.clientEph, nonce: hello.nonce, hostEph: encodeRemoteControlRelayBase64Url(ephemeral.publicKey),
      hostId: this.#host.hostId, origin: this.#origin, issuedAt, expiresAt: issuedAt + SCREEN_WORKROOM_DIRECT_LIMITS.statementLifetimeMs,
    };
    const statement = await this.#host.oracle.hostStatement({ ...fields, hostKey: this.#host.hostKey });
    if (this.#closed) return;
    if (statement.kind !== 'signed' || statement.macFp !== this.#host.macFp) {
      if (statement.kind === 'signed') this.#host.identityChanged();
      const reason = statement.kind === 'signed' ? 'busy' : screenWorkroomUnavailableFor(statement);
      this.#socket.sendText(serializeScreenWorkroomMessage({ type: 'screen-workroom.unavailable', v: 1, reason }));
      return this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
    }
    const challenge = parseScreenWorkroomChallenge({
      type: 'screen-workroom.challenge', v: 1, hostEph: fields.hostEph, hostId: fields.hostId, hostKey: this.#host.hostKey,
      origin: fields.origin, issuedAt: fields.issuedAt, expiresAt: fields.expiresAt, sig: statement.sig,
    });
    this.#transcriptHash = await screenWorkroomTranscriptHash(hello, challenge);
    const keys = await deriveScreenWorkroomChannelKeys({
      privateKey: ephemeral.privateKey, peerPublicKey: decodeRemoteControlRelayBase64Url(hello.clientEph),
      nonce: decodeRemoteControlRelayBase64Url(hello.nonce), transcriptHash: this.#transcriptHash,
    });
    this.#channel = await ScreenWorkroomDirectChannel.create('mac', keys);
    if (this.#closed) return;
    this.#socket.sendText(serializeScreenWorkroomMessage(challenge));
  }

  async #precheck(deviceFp: string): Promise<void> {
    this.#precheckFp = deviceFp;
    const outcome = await this.#host.oracle.outcome();
    const answer = screenWorkroomPrecheckAnswer(outcome, { boundMacFp: this.#host.macFp, deviceFp, listenerFull: this.#host.listenerFull(deviceFp) });
    await this.#sendSealed({ type: 'screen-workroom.precheck.result', ...answer } as ScreenWorkroomSealedMessage);
    if (!answer.ok) this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
  }

  async #refuse(reason: ScreenWorkroomRefusalReason): Promise<void> {
    await this.#sendSealed({ type: 'screen-workroom.refused', reason }).catch(() => {});
    this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
  }

  async #endedHere(reason: ScreenWorkroomEndedReason): Promise<void> {
    await this.#sendSealed({ type: 'screen-workroom.ended', reason }).catch(() => {});
    this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
  }

  #opened(): void {
    this.#state = 'open';
    if (this.#preauthTimer) { this.#clearTimer(this.#preauthTimer); this.#preauthTimer = null; }
    this.#ticket.authenticated();
  }

  async #authorize(authorize: ScreenWorkroomAuthorize): Promise<void> {
    let verified: Awaited<ReturnType<typeof verifyScreenWorkroomAuthorize>>;
    try {
      verified = await verifyScreenWorkroomAuthorize({
        authorize, precheckDeviceFp: this.#precheckFp!, transcriptHash: this.#transcriptHash!,
        screenFp: this.#host.macFp, hostId: this.#host.hostId, hostKey: this.#host.hostKey,
      });
    } catch {
      return this.#refuse('authority-invalid');
    }
    // The oracle is read again, fresh: Face ID took time, and a row may have gone meanwhile.
    const outcome = await this.#host.oracle.outcome({ fresh: true });
    return this.#authorizeVerified(verified, outcome, () => true);
  }

  /**
   * After the phone's authority checked out and a fresh verdict was read: rebind the session or make a new one. `commit` runs
   * once the synchronous checks on that verdict passed and before anything is made — a cross-device approval is spent there,
   * in the same turn (false ⇒ refused, nothing made).
   */
  async #authorizeVerified(
    verified: { deviceFp: string; controllerKeyHash: Uint8Array; mode: 'new' | 'rebind'; sessionId: string | null },
    outcome: ScreenWorkroomOracleOutcome, commit: () => boolean,
  ): Promise<void> {
    if (this.#closed) return;
    const now = this.#host.now();
    const token = this.#host.resumeToken();
    try {
      if (verified.mode === 'rebind') {
        const record = this.#host.relay.session(verified.sessionId!);
        if (!record || record.ended || record.deviceFp !== verified.deviceFp) return this.#refuse('session-unknown');
        if (!commit()) return this.#refuse('peer-expired');
        let connection: ScreenDirectRelayConnection;
        try {
          connection = this.#host.relay.attach({ mode: 'rebind', sessionId: record.sessionId, deviceFp: verified.deviceFp, controllerKeyHash: verified.controllerKeyHash }, token);
        } catch {
          return this.#refuse('session-unknown');
        }
        this.#relayConnection = connection;
        this.#deviceFp = verified.deviceFp;
        this.#sessionId = record.sessionId;
        this.#host.attachConnection(record.sessionId, verified.deviceFp, this);
        const disposition = screenWorkroomDisposition(outcome, record);
        if (disposition.kind === 'end') {
          this.#host.relay.endSession(record.sessionId, screenWorkroomEndedReasonFor(disposition));
          return;
        }
        const current = this.#host.relay.session(record.sessionId)!;
        await this.#answer({
          type: 'screen-workroom.authorized', mode: 'rebind', pairing: null, sessionId: record.sessionId,
          resumeToken: encodeRemoteControlRelayBase64Url(token), policy: screenWorkroomPolicyFor(current, disposition.kind === 'read-only', now),
        });
        this.#host.sessionContinued(record.sessionId, verified.deviceFp, 'rebind');
        return;
      }
      const answer = screenWorkroomPrecheckAnswer(outcome, { boundMacFp: this.#host.macFp, deviceFp: verified.deviceFp, listenerFull: this.#host.listenerFull(verified.deviceFp) });
      if (!answer.ok || outcome.kind !== 'verdict') return this.#refuse(answer.ok ? 'busy' : answer.reason);
      if (!commit()) return this.#refuse('peer-expired');
      // Owner decisions 2 and 3: a device Screen switched on starts with the SAS approval screen's default scope, with no Mac
      // step. Written before `authorized`, so the phone's first listing already reads it.
      await this.#host.ensureDefaultGrant(verified.deviceFp);
      let pairing: ScreenWorkroomPairing;
      try {
        pairing = await this.#host.issuePairing();
        this.#relayConnection = this.#host.relay.bindNew({
          pairingId: pairing.pairingId, deviceFp: verified.deviceFp, controllerKeyHash: verified.controllerKeyHash,
          macFp: outcome.verdict.macFp, epoch: outcome.verdict.epoch, resumeToken: token, authorizedAt: now,
        });
      } catch {
        return this.#refuse('busy');
      }
      this.#deviceFp = verified.deviceFp;
      this.#authorizedUnder = { macFp: outcome.verdict.macFp, epoch: outcome.verdict.epoch };
      const policy: ScreenWorkroomPolicy = {
        readOnly: answer.reason === 'held', idleMs: SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs, absoluteMs: SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs,
      };
      await this.#answer({ type: 'screen-workroom.authorized', mode: 'new', pairing, sessionId: null, resumeToken: encodeRemoteControlRelayBase64Url(token), policy });
    } finally {
      token.fill(0);
    }
  }

  // ── cross-device approval (2026-12-17) ──────────────────────────────────────────────────────────────────────────────

  /** `peer.query`: can this Mac take another device's approval for this phone? Answered, then 1000. No secret moves. */
  async #peerQuery(possessionKeyHash: string | null): Promise<void> {
    const peer = this.#host.peer;
    const key = peer?.possessionKey(this.#host.macFp, this.#precheckFp!) ?? null;
    const enrolled = key !== null && possessionKeyHash !== null && screenWorkroomPossessionKeyHash(key) === possessionKeyHash;
    const approvers = peer ? (await peer.approvers()) > 0 : false;
    await this.#sendSealed({ type: 'screen-workroom.peer.info', approvers, enrolled }).catch(() => {});
    this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.normal);
  }

  /**
   * `workspace.query` (2026-12-17): the app workspace this Mac's phone-connection QR would name, to a phone whose precheck
   * passed (a registered, enabled Screen phone row). Only public values; anything that does not pass the public-key and
   * https-origin rules is answered null, never sent. Answered, then 1000.
   */
  async #workspaceQuery(): Promise<void> {
    let workspace: ScreenWorkroomAppWorkspace | null = null;
    try {
      const raw = this.#host.appWorkspace?.() ?? null;
      workspace = raw ? parseScreenWorkroomAppWorkspace(raw) : null;
    } catch {
      workspace = null;
    }
    await this.#sendSealed({ type: 'screen-workroom.workspace.info', workspace }).catch(() => {});
    this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.normal);
  }

  /** `peer.enroll`: the one Face ID signature of the registered device key binds the possession key. */
  async #peerEnroll(enroll: ScreenWorkroomPeerEnroll): Promise<void> {
    const peer = this.#host.peer;
    if (!peer) return this.#refuse('peer-unavailable');
    let verified: Awaited<ReturnType<typeof verifyScreenWorkroomPeerEnroll>>;
    try {
      verified = await verifyScreenWorkroomPeerEnroll({
        enroll, precheckDeviceFp: this.#precheckFp!, transcriptHash: this.#transcriptHash!,
        screenFp: this.#host.macFp, hostId: this.#host.hostId, hostKey: this.#host.hostKey,
      });
    } catch {
      return this.#refuse('authority-invalid');
    }
    // The registration is read again, fresh: Face ID took time.
    const outcome = await this.#host.oracle.outcome({ fresh: true });
    const answer = screenWorkroomPrecheckAnswer(outcome, { boundMacFp: this.#host.macFp, deviceFp: verified.deviceFp, listenerFull: false });
    if (!answer.ok) return this.#refuse(answer.reason);
    try { peer.enroll(this.#host.macFp, verified.deviceFp, verified.possessionKey); } catch { return this.#refuse('busy'); }
    await this.#sendSealed({ type: 'screen-workroom.peer.enrolled' }).catch(() => {});
    this.#close(SCREEN_WORKROOM_DIRECT_CLOSE.normal);
  }

  /**
   * `peer.authorize`: the bound possession key signed this connection's authority; now one designated device must approve
   * with its own biometrics within 90 s. The connection waits (nothing else is accepted) and answers `authorized` or `refused`.
   */
  async #peerAuthorize(authorize: ScreenWorkroomPeerAuthorize): Promise<void> {
    const peer = this.#host.peer;
    const runId = this.#host.runId;
    if (!peer || !runId) return this.#refuse('peer-unavailable');
    const bound = peer.possessionKey(this.#host.macFp, this.#precheckFp!);
    if (!bound) return this.#refuse('peer-not-enrolled');
    let verified: Awaited<ReturnType<typeof verifyScreenWorkroomPeerAuthorize>>;
    try {
      verified = await verifyScreenWorkroomPeerAuthorize({
        authorize, precheckDeviceFp: this.#precheckFp!, boundPossessionKey: bound, transcriptHash: this.#transcriptHash!,
        screenFp: this.#host.macFp, hostId: this.#host.hostId, hostKey: this.#host.hostKey,
      });
    } catch {
      return this.#refuse('authority-invalid');
    }
    if (verified.mode === 'rebind') {
      const record = this.#host.relay.session(verified.sessionId!);
      if (!record || record.ended || record.deviceFp !== verified.deviceFp) return this.#refuse('session-unknown');
    }
    const open: ScreenPeerOpen = {
      screenHostId: this.#host.hostId, deviceFp: verified.deviceFp, possessionKeyHash: verified.possessionKeyHash,
      openId: await screenWorkroomPeerOpenId({
        hostId: this.#host.hostId, runId, transcriptHash: this.#transcriptHash!, mode: verified.mode, sessionId: verified.sessionId,
      }),
    };
    if (this.#closed) return;
    const unsubscribe = peer.onApproved(nonce => {
      if (this.#peerWait?.nonce === nonce) this.#enqueue(() => this.#peerApproved());
    });
    this.#peerWait = {
      open, nonce: null, mode: verified.mode, sessionId: verified.sessionId, deviceFp: verified.deviceFp,
      controllerKeyHash: verified.controllerKeyHash, unsubscribe, timer: null,
    };
    const label = screenWorkroomPeerOpenLabel(this.#host.deviceName?.(verified.deviceFp) ?? '');
    const started = await peer.begin(open, label, () => !this.#closed && this.#peerWait?.open === open);
    if (this.#closed || this.#peerWait?.open !== open) { if (started) peer.cancel(open, started.nonce); return; }
    if (!started) return this.#refuse('peer-unavailable');
    this.#peerWait.nonce = started.nonce;
    // The pre-auth limit makes room for the approval window (90 s) and no more.
    const left = Math.max(0, started.expiresAt - this.#host.now());
    if (this.#preauthTimer) { this.#clearTimer(this.#preauthTimer); this.#preauthTimer = null; }
    // A look just before the window ends (review 2026-12-17: after it, an approval missed by the wake-up could never be
    // used), then the refusal just after it.
    const wait = this.#peerWait;
    const finalCheck = () => {
      if (this.#peerWait !== wait || this.#closed) return;
      wait.timer = this.#setTimer(() => {
        this.#enqueue(async () => {
          if (this.#peerWait !== wait || this.#closed) return;
          if (peer.state(open, started.nonce) === 'approved') return this.#peerApproved();
          return this.#refuse('peer-expired');
        });
      }, Math.max(0, started.expiresAt - this.#host.now()) + 1_000);
    };
    wait.timer = this.#setTimer(() => {
      this.#enqueue(async () => {
        if (this.#peerWait !== wait || this.#closed) return;
        if (peer.state(open, started.nonce) === 'approved') return this.#peerApproved();
        finalCheck();
      });
    }, Math.max(0, left - SCREEN_WORKROOM_PEER_LATE_CHECK_MS));
    await this.#sendSealed({ type: 'screen-workroom.peer.pending', expiresAt: started.expiresAt, approvers: started.approvers }).catch(() => {});
  }

  /** An approver approved (or the window ended approved): check everything again, then spend it once and open. */
  async #peerApproved(): Promise<void> {
    const wait = this.#peerWait;
    const peer = this.#host.peer;
    if (!wait || !wait.nonce || !peer || this.#closed) return;
    const state = peer.state(wait.open, wait.nonce);
    if (state === 'pending') return;
    if (state !== 'approved') return this.#refuse(state === 'expired' ? 'peer-expired' : 'peer-unavailable');
    const outcome = await this.#host.oracle.outcome({ fresh: true });
    if (this.#closed || this.#peerWait !== wait) return;
    const nonce = wait.nonce;
    return this.#authorizeVerified(
      { deviceFp: wait.deviceFp, controllerKeyHash: wait.controllerKeyHash, mode: wait.mode, sessionId: wait.sessionId },
      outcome,
      () => {
        const spent = this.#peerWait === wait && peer.consume(wait.open, nonce);
        this.#endPeerWait(false);
        return spent;
      },
    );
  }

  /** Stop waiting: the timer, the listener, and (unless spent) the challenge itself. */
  #endPeerWait(cancel = true): void {
    const wait = this.#peerWait;
    if (!wait) return;
    this.#peerWait = null;
    if (wait.timer) this.#clearTimer(wait.timer);
    wait.unsubscribe();
    if (cancel) this.#host.peer?.cancel(wait.open, wait.nonce);
  }

  async #answer(message: ScreenWorkroomSealedMessage & { type: 'screen-workroom.authorized' | 'screen-workroom.resumed' }): Promise<void> {
    this.#opened();
    await this.#sendSealed(message);
  }

  async #resume(resume: ScreenWorkroomResume): Promise<void> {
    if (this.#precheckFp !== null && this.#precheckFp !== resume.deviceFp) return this.#refuse('session-unknown');
    const outcome = await this.#host.oracle.outcome();
    const token = this.#host.resumeToken();
    const presented = decodeRemoteControlRelayBase64Url(resume.resumeToken);
    try {
      let connection: ScreenDirectRelayConnection;
      try {
        connection = this.#host.relay.attach({ mode: 'resume', sessionId: resume.sessionId, deviceFp: resume.deviceFp, resumeToken: presented }, token);
      } catch {
        return this.#refuse('session-unknown');
      }
      const record = this.#host.relay.session(resume.sessionId)!;
      this.#relayConnection = connection;
      this.#deviceFp = record.deviceFp;
      this.#sessionId = record.sessionId;
      this.#host.attachConnection(record.sessionId, record.deviceFp, this);
      const disposition = screenWorkroomDisposition(outcome, record);
      if (disposition.kind === 'end') {
        this.#host.relay.endSession(record.sessionId, screenWorkroomEndedReasonFor(disposition));
        return;
      }
      await this.#answer({
        type: 'screen-workroom.resumed', sessionId: record.sessionId, resumeToken: encodeRemoteControlRelayBase64Url(token),
        policy: screenWorkroomPolicyFor(record, disposition.kind === 'read-only', this.#host.now()),
      });
      this.#host.sessionContinued(record.sessionId, record.deviceFp, 'resume');
    } finally {
      token.fill(0);
      presented.fill(0);
    }
  }

  async #rpc(request: ScreenWorkroomRpcRequest): Promise<void> {
    const connection = this.#relayConnection;
    if (!connection || !this.#deviceFp) return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    const outcome = await this.#host.oracle.outcome();
    const record = this.#sessionId ? this.#host.relay.session(this.#sessionId) : null;
    const facts = record ?? (this.#authorizedUnder ? { ...this.#authorizedUnder, deviceFp: this.#deviceFp } : null);
    if (!facts) return this.#close(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    const disposition = screenWorkroomDisposition(outcome, facts);
    if (disposition.kind === 'end') {
      const reason = screenWorkroomEndedReasonFor(disposition);
      if (record && !record.ended) { this.#host.relay.endSession(record.sessionId, reason); return; }
      return this.#endedHere(reason);
    }
    if (disposition.kind === 'paused') {
      await this.#sendSealed({ type: 'screen-workroom.rpc.result', id: request.id, ok: false, error: { code: SCREEN_WORKROOM_PAUSED_CODE } });
      return;
    }
    let result: unknown;
    try {
      result = await this.#host.relay.rpc(connection, request);
    } catch (error) {
      const code = error instanceof ScreenDirectRelayError ? error.code : 'REMOTE_CONTROL_REQUEST_INVALID';
      await this.#sendSealed({ type: 'screen-workroom.rpc.result', id: request.id, ok: false, error: { code } });
      return;
    }
    await this.#sendSealed({ type: 'screen-workroom.rpc.result', id: request.id, ok: true, result });
    if (request.method === 'claim' && this.#sessionId === null) {
      const sessionId = (result as { sessionId: string }).sessionId;
      this.#sessionId = sessionId;
      this.#authorizedUnder = null;
      this.#host.attachConnection(sessionId, this.#deviceFp, this);
      this.#host.sessionOpened(sessionId, this.#deviceFp);
    }
  }
}

// ── the coordinator ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The second RemoteControlInternetAgent as the host uses it (`ownerPrefix:'screen'`, `approval:'screen-bound'`, `persist:false`). */
export interface ScreenWorkroomAgentPort {
  initialize(): Promise<{ pairingUrl: string }>;
  /** Come back as the stored host (the resume store's record): same key, same sessions. */
  restore?(): Promise<{ pairingUrl: string }>;
  issuePairing(): Promise<{ pairingUrl: string }>;
  pollNow(): Promise<void>;
  status(): { sessions: Array<{ sessionId: string; approvalState: string }> };
  disable(): Promise<unknown>;
}

export interface ScreenWorkroomHostOptions {
  oracle: Pick<ScreenWorkroomOracle, 'outcome' | 'hostStatement' | 'peek' | 'subscribe' | 'setPolling'>;
  grants: ScreenWorkroomGrantStore;
  /**
   * `screenRecord` is given only with the resume store: hand it to the agent as `screenRecord` (its stored host, or null for a
   * new one, and the writer that keeps it current).
   */
  createAgent(relay: ScreenDirectRelayTransport, hostId: string,
    screenRecord?: { restore: RemoteControlHostRecord | null; write(record: RemoteControlHostRecord | null): void }): ScreenWorkroomAgentPort;
  /**
   * Restart-kept sessions (owner decision 2026-12-17): when given, live sessions are written ahead to it and a sidecar restart
   * keeps them (closing with 4012); a restarted host brings them back and checks each against a fresh verdict before use.
   */
  resume?: ScreenWorkroomResumeStore;
  /** Cross-device approval (2026-12-17, src/screenWorkroomPeer.ts). Absent ⇒ every phone uses its own Face ID, as before. */
  peer?: ScreenWorkroomPeerPort;
  /** The app workspace a registered phone may fetch (2026-12-17, `workspace.query`). Absent ⇒ answered null. Never throws. */
  appWorkspace?(): ScreenWorkroomAppWorkspace | null;
  /** Closes the terminals a remote owner started (owner decision 7). */
  closeStartedBy?(owner: string): Promise<unknown> | unknown;
  /** A claim made a session: the Mac notice. Never throws into the listener. */
  sessionOpened?(event: { sessionId: string; deviceFp: string; name: string; at: number }): void;
  /**
   * A note AgentsToZ Screen is owed about one session (contract (f), `screenWorkroomNoteDue`): `workroom-opened` on each claim,
   * rebind and resume, on each pause ↔ open change, and at least every `SCREEN_WORKROOM_NOTE_REFRESH_MS` while it lives;
   * `workroom-closed` once when it ends, whatever ended it (the sidecar stopping included). `sessionId` only keys the writer's
   * one unread note per session (`ScreenWorkroomNoteMailbox`); it is never written. Never throws into the listener.
   */
  note?(event: { sessionId: string; note: ScreenWorkroomNote }): void;
  /**
   * The Mac notice for a session continued on a new connection (review finding): always after the phone re-authenticated
   * (`rebind`), and after a resume only from another source address than the session's last connection (a routine reconnect
   * on the same network stays quiet). The address itself is never reported. Never throws into the listener.
   */
  sessionContinued?(event: { sessionId: string; deviceFp: string; name: string; at: number; mode: 'rebind' | 'resume-elsewhere' }): void;
  /**
   * A device authorized a new session: write the default scope as its grant row when it has none (owner decisions 2 and 3,
   * src/screenWorkroomDefaultScope.ts). Bounded by `SCREEN_WORKROOM_DEFAULT_GRANT_WAIT_MS`; a failure only leaves no scope.
   */
  ensureDefaultGrant?(event: { hostId: string; deviceFp: string }): Promise<unknown> | unknown;
  log?(message: string): void;
  now?(): number;
  /**
   * Tests only (tests/screen-workroom-direct-e2e.test.ts replays the shared vectors' exact bytes): fixed handshake ephemerals,
   * resume tokens and relay ids. Production passes nothing and uses the platform's randomness.
   */
  random?: { ephemeral?(): Promise<ScreenWorkroomEphemeral>; resumeToken?(): Uint8Array; uuid?(): string };
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/** A restored session's last source address is not known (memory only): its first resume on any address stays quiet. */
const RESTORED_SOURCE = '\u0000restored';

/** What the host remembers to owe Screen its notes about one claimed session (contract (f)). */
interface NoteState {
  deviceFp: string;
  /** The session's first authorize (`ScreenWorkroomSessionRecord.authorizedAt`): every note of the session names it. */
  openedAt: number;
  lastNoteAt: number | null;
  /** The disposition the last verdict gave the session, for the pause ↔ open change. */
  last: ScreenWorkroomDisposition['kind'] | null;
}

interface Bound {
  macFp: string;
  hostId: string;
  hostKey: string;
  relay: ScreenDirectRelayTransport;
  agent: ScreenWorkroomAgentPort;
  unsubscribe: () => void;
}

export interface ScreenWorkroomSessionView {
  sessionId: string;
  deviceFp: string;
  name: string;
  authorizedAt: number;
  absoluteDeadline: number;
  idleDeadline: number;
  gate: ScreenWorkroomGate;
}

export class ScreenWorkroomHost {
  readonly admission: ScreenWorkroomAdmission;
  readonly #options: ScreenWorkroomHostOptions;
  readonly #now: () => number;
  #bound: Bound | null = null;
  #binding: Promise<void> | null = null;
  readonly #connections = new Map<string, Set<ScreenWorkroomConnection>>();
  readonly #pending = new Set<ScreenWorkroomConnection>();
  /** deviceFp → the session ids it had in this process (for closing their terminals on revoke). */
  readonly #deviceSessions = new Map<string, string[]>();
  /**
   * The Screen identity last bound, kept after `unbind`: a device revoked while the listener is stopped (or while it has no
   * live session) is still cleaned up under the identity its terminals and grant row were made for (owner decision 7).
   */
  #identity: { macFp: string; hostId: string } | null = null;
  #unsubscribeOracle: (() => void) | null = null;
  readonly #identityListeners = new Set<() => void>();
  /** sessionId → the source address of its last connection (memory only, for 「다른 네트워크에서」; never reported). */
  readonly #sessionSources = new Map<string, string>();
  /** sessionId → its note state, from the claim until its `workroom-closed` (contract (f)). */
  readonly #noted = new Map<string, NoteState>();
  /** This listener run: a cross-device approval names it, so one issued before a restart or re-bind never opens after it. */
  #runId: string = crypto.randomUUID();

  constructor(options: ScreenWorkroomHostOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.admission = new ScreenWorkroomAdmission(this.#now);
    this.#unsubscribeOracle = options.oracle.subscribe(outcome => this.apply(outcome));
  }

  get bound(): { macFp: string; hostId: string } | null {
    return this.#bound ? { macFp: this.#bound.macFp, hostId: this.#bound.hostId } : null;
  }

  get hostId(): string | null {
    return this.#bound?.hostId ?? null;
  }

  /** A connection saw Screen sign as another identity: the supervisor re-binds now rather than at its next round. */
  onIdentityChanged(listener: () => void): () => void {
    this.#identityListeners.add(listener);
    return () => { this.#identityListeners.delete(listener); };
  }

  /**
   * Make (or keep) the agent and relay for this Screen identity. Another identity drops every session first. With the resume
   * store, sessions an earlier process kept for this identity come back; `outcome` (the verdict the caller just read) is then
   * applied to them at once, so a session the table ends (epoch, revoked or switched-off device, another identity) ends here.
   */
  bind(macFp: string, outcome?: ScreenWorkroomOracleOutcome): Promise<void> {
    if (this.#bound?.macFp === macFp) return Promise.resolve();
    if (this.#binding) return this.#binding.then(() => this.bind(macFp, outcome));
    const work = (async () => {
      await this.unbind(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
      const hostId = await screenWorkroomHostId(macFp);
      this.#runId = crypto.randomUUID();
      const uuid = this.#options.random?.uuid;
      const newRelay = () => new ScreenDirectRelayTransport({ now: this.#now, hostId, ...(uuid ? { randomUuid: uuid } : {}) });
      const store = this.#options.resume ?? null;
      let relay = newRelay();
      let agent: ScreenWorkroomAgentPort | null = null;
      let issue: { pairingUrl: string } | null = null;
      let restored = false;
      const saved = store?.load(macFp, hostId) ?? null;
      if (store && saved) {
        try {
          relay.restoreSnapshot(saved.relay, saved.agent.hostSecret);
          const source = { macFp, hostId, relay };
          store.attach(source);
          agent = this.#options.createAgent(relay, hostId, store.agentRecord(saved.agent, source));
          if (!agent.restore) throw new Error('restore unsupported');
          issue = await agent.restore();
          restored = true;
        } catch (error) {
          this.#log('stored sessions not restored', error);
          try { await agent?.disable(); } catch { /* a half-restored agent is dropped either way */ }
          store.detach();
          store.discard();
          agent = null;
          relay = newRelay();
        }
      }
      if (!agent || !issue) {
        let screenRecord: Parameters<ScreenWorkroomHostOptions['createAgent']>[2];
        if (store) {
          const source = { macFp, hostId, relay };
          store.attach(source);
          screenRecord = store.agentRecord(null, source);
        }
        agent = this.#options.createAgent(relay, hostId, screenRecord);
        issue = await agent.initialize();
      }
      const bound = agent;
      const hostKey = parseRemoteControlRelayPairingUrl(issue.pairingUrl).bootstrap.hostPublicKey;
      const unsubscribeEnded = relay.onEnded(event => this.#sessionEnded(event.sessionId, event.reason));
      // A claim or a stored envelope wakes the agent now: it approves the claim and reads the request without waiting for
      // its next poll (its own polling stays as the fallback).
      const unsubscribeActivity = relay.onControllerActivity(() => { void bound.pollNow().catch(() => {}); });
      // Every change a restarted Mac must know is written ahead, before it is answered.
      const unsubscribePersist = store ? relay.onPersistable(() => store.flush()) : () => {};
      const unsubscribe = () => { unsubscribeEnded(); unsubscribeActivity(); unsubscribePersist(); };
      this.#bound = { macFp, hostId, hostKey, relay, agent: bound, unsubscribe };
      this.#identity = { macFp, hostId };
      if (restored) {
        const live = relay.liveSessions();
        for (const session of live) {
          this.#rememberDeviceSession(session.deviceFp, session.sessionId);
          this.#noted.set(session.sessionId, { deviceFp: session.deviceFp, openedAt: session.authorizedAt, lastNoteAt: null, last: null });
          this.#sessionSources.set(session.sessionId, RESTORED_SOURCE);
        }
        this.#options.log?.(`[screen-workroom] ${live.length} session(s) kept across the restart`);
        store?.flush();
        if (outcome) await this.apply(outcome);
        this.#options.oracle.setPolling(relay.liveSessions().length > 0);
      }
    })().finally(() => { this.#binding = null; });
    this.#binding = work;
    return work;
  }

  /**
   * Drop the agent and every session (the listener stops, or Screen's identity changed). `code` is what phones hear. A restart
   * (1012) whose live sessions the resume store kept closes with 4012 instead: the sessions are not over, only this process.
   */
  async unbind(code: number = SCREEN_WORKROOM_DIRECT_CLOSE.restart): Promise<void> {
    const bound = this.#bound;
    this.#bound = null;
    const store = this.#options.resume ?? null;
    // The final state is written and further writes stop before anything below empties the relay.
    const kept = !!bound && !!store && code === SCREEN_WORKROOM_DIRECT_CLOSE.restart && store.preserve();
    // Not a restart (another Screen identity): each phone hears why its session ended, then 1008.
    if (bound && code !== SCREEN_WORKROOM_DIRECT_CLOSE.restart) {
      store?.discard();
      bound.relay.endAll('ended-at-mac');
    }
    const closeCode = kept ? SCREEN_WORKROOM_DIRECT_CLOSE.restartKept : code;
    for (const connection of [...this.#pending]) connection.closeWith(closeCode);
    for (const set of this.#connections.values()) for (const connection of set) connection.closeWith(closeCode);
    this.#connections.clear();
    this.#pending.clear();
    this.#sessionSources.clear();
    if (!bound) { store?.detach(); return; }
    bound.unsubscribe();
    if (kept) {
      // Kept sessions are not over: Screen keeps counting them (its holder window) until the restarted sidecar notes them again.
      this.#noted.clear();
    } else {
      // Whatever ended them (the sidecar stopping, a new Screen identity): the sessions go with the host key, so Screen hears it
      // now rather than counting them until its holder window runs out.
      for (const sessionId of [...this.#noted.keys()]) this.#note(sessionId, { kind: 'ended' });
    }
    try { await bound.agent.disable(); } catch { /* memory only: dropping it is the end */ }
    bound.relay.endAll('ended-at-mac');
    store?.detach();
    this.#options.oracle.setPolling(false);
  }

  dispose(): Promise<void> {
    this.#unsubscribeOracle?.();
    this.#unsubscribeOracle = null;
    return this.unbind(SCREEN_WORKROOM_DIRECT_CLOSE.restart);
  }

  /** A new socket: admitted (pre-auth cap, per-source rate) or refused (null — the caller answers 429 / closes). */
  connect(socket: ScreenWorkroomSocket, input: { origin: string; source: string }): ScreenWorkroomConnection | null {
    const bound = this.#bound;
    if (!bound) return null;
    const ticket = this.admission.admit(input.source);
    if (!ticket) return null;
    const connection = new ScreenWorkroomConnection(this.#connectionHost(bound, input.source), socket, {
      origin: input.origin, ticket, ...(this.#options.setTimer ? { setTimer: this.#options.setTimer } : {}),
      ...(this.#options.clearTimer ? { clearTimer: this.#options.clearTimer } : {}),
    });
    this.#pending.add(connection);
    return connection;
  }

  #deviceName(deviceFp: string): string {
    const outcome = this.#options.oracle.peek();
    return outcome?.kind === 'verdict' ? outcome.verdict.devices.find(device => device.fp === deviceFp)?.name ?? '' : '';
  }

  #connectionHost(bound: Bound, source: string): ScreenWorkroomConnectionHost {
    return {
      macFp: bound.macFp, hostId: bound.hostId, hostKey: bound.hostKey, relay: bound.relay, oracle: this.#options.oracle,
      now: this.#now,
      ...(this.#options.peer ? { peer: this.#options.peer, runId: this.#runId, deviceName: (deviceFp: string) => this.#deviceName(deviceFp) } : {}),
      ...(this.#options.appWorkspace ? { appWorkspace: this.#options.appWorkspace } : {}),
      ephemeral: this.#options.random?.ephemeral ?? generateScreenWorkroomEphemeral,
      resumeToken: this.#options.random?.resumeToken ?? (() => crypto.getRandomValues(new Uint8Array(32))),
      issuePairing: async () => {
        const bootstrap = parseRemoteControlRelayPairingUrl((await bound.agent.issuePairing()).pairingUrl).bootstrap;
        return parseScreenWorkroomPairing({
          hostId: bootstrap.hostId, pairingId: bootstrap.pairingId, pairingSecret: bootstrap.pairingSecret,
          hostPublicKey: bootstrap.hostPublicKey, expiresAt: bootstrap.expiresAt,
        }, this.#now());
      },
      listenerFull: deviceFp => bound.relay.liveSessions().filter(session => session.deviceFp !== deviceFp).length >= SCREEN_DIRECT_RELAY_MAX_SESSIONS,
      attachConnection: (sessionId, deviceFp, connection) => {
        this.#pending.delete(connection);
        const set = this.#connections.get(sessionId) ?? new Set();
        for (const older of set) if (older !== connection) older.supersede();
        this.#connections.set(sessionId, new Set([connection]));
        this.#rememberDeviceSession(deviceFp, sessionId);
        this.#options.oracle.setPolling(true);
      },
      detachConnection: connection => {
        this.#pending.delete(connection);
        for (const [sessionId, set] of this.#connections) {
          if (set.delete(connection) && set.size === 0) this.#connections.delete(sessionId);
        }
      },
      sessionOpened: (sessionId, deviceFp) => {
        this.#sessionSources.set(sessionId, source);
        this.#noteSession(bound, sessionId, { kind: 'authorized' });
        try { this.#options.sessionOpened?.({ sessionId, deviceFp, name: this.#deviceName(deviceFp), at: this.#now() }); } catch { /* a notice must not break the session */ }
      },
      sessionContinued: (sessionId, deviceFp, mode) => {
        const previous = this.#sessionSources.get(sessionId);
        this.#sessionSources.set(sessionId, source);
        this.#noteSession(bound, sessionId, { kind: mode === 'rebind' ? 'rebound' : 'resumed' });
        // A routine reconnect on the same network stays quiet — and so does the first resume of a session kept across a restart
        // (its last address was never stored; the phone's token alone proves it is the same phone's session).
        if (mode === 'resume' && (previous === source || previous === RESTORED_SOURCE)) return;
        try {
          this.#options.sessionContinued?.({ sessionId, deviceFp, name: this.#deviceName(deviceFp), at: this.#now(), mode: mode === 'rebind' ? 'rebind' : 'resume-elsewhere' });
        } catch { /* a notice must not break the session */ }
      },
      ensureDefaultGrant: async deviceFp => {
        const ensure = this.#options.ensureDefaultGrant;
        if (!ensure) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(() => ensure({ hostId: bound.hostId, deviceFp })),
            new Promise(resolve => { timer = setTimeout(resolve, SCREEN_WORKROOM_DEFAULT_GRANT_WAIT_MS); }),
          ]);
        } catch {
          this.#options.log?.('[screen-workroom] default scope not written');
        } finally {
          if (timer) clearTimeout(timer);
        }
      },
      identityChanged: () => {
        this.#options.log?.('[screen-workroom] Screen identity changed; re-binding');
        for (const listener of [...this.#identityListeners]) {
          try { listener(); } catch { /* the supervisor's own round still re-binds */ }
        }
      },
    };
  }

  /** A claimed session's note event: starts its note state from the relay's record (a session already ended is never noted). */
  #noteSession(bound: Bound, sessionId: string, event: ScreenWorkroomNoteEvent): void {
    if (!this.#noted.has(sessionId)) {
      const record = bound.relay.session(sessionId);
      if (!record || record.ended) return;
      this.#noted.set(sessionId, { deviceFp: record.deviceFp, openedAt: record.authorizedAt, lastNoteAt: null, last: null });
    }
    this.#note(sessionId, event);
  }

  /** The note this event owes Screen, if any (`screenWorkroomNoteDue` — the one definition), handed to `note`. */
  #note(sessionId: string, event: ScreenWorkroomNoteEvent): void {
    const state = this.#noted.get(sessionId);
    if (!state) return;
    const now = this.#now();
    const kind = screenWorkroomNoteDue(event, state.lastNoteAt, now);
    if (event.kind === 'verdict') state.last = event.after;
    if (event.kind === 'ended') this.#noted.delete(sessionId);
    if (!kind) return;
    state.lastNoteAt = now;
    // A note is never written before its session opened (the clock went back): Screen's decoder refuses `at < openedAt`.
    const note: ScreenWorkroomNote = { kind, deviceFp: state.deviceFp, openedAt: state.openedAt, at: Math.max(now, state.openedAt) };
    try { this.#options.note?.({ sessionId, note }); } catch (error) { this.#log('note not handed over', error); }
  }

  #rememberDeviceSession(deviceFp: string, sessionId: string): void {
    const list = (this.#deviceSessions.get(deviceFp) ?? []).filter(id => id !== sessionId);
    list.push(sessionId);
    while (list.length > DEVICE_SESSION_MEMORY) list.shift();
    this.#deviceSessions.set(deviceFp, list);
  }

  #sessionEnded(sessionId: string, reason: ScreenDirectRelayEndReason): void {
    this.#note(sessionId, { kind: 'ended' });
    const set = this.#connections.get(sessionId);
    this.#connections.delete(sessionId);
    this.#sessionSources.delete(sessionId);
    for (const connection of set ?? []) connection.end(reason);
    if (this.#bound && this.#bound.relay.liveSessions().length === 0) this.#options.oracle.setPolling(false);
  }

  /**
   * Every verdict — each oracle poll while a session lives, and each supervisor round (src/screenWorkroomListener.ts
   * `ScreenWorkroomListener`) whether or not one does: end what the table ends, clean up revoked devices, forget rows the
   * oracle no longer lists. Unbound, only the clean-up runs, under the identity last bound (a revoke must not wait for a
   * session that may never come back — owner decision 7).
   */
  async apply(outcome: ScreenWorkroomOracleOutcome): Promise<void> {
    const bound = this.#bound;
    const identity = bound ?? this.#identity;
    if (!identity) return;
    const relay = bound?.relay ?? null;
    if (relay) {
      relay.sweep();
      for (const live of relay.liveSessions()) {
        const record = relay.session(live.sessionId);
        if (!record || record.ended) continue;
        const disposition = screenWorkroomDisposition(outcome, record);
        this.#note(record.sessionId, { kind: 'verdict', before: this.#noted.get(record.sessionId)?.last ?? null, after: disposition.kind });
        if (disposition.kind === 'end') relay.endSession(record.sessionId, screenWorkroomEndedReasonFor(disposition));
      }
    }
    if (outcome.kind === 'verdict') {
      let rows: string[] = [];
      try { rows = this.#options.grants.list(identity.hostId).map(row => row.deviceFp); } catch (error) { this.#log('grant rows unreadable', error); }
      for (const deviceFp of screenWorkroomRevokedDevices(outcome, [...this.#deviceSessions.keys(), ...rows])) {
        relay?.endDevice(deviceFp, 'not-registered');
        try { await this.#options.grants.forget(identity.hostId, deviceFp); } catch (error) { this.#log('grant forget failed', error); }
        for (const sessionId of this.#deviceSessions.get(deviceFp) ?? []) {
          try { await this.#options.closeStartedBy?.(`screen:${sessionId}`); } catch (error) { this.#log('terminal close failed', error); }
        }
        try { await this.#options.closeStartedBy?.(`device:${identity.hostId}:screen:${deviceFp}`); } catch (error) { this.#log('terminal close failed', error); }
        this.#deviceSessions.delete(deviceFp);
      }
      if (outcome.verdict.macFp === identity.macFp) {
        try { this.#options.peer?.retain(identity.macFp, outcome.verdict.devices.map(device => device.fp)); } catch (error) { this.#log('possession cleanup failed', error); }
        try { await this.#options.grants.retainOnly(identity.hostId, outcome.verdict.devices.map(device => device.fp)); } catch (error) { this.#log('grant cleanup failed', error); }
      }
    }
    if (relay && this.#bound?.relay === relay) this.#options.oracle.setPolling(relay.liveSessions().length > 0);
  }

  #log(what: string, error: unknown): void {
    this.#options.log?.(`[screen-workroom] ${what}: ${error instanceof Error ? error.name : 'error'}`);
  }

  /**
   * Before an execution (design: the cache is at most 5 s and checked per request): read the oracle — its cached verdict when
   * under `SCREEN_WORKROOM_ORACLE_CACHE_MS` old, else a new one — so the synchronous gates below decide on that read rather
   * than on a poll up to `SCREEN_WORKROOM_GATE_FRESH_MS` old. Reads keep the longer bound (no Screen CLI per terminal read).
   * Never throws: a failed read leaves the gates on what they have (a stale verdict past that bound is 'paused').
   */
  async freshen(): Promise<void> {
    try { await this.#options.oracle.outcome(); } catch { /* the gate decides on what it has */ }
  }

  /** The last oracle read, if fresh enough for a synchronous gate; otherwise a fresh read is started and null returned. */
  #freshOutcome(): ScreenWorkroomOracleOutcome | null {
    const outcome = this.#options.oracle.peek();
    const now = this.#now();
    if (outcome && now >= outcome.at && now - outcome.at <= SCREEN_WORKROOM_GATE_FRESH_MS) {
      if (now - outcome.at >= SCREEN_WORKROOM_ORACLE_CACHE_MS) void this.#options.oracle.outcome().catch(() => {});
      return outcome;
    }
    void this.#options.oracle.outcome().catch(() => {});
    return null;
  }

  #liveApproved(sessionId: string): { deviceFp: string; absoluteDeadline: number } | null {
    const bound = this.#bound;
    if (!bound) return null;
    const record = bound.relay.session(sessionId);
    if (!record || record.ended) return null;
    const approved = bound.agent.status().sessions.some(session => session.sessionId === sessionId && session.approvalState === 'approved');
    return approved ? { deviceFp: record.deviceFp, absoluteDeadline: record.absoluteDeadline } : null;
  }

  /** The gate for one `screen:<sessionId>` terminal owner: null when it is not a live approved session (or one to end). */
  gate(owner: string): ScreenWorkroomGate | null {
    if (!owner.startsWith('screen:')) return null;
    const sessionId = owner.slice('screen:'.length);
    const live = this.#liveApproved(sessionId);
    if (!live) return null;
    const outcome = this.#freshOutcome();
    if (!outcome) return 'paused';
    const record = this.#bound!.relay.session(sessionId)!;
    const gate = gateOf(screenWorkroomDisposition(outcome, record));
    return gate === 'end' ? null : gate;
  }

  /** The Mac-wide gate (pause and hold are facts about the Mac, not a device): what gateways without an owner check. */
  macGate(): ScreenWorkroomGate {
    const outcome = this.#freshOutcome();
    if (!outcome || outcome.kind !== 'verdict' || !this.#bound || outcome.verdict.macFp !== this.#bound.macFp) return 'paused';
    const verdict = outcome.verdict;
    if (!verdict.screenRunning || verdict.power !== 'on' || !verdict.pushReady) return 'paused';
    return verdict.held || !verdict.canControl ? 'read-only' : 'open';
  }

  /** `remoteTerminalBinding` for `screen:<sessionId>`: approved ∧ oracle passes (open or read-only) ∧ the device is enabled. */
  binding(owner: string): RemoteTerminalGrantBinding | null {
    const gate = this.gate(owner);
    if (!gate || gate === 'paused') return null;
    const live = this.#liveApproved(owner.slice('screen:'.length))!;
    return { hostId: this.#bound!.hostId, controllerId: `screen:${live.deviceFp}`, expiresAt: new Date(live.absoluteDeadline).toISOString() };
  }

  /** Execution (tester runs, automation): some live approved session of this device whose gate is open. Its deadline, or null. */
  deviceExecution(controllerId: string): string | null {
    const deviceFp = screenWorkroomDeviceOf(controllerId);
    const bound = this.#bound;
    if (!deviceFp || !bound) return null;
    for (const live of bound.relay.liveSessions()) {
      if (live.deviceFp !== deviceFp) continue;
      if (this.gate(`screen:${live.sessionId}`) === 'open') return new Date(live.absoluteDeadline).toISOString();
    }
    return null;
  }

  /** For the Mac's own dialog: live sessions with the verdict's device name. */
  sessions(): ScreenWorkroomSessionView[] {
    const bound = this.#bound;
    if (!bound) return [];
    const outcome = this.#options.oracle.peek();
    const names = new Map(outcome?.kind === 'verdict' ? outcome.verdict.devices.map(device => [device.fp, device.name] as const) : []);
    return bound.relay.liveSessions().map(live => ({
      sessionId: live.sessionId, deviceFp: live.deviceFp, name: names.get(live.deviceFp) ?? '',
      authorizedAt: live.authorizedAt, absoluteDeadline: live.absoluteDeadline, idleDeadline: live.idleDeadline,
      gate: this.gate(`screen:${live.sessionId}`) ?? 'paused',
    }));
  }

  /** 「끊기」 on the Mac: that session ends (`ended-at-mac`, 1008). */
  disconnect(sessionId: string): boolean {
    return this.#bound?.relay.endSession(sessionId, 'ended-at-mac') ?? false;
  }
}

// ── read-only requests (held / canControl:false) ────────────────────────────────────────────────────────────────

const READ_ONLY_TERMINAL = new Set(['list', 'read', 'activity', 'launch-choices']);
const READ_ONLY_WORKSPACE = new Set([
  'agents.list', 'attachments.status', 'automation.list', 'changes.list', 'changes.read', 'community.asks', 'community.projects',
  'community.read', 'community.status', 'duty.status', 'files.list', 'files.read', 'history.list', 'history.resume.status',
  'memory.status', 'records.read', 'said.list', 'said.read', 'stats.week', 'tester.read', 'tester.status', 'usage.limits', 'usage.limits.v2',
  'usage.weekly', 'usage.weekly.accounts', 'workroom.status', 'workroom.threads.catalog', 'workroom.threads.list', 'workroom.threads.read',
]);

/** Whether a terminal-gateway request only reads (allowed while the Mac holds input). Anything unknown is not a read. */
export function screenWorkroomReadOnlyRequest(request: unknown): boolean {
  if (!request || typeof request !== 'object') return false;
  const value = request as { operation?: unknown; workspace?: { action?: unknown; botChat?:unknown }; accountAction?: unknown };
  if(value.operation==='workspace'&&value.workspace?.action===MOBILE_BOT_CHAT_ACTION){
    try{return normalizeMobileBotChatRequest(value.workspace.botChat).kind!=='send';}catch{return false;}
  }
  if (value.operation === 'workspace') return typeof value.workspace?.action === 'string' && READ_ONLY_WORKSPACE.has(value.workspace.action);
  if (value.operation === 'accounts') return value.accountAction === 'list';
  return typeof value.operation === 'string' && READ_ONLY_TERMINAL.has(value.operation);
}

/**
 * Every function of a gateway object (or the gateway function itself), behind a check made at each call. Used for the screen
 * agent's project, task and conversation gateways: they carry no owner, and pause and hold are Mac-wide facts.
 */
export function guardScreenWorkroomGateway<T>(gateway: T, check: () => void): T {
  if (typeof gateway === 'function') {
    return ((...args: unknown[]) => { check(); return (gateway as (...inner: unknown[]) => unknown)(...args); }) as T;
  }
  if (!gateway || typeof gateway !== 'object') return gateway;
  // A Proxy, so a class instance keeps its prototype methods and private fields (`this` stays the original object).
  return new Proxy(gateway as object, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      return typeof value === 'function'
        ? (...args: unknown[]) => { check(); return (value as (...inner: unknown[]) => unknown).apply(target, args); }
        : value;
    },
  }) as T;
}

// ── the Screen mailbox (design §4.1-6, contract (f)) ──────────────────────────────────────────────────────────────

const NOTE_NAME = /^\d{13}-workroom-(?:opened|closed)-[0-9a-f]{8}\.json$/;
/** Unread notes kept at most (Screen counts at most 32 sessions and reads 16 notes a round); beyond it the oldest go first. */
export const SCREEN_WORKROOM_NOTE_OUTBOX_LIMIT = 32;

export interface ScreenWorkroomNoteMailboxDeps {
  /** The durable writer (src/weeklyUsagePushHost.ts `durableWrite`: temporary file, fsync, rename). */
  write(directory: string, name: string, text: string): void;
  /** Refuses a folder that is not this user's own private directory. */
  ownedDirectory(path: string): void;
  random?: () => string;
}

/**
 * The notes about a Screen-registered session in the Workroom notice outbox AgentsToZ Screen reads (`…/workroom-push/push-outbox`,
 * beside the Workroom notices): exactly `serializeScreenWorkroomNote` under `screenWorkroomNoteFileName`. At most one unread note
 * per session — the session's previous note, when Screen has not taken it yet, is removed before its next is written — and a
 * session is forgotten once its `workroom-closed` is written. An older Screen removes a file it cannot read, so it is harmless.
 */
export class ScreenWorkroomNoteMailbox {
  readonly #outbox: string;
  readonly #deps: ScreenWorkroomNoteMailboxDeps;
  /** sessionId → the name of its last note written (until its close). Memory only. */
  readonly #unread = new Map<string, string>();

  constructor(outbox: string, deps: ScreenWorkroomNoteMailboxDeps) {
    this.#outbox = outbox;
    this.#deps = deps;
  }

  write(sessionId: string, note: ScreenWorkroomNote): void {
    const text = serializeScreenWorkroomNote(note);
    const name = screenWorkroomNoteFileName(note, this.#deps.random?.() ?? randomBytes(4).toString('hex'));
    const outbox = this.#outbox;
    const parent = join(outbox, '..');
    if (!existsSync(parent)) mkdirSync(parent, { mode: 0o700 });
    this.#deps.ownedDirectory(parent);
    if (!existsSync(outbox)) mkdirSync(outbox, { mode: 0o700 });
    this.#deps.ownedDirectory(outbox);
    const previous = this.#unread.get(sessionId);
    if (note.kind === 'workroom-closed') this.#unread.delete(sessionId);
    if (previous) { try { unlinkSync(join(outbox, previous)); } catch { /* Screen took it meanwhile */ } }
    const waiting = readdirSync(outbox).filter(file => NOTE_NAME.test(file)).sort();
    while (waiting.length >= SCREEN_WORKROOM_NOTE_OUTBOX_LIMIT) { try { unlinkSync(join(outbox, waiting.shift()!)); } catch { /* taken meanwhile */ } }
    this.#deps.write(outbox, name, text);
    if (note.kind === 'workroom-opened') this.#unread.set(sessionId, name);
  }
}

// ── Bonjour (dns-sd) ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `dns-sd -R` under a shell that kills it when the sidecar's stdin pipe closes (the sidecar died) and writes its pid to a
 * pidfile, so a later start can clear an advertisement a hard kill left behind.
 */
export function screenWorkroomBonjourCommand(input: { macFp: string; port: number; addresses: string[]; pidfile: string }): string[] {
  const txt = formatScreenWorkroomBonjourTxt({ addresses: input.addresses, port: input.port });
  const script = 'pidfile="$1"; shift; /usr/bin/dns-sd -R "$@" >/dev/null 2>&1 & child=$!; printf "%s\\n" "$child" > "$pidfile"; '
    + 'cat >/dev/null; kill "$child" 2>/dev/null; rm -f "$pidfile"';
  return ['/bin/sh', '-c', script, 'screen-workroom-bonjour', input.pidfile,
    screenWorkroomBonjourInstanceName(input.macFp), SCREEN_WORKROOM_BONJOUR_SERVICE_TYPE, SCREEN_WORKROOM_BONJOUR_DOMAIN,
    String(input.port), `v=${txt.v}`, `a=${txt.a}`, `p=${txt.p}`];
}

export interface ScreenWorkroomBonjourDeps {
  spawn?(argv: string[]): Pick<ChildProcess, 'pid' | 'kill'> & { stdin: { end(): void } | null };
  /** Is this pid a running `dns-sd`? (A pid in a stale pidfile may belong to something else by now.) */
  isDnsSd?(pid: number): boolean;
  kill?(pid: number): void;
}

function defaultIsDnsSd(pid: number): boolean {
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 2_000 });
  return result.status === 0 && /(?:^|\/)dns-sd\s*$/.test(result.stdout.trim());
}

export class ScreenWorkroomBonjour {
  #child: (Pick<ChildProcess, 'pid' | 'kill'> & { stdin: { end(): void } | null }) | null = null;
  #key = '';
  constructor(private readonly pidfile: string, private readonly deps: ScreenWorkroomBonjourDeps = {}) {}

  /** A leftover advertiser from a sidecar that was killed hard. */
  clearStale(): void {
    let text: string;
    try { text = readFileSync(this.pidfile, 'utf8'); } catch { return; }
    const pid = /^([1-9][0-9]{0,9})\n?$/.exec(text)?.[1];
    if (pid && (this.deps.isDnsSd ?? defaultIsDnsSd)(Number(pid))) {
      try { (this.deps.kill ?? (target => process.kill(target, 'SIGTERM')))(Number(pid)); } catch { /* gone */ }
    }
    try { unlinkSync(this.pidfile); } catch { /* gone */ }
  }

  advertise(input: { macFp: string; port: number; addresses: string[] }): void {
    const key = `${input.macFp}|${input.port}|${input.addresses.join(',')}`;
    if (this.#child && key === this.#key) return;
    this.stop();
    this.clearStale();
    const argv = screenWorkroomBonjourCommand({ ...input, pidfile: this.pidfile });
    this.#child = (this.deps.spawn ?? (command => nodeSpawn(command[0]!, command.slice(1), { stdio: ['pipe', 'ignore', 'ignore'] })))(argv);
    this.#key = key;
  }

  stop(): void {
    const child = this.#child;
    this.#child = null;
    this.#key = '';
    if (!child) return;
    try { child.stdin?.end(); } catch { /* closed */ }
  }
}

// ── the sockets ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface SocketData { origin: string; source: string; connection: ScreenWorkroomConnection | null }

export interface ScreenWorkroomListenerOptions {
  host: ScreenWorkroomHost;
  oracle: Pick<ScreenWorkroomOracle, 'outcome'>;
  bonjour?: ScreenWorkroomBonjour;
  addresses?: () => string[];
  log?(message: string): void;
}

/**
 * The WebSocket servers (one per private address, one port) and the advertisement. `refresh()` is the supervisor: it hands
 * every verdict it reads to `host.apply` (revoke clean-up must not wait for a live session's poll), then runs the listener
 * only while the Screen capability exists and at least one phone row is switched on — or while a session still lives (it is
 * ended by the oracle table, not by the listener going away). Independent of the LAN QR switch.
 */
export class ScreenWorkroomListener {
  readonly #options: ScreenWorkroomListenerOptions;
  #servers: Array<Server<SocketData>> = [];
  #port: number | null = null;
  #addresses: string[] = [];
  #refreshing: Promise<boolean> | null = null;

  constructor(options: ScreenWorkroomListenerOptions) {
    this.#options = options;
    // Screen signed as another identity (reinstalled, or its key replaced): read a fresh verdict and re-bind now. Waiting for
    // the next round (up to SCREEN_WORKROOM_SUPERVISOR_MS) would leave every phone refused `busy` meanwhile.
    options.host.onIdentityChanged(() => {
      void this.refresh({ fresh: true }).catch(error => this.#options.log?.(`[screen-workroom] re-bind: ${error instanceof Error ? error.name : 'error'}`));
    });
  }

  status(): { running: boolean; port: number | null; addresses: string[] } {
    return { running: this.#servers.length > 0, port: this.#port, addresses: [...this.#addresses] };
  }

  /** One round at a time. `fresh` skips the oracle's short cache; asked during a round, it runs once that round ends. */
  refresh(options: { fresh?: boolean } = {}): Promise<boolean> {
    if (this.#refreshing && options.fresh) {
      const after = () => this.refresh(options);
      return this.#refreshing.then(after, after);
    }
    this.#refreshing ??= this.#refresh(options.fresh === true).finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async #refresh(fresh: boolean): Promise<boolean> {
    const outcome = await this.#options.oracle.outcome(fresh ? { fresh: true } : undefined);
    // Every verdict read here is applied before the listener stops or binds: the oracle polls only while a session lives,
    // so a device revoked after its session ended is cleaned up by this round (owner decision 7; review finding).
    await this.#options.host.apply(outcome);
    const enabled = outcome.kind === 'verdict' && outcome.verdict.devices.some(device => device.workroom);
    const live = this.#options.host.sessions().length > 0;
    if (!enabled && !live) {
      await this.stop();
      return false;
    }
    if (outcome.kind === 'verdict') await this.#options.host.bind(outcome.verdict.macFp, outcome);
    const bound = this.#options.host.bound;
    if (!bound) return false;
    const addresses = (this.#options.addresses ?? screenWorkroomBindAddresses)();
    if (addresses.join() !== this.#addresses.join()) this.#serve(addresses);
    if (this.#port && this.#addresses.length) this.#options.bonjour?.advertise({ macFp: bound.macFp, port: this.#port, addresses: this.#addresses });
    else this.#options.bonjour?.stop();
    return this.#servers.length > 0;
  }

  #serve(addresses: string[]): void {
    this.#closeServers();
    let port = 0;
    for (const address of addresses) {
      try {
        const server = Bun.serve<SocketData>({
          hostname: address, port,
          fetch: (request, server) => {
            const decision = screenWorkroomUpgradeDecision(request);
            if (!decision.ok) return new Response(null, { status: decision.status });
            const source = server.requestIP(request)?.address ?? '';
            const origin = `ws://${address}:${server.port}`;
            return server.upgrade(request, { data: { origin, source, connection: null } }) ? undefined : new Response(null, { status: 400 });
          },
          websocket: {
            maxPayloadLength: SCREEN_WORKROOM_DIRECT_LIMITS.maxPlaintextBytes + 8 + 16 + 64,
            open: socket => {
              const connection = this.#options.host.connect({
                sendText: text => { socket.sendText(text); },
                sendBinary: bytes => { socket.sendBinary(bytes); },
                close: code => { socket.close(code); },
              }, { origin: socket.data.origin, source: socket.data.source });
              if (!connection) { socket.close(SCREEN_WORKROOM_DIRECT_CLOSE.ended); return; }
              socket.data.connection = connection;
            },
            message: (socket, raw) => { socket.data.connection?.receive(typeof raw === 'string' ? raw : new Uint8Array(raw)); },
            close: socket => { socket.data.connection?.peerClosed(); },
          },
        });
        port = server.port ?? 0;
        this.#servers.push(server);
        this.#addresses.push(address);
      } catch (error) {
        this.#options.log?.(`[screen-workroom] listener not started on one address: ${error instanceof Error ? error.name : 'error'}`);
      }
    }
    this.#port = this.#servers.length ? port : null;
  }

  #closeServers(): void {
    for (const server of this.#servers) { try { server.stop(true); } catch { /* stopped */ } }
    this.#servers = [];
    this.#addresses = [];
    this.#port = null;
  }

  async stop(): Promise<void> {
    this.#options.bonjour?.stop();
    this.#closeServers();
    await this.#options.host.unbind(SCREEN_WORKROOM_DIRECT_CLOSE.restart);
  }
}
