/**
 * Contracts between the streams that build the Screen-registered Workroom (docs/claude/screen-workroom.md, 「계약」).
 * Each section is the exact shape one side produces and the other parses; the code that produces it lives with its stream.
 *
 * (a) Screen CLI JSON — `--workroom-verdict` and `--workroom-host-statement` (Swift Screen stream produces, `screenWorkroomOracle` parses)
 * (b) the bundled-portal bridge `agentstozScreenWorkroom` (portal transport ↔ native `ScreenWorkroomConnector`)
 * (c) the `RemoteControlInternetAgent` option additions, the listener's session binding and record, one connection's steps,
 *     and the rebind/resume checks
 * (d) the oracle: verdict → per-session disposition, revoked-device cleanup and the precheck answer (each order defined once)
 * (e) Bonjour `_atzworkroom._tcp`
 * (f) the Screen mailbox notes about a session (the sidecar writes, `ScreenWorkroomNote` in the Screen app reads)
 *
 * Every parser rejects unknown keys. Browser-safe (the portal imports (b)).
 */
import {
  SCREEN_WORKROOM_DIRECT_LIMITS,
  SCREEN_WORKROOM_REFUSAL_REASONS,
  ScreenWorkroomDirectError,
  parseScreenWorkroomPairing,
  parseScreenWorkroomPolicy,
  parseScreenWorkroomOrigin,
  parseScreenWorkroomRpcRequest,
  screenWorkroomConstantTimeEqual,
  screenWorkroomHostKeyHash,
  screenWorkroomHostStatementBytesFromHash,
  type ScreenWorkroomEndedReason,
  type ScreenWorkroomMode,
  type ScreenWorkroomPairing,
  type ScreenWorkroomPolicy,
  type ScreenWorkroomPrecheckRefusal,
  type ScreenWorkroomRpcRequest,
  type ScreenWorkroomStatementFields,
} from './screenWorkroomDirectProtocol';
import { decodeRemoteControlRelayBase64Url } from './remoteControlRelayContract';

type JsonObject = Record<string, unknown>;

function fail(): never {
  throw new ScreenWorkroomDirectError('MALFORMED');
}

function object(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail();
  return value as JsonObject;
}

function exact(value: unknown, keys: readonly string[]): JsonObject {
  const raw = object(value);
  const actual = Object.keys(raw);
  if (actual.length !== keys.length || !keys.every(key => Object.prototype.hasOwnProperty.call(raw, key))) fail();
  return raw;
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') fail();
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) fail();
  return value as T;
}

function fingerprint(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) fail();
  return value;
}

function base64(value: unknown, length: number): string {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3)) fail();
  try {
    if (decodeRemoteControlRelayBase64Url(value).length !== length) fail();
  } catch {
    fail();
  }
  return value;
}

function jsonText(text: unknown, maxBytes: number): unknown {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > maxBytes) fail();
  try {
    return JSON.parse(text.trim());
  } catch {
    fail();
  }
}

function displayName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) fail();
  return value;
}

// ── (a) Screen CLI ───────────────────────────────────────────────────────────────────────────────────────────────

export const SCREEN_WORKROOM_CLI_VERDICT_FLAG = '--workroom-verdict' as const;
export const SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG = '--workroom-host-statement' as const;
/** Info.plist key the build script writes as `<integer>1</integer>`; `plutil -extract … raw` prints `1`. */
export const SCREEN_WORKROOM_CLI_CAPABILITY_KEY = 'AgentsToZWorkroomDirect' as const;
export const SCREEN_WORKROOM_CLI_CAPABILITY_VALUE = '1' as const;
/** Each CLI run, as `--workroom-viewer-fingerprint` (src/workroomViewerScreenIdentity.ts). */
export const SCREEN_WORKROOM_CLI_TIMEOUT_MS = 1_500;
export const SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES = 64 * 1024;
/** `--workroom-host-statement` exits 0 with a signature, 3 with `{v:1, refused}`; anything else is a failure. */
export const SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE = 3;
export const SCREEN_WORKROOM_CLI_MAX_DEVICES = 64;
export const SCREEN_WORKROOM_SCREEN_POWER = Object.freeze(['on', 'waiting', 'starting', 'off'] as const);
export type ScreenWorkroomScreenPower = typeof SCREEN_WORKROOM_SCREEN_POWER[number];

/** What the CLI writes for a phone whose registered name (or alias) fails Screen's rule for a shown name. */
export const SCREEN_WORKROOM_UNNAMED_DEVICE = '등록된 기기' as const;
export const SCREEN_WORKROOM_DEVICE_NAME_MAX_BYTES = 64;
export const SCREEN_WORKROOM_DEVICE_NAME_MAX_CHARACTERS = 32;

const NAME_REFUSED = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\ufffc\ufffd]|(?! )\p{Zs}/u;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/**
 * A verdict row's `name`, held to Screen's rule for a name it shows (`RegistrationInvite.isShowableName`): NFC, at most 64 UTF-8
 * bytes and 32 characters, no control, format (bidi, zero-width), private-use, separator or stand-in character, only plain
 * spaces, none at either end. Screen allows a fixed set of categories; this refuses the complement but lets an unassigned
 * code point through, so a character Screen's newer Unicode knows cannot fail the whole verdict here.
 */
function registeredName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value || NAME_REFUSED.test(value)) fail();
  if (value.normalize('NFC') !== value || new TextEncoder().encode(value).length > SCREEN_WORKROOM_DEVICE_NAME_MAX_BYTES) fail();
  let characters = 0;
  if (graphemes) for (const _ of graphemes.segment(value)) characters += 1;
  else characters = [...value].length;
  if (characters > SCREEN_WORKROOM_DEVICE_NAME_MAX_CHARACTERS) fail();
  return value;
}

/**
 * `--workroom-verdict` stdout. stdin is exactly `{"v":1}`. Phone rows only (no Mac controllers, no community-only phones);
 * no private key or address.
 *
 * - `workroom` is true unless the owner switched that phone off (owner decision 2: `workroom-devices-v1` =
 *   `{v:1, disabled:{<fp>:{disabledAt}}}`, a device absent from `disabled` is on).
 * - `name` is the one this Mac shows for the row (`RegisteredDevice.displayName`: the person's alias, else the registered
 *   name), whitespace trimmed and collapsed as `alias(from:)` does, or `SCREEN_WORKROOM_UNNAMED_DEVICE` when that fails
 *   `RegistrationInvite.isShowableName`. It is the only name the sidecar may show for a Screen-registered device (the Mac
 *   notification, the dialog section). The claim's `controllerName` is the phone's own word and is never shown for it.
 * - `screenRunning` is true only when the `workroom-live-v1` item's pid is alive with the same process start and boot id.
 *   `held` comes from the input hold.
 *
 * Reading the items fails closed (an opt-out list would otherwise fail open): only errSecItemNotFound for
 * `workroom-devices-v1` means 「none switched off」 and for `workroom-epoch-v1` means epoch 0; for `workroom-live-v1` it means
 * `screenRunning:false`. Any other keychain status, a decode failure, an unknown `v` or key, or a registry that cannot be read
 * makes the CLI exit non-zero with no verdict (the oracle's `exit`: sessions pause, precheck answers `busy`). It never prints a
 * partial or empty `devices` in place of one it could not read — an empty list would revoke every device.
 */
export interface ScreenWorkroomVerdict {
  v: 1;
  macFp: string;
  epoch: number;
  screenRunning: boolean;
  power: ScreenWorkroomScreenPower;
  pushReady: boolean;
  held: boolean;
  canControl: boolean;
  devices: Array<{ fp: string; workroom: boolean; name: string }>;
}

export function serializeScreenWorkroomVerdictRequest(): string {
  return '{"v":1}';
}

export function parseScreenWorkroomVerdictOutput(stdout: string): ScreenWorkroomVerdict {
  const raw = exact(jsonText(stdout, SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES),
    ['v', 'macFp', 'epoch', 'screenRunning', 'power', 'pushReady', 'held', 'canControl', 'devices']);
  if (raw.v !== 1 || !Array.isArray(raw.devices) || raw.devices.length > SCREEN_WORKROOM_CLI_MAX_DEVICES) fail();
  const devices = raw.devices.map(row => {
    const device = exact(row, ['fp', 'workroom', 'name']);
    return { fp: fingerprint(device.fp), workroom: bool(device.workroom), name: registeredName(device.name) };
  });
  if (new Set(devices.map(device => device.fp)).size !== devices.length) fail();
  return {
    v: 1,
    macFp: fingerprint(raw.macFp),
    epoch: integer(raw.epoch, 0, Number.MAX_SAFE_INTEGER),
    screenRunning: bool(raw.screenRunning),
    power: oneOf(raw.power, SCREEN_WORKROOM_SCREEN_POWER),
    pushReady: bool(raw.pushReady),
    held: bool(raw.held),
    canControl: bool(raw.canControl),
    devices,
  };
}

/** `--workroom-host-statement` stdin. Binary fields are canonical base64url; `hostKeyHash` = SHA-256 of the relay host key. */
export interface ScreenWorkroomHostStatementInput extends ScreenWorkroomStatementFields {
  v: 1;
  hostKeyHash: string;
}

export function parseScreenWorkroomHostStatementInput(stdin: string): ScreenWorkroomHostStatementInput {
  const raw = exact(jsonText(stdin, SCREEN_WORKROOM_DIRECT_LIMITS.maxHandshakeTextBytes),
    ['v', 'clientEph', 'nonce', 'hostEph', 'hostId', 'hostKeyHash', 'origin', 'issuedAt', 'expiresAt']);
  if (raw.v !== 1) fail();
  const input = {
    v: 1 as const,
    clientEph: base64(raw.clientEph, 32),
    nonce: base64(raw.nonce, 32),
    hostEph: base64(raw.hostEph, 32),
    hostId: raw.hostId as string,
    hostKeyHash: base64(raw.hostKeyHash, 32),
    origin: parseScreenWorkroomOrigin(raw.origin),
    issuedAt: raw.issuedAt as number,
    expiresAt: raw.expiresAt as number,
  };
  screenWorkroomHostStatementBytesFromHash(input); // the remaining field checks: UUID host id, times within 60 s
  return input;
}

/** The sidecar's stdin for the CLI, in the canonical key order. */
export async function serializeScreenWorkroomHostStatementInput(fields: ScreenWorkroomStatementFields & { hostKey: string }): Promise<string> {
  const input: ScreenWorkroomHostStatementInput = {
    v: 1, clientEph: fields.clientEph, nonce: fields.nonce, hostEph: fields.hostEph, hostId: fields.hostId,
    hostKeyHash: await screenWorkroomHostKeyHash(fields.hostKey), origin: fields.origin, issuedAt: fields.issuedAt, expiresAt: fields.expiresAt,
  };
  const text = JSON.stringify(input);
  parseScreenWorkroomHostStatementInput(text);
  return text;
}

/**
 * Why the CLI refused to sign (exit 3): no Screen identity yet (it never makes one here), `issuedAt` off its clock by more than
 * 5 s, a lifetime over 60 s, an origin address that is not on this Mac's interfaces, no enabled phone row, malformed stdin.
 * `no-enabled-phone` is counted under the same fail-closed reads as the verdict: an unreadable store is a failure, not a count.
 * The signed output's `macFp` must equal the listener's bound Mac (the verdict's `macFp`); anything else is not signed for it.
 */
export const SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS = Object.freeze(['no-identity', 'clock', 'lifetime', 'origin-not-local', 'no-enabled-phone', 'malformed'] as const);
export type ScreenWorkroomHostStatementRefusal = typeof SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS[number];

export type ScreenWorkroomHostStatementOutput =
  | { kind: 'signed'; macFp: string; sig: string }
  | { kind: 'refused'; code: ScreenWorkroomHostStatementRefusal };

/** stdout `{v:1, macFp, sig}` (exit 0) or `{v:1, refused}` (exit 3). `sig` is raw r‖s base64url over the host statement bytes. */
export function parseScreenWorkroomHostStatementOutput(stdout: string): ScreenWorkroomHostStatementOutput {
  const value = object(jsonText(stdout, SCREEN_WORKROOM_DIRECT_LIMITS.maxHandshakeTextBytes));
  if (Object.prototype.hasOwnProperty.call(value, 'refused')) {
    const raw = exact(value, ['v', 'refused']);
    if (raw.v !== 1) fail();
    return { kind: 'refused', code: oneOf(raw.refused, SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS) };
  }
  const raw = exact(value, ['v', 'macFp', 'sig']);
  if (raw.v !== 1) fail();
  return { kind: 'signed', macFp: fingerprint(raw.macFp), sig: base64(raw.sig, 64) };
}

// ── (b) the bundled-portal bridge ────────────────────────────────────────────────────────────────────────────────

/** `WKScriptMessageHandlerWithReply` name, installed only for the bundled origin `agentstoz-app://portal`. */
export const SCREEN_WORKROOM_BRIDGE_NAME = 'agentstozScreenWorkroom' as const;
/** A document-start user script sets `window[SCREEN_WORKROOM_BRIDGE_FLAG] = true` where the bridge exists; an old app has neither. */
export const SCREEN_WORKROOM_BRIDGE_FLAG = '__agentstozScreenWorkroomV1' as const;

/** What Bonjour showed for a registered Mac: the Workroom service, only the Screen service, or neither. */
export const SCREEN_WORKROOM_DISCOVERY = Object.freeze(['workroom', 'screen-only', 'not-found'] as const);
export type ScreenWorkroomDiscovery = typeof SCREEN_WORKROOM_DISCOVERY[number];

/**
 * Why `open` did not open. The Mac's authenticated reasons (precheck, authorize) as they are, then the phone's own:
 * Face ID cancelled or unavailable, the Mac's statement did not verify, `_atzscreen` without `_atzworkroom` (「Mac 앱 업데이트가
 * 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다」 — not told apart), an unauthenticated `unavailable` hint, or no answer.
 * Then two rebind readings the phone makes from the Mac's relay host key, which lives in the Mac's memory only (2026-12-12):
 * `mac-restarted` — the Mac answered with another key than the session was made on, said **before Face ID** (nothing was
 * signed; the page opens a new session on the same tap); `session-expired` — the Mac refused the Face ID rebind as
 * `session-unknown` with the **same** key: the Mac kept running and the session ended there (idle 60 min, 12 h, or ended at
 * the Mac while the phone was away). A bridge-only reading: no Mac message, no protocol vector and no phone DTO changed.
 */
export const SCREEN_WORKROOM_OPEN_FAILURES = Object.freeze([
  ...SCREEN_WORKROOM_REFUSAL_REASONS,
  'face-id-cancelled', 'face-id-unavailable', 'mac-unverified', 'not-advertised', 'mac-unavailable', 'unreachable',
  'mac-restarted', 'session-expired',
  // Cross-device approval (2026-12-17): the person cancelled the wait here, or the Mac does not know `peer.*` (an older app).
  'peer-cancelled', 'peer-unsupported',
] as const);
export type ScreenWorkroomOpenFailure = typeof SCREEN_WORKROOM_OPEN_FAILURES[number];

/**
 * Error codes a bridge `rpc` (or `list`/`close`) reply may carry, in the relay RPC client's shapes (I6):
 * - `RELAY_CONNECTION_FAILED` — not sent (no channel); safe to send again.
 * - `RELAY_REQUEST_FAILED` — written, outcome unknown (the socket dropped before the result); never resent, receipts only.
 * - `REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH` — not sent: Face ID is due (relaunch, or ≥10 min in the background); the portal offers
 *   a button that calls `open` with `rebind`. Face ID is never raised by an `rpc`.
 * - `REMOTE_CONTROL_SESSION_NOT_FOUND` — the Mac no longer has the session (closed 1012 after a restart, or `session-unknown`).
 * - `REMOTE_CONTROL_SESSION_REVOKED` — the Mac ended it (closed 1008 / `ended`).
 * - `REMOTE_CONTROL_SCREEN_WORKROOM_BRIDGE_INVALID` — the request did not parse on the native side.
 * - any other `REMOTE_CONTROL_*`/`RELAY_*` code is the Mac's own `rpc.result` error, passed through.
 */
export const SCREEN_WORKROOM_BRIDGE_ERROR_CODES = Object.freeze({
  notSent: 'RELAY_CONNECTION_FAILED',
  outcomeUnknown: 'RELAY_REQUEST_FAILED',
  reauth: 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH',
  sessionUnknown: 'REMOTE_CONTROL_SESSION_NOT_FOUND',
  sessionEnded: 'REMOTE_CONTROL_SESSION_REVOKED',
  invalid: 'REMOTE_CONTROL_SCREEN_WORKROOM_BRIDGE_INVALID',
} as const);

/**
 * Set on every failure the Screen-registered bridge reports (`ScreenWorkroomBridgeError`), so code that must not import the
 * transport can still tell a bridge's 「not sent」 from the relay's RELAY_CONNECTION_FAILED.
 */
export const SCREEN_WORKROOM_BRIDGE_FAILURE = Symbol.for('agentstoz.screenWorkroomBridgeFailure');

/**
 * The bridge says nothing left this phone: Face ID is due (REAUTH — the native side refuses before it dials), or there was no
 * channel to the Mac (RELAY_CONNECTION_FAILED from the bridge). Such a request is held, never 「sent and awaiting its answer」;
 * it may go again only as the identical stored envelope. RELAY_REQUEST_FAILED (written, outcome unknown) is never this.
 */
export function screenWorkroomBridgeUnsent(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) return true;
  return code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.notSent
    && (error as { [SCREEN_WORKROOM_BRIDGE_FAILURE]?: unknown })[SCREEN_WORKROOM_BRIDGE_FAILURE] === true;
}

const CONNECTION_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const ERROR_CODE_RE = /^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]{1,96}$/;

export type ScreenWorkroomBridgeRequest =
  | { v: 1; op: 'list' }
  /** `controllerKey` is the public half of the key the portal made with WebCrypto; the private half never leaves the page. */
  | { v: 1; op: 'open'; macFp: string; controllerKey: string; mode: ScreenWorkroomMode; sessionId: string | null }
  | { v: 1; op: 'rpc'; connectionId: string; id: number; method: ScreenWorkroomRpcRequest['method']; params: ScreenWorkroomRpcRequest['params'] }
  | { v: 1; op: 'close'; connectionId: string }
  /**
   * Cross-device approval (2026-12-17). `peer-status` asks the Mac (no Face ID): can it take another device's approval for
   * this phone. `peer-enroll` is the one local Face ID that binds this phone's possession key. `open-peer` is `open` with the
   * approval of a device the Mac's owner designated (no local Face ID); `peer-cancel` gives up the one waiting.
   */
  | { v: 1; op: 'peer-status'; macFp: string }
  | { v: 1; op: 'peer-enroll'; macFp: string }
  | { v: 1; op: 'open-peer'; macFp: string; controllerKey: string; mode: ScreenWorkroomMode; sessionId: string | null }
  | { v: 1; op: 'peer-cancel'; macFp: string };

function connectionId(value: unknown): string {
  if (typeof value !== 'string' || !CONNECTION_ID_RE.test(value)) fail();
  return value;
}

export function parseScreenWorkroomBridgeRequest(value: unknown): ScreenWorkroomBridgeRequest {
  const raw = object(value);
  switch (raw.op) {
    case 'list':
      exact(raw, ['v', 'op']);
      if (raw.v !== 1) fail();
      return { v: 1, op: 'list' };
    case 'open':
    case 'open-peer': {
      exact(raw, ['v', 'op', 'macFp', 'controllerKey', 'mode', 'sessionId']);
      if (raw.v !== 1) fail();
      const binding = parseScreenWorkroomAuthorizedBinding(raw.mode, raw.sessionId);
      const controllerKey = base64(raw.controllerKey, 65);
      if (decodeRemoteControlRelayBase64Url(controllerKey)[0] !== 0x04) fail();
      return { v: 1, op: raw.op, macFp: fingerprint(raw.macFp), controllerKey, ...binding };
    }
    case 'peer-status':
    case 'peer-enroll':
    case 'peer-cancel':
      exact(raw, ['v', 'op', 'macFp']);
      if (raw.v !== 1) fail();
      return { v: 1, op: raw.op, macFp: fingerprint(raw.macFp) };
    case 'rpc': {
      exact(raw, ['v', 'op', 'connectionId', 'id', 'method', 'params']);
      if (raw.v !== 1) fail();
      const request = parseScreenWorkroomRpcRequest({ type: 'screen-workroom.rpc', id: raw.id, method: raw.method, params: raw.params });
      return { v: 1, op: 'rpc', connectionId: connectionId(raw.connectionId), id: request.id, method: request.method, params: request.params };
    }
    case 'close':
      exact(raw, ['v', 'op', 'connectionId']);
      if (raw.v !== 1) fail();
      return { v: 1, op: 'close', connectionId: connectionId(raw.connectionId) };
  }
  return fail();
}

function parseScreenWorkroomAuthorizedBinding(mode: unknown, sessionId: unknown): { mode: ScreenWorkroomMode; sessionId: string | null } {
  const parsedMode = oneOf(mode, ['new', 'rebind'] as const);
  if (parsedMode === 'new') {
    if (sessionId !== null) fail();
    return { mode: 'new', sessionId: null };
  }
  if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(sessionId)) fail();
  return { mode: 'rebind', sessionId };
}

export type ScreenWorkroomBridgeError = { v: 1; ok: false; error: { code: string } };
export type ScreenWorkroomBridgeReplies = {
  list: { v: 1; ok: true; macs: Array<{ macFp: string; name: string; discovery: ScreenWorkroomDiscovery }> } | ScreenWorkroomBridgeError;
  /** Mirrors `authorized` minus the resume token, which stays in native memory (I3). */
  open:
    | { v: 1; ok: true; connectionId: string; mode: 'new'; pairing: ScreenWorkroomPairing; sessionId: null; policy: ScreenWorkroomPolicy }
    | { v: 1; ok: true; connectionId: string; mode: 'rebind'; pairing: null; sessionId: string; policy: ScreenWorkroomPolicy }
    | { v: 1; ok: false; reason: ScreenWorkroomOpenFailure };
  /** `result` is checked by the caller with `parseScreenWorkroomRpcResult(method, result)`. */
  rpc: { v: 1; ok: true; result: unknown } | ScreenWorkroomBridgeError;
  close: { v: 1; ok: true } | ScreenWorkroomBridgeError;
  /**
   * `supported: false` — this Mac does not take cross-device approval (an older AgentsToZ, or no answer); then the other two
   * are false. `enrolled` — the Mac holds this phone's possession key; `approvers` — the owner designated a reachable approver.
   */
  'peer-status': { v: 1; ok: true; supported: boolean; enrolled: boolean; approvers: boolean } | ScreenWorkroomBridgeError;
  'peer-enroll': { v: 1; ok: true } | { v: 1; ok: false; reason: ScreenWorkroomOpenFailure };
  'open-peer': ScreenWorkroomBridgeReplies['open'];
  'peer-cancel': { v: 1; ok: true } | ScreenWorkroomBridgeError;
};

function bridgeError(raw: JsonObject): ScreenWorkroomBridgeError {
  exact(raw, ['v', 'ok', 'error']);
  const error = exact(raw.error, ['code']);
  if (typeof error.code !== 'string' || !ERROR_CODE_RE.test(error.code)) fail();
  return { v: 1, ok: false, error: { code: error.code } };
}

export function parseScreenWorkroomBridgeReply<Op extends keyof ScreenWorkroomBridgeReplies>(op: Op, value: unknown): ScreenWorkroomBridgeReplies[Op] {
  const raw = object(value);
  if (raw.v !== 1) fail();
  const ok = bool(raw.ok);
  switch (op) {
    case 'list': {
      if (!ok) return bridgeError(raw) as ScreenWorkroomBridgeReplies[Op];
      exact(raw, ['v', 'ok', 'macs']);
      if (!Array.isArray(raw.macs) || raw.macs.length > 16) fail();
      const macs = raw.macs.map(row => {
        const mac = exact(row, ['macFp', 'name', 'discovery']);
        return { macFp: fingerprint(mac.macFp), name: displayName(mac.name), discovery: oneOf(mac.discovery, SCREEN_WORKROOM_DISCOVERY) };
      });
      if (new Set(macs.map(mac => mac.macFp)).size !== macs.length) fail();
      return { v: 1, ok: true, macs } as ScreenWorkroomBridgeReplies[Op];
    }
    case 'peer-status': {
      if (!ok) return bridgeError(raw) as ScreenWorkroomBridgeReplies[Op];
      exact(raw, ['v', 'ok', 'supported', 'enrolled', 'approvers']);
      const supported = bool(raw.supported), enrolled = bool(raw.enrolled), approvers = bool(raw.approvers);
      if (!supported && (enrolled || approvers)) fail();
      return { v: 1, ok: true, supported, enrolled, approvers } as ScreenWorkroomBridgeReplies[Op];
    }
    case 'peer-enroll': {
      if (!ok) {
        exact(raw, ['v', 'ok', 'reason']);
        return { v: 1, ok: false, reason: oneOf(raw.reason, SCREEN_WORKROOM_OPEN_FAILURES) } as ScreenWorkroomBridgeReplies[Op];
      }
      exact(raw, ['v', 'ok']);
      return { v: 1, ok: true } as ScreenWorkroomBridgeReplies[Op];
    }
    case 'peer-cancel':
      if (!ok) return bridgeError(raw) as ScreenWorkroomBridgeReplies[Op];
      exact(raw, ['v', 'ok']);
      return { v: 1, ok: true } as ScreenWorkroomBridgeReplies[Op];
    case 'open':
    case 'open-peer': {
      if (!ok) {
        exact(raw, ['v', 'ok', 'reason']);
        return { v: 1, ok: false, reason: oneOf(raw.reason, SCREEN_WORKROOM_OPEN_FAILURES) } as ScreenWorkroomBridgeReplies[Op];
      }
      exact(raw, ['v', 'ok', 'connectionId', 'mode', 'pairing', 'sessionId', 'policy']);
      const id = connectionId(raw.connectionId), policy = parseScreenWorkroomPolicy(raw.policy);
      const binding = parseScreenWorkroomAuthorizedBinding(raw.mode, raw.sessionId);
      if (binding.mode === 'new') {
        return { v: 1, ok: true, connectionId: id, mode: 'new', pairing: parseScreenWorkroomPairing(raw.pairing), sessionId: null, policy } as ScreenWorkroomBridgeReplies[Op];
      }
      if (raw.pairing !== null) fail();
      return { v: 1, ok: true, connectionId: id, mode: 'rebind', pairing: null, sessionId: binding.sessionId, policy } as ScreenWorkroomBridgeReplies[Op];
    }
    case 'rpc':
      if (!ok) return bridgeError(raw) as ScreenWorkroomBridgeReplies[Op];
      exact(raw, ['v', 'ok', 'result']);
      return { v: 1, ok: true, result: raw.result } as ScreenWorkroomBridgeReplies[Op];
    case 'close':
      if (!ok) return bridgeError(raw) as ScreenWorkroomBridgeReplies[Op];
      exact(raw, ['v', 'ok']);
      return { v: 1, ok: true } as ScreenWorkroomBridgeReplies[Op];
  }
  return fail();
}

// ── (c) the second agent, the session binding and one connection ─────────────────────────────────────────────────

/**
 * Additions to `CreateRemoteControlInternetAgentOptions` (C5). Omitted = today's agent exactly: `'internet'`, `'sas'`, `true`.
 * The Screen-registered agent is `{ownerPrefix:'screen', approval:'screen-bound', persist:false}` and nothing else:
 * - `ownerPrefix` names terminal owners (`screen:<sessionId>`) and the authority (`screen:<deviceFp>`, one per device), so
 *   `remoteControlCore`'s OPS review gate (`internet:` only) stays SAS-only (I8).
 * - `approval:'screen-bound'` makes `approveSession` (the SAS path) always refuse; a session is approved only inside the
 *   in-memory relay's claim, when the claim's controller key hashes to the `controllerKeyHash` the listener bound (I4).
 *   No HTTP or MCP route reaches that path.
 * - `persist:false` keeps the host key in memory only (`onRecordChanged` is never called with a record): a restart ends every
 *   session (close 1012) and the next connection asks Face ID once.
 */
export interface ScreenWorkroomAgentOptions {
  ownerPrefix?: 'internet' | 'screen';
  approval?: 'sas' | 'screen-bound';
  persist?: boolean;
}

/**
 * What the listener binds a connection to after a verified `authorize` (C6 → C5).
 * - `new`: one claim of `pairingId` within two minutes, by a controller key that hashes to `controllerKeyHash` (constant
 *   time). The claim creates the session; its result (`sessionId`) passes through the channel, which is how the phone's
 *   native connector learns the session id it resumes or rebinds later. The `resumeToken` of `authorized{new}` belongs to
 *   that session from the claim on, and to nothing before it.
 * - `rebind`: no pairing and no claim. The connection is attached to the live session `sessionId` after
 *   `screenWorkroomCheckRebind` passed; the portal keeps its relay session (keys, sequences, receipts).
 * After either, and after `resume`, every RPC on the connection must name the bound `hostId` and `sessionId`; another session's
 * id is `REMOTE_CONTROL_SESSION_NOT_FOUND`. `claim` is allowed once, only on a `new` connection.
 */
export type ScreenWorkroomSessionBinding =
  | { mode: 'new'; pairingId: string; deviceFp: string; controllerKeyHash: Uint8Array; expiresAt: number }
  | { mode: 'rebind'; sessionId: string; deviceFp: string; controllerKeyHash: Uint8Array };

/**
 * The listener's record of one Screen-registered session (C6). Memory only, like the host key.
 * - `controllerKeyHash` is the key the session was claimed with; a rebind must present the same key.
 * - `resumeToken` is replaced before every `authorized`/`resumed` is sent (single use), and cleared when the session ends.
 * - `absoluteDeadline` = the first authorize + 12 h. A rebind or resume never moves it; `idleDeadline` moves with RPCs.
 */
export interface ScreenWorkroomSessionRecord {
  sessionId: string;
  deviceFp: string;
  /** The Screen identity and epoch the session was opened under (rule 0 and 1 of the disposition). */
  macFp: string;
  epoch: number;
  controllerKeyHash: Uint8Array;
  resumeToken: Uint8Array;
  authorizedAt: number;
  absoluteDeadline: number;
  idleDeadline: number;
  ended: boolean;
}

export type ScreenWorkroomSessionCheck = { ok: true } | { ok: false; reason: 'session-unknown' };

const textBytes = (value: string) => new TextEncoder().encode(value);

function sessionLive(record: ScreenWorkroomSessionRecord, now: number): boolean {
  return !record.ended && now < record.absoluteDeadline && now < record.idleDeadline;
}

/**
 * A verified `authorize{rebind}` (Face ID signed) continues a session only when it is live, the same device's, and the
 * controller key is the one the session was claimed with (constant time — another device, or this device with another key,
 * cannot take over its queue). Every mismatch is `session-unknown`, so the answer never tells whose session an id is.
 * The caller first re-checks the oracle (`screenWorkroomDisposition`) and ends the session instead if it says so.
 */
export function screenWorkroomCheckRebind(
  record: ScreenWorkroomSessionRecord | null,
  authority: { deviceFp: string; controllerKeyHash: Uint8Array; sessionId: string | null },
  now: number,
): ScreenWorkroomSessionCheck {
  if (!record || authority.sessionId === null) return { ok: false, reason: 'session-unknown' };
  const sameKey = screenWorkroomConstantTimeEqual(record.controllerKeyHash, authority.controllerKeyHash);
  const same = record.sessionId === authority.sessionId && record.deviceFp === authority.deviceFp;
  return same && sameKey && sessionLive(record, now) ? { ok: true } : { ok: false, reason: 'session-unknown' };
}

/**
 * A `resume` (no Face ID) continues a session only when the device and session match and the token equals the session's current
 * one in constant time, while the session lives. The token is single use: the caller replaces it before sending `resumed`, and a
 * session that ended (any `ended`, any 1008) has none. A phone that missed the rotated token rebinds with Face ID.
 */
export function screenWorkroomCheckResume(
  record: ScreenWorkroomSessionRecord | null,
  resume: { deviceFp: string; sessionId: string; resumeToken: Uint8Array },
  now: number,
): ScreenWorkroomSessionCheck {
  if (!record) return { ok: false, reason: 'session-unknown' };
  const sameToken = screenWorkroomConstantTimeEqual(record.resumeToken, resume.resumeToken);
  const same = screenWorkroomConstantTimeEqual(textBytes(record.deviceFp), textBytes(resume.deviceFp))
    && record.sessionId === resume.sessionId;
  return same && sameToken && sessionLive(record, now) ? { ok: true } : { ok: false, reason: 'session-unknown' };
}

/** The policy `authorized`/`resumed` carries: the idle limit, and what is left of the absolute one (never a fresh 12 h). */
export function screenWorkroomPolicyFor(record: ScreenWorkroomSessionRecord, readOnly: boolean, now: number): ScreenWorkroomPolicy {
  return parseScreenWorkroomPolicy({
    readOnly,
    idleMs: SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs,
    absoluteMs: Math.min(record.absoluteDeadline - now, SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs),
  });
}

/**
 * One connection on the Mac, by the messages it receives: `hello` → (the Mac sends `challenge`, or `unavailable` and closes)
 * → `precheck` (required before `authorize`, optional before `resume`, at most once) → exactly one `authorize` or `resume` →
 * `answering` until the Mac sends `authorized`/`resumed` (→ `open`) or `refused` (→ closed) → `rpc` only. Instead of
 * `authorize`, a prechecked connection may send one cross-device request (2026-12-17): `peer.query` (answered `peer.info`, then
 * 1000), `peer.enroll` (`peer.enrolled` or `refused`, then closed) or `peer.authorize` (`peer.pending`, then `authorized` or
 * `refused`), or ask for the app workspace (`workspace.query`, answered `workspace.info`, then 1000); nothing more is accepted
 * from the phone while that one is answered.
 * Before that, the listener drops a `hello` whose `screenFp` is not its bound Mac (the verdict's `macFp`) without running the
 * CLI. A precheck refusal is answered and the connection closed. Anything this table does not allow closes the connection
 * without touching any session (1002; a session it was attached to is kept for a resume).
 */
export type ScreenWorkroomConnectionState = 'await-hello' | 'challenged' | 'prechecked' | 'answering' | 'open' | 'closed';

const CONNECTION_STEPS: Readonly<Record<ScreenWorkroomConnectionState, Readonly<Record<string, ScreenWorkroomConnectionState>>>> = Object.freeze({
  'await-hello': { 'screen-workroom.hello': 'challenged' },
  challenged: { 'screen-workroom.precheck': 'prechecked', 'screen-workroom.resume': 'answering' },
  // Cross-device approval (2026-12-17): each `peer.*` request is the connection's one request, like `authorize`.
  prechecked: {
    'screen-workroom.authorize': 'answering', 'screen-workroom.resume': 'answering',
    'screen-workroom.peer.query': 'answering', 'screen-workroom.peer.enroll': 'answering', 'screen-workroom.peer.authorize': 'answering',
    // The app workspace from a registered Mac (2026-12-17): answered `workspace.info`, then 1000. No Face ID, no secret.
    'screen-workroom.workspace.query': 'answering',
  },
  answering: {},
  open: { 'screen-workroom.rpc': 'open' },
  closed: {},
});

export function screenWorkroomConnectionNext(state: ScreenWorkroomConnectionState, receivedType: string): ScreenWorkroomConnectionState | null {
  const steps = CONNECTION_STEPS[state];
  return Object.prototype.hasOwnProperty.call(steps, receivedType) ? steps[receivedType]! : null;
}

export function screenWorkroomConnectionAnswered(
  sentType: 'screen-workroom.authorized' | 'screen-workroom.resumed' | 'screen-workroom.refused',
): ScreenWorkroomConnectionState {
  return sentType === 'screen-workroom.refused' ? 'closed' : 'open';
}

// ── (d) the oracle ───────────────────────────────────────────────────────────────────────────────────────────────

/** Why no verdict: Screen.app missing or not at its realpath, codesign failed, capability absent or newer, timeout, exit ≠ 0, bad JSON. */
export type ScreenWorkroomOracleUnavailableCause =
  'not-installed' | 'signature' | 'capability-missing' | 'capability-newer' | 'timeout' | 'exit' | 'malformed';

export type ScreenWorkroomOracleOutcome =
  | { kind: 'verdict'; verdict: ScreenWorkroomVerdict; at: number }
  | { kind: 'unavailable'; cause: ScreenWorkroomOracleUnavailableCause; at: number };

/**
 * Why a session is paused, for the Mac's own display. `agentstoz-outdated` is a Screen newer than this AgentsToZ
 * (`capability-newer`); `screen-outdated` an older or broken Screen. The phone hears both as `screen-outdated` (the closed
 * protocol set), so its text for that reason must not name one app: both apps on the Mac need to be current.
 */
export type ScreenWorkroomPauseReason =
  | 'screen-off' | 'screen-waiting' | 'screen-starting' | 'screen-not-running' | 'safety-not-ready'
  | 'screen-outdated' | 'agentstoz-outdated' | 'oracle-unavailable';

/**
 * One session's fate under an outcome. It only ends, pauses or limits that session: cleaning up a revoked device (its grant
 * row, the terminals its sessions started) is `screenWorkroomRevokedDevices`, run on every verdict whether or not a session is
 * live. The phone hears `screenWorkroomEndedReasonFor(disposition)`, then the Mac closes 1008.
 */
export type ScreenWorkroomDisposition =
  | { kind: 'open' }
  | { kind: 'read-only'; reason: 'held' }
  | { kind: 'paused'; reason: ScreenWorkroomPauseReason }
  | { kind: 'end'; reason: 'mac-changed' | 'epoch-changed'; scope: 'all' }
  | { kind: 'end'; reason: 'not-registered' | 'not-enabled'; scope: 'device' };

function pauseFor(cause: ScreenWorkroomOracleUnavailableCause): ScreenWorkroomPauseReason {
  if (cause === 'capability-newer') return 'agentstoz-outdated';
  return cause === 'capability-missing' || cause === 'malformed' ? 'screen-outdated' : 'oracle-unavailable';
}

/** The facts after identity and the device row, shared by the disposition and the precheck: Screen running, power, safety. */
function screenPause(verdict: ScreenWorkroomVerdict): Exclude<ScreenWorkroomPauseReason, 'screen-outdated' | 'agentstoz-outdated' | 'oracle-unavailable'> | null {
  if (!verdict.screenRunning) return 'screen-not-running';
  if (verdict.power !== 'on') return verdict.power === 'off' ? 'screen-off' : verdict.power === 'waiting' ? 'screen-waiting' : 'screen-starting';
  return verdict.pushReady ? null : 'safety-not-ready';
}

/**
 * Design §4.4 and owner decisions 6–7, in this order (the one definition C4 and C6 use):
 * - an unavailable outcome → paused, never ended (only a verdict can end a session);
 * 0. `verdict.macFp` ≠ the Mac the session was opened under → end all (a replaced Screen identity);
 * 1. the device's row is gone → end the device; 2. its row says `workroom:false` → end the device;
 * 3. `epoch` ≠ the session's → end all (a revoke raises it too, so a revoked device's session hears rule 1's reason first);
 * 4. `screenRunning:false` → `screen-not-running` (a stale live item also says power off), then power off/waiting/starting,
 *    then `pushReady:false` → paused;
 * 5. `held` or `canControl:false` → read-only; otherwise open.
 */
export function screenWorkroomDisposition(
  outcome: ScreenWorkroomOracleOutcome,
  session: { macFp: string; epoch: number; deviceFp: string },
): ScreenWorkroomDisposition {
  if (outcome.kind === 'unavailable') return { kind: 'paused', reason: pauseFor(outcome.cause) };
  const verdict = outcome.verdict;
  if (verdict.macFp !== session.macFp) return { kind: 'end', reason: 'mac-changed', scope: 'all' };
  const row = verdict.devices.find(device => device.fp === session.deviceFp);
  if (!row) return { kind: 'end', reason: 'not-registered', scope: 'device' };
  if (!row.workroom) return { kind: 'end', reason: 'not-enabled', scope: 'device' };
  if (verdict.epoch !== session.epoch) return { kind: 'end', reason: 'epoch-changed', scope: 'all' };
  const pause = screenPause(verdict);
  if (pause) return { kind: 'paused', reason: pause };
  return verdict.held || !verdict.canControl ? { kind: 'read-only', reason: 'held' } : { kind: 'open' };
}

/** The `ended` reason the phone hears. A replaced Screen identity has none of the old registrations: `not-registered`. */
export function screenWorkroomEndedReasonFor(disposition: Extract<ScreenWorkroomDisposition, { kind: 'end' }>): ScreenWorkroomEndedReason {
  return disposition.reason === 'mac-changed' ? 'not-registered' : disposition.reason;
}

/**
 * Owner decision 7, run on every verdict (never on an unavailable outcome): each known device missing from `devices` is
 * revoked — forget its grant row and `closeStartedBy(screen:<sessionId>)` for every session it ever had whose terminals are
 * still open, live or not. `knownDeviceFps` = the grant store's devices ∪ the devices of every session the listener still
 * tracks terminals for (it keeps `sessionId → deviceFp` past a session's end for as long as one of its terminals is open).
 * A switched-off device (`workroom:false`) is not revoked: its grant row stays for when it is switched back on.
 */
export function screenWorkroomRevokedDevices(outcome: ScreenWorkroomOracleOutcome, knownDeviceFps: Iterable<string>): string[] {
  if (outcome.kind !== 'verdict') return [];
  const registered = new Set(outcome.verdict.devices.map(device => device.fp));
  return [...new Set(knownDeviceFps)].filter(fp => !registered.has(fp)).sort();
}

/**
 * The precheck answer for a device before any session exists, in the order the phone should hear it (the one definition):
 * an unavailable outcome (`screen-outdated` for capability/malformed — the phone's text names both apps — `busy` for
 * timeout/exit, `screen-not-running` for not installed/signature); another Mac's verdict or no row → `not-registered`;
 * `workroom:false` → `not-enabled`; `screenRunning:false` → `screen-not-running`; power → `screen-off`/`screen-waiting`/
 * `screen-starting`; `pushReady:false` → `safety-not-ready`; the listener full → `busy`; `held`/`canControl:false` → ok, `held`.
 */
export type ScreenWorkroomPrecheckAnswer = { ok: true; reason: null | 'held' } | { ok: false; reason: ScreenWorkroomPrecheckRefusal };

export function screenWorkroomPrecheckAnswer(
  outcome: ScreenWorkroomOracleOutcome,
  input: { boundMacFp: string; deviceFp: string; listenerFull: boolean },
): ScreenWorkroomPrecheckAnswer {
  if (outcome.kind === 'unavailable') {
    const cause = outcome.cause;
    if (cause === 'capability-missing' || cause === 'capability-newer' || cause === 'malformed') return { ok: false, reason: 'screen-outdated' };
    return { ok: false, reason: cause === 'timeout' || cause === 'exit' ? 'busy' : 'screen-not-running' };
  }
  const verdict = outcome.verdict;
  const row = verdict.macFp === input.boundMacFp ? verdict.devices.find(device => device.fp === input.deviceFp) : undefined;
  if (!row) return { ok: false, reason: 'not-registered' };
  if (!row.workroom) return { ok: false, reason: 'not-enabled' };
  const pause = screenPause(verdict);
  if (pause) return { ok: false, reason: pause };
  if (input.listenerFull) return { ok: false, reason: 'busy' };
  return { ok: true, reason: verdict.held || !verdict.canControl ? 'held' : null };
}

// ── (e) Bonjour ──────────────────────────────────────────────────────────────────────────────────────────────────

export const SCREEN_WORKROOM_BONJOUR_SERVICE_TYPE = '_atzworkroom._tcp' as const;
export const SCREEN_WORKROOM_BONJOUR_DOMAIN = 'local.' as const;
export const SCREEN_WORKROOM_BONJOUR_MAX_ADDRESSES = 4;

/** `az-wr-` + the first 12 hex of the Mac fingerprint. A hint only: the signed challenge proves which Mac answered. */
export function screenWorkroomBonjourInstanceName(macFp: string): string {
  return `az-wr-${fingerprint(macFp).slice(0, 12)}`;
}

export interface ScreenWorkroomBonjourTxt {
  addresses: string[];
  port: number;
}

/** TXT keys exactly `v=1`, `a=<private IPv4>[,<private IPv4>…]` (1–4, distinct), `p=<1024-65535>`. */
export function formatScreenWorkroomBonjourTxt(input: ScreenWorkroomBonjourTxt): { v: '1'; a: string; p: string } {
  const txt = { v: '1' as const, a: input.addresses.join(','), p: String(input.port) };
  parseScreenWorkroomBonjourTxt(txt);
  return txt;
}

export function parseScreenWorkroomBonjourTxt(record: unknown): ScreenWorkroomBonjourTxt {
  const raw = exact(record, ['v', 'a', 'p']);
  if (raw.v !== '1' || typeof raw.a !== 'string' || typeof raw.p !== 'string' || !/^[1-9][0-9]{3,4}$/.test(raw.p)) fail();
  const port = Number(raw.p);
  const addresses = raw.a.split(',');
  if (addresses.length < 1 || addresses.length > SCREEN_WORKROOM_BONJOUR_MAX_ADDRESSES || new Set(addresses).size !== addresses.length) fail();
  for (const address of addresses) parseScreenWorkroomOrigin(`ws://${address}:${port}`);
  return { addresses, port };
}

// ── (f) the Screen mailbox: notes about a session ────────────────────────────────────────────────────────────────

/**
 * AgentsToZ Screen keeps the Workroom sessions these notes name as remote stop's fallback holder (`지금 끊기`, 「이 기기 해지」 of
 * whoever is connected, while no Screen session is open), **in memory only**. A Screen that quits 「켜 둔 채」, crashes or is
 * updated while the sidecar keeps running starts with none, so the sidecar announces each session again while it exists;
 * Screen counts a session only within `SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS` of its newest note and drops it on its
 * `workroom-closed`. `openedAt` (the first authorize, `ScreenWorkroomSessionRecord.authorizedAt`) names the session with the
 * device and is what a remote command is compared with, so a command sent while Screen was down still reaches the session.
 * The notes go to `<appData>/workroom-push/push-outbox/` beside the Workroom notices, at most one unread note per session
 * (remove that session's previous note, when still there, before writing its next), temporary file → rename.
 */
export const SCREEN_WORKROOM_NOTE_KINDS = Object.freeze(['workroom-opened', 'workroom-closed'] as const);
export type ScreenWorkroomNoteKind = typeof SCREEN_WORKROOM_NOTE_KINDS[number];
export const SCREEN_WORKROOM_NOTE_MAX_BYTES = 256;
/** An open or paused session is announced again at least this often. */
export const SCREEN_WORKROOM_NOTE_REFRESH_MS = 600_000;
/** Screen counts a session this long after its newest note: the idle limit and a margin for a missed refresh or a Mac that slept. */
export const SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS = SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs + 600_000;

export interface ScreenWorkroomNote {
  kind: ScreenWorkroomNoteKind;
  deviceFp: string;
  /** Unix ms of the session's first authorize. */
  openedAt: number;
  /** Unix ms this note was written; never before `openedAt`. */
  at: number;
}

function note(value: unknown): ScreenWorkroomNote {
  const raw = exact(value, ['version', 'kind', 'deviceFp', 'openedAt', 'at']);
  if (raw.version !== 1) fail();
  const openedAt = integer(raw.openedAt, 1, Number.MAX_SAFE_INTEGER);
  const at = integer(raw.at, openedAt, Number.MAX_SAFE_INTEGER);
  return { kind: oneOf(raw.kind, SCREEN_WORKROOM_NOTE_KINDS), deviceFp: fingerprint(raw.deviceFp), openedAt, at };
}

/** Exactly `{"version":1,"kind":…,"deviceFp":…,"openedAt":…,"at":…}` (Screen's `ScreenWorkroomNote.decode` refuses anything else). */
export function serializeScreenWorkroomNote(input: ScreenWorkroomNote): string {
  const checked = note({ version: 1, kind: input.kind, deviceFp: input.deviceFp, openedAt: input.openedAt, at: input.at });
  const text = JSON.stringify({ version: 1, kind: checked.kind, deviceFp: checked.deviceFp, openedAt: checked.openedAt, at: checked.at });
  if (new TextEncoder().encode(text).length > SCREEN_WORKROOM_NOTE_MAX_BYTES) fail();
  return text;
}

export function parseScreenWorkroomNote(text: string): ScreenWorkroomNote {
  return note(jsonText(text, SCREEN_WORKROOM_NOTE_MAX_BYTES));
}

/** `<13-digit at>-<kind>-<8 hex>.json`: names sort by when written, never start with a dot, and stay within 96 bytes. */
export function screenWorkroomNoteFileName(input: ScreenWorkroomNote, suffix: string): string {
  serializeScreenWorkroomNote(input);
  if (!/^[0-9a-f]{8}$/.test(suffix) || input.at > 9_999_999_999_999) fail();
  return `${String(input.at).padStart(13, '0')}-${input.kind}-${suffix}.json`;
}

/** What happened to one live session, as the listener sees it. `verdict` is each disposition it computes for the session. */
export type ScreenWorkroomNoteEvent =
  | { kind: 'authorized' | 'rebound' | 'resumed' | 'ended' }
  | { kind: 'verdict'; before: ScreenWorkroomDisposition['kind'] | null; after: ScreenWorkroomDisposition['kind'] };

/**
 * The note the sidecar owes Screen for one session, or null (the one definition C6 uses), given when it last wrote one:
 * - `workroom-opened` on every authorize (claim), rebind and resume;
 * - `workroom-opened` when the session goes from paused to open/read-only or back (Screen stopped running, or a new Screen
 *   process came back — it knows nothing yet; a note written while Screen is down waits in the mailbox for the next one);
 * - `workroom-opened` when `SCREEN_WORKROOM_NOTE_REFRESH_MS` passed since the last note (or the clock went back), paused or not;
 * - `workroom-closed` once when the session ends, whatever ended it; a verdict that ends it writes nothing by itself.
 */
export function screenWorkroomNoteDue(event: ScreenWorkroomNoteEvent, lastNoteAt: number | null, now: number): ScreenWorkroomNoteKind | null {
  if (event.kind === 'ended') return 'workroom-closed';
  if (event.kind !== 'verdict') return 'workroom-opened';
  if (event.after === 'end') return null;
  const paused = (kind: ScreenWorkroomDisposition['kind'] | null) => kind === 'paused';
  if (event.before !== null && event.before !== 'end' && paused(event.before) !== paused(event.after)) return 'workroom-opened';
  if (lastNoteAt === null || now < lastNoteAt || now - lastNoteAt >= SCREEN_WORKROOM_NOTE_REFRESH_MS) return 'workroom-opened';
  return null;
}
