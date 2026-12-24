import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  SCREEN_WORKROOM_DIRECT_CLOSE,
  SCREEN_WORKROOM_DIRECT_LABELS,
  SCREEN_WORKROOM_DIRECT_LIMITS,
  SCREEN_WORKROOM_ENDED_REASONS,
  SCREEN_WORKROOM_PRECHECK_REASONS,
  ScreenWorkroomDirectChannel,
  deriveScreenWorkroomChannelKeys,
  importScreenWorkroomEphemeral,
  generateScreenWorkroomEphemeral,
  parseScreenWorkroomAuthorize,
  parseScreenWorkroomAuthorized,
  parseScreenWorkroomChallenge,
  parseScreenWorkroomHello,
  parseScreenWorkroomPrecheck,
  parseScreenWorkroomPrecheckResult,
  parseScreenWorkroomRefused,
  parseScreenWorkroomResume,
  parseScreenWorkroomResumed,
  parseScreenWorkroomEnded,
  parseScreenWorkroomUnavailable,
  parseScreenWorkroomRpcRequest,
  parseScreenWorkroomRpcResponse,
  parseScreenWorkroomRpcResult,
  parseScreenWorkroomSealedMessage,
  screenDeviceFingerprint,
  screenWorkroomAuthorityBytes,
  screenWorkroomConstantTimeEqual,
  screenWorkroomDirectCloseMeaning,
  screenWorkroomDirectSessionFate,
  screenWorkroomHostId,
  screenWorkroomHostStatementBytes,
  screenWorkroomLengthPrefixed,
  screenWorkroomTranscriptHash,
  serializeScreenWorkroomMessage,
  verifyScreenWorkroomAuthorize,
  verifyScreenWorkroomChallenge,
  verifyScreenWorkroomSignature,
} from '../src/screenWorkroomDirectProtocol';
import {
  SCREEN_WORKROOM_BONJOUR_SERVICE_TYPE,
  SCREEN_WORKROOM_BRIDGE_NAME,
  SCREEN_WORKROOM_CLI_CAPABILITY_KEY,
  SCREEN_WORKROOM_CLI_CAPABILITY_VALUE,
  formatScreenWorkroomBonjourTxt,
  parseScreenWorkroomBonjourTxt,
  parseScreenWorkroomBridgeReply,
  parseScreenWorkroomBridgeRequest,
  parseScreenWorkroomHostStatementInput,
  parseScreenWorkroomHostStatementOutput,
  parseScreenWorkroomVerdictOutput,
  screenWorkroomBonjourInstanceName,
  serializeScreenWorkroomHostStatementInput,
  screenWorkroomCheckRebind,
  screenWorkroomCheckResume,
  screenWorkroomConnectionAnswered,
  screenWorkroomConnectionNext,
  screenWorkroomDisposition,
  screenWorkroomEndedReasonFor,
  screenWorkroomPolicyFor,
  screenWorkroomPrecheckAnswer,
  screenWorkroomRevokedDevices,
  type ScreenWorkroomAgentOptions,
  type ScreenWorkroomDisposition,
  type ScreenWorkroomOracleOutcome,
  type ScreenWorkroomOracleUnavailableCause,
  type ScreenWorkroomSessionBinding,
  type ScreenWorkroomSessionRecord,
  type ScreenWorkroomVerdict,
} from '../src/screenWorkroomDirectContracts';
import * as contracts from '../src/screenWorkroomDirectContracts';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlCore';

const vectors = JSON.parse(readFileSync(new URL('./fixtures/screen-workroom-direct-vectors.json', import.meta.url), 'utf8'));
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hexOf = (value: Uint8Array) => Buffer.from(value).toString('hex');
const b64u = (value: Uint8Array) => Buffer.from(value).toString('base64url');
const utf8 = (value: string) => new TextEncoder().encode(value);
const json = (value: string) => JSON.parse(value) as Record<string, unknown>;
const now = vectors.handshake.issuedAt + 1_000;
const hello = () => parseScreenWorkroomHello(json(vectors.messages.hello));
const challenge = () => parseScreenWorkroomChallenge(json(vectors.messages.challenge));
const macKey = () => bytes(vectors.keys.macPublicX963);

/** The Mac identity golden that `WorkroomPushTests.swift` and the page's tap normalizer already pin (scalar 0x01 × 32). */
const PUSH_GOLDEN_MAC = '256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0';

async function channels() {
  const phone = await ScreenWorkroomDirectChannel.create('phone', {
    phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
  });
  const mac = await ScreenWorkroomDirectChannel.create('mac', {
    phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
  });
  return { phone, mac };
}

describe('shared vectors (the same file the Swift checks read)', () => {
  test('labels, length prefix and the Mac identity golden', () => {
    expect(SCREEN_WORKROOM_DIRECT_LABELS).toEqual(vectors.labels);
    for (const row of vectors.lengthPrefixed) {
      expect(hexOf(screenWorkroomLengthPrefixed(row.fields.map(utf8)))).toBe(row.encoded);
    }
    expect(vectors.keys.macFingerprint).toBe(PUSH_GOLDEN_MAC);
  });

  test('the Screen device fingerprint is SHA-256 of a valid X9.63 point, lowercase hex, and nothing else', async () => {
    for (const row of vectors.fingerprints.valid) expect(await screenDeviceFingerprint(bytes(row.x963))).toBe(row.fingerprint);
    for (const invalid of vectors.fingerprints.invalidX963) expect(await screenDeviceFingerprint(bytes(invalid))).toBeNull();
    expect(await screenDeviceFingerprint(bytes(vectors.keys.devicePublicX963))).toBe(vectors.keys.deviceFingerprint);
  });

  test('hostId is fixed by the Mac fingerprint and passes the relay UUID shape', async () => {
    const hostId = await screenWorkroomHostId(vectors.hostId.macFingerprint);
    expect(hostId).toBe(vectors.hostId.hostId);
    expect(hostId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await screenWorkroomHostId('0'.repeat(64))).not.toBe(hostId);
    await expect(screenWorkroomHostId(vectors.hostId.macFingerprint.toUpperCase())).rejects.toThrow();
  });

  test('host statement bytes, the Mac signature over them and the transcript hash', async () => {
    const h = hello(), c = challenge();
    const statement = await screenWorkroomHostStatementBytes({
      clientEph: h.clientEph, nonce: h.nonce, hostEph: c.hostEph, hostId: c.hostId, hostKey: c.hostKey,
      origin: c.origin, issuedAt: c.issuedAt, expiresAt: c.expiresAt,
    });
    expect(hexOf(statement)).toBe(vectors.handshake.hostStatementBytes);
    expect(await verifyScreenWorkroomSignature(macKey(), statement, c.sig)).toBe(true);
    expect(await verifyScreenWorkroomSignature(bytes(vectors.keys.devicePublicX963), statement, c.sig)).toBe(false);
    expect(hexOf(await screenWorkroomTranscriptHash(h, c))).toBe(vectors.handshake.transcriptHash);
  });

  test('both ends derive the same per-direction keys from X25519 + HKDF-SHA256', async () => {
    const transcriptHash = bytes(vectors.handshake.transcriptHash), nonce = bytes(vectors.handshake.nonce);
    const phone = await importScreenWorkroomEphemeral(bytes(vectors.keys.clientEphPrivate));
    const mac = await importScreenWorkroomEphemeral(bytes(vectors.keys.hostEphPrivate));
    expect(hexOf(phone.publicKey)).toBe(vectors.keys.clientEphPublic);
    expect(hexOf(mac.publicKey)).toBe(vectors.keys.hostEphPublic);
    const fromPhone = await deriveScreenWorkroomChannelKeys({ privateKey: phone.privateKey, peerPublicKey: mac.publicKey, nonce, transcriptHash });
    const fromMac = await deriveScreenWorkroomChannelKeys({ privateKey: mac.privateKey, peerPublicKey: phone.publicKey, nonce, transcriptHash });
    for (const keys of [fromPhone, fromMac]) {
      expect(hexOf(keys.phoneToMac)).toBe(vectors.handshake.phoneToMacKey);
      expect(hexOf(keys.macToPhone)).toBe(vectors.handshake.macToPhoneKey);
    }
  });

  test('a small-order X25519 point is refused instead of keying a channel with zeros', async () => {
    const phone = await importScreenWorkroomEphemeral(bytes(vectors.keys.clientEphPrivate));
    for (const point of vectors.smallOrderX25519) {
      await expect(deriveScreenWorkroomChannelKeys({
        privateKey: phone.privateKey, peerPublicKey: bytes(point),
        nonce: bytes(vectors.handshake.nonce), transcriptHash: bytes(vectors.handshake.transcriptHash),
      })).rejects.toThrow();
    }
  });

  test('sealed frames match byte for byte in both directions', async () => {
    const { phone, mac } = await channels();
    for (const row of vectors.frames.phoneToMac) {
      expect(hexOf(await phone.seal(utf8(row.plaintext)))).toBe(row.frame);
      expect(new TextDecoder().decode(await mac.open(bytes(row.frame)))).toBe(row.plaintext);
    }
    for (const row of vectors.frames.macToPhone) {
      expect(hexOf(await mac.seal(utf8(row.plaintext)))).toBe(row.frame);
      expect(new TextDecoder().decode(await phone.open(bytes(row.frame)))).toBe(row.plaintext);
    }
  });

  test('authority bytes bind mode and session; the device signature covers exactly them', async () => {
    const c = challenge();
    for (const row of vectors.authority) {
      const signed = await screenWorkroomAuthorityBytes({
        screenFp: vectors.keys.macFingerprint, transcriptHash: bytes(vectors.handshake.transcriptHash), hostId: c.hostId,
        hostKey: c.hostKey, controllerKey: b64u(bytes(vectors.keys.controllerKeyX963)), mode: row.mode, sessionId: row.sessionId,
      });
      expect(hexOf(signed)).toBe(row.bytes);
      expect(await verifyScreenWorkroomSignature(bytes(vectors.keys.devicePublicX963), signed, row.sig)).toBe(true);
    }
    const [fresh, rebind] = vectors.authority;
    expect(await verifyScreenWorkroomSignature(bytes(vectors.keys.devicePublicX963), bytes(rebind.bytes), fresh.sig)).toBe(false);
  });

  test('messages serialize to the exact vector text', () => {
    for (const [name, parse] of [
      ['hello', parseScreenWorkroomHello], ['challenge', parseScreenWorkroomChallenge],
    ] as const) expect(serializeScreenWorkroomMessage(parse(json(vectors.messages[name])))).toBe(vectors.messages[name]);
    for (const name of ['precheck', 'authorize', 'precheckResult', 'authorized'] as const) {
      expect(serializeScreenWorkroomMessage(parseScreenWorkroomSealedMessage(json(vectors.messages[name])))).toBe(vectors.messages[name]);
    }
  });
});

describe('the phone checks the Mac before Face ID', () => {
  test('a genuine challenge verifies and yields the transcript hash', async () => {
    const result = await verifyScreenWorkroomChallenge({
      hello: hello(), challenge: challenge(), macPublicKey: macKey(), dialedOrigin: vectors.handshake.origin, now,
    });
    expect(hexOf(result.transcriptHash)).toBe(vectors.handshake.transcriptHash);
  });

  test.each([
    ['another origin', { dialedOrigin: 'ws://192.168.1.21:52811' }],
    ['another Mac key', { macPublicKey: bytes(vectors.keys.devicePublicX963) }],
    ['expired', { now: vectors.handshake.expiresAt + SCREEN_WORKROOM_DIRECT_LIMITS.phoneClockSkewMs + 1 }],
    ['from the future', { now: vectors.handshake.issuedAt - SCREEN_WORKROOM_DIRECT_LIMITS.phoneClockSkewMs - 1 }],
  ])('refuses %s', async (_name, change) => {
    await expect(verifyScreenWorkroomChallenge({
      hello: hello(), challenge: challenge(), macPublicKey: macKey(), dialedOrigin: vectors.handshake.origin, now, ...change,
    })).rejects.toThrow();
  });

  test('refuses a replayed statement under a new nonce or ephemeral, and a hostId not derived from the Mac', async () => {
    const otherNonce = { ...hello(), nonce: b64u(new Uint8Array(32).fill(0x34)) };
    const otherEph = { ...hello(), clientEph: b64u((await generateScreenWorkroomEphemeral()).publicKey) };
    for (const h of [otherNonce, otherEph]) {
      await expect(verifyScreenWorkroomChallenge({ hello: h, challenge: challenge(), macPublicKey: macKey(), dialedOrigin: vectors.handshake.origin, now })).rejects.toThrow();
    }
    const wrongHost = { ...challenge(), hostId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071' };
    await expect(verifyScreenWorkroomChallenge({ hello: hello(), challenge: wrongHost, macPublicKey: macKey(), dialedOrigin: vectors.handshake.origin, now })).rejects.toThrow();
  });
});

describe('the Mac checks the authority', () => {
  const input = (change: Record<string, unknown> = {}) => ({
    authorize: parseScreenWorkroomAuthorize(json(vectors.messages.authorize)),
    precheckDeviceFp: vectors.keys.deviceFingerprint,
    transcriptHash: bytes(vectors.handshake.transcriptHash),
    screenFp: vectors.keys.macFingerprint,
    hostId: vectors.hostId.hostId,
    hostKey: b64u(bytes(vectors.keys.hostKeyX963)),
    ...change,
  });

  test('accepts the vector authority and binds the controller key hash', async () => {
    const verified = await verifyScreenWorkroomAuthorize(input());
    expect(verified.deviceFp).toBe(vectors.keys.deviceFingerprint);
    expect(hexOf(verified.controllerKeyHash)).toBe(vectors.keys.controllerKeyHash);
    expect(verified.mode).toBe('new');
    expect(verified.sessionId).toBeNull();
  });

  test.each([
    ['another precheck device', { precheckDeviceFp: vectors.keys.macFingerprint }],
    ['another transcript', { transcriptHash: new Uint8Array(32) }],
    ['another host key', { hostKey: b64u(bytes(vectors.keys.controllerKeyX963)) }],
    ['another Mac', { screenFp: vectors.keys.deviceFingerprint }],
    ['another hostId', { hostId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071' }],
  ])('refuses %s', async (_name, change) => {
    await expect(verifyScreenWorkroomAuthorize(input(change))).rejects.toThrow();
  });

  test('refuses a swapped controller key (the claim key must be the one Face ID signed)', async () => {
    const authorize = { ...parseScreenWorkroomAuthorize(json(vectors.messages.authorize)), controllerKey: b64u(bytes(vectors.keys.hostKeyX963)) };
    await expect(verifyScreenWorkroomAuthorize(input({ authorize }))).rejects.toThrow();
  });
});

describe('the channel refuses reuse, rewind, gaps and tampering', () => {
  test('a replayed frame and every later frame are refused (the channel is dead after one failure)', async () => {
    const { mac } = await channels();
    const [first, second] = vectors.frames.phoneToMac;
    await mac.open(bytes(first.frame));
    await expect(mac.open(bytes(first.frame))).rejects.toThrow();
    expect(mac.closed).toBe(true);
    await expect(mac.open(bytes(second.frame))).rejects.toThrow();
    await expect(mac.seal(utf8('{}'))).rejects.toThrow();
  });

  test('a skipped counter is refused', async () => {
    const { mac } = await channels();
    await expect(mac.open(bytes(vectors.frames.phoneToMac[1].frame))).rejects.toThrow();
  });

  test('a flipped bit, a frame for the other direction and a truncated frame are refused', async () => {
    const tampered = bytes(vectors.frames.phoneToMac[0].frame);
    tampered[tampered.length - 1]! ^= 1;
    const header = bytes(vectors.frames.phoneToMac[0].frame); header[7] = 1;
    for (const frame of [tampered, header, bytes(vectors.frames.macToPhone[0].frame), bytes(vectors.frames.phoneToMac[0].frame).slice(0, 20)]) {
      const { mac } = await channels();
      await expect(mac.open(frame)).rejects.toThrow();
    }
  });

  test('sealing never reuses a counter, even when calls overlap', async () => {
    const { phone, mac } = await channels();
    const frames = await Promise.all([0, 1, 2, 3].map(n => phone.seal(utf8(String(n)))));
    expect(new Set(frames.map(frame => hexOf(frame.slice(0, 8)))).size).toBe(4);
    for (const frame of frames) await mac.open(frame);
  });

  test('a plaintext over the limit is refused before sealing', async () => {
    const { phone } = await channels();
    await expect(phone.seal(new Uint8Array(SCREEN_WORKROOM_DIRECT_LIMITS.maxPlaintextBytes + 1))).rejects.toThrow();
  });

  test('the counter stops at its limit instead of wrapping', async () => {
    const phone = await ScreenWorkroomDirectChannel.create('phone', {
      phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
    }, { firstSendCounter: SCREEN_WORKROOM_DIRECT_LIMITS.maxFrameCounter });
    await phone.seal(utf8('last'));
    await expect(phone.seal(utf8('one too many'))).rejects.toThrow();
  });
});

describe('strict message parsers', () => {
  const mutate = (name: string, change: (value: Record<string, unknown>) => void) => {
    const value = json(vectors.messages[name]); change(value); return value;
  };

  test.each([
    ['an unknown key', (v: Record<string, unknown>) => { v.extra = 1; }],
    ['a missing key', (v: Record<string, unknown>) => { delete v.nonce; }],
    ['another version', (v: Record<string, unknown>) => { v.v = 2; }],
    ['an uppercase fingerprint', (v: Record<string, unknown>) => { v.screenFp = String(v.screenFp).toUpperCase(); }],
    ['padded base64url', (v: Record<string, unknown>) => { v.nonce = `${v.nonce}=`; }],
    ['a short nonce', (v: Record<string, unknown>) => { v.nonce = b64u(new Uint8Array(31)); }],
  ])('hello refuses %s', (_name, change) => {
    expect(() => parseScreenWorkroomHello(mutate('hello', change))).toThrow();
  });

  test.each([
    ['a public origin', (v: Record<string, unknown>) => { v.origin = 'ws://8.8.8.8:52811'; }],
    ['an origin with a path', (v: Record<string, unknown>) => { v.origin = 'ws://192.168.1.20:52811/x'; }],
    ['a secure-scheme origin', (v: Record<string, unknown>) => { v.origin = 'wss://192.168.1.20:52811'; }],
    ['a privileged port', (v: Record<string, unknown>) => { v.origin = 'ws://192.168.1.20:80'; }],
    ['a statement over sixty seconds', (v: Record<string, unknown>) => { v.expiresAt = Number(v.issuedAt) + 60_001; }],
    ['a statement that ends before it starts', (v: Record<string, unknown>) => { v.expiresAt = Number(v.issuedAt); }],
    ['a fractional time', (v: Record<string, unknown>) => { v.issuedAt = Number(v.issuedAt) + 0.5; }],
    ['a compressed host key', (v: Record<string, unknown>) => { v.hostKey = b64u(new Uint8Array([2, ...new Uint8Array(64)])); }],
    ['an epoch field (not part of the signed statement)', (v: Record<string, unknown>) => { v.epoch = 7; }],
  ])('challenge refuses %s', (_name, change) => {
    expect(() => parseScreenWorkroomChallenge(mutate('challenge', change))).toThrow();
  });

  test('authorize ties the session id to the mode', () => {
    expect(() => parseScreenWorkroomAuthorize(mutate('authorize', v => { v.sessionId = vectors.authority[1].sessionId; }))).toThrow();
    expect(() => parseScreenWorkroomAuthorize(mutate('authorize', v => { v.mode = 'rebind'; }))).toThrow();
    expect(() => parseScreenWorkroomAuthorize(mutate('authorize', v => { v.mode = 'renew'; }))).toThrow();
    const rebind = parseScreenWorkroomAuthorize(mutate('authorize', v => { v.mode = 'rebind'; v.sessionId = vectors.authority[1].sessionId; }));
    expect(rebind.sessionId).toBe(vectors.authority[1].sessionId);
  });

  test('the precheck result allows held only as an open, read-only answer', () => {
    const result = (ok: boolean, reason: string | null) => ({ type: 'screen-workroom.precheck.result', ok, reason });
    expect(parseScreenWorkroomPrecheckResult(result(true, null)) as unknown).toEqual(result(true, null));
    expect(parseScreenWorkroomPrecheckResult(result(true, 'held')) as unknown).toEqual(result(true, 'held'));
    for (const reason of SCREEN_WORKROOM_PRECHECK_REASONS.filter(r => r !== 'held')) {
      expect(parseScreenWorkroomPrecheckResult(result(false, reason)).reason).toBe(reason);
      expect(() => parseScreenWorkroomPrecheckResult(result(true, reason))).toThrow();
    }
    expect(() => parseScreenWorkroomPrecheckResult(result(false, 'held'))).toThrow();
    expect(() => parseScreenWorkroomPrecheckResult(result(false, null))).toThrow();
    expect(() => parseScreenWorkroomPrecheckResult(result(false, 'mac-sleeping'))).toThrow();
  });

  test('the precheck reasons are exactly the agreed ten', () => {
    expect([...SCREEN_WORKROOM_PRECHECK_REASONS]).toEqual([
      'not-registered', 'not-enabled', 'screen-off', 'screen-waiting', 'screen-starting',
      'screen-not-running', 'safety-not-ready', 'held', 'screen-outdated', 'busy',
    ]);
  });

  test('authorized: a new session carries a two-minute pairing, a rebind carries only its session', () => {
    const fresh = parseScreenWorkroomAuthorized(json(vectors.messages.authorized));
    expect(fresh.pairing?.hostId).toBe(vectors.hostId.hostId);
    expect(() => parseScreenWorkroomAuthorized(mutate('authorized', v => { v.sessionId = vectors.authority[1].sessionId; }))).toThrow();
    expect(() => parseScreenWorkroomAuthorized(mutate('authorized', v => { (v.pairing as Record<string, unknown>).extra = 1; }))).toThrow();
    expect(() => parseScreenWorkroomAuthorized(mutate('authorized', v => { (v.policy as Record<string, unknown>).idleMs = 0; }))).toThrow();
    expect(() => parseScreenWorkroomAuthorized(mutate('authorized', v => {
      (v.policy as Record<string, unknown>).absoluteMs = SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs + 1;
    }))).toThrow();
    const rebind = parseScreenWorkroomAuthorized(mutate('authorized', v => { v.mode = 'rebind'; v.pairing = null; v.sessionId = vectors.authority[1].sessionId; }));
    expect(rebind.sessionId).toBe(vectors.authority[1].sessionId);
    expect(() => parseScreenWorkroomAuthorized(mutate('authorized', v => { v.mode = 'rebind'; v.sessionId = vectors.authority[1].sessionId; }))).toThrow();
  });

  test('resume, resumed, refused, ended and unavailable keep to their closed sets', () => {
    const token = b64u(new Uint8Array(32).fill(0x55));
    const sessionId = vectors.authority[1].sessionId;
    expect(parseScreenWorkroomResume({ type: 'screen-workroom.resume', deviceFp: vectors.keys.deviceFingerprint, sessionId, resumeToken: token }).sessionId).toBe(sessionId);
    expect(() => parseScreenWorkroomResume({ type: 'screen-workroom.resume', deviceFp: vectors.keys.deviceFingerprint, sessionId, resumeToken: token.slice(1) })).toThrow();
    const policy = { readOnly: true, idleMs: 3_600_000, absoluteMs: 43_200_000 };
    expect(parseScreenWorkroomResumed({ type: 'screen-workroom.resumed', sessionId, resumeToken: token, policy }).policy.readOnly).toBe(true);
    expect(parseScreenWorkroomRefused({ type: 'screen-workroom.refused', reason: 'session-unknown' }).reason).toBe('session-unknown');
    expect(() => parseScreenWorkroomRefused({ type: 'screen-workroom.refused', reason: 'held' })).toThrow();
    expect(parseScreenWorkroomEnded({ type: 'screen-workroom.ended', reason: 'epoch-changed' }).reason).toBe('epoch-changed');
    expect(() => parseScreenWorkroomEnded({ type: 'screen-workroom.ended', reason: 'because' })).toThrow();
    expect(parseScreenWorkroomUnavailable({ type: 'screen-workroom.unavailable', v: 1, reason: 'busy' }).reason).toBe('busy');
    expect(() => parseScreenWorkroomUnavailable({ type: 'screen-workroom.unavailable', v: 1, reason: 'not-enabled' })).toThrow();
    expect(parseScreenWorkroomPrecheck({ type: 'screen-workroom.precheck', deviceFp: vectors.keys.deviceFingerprint }).deviceFp).toBe(vectors.keys.deviceFingerprint);
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.hello' })).toThrow();
  });

  test('RPC requests map one to one onto the relay controller transport and reject unknown params', () => {
    const hostId = vectors.hostId.hostId, sessionId = vectors.authority[1].sessionId;
    const rpc = (id: number, method: string, params: unknown) => ({ type: 'screen-workroom.rpc', id, method, params });
    expect(parseScreenWorkroomRpcRequest(rpc(1, 'status', { hostId, sessionId })).method).toBe('status');
    expect(parseScreenWorkroomRpcRequest(rpc(2, 'claim', {
      pairingId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071', pairingSecret: b64u(new Uint8Array(32).fill(0x44)),
      controllerName: 'iPhone', controllerPublicKey: b64u(bytes(vectors.keys.controllerKeyX963)),
    })).method).toBe('claim');
    expect(parseScreenWorkroomRpcRequest(rpc(3, 'receive', { hostId, sessionId, afterRelaySequence: '0' })).method).toBe('receive');
    expect(parseScreenWorkroomRpcRequest(rpc(4, 'ack', { hostId, sessionId, throughRelaySequence: '12' })).method).toBe('ack');
    expect(parseScreenWorkroomRpcRequest(rpc(5, 'revoke', { hostId, sessionId })).method).toBe('revoke');
    for (const bad of [
      rpc(6, 'status', { hostId, sessionId, extra: true }), rpc(7, 'approve', { hostId, sessionId }), rpc(0, 'status', { hostId, sessionId }),
      rpc(8, 'receive', { hostId, sessionId, afterRelaySequence: '01' }), rpc(9, 'claim', { pairingId: 'x' }),
    ]) expect(() => parseScreenWorkroomRpcRequest(bad)).toThrow();
  });

  test('RPC responses carry either a result or a relay-shaped error code', () => {
    expect(parseScreenWorkroomRpcResponse({ type: 'screen-workroom.rpc.result', id: 3, ok: true, result: null })).toEqual({ type: 'screen-workroom.rpc.result', id: 3, ok: true, result: null });
    expect(parseScreenWorkroomRpcResponse({ type: 'screen-workroom.rpc.result', id: 3, ok: false, error: { code: 'REMOTE_CONTROL_SESSION_NOT_FOUND' } }).ok).toBe(false);
    for (const bad of [
      { type: 'screen-workroom.rpc.result', id: 3, ok: false, error: { code: 'nope' } },
      { type: 'screen-workroom.rpc.result', id: 3, ok: true, result: null, error: { code: 'RELAY_REQUEST_FAILED' } },
      { type: 'screen-workroom.rpc.result', id: 3, ok: false, error: { code: 'RELAY_REQUEST_FAILED', message: 'x' } },
    ]) expect(() => parseScreenWorkroomRpcResponse(bad)).toThrow();
    const status = {
      sessionId: vectors.authority[1].sessionId, controllerId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071', approvalState: 'approved',
      hostEnabled: true, hostExpiresAt: '2026-12-07T12:00:00.000Z', sessionExpiresAt: '2026-12-07T12:00:00.000Z', revokedAt: null, hostLastSeenAt: null,
    };
    expect(parseScreenWorkroomRpcResult('status', status) as unknown).toEqual(status);
    expect(() => parseScreenWorkroomRpcResult('status', { ...status, extra: 1 })).toThrow();
    expect(() => parseScreenWorkroomRpcResult('send', {})).toThrow();
    expect(parseScreenWorkroomRpcResult('send', null)).toBeNull();
  });
});

describe('closing codes and other invariants', () => {
  test('a dropped socket keeps the session; 1008 ends it; 1012 is a Mac restart', () => {
    expect(SCREEN_WORKROOM_DIRECT_CLOSE).toEqual({ normal: 1000, goingAway: 1001, ended: 1008, restart: 1012, restartKept: 4012 });
    expect(SCREEN_WORKROOM_DIRECT_CLOSE).toEqual(vectors.close.codes);
    expect(screenWorkroomDirectCloseMeaning(1000)).toBe('keep');
    expect(screenWorkroomDirectCloseMeaning(1001)).toBe('keep');
    expect(screenWorkroomDirectCloseMeaning(1006)).toBe('keep');
    expect(screenWorkroomDirectCloseMeaning(1008)).toBe('end');
    expect(screenWorkroomDirectCloseMeaning(1012)).toBe('restart');
  });

  test('constant-time equality compares length and every byte', () => {
    expect(screenWorkroomConstantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(screenWorkroomConstantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(screenWorkroomConstantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0]))).toBe(false);
  });

  test('this protocol does not move the phone protocol version', () => {
    expect(REMOTE_CONTROL_PROTOCOL_VERSION).toBe('agentstoz-local-v9');
  });

  test('a fresh ephemeral is 32 bytes and keys a channel with the vector peer', async () => {
    const fresh = await generateScreenWorkroomEphemeral();
    expect(fresh.publicKey.length).toBe(32);
    const keys = await deriveScreenWorkroomChannelKeys({
      privateKey: fresh.privateKey, peerPublicKey: bytes(vectors.keys.hostEphPublic),
      nonce: bytes(vectors.handshake.nonce), transcriptHash: bytes(vectors.handshake.transcriptHash),
    });
    expect(keys.phoneToMac.length).toBe(32);
    expect(hexOf(keys.phoneToMac)).not.toBe(vectors.handshake.phoneToMacKey);
  });
});

describe('contracts for the parallel streams', () => {
  test('Screen CLI --workroom-verdict output is parsed strictly', () => {
    const verdict = parseScreenWorkroomVerdictOutput(vectors.cli.verdictOutput);
    expect(verdict.macFp).toBe(vectors.keys.macFingerprint);
    expect(verdict.devices.map(row => row.workroom)).toEqual([true, false]);
    for (const change of [
      (v: Record<string, unknown>) => { v.extra = 1; },
      (v: Record<string, unknown>) => { v.power = 'sleeping'; },
      (v: Record<string, unknown>) => { v.epoch = -1; },
      // `name` is a field now (the Mac shows it); an address or a key is still never in a row.
      (v: Record<string, unknown>) => { (v.devices as Array<Record<string, unknown>>)[0]!.address = '10.0.0.5'; },
      (v: Record<string, unknown>) => { (v.devices as Array<Record<string, unknown>>)[0]!.publicKey = 'x'; },
      (v: Record<string, unknown>) => { (v.devices as Array<Record<string, unknown>>)[1]!.fp = vectors.keys.deviceFingerprint; },
      (v: Record<string, unknown>) => { v.v = 2; },
    ]) {
      const value = json(vectors.cli.verdictOutput); change(value);
      expect(() => parseScreenWorkroomVerdictOutput(JSON.stringify(value))).toThrow();
    }
    expect(() => parseScreenWorkroomVerdictOutput('{"v":1')).toThrow();
  });

  test('Screen CLI --workroom-host-statement: input from the handshake, signed or refused output', async () => {
    const input = parseScreenWorkroomHostStatementInput(vectors.cli.hostStatementInput);
    const c = challenge(), h = hello();
    expect(input.hostKeyHash).toBe(b64u(bytes(vectors.keys.hostKeyHash)));
    expect(await serializeScreenWorkroomHostStatementInput({
      clientEph: h.clientEph, nonce: h.nonce, hostEph: c.hostEph, hostId: c.hostId, hostKey: c.hostKey,
      origin: c.origin, issuedAt: c.issuedAt, expiresAt: c.expiresAt,
    })).toBe(vectors.cli.hostStatementInput);
    expect(parseScreenWorkroomHostStatementOutput(vectors.cli.hostStatementOutput)).toEqual({ kind: 'signed', macFp: vectors.keys.macFingerprint, sig: c.sig });
    expect(parseScreenWorkroomHostStatementOutput(vectors.cli.hostStatementRefusal)).toEqual({ kind: 'refused', code: 'no-enabled-phone' });
    expect(() => parseScreenWorkroomHostStatementOutput('{"v":1,"refused":"other"}')).toThrow();
    expect(() => parseScreenWorkroomHostStatementOutput(JSON.stringify({ v: 1, macFp: vectors.keys.macFingerprint, sig: c.sig, key: 'x' }))).toThrow();
    expect(SCREEN_WORKROOM_CLI_CAPABILITY_KEY).toBe('AgentsToZWorkroomDirect');
    expect(SCREEN_WORKROOM_CLI_CAPABILITY_VALUE).toBe('1');
  });

  test('Bonjour instance and TXT round-trip and refuse anything outside phase 1', () => {
    expect(SCREEN_WORKROOM_BONJOUR_SERVICE_TYPE).toBe(vectors.bonjour.serviceType);
    expect(screenWorkroomBonjourInstanceName(vectors.keys.macFingerprint)).toBe(vectors.bonjour.instance);
    expect(formatScreenWorkroomBonjourTxt({ addresses: ['192.168.1.20', '10.0.0.5'], port: 52811 })).toEqual(vectors.bonjour.txt);
    expect(parseScreenWorkroomBonjourTxt(vectors.bonjour.txt)).toEqual({ addresses: ['192.168.1.20', '10.0.0.5'], port: 52811 });
    for (const txt of [
      { ...vectors.bonjour.txt, v: '2' }, { ...vectors.bonjour.txt, a: '8.8.8.8' }, { ...vectors.bonjour.txt, p: '80' },
      { ...vectors.bonjour.txt, a: '192.168.1.20,192.168.1.20' }, { ...vectors.bonjour.txt, x: '1' },
      { ...vectors.bonjour.txt, a: '10.0.0.1,10.0.0.2,10.0.0.3,10.0.0.4,10.0.0.5' },
    ]) expect(() => parseScreenWorkroomBonjourTxt(txt)).toThrow();
  });

  test('bridge requests and replies have exact shapes and never carry a resume token', () => {
    expect(SCREEN_WORKROOM_BRIDGE_NAME).toBe('agentstozScreenWorkroom');
    const controllerKey = b64u(bytes(vectors.keys.controllerKeyX963));
    expect(parseScreenWorkroomBridgeRequest({ v: 1, op: 'list' })).toEqual({ v: 1, op: 'list' });
    expect(parseScreenWorkroomBridgeRequest({ v: 1, op: 'open', macFp: vectors.keys.macFingerprint, controllerKey, mode: 'new', sessionId: null }).op).toBe('open');
    expect(() => parseScreenWorkroomBridgeRequest({ v: 1, op: 'open', macFp: vectors.keys.macFingerprint, controllerKey, mode: 'new', sessionId: null, resumeToken: 'x' })).toThrow();
    const list = parseScreenWorkroomBridgeReply('list', { v: 1, ok: true, macs: [{ macFp: vectors.keys.macFingerprint, name: '아젠투지 1호', discovery: 'workroom' }] });
    expect(list.ok).toBe(true);
    const authorized = json(vectors.messages.authorized);
    const open = { v: 1, ok: true, connectionId: 'c1a2b3c4d5e6f708', mode: 'new', pairing: authorized.pairing, sessionId: null, policy: authorized.policy };
    expect(parseScreenWorkroomBridgeReply('open', open).ok).toBe(true);
    expect(() => parseScreenWorkroomBridgeReply('open', { ...open, resumeToken: authorized.resumeToken })).toThrow();
    expect(parseScreenWorkroomBridgeReply('open', { v: 1, ok: false, reason: 'not-enabled' }).ok).toBe(false);
    expect(parseScreenWorkroomBridgeReply('open', { v: 1, ok: false, reason: 'face-id-cancelled' }).ok).toBe(false);
    expect(() => parseScreenWorkroomBridgeReply('open', { v: 1, ok: false, reason: 'held' })).toThrow();
    expect(parseScreenWorkroomBridgeReply('rpc', { v: 1, ok: false, error: { code: 'RELAY_REQUEST_FAILED' } }).ok).toBe(false);
    expect(parseScreenWorkroomBridgeReply('close', { v: 1, ok: true })).toEqual({ v: 1, ok: true });
  });

  test('the agent options, bindings and dispositions are types the later streams import', () => {
    const options: ScreenWorkroomAgentOptions = { ownerPrefix: 'screen', approval: 'screen-bound', persist: false };
    const bindings: ScreenWorkroomSessionBinding[] = [
      { mode: 'new', pairingId: 'p1', deviceFp: vectors.keys.deviceFingerprint, controllerKeyHash: bytes(vectors.keys.controllerKeyHash), expiresAt: now + 120_000 },
      { mode: 'rebind', sessionId: vectors.authority[1].sessionId, deviceFp: vectors.keys.deviceFingerprint, controllerKeyHash: bytes(vectors.keys.controllerKeyHash) },
    ];
    // Per-session fates only: the revoked device's grant and terminals are `screenWorkroomRevokedDevices`' job, not a flag here.
    const dispositions: ScreenWorkroomDisposition[] = [
      { kind: 'open' }, { kind: 'read-only', reason: 'held' }, { kind: 'paused', reason: 'safety-not-ready' },
      { kind: 'paused', reason: 'agentstoz-outdated' },
      { kind: 'end', reason: 'mac-changed', scope: 'all' },
      { kind: 'end', reason: 'epoch-changed', scope: 'all' },
      { kind: 'end', reason: 'not-registered', scope: 'device' },
      { kind: 'end', reason: 'not-enabled', scope: 'device' },
    ];
    expect(options.approval).toBe('screen-bound');
    expect(bindings.map(binding => binding.mode)).toEqual(['new', 'rebind']);
    expect(dispositions).toHaveLength(8);
  });
});

describe('the verdict rows carry the Screen-registered name for the Mac to show', () => {
  test('each phone row has a display-safe name; the parser refuses anything that could reorder or break a line', () => {
    const verdict = parseScreenWorkroomVerdictOutput(vectors.cli.verdictOutput);
    expect(verdict.devices.map(row => row.name)).toEqual(['아이폰 13 Pro Max', '아이패드 mini']);
    const withName = (name: unknown) => {
      const value = json(vectors.cli.verdictOutput);
      (value.devices as Array<Record<string, unknown>>)[0]!.name = name;
      return JSON.stringify(value);
    };
    expect(parseScreenWorkroomVerdictOutput(withName('등록된 기기')).devices[0]!.name).toBe('등록된 기기');
    // Screen's rule for a shown name (`RegistrationInvite.isShowableName`): at most 64 UTF-8 bytes and 32 characters, NFC.
    expect(parseScreenWorkroomVerdictOutput(withName('A'.repeat(32))).devices[0]!.name).toHaveLength(32);
    expect(parseScreenWorkroomVerdictOutput(withName('가'.repeat(21))).devices[0]!.name).toHaveLength(21);
    expect(parseScreenWorkroomVerdictOutput(withName('\u{1F1F0}\u{1F1F7}'.repeat(8))).devices[0]!.name).toHaveLength(32);
    for (const name of [
      undefined, null, 1, '', ' 아이폰', '아이폰 ', '아이\n폰', '아이\u2028폰', 'iPhone\u202egnp.exe', 'i\u200bPhone', 'i\u2066Phone',
      'i\u00a0Phone', '\ufffd', '\ufffc', 'i\ue000', 'A'.repeat(33), '가'.repeat(22), 'e\u0301',
    ]) expect(() => parseScreenWorkroomVerdictOutput(withName(name))).toThrow();
    const missing = json(vectors.cli.verdictOutput);
    delete (missing.devices as Array<Record<string, unknown>>)[0]!.name;
    expect(() => parseScreenWorkroomVerdictOutput(JSON.stringify(missing))).toThrow();
  });
});

describe('the oracle contract: each order is defined once', () => {
  const macFp = vectors.keys.macFingerprint as string;
  const base = () => parseScreenWorkroomVerdictOutput(vectors.cli.verdictOutput);
  const on = () => base().devices[0]!.fp;   // workroom:true
  const off = () => base().devices[1]!.fp;  // workroom:false (the owner switched it off)
  const stranger = 'ab'.repeat(32);
  const verdict = (change: Partial<ScreenWorkroomVerdict> = {}): ScreenWorkroomOracleOutcome =>
    ({ kind: 'verdict', verdict: { ...base(), ...change }, at: now });
  const unavailable = (cause: ScreenWorkroomOracleUnavailableCause): ScreenWorkroomOracleOutcome => ({ kind: 'unavailable', cause, at: now });
  const CAUSES: ScreenWorkroomOracleUnavailableCause[] = ['not-installed', 'signature', 'capability-missing', 'capability-newer', 'timeout', 'exit', 'malformed'];
  const session = (deviceFp = on()) => ({ macFp, epoch: base().epoch, deviceFp });
  const without = (fp: string) => base().devices.filter(row => row.fp !== fp);

  test('session disposition: Mac identity, the device row, the epoch, then pause, then read-only', () => {
    expect(screenWorkroomDisposition(verdict(), session())).toEqual({ kind: 'open' });
    expect(screenWorkroomDisposition(verdict({ macFp: stranger }), session())).toEqual({ kind: 'end', reason: 'mac-changed', scope: 'all' });
    expect(screenWorkroomDisposition(verdict({ devices: without(on()) }), session())).toEqual({ kind: 'end', reason: 'not-registered', scope: 'device' });
    expect(screenWorkroomDisposition(verdict(), session(off()))).toEqual({ kind: 'end', reason: 'not-enabled', scope: 'device' });
    expect(screenWorkroomDisposition(verdict({ epoch: base().epoch + 1 }), session())).toEqual({ kind: 'end', reason: 'epoch-changed', scope: 'all' });
    // A revoke raises the epoch too: the session still ends, and the phone hears the more specific reason.
    expect(screenWorkroomDisposition(verdict({ epoch: base().epoch + 1, devices: without(on()) }), session()))
      .toEqual({ kind: 'end', reason: 'not-registered', scope: 'device' });
    // A stale live item says power 'off' too: Screen not running is the fact, and it comes first.
    expect(screenWorkroomDisposition(verdict({ screenRunning: false, power: 'off' }), session())).toEqual({ kind: 'paused', reason: 'screen-not-running' });
    expect(screenWorkroomDisposition(verdict({ power: 'off' }), session())).toEqual({ kind: 'paused', reason: 'screen-off' });
    expect(screenWorkroomDisposition(verdict({ power: 'waiting' }), session())).toEqual({ kind: 'paused', reason: 'screen-waiting' });
    expect(screenWorkroomDisposition(verdict({ power: 'starting' }), session())).toEqual({ kind: 'paused', reason: 'screen-starting' });
    expect(screenWorkroomDisposition(verdict({ pushReady: false }), session())).toEqual({ kind: 'paused', reason: 'safety-not-ready' });
    expect(screenWorkroomDisposition(verdict({ pushReady: false, held: true }), session())).toEqual({ kind: 'paused', reason: 'safety-not-ready' });
    expect(screenWorkroomDisposition(verdict({ held: true }), session())).toEqual({ kind: 'read-only', reason: 'held' });
    expect(screenWorkroomDisposition(verdict({ canControl: false }), session())).toEqual({ kind: 'read-only', reason: 'held' });
  });

  test('the phone hears an ended reason from the closed protocol set', () => {
    expect(screenWorkroomEndedReasonFor({ kind: 'end', reason: 'mac-changed', scope: 'all' })).toBe('not-registered');
    expect(screenWorkroomEndedReasonFor({ kind: 'end', reason: 'epoch-changed', scope: 'all' })).toBe('epoch-changed');
    expect(screenWorkroomEndedReasonFor({ kind: 'end', reason: 'not-registered', scope: 'device' })).toBe('not-registered');
    expect(screenWorkroomEndedReasonFor({ kind: 'end', reason: 'not-enabled', scope: 'device' })).toBe('not-enabled');
    for (const end of [
      { kind: 'end', reason: 'mac-changed', scope: 'all' }, { kind: 'end', reason: 'epoch-changed', scope: 'all' },
      { kind: 'end', reason: 'not-registered', scope: 'device' }, { kind: 'end', reason: 'not-enabled', scope: 'device' },
    ] as const) expect(SCREEN_WORKROOM_ENDED_REASONS).toContain(screenWorkroomEndedReasonFor(end));
  });

  test('a revoked device is cleaned up even when the epoch rises in the same verdict and none of its sessions is live', () => {
    // Owner decision 7: grant forgotten, terminals closed. Known = grant rows ∪ devices of every session whose terminals are open.
    const revoked = verdict({ epoch: base().epoch + 1, devices: without(on()) });
    expect(screenWorkroomRevokedDevices(revoked, [on(), off()])).toEqual([on()]);
    expect(screenWorkroomRevokedDevices(revoked, new Set([on(), on()]))).toEqual([on()]);
    // Switched off is not revoked: the grant row stays for when it is switched back on.
    expect(screenWorkroomRevokedDevices(verdict(), [on(), off()])).toEqual([]);
    expect(screenWorkroomRevokedDevices(verdict({ epoch: base().epoch + 5 }), [on(), off()])).toEqual([]);
    // A replaced Screen identity has none of the old rows.
    expect(screenWorkroomRevokedDevices(verdict({ macFp: stranger, devices: [] }), [off(), on()])).toEqual([on(), off()].sort());
  });

  test('an unavailable outcome pauses; it never ends, opens, admits or cleans up (a broken switch store fails closed)', () => {
    const expected: Record<ScreenWorkroomOracleUnavailableCause, { pause: string; precheck: string }> = {
      'not-installed': { pause: 'oracle-unavailable', precheck: 'screen-not-running' },
      signature: { pause: 'oracle-unavailable', precheck: 'screen-not-running' },
      'capability-missing': { pause: 'screen-outdated', precheck: 'screen-outdated' },
      'capability-newer': { pause: 'agentstoz-outdated', precheck: 'screen-outdated' },
      timeout: { pause: 'oracle-unavailable', precheck: 'busy' },
      exit: { pause: 'oracle-unavailable', precheck: 'busy' },
      malformed: { pause: 'screen-outdated', precheck: 'screen-outdated' },
    };
    for (const cause of CAUSES) {
      // The Screen CLI exits non-zero when `workroom-devices-v1` (or the epoch, live or registry item) cannot be read or decoded.
      expect(screenWorkroomDisposition(unavailable(cause), session())).toEqual({ kind: 'paused', reason: expected[cause].pause } as ScreenWorkroomDisposition);
      expect(screenWorkroomPrecheckAnswer(unavailable(cause), { boundMacFp: macFp, deviceFp: on(), listenerFull: false }))
        .toEqual({ ok: false, reason: expected[cause].precheck } as never);
      expect(screenWorkroomRevokedDevices(unavailable(cause), [on(), off()])).toEqual([]);
    }
  });

  test('precheck answers in one order: no verdict, this Mac, the row, Screen running, power, safety, room, then held', () => {
    const ask = (outcome: ScreenWorkroomOracleOutcome, deviceFp = on(), listenerFull = false) =>
      screenWorkroomPrecheckAnswer(outcome, { boundMacFp: macFp, deviceFp, listenerFull });
    expect(ask(verdict())).toEqual({ ok: true, reason: null });
    expect(ask(verdict({ macFp: stranger }))).toEqual({ ok: false, reason: 'not-registered' });
    expect(ask(verdict(), stranger)).toEqual({ ok: false, reason: 'not-registered' });
    expect(ask(verdict({ power: 'off' }), off())).toEqual({ ok: false, reason: 'not-enabled' });
    expect(ask(verdict({ screenRunning: false, power: 'off' }))).toEqual({ ok: false, reason: 'screen-not-running' });
    expect(ask(verdict({ power: 'off' }))).toEqual({ ok: false, reason: 'screen-off' });
    expect(ask(verdict({ power: 'waiting' }))).toEqual({ ok: false, reason: 'screen-waiting' });
    expect(ask(verdict({ power: 'starting' }))).toEqual({ ok: false, reason: 'screen-starting' });
    expect(ask(verdict({ pushReady: false, held: true }))).toEqual({ ok: false, reason: 'safety-not-ready' });
    expect(ask(verdict({ held: true }), on(), true)).toEqual({ ok: false, reason: 'busy' });
    expect(ask(verdict({ held: true }))).toEqual({ ok: true, reason: 'held' });
    expect(ask(verdict({ canControl: false }))).toEqual({ ok: true, reason: 'held' });
    expect(Object.prototype.hasOwnProperty.call(contracts, 'SCREEN_WORKROOM_PRECHECK_ORDER')).toBe(false);
  });

  test('one connection: hello, challenge, precheck before authorize, then one authorize or resume, then RPCs only', () => {
    const run = (types: string[]) => types.reduce<string | null>((state, type) => state && screenWorkroomConnectionNext(state as never, type), 'await-hello');
    expect(run(['screen-workroom.hello'])).toBe('challenged');
    expect(run(['screen-workroom.hello', 'screen-workroom.precheck'])).toBe('prechecked');
    expect(run(['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.authorize'])).toBe('answering');
    expect(run(['screen-workroom.hello', 'screen-workroom.resume'])).toBe('answering');
    expect(run(['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.resume'])).toBe('answering');
    for (const refused of [
      ['screen-workroom.precheck'], ['screen-workroom.hello', 'screen-workroom.hello'],
      ['screen-workroom.hello', 'screen-workroom.authorize'],
      ['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.precheck'],
      ['screen-workroom.hello', 'screen-workroom.rpc'], ['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.rpc'],
      ['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.authorize', 'screen-workroom.rpc'],
      ['screen-workroom.hello', 'screen-workroom.precheck', 'screen-workroom.authorize', 'screen-workroom.resume'],
      ['screen-workroom.hello', 'screen-workroom.authorized'],
    ]) expect(run(refused)).toBeNull();
    expect(screenWorkroomConnectionAnswered('screen-workroom.authorized')).toBe('open');
    expect(screenWorkroomConnectionAnswered('screen-workroom.resumed')).toBe('open');
    expect(screenWorkroomConnectionAnswered('screen-workroom.refused')).toBe('closed');
    expect(screenWorkroomConnectionNext('open', 'screen-workroom.rpc')).toBe('open');
    for (const type of ['screen-workroom.authorize', 'screen-workroom.resume', 'screen-workroom.precheck', 'screen-workroom.hello']) {
      expect(screenWorkroomConnectionNext('open', type)).toBeNull();
    }
    expect(screenWorkroomConnectionNext('closed', 'screen-workroom.rpc')).toBeNull();
  });

  const record = (change: Partial<ScreenWorkroomSessionRecord> = {}): ScreenWorkroomSessionRecord => ({
    sessionId: vectors.authority[1].sessionId,
    deviceFp: on(),
    macFp,
    epoch: base().epoch,
    controllerKeyHash: bytes(vectors.keys.controllerKeyHash),
    resumeToken: new Uint8Array(32).fill(7),
    authorizedAt: now - 3_600_000,
    absoluteDeadline: now - 3_600_000 + SCREEN_WORKROOM_DIRECT_LIMITS.sessionAbsoluteMs,
    idleDeadline: now + 60_000,
    ended: false,
    ...change,
  });

  test('rebind: the same device, the controller key the session was claimed with, a live session — and no new deadline', () => {
    const authority = { deviceFp: on(), controllerKeyHash: bytes(vectors.keys.controllerKeyHash), sessionId: vectors.authority[1].sessionId };
    expect(screenWorkroomCheckRebind(record(), authority, now)).toEqual({ ok: true });
    expect(screenWorkroomCheckRebind(null, authority, now)).toEqual({ ok: false, reason: 'session-unknown' });
    for (const change of [
      { deviceFp: off() }, { controllerKeyHash: new Uint8Array(32) }, { controllerKeyHash: bytes(vectors.keys.controllerKeyHash).slice(0, 31) },
      { sessionId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071' }, { ended: true }, { absoluteDeadline: now }, { idleDeadline: now },
    ] as Partial<ScreenWorkroomSessionRecord>[]) expect(screenWorkroomCheckRebind(record(change), authority, now)).toEqual({ ok: false, reason: 'session-unknown' });
    // Eleven hours in, a rebind reports the hour that is left, not a fresh twelve.
    const late = record({ authorizedAt: now - 11 * 3_600_000, absoluteDeadline: now + 3_600_000 });
    expect(screenWorkroomPolicyFor(late, false, now)).toEqual({ readOnly: false, idleMs: SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs, absoluteMs: 3_600_000 });
    expect(screenWorkroomPolicyFor(record(), true, now).readOnly).toBe(true);
    expect(() => screenWorkroomPolicyFor(record({ absoluteDeadline: now }), false, now)).toThrow();
  });

  test('resume: the device, the session and the current token (constant time), only while the session lives', () => {
    const resume = { deviceFp: on(), sessionId: vectors.authority[1].sessionId, resumeToken: new Uint8Array(32).fill(7) };
    expect(screenWorkroomCheckResume(record(), resume, now)).toEqual({ ok: true });
    expect(screenWorkroomCheckResume(null, resume, now)).toEqual({ ok: false, reason: 'session-unknown' });
    for (const change of [
      { deviceFp: off() }, { sessionId: '4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071' }, { resumeToken: new Uint8Array(32).fill(8) },
      { resumeToken: new Uint8Array(31).fill(7) }, { ended: true }, { absoluteDeadline: now }, { idleDeadline: now },
    ] as Partial<ScreenWorkroomSessionRecord>[]) expect(screenWorkroomCheckResume(record(change), resume, now)).toEqual({ ok: false, reason: 'session-unknown' });
  });

  test('a received ended message decides the session, whatever close code follows', () => {
    expect(screenWorkroomDirectSessionFate(null, 1000)).toBe('keep');
    expect(screenWorkroomDirectSessionFate(null, 1012)).toBe('restart');
    expect(screenWorkroomDirectSessionFate(null, 1008)).toBe('end');
    // A restart that stored its sessions keeps the session for a resume without Face ID (2026-12-17).
    expect(screenWorkroomDirectSessionFate(null, 4012)).toBe('keep');
    for (const reason of SCREEN_WORKROOM_ENDED_REASONS) {
      for (const code of [1000, 1001, 1006, 1008, 1012, 4012]) expect(screenWorkroomDirectSessionFate(reason, code)).toBe('end');
    }
  });

  test('close meanings match the shared vectors (the same table the Swift checks read)', () => {
    for (const [code, meaning] of Object.entries(vectors.close.meaning as Record<string, string>)) {
      expect(screenWorkroomDirectCloseMeaning(Number(code))).toBe(meaning as never);
    }
  });
});
