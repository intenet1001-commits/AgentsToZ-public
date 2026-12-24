/**
 * The Screen-registered Workroom direct channel (docs/claude/screen-workroom.md, 「공용 프로토콜」).
 *
 * A phone registered in AgentsToZ Screen opens this Mac's Workroom over a WebSocket on the same Wi‑Fi. This file is
 * the wire contract both ends share: message shapes with strict parsers, the length-prefixed strings the Mac's Screen
 * identity and the phone's Face ID key sign, the transcript hash, and the AEAD channel (X25519 → HKDF-SHA256 →
 * AES-256-GCM per direction, 96-bit counter nonces). The phone's copy is
 * `mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomDirect.swift`; `tests/fixtures/screen-workroom-direct-vectors.json`
 * holds the bytes both must produce, made once by an independent implementation.
 *
 * ⚠️ Changing a label, a field, its order or its encoding changes every signature: change this file, the Swift file and the
 * vectors together, and bump the version labels. Never regenerate the vectors to make one side pass.
 *
 * Only platform primitives (WebCrypto). Browser-safe on purpose: the bundled portal imports the parsers. No secret, key or
 * address ever goes into an error message.
 */
import {
  decodeRemoteControlRelayBase64Url,
  encodeRemoteControlRelayBase64Url,
  normalizeRemoteControlRelayExpiry,
  normalizeRemoteControlRelayId,
  parseRemoteControlRelayEnvelope,
  type RemoteControlRelayEnvelope,
} from './remoteControlRelayContract';
import type { RemoteControlRelayClaimResult, RemoteControlRelayControllerSessionStatus } from './remoteControlRelayRpcClient';
import { isPublicSupabaseClientKey } from './onboardingHandoff';
import { isPhoneConnectHttpsOrigin } from './phoneConnectLink';

export const SCREEN_WORKROOM_DIRECT_VERSION = 1 as const;

/** Domain labels. Each one is the first length-prefixed field of what it labels. */
export const SCREEN_WORKROOM_DIRECT_LABELS = Object.freeze({
  host: 'AgentsToZ Workroom direct host v1',
  authority: 'AgentsToZ Workroom direct authority v1',
  channel: 'AgentsToZ Workroom direct channel v1',
  transcript: 'AgentsToZ Workroom direct transcript v1',
  hostId: 'AgentsToZ Workroom direct host id v1',
  /** Cross-device approval (2026-12-17): the one Face ID signature that binds a possession key to this Screen registration. */
  peerEnroll: 'AgentsToZ Workroom direct peer enroll v1',
  /** What the possession key (no biometrics) signs to open with another device's approval. */
  peerAuthority: 'AgentsToZ Workroom direct peer authority v1',
  /** The id of one open attempt, derived from the Mac run, the transcript and the mode/session it opens. */
  peerOpenId: 'AgentsToZ Workroom direct peer open id v1',
} as const);

/** The listener's only path. The origin in a statement never includes it. */
export const SCREEN_WORKROOM_DIRECT_WS_PATH = '/screen-workroom/v1' as const;

export const SCREEN_WORKROOM_DIRECT_LIMITS = Object.freeze({
  /** A host statement lives at most this long (`expiresAt - issuedAt`). */
  statementLifetimeMs: 60_000,
  /** The Screen CLI refuses an `issuedAt` further than this from its own clock. */
  macIssuedAtToleranceMs: 5_000,
  /** How far the phone's clock may sit from the Mac's when it checks a statement. The nonce, not the clock, makes it fresh. */
  phoneClockSkewMs: 30_000,
  /** A pairing handed out by `authorized` is claimable this long, once. */
  pairingTtlMs: 120_000,
  /** Owner decision 4. */
  sessionIdleMs: 3_600_000,
  sessionAbsoluteMs: 43_200_000,
  /** The phone asks Face ID again after a relaunch or this long in the background (owner decision 4). */
  backgroundReauthMs: 600_000,
  /** Listener defenses (design §4.2): an unauthenticated connection's lifetime, how many at once, per source per minute. */
  preauthTtlMs: 45_000,
  maxPreauthConnections: 4,
  perSourcePerMinute: 10,
  /** The last counter a direction may use; the channel ends instead of wrapping. */
  maxFrameCounter: 0xffff_ffff,
  maxPlaintextBytes: 2 * 1024 * 1024,
  /** A plaintext handshake message (hello, challenge, unavailable) as text. */
  maxHandshakeTextBytes: 4096,
  /** Rows one `receive` may return, as the relay RPC returns them. */
  maxRpcReceiveRows: 100,
} as const);

/**
 * Close codes (design §4.2, I5). Before `authorized`/`resumed` every close only means 「no session was made」.
 * 1012 is a sidecar restart that could not keep its sessions (nothing was stored, or storing failed): the session is gone
 * (unlike LAN's 1012) and the next connection asks Face ID once.
 * 4012 (2026-12-17) is a sidecar restart that stored its sessions (src/screenWorkroomResumeStore.ts): the session is kept,
 * and the phone's next request resumes it with its in-memory resume token on the restarted Mac — no Face ID while the
 * session's own limits hold. An older phone reads any code but 1008 and 1012 as 「keep」, so it does the same.
 */
export const SCREEN_WORKROOM_DIRECT_CLOSE = Object.freeze({ normal: 1000, goingAway: 1001, ended: 1008, restart: 1012, restartKept: 4012 } as const);

/** A dropped socket is not a revocation: anything but 1008 and 1012 keeps the session for a resume (4012 explicitly). */
export function screenWorkroomDirectCloseMeaning(code: number): 'keep' | 'end' | 'restart' {
  if (code === SCREEN_WORKROOM_DIRECT_CLOSE.ended) return 'end';
  if (code === SCREEN_WORKROOM_DIRECT_CLOSE.restart) return 'restart';
  if (code === SCREEN_WORKROOM_DIRECT_CLOSE.restartKept) return 'keep';
  return 'keep';
}

/**
 * What the phone does with its session after a connection closes: a sealed `ended` it received decides (the session is over,
 * whatever close code follows); without one, the close code does. The Mac always closes with 1008 after `ended`.
 */
export function screenWorkroomDirectSessionFate(endedReason: ScreenWorkroomEndedReason | null, closeCode: number): 'keep' | 'end' | 'restart' {
  return endedReason !== null ? 'end' : screenWorkroomDirectCloseMeaning(closeCode);
}

/** The Mac's authenticated answer to `precheck`, in the order a person should hear them. `held` opens read-only. */
export const SCREEN_WORKROOM_PRECHECK_REASONS = Object.freeze([
  'not-registered',
  'not-enabled',
  'screen-off',
  'screen-waiting',
  'screen-starting',
  'screen-not-running',
  'safety-not-ready',
  'held',
  'screen-outdated',
  'busy',
] as const);
export type ScreenWorkroomPrecheckReason = typeof SCREEN_WORKROOM_PRECHECK_REASONS[number];
export type ScreenWorkroomPrecheckRefusal = Exclude<ScreenWorkroomPrecheckReason, 'held'>;
const PRECHECK_REFUSALS: readonly ScreenWorkroomPrecheckRefusal[] = SCREEN_WORKROOM_PRECHECK_REASONS.filter(
  (reason): reason is ScreenWorkroomPrecheckRefusal => reason !== 'held');

/** Why `authorize` or `resume` was refused: a precheck refusal found again, a bad authority, or no such live session. */
export const SCREEN_WORKROOM_REFUSAL_REASONS = Object.freeze([
  ...PRECHECK_REFUSALS, 'authority-invalid', 'session-unknown',
  // Cross-device approval only (2026-12-17): sent after a `peer.*` message, which an older phone never sends.
  'peer-not-enrolled', 'peer-unavailable', 'peer-expired',
] as const);
export type ScreenWorkroomRefusalReason = typeof SCREEN_WORKROOM_REFUSAL_REASONS[number];

/** Why the Mac ended a session; sent sealed just before closing with 1008 (`replaced` too: the old session is over). */
export const SCREEN_WORKROOM_ENDED_REASONS = Object.freeze([
  'epoch-changed', 'not-registered', 'not-enabled', 'idle-expired', 'absolute-expired', 'ended-at-mac', 'replaced',
] as const);
export type ScreenWorkroomEndedReason = typeof SCREEN_WORKROOM_ENDED_REASONS[number];

/** Plaintext, unauthenticated: the Mac could not make a statement. A hint only — the phone never names it as the Mac's word. */
export const SCREEN_WORKROOM_UNAVAILABLE_REASONS = Object.freeze(['screen-outdated', 'screen-not-running', 'busy'] as const);
export type ScreenWorkroomUnavailableReason = typeof SCREEN_WORKROOM_UNAVAILABLE_REASONS[number];

export type ScreenWorkroomMode = 'new' | 'rebind';

export type ScreenWorkroomDirectErrorCode =
  | 'MALFORMED'
  | 'SIGNATURE'
  | 'STATEMENT_TIME'
  | 'ORIGIN_MISMATCH'
  | 'MAC_MISMATCH'
  | 'HOST_ID_MISMATCH'
  | 'DEVICE_MISMATCH'
  | 'KEY_AGREEMENT'
  | 'CHANNEL_CLOSED'
  | 'FRAME_COUNTER'
  | 'FRAME_AUTH'
  | 'FRAME_TOO_LARGE'
  | 'COUNTER_EXHAUSTED';

/** Carries a classification only — never a key, token, address or field value. */
export class ScreenWorkroomDirectError extends Error {
  constructor(readonly code: ScreenWorkroomDirectErrorCode) {
    super(`SCREEN_WORKROOM_DIRECT_${code}`);
    this.name = 'ScreenWorkroomDirectError';
  }
}

function fail(code: ScreenWorkroomDirectErrorCode): never {
  throw new ScreenWorkroomDirectError(code);
}

type Bytes = Uint8Array<ArrayBuffer>;
type JsonObject = Record<string, unknown>;

const textEncoder = new TextEncoder();
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DECIMAL_RE = /^(?:0|[1-9][0-9]{0,18})$/;
const ERROR_CODE_RE = /^(?:REMOTE_CONTROL|RELAY)_[A-Z0-9_]{1,96}$/;
const ORIGIN_RE = /^ws:\/\/([0-9.]{7,15}):([1-9][0-9]{3,4})$/;

function utf8(value: string): Bytes {
  return textEncoder.encode(value) as Bytes;
}

function copy(value: Uint8Array): Bytes {
  return new Uint8Array(value) as Bytes;
}

function hex(value: Uint8Array): string {
  let text = '';
  for (const byte of value) text += (byte + 0x100).toString(16).slice(1);
  return text;
}

function hexBytes(value: string): Bytes {
  const out = new Uint8Array(value.length / 2);
  for (let index = 0; index < out.length; index += 1) out[index] = parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return out as Bytes;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out as Bytes;
}

function u64(value: number): Bytes {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value));
  return out as Bytes;
}

async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', copy(data))) as Bytes;
}

/** A 4-byte big-endian length before every field, the label included (the same shape as Screen's `LengthPrefixed`). */
export function screenWorkroomLengthPrefixed(fields: readonly Uint8Array[]): Bytes {
  const parts: Uint8Array[] = [];
  for (const field of fields) {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, field.length);
    parts.push(length, field);
  }
  return concat(...parts);
}

/** Compares length and every byte whatever the first difference is. Use for tokens and MACs. */
export function screenWorkroomConstantTimeEqual(first: Uint8Array, second: Uint8Array): boolean {
  let difference = first.length ^ second.length;
  const length = Math.max(first.length, second.length);
  for (let index = 0; index < length; index += 1) difference |= (first[index] ?? 0) ^ (second[index] ?? 0);
  return difference === 0;
}

// ── strict field readers ──────────────────────────────────────────────────────────────────────────────────────────

function object(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('MALFORMED');
  return value as JsonObject;
}

/** The exact key set, nothing more or less. */
function exact(value: unknown, keys: readonly string[]): JsonObject {
  const raw = object(value);
  const actual = Object.keys(raw);
  if (actual.length !== keys.length || !keys.every(key => Object.prototype.hasOwnProperty.call(raw, key))) fail('MALFORMED');
  return raw;
}

function literal<T extends string | number>(value: unknown, expected: T): T {
  if (value !== expected) fail('MALFORMED');
  return expected;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) fail('MALFORMED');
  return value as T;
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') fail('MALFORMED');
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail('MALFORMED');
  return value;
}

function fingerprint(value: unknown): string {
  if (typeof value !== 'string' || !FINGERPRINT_RE.test(value)) fail('MALFORMED');
  return value;
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) fail('MALFORMED');
  return value;
}

function decimal(value: unknown): string {
  if (typeof value !== 'string' || !DECIMAL_RE.test(value)) fail('MALFORMED');
  return value;
}

/** Canonical unpadded base64url of exactly `length` bytes. Returns the text as given. */
function base64(value: unknown, length: number): string {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3)) fail('MALFORMED');
  let decoded: Uint8Array;
  try { decoded = decodeRemoteControlRelayBase64Url(value); } catch { fail('MALFORMED'); }
  if (decoded.length !== length) fail('MALFORMED');
  return value;
}

function base64Bytes(value: string): Bytes {
  return copy(decodeRemoteControlRelayBase64Url(value));
}

/** An uncompressed P-256 point (format only; `screenDeviceFingerprint` also proves it is on the curve). */
function p256Point(value: unknown): string {
  const text = base64(value, 65);
  if (base64Bytes(text)[0] !== 0x04) fail('MALFORMED');
  return text;
}

function isPrivateIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4 || !parts.every(part => /^(?:0|[1-9][0-9]{0,2})$/.test(part))) return false;
  const octets = parts.map(Number);
  if (!octets.every(octet => octet <= 255)) return false;
  return octets[0] === 10 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) || (octets[0] === 192 && octets[1] === 168);
}

/** Phase 1: `ws://<private IPv4>:<1024-65535>`, nothing else (no path, no name, no IPv6, no TLS scheme). */
export function parseScreenWorkroomOrigin(value: unknown): string {
  if (typeof value !== 'string') fail('MALFORMED');
  const match = ORIGIN_RE.exec(value);
  if (!match || !isPrivateIpv4(match[1]!)) fail('MALFORMED');
  const port = Number(match[2]);
  if (port < 1024 || port > 65_535) fail('MALFORMED');
  return value;
}

export function screenWorkroomOrigin(address: string, port: number): string {
  return parseScreenWorkroomOrigin(`ws://${address}:${port}`);
}

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail('MALFORMED');
  return value;
}

// ── identities and signed strings ─────────────────────────────────────────────────────────────────────────────────

/**
 * `ScreenControlIdentity.fingerprint` as lowercase hex: SHA-256 of the 65-byte X9.63 point. Null for anything that is not a
 * valid P-256 point, as the Swift side returns nil, so a malformed key can never match a registered row.
 */
export async function screenDeviceFingerprint(x963: Uint8Array): Promise<string | null> {
  if (x963.length !== 65 || x963[0] !== 0x04) return null;
  try {
    await crypto.subtle.importKey('raw', copy(x963), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  } catch {
    return null;
  }
  return hex(await sha256(x963));
}

/**
 * The relay `hostId` of this Mac's Screen-registered Workroom: fixed by the Screen identity, so the consent owner
 * `device:${hostId}:${controllerId}` survives a sidecar restart and changes with a reinstalled Screen identity.
 * A UUID-shaped value (version 8, RFC 4122 variant) so every relay id parser accepts it.
 */
export async function screenWorkroomHostId(macFingerprint: string): Promise<string> {
  const digest = await sha256(screenWorkroomLengthPrefixed([utf8(SCREEN_WORKROOM_DIRECT_LABELS.hostId), hexBytes(fingerprint(macFingerprint))]));
  const id = digest.slice(0, 16);
  id[6] = (id[6]! & 0x0f) | 0x80;
  id[8] = (id[8]! & 0x3f) | 0x80;
  const text = hex(id);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

/** base64url SHA-256 of the relay host key's X9.63 bytes — what the Screen CLI signs instead of the key. */
export async function screenWorkroomHostKeyHash(hostKey: string): Promise<string> {
  return encodeRemoteControlRelayBase64Url(await sha256(base64Bytes(p256Point(hostKey))));
}

export interface ScreenWorkroomStatementFields {
  clientEph: string;
  nonce: string;
  hostEph: string;
  hostId: string;
  origin: string;
  issuedAt: number;
  expiresAt: number;
}

function statementTimes(issuedAt: unknown, expiresAt: unknown): { issuedAt: number; expiresAt: number } {
  const issued = integer(issuedAt, 0, Number.MAX_SAFE_INTEGER);
  const expires = integer(expiresAt, 0, Number.MAX_SAFE_INTEGER);
  if (expires <= issued || expires - issued > SCREEN_WORKROOM_DIRECT_LIMITS.statementLifetimeMs) fail('MALFORMED');
  return { issuedAt: issued, expiresAt: expires };
}

/**
 * What the Mac's Screen identity signs, from the CLI input's `hostKeyHash` (base64url, 32 bytes):
 * LP(host label, clientEph, nonce, hostEph, utf8(hostId), hostKeyHash, utf8(origin), u64be(issuedAt), u64be(expiresAt)).
 */
export function screenWorkroomHostStatementBytesFromHash(input: ScreenWorkroomStatementFields & { hostKeyHash: string }): Bytes {
  const times = statementTimes(input.issuedAt, input.expiresAt);
  return screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.host),
    base64Bytes(base64(input.clientEph, 32)),
    base64Bytes(base64(input.nonce, 32)),
    base64Bytes(base64(input.hostEph, 32)),
    utf8(uuid(input.hostId)),
    base64Bytes(base64(input.hostKeyHash, 32)),
    utf8(parseScreenWorkroomOrigin(input.origin)),
    u64(times.issuedAt),
    u64(times.expiresAt),
  ]);
}

export async function screenWorkroomHostStatementBytes(input: ScreenWorkroomStatementFields & { hostKey: string }): Promise<Bytes> {
  return screenWorkroomHostStatementBytesFromHash({ ...input, hostKeyHash: await screenWorkroomHostKeyHash(input.hostKey) });
}

/**
 * Everything the phone saw before Face ID, hashed:
 * SHA-256(LP(transcript label, screenFp, clientEph, nonce, hostEph, utf8(hostId), hostKey, utf8(origin), u64be(issuedAt),
 * u64be(expiresAt), sig)). The channel keys and the authority signature are both bound to it.
 */
export async function screenWorkroomTranscriptHash(hello: ScreenWorkroomHello, challenge: ScreenWorkroomChallenge): Promise<Bytes> {
  const h = parseScreenWorkroomHello(hello), c = parseScreenWorkroomChallenge(challenge);
  return sha256(screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.transcript),
    hexBytes(h.screenFp),
    base64Bytes(h.clientEph),
    base64Bytes(h.nonce),
    base64Bytes(c.hostEph),
    utf8(c.hostId),
    base64Bytes(c.hostKey),
    utf8(c.origin),
    u64(c.issuedAt),
    u64(c.expiresAt),
    base64Bytes(c.sig),
  ]));
}

export interface ScreenWorkroomAuthorityFields {
  screenFp: string;
  transcriptHash: Uint8Array;
  hostId: string;
  hostKey: string;
  controllerKey: string;
  mode: ScreenWorkroomMode;
  sessionId: string | null;
}

function modeAndSession(mode: unknown, sessionId: unknown): { mode: ScreenWorkroomMode; sessionId: string | null } {
  const parsedMode = oneOf(mode, ['new', 'rebind'] as const);
  if (parsedMode === 'new') {
    if (sessionId !== null) fail('MALFORMED');
    return { mode: parsedMode, sessionId: null };
  }
  return { mode: parsedMode, sessionId: uuid(sessionId) };
}

/**
 * What the phone's Face ID key signs:
 * LP(authority label, screenFp, transcriptHash, utf8(hostId), SHA-256(hostKey), SHA-256(controllerKey), utf8(mode), utf8(sessionId or "")).
 */
export async function screenWorkroomAuthorityBytes(input: ScreenWorkroomAuthorityFields): Promise<Bytes> {
  if (input.transcriptHash.length !== 32) fail('MALFORMED');
  const binding = modeAndSession(input.mode, input.sessionId);
  return screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.authority),
    hexBytes(fingerprint(input.screenFp)),
    copy(input.transcriptHash),
    utf8(uuid(input.hostId)),
    await sha256(base64Bytes(p256Point(input.hostKey))),
    await sha256(base64Bytes(p256Point(input.controllerKey))),
    utf8(binding.mode),
    utf8(binding.sessionId ?? ''),
  ]);
}

/** ECDSA P-256 / SHA-256 over `data`; the signature is the 64-byte raw r‖s (CryptoKit `rawRepresentation`) in base64url. */
export async function verifyScreenWorkroomSignature(publicKeyX963: Uint8Array, data: Uint8Array, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', copy(publicKeyX963), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, base64Bytes(base64(signature, 64)), copy(data));
  } catch {
    return false;
  }
}

/**
 * What the Face ID device key signs, once, to bind a possession key to this Screen registration (cross-device approval):
 * LP(peer enroll label, screenFp, transcriptHash, utf8(hostId), SHA-256(hostKey), deviceFp, SHA-256(possessionKey)).
 */
export async function screenWorkroomPeerEnrollBytes(input: {
  screenFp: string; transcriptHash: Uint8Array; hostId: string; hostKey: string; deviceFp: string; possessionKey: string;
}): Promise<Bytes> {
  if (input.transcriptHash.length !== 32) fail('MALFORMED');
  return screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.peerEnroll),
    hexBytes(fingerprint(input.screenFp)),
    copy(input.transcriptHash),
    utf8(uuid(input.hostId)),
    await sha256(base64Bytes(p256Point(input.hostKey))),
    hexBytes(fingerprint(input.deviceFp)),
    await sha256(base64Bytes(p256Point(input.possessionKey))),
  ]);
}

/**
 * What the possession key (no biometrics) signs to open on another device's approval: LP(peer authority label, screenFp,
 * transcriptHash, utf8(hostId), SHA-256(hostKey), deviceFp, SHA-256(possessionKey), SHA-256(controllerKey), utf8(mode),
 * utf8(sessionId or "")). It proves this registered phone asks — never that a person approved; that is the approver's Face ID.
 */
export async function screenWorkroomPeerAuthorityBytes(input: {
  screenFp: string; transcriptHash: Uint8Array; hostId: string; hostKey: string; deviceFp: string; possessionKey: string;
  controllerKey: string; mode: ScreenWorkroomMode; sessionId: string | null;
}): Promise<Bytes> {
  if (input.transcriptHash.length !== 32) fail('MALFORMED');
  const binding = modeAndSession(input.mode, input.sessionId);
  return screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.peerAuthority),
    hexBytes(fingerprint(input.screenFp)),
    copy(input.transcriptHash),
    utf8(uuid(input.hostId)),
    await sha256(base64Bytes(p256Point(input.hostKey))),
    hexBytes(fingerprint(input.deviceFp)),
    await sha256(base64Bytes(p256Point(input.possessionKey))),
    await sha256(base64Bytes(p256Point(input.controllerKey))),
    utf8(binding.mode),
    utf8(binding.sessionId ?? ''),
  ]);
}

/**
 * The id of one open attempt that the approver's challenge names (its `workroomSessionId`): SHA-256(LP(peer open id label,
 * utf8(hostId), utf8(runId), transcriptHash, utf8(mode), utf8(sessionId or ""))) shaped like `screenWorkroomHostId` (UUID v8).
 * It commits the challenge to this Mac run, this exact connection and the session it opens; the Mac derives it again at consume.
 */
export async function screenWorkroomPeerOpenId(input: {
  hostId: string; runId: string; transcriptHash: Uint8Array; mode: ScreenWorkroomMode; sessionId: string | null;
}): Promise<string> {
  if (input.transcriptHash.length !== 32) fail('MALFORMED');
  const binding = modeAndSession(input.mode, input.sessionId);
  const digest = await sha256(screenWorkroomLengthPrefixed([
    utf8(SCREEN_WORKROOM_DIRECT_LABELS.peerOpenId), utf8(uuid(input.hostId)), utf8(uuid(input.runId)), copy(input.transcriptHash),
    utf8(binding.mode), utf8(binding.sessionId ?? ''),
  ]));
  const id = digest.slice(0, 16);
  id[6] = (id[6]! & 0x0f) | 0x80;
  id[8] = (id[8]! & 0x3f) | 0x80;
  const text = hex(id);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

// ── key agreement and the sealed channel ─────────────────────────────────────────────────────────────────────────

export interface ScreenWorkroomEphemeral {
  privateKey: CryptoKey;
  /** 32 bytes, public by design. */
  publicKey: Bytes;
}

/** One handshake's X25519 key. The private half cannot be exported. */
export async function generateScreenWorkroomEphemeral(): Promise<ScreenWorkroomEphemeral> {
  const pair = await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits']) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) as Bytes };
}

/** For the vectors and tests only: an ephemeral from a fixed 32-byte scalar. */
export async function importScreenWorkroomEphemeral(scalar: Uint8Array): Promise<ScreenWorkroomEphemeral> {
  if (scalar.length !== 32) fail('MALFORMED');
  const pkcs8 = concat(hexBytes('302e020100300506032b656e04220420'), scalar);
  const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, ['deriveBits']);
  const jwk = await crypto.subtle.exportKey('jwk', privateKey);
  pkcs8.fill(0);
  if (typeof jwk.x !== 'string') fail('KEY_AGREEMENT');
  return { privateKey, publicKey: base64Bytes(jwk.x) };
}

export interface ScreenWorkroomChannelKeys {
  phoneToMac: Bytes;
  macToPhone: Bytes;
}

/**
 * X25519(own private, peer public) → HKDF-SHA256(salt = the hello nonce, info = LP(channel label, transcriptHash), 64 bytes):
 * the first 32 bytes key phone→Mac, the last 32 Mac→phone. An all-zero shared secret (a small-order point) is refused.
 */
export async function deriveScreenWorkroomChannelKeys(input: {
  privateKey: CryptoKey;
  peerPublicKey: Uint8Array;
  nonce: Uint8Array;
  transcriptHash: Uint8Array;
}): Promise<ScreenWorkroomChannelKeys> {
  if (input.peerPublicKey.length !== 32 || input.nonce.length !== 32 || input.transcriptHash.length !== 32) fail('MALFORMED');
  let shared: Bytes;
  try {
    const peer = await crypto.subtle.importKey('raw', copy(input.peerPublicKey), { name: 'X25519' }, true, []);
    shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, input.privateKey, 256)) as Bytes;
  } catch {
    fail('KEY_AGREEMENT');
  }
  if (shared.every(byte => byte === 0)) fail('KEY_AGREEMENT');
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  shared.fill(0);
  const okm = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: copy(input.nonce),
    info: screenWorkroomLengthPrefixed([utf8(SCREEN_WORKROOM_DIRECT_LABELS.channel), copy(input.transcriptHash)]),
  }, material, 512));
  const keys = { phoneToMac: okm.slice(0, 32) as Bytes, macToPhone: okm.slice(32) as Bytes };
  okm.fill(0);
  return keys;
}

function frameNonce(header: Uint8Array): Bytes {
  const nonce = new Uint8Array(12);
  nonce.set(header, 4);
  return nonce as Bytes;
}

/**
 * One connection's sealed channel. A frame is u64be(counter) ‖ AES-256-GCM(ciphertext ‖ 16-byte tag), with the nonce
 * 0x00000000 ‖ u64be(counter) and the 8-byte header as additional data. Each direction counts from 0 and the receiver accepts
 * only the next counter — a reused, rewound or skipped counter, a bad tag or an oversized frame ends the channel for good.
 */
export class ScreenWorkroomDirectChannel {
  readonly #sendKey: CryptoKey;
  readonly #receiveKey: CryptoKey;
  #sendCounter: number;
  #receiveCounter = 0;
  #closed = false;

  private constructor(sendKey: CryptoKey, receiveKey: CryptoKey, firstSendCounter: number) {
    this.#sendKey = sendKey;
    this.#receiveKey = receiveKey;
    this.#sendCounter = firstSendCounter;
  }

  /**
   * `role` is this end. The raw keys are imported as non-extractable AES-GCM keys and then wiped.
   * `firstSendCounter` exists only so a test can reach the counter limit.
   */
  static async create(role: 'phone' | 'mac', keys: { phoneToMac: Uint8Array; macToPhone: Uint8Array }, options: { firstSendCounter?: number } = {}): Promise<ScreenWorkroomDirectChannel> {
    if (keys.phoneToMac.length !== 32 || keys.macToPhone.length !== 32) fail('MALFORMED');
    const importKey = (raw: Uint8Array, usage: KeyUsage) => crypto.subtle.importKey('raw', copy(raw), { name: 'AES-GCM' }, false, [usage]);
    const [send, receive] = role === 'phone' ? [keys.phoneToMac, keys.macToPhone] : [keys.macToPhone, keys.phoneToMac];
    const channel = new ScreenWorkroomDirectChannel(await importKey(send, 'encrypt'), await importKey(receive, 'decrypt'),
      integer(options.firstSendCounter ?? 0, 0, SCREEN_WORKROOM_DIRECT_LIMITS.maxFrameCounter));
    keys.phoneToMac.fill(0);
    keys.macToPhone.fill(0);
    return channel;
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    this.#closed = true;
  }

  async seal(plaintext: Uint8Array): Promise<Bytes> {
    if (this.#closed) fail('CHANNEL_CLOSED');
    if (plaintext.length > SCREEN_WORKROOM_DIRECT_LIMITS.maxPlaintextBytes) fail('FRAME_TOO_LARGE');
    if (this.#sendCounter > SCREEN_WORKROOM_DIRECT_LIMITS.maxFrameCounter) {
      this.#closed = true;
      fail('COUNTER_EXHAUSTED');
    }
    // Reserved before the first await, so overlapping calls can never share a nonce.
    const header = u64(this.#sendCounter);
    this.#sendCounter += 1;
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: frameNonce(header), additionalData: header, tagLength: 128 },
      this.#sendKey, copy(plaintext));
    if (this.#closed) fail('CHANNEL_CLOSED');
    return concat(header, new Uint8Array(body));
  }

  async open(frame: Uint8Array): Promise<Bytes> {
    if (this.#closed) fail('CHANNEL_CLOSED');
    if (frame.length < 8 + 16 || frame.length > 8 + SCREEN_WORKROOM_DIRECT_LIMITS.maxPlaintextBytes + 16) {
      this.#closed = true;
      fail('FRAME_TOO_LARGE');
    }
    const header = copy(frame.subarray(0, 8));
    const counter = new DataView(header.buffer).getBigUint64(0);
    if (counter !== BigInt(this.#receiveCounter)) {
      this.#closed = true;
      fail('FRAME_COUNTER');
    }
    this.#receiveCounter += 1;
    let plaintext: ArrayBuffer;
    try {
      plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: frameNonce(header), additionalData: header, tagLength: 128 },
        this.#receiveKey, copy(frame.subarray(8)));
    } catch {
      this.#closed = true;
      fail('FRAME_AUTH');
    }
    if (this.#closed) fail('CHANNEL_CLOSED');
    return new Uint8Array(plaintext) as Bytes;
  }
}

// ── messages ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ScreenWorkroomHello {
  type: 'screen-workroom.hello';
  v: 1;
  /** The Mac this phone registered with (lowercase hex). */
  screenFp: string;
  /** X25519, base64url 32 bytes. */
  clientEph: string;
  /** base64url 32 bytes, fresh per connection. */
  nonce: string;
}

export interface ScreenWorkroomChallenge {
  type: 'screen-workroom.challenge';
  v: 1;
  hostEph: string;
  hostId: string;
  /** The memory-only relay host key, X9.63 base64url. */
  hostKey: string;
  origin: string;
  issuedAt: number;
  expiresAt: number;
  /** The Screen identity's signature over the host statement. */
  sig: string;
}

export interface ScreenWorkroomUnavailable {
  type: 'screen-workroom.unavailable';
  v: 1;
  reason: ScreenWorkroomUnavailableReason;
}

export interface ScreenWorkroomPrecheck {
  type: 'screen-workroom.precheck';
  deviceFp: string;
}

export type ScreenWorkroomPrecheckResult =
  | { type: 'screen-workroom.precheck.result'; ok: true; reason: null | 'held' }
  | { type: 'screen-workroom.precheck.result'; ok: false; reason: ScreenWorkroomPrecheckRefusal };

export interface ScreenWorkroomAuthorize {
  type: 'screen-workroom.authorize';
  /** The Secure Enclave device key, X9.63 base64url; its fingerprint must equal the precheck's `deviceFp`. */
  deviceKey: string;
  /** The portal's relay controller key (X9.63 base64url); the claim must present this exact key. */
  controllerKey: string;
  mode: ScreenWorkroomMode;
  sessionId: string | null;
  sig: string;
}

/** A relay pairing bootstrap without `schemaVersion`/`supabase`: what the portal's controller claims, within two minutes, once. */
export interface ScreenWorkroomPairing {
  hostId: string;
  pairingId: string;
  pairingSecret: string;
  hostPublicKey: string;
  expiresAt: string;
}

export interface ScreenWorkroomPolicy {
  readOnly: boolean;
  idleMs: number;
  absoluteMs: number;
}

export type ScreenWorkroomAuthorized =
  | { type: 'screen-workroom.authorized'; mode: 'new'; pairing: ScreenWorkroomPairing; sessionId: null; resumeToken: string; policy: ScreenWorkroomPolicy }
  | { type: 'screen-workroom.authorized'; mode: 'rebind'; pairing: null; sessionId: string; resumeToken: string; policy: ScreenWorkroomPolicy };

export interface ScreenWorkroomResume {
  type: 'screen-workroom.resume';
  deviceFp: string;
  sessionId: string;
  /** Native memory only, rotated by every `resumed`. Never handed to the portal. */
  resumeToken: string;
}

export interface ScreenWorkroomResumed {
  type: 'screen-workroom.resumed';
  sessionId: string;
  resumeToken: string;
  policy: ScreenWorkroomPolicy;
}

export interface ScreenWorkroomRefused {
  type: 'screen-workroom.refused';
  reason: ScreenWorkroomRefusalReason;
}

export interface ScreenWorkroomEnded {
  type: 'screen-workroom.ended';
  reason: ScreenWorkroomEndedReason;
}

export const SCREEN_WORKROOM_RPC_METHODS = Object.freeze(['claim', 'status', 'send', 'receive', 'ack', 'revoke'] as const);
export type ScreenWorkroomRpcMethod = typeof SCREEN_WORKROOM_RPC_METHODS[number];

interface SessionRef { hostId: string; sessionId: string }
export type ScreenWorkroomRpcParams = {
  claim: { pairingId: string; pairingSecret: string; controllerName: string; controllerPublicKey: string };
  status: SessionRef;
  send: SessionRef & { envelope: RemoteControlRelayEnvelope };
  receive: SessionRef & { afterRelaySequence: string };
  ack: SessionRef & { throughRelaySequence: string };
  revoke: SessionRef;
};
export type ScreenWorkroomRpcResults = {
  claim: RemoteControlRelayClaimResult;
  status: RemoteControlRelayControllerSessionStatus;
  send: null;
  receive: Array<{ relaySequence: string; envelope: RemoteControlRelayEnvelope }>;
  ack: null;
  revoke: null;
};

export type ScreenWorkroomRpcRequest = {
  [M in ScreenWorkroomRpcMethod]: { type: 'screen-workroom.rpc'; id: number; method: M; params: ScreenWorkroomRpcParams[M] }
}[ScreenWorkroomRpcMethod];

export type ScreenWorkroomRpcResponse =
  | { type: 'screen-workroom.rpc.result'; id: number; ok: true; result: unknown }
  | { type: 'screen-workroom.rpc.result'; id: number; ok: false; error: { code: string } };

// ── cross-device approval (2026-12-17, docs/claude/screen-workroom.md 「다른 기기에서 승인」) ──────────────────────────
// Sent only by a phone that knows them, only after an accepted precheck. An older Mac closes on any of them (1002), which the
// phone reads as 「this Mac cannot do it」; an older phone never sends one, so it never sees the replies.

/** Phone → Mac: does this Mac have an approver for me, and is my possession key (its SHA-256, hex) the one it bound? */
export interface ScreenWorkroomPeerQuery {
  type: 'screen-workroom.peer.query';
  possessionKeyHash: string | null;
}

/** Mac → phone, then the Mac closes 1000. `approvers`: at least one designated approver device is reachable now. */
export interface ScreenWorkroomPeerInfo {
  type: 'screen-workroom.peer.info';
  approvers: boolean;
  enrolled: boolean;
}

/**
 * Phone → Mac: bind a non-biometric possession key to this Screen registration. `sig` is the Face ID device key's signature
 * over `screenWorkroomPeerEnrollBytes` — the one local Face ID the feature can never skip.
 */
export interface ScreenWorkroomPeerEnroll {
  type: 'screen-workroom.peer.enroll';
  deviceKey: string;
  possessionKey: string;
  sig: string;
}

/** Mac → phone, then the Mac closes 1000. */
export interface ScreenWorkroomPeerEnrolled {
  type: 'screen-workroom.peer.enrolled';
}

/** Phone → Mac: open (new or rebind) on another device's approval; `sig` is the possession key's, over the peer authority. */
export interface ScreenWorkroomPeerAuthorize {
  type: 'screen-workroom.peer.authorize';
  possessionKey: string;
  controllerKey: string;
  mode: ScreenWorkroomMode;
  sessionId: string | null;
  sig: string;
}

/** Mac → phone: the request is out to `approvers` designated devices until `expiresAt`; `authorized` or `refused` follows. */
export interface ScreenWorkroomPeerPending {
  type: 'screen-workroom.peer.pending';
  expiresAt: number;
  approvers: number;
}

export type ScreenWorkroomPeerMessage =
  | ScreenWorkroomPeerQuery | ScreenWorkroomPeerInfo | ScreenWorkroomPeerEnroll | ScreenWorkroomPeerEnrolled
  | ScreenWorkroomPeerAuthorize | ScreenWorkroomPeerPending;

// ── the app workspace from a registered Mac (2026-12-17, docs/claude/screen-workroom.md 「등록된 Mac에서 앱 작업 공간 받기」) ──
// A phone that kept only the https web portal has no app (bundled) workspace, so no Screen Workroom card. It asks the Mac it is
// Screen-registered with, over this channel — authenticated by the Mac's pinned Screen key, never the page — for the same PUBLIC
// values the Mac's phone-connection QR carries. No secret moves: no pairing, no session, no Face ID. An older Mac closes 1002.

/** Phone → Mac, after an accepted precheck: the app workspace this Mac's phone-connection QR would name. */
export interface ScreenWorkroomWorkspaceQuery {
  type: 'screen-workroom.workspace.query';
}

/** The public values of a phone-connection QR: https origins without a path, and an anon/publishable key (never service_role). */
export interface ScreenWorkroomAppWorkspace {
  portalOrigin: string;
  supabaseUrl: string;
  anonKey: string;
}

/** Mac → phone, then the Mac closes 1000. `workspace` is null when this Mac has no public Supabase project set up. */
export interface ScreenWorkroomWorkspaceInfo {
  type: 'screen-workroom.workspace.info';
  workspace: ScreenWorkroomAppWorkspace | null;
}

export type ScreenWorkroomSealedMessage =
  | ScreenWorkroomPrecheck | ScreenWorkroomPrecheckResult | ScreenWorkroomAuthorize | ScreenWorkroomAuthorized
  | ScreenWorkroomResume | ScreenWorkroomResumed | ScreenWorkroomRefused | ScreenWorkroomEnded
  | ScreenWorkroomRpcRequest | ScreenWorkroomRpcResponse | ScreenWorkroomPeerMessage
  | ScreenWorkroomWorkspaceQuery | ScreenWorkroomWorkspaceInfo;

export type ScreenWorkroomMessage = ScreenWorkroomHello | ScreenWorkroomChallenge | ScreenWorkroomUnavailable | ScreenWorkroomSealedMessage;

export function parseScreenWorkroomHello(value: unknown): ScreenWorkroomHello {
  const raw = exact(value, ['type', 'v', 'screenFp', 'clientEph', 'nonce']);
  return {
    type: literal(raw.type, 'screen-workroom.hello'),
    v: literal(raw.v, SCREEN_WORKROOM_DIRECT_VERSION),
    screenFp: fingerprint(raw.screenFp),
    clientEph: base64(raw.clientEph, 32),
    nonce: base64(raw.nonce, 32),
  };
}

export function parseScreenWorkroomChallenge(value: unknown): ScreenWorkroomChallenge {
  const raw = exact(value, ['type', 'v', 'hostEph', 'hostId', 'hostKey', 'origin', 'issuedAt', 'expiresAt', 'sig']);
  const times = statementTimes(raw.issuedAt, raw.expiresAt);
  return {
    type: literal(raw.type, 'screen-workroom.challenge'),
    v: literal(raw.v, SCREEN_WORKROOM_DIRECT_VERSION),
    hostEph: base64(raw.hostEph, 32),
    hostId: uuid(raw.hostId),
    hostKey: p256Point(raw.hostKey),
    origin: parseScreenWorkroomOrigin(raw.origin),
    issuedAt: times.issuedAt,
    expiresAt: times.expiresAt,
    sig: base64(raw.sig, 64),
  };
}

export function parseScreenWorkroomUnavailable(value: unknown): ScreenWorkroomUnavailable {
  const raw = exact(value, ['type', 'v', 'reason']);
  return {
    type: literal(raw.type, 'screen-workroom.unavailable'),
    v: literal(raw.v, SCREEN_WORKROOM_DIRECT_VERSION),
    reason: oneOf(raw.reason, SCREEN_WORKROOM_UNAVAILABLE_REASONS),
  };
}

export function parseScreenWorkroomPrecheck(value: unknown): ScreenWorkroomPrecheck {
  const raw = exact(value, ['type', 'deviceFp']);
  return { type: literal(raw.type, 'screen-workroom.precheck'), deviceFp: fingerprint(raw.deviceFp) };
}

export function parseScreenWorkroomPrecheckResult(value: unknown): ScreenWorkroomPrecheckResult {
  const raw = exact(value, ['type', 'ok', 'reason']);
  const type = literal(raw.type, 'screen-workroom.precheck.result');
  if (bool(raw.ok)) {
    if (raw.reason !== null && raw.reason !== 'held') fail('MALFORMED');
    return { type, ok: true, reason: raw.reason };
  }
  return { type, ok: false, reason: oneOf(raw.reason, PRECHECK_REFUSALS) };
}

export function parseScreenWorkroomAuthorize(value: unknown): ScreenWorkroomAuthorize {
  const raw = exact(value, ['type', 'deviceKey', 'controllerKey', 'mode', 'sessionId', 'sig']);
  const binding = modeAndSession(raw.mode, raw.sessionId);
  return {
    type: literal(raw.type, 'screen-workroom.authorize'),
    deviceKey: p256Point(raw.deviceKey),
    controllerKey: p256Point(raw.controllerKey),
    mode: binding.mode,
    sessionId: binding.sessionId,
    sig: base64(raw.sig, 64),
  };
}

export function parseScreenWorkroomPolicy(value: unknown): ScreenWorkroomPolicy {
  const raw = exact(value, ['readOnly', 'idleMs', 'absoluteMs']);
  return {
    readOnly: bool(raw.readOnly),
    idleMs: integer(raw.idleMs, 1, SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs),
    absoluteMs: integer(raw.absoluteMs, 1, SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs),
  };
}

/** `now`, when given, also refuses a pairing that would outlive the two-minute claim window. */
export function parseScreenWorkroomPairing(value: unknown, now?: number): ScreenWorkroomPairing {
  const raw = exact(value, ['hostId', 'pairingId', 'pairingSecret', 'hostPublicKey', 'expiresAt']);
  let pairingId: string, expiresAt: string;
  try {
    pairingId = normalizeRemoteControlRelayId(raw.pairingId, 'pairingId');
    expiresAt = normalizeRemoteControlRelayExpiry(raw.expiresAt);
  } catch {
    fail('MALFORMED');
  }
  if (now !== undefined && Date.parse(expiresAt) > now + SCREEN_WORKROOM_DIRECT_LIMITS.pairingTtlMs + SCREEN_WORKROOM_DIRECT_LIMITS.phoneClockSkewMs) fail('MALFORMED');
  return {
    hostId: uuid(raw.hostId),
    pairingId,
    pairingSecret: base64(raw.pairingSecret, 32),
    hostPublicKey: p256Point(raw.hostPublicKey),
    expiresAt,
  };
}

/** `now`, when given, also refuses a pairing that would outlive the two-minute claim window. */
export function parseScreenWorkroomAuthorized(value: unknown, options: { now?: number } = {}): ScreenWorkroomAuthorized {
  const raw = exact(value, ['type', 'mode', 'pairing', 'sessionId', 'resumeToken', 'policy']);
  const type = literal(raw.type, 'screen-workroom.authorized');
  const resumeToken = base64(raw.resumeToken, 32);
  const policy = parseScreenWorkroomPolicy(raw.policy);
  const mode = oneOf(raw.mode, ['new', 'rebind'] as const);
  if (mode === 'new') {
    if (raw.sessionId !== null) fail('MALFORMED');
    return { type, mode, pairing: parseScreenWorkroomPairing(raw.pairing, options.now), sessionId: null, resumeToken, policy };
  }
  if (raw.pairing !== null) fail('MALFORMED');
  return { type, mode, pairing: null, sessionId: uuid(raw.sessionId), resumeToken, policy };
}

export function parseScreenWorkroomResume(value: unknown): ScreenWorkroomResume {
  const raw = exact(value, ['type', 'deviceFp', 'sessionId', 'resumeToken']);
  return {
    type: literal(raw.type, 'screen-workroom.resume'),
    deviceFp: fingerprint(raw.deviceFp),
    sessionId: uuid(raw.sessionId),
    resumeToken: base64(raw.resumeToken, 32),
  };
}

export function parseScreenWorkroomResumed(value: unknown): ScreenWorkroomResumed {
  const raw = exact(value, ['type', 'sessionId', 'resumeToken', 'policy']);
  return {
    type: literal(raw.type, 'screen-workroom.resumed'),
    sessionId: uuid(raw.sessionId),
    resumeToken: base64(raw.resumeToken, 32),
    policy: parseScreenWorkroomPolicy(raw.policy),
  };
}

export function parseScreenWorkroomRefused(value: unknown): ScreenWorkroomRefused {
  const raw = exact(value, ['type', 'reason']);
  return { type: literal(raw.type, 'screen-workroom.refused'), reason: oneOf(raw.reason, SCREEN_WORKROOM_REFUSAL_REASONS) };
}

export function parseScreenWorkroomEnded(value: unknown): ScreenWorkroomEnded {
  const raw = exact(value, ['type', 'reason']);
  return { type: literal(raw.type, 'screen-workroom.ended'), reason: oneOf(raw.reason, SCREEN_WORKROOM_ENDED_REASONS) };
}

function sessionRef(raw: JsonObject): SessionRef {
  return { hostId: uuid(raw.hostId), sessionId: uuid(raw.sessionId) };
}

function relayEnvelope(value: unknown): RemoteControlRelayEnvelope {
  try {
    return parseRemoteControlRelayEnvelope(value);
  } catch {
    fail('MALFORMED');
  }
}

function rpcParams<M extends ScreenWorkroomRpcMethod>(method: M, value: unknown): ScreenWorkroomRpcParams[M] {
  switch (method) {
    case 'claim': {
      const raw = exact(value, ['pairingId', 'pairingSecret', 'controllerName', 'controllerPublicKey']);
      let pairingId: string;
      try { pairingId = normalizeRemoteControlRelayId(raw.pairingId, 'pairingId'); } catch { fail('MALFORMED'); }
      return {
        pairingId,
        pairingSecret: base64(raw.pairingSecret, 32),
        controllerName: boundedText(raw.controllerName, 80),
        controllerPublicKey: p256Point(raw.controllerPublicKey),
      } as ScreenWorkroomRpcParams[M];
    }
    case 'status':
    case 'revoke':
      return sessionRef(exact(value, ['hostId', 'sessionId'])) as ScreenWorkroomRpcParams[M];
    case 'send': {
      const raw = exact(value, ['hostId', 'sessionId', 'envelope']);
      const ref = sessionRef(raw);
      const envelope = relayEnvelope(raw.envelope);
      if (envelope.sessionId !== ref.sessionId) fail('MALFORMED');
      return { ...ref, envelope } as ScreenWorkroomRpcParams[M];
    }
    case 'receive': {
      const raw = exact(value, ['hostId', 'sessionId', 'afterRelaySequence']);
      return { ...sessionRef(raw), afterRelaySequence: decimal(raw.afterRelaySequence) } as ScreenWorkroomRpcParams[M];
    }
    case 'ack': {
      const raw = exact(value, ['hostId', 'sessionId', 'throughRelaySequence']);
      return { ...sessionRef(raw), throughRelaySequence: decimal(raw.throughRelaySequence) } as ScreenWorkroomRpcParams[M];
    }
  }
  return fail('MALFORMED');
}

export function parseScreenWorkroomRpcRequest(value: unknown): ScreenWorkroomRpcRequest {
  const raw = exact(value, ['type', 'id', 'method', 'params']);
  literal(raw.type, 'screen-workroom.rpc');
  const method = oneOf(raw.method, SCREEN_WORKROOM_RPC_METHODS);
  return { type: 'screen-workroom.rpc', id: integer(raw.id, 1, Number.MAX_SAFE_INTEGER), method, params: rpcParams(method, raw.params) } as ScreenWorkroomRpcRequest;
}

/** The response envelope only; `parseScreenWorkroomRpcResult` checks `result` against the method that was asked. */
export function parseScreenWorkroomRpcResponse(value: unknown): ScreenWorkroomRpcResponse {
  const raw = object(value);
  const ok = bool(raw.ok);
  const body = exact(raw, ['type', 'id', 'ok', ok ? 'result' : 'error']);
  const type = literal(body.type, 'screen-workroom.rpc.result');
  const id = integer(body.id, 1, Number.MAX_SAFE_INTEGER);
  if (ok) return { type, id, ok: true, result: body.result };
  const error = exact(body.error, ['code']);
  if (typeof error.code !== 'string' || !ERROR_CODE_RE.test(error.code)) fail('MALFORMED');
  return { type, id, ok: false, error: { code: error.code } };
}

function iso(value: unknown): string {
  try { return normalizeRemoteControlRelayExpiry(value); } catch { fail('MALFORMED'); }
}

export function parseScreenWorkroomRpcResult<M extends ScreenWorkroomRpcMethod>(method: M, value: unknown): ScreenWorkroomRpcResults[M] {
  switch (method) {
    case 'claim': {
      const raw = exact(value, ['sessionId', 'controllerId', 'hostId', 'hostName', 'hostPublicKey', 'hostPublicKeyFingerprint', 'approvalState', 'expiresAt']);
      return {
        sessionId: uuid(raw.sessionId),
        controllerId: uuid(raw.controllerId),
        hostId: uuid(raw.hostId),
        hostName: boundedText(raw.hostName, 80),
        hostPublicKey: p256Point(raw.hostPublicKey),
        hostPublicKeyFingerprint: base64(raw.hostPublicKeyFingerprint, 32),
        approvalState: literal(raw.approvalState, 'pending'),
        expiresAt: iso(raw.expiresAt),
      } as ScreenWorkroomRpcResults[M];
    }
    case 'status': {
      const raw = exact(value, ['sessionId', 'controllerId', 'approvalState', 'hostEnabled', 'hostExpiresAt', 'sessionExpiresAt', 'revokedAt', 'hostLastSeenAt']);
      return {
        sessionId: uuid(raw.sessionId),
        controllerId: uuid(raw.controllerId),
        approvalState: oneOf(raw.approvalState, ['pending', 'approved', 'revoked'] as const),
        hostEnabled: bool(raw.hostEnabled),
        hostExpiresAt: iso(raw.hostExpiresAt),
        sessionExpiresAt: iso(raw.sessionExpiresAt),
        revokedAt: raw.revokedAt === null ? null : iso(raw.revokedAt),
        hostLastSeenAt: raw.hostLastSeenAt === null ? null : iso(raw.hostLastSeenAt),
      } as ScreenWorkroomRpcResults[M];
    }
    case 'receive': {
      if (!Array.isArray(value) || value.length > SCREEN_WORKROOM_DIRECT_LIMITS.maxRpcReceiveRows) fail('MALFORMED');
      return value.map(row => {
        const raw = exact(row, ['relaySequence', 'envelope']);
        return { relaySequence: decimal(raw.relaySequence), envelope: relayEnvelope(raw.envelope) };
      }) as ScreenWorkroomRpcResults[M];
    }
    case 'send':
    case 'ack':
    case 'revoke':
      if (value !== null) fail('MALFORMED');
      return null as ScreenWorkroomRpcResults[M];
  }
  return fail('MALFORMED');
}

export function parseScreenWorkroomPeerQuery(value: unknown): ScreenWorkroomPeerQuery {
  const raw = exact(value, ['type', 'possessionKeyHash']);
  return { type: literal(raw.type, 'screen-workroom.peer.query'),
    possessionKeyHash: raw.possessionKeyHash === null ? null : fingerprint(raw.possessionKeyHash) };
}

export function parseScreenWorkroomPeerInfo(value: unknown): ScreenWorkroomPeerInfo {
  const raw = exact(value, ['type', 'approvers', 'enrolled']);
  return { type: literal(raw.type, 'screen-workroom.peer.info'), approvers: bool(raw.approvers), enrolled: bool(raw.enrolled) };
}

export function parseScreenWorkroomPeerEnroll(value: unknown): ScreenWorkroomPeerEnroll {
  const raw = exact(value, ['type', 'deviceKey', 'possessionKey', 'sig']);
  return { type: literal(raw.type, 'screen-workroom.peer.enroll'), deviceKey: p256Point(raw.deviceKey),
    possessionKey: p256Point(raw.possessionKey), sig: base64(raw.sig, 64) };
}

export function parseScreenWorkroomPeerEnrolled(value: unknown): ScreenWorkroomPeerEnrolled {
  const raw = exact(value, ['type']);
  return { type: literal(raw.type, 'screen-workroom.peer.enrolled') };
}

export function parseScreenWorkroomPeerAuthorize(value: unknown): ScreenWorkroomPeerAuthorize {
  const raw = exact(value, ['type', 'possessionKey', 'controllerKey', 'mode', 'sessionId', 'sig']);
  const binding = modeAndSession(raw.mode, raw.sessionId);
  return { type: literal(raw.type, 'screen-workroom.peer.authorize'), possessionKey: p256Point(raw.possessionKey),
    controllerKey: p256Point(raw.controllerKey), mode: binding.mode, sessionId: binding.sessionId, sig: base64(raw.sig, 64) };
}

/** The most approver devices one request goes to (`WorkroomPeerApprovalHost`'s group limit). */
export const SCREEN_WORKROOM_PEER_MAX_APPROVERS = 8;

export function parseScreenWorkroomPeerPending(value: unknown): ScreenWorkroomPeerPending {
  const raw = exact(value, ['type', 'expiresAt', 'approvers']);
  return { type: literal(raw.type, 'screen-workroom.peer.pending'), expiresAt: integer(raw.expiresAt, 1, Number.MAX_SAFE_INTEGER),
    approvers: integer(raw.approvers, 1, SCREEN_WORKROOM_PEER_MAX_APPROVERS) };
}

/** The phone app's `BundledPortalConfig` rules: https origins without a path, a public key of 20–1024 characters. */
export function parseScreenWorkroomAppWorkspace(value: unknown): ScreenWorkroomAppWorkspace {
  const raw = exact(value, ['portalOrigin', 'supabaseUrl', 'anonKey']);
  if (!isPhoneConnectHttpsOrigin(raw.portalOrigin) || !isPhoneConnectHttpsOrigin(raw.supabaseUrl)) fail('MALFORMED');
  const key = raw.anonKey;
  if (typeof key !== 'string' || key.length < 20 || key.length > 1024 || key !== key.trim() || !isPublicSupabaseClientKey(key)) fail('MALFORMED');
  return { portalOrigin: raw.portalOrigin as string, supabaseUrl: raw.supabaseUrl as string, anonKey: key as string };
}

export function parseScreenWorkroomWorkspaceQuery(value: unknown): ScreenWorkroomWorkspaceQuery {
  const raw = exact(value, ['type']);
  return { type: literal(raw.type, 'screen-workroom.workspace.query') };
}

export function parseScreenWorkroomWorkspaceInfo(value: unknown): ScreenWorkroomWorkspaceInfo {
  const raw = exact(value, ['type', 'workspace']);
  return { type: literal(raw.type, 'screen-workroom.workspace.info'),
    workspace: raw.workspace === null ? null : parseScreenWorkroomAppWorkspace(raw.workspace) };
}

// ── the app workspace off the Mac's Wi‑Fi (2026-12-17): a statement signed with the Mac's Screen identity ─────────────

/**
 * The same three public values as `workspace.info`, signed by this Mac's Screen identity (the key the phone pinned at Screen
 * registration) through the codesign-verified Screen CLI `--workspace-statement`. Whatever carries it — the web portal page
 * and its relay session — is untrusted: the phone checks the signature against its own pinned key and the nonce it chose.
 */
/** The read-only mobile workspace action that carries it (src/mobileWorkspaceProtocol.ts). Versioned by name: an older Mac's
 *  strict request check refuses it (「모바일 작업 요청 형식이 올바르지 않습니다.」) and the phone says the Mac needs an update. */
export const SCREEN_APP_WORKSPACE_ACTION = 'app-workspace.statement' as const;
export const SCREEN_APP_WORKSPACE_STATEMENT_LABEL = 'AgentsToZ Workroom app workspace statement v1' as const;
/** `expiresAt - issuedAt` at most; the Screen CLI refuses an `issuedAt` more than 5 s from its own clock. */
export const SCREEN_APP_WORKSPACE_STATEMENT_LIFETIME_MS = 300_000;
export const SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG = '--workspace-statement' as const;
/** Info.plist key of a Screen that knows the flag. An older Screen opens its menu app for any unknown flag: never run it there. */
export const SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY = 'AgentsToZWorkspaceStatement' as const;
export const SCREEN_APP_WORKSPACE_STATEMENT_REFUSALS = Object.freeze(['no-identity', 'clock', 'lifetime', 'no-enabled-phone', 'malformed'] as const);
export type ScreenAppWorkspaceStatementRefusal = typeof SCREEN_APP_WORKSPACE_STATEMENT_REFUSALS[number];
/** Why the Mac sent no statement: no public data project, no usable Screen, a Screen from before the flag, no phone with Workroom on. */
export const SCREEN_APP_WORKSPACE_UNAVAILABLE = Object.freeze(['no-workspace', 'screen-unavailable', 'screen-outdated', 'no-enabled-phone'] as const);
export type ScreenAppWorkspaceUnavailable = typeof SCREEN_APP_WORKSPACE_UNAVAILABLE[number];

export interface ScreenAppWorkspaceStatement extends ScreenWorkroomAppWorkspace {
  v: 1;
  /** The Screen identity fingerprint (hex) that signed. */
  macFp: string;
  /** The phone's own 32 random bytes, base64url. */
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  sig: string;
}
export type ScreenAppWorkspaceAnswer = ScreenAppWorkspaceStatement | { v: 1; unavailable: ScreenAppWorkspaceUnavailable };

/** The phone's nonce: canonical base64url of 32 bytes. */
export function parseScreenAppWorkspaceNonce(value: unknown): string {
  return base64(value, 32);
}

function appWorkspaceTimes(issuedAt: unknown, expiresAt: unknown): { issuedAt: number; expiresAt: number } {
  const issued = integer(issuedAt, 1, Number.MAX_SAFE_INTEGER), expires = integer(expiresAt, 1, Number.MAX_SAFE_INTEGER);
  if (expires <= issued || expires - issued > SCREEN_APP_WORKSPACE_STATEMENT_LIFETIME_MS) fail('MALFORMED');
  return { issuedAt: issued, expiresAt: expires };
}

/** LP(label, macFp, nonce, utf8(portalOrigin), utf8(supabaseUrl), utf8(anonKey), u64be(issuedAt), u64be(expiresAt)). */
export function screenAppWorkspaceStatementBytes(input: Omit<ScreenAppWorkspaceStatement, 'v' | 'sig'>): Bytes {
  const workspace = parseScreenWorkroomAppWorkspace({ portalOrigin: input.portalOrigin, supabaseUrl: input.supabaseUrl, anonKey: input.anonKey });
  const times = appWorkspaceTimes(input.issuedAt, input.expiresAt);
  return screenWorkroomLengthPrefixed([
    utf8(SCREEN_APP_WORKSPACE_STATEMENT_LABEL),
    hexBytes(fingerprint(input.macFp)),
    base64Bytes(parseScreenAppWorkspaceNonce(input.nonce)),
    utf8(workspace.portalOrigin), utf8(workspace.supabaseUrl), utf8(workspace.anonKey),
    u64(times.issuedAt), u64(times.expiresAt),
  ]);
}

export function parseScreenAppWorkspaceStatement(value: unknown): ScreenAppWorkspaceStatement {
  const raw = exact(value, ['v', 'macFp', 'nonce', 'portalOrigin', 'supabaseUrl', 'anonKey', 'issuedAt', 'expiresAt', 'sig']);
  literal(raw.v, 1);
  const workspace = parseScreenWorkroomAppWorkspace({ portalOrigin: raw.portalOrigin, supabaseUrl: raw.supabaseUrl, anonKey: raw.anonKey });
  const times = appWorkspaceTimes(raw.issuedAt, raw.expiresAt);
  return { v: 1, macFp: fingerprint(raw.macFp), nonce: parseScreenAppWorkspaceNonce(raw.nonce), ...workspace, ...times, sig: base64(raw.sig, 64) };
}

/** What a Mac answers `app-workspace.statement` with (src/mobileWorkspaceProtocol.ts): a statement or why there is none. */
export function parseScreenAppWorkspaceAnswer(value: unknown): ScreenAppWorkspaceAnswer {
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  if (keys.includes('unavailable')) {
    const raw = exact(value, ['v', 'unavailable']);
    literal(raw.v, 1);
    return { v: 1, unavailable: oneOf(raw.unavailable, SCREEN_APP_WORKSPACE_UNAVAILABLE) };
  }
  return parseScreenAppWorkspaceStatement(value);
}

/**
 * The phone's check (Swift `ScreenAppWorkspaceStatement.verify` is the shipping one; this is its TS twin for the shared
 * vectors): the signer is the pinned Mac, the nonce is ours, the statement is current, the signature holds.
 */
export async function verifyScreenAppWorkspaceStatement(input: {
  statement: unknown; macPublicKeyX963: Uint8Array; nonce: string; now: number;
}): Promise<ScreenWorkroomAppWorkspace> {
  const statement = parseScreenAppWorkspaceStatement(input.statement);
  if (statement.macFp !== hex(await sha256(input.macPublicKeyX963))) fail('MAC_MISMATCH');
  if (statement.nonce !== input.nonce) fail('SIGNATURE');
  const skew = SCREEN_WORKROOM_DIRECT_LIMITS.phoneClockSkewMs;
  if (input.now + skew < statement.issuedAt || input.now - skew >= statement.expiresAt) fail('STATEMENT_TIME');
  if (!await verifyScreenWorkroomSignature(input.macPublicKeyX963, screenAppWorkspaceStatementBytes(statement), statement.sig)) fail('SIGNATURE');
  return { portalOrigin: statement.portalOrigin, supabaseUrl: statement.supabaseUrl, anonKey: statement.anonKey };
}

/** The Screen CLI's stdin, canonical key order. */
export function serializeScreenAppWorkspaceStatementInput(input: { nonce: string; workspace: ScreenWorkroomAppWorkspace; issuedAt: number; expiresAt: number }): string {
  const workspace = parseScreenWorkroomAppWorkspace(input.workspace);
  const times = appWorkspaceTimes(input.issuedAt, input.expiresAt);
  return JSON.stringify({ v: 1, nonce: parseScreenAppWorkspaceNonce(input.nonce), portalOrigin: workspace.portalOrigin,
    supabaseUrl: workspace.supabaseUrl, anonKey: workspace.anonKey, issuedAt: times.issuedAt, expiresAt: times.expiresAt });
}

export type ScreenAppWorkspaceStatementOutput =
  | { kind: 'signed'; macFp: string; sig: string }
  | { kind: 'refused'; code: ScreenAppWorkspaceStatementRefusal };

export function parseScreenAppWorkspaceStatementOutput(stdout: string): ScreenAppWorkspaceStatementOutput {
  if (stdout.length > 4096) fail('MALFORMED');
  let value: unknown;
  try { value = JSON.parse(stdout); } catch { fail('MALFORMED'); }
  const raw = object(value);
  if (Object.prototype.hasOwnProperty.call(raw, 'refused')) {
    const refused = exact(raw, ['v', 'refused']);
    literal(refused.v, 1);
    return { kind: 'refused', code: oneOf(refused.refused, SCREEN_APP_WORKSPACE_STATEMENT_REFUSALS) };
  }
  const signed = exact(raw, ['v', 'macFp', 'sig']);
  literal(signed.v, 1);
  return { kind: 'signed', macFp: fingerprint(signed.macFp), sig: base64(signed.sig, 64) };
}

const SEALED_PARSERS: Record<string, (value: unknown) => ScreenWorkroomSealedMessage> = {
  'screen-workroom.workspace.query': parseScreenWorkroomWorkspaceQuery,
  'screen-workroom.workspace.info': parseScreenWorkroomWorkspaceInfo,
  'screen-workroom.peer.query': parseScreenWorkroomPeerQuery,
  'screen-workroom.peer.info': parseScreenWorkroomPeerInfo,
  'screen-workroom.peer.enroll': parseScreenWorkroomPeerEnroll,
  'screen-workroom.peer.enrolled': parseScreenWorkroomPeerEnrolled,
  'screen-workroom.peer.authorize': parseScreenWorkroomPeerAuthorize,
  'screen-workroom.peer.pending': parseScreenWorkroomPeerPending,
  'screen-workroom.precheck': parseScreenWorkroomPrecheck,
  'screen-workroom.precheck.result': parseScreenWorkroomPrecheckResult,
  'screen-workroom.authorize': parseScreenWorkroomAuthorize,
  'screen-workroom.authorized': value => parseScreenWorkroomAuthorized(value),
  'screen-workroom.resume': parseScreenWorkroomResume,
  'screen-workroom.resumed': parseScreenWorkroomResumed,
  'screen-workroom.refused': parseScreenWorkroomRefused,
  'screen-workroom.ended': parseScreenWorkroomEnded,
  'screen-workroom.rpc': parseScreenWorkroomRpcRequest,
  'screen-workroom.rpc.result': parseScreenWorkroomRpcResponse,
};

/** Any message that travels inside the sealed channel. A handshake message there is malformed. */
export function parseScreenWorkroomSealedMessage(value: unknown): ScreenWorkroomSealedMessage {
  const type = object(value).type;
  const parse = typeof type === 'string' && Object.prototype.hasOwnProperty.call(SEALED_PARSERS, type) ? SEALED_PARSERS[type] : undefined;
  if (!parse) fail('MALFORMED');
  return parse(value);
}

/** JSON in the canonical key order (the order of the vectors). */
export function serializeScreenWorkroomMessage(message: ScreenWorkroomMessage): string {
  switch (message.type) {
    case 'screen-workroom.hello':
      return JSON.stringify({ type: message.type, v: message.v, screenFp: message.screenFp, clientEph: message.clientEph, nonce: message.nonce });
    case 'screen-workroom.challenge':
      return JSON.stringify({ type: message.type, v: message.v, hostEph: message.hostEph, hostId: message.hostId, hostKey: message.hostKey,
        origin: message.origin, issuedAt: message.issuedAt, expiresAt: message.expiresAt, sig: message.sig });
    case 'screen-workroom.unavailable':
      return JSON.stringify({ type: message.type, v: message.v, reason: message.reason });
    case 'screen-workroom.precheck':
      return JSON.stringify({ type: message.type, deviceFp: message.deviceFp });
    case 'screen-workroom.precheck.result':
      return JSON.stringify({ type: message.type, ok: message.ok, reason: message.reason });
    case 'screen-workroom.authorize':
      return JSON.stringify({ type: message.type, deviceKey: message.deviceKey, controllerKey: message.controllerKey, mode: message.mode,
        sessionId: message.sessionId, sig: message.sig });
    case 'screen-workroom.authorized':
      return JSON.stringify({
        type: message.type, mode: message.mode,
        pairing: message.pairing && { hostId: message.pairing.hostId, pairingId: message.pairing.pairingId, pairingSecret: message.pairing.pairingSecret,
          hostPublicKey: message.pairing.hostPublicKey, expiresAt: message.pairing.expiresAt },
        sessionId: message.sessionId, resumeToken: message.resumeToken,
        policy: { readOnly: message.policy.readOnly, idleMs: message.policy.idleMs, absoluteMs: message.policy.absoluteMs },
      });
    case 'screen-workroom.resume':
      return JSON.stringify({ type: message.type, deviceFp: message.deviceFp, sessionId: message.sessionId, resumeToken: message.resumeToken });
    case 'screen-workroom.resumed':
      return JSON.stringify({ type: message.type, sessionId: message.sessionId, resumeToken: message.resumeToken,
        policy: { readOnly: message.policy.readOnly, idleMs: message.policy.idleMs, absoluteMs: message.policy.absoluteMs } });
    case 'screen-workroom.refused':
    case 'screen-workroom.ended':
      return JSON.stringify({ type: message.type, reason: message.reason });
    case 'screen-workroom.rpc':
      return JSON.stringify({ type: message.type, id: message.id, method: message.method, params: message.params });
    case 'screen-workroom.peer.query':
      return JSON.stringify({ type: message.type, possessionKeyHash: message.possessionKeyHash });
    case 'screen-workroom.peer.info':
      return JSON.stringify({ type: message.type, approvers: message.approvers, enrolled: message.enrolled });
    case 'screen-workroom.peer.enroll':
      return JSON.stringify({ type: message.type, deviceKey: message.deviceKey, possessionKey: message.possessionKey, sig: message.sig });
    case 'screen-workroom.peer.enrolled':
      return JSON.stringify({ type: message.type });
    case 'screen-workroom.peer.authorize':
      return JSON.stringify({ type: message.type, possessionKey: message.possessionKey, controllerKey: message.controllerKey,
        mode: message.mode, sessionId: message.sessionId, sig: message.sig });
    case 'screen-workroom.peer.pending':
      return JSON.stringify({ type: message.type, expiresAt: message.expiresAt, approvers: message.approvers });
    case 'screen-workroom.workspace.query':
      return JSON.stringify({ type: message.type });
    case 'screen-workroom.workspace.info':
      return JSON.stringify({ type: message.type, workspace: message.workspace && {
        portalOrigin: message.workspace.portalOrigin, supabaseUrl: message.workspace.supabaseUrl, anonKey: message.workspace.anonKey } });
    case 'screen-workroom.rpc.result':
      return JSON.stringify(message.ok
        ? { type: message.type, id: message.id, ok: true, result: message.result }
        : { type: message.type, id: message.id, ok: false, error: { code: message.error.code } });
  }
}

// ── the two checks each end makes ──────────────────────────────────────────────────────────────────────────────────

/**
 * The phone's check before Face ID (design §4.2): the key is the Mac it registered, the hostId is that Mac's, the statement
 * names the address it dialed, is current, and is signed by that Mac over this connection's nonce and ephemerals.
 * Returns the transcript hash the channel keys and the authority are bound to.
 */
export async function verifyScreenWorkroomChallenge(input: {
  hello: ScreenWorkroomHello;
  challenge: ScreenWorkroomChallenge;
  /** From the phone's Screen registration record, never from the network. */
  macPublicKey: Uint8Array;
  dialedOrigin: string;
  now: number;
}): Promise<{ transcriptHash: Bytes }> {
  const hello = parseScreenWorkroomHello(input.hello), challenge = parseScreenWorkroomChallenge(input.challenge);
  if (await screenDeviceFingerprint(input.macPublicKey) !== hello.screenFp) fail('MAC_MISMATCH');
  if (challenge.origin !== parseScreenWorkroomOrigin(input.dialedOrigin)) fail('ORIGIN_MISMATCH');
  if (challenge.hostId !== await screenWorkroomHostId(hello.screenFp)) fail('HOST_ID_MISMATCH');
  const skew = SCREEN_WORKROOM_DIRECT_LIMITS.phoneClockSkewMs;
  if (input.now < challenge.issuedAt - skew || input.now > challenge.expiresAt + skew) fail('STATEMENT_TIME');
  const statement = await screenWorkroomHostStatementBytes({ ...challenge, clientEph: hello.clientEph, nonce: hello.nonce });
  if (!await verifyScreenWorkroomSignature(input.macPublicKey, statement, challenge.sig)) fail('SIGNATURE');
  return { transcriptHash: await screenWorkroomTranscriptHash(hello, challenge) };
}

/**
 * The Mac's check of `authorize` (design §4.2): the device key is the precheck's registered row, valid, and signed this
 * connection's authority with Face ID. The oracle's row lookup (`workroom:true`) is the caller's, made after this.
 * `controllerKeyHash` is what the screen-bound claim must match.
 */
export async function verifyScreenWorkroomAuthorize(input: {
  authorize: ScreenWorkroomAuthorize;
  precheckDeviceFp: string;
  transcriptHash: Uint8Array;
  screenFp: string;
  hostId: string;
  hostKey: string;
}): Promise<{ deviceFp: string; controllerKeyHash: Bytes; mode: ScreenWorkroomMode; sessionId: string | null }> {
  const authorize = parseScreenWorkroomAuthorize(input.authorize);
  const deviceKey = base64Bytes(authorize.deviceKey);
  const deviceFp = await screenDeviceFingerprint(deviceKey);
  if (!deviceFp || !screenWorkroomConstantTimeEqual(utf8(deviceFp), utf8(fingerprint(input.precheckDeviceFp)))) fail('DEVICE_MISMATCH');
  const controllerKey = base64Bytes(authorize.controllerKey);
  if (await screenDeviceFingerprint(controllerKey) === null) fail('MALFORMED');
  const signed = await screenWorkroomAuthorityBytes({
    screenFp: input.screenFp, transcriptHash: input.transcriptHash, hostId: input.hostId, hostKey: input.hostKey,
    controllerKey: authorize.controllerKey, mode: authorize.mode, sessionId: authorize.sessionId,
  });
  if (!await verifyScreenWorkroomSignature(deviceKey, signed, authorize.sig)) fail('SIGNATURE');
  return { deviceFp, controllerKeyHash: await sha256(controllerKey), mode: authorize.mode, sessionId: authorize.sessionId };
}

/** The Mac's check of `peer.enroll`: the device key is the precheck's registered row and signed this binding with Face ID. */
export async function verifyScreenWorkroomPeerEnroll(input: {
  enroll: ScreenWorkroomPeerEnroll; precheckDeviceFp: string; transcriptHash: Uint8Array; screenFp: string; hostId: string; hostKey: string;
}): Promise<{ deviceFp: string; possessionKey: Bytes }> {
  const enroll = parseScreenWorkroomPeerEnroll(input.enroll);
  const deviceKey = base64Bytes(enroll.deviceKey);
  const deviceFp = await screenDeviceFingerprint(deviceKey);
  if (!deviceFp || !screenWorkroomConstantTimeEqual(utf8(deviceFp), utf8(fingerprint(input.precheckDeviceFp)))) fail('DEVICE_MISMATCH');
  const possessionKey = base64Bytes(enroll.possessionKey);
  // The possession key must be a valid point and must not be the device key itself (that one only signs with Face ID).
  if (await screenDeviceFingerprint(possessionKey) === null || screenWorkroomConstantTimeEqual(possessionKey, deviceKey)) fail('MALFORMED');
  const signed = await screenWorkroomPeerEnrollBytes({
    screenFp: input.screenFp, transcriptHash: input.transcriptHash, hostId: input.hostId, hostKey: input.hostKey,
    deviceFp, possessionKey: enroll.possessionKey,
  });
  if (!await verifyScreenWorkroomSignature(deviceKey, signed, enroll.sig)) fail('SIGNATURE');
  return { deviceFp, possessionKey };
}

/**
 * The Mac's check of `peer.authorize`: the possession key is the one bound to the precheck's device (`boundPossessionKey`, from
 * the Mac's own store, never the network) and signed this connection's peer authority. The approver's Face ID is checked later.
 */
export async function verifyScreenWorkroomPeerAuthorize(input: {
  authorize: ScreenWorkroomPeerAuthorize; precheckDeviceFp: string; boundPossessionKey: Uint8Array; transcriptHash: Uint8Array;
  screenFp: string; hostId: string; hostKey: string;
}): Promise<{ deviceFp: string; possessionKeyHash: string; controllerKeyHash: Bytes; mode: ScreenWorkroomMode; sessionId: string | null }> {
  const authorize = parseScreenWorkroomPeerAuthorize(input.authorize);
  const possessionKey = base64Bytes(authorize.possessionKey);
  if (!screenWorkroomConstantTimeEqual(possessionKey, copy(input.boundPossessionKey))) fail('DEVICE_MISMATCH');
  const controllerKey = base64Bytes(authorize.controllerKey);
  const possessionKeyHash = await screenDeviceFingerprint(possessionKey);
  if (possessionKeyHash === null || await screenDeviceFingerprint(controllerKey) === null) fail('MALFORMED');
  const deviceFp = fingerprint(input.precheckDeviceFp);
  const signed = await screenWorkroomPeerAuthorityBytes({
    screenFp: input.screenFp, transcriptHash: input.transcriptHash, hostId: input.hostId, hostKey: input.hostKey, deviceFp,
    possessionKey: authorize.possessionKey, controllerKey: authorize.controllerKey, mode: authorize.mode, sessionId: authorize.sessionId,
  });
  if (!await verifyScreenWorkroomSignature(possessionKey, signed, authorize.sig)) fail('SIGNATURE');
  return { deviceFp, possessionKeyHash, controllerKeyHash: await sha256(controllerKey), mode: authorize.mode, sessionId: authorize.sessionId };
}
