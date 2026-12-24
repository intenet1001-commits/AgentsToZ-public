/**
 * The Screen-registered Workroom from the bundled portal's side (design §4.5, C8): the relay controller, unchanged, over a
 * transport that the iPhone app carries instead of Supabase. The page talks to the native `agentstozScreenWorkroom` bridge
 * (bundled origin only, contract (b) in screenWorkroomDirectContracts.ts); the native connector holds the Face ID key, the
 * channel to the Mac and the resume token. The page holds the controller key and the end-to-end envelope keys. Neither side
 * holds the other's secrets.
 *
 * Failures keep the relay RPC client's shapes (I6): `RemoteControlRelayRpcError` with
 * - `RELAY_CONNECTION_FAILED` — the native side says it was not sent (safe to send again),
 * - `RELAY_REQUEST_FAILED` — the outcome is unknown (the bridge call itself failed, or native says so): never resent,
 * - `RELAY_RESPONSE_INVALID` — an answer that does not parse,
 * - any other `REMOTE_CONTROL_*`/`RELAY_*` code as native or the Mac sent it.
 */
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  buildRemoteControlRelayPairingUrl,
  type RemoteControlRelayEnvelope,
} from './remoteControlRelayContract';
import type { RemoteControlRelayControllerTransport } from './remoteControlRelayController';
import {
  RemoteControlRelayRpcError,
  type RemoteControlRelayClaimResult,
  type RemoteControlRelayControllerSessionStatus,
} from './remoteControlRelayRpcClient';
import {
  SCREEN_WORKROOM_BRIDGE_ERROR_CODES,
  SCREEN_WORKROOM_BRIDGE_FAILURE,
  SCREEN_WORKROOM_BRIDGE_FLAG,
  SCREEN_WORKROOM_BRIDGE_NAME,
  parseScreenWorkroomBridgeReply,
  parseScreenWorkroomBridgeRequest,
  screenWorkroomBridgeUnsent,
  type ScreenWorkroomBridgeReplies,
  type ScreenWorkroomBridgeRequest,
} from './screenWorkroomDirectContracts';
import {
  parseScreenWorkroomRpcResult,
  type ScreenWorkroomMode,
  type ScreenWorkroomPairing,
  type ScreenWorkroomPolicy,
  type ScreenWorkroomRpcMethod,
} from './screenWorkroomDirectProtocol';

/**
 * The relay controller parses a pairing URL; a Screen-registered pairing has no page to open, so it is filed under this
 * reserved name (RFC 2606 `.invalid`). It lives only inside the controller and its sealed snapshot — never shown, never opened.
 */
export const SCREEN_DIRECT_PAIRING_CONTROLLER_URL = 'https://screen-direct.agentstoz.invalid/remote/' as const;

export function screenDirectPairingUrl(pairing: ScreenWorkroomPairing): string {
  return buildRemoteControlRelayPairingUrl(SCREEN_DIRECT_PAIRING_CONTROLLER_URL, {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
    hostId: pairing.hostId,
    pairingId: pairing.pairingId,
    pairingSecret: pairing.pairingSecret,
    hostPublicKey: pairing.hostPublicKey,
    expiresAt: pairing.expiresAt,
  });
}

/**
 * The iPhone app's 「워크룸」 button on a Mac row (「Mac 화면」) asks the bundled page to open that Mac's Workroom with this
 * window event, `detail` = the Mac fingerprint (64 lowercase hex). The app sends it only after the page asked for its list,
 * and only on the bundled origin; the page still opens only a Mac that list named.
 */
export const SCREEN_WORKROOM_OPEN_EVENT = 'agentstoz-open-screen-workroom' as const;

/** `WKScriptMessageHandlerWithReply`: the promise settles with the native reply. */
export interface ScreenWorkroomBridgePort {
  postMessage(message: unknown): Promise<unknown>;
}

type BridgeWindow = {
  [SCREEN_WORKROOM_BRIDGE_FLAG]?: unknown;
  webkit?: { messageHandlers?: Record<string, { postMessage?: unknown } | undefined> };
};

/** The bridge, only where the app installed both its handler and the document-start flag (an older app has neither). */
export function screenWorkroomBridgePort(win: BridgeWindow | undefined = typeof window === 'undefined' ? undefined : window as unknown as BridgeWindow): ScreenWorkroomBridgePort | null {
  if (!win || win[SCREEN_WORKROOM_BRIDGE_FLAG] !== true) return null;
  const handler = win.webkit?.messageHandlers?.[SCREEN_WORKROOM_BRIDGE_NAME];
  return handler && typeof handler.postMessage === 'function' ? handler as ScreenWorkroomBridgePort : null;
}

export type ScreenWorkroomMacRow = Extract<ScreenWorkroomBridgeReplies['list'], { ok: true }>['macs'][number];
export type ScreenWorkroomOpenReply = ScreenWorkroomBridgeReplies['open'];

/**
 * A failure that came over the Screen-registered bridge. The same shape as the relay RPC client's (I6); the class only lets
 * the page word it for this connection (`screenWorkroomSessionNotice` in remoteControlScreenText.ts): a paused session and a
 * Mac out of reach on the same Wi‑Fi are not the relay's 「Mac과 인터넷 상태」.
 */
export class ScreenWorkroomBridgeError extends RemoteControlRelayRpcError {
  /** Read by `screenWorkroomBridgeUnsent` (the controller does not import this transport). */
  readonly [SCREEN_WORKROOM_BRIDGE_FAILURE] = true;
}

function failure(code: string, detail?: unknown): RemoteControlRelayRpcError {
  return new ScreenWorkroomBridgeError(code, undefined, detail);
}

/**
 * The hosts the 1 s poll may refresh. A Screen-registered Mac answers without the member sign-in (the iPhone app's own
 * connection); a relay Mac's controller stays in the manager across a sign-out, a membership denial or a re-check, and its
 * reads go to Supabase — so outside 'signed-in' only the Screen-registered ones are polled (no background relay reads).
 */
export function screenDirectPollTargets(due: readonly string[], signedIn: boolean, screenDirectHostIds: ReadonlySet<string>): string[] {
  return signedIn ? [...due] : due.filter(hostId => screenDirectHostIds.has(hostId));
}

/**
 * The one-use QR bootstraps sealed across the OAuth redirect. A Screen-registered pairing is never one: restored after the
 * round trip it would be claimed against the Supabase relay as an ordinary pairing.
 */
export function relayBootstrapsToSeal(sources: ReadonlyArray<{ pairingUrl?: string; screenDirect?: unknown }>): string[] {
  return sources.flatMap(source => source.pairingUrl && !source.screenDirect ? [source.pairingUrl] : []);
}

/** One typed call per bridge op. Every request is parsed before it is posted; every reply is parsed strictly (unknown keys refused). */
export class ScreenWorkroomBridge {
  readonly #port: ScreenWorkroomBridgePort;

  constructor(port: ScreenWorkroomBridgePort) {
    this.#port = port;
  }

  async #post<Op extends ScreenWorkroomBridgeRequest['op']>(op: Op, request: unknown): Promise<ScreenWorkroomBridgeReplies[Op]> {
    let parsed: ScreenWorkroomBridgeRequest;
    try {
      parsed = parseScreenWorkroomBridgeRequest(request);
    } catch (error) {
      throw failure(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid, error);
    }
    let reply: unknown;
    try {
      reply = await this.#port.postMessage(parsed);
    } catch (error) {
      // The message may have reached native before the bridge failed: the outcome is unknown.
      throw failure(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.outcomeUnknown, error);
    }
    try {
      return parseScreenWorkroomBridgeReply(op, reply);
    } catch (error) {
      throw failure('RELAY_RESPONSE_INVALID', error);
    }
  }

  async list(): Promise<ScreenWorkroomMacRow[]> {
    const reply = await this.#post('list', { v: 1, op: 'list' });
    if (!reply.ok) throw failure(reply.error.code);
    return reply.macs;
  }

  /** May raise Face ID on the native side; call it only from a person's tap. A refusal is returned as data. */
  open(input: { macFp: string; controllerKey: string; mode: ScreenWorkroomMode; sessionId: string | null }): Promise<ScreenWorkroomOpenReply> {
    return this.#post('open', { v: 1, op: 'open', macFp: input.macFp, controllerKey: input.controllerKey, mode: input.mode, sessionId: input.sessionId });
  }

  /**
   * Cross-device approval (2026-12-17). No Face ID: asks the Mac whether this phone can open on another device's approval.
   * An older app does not know the op (it answers BRIDGE_INVALID): that reads as 「not supported」, never as an error.
   */
  async peerStatus(macFp: string): Promise<{ supported: boolean; enrolled: boolean; approvers: boolean }> {
    try {
      const reply = await this.#post('peer-status', { v: 1, op: 'peer-status', macFp });
      if (!reply.ok) return { supported: false, enrolled: false, approvers: false };
      return { supported: reply.supported, enrolled: reply.enrolled, approvers: reply.approvers };
    } catch {
      return { supported: false, enrolled: false, approvers: false };
    }
  }

  /** The one local Face ID that binds this phone's possession key (a person's tap only). A refusal is returned as data. */
  peerEnroll(macFp: string): Promise<ScreenWorkroomBridgeReplies['peer-enroll']> {
    return this.#post('peer-enroll', { v: 1, op: 'peer-enroll', macFp });
  }

  /** `open` on a designated device's approval: waits up to the 90 s window (a person's tap only). Same reply as `open`. */
  openPeer(input: { macFp: string; controllerKey: string; mode: ScreenWorkroomMode; sessionId: string | null }): Promise<ScreenWorkroomOpenReply> {
    return this.#post('open-peer', { v: 1, op: 'open-peer', macFp: input.macFp, controllerKey: input.controllerKey, mode: input.mode, sessionId: input.sessionId });
  }

  /** Give up the waiting `open-peer` for this Mac (its reply then comes back `peer-cancelled`). */
  async peerCancel(macFp: string): Promise<void> {
    try { await this.#post('peer-cancel', { v: 1, op: 'peer-cancel', macFp }); } catch { /* the window still ends at 90 s */ }
  }

  async rpc(connectionId: string, id: number, method: ScreenWorkroomRpcMethod, params: unknown): Promise<unknown> {
    const reply = await this.#post('rpc', { v: 1, op: 'rpc', connectionId, id, method, params });
    if (!reply.ok) throw failure(reply.error.code);
    try {
      return parseScreenWorkroomRpcResult(method, reply.result);
    } catch (error) {
      throw failure('RELAY_RESPONSE_INVALID', error);
    }
  }

  async close(connectionId: string): Promise<void> {
    const reply = await this.#post('close', { v: 1, op: 'close', connectionId });
    if (!reply.ok) throw failure(reply.error.code);
  }
}

/** What the page must show itself, because no retry fixes it: Face ID is due, the Mac restarted, or the Mac ended the session. */
export type ScreenDirectAttention = 'reauth' | 'restarted' | 'ended';

const CONNECTION_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** How far past the Mac's own limit this page waits before it calls a session surely over (clocks, the Mac's own timing). */
export const SCREEN_DIRECT_EXPIRY_MARGIN_MS = 2 * 60_000;

/**
 * Whether the Mac has surely ended this session by its own limits (2026-12-12), from what this page alone knows: the Mac moves
 * the idle deadline only on this phone's RPCs, and every one of them goes through this transport. `lastCallAt` is when the last
 * call that may have reached the Mac ended (answered, or failed with an unknown outcome — not one the bridge refused before
 * sending, `screenDirectCallNeverLeft`), or when a call still in flight started; the Mac touches the session within that call,
 * so this is never earlier than the Mac's last activity by more than the bridge's RPC timeout, well inside the margin. `absoluteBound` is when this page
 * received the Mac's remaining absolute time plus that time — never earlier than the Mac's deadline. Past either by the
 * margin, a rebind can only be refused: the page opens a new session instead, with the one Face ID. When unsure: null (the
 * rebind is tried, as before). A wrong 「over」 costs only a new session — the Mac ends the device's older one as `replaced`.
 */
export function screenDirectSessionSurelyOver(input: { lastCallAt: number; idleMs: number | null; absoluteBound: number | null; now: number }): 'idle-expired' | 'absolute-expired' | null {
  if (!Number.isFinite(input.now) || !Number.isFinite(input.lastCallAt)) return null;
  if (input.absoluteBound !== null && input.now >= input.absoluteBound + SCREEN_DIRECT_EXPIRY_MARGIN_MS) return 'absolute-expired';
  if (input.idleMs !== null && input.now - input.lastCallAt >= input.idleMs + SCREEN_DIRECT_EXPIRY_MARGIN_MS) return 'idle-expired';
  return null;
}

/**
 * The bridge refused before anything reached the Mac (2026-12-12): Face ID is due (`reauth` — native refuses before it
 * dials or writes), there was no channel (`not-sent` — nothing written), or the request was invalid (`invalid` — refused
 * before the socket). Such a call does not move the Mac's idle deadline, so it must not move `lastCallAt` either: the 1 s
 * poll keeps calling a locked session, and counting its refusals would hide an idle-expired session behind a rebind that
 * can only fail (a second Face ID). `outcome-unknown` and every other failure may have reached the Mac and still count.
 */
export function screenDirectCallNeverLeft(error: unknown): boolean {
  if (screenWorkroomBridgeUnsent(error)) return true;
  if (!error || typeof error !== 'object') return false;
  return (error as { code?: unknown }).code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid
    && (error as { [SCREEN_WORKROOM_BRIDGE_FAILURE]?: unknown })[SCREEN_WORKROOM_BRIDGE_FAILURE] === true;
}

function attentionFor(error: unknown): ScreenDirectAttention | null {
  const code = error instanceof RemoteControlRelayRpcError ? error.code : '';
  if (code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) return 'reauth';
  if (code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.sessionUnknown) return 'restarted';
  if (code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.sessionEnded) return 'ended';
  return null;
}

export class RemoteControlScreenDirectTransport implements RemoteControlRelayControllerTransport {
  readonly #bridge: ScreenWorkroomBridge;
  readonly #onAttention: ((kind: ScreenDirectAttention) => void) | undefined;
  readonly #now: () => number;
  #connectionId: string;
  #nextId = 1;
  /** When this page last handed the Mac anything for this session (memory only; see `screenDirectSessionSurelyOver`). */
  #lastCallAt: number;
  /** Calls not yet answered, by id → when each started: any of them may reach the Mac, so each counts until it is answered. */
  readonly #inFlight = new Map<number, number>();
  #idleMs: number | null;
  #absoluteBound: number | null;

  constructor(options: {
    bridge: ScreenWorkroomBridge; connectionId: string; onAttention?: (kind: ScreenDirectAttention) => void;
    /** The `open` reply's policy (idle limit and remaining absolute time); without it the page never calls the session over. */
    policy?: Pick<ScreenWorkroomPolicy, 'idleMs' | 'absoluteMs'>;
    now?: () => number;
  }) {
    if (!CONNECTION_ID_RE.test(options.connectionId)) throw failure(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid);
    this.#bridge = options.bridge;
    this.#connectionId = options.connectionId;
    this.#onAttention = options.onAttention;
    this.#now = options.now ?? (() => Date.now());
    this.#lastCallAt = this.#now();
    this.#idleMs = options.policy?.idleMs ?? null;
    this.#absoluteBound = options.policy ? this.#lastCallAt + options.policy.absoluteMs : null;
  }

  get connectionId(): string {
    return this.#connectionId;
  }

  /** After a Face ID rebind the same session continues on a new native connection; the controller keeps its keys and sequences. */
  rebind(connectionId: string, policy?: Pick<ScreenWorkroomPolicy, 'idleMs' | 'absoluteMs'>): void {
    if (!CONNECTION_ID_RE.test(connectionId)) throw failure(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid);
    this.#connectionId = connectionId;
    const now = this.#now();
    this.#lastCallAt = Math.max(this.#lastCallAt, now);
    if (policy) {
      this.#idleMs = policy.idleMs;
      const bound = now + policy.absoluteMs;
      this.#absoluteBound = this.#absoluteBound === null ? bound : Math.min(this.#absoluteBound, bound);
    }
  }

  /** The session has surely passed the Mac's idle or absolute limit (`screenDirectSessionSurelyOver`), or null. */
  sessionSurelyOver(now: number = this.#now()): 'idle-expired' | 'absolute-expired' | null {
    const lastCallAt = Math.max(this.#lastCallAt, ...this.#inFlight.values());
    return screenDirectSessionSurelyOver({ lastCallAt, idleMs: this.#idleMs, absoluteBound: this.#absoluteBound, now });
  }

  async #call<T>(method: ScreenWorkroomRpcMethod, params: unknown): Promise<T> {
    const id = this.#nextId;
    this.#nextId += 1;
    // In flight it counts from its start; once over it counts from its end, and only if the Mac may have seen it.
    this.#inFlight.set(id, this.#now());
    try {
      const result = await this.#bridge.rpc(this.#connectionId, id, method, params) as T;
      this.#lastCallAt = Math.max(this.#lastCallAt, this.#now());
      return result;
    } catch (error) {
      if (!screenDirectCallNeverLeft(error)) this.#lastCallAt = Math.max(this.#lastCallAt, this.#now());
      const attention = attentionFor(error);
      if (attention) this.#onAttention?.(attention);
      throw error;
    } finally {
      this.#inFlight.delete(id);
    }
  }

  claimPairing(input: { pairingId: string; pairingSecret: string; controllerName: string; controllerPublicKey: string }): Promise<RemoteControlRelayClaimResult> {
    return this.#call('claim', {
      pairingId: input.pairingId, pairingSecret: input.pairingSecret,
      controllerName: input.controllerName, controllerPublicKey: input.controllerPublicKey,
    });
  }

  status(hostId: string, sessionId: string): Promise<RemoteControlRelayControllerSessionStatus> {
    return this.#call('status', { hostId, sessionId });
  }

  async sendEnvelope(hostId: string, sessionId: string, envelope: RemoteControlRelayEnvelope): Promise<void> {
    await this.#call('send', { hostId, sessionId, envelope });
  }

  receiveEnvelopes(hostId: string, sessionId: string, afterRelaySequence: string): Promise<Array<{ relaySequence: string; envelope: RemoteControlRelayEnvelope }>> {
    return this.#call('receive', { hostId, sessionId, afterRelaySequence });
  }

  async acknowledge(hostId: string, sessionId: string, throughRelaySequence: string): Promise<void> {
    await this.#call('ack', { hostId, sessionId, throughRelaySequence });
  }

  async revoke(hostId: string, sessionId: string): Promise<void> {
    await this.#call('revoke', { hostId, sessionId });
  }
}
