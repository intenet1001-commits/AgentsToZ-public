/**
 * Cross-device approval for the Screen-registered Workroom (2026-12-17, docs/claude/screen-workroom.md 「다른 기기에서 승인」).
 *
 * 1. The peer bytes and the open id against the shared vectors (the same rows the Swift phone core checks).
 * 2. The real listener, driven with the vectors' exact handshake: `peer.query`, the one-time `peer.enroll` (Face ID device
 *    key), and `peer.authorize` (possession key) that waits for an approver and opens once — or refuses on expiry, closes
 *    on the phone's cancel, and never opens twice.
 * 3. The settings' screen approver list and the possession store.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildRemoteControlRelayPairingUrl,
  encodeRemoteControlRelayBase64Url,
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
} from '../src/remoteControlRelayContract';
import type { ScreenDirectRelayTransport } from '../src/screenDirectRelayTransport';
import {
  parseScreenWorkroomBridgeReply,
  parseScreenWorkroomBridgeRequest,
  SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG,
  SCREEN_WORKROOM_CLI_VERDICT_FLAG,
  SCREEN_WORKROOM_OPEN_FAILURES,
  screenWorkroomConnectionNext,
} from '../src/screenWorkroomDirectContracts';
import {
  importScreenWorkroomEphemeral,
  parseScreenWorkroomSealedMessage,
  serializeScreenWorkroomMessage,
  type ScreenWorkroomAppWorkspace,
  screenWorkroomPeerAuthorityBytes,
  screenWorkroomPeerEnrollBytes,
  screenWorkroomPeerOpenId,
  SCREEN_WORKROOM_DIRECT_LABELS,
  ScreenWorkroomDirectChannel,
} from '../src/screenWorkroomDirectProtocol';
import { ScreenWorkroomGrantStore } from '../src/screenWorkroomGrantStore';
import { SCREEN_WORKROOM_PEER_LATE_CHECK_MS, ScreenWorkroomHost, type ScreenWorkroomAgentPort, type ScreenWorkroomSocket } from '../src/screenWorkroomListener';
import { ScreenWorkroomOracle, type ScreenWorkroomCliRun } from '../src/screenWorkroomOracle';
import {
  createScreenWorkroomPeerPort,
  ScreenWorkroomPeerRegistry,
  ScreenWorkroomPossessionStore,
  screenWorkroomPossessionKeyHash,
  SCREEN_WORKROOM_POSSESSION_FILE,
  type ScreenWorkroomPeerPort,
} from '../src/screenWorkroomPeer';
import { WorkroomPeerApprovalSettings, type ScreenPeerOpen } from '../src/workroomPeerApprovalSettings';
import {
  parseWorkroomPeerApprovalChallenge,
  screenWorkroomPeerOpenLabel,
  SCREEN_WORKROOM_PEER_OPEN,
  workroomPeerApprovalBytes,
  workroomPeerChallengeBytes,
} from '../src/workroomPeerApprovalProtocol';
import {
  WORKROOM_PEER_APPROVAL_REQUEST, WORKROOM_PEER_APPROVAL_SCREEN_FEATURE, parseWorkroomPeerApprovalRelayRequest, parseWorkroomPeerApprovalRelayResult,
  unknownPurposeRow, type WorkroomPeerApprovalRelayActor,
} from '../src/workroomPeerApprovalRelay';

const vectors = JSON.parse(await Bun.file(join(import.meta.dir, 'fixtures/screen-workroom-direct-vectors.json')).text());
const openFixture = JSON.parse(await Bun.file(join(import.meta.dir, 'fixtures/screen-workroom-peer-open-v1.json')).text());
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hexOf = (value: Uint8Array) => Buffer.from(value).toString('hex');
const b64u = encodeRemoteControlRelayBase64Url;
const utf8 = (text: string) => new TextEncoder().encode(text);
const MAC_FP: string = vectors.keys.macFingerprint;
const DEVICE_FP: string = vectors.keys.deviceFingerprint;
const ISSUED_AT: number = vectors.handshake.issuedAt;
const ORIGIN: string = vectors.handshake.origin;
const SCREEN_EXECUTABLE = '/Applications/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen';
const POSSESSION = bytes(vectors.peer.possessionKeyX963);
const CONTROLLER = b64u(bytes(vectors.keys.controllerKeyX963));

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function workdir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'screen-workroom-peer-'));
  folders.push(dir);
  return dir;
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) { if (check()) return; await Bun.sleep(2); }
  throw new Error(`timed out waiting for ${what}`);
}

describe('peer bytes and open id (shared vectors)', () => {
  const transcriptHash = bytes(vectors.handshake.transcriptHash);
  const challenge = JSON.parse(vectors.messages.challenge);
  const hostKey = challenge.hostKey as string;

  test('labels and the possession key hash', () => {
    expect(SCREEN_WORKROOM_DIRECT_LABELS).toMatchObject({
      peerEnroll: 'AgentsToZ Workroom direct peer enroll v1',
      peerAuthority: 'AgentsToZ Workroom direct peer authority v1',
      peerOpenId: 'AgentsToZ Workroom direct peer open id v1',
    });
    expect(screenWorkroomPossessionKeyHash(POSSESSION)).toBe(vectors.peer.possessionKeyHash);
  });

  test('enroll and authority bytes, and the open id, match the vectors', async () => {
    const enroll = await screenWorkroomPeerEnrollBytes({
      screenFp: MAC_FP, transcriptHash, hostId: challenge.hostId, hostKey, deviceFp: DEVICE_FP, possessionKey: b64u(POSSESSION),
    });
    expect(hexOf(enroll)).toBe(vectors.peer.enroll.bytes);
    for (const [index, row] of (vectors.peer.authority as Array<{ mode: 'new' | 'rebind'; sessionId: string | null; bytes: string }>).entries()) {
      const authority = await screenWorkroomPeerAuthorityBytes({
        screenFp: MAC_FP, transcriptHash, hostId: challenge.hostId, hostKey, deviceFp: DEVICE_FP, possessionKey: b64u(POSSESSION),
        controllerKey: CONTROLLER, mode: row.mode, sessionId: row.sessionId,
      });
      expect(hexOf(authority)).toBe(row.bytes);
      const id = vectors.peer.openId[index];
      expect(await screenWorkroomPeerOpenId({ hostId: challenge.hostId, runId: vectors.peer.runId, transcriptHash, mode: row.mode, sessionId: row.sessionId }))
        .toBe(id.openId);
    }
  });

  test('the approver challenge for a Screen open is its own purpose, with its own domains', () => {
    const challenge = parseWorkroomPeerApprovalChallenge(openFixture.challenge)!;
    expect(challenge.purpose).toBe(SCREEN_WORKROOM_PEER_OPEN);
    expect(hexOf(workroomPeerChallengeBytes(challenge))).toBe(openFixture.challengeHex);
    expect(hexOf(workroomPeerApprovalBytes(challenge))).toBe(openFixture.approvalHex);
    // A Screen open names a fingerprint as the requester and carries the 「화면 등록 워크룸 열기 · 」 label.
    expect(parseWorkroomPeerApprovalChallenge({ ...openFixture.challenge, label: 'Codex 워크룸' })).toBeNull();
    expect(parseWorkroomPeerApprovalChallenge({ ...openFixture.challenge, requesterDeviceId: openFixture.challenge.controllerSessionId })).toBeNull();
    expect(screenWorkroomPeerOpenLabel('iPhone\u0000 13')).toBe('화면 등록 워크룸 열기 · iPhone 13');
    expect(screenWorkroomPeerOpenLabel('')).toBe('화면 등록 워크룸 열기 · 등록한 기기');
  });

  test('the peer messages parse strictly', () => {
    expect(parseScreenWorkroomSealedMessage({ type: 'screen-workroom.peer.info', approvers: true, enrolled: false })).toEqual({
      type: 'screen-workroom.peer.info', approvers: true, enrolled: false,
    });
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.peer.info', approvers: true, enrolled: false, x: 1 })).toThrow();
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.peer.pending', expiresAt: 1, approvers: 9 })).toThrow();
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.peer.query', possessionKeyHash: 'AB' })).toThrow();
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.peer.authorize', ...{ possessionKey: 'x' } })).toThrow();
  });

  test('the bridge contract: new ops with exact keys, new failures at the end', () => {
    expect(parseScreenWorkroomBridgeRequest({ v: 1, op: 'peer-status', macFp: MAC_FP })).toEqual({ v: 1, op: 'peer-status', macFp: MAC_FP });
    expect(() => parseScreenWorkroomBridgeRequest({ v: 1, op: 'peer-status', macFp: MAC_FP, deviceKey: 'x' })).toThrow();
    expect(parseScreenWorkroomBridgeReply('peer-status', { v: 1, ok: true, supported: true, enrolled: true, approvers: false }))
      .toEqual({ v: 1, ok: true, supported: true, enrolled: true, approvers: false });
    expect(() => parseScreenWorkroomBridgeReply('peer-status', { v: 1, ok: true, supported: false, enrolled: true, approvers: false })).toThrow();
    expect(SCREEN_WORKROOM_OPEN_FAILURES).toContain('peer-not-enrolled');
    expect(SCREEN_WORKROOM_OPEN_FAILURES.slice(-2)).toEqual(['peer-cancelled', 'peer-unsupported']);
  });
});

/** An in-memory approval port: the test plays the approver. */
class FakePeer implements ScreenWorkroomPeerPort {
  keys = new Map<string, Uint8Array>();
  approversCount = 1;
  opens: Array<{ open: ScreenPeerOpen; label: string; nonce: string; state: string }> = [];
  consumed: string[] = [];
  cancelled: string[] = [];
  #listeners = new Set<(nonce: string) => void>();
  possessionKey(macFp: string, deviceFp: string) { return this.keys.get(`${macFp}:${deviceFp}`) ?? null; }
  enroll(macFp: string, deviceFp: string, key: Uint8Array) { this.keys.set(`${macFp}:${deviceFp}`, key); }
  async approvers() { return this.approversCount; }
  async begin(open: ScreenPeerOpen, label: string) {
    if (this.approversCount === 0) return null;
    const nonce = `nonce-${this.opens.length + 1}`;
    this.opens.push({ open, label, nonce, state: 'pending' });
    return { nonce, expiresAt: ISSUED_AT + 90_000, approvers: this.approversCount };
  }
  state(_open: ScreenPeerOpen, nonce: string) { return this.opens.find(row => row.nonce === nonce)?.state ?? 'revoked'; }
  consume(_open: ScreenPeerOpen, nonce: string) {
    const row = this.opens.find(item => item.nonce === nonce);
    if (!row || row.state !== 'approved') return false;
    row.state = 'consumed';
    this.consumed.push(nonce);
    return true;
  }
  cancel(_open: ScreenPeerOpen, nonce: string | null) {
    if (!nonce) return;
    this.cancelled.push(nonce);
    const row = this.opens.find(item => item.nonce === nonce);
    if (row && row.state === 'pending') row.state = 'cancelled';
  }
  onApproved(listener: (nonce: string) => void) { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  retain() {}
  approve(nonce: string) {
    const row = this.opens.find(item => item.nonce === nonce)!;
    row.state = 'approved';
    for (const listener of [...this.#listeners]) listener(nonce);
  }
}

class Socket implements ScreenWorkroomSocket {
  readonly texts: string[] = [];
  readonly frames: Uint8Array[] = [];
  closed: number | null = null;
  #frame = 0;
  sendText(text: string) { this.texts.push(text); }
  sendBinary(frame: Uint8Array) { this.frames.push(new Uint8Array(frame)); }
  close(code: number) { this.closed ??= code; }
  async nextFrame(): Promise<Uint8Array> { await until(() => this.frames.length > this.#frame, 'a sealed frame'); return this.frames[this.#frame++]!; }
}

async function listener(peer: ScreenWorkroomPeerPort | undefined, appWorkspace?: () => ScreenWorkroomAppWorkspace | null) {
  const clock = { now: ISSUED_AT };
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const run: ScreenWorkroomCliRun = async input => {
    if (input.flag === SCREEN_WORKROOM_CLI_VERDICT_FLAG && input.stdin === vectors.cli.verdictRequest) return { exitCode: 0, stdout: vectors.cli.verdictOutput };
    if (input.flag === SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG && input.stdin === vectors.cli.hostStatementInput) return { exitCode: 0, stdout: vectors.cli.hostStatementOutput };
    return { exitCode: 1, stdout: '' };
  };
  const oracle = new ScreenWorkroomOracle({
    run, checkBinary: async () => ({ ok: true as const, executable: SCREEN_EXECUTABLE }), now: () => clock.now,
    setTimer: (() => 0) as never, clearTimer: () => {},
  });
  const hostKey = b64u(bytes(vectors.keys.hostKeyX963));
  const createAgent = (relay: ScreenDirectRelayTransport, hostId: string): ScreenWorkroomAgentPort => {
    const hostSecret = b64u(new Uint8Array(32).fill(9));
    const url = (pairingId: string, secret: string, expiresAt: string) => buildRemoteControlRelayPairingUrl('https://controller.example.test/remote/', {
      schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId, pairingId, pairingSecret: secret, hostPublicKey: hostKey, expiresAt,
    });
    return {
      initialize: async () => {
        await relay.registerHost({ hostId, hostSecret, hostName: '아젠투지 1호', hostPublicKey: hostKey, ttlSeconds: 3600 });
        return { pairingUrl: url('00000000-0000-4000-8000-000000000000', b64u(new Uint8Array(32)), new Date(clock.now + 60_000).toISOString()) };
      },
      issuePairing: async () => {
        const secret = b64u(new Uint8Array(32).fill(0x44));
        const digest = createHash('sha256').update(secret).digest('hex');
        const row = await relay.createPairing({ hostId, hostSecret, pairingSecretHash: digest });
        return { pairingUrl: url(row.pairingId, secret, row.expiresAt) };
      },
      pollNow: async () => {},
      status: () => ({ sessions: [] }),
      disable: async () => null,
    };
  };
  const host = new ScreenWorkroomHost({
    oracle, grants: new ScreenWorkroomGrantStore(workdir(), { now: () => clock.now }), createAgent, now: () => clock.now,
    ...(peer ? { peer } : {}),
    ...(appWorkspace ? { appWorkspace } : {}),
    random: {
      ephemeral: () => importScreenWorkroomEphemeral(bytes(vectors.keys.hostEphPrivate)),
      resumeToken: () => new Uint8Array(32).fill(0x55),
      uuid: () => crypto.randomUUID(),
    },
    setTimer: ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }) as never,
    clearTimer: ((handle: number) => { if (timers[handle - 1]) timers[handle - 1]!.fn = () => {}; }) as never,
  });
  await host.bind(MAC_FP);
  return { host, timers, clock };
}

/** The vectors' handshake and precheck (counter 0), then the phone's own sealed messages. */
async function prechecked(host: ScreenWorkroomHost) {
  const socket = new Socket();
  const connection = host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' })!;
  connection.receive(vectors.messages.hello);
  await until(() => socket.texts.length > 0, 'the challenge');
  const phone = await ScreenWorkroomDirectChannel.create('phone', {
    phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
  });
  const send = async (value: unknown) => connection.receive(await phone.seal(utf8(typeof value === 'string' ? value : JSON.stringify(value))));
  const read = async () => JSON.parse(new TextDecoder().decode(await phone.open(await socket.nextFrame())));
  await send(vectors.frames.phoneToMac[0].plaintext);
  expect(await read()).toMatchObject({ type: 'screen-workroom.precheck.result', ok: true });
  return { socket, connection, send, read };
}

const peerAuthorize = (index = 0) => {
  const row = vectors.peer.authority[index];
  return { type: 'screen-workroom.peer.authorize', possessionKey: b64u(POSSESSION), controllerKey: CONTROLLER, mode: row.mode, sessionId: row.sessionId, sig: row.sig };
};

describe('the listener: query, one-time enroll, open on another device\'s approval', () => {
  test('a Mac without the port answers 「no approvers」 and refuses enroll/authorize', async () => {
    const { host } = await listener(undefined);
    const query = await prechecked(host);
    await query.send({ type: 'screen-workroom.peer.query', possessionKeyHash: null });
    expect(await query.read()).toEqual({ type: 'screen-workroom.peer.info', approvers: false, enrolled: false });
    await until(() => query.socket.closed !== null, 'close');
    expect(query.socket.closed).toBe(1000);
    const authorize = await prechecked(host);
    await authorize.send(peerAuthorize());
    expect(await authorize.read()).toEqual({ type: 'screen-workroom.refused', reason: 'peer-unavailable' });
    await host.dispose();
  });

  test('enroll binds the possession key with the device key\'s one signature; query then says enrolled', async () => {
    const peer = new FakePeer();
    const { host } = await listener(peer);
    const before = await prechecked(host);
    await before.send({ type: 'screen-workroom.peer.query', possessionKeyHash: vectors.peer.possessionKeyHash });
    expect(await before.read()).toEqual({ type: 'screen-workroom.peer.info', approvers: true, enrolled: false });

    // A signature by the possession key itself (not the Face ID device key) enrolls nothing.
    const forged = await prechecked(host);
    await forged.send({ type: 'screen-workroom.peer.enroll', deviceKey: b64u(bytes(vectors.keys.devicePublicX963)), possessionKey: b64u(POSSESSION), sig: vectors.peer.authority[0].sig });
    expect(await forged.read()).toEqual({ type: 'screen-workroom.refused', reason: 'authority-invalid' });
    expect(peer.keys.size).toBe(0);

    const enroll = await prechecked(host);
    await enroll.send({ type: 'screen-workroom.peer.enroll', deviceKey: b64u(bytes(vectors.keys.devicePublicX963)), possessionKey: b64u(POSSESSION), sig: vectors.peer.enroll.sig });
    expect(await enroll.read()).toEqual({ type: 'screen-workroom.peer.enrolled' });
    expect(hexOf(peer.possessionKey(MAC_FP, DEVICE_FP)!)).toBe(vectors.peer.possessionKeyX963);

    const after = await prechecked(host);
    await after.send({ type: 'screen-workroom.peer.query', possessionKeyHash: vectors.peer.possessionKeyHash });
    expect(await after.read()).toEqual({ type: 'screen-workroom.peer.info', approvers: true, enrolled: true });
    // A different hash (another key on the phone) is not enrolled.
    const other = await prechecked(host);
    await other.send({ type: 'screen-workroom.peer.query', possessionKeyHash: 'ab'.repeat(32) });
    expect(await other.read()).toMatchObject({ enrolled: false });
    await host.dispose();
  });

  test('not enrolled is said before anything is asked; a wrong key is refused', async () => {
    const peer = new FakePeer();
    const { host } = await listener(peer);
    const first = await prechecked(host);
    await first.send(peerAuthorize());
    expect(await first.read()).toEqual({ type: 'screen-workroom.refused', reason: 'peer-not-enrolled' });
    expect(peer.opens).toHaveLength(0);
    peer.enroll(MAC_FP, DEVICE_FP, bytes(vectors.keys.controllerKeyX963));
    const wrong = await prechecked(host);
    await wrong.send(peerAuthorize());
    expect(await wrong.read()).toEqual({ type: 'screen-workroom.refused', reason: 'authority-invalid' });
    expect(peer.opens).toHaveLength(0);
    await host.dispose();
  });

  test('pending, then one approval opens once; a second approval event opens nothing more', async () => {
    const peer = new FakePeer();
    peer.enroll(MAC_FP, DEVICE_FP, POSSESSION);
    const { host } = await listener(peer);
    const phone = await prechecked(host);
    await phone.send(peerAuthorize());
    expect(await phone.read()).toEqual({ type: 'screen-workroom.peer.pending', expiresAt: ISSUED_AT + 90_000, approvers: 1 });
    expect(peer.opens).toHaveLength(1);
    const { open, label, nonce } = peer.opens[0]!;
    expect(open).toMatchObject({ screenHostId: vectors.hostId.hostId, deviceFp: DEVICE_FP, possessionKeyHash: vectors.peer.possessionKeyHash });
    expect(label.startsWith('화면 등록 워크룸 열기 · ')).toBe(true);
    // Anything else while waiting is not accepted.
    peer.approve(nonce);
    const authorized = await phone.read();
    expect(authorized).toMatchObject({ type: 'screen-workroom.authorized', mode: 'new' });
    expect(peer.consumed).toEqual([nonce]);
    peer.approve(nonce);
    await Bun.sleep(10);
    expect(peer.consumed).toEqual([nonce]);
    expect(phone.socket.closed).toBeNull();
    await host.dispose();
  });

  test('the window ends without an approval: peer-expired; closing the connection cancels the challenge', async () => {
    const peer = new FakePeer();
    peer.enroll(MAC_FP, DEVICE_FP, POSSESSION);
    const { host, timers } = await listener(peer);
    const phone = await prechecked(host);
    await phone.send(peerAuthorize());
    await phone.read();
    // Review 2026-12-17: the first look is just before the window ends (an approval missed by the wake-up still opens);
    // only then the refusal, just after it.
    const early = timers.find(timer => timer.ms === 90_000 - SCREEN_WORKROOM_PEER_LATE_CHECK_MS);
    expect(early).toBeDefined();
    expect(timers.some(timer => timer.ms === 91_000)).toBe(false);
    const before = timers.length;
    early!.fn();
    await until(() => timers.length > before, 'the final timer');
    const expiry = timers[timers.length - 1]!;
    expect(expiry.ms).toBeGreaterThan(SCREEN_WORKROOM_PEER_LATE_CHECK_MS);
    peer.opens[0]!.state = 'expired';
    expiry.fn();
    expect(await phone.read()).toEqual({ type: 'screen-workroom.refused', reason: 'peer-expired' });

    const second = await prechecked(host);
    await second.send(peerAuthorize());
    await second.read();
    const nonce = peer.opens[1]!.nonce;
    second.connection.peerClosed();
    await until(() => peer.cancelled.includes(nonce), 'the cancel');
    peer.approve(nonce);
    await Bun.sleep(10);
    expect(peer.consumed).toEqual([]);
    await host.dispose();
  });

  test('no approver reachable: peer-unavailable, nothing waits', async () => {
    const peer = new FakePeer();
    peer.enroll(MAC_FP, DEVICE_FP, POSSESSION);
    peer.approversCount = 0;
    const { host } = await listener(peer);
    const phone = await prechecked(host);
    await phone.send(peerAuthorize());
    expect(await phone.read()).toEqual({ type: 'screen-workroom.refused', reason: 'peer-unavailable' });
    await host.dispose();
  });
});

describe('the possession store', () => {
  test('per Mac identity, retained only for listed devices, unreadable is an error', () => {
    const dir = workdir();
    const store = new ScreenWorkroomPossessionStore(dir, () => 5);
    expect(store.get(MAC_FP, DEVICE_FP)).toBeNull();
    store.put(MAC_FP, DEVICE_FP, POSSESSION);
    expect(hexOf(store.get(MAC_FP, DEVICE_FP)!)).toBe(vectors.peer.possessionKeyX963);
    expect(store.get('cd'.repeat(32), DEVICE_FP)).toBeNull();
    store.retainOnly(MAC_FP, ['ab'.repeat(32)]);
    expect(store.get(MAC_FP, DEVICE_FP)).toBeNull();
    writeFileSync(join(dir, SCREEN_WORKROOM_POSSESSION_FILE), '{not json');
    expect(() => store.get(MAC_FP, DEVICE_FP)).toThrow();
  });
});

describe('the settings: screen approvers', () => {
  const id = (tail: number) => `1b000000-1111-4111-8111-${tail.toString().padStart(12, '0')}`;
  const actor = (tail: number): WorkroomPeerApprovalRelayActor => ({
    controllerSessionId: id(tail), requesterDeviceId: id(tail + 10), requesterKeyFingerprint: tail.toString(16).repeat(64),
  });

  test('only a chosen approver gets the challenge; the approval is spent once; removal revokes it', async () => {
    const dir = workdir();
    const approver = actor(2);
    const sessions = new Map([[approver.controllerSessionId, { actor: approver, name: '아이패드' }]]);
    const registry = new ScreenWorkroomPeerRegistry();
    let now = 1_000;
    const settings = new WorkroomPeerApprovalSettings(dir, id(20), {
      registration: (session: string) => sessions.get(session) ?? null,
      active: (value: WorkroomPeerApprovalRelayActor) => sessions.get(value.controllerSessionId)?.actor.requesterKeyFingerprint === value.requesterKeyFingerprint,
      room: () => null,
      screenRequest: (open: ScreenPeerOpen) => registry.label(open),
      now: () => now,
    });
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = key.publicKey.export({ format: 'jwk' });
    const keyString = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
    const send = (request: Record<string, unknown>) => settings.relay.perform({
      type: WORKROOM_PEER_APPROVAL_REQUEST, requestId: crypto.randomUUID(), sessionToken: 'A'.repeat(43), ...request,
    } as never, approver, () => true, async () => false);
    await send({ operation: 'enroll', publicKey: keyString });
    // Review 2026-12-17: an approval app that never read `inbox-screen` is not offered for Screen opens, and cannot be chosen.
    expect(settings.review().candidates[0]!.screenEligible).toBeUndefined();
    expect(settings.updateScreenApprovers(0, [{ sessionId: settings.review().candidates[0]!.sessionId, fingerprint: settings.review().candidates[0]!.fingerprint }])).toBeNull();
    await send({ operation: 'inbox-screen' });
    const candidate = settings.review().candidates[0]!;
    expect(candidate.screenEligible).toBe(true);
    const port = createScreenWorkroomPeerPort({ store: new ScreenWorkroomPossessionStore(dir), registry, settings: () => settings });
    expect(await port.approvers()).toBe(0);
    const open: ScreenPeerOpen = { screenHostId: vectors.hostId.hostId, deviceFp: DEVICE_FP, possessionKeyHash: vectors.peer.possessionKeyHash, openId: vectors.peer.openId[0].openId };
    expect(await port.begin(open, '화면 등록 워크룸 열기 · iPhone 13', () => true)).toBeNull();

    const review = settings.updateScreenApprovers(0, [{ sessionId: candidate.sessionId, fingerprint: candidate.fingerprint }]);
    expect(review?.screenApprovers).toHaveLength(1);
    expect(await port.approvers()).toBe(1);
    const approved: string[] = [];
    port.onApproved(nonce => approved.push(nonce));
    const started = await port.begin(open, '화면 등록 워크룸 열기 · iPhone 13', () => true);
    expect(started).toMatchObject({ approvers: 1 });
    // A plain inbox (an older approver app) never carries a Screen open; `inbox-screen` does.
    const plain = await send({ operation: 'inbox' });
    expect(plain).toMatchObject({ ok: true, body: [] });
    const inbox = await send({ operation: 'inbox-screen' });
    if (!inbox.ok || !Array.isArray(inbox.body)) throw new Error('expected an inbox');
    const challenge = (inbox.body[0] as { challenge: NonNullable<ReturnType<typeof parseWorkroomPeerApprovalChallenge>> }).challenge;
    expect(challenge).toMatchObject({ purpose: SCREEN_WORKROOM_PEER_OPEN, requesterDeviceId: DEVICE_FP, workroomSessionId: open.openId, workroomLabel: '화면 등록 워크룸 열기 · iPhone 13' });
    const signature = nodeSign('sha256', workroomPeerApprovalBytes(challenge), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    expect(await send({ operation: 'approve', nonce: challenge.nonce, signature })).toMatchObject({ ok: true, body: { state: 'approved' } });
    expect(approved).toEqual([started!.nonce]);
    expect(port.state(open, started!.nonce)).toBe('approved');
    expect(port.consume(open, started!.nonce)).toBe(true);
    expect(port.consume(open, started!.nonce)).toBe(false);

    // A second open, then the approver is removed: the pending challenge is revoked, nothing can be spent.
    const again = await port.begin(open, '화면 등록 워크룸 열기 · iPhone 13', () => true);
    settings.updateScreenApprovers(1, []);
    expect(port.state(open, again!.nonce)).toBe('revoked');
    expect(port.consume(open, again!.nonce)).toBe(false);
    now += 1;
  });
});

// Review 2026-12-17: one row an approver app cannot read must not cost it the whole inbox (re-auth and agent requests too).
describe('inbox rows of an unknown purpose', () => {
  test('are skipped, while a known row that does not validate still fails the inbox', () => {
    const future = { challenge: { purpose: 'some-later-purpose', nonce: 'x' }, signature: 'y' };
    expect(unknownPurposeRow(future)).toBe(true);
    expect(unknownPurposeRow({ challenge: { purpose: SCREEN_WORKROOM_PEER_OPEN }, signature: 'y' })).toBe(false);
    expect(unknownPurposeRow({ challenge: {}, signature: 'y' })).toBe(false);
    const result = (body: unknown) => parseWorkroomPeerApprovalRelayResult({ type: 'workroom-peer-approval.result', requestId: crypto.randomUUID(), ok: true, body });
    expect(result([future])).toMatchObject({ ok: true, body: [] });
    expect(result([future, { challenge: { purpose: SCREEN_WORKROOM_PEER_OPEN, nonce: 'bad' }, signature: 'y' }])).toBeNull();
  });

  test('an older approver reads the plain inbox; the new reads are their own operation and proxy action', () => {
    const base = { type: WORKROOM_PEER_APPROVAL_REQUEST, requestId: crypto.randomUUID(), sessionToken: 'A'.repeat(43) };
    expect(parseWorkroomPeerApprovalRelayRequest({ ...base, operation: 'inbox-screen' })).toMatchObject({ operation: 'inbox-screen' });
    expect(parseWorkroomPeerApprovalRelayRequest({ ...base, operation: 'inbox-screen', screen: true })).toBeNull();
    expect(WORKROOM_PEER_APPROVAL_SCREEN_FEATURE).toBe('workroom-peer-approval-screen-v1');
  });
});

// ── 「등록된 Mac에서 설정 받기」 (2026-12-17): the app workspace from the Mac the phone is Screen-registered with ──────────
describe('the app workspace from a registered Mac (workspace.query)', () => {
  const WORKSPACE = JSON.parse(vectors.workspace.info).workspace as ScreenWorkroomAppWorkspace;
  const jwt = (payload: object) => [{ alg: 'HS256', typ: 'JWT' }, payload].map(part => b64u(utf8(JSON.stringify(part)))).join('.') + '.c2lnbmF0dXJl';

  test('the shared vectors: exact serialization both ways', () => {
    for (const text of [vectors.workspace.query, vectors.workspace.info, vectors.workspace.none]) {
      expect(serializeScreenWorkroomMessage(parseScreenWorkroomSealedMessage(JSON.parse(text)))).toBe(text);
    }
  });

  test('only public values parse: https origins without a path and an anon/publishable key', () => {
    const info = (workspace: unknown) => ({ type: 'screen-workroom.workspace.info', workspace });
    expect(parseScreenWorkroomSealedMessage(info({ ...WORKSPACE, anonKey: jwt({ role: 'anon', ref: 'x' }) }))).toMatchObject({ type: 'screen-workroom.workspace.info' });
    for (const bad of [
      { ...WORKSPACE, anonKey: jwt({ role: 'service_role', ref: 'x' }) },
      { ...WORKSPACE, anonKey: 'sb_secret_0123456789abcdefABCDEF' },
      { ...WORKSPACE, anonKey: 'short' },
      { ...WORKSPACE, portalOrigin: 'http://workspace-portal.example.test' },
      { ...WORKSPACE, supabaseUrl: 'https://workspace-data.example.test/rest' },
      { ...WORKSPACE, supabaseUrl: 'https://user@workspace-data.example.test' },
      { ...WORKSPACE, extra: 1 },
      { portalOrigin: WORKSPACE.portalOrigin, supabaseUrl: WORKSPACE.supabaseUrl },
    ]) expect(() => parseScreenWorkroomSealedMessage(info(bad))).toThrow();
    expect(() => parseScreenWorkroomSealedMessage({ type: 'screen-workroom.workspace.query', x: 1 })).toThrow();
  });

  test('the connection table: one request after an accepted precheck, never before it', () => {
    expect(screenWorkroomConnectionNext('prechecked', 'screen-workroom.workspace.query')).toBe('answering');
    expect(screenWorkroomConnectionNext('challenged', 'screen-workroom.workspace.query')).toBeNull();
    expect(screenWorkroomConnectionNext('open', 'screen-workroom.workspace.query')).toBeNull();
    // The Mac's answer is never accepted from the phone.
    expect(screenWorkroomConnectionNext('prechecked', 'screen-workroom.workspace.info')).toBeNull();
  });

  test('a registered phone gets the public values, then 1000; no session, pairing or challenge is made', async () => {
    const peer = new FakePeer();
    let reads = 0;
    const { host } = await listener(peer, () => { reads += 1; return WORKSPACE; });
    const asked = await prechecked(host);
    await asked.send(vectors.workspace.query);
    expect(await asked.read()).toEqual(JSON.parse(vectors.workspace.info));
    await until(() => asked.socket.closed !== null, 'close');
    expect(asked.socket.closed).toBe(1000);
    expect(reads).toBe(1);
    expect(host.sessions()).toHaveLength(0);
    expect(peer.opens).toHaveLength(0);
    await host.dispose();
  });

  test('no project, a doubtful key or a throwing reader is answered null — never sent', async () => {
    for (const reader of [
      () => null,
      () => ({ ...WORKSPACE, anonKey: jwt({ role: 'service_role', ref: 'x' }) }),
      () => { throw new Error('portal.json unreadable'); },
    ]) {
      const { host } = await listener(undefined, reader);
      const asked = await prechecked(host);
      await asked.send(vectors.workspace.query);
      expect(await asked.read()).toEqual(JSON.parse(vectors.workspace.none));
      await host.dispose();
    }
    // A Mac without the reader at all (a source server) answers null too.
    const { host } = await listener(undefined);
    const asked = await prechecked(host);
    await asked.send(vectors.workspace.query);
    expect(await asked.read()).toEqual(JSON.parse(vectors.workspace.none));
    await host.dispose();
  });

  test('before a precheck the query closes the connection (1002) without asking the reader', async () => {
    let reads = 0;
    const { host } = await listener(undefined, () => { reads += 1; return WORKSPACE; });
    const socket = new Socket();
    const connection = host.connect(socket, { origin: ORIGIN, source: '192.168.1.31' })!;
    connection.receive(vectors.messages.hello);
    await until(() => socket.texts.length > 0, 'the challenge');
    const phone = await ScreenWorkroomDirectChannel.create('phone', {
      phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
    });
    connection.receive(await phone.seal(utf8(vectors.workspace.query)));
    await until(() => socket.closed !== null, 'close');
    expect(socket.closed).toBe(1002);
    expect(socket.frames).toHaveLength(0);
    expect(reads).toBe(0);
    await host.dispose();
  });
});
