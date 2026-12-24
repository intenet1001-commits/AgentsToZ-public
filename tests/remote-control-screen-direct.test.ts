import { describe, expect, test } from 'bun:test';
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  encodeRemoteControlRelayBase64Url,
} from '../src/remoteControlRelayContract';
import {
  REMOTE_CONTROL_RELAY_FALLBACK_ERROR,
  RemoteControlRelayController,
  type RemoteControlRelayControllerSnapshot,
} from '../src/remoteControlRelayController';
import {
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
} from '../src/remoteControlRelayCrypto';
import { RemoteControlRelayRpcError } from '../src/remoteControlRelayRpcClient';
import {
  REMOTE_CONTROL_RELAY_SESSION_DATABASE,
  type RemoteControlRelaySessionStorage,
} from '../src/remoteControlRelaySessionVault';
import {
  RemoteControlScreenDirectTransport,
  SCREEN_DIRECT_PAIRING_CONTROLLER_URL,
  ScreenWorkroomBridge,
  ScreenWorkroomBridgeError,
  relayBootstrapsToSeal,
  screenDirectPairingUrl,
  screenDirectCallNeverLeft,
  screenDirectPollTargets,
  screenDirectSessionSurelyOver,
  screenWorkroomBridgePort,
  SCREEN_DIRECT_EXPIRY_MARGIN_MS,
  type ScreenWorkroomBridgePort,
} from '../src/remoteControlScreenDirectTransport';
import {
  REMOTE_CONTROL_SCREEN_DIRECT_DATABASE,
  REMOTE_CONTROL_SCREEN_DIRECT_STORE,
  RemoteControlScreenDirectVault,
} from '../src/remoteControlScreenDirectVault';
import {
  SCREEN_WORKROOM_APPROVING_TEXT,
  SCREEN_WORKROOM_ENDED_TEXT,
  SCREEN_WORKROOM_FACE_ID_BUTTON,
  SCREEN_WORKROOM_NOT_ADVERTISED_TEXT,
  SCREEN_WORKROOM_OUT_OF_REACH_BANNER,
  SCREEN_WORKROOM_PAUSED_BANNER,
  SCREEN_WORKROOM_REAUTH_TEXT,
  SCREEN_WORKROOM_RESTARTED_TEXT,
  SCREEN_WORKROOM_EXPIRED_TEXT,
  SCREEN_WORKROOM_SESSION_GONE_TEXT,
  SCREEN_WORKROOM_HELD_TEXT,
  screenWorkroomOpensOnTabTap,
  screenWorkroomRebindEndedText,
  screenWorkroomReopenedText,
  screenWorkroomCardTitle,
  screenWorkroomDiscoveryHint,
  screenWorkroomNoticePlace,
  screenWorkroomOpenFailureText,
  screenWorkroomSessionNotice,
  screenDirectStatusError,
  SCREEN_DIRECT_RELAY_FALLBACK_ERROR,
} from '../src/remoteControlScreenText';
import { SCREEN_WORKROOM_BRIDGE_ERROR_CODES, SCREEN_WORKROOM_OPEN_FAILURES, screenWorkroomBridgeUnsent } from '../src/screenWorkroomDirectContracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenWorkroomHostId } from '../src/screenWorkroomDirectProtocol';

const now = Date.parse('2099-08-30T12:00:00.000Z');
const expiresAt = '2099-08-30T12:30:00.000Z';
const pairingExpiresAt = '2099-08-30T12:02:00.000Z';
const macFp = 'ab'.repeat(32);
const otherMacFp = 'cd'.repeat(32);
const sessionId = '33333333-3333-4333-8333-333333333333';
const controllerId = '44444444-4444-4444-8444-444444444444';
const pairingId = '22222222-2222-4222-8222-222222222222';
const pairingSecret = encodeRemoteControlRelayBase64Url(new Uint8Array(32).fill(7));
const connectionId = 'conn_0123456789abcdef';

type Reply = (message: Record<string, unknown>) => unknown;

class FakePort implements ScreenWorkroomBridgePort {
  posted: Array<Record<string, unknown>> = [];
  constructor(public reply: Reply) {}
  async postMessage(message: unknown) {
    this.posted.push(message as Record<string, unknown>);
    return this.reply(message as Record<string, unknown>);
  }
}

async function hostFixture() {
  const hostId = await screenWorkroomHostId(macFp);
  const hostKeys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
  const hostPublicKeyFingerprint = await fingerprintRemoteControlRelayPublicKey(hostPublicKey);
  const claim = {
    sessionId, controllerId, hostId, hostName: '아젠투지 1호', hostPublicKey, hostPublicKeyFingerprint,
    approvalState: 'pending', expiresAt,
  };
  const pairingUrl = screenDirectPairingUrl({ hostId, pairingId, pairingSecret, hostPublicKey, expiresAt: pairingExpiresAt });
  return { hostId, hostPublicKey, claim, pairingUrl };
}

const ok = (result: unknown) => ({ v: 1, ok: true, result });
const err = (code: string) => ({ v: 1, ok: false, error: { code } });

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try { await run(); } catch (error) {
    expect(error).toBeInstanceOf(RemoteControlRelayRpcError);
    return (error as RemoteControlRelayRpcError).code;
  }
  throw new Error('expected a failure');
}

describe('screen-direct bridge port', () => {
  test('exists only where the document-start flag and the handler are both present', () => {
    const handler = { postMessage: async () => null };
    expect(screenWorkroomBridgePort({} as never)).toBeNull();
    expect(screenWorkroomBridgePort({ webkit: { messageHandlers: { agentstozScreenWorkroom: handler } } } as never)).toBeNull();
    expect(screenWorkroomBridgePort({ __agentstozScreenWorkroomV1: true } as never)).toBeNull();
    expect(screenWorkroomBridgePort({ __agentstozScreenWorkroomV1: 'yes', webkit: { messageHandlers: { agentstozScreenWorkroom: handler } } } as never)).toBeNull();
    expect(screenWorkroomBridgePort({ __agentstozScreenWorkroomV1: true, webkit: { messageHandlers: { agentstozScreenWorkroom: handler } } } as never)).toBe(handler);
  });

  test('list parses the native rows and refuses unknown keys', async () => {
    const port = new FakePort(() => ({ v: 1, ok: true, macs: [{ macFp, name: '아젠투지 1호', discovery: 'workroom' }] }));
    const bridge = new ScreenWorkroomBridge(port);
    expect(await bridge.list()).toEqual([{ macFp, name: '아젠투지 1호', discovery: 'workroom' }]);
    expect(port.posted).toEqual([{ v: 1, op: 'list' }]);
    port.reply = () => ({ v: 1, ok: true, macs: [{ macFp, name: 'x', discovery: 'workroom', address: '10.0.0.2' }] });
    await expect(bridge.list()).rejects.toThrow();
  });

  test('open never posts a request that does not parse, and returns the native refusal as data', async () => {
    const keys = await generateRemoteControlRelayKeyPair();
    const controllerKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
    const port = new FakePort(() => ({ v: 1, ok: false, reason: 'not-enabled' }));
    const bridge = new ScreenWorkroomBridge(port);
    await expect(bridge.open({ macFp, controllerKey: 'nope', mode: 'new', sessionId: null })).rejects.toThrow();
    expect(port.posted).toHaveLength(0);
    expect(await bridge.open({ macFp, controllerKey, mode: 'new', sessionId: null })).toEqual({ v: 1, ok: false, reason: 'not-enabled' });
    expect(port.posted).toEqual([{ v: 1, op: 'open', macFp, controllerKey, mode: 'new', sessionId: null }]);
  });
});

describe('screen-direct transport (I6 error shapes)', () => {
  test('carries each controller call as one bridge rpc with increasing ids', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(message => {
      switch (message.method) {
        case 'claim': return ok(fixture.claim);
        case 'status': return ok({ sessionId, controllerId, approvalState: 'approved', hostEnabled: true, hostExpiresAt: expiresAt,
          sessionExpiresAt: expiresAt, revokedAt: null, hostLastSeenAt: null });
        case 'receive': return ok([]);
        default: return ok(null);
      }
    });
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    const keys = await generateRemoteControlRelayKeyPair();
    const controllerPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
    expect(await transport.claimPairing({ pairingId, pairingSecret, controllerName: '내 iPhone', controllerPublicKey })).toEqual(fixture.claim as never);
    expect((await transport.status(fixture.hostId, sessionId)).approvalState).toBe('approved');
    expect(await transport.receiveEnvelopes(fixture.hostId, sessionId, '0')).toEqual([]);
    await transport.acknowledge(fixture.hostId, sessionId, '3');
    await transport.revoke(fixture.hostId, sessionId);
    expect(port.posted.map(message => [message.id, message.method, message.connectionId])).toEqual([
      [1, 'claim', connectionId], [2, 'status', connectionId], [3, 'receive', connectionId], [4, 'ack', connectionId], [5, 'revoke', connectionId],
    ]);
    expect(port.posted[2]!.params).toEqual({ hostId: fixture.hostId, sessionId, afterRelaySequence: '0' });
    expect(port.posted[3]!.params).toEqual({ hostId: fixture.hostId, sessionId, throughRelaySequence: '3' });
  });

  test('a bridge that fails to answer is an unknown outcome, never a safe resend', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(() => { throw new Error('web content process went away'); });
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    expect(await codeOf(() => transport.revoke(fixture.hostId, sessionId))).toBe('RELAY_REQUEST_FAILED');
  });

  test('native codes pass through: not sent stays definite, a malformed answer is invalid', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(() => err('RELAY_CONNECTION_FAILED'));
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    expect(await codeOf(() => transport.acknowledge(fixture.hostId, sessionId, '1'))).toBe('RELAY_CONNECTION_FAILED');
    port.reply = () => err('RELAY_REQUEST_FAILED');
    expect(await codeOf(() => transport.acknowledge(fixture.hostId, sessionId, '1'))).toBe('RELAY_REQUEST_FAILED');
    port.reply = () => ({ v: 1, ok: true, result: null, extra: 1 });
    expect(await codeOf(() => transport.acknowledge(fixture.hostId, sessionId, '1'))).toBe('RELAY_RESPONSE_INVALID');
    port.reply = () => ok({ unexpected: true });
    expect(await codeOf(() => transport.acknowledge(fixture.hostId, sessionId, '1'))).toBe('RELAY_RESPONSE_INVALID');
    port.reply = () => ok([{ relaySequence: '1', envelope: { nope: true } }]);
    expect(await codeOf(() => transport.receiveEnvelopes(fixture.hostId, sessionId, '0'))).toBe('RELAY_RESPONSE_INVALID');
    port.reply = () => err('REMOTE_CONTROL_SESSION_ACCESS_DENIED');
    expect(await codeOf(() => transport.status(fixture.hostId, sessionId))).toBe('REMOTE_CONTROL_SESSION_ACCESS_DENIED');
  });

  test('every failure over the bridge says it came from the Screen-registered connection (the page words it for that)', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(() => err('REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED'));
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    const failureOf = async (run: () => Promise<unknown>) => {
      try { await run(); } catch (error) { return error; }
      throw new Error('expected a failure');
    };
    for (const reply of [() => err('REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED'), () => err('RELAY_CONNECTION_FAILED'),
      () => { throw new Error('gone'); }, () => ({ v: 1, ok: true, result: null, extra: 1 })]) {
      port.reply = reply;
      const error = await failureOf(() => transport.status(fixture.hostId, sessionId));
      expect(error).toBeInstanceOf(ScreenWorkroomBridgeError);
      expect(error).toBeInstanceOf(RemoteControlRelayRpcError);
    }
    // A relay RPC failure is not one: the general wording stays for the Supabase relay.
    expect(new RemoteControlRelayRpcError('RELAY_CONNECTION_FAILED')).not.toBeInstanceOf(ScreenWorkroomBridgeError);
  });

  test('Face ID due, a restarted Mac and an ended session each reach the page once per failure', async () => {
    const fixture = await hostFixture();
    const seen: string[] = [];
    const port = new FakePort(() => err('REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH'));
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId, onAttention: kind => seen.push(kind) });
    expect(await codeOf(() => transport.status(fixture.hostId, sessionId))).toBe('REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH');
    port.reply = () => err('REMOTE_CONTROL_SESSION_NOT_FOUND');
    expect(await codeOf(() => transport.status(fixture.hostId, sessionId))).toBe('REMOTE_CONTROL_SESSION_NOT_FOUND');
    port.reply = () => err('REMOTE_CONTROL_SESSION_REVOKED');
    expect(await codeOf(() => transport.status(fixture.hostId, sessionId))).toBe('REMOTE_CONTROL_SESSION_REVOKED');
    port.reply = () => err('RELAY_CONNECTION_FAILED');
    await codeOf(() => transport.status(fixture.hostId, sessionId));
    expect(seen).toEqual(['reauth', 'restarted', 'ended']);
  });

  test('rebind moves later calls to the new native connection; a malformed id is refused', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(() => ok(null));
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    expect(() => transport.rebind('bad id')).toThrow();
    transport.rebind('conn_fedcba9876543210');
    await transport.revoke(fixture.hostId, sessionId);
    expect(port.posted.at(-1)!.connectionId).toBe('conn_fedcba9876543210');
    expect(() => new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId: 'x' })).toThrow();
  });
});

describe('controller key injection', () => {
  test('claims with the key the page made (bound by Face ID), and keeps today\'s behaviour without it', async () => {
    const fixture = await hostFixture();
    const injected = await generateRemoteControlRelayKeyPair();
    const injectedPublic = await exportRemoteControlRelayPublicKey(injected.publicKey);
    const claimedKeys: string[] = [];
    const port = new FakePort(message => {
      if (message.method === 'claim') claimedKeys.push((message.params as { controllerPublicKey: string }).controllerPublicKey);
      return message.method === 'claim' ? ok(fixture.claim) : ok(null);
    });
    const controller = new RemoteControlRelayController({
      transport: new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId }),
      pairingUrl: fixture.pairingUrl, keyPair: injected, controllerName: '내 iPhone', now: () => now,
    });
    expect((await controller.initialize()).state).toBe('approval-required');
    expect(claimedKeys).toEqual([injectedPublic]);
    expect(controller.status().controllerKeyFingerprint).toBe(await fingerprintRemoteControlRelayPublicKey(injectedPublic));

    const generated = new RemoteControlRelayController({
      transport: new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId }),
      pairingUrl: fixture.pairingUrl, controllerName: '내 iPhone', now: () => now,
    });
    await generated.initialize();
    expect(claimedKeys).toHaveLength(2);
    expect(claimedKeys[1]).not.toBe(injectedPublic);
  });

  test('a key belongs to a new claim only, and must be a P-256 ECDH pair', async () => {
    const fixture = await hostFixture();
    const injected = await generateRemoteControlRelayKeyPair();
    const port = new FakePort(message => message.method === 'claim' ? ok(fixture.claim) : ok(null));
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId });
    expect(() => new RemoteControlRelayController({ transport, restoredSession: { schemaVersion: 1 }, keyPair: injected, controllerName: '내 iPhone' }))
      .toThrow('REMOTE_CONTROL_CONTROLLER_SOURCE_INVALID');
    const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
    const controller = new RemoteControlRelayController({ transport, pairingUrl: fixture.pairingUrl, keyPair: signing, controllerName: '내 iPhone', now: () => now });
    await expect(controller.initialize()).rejects.toThrow();
    expect(port.posted).toHaveLength(0);
  });
});

class MemoryStorage implements RemoteControlRelaySessionStorage {
  records = new Map<string, unknown>();
  async read(recordKey: string) { return this.records.get(recordKey) ?? null; }
  async write(recordKey: string, value: unknown) { this.records.set(recordKey, value); }
  async delete(recordKey: string) { this.records.delete(recordKey); }
  async entries() { return [...this.records].map(([recordKey, value]) => ({ recordKey, value })); }
  async clear() { this.records.clear(); }
}

async function claimedSnapshot(): Promise<{ snapshot: RemoteControlRelayControllerSnapshot; controllerKey: string }> {
  const fixture = await hostFixture();
  const keyPair = await generateRemoteControlRelayKeyPair();
  let saved: RemoteControlRelayControllerSnapshot | null = null;
  const port = new FakePort(message => message.method === 'claim' ? ok(fixture.claim) : ok(null));
  const controller = new RemoteControlRelayController({
    transport: new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId }),
    pairingUrl: fixture.pairingUrl, keyPair, controllerName: '내 iPhone', now: () => now,
    onSessionChanged: snapshot => { saved = snapshot; },
  });
  await controller.initialize();
  expect(saved).not.toBeNull();
  return { snapshot: saved!, controllerKey: await exportRemoteControlRelayPublicKey(keyPair.publicKey) };
}

describe('screen-direct vault', () => {
  test('is its own sealed store, apart from the relay sessions', () => {
    expect(REMOTE_CONTROL_SCREEN_DIRECT_STORE).toBe('sealed-screen-direct');
    expect(REMOTE_CONTROL_SCREEN_DIRECT_DATABASE).not.toBe(REMOTE_CONTROL_RELAY_SESSION_DATABASE);
  });

  test('keeps one session per Mac fingerprint with its controller key, exactly as the controller wrote it', async () => {
    const storage = new MemoryStorage();
    const vault = new RemoteControlScreenDirectVault({ storage, now: () => now });
    const { snapshot, controllerKey } = await claimedSnapshot();
    const written = { ...snapshot, sendSequence: 7, pendingOutbound: null };
    await vault.save(macFp, controllerKey, written);
    expect([...storage.records.keys()]).toEqual([macFp]);
    const loaded = await vault.load(macFp);
    expect(loaded).not.toBeNull();
    expect(Object.keys(loaded!).sort()).toEqual(['controllerKey', 'hostId', 'macFp', 'snapshot']);
    expect(loaded!.controllerKey).toBe(controllerKey);
    expect(loaded!.hostId).toBe(await screenWorkroomHostId(macFp));
    expect(loaded!.snapshot.sendSequence).toBe(7);
    expect(loaded!.snapshot.claim).toEqual(snapshot.claim);
    expect(loaded!.snapshot.sendKey).toBe(snapshot.sendKey);
    expect(await vault.loadAll()).toHaveLength(1);
    // Nothing here lets the page connect by itself: no native connection or resume token is ever written (I3).
    expect(JSON.stringify([...storage.records.values()])).not.toMatch(/resumeToken|connectionId/);
  });

  test('an IndexedDB cleanup that does not answer cannot hold an already stored connection', async () => {
    const storage = new MemoryStorage();
    const entries = storage.entries.bind(storage);
    const deleteRecord = storage.delete.bind(storage);
    const oldMacs = Array.from({ length: 8 }, (_, index) => (index + 1).toString(16).padStart(64, '0'));
    for (const [index, key] of oldMacs.entries()) storage.records.set(key, { updatedAt: index });
    let cleanupFinished!: () => void;
    const cleaned = new Promise<void>(resolve => { cleanupFinished = resolve; });
    storage.delete = async key => {
      await deleteRecord(key);
      cleanupFinished();
    };
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let scans = 0;
    storage.entries = async () => {
      scans += 1;
      await blocked;
      return entries();
    };
    const vault = new RemoteControlScreenDirectVault({ storage, now: () => now });
    const { snapshot, controllerKey } = await claimedSnapshot();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('committed save is still waiting for cleanup')), 750);
    });
    try {
      await Promise.race([vault.save(macFp, controllerKey, snapshot), limit]);
      await Promise.race([vault.save(macFp, controllerKey, { ...snapshot, sendSequence: 9 }), limit]);
      expect(scans).toBe(1);
      expect((await vault.load(macFp))?.snapshot.sendSequence).toBe(9);
      release();
      await Promise.race([cleaned, limit]);
      expect(scans).toBe(2);
      expect(storage.records.has(oldMacs[0]!)).toBe(false);
      expect(storage.records.has(macFp)).toBe(true);
      expect(storage.records.size).toBe(8);
    } finally {
      clearTimeout(timeout);
      release();
    }
  });

  test('a session for another Mac identity is refused on save and dropped on load', async () => {
    const storage = new MemoryStorage();
    const vault = new RemoteControlScreenDirectVault({ storage, now: () => now });
    const { snapshot, controllerKey } = await claimedSnapshot();
    await expect(vault.save(otherMacFp, controllerKey, snapshot)).rejects.toThrow();
    expect(storage.records.size).toBe(0);
    await vault.save(macFp, controllerKey, snapshot);
    storage.records.set(otherMacFp, storage.records.get(macFp));
    expect(await vault.load(otherMacFp)).toBeNull();
    expect(storage.records.has(otherMacFp)).toBe(false);
    expect(await vault.load(macFp)).not.toBeNull();
  });

  test('a tampered, expired or malformed record is dropped, the others stay', async () => {
    const storage = new MemoryStorage();
    let clock = now;
    const vault = new RemoteControlScreenDirectVault({ storage, now: () => clock });
    const { snapshot, controllerKey } = await claimedSnapshot();
    await vault.save(macFp, controllerKey, snapshot);
    const record = storage.records.get(macFp) as { ciphertext: ArrayBuffer };
    const bytes = new Uint8Array(record.ciphertext.slice(0));
    bytes[0] = bytes[0]! ^ 1;
    storage.records.set(macFp, { ...record, ciphertext: bytes.buffer });
    expect(await vault.load(macFp)).toBeNull();
    expect(storage.records.has(macFp)).toBe(false);
    await vault.save(macFp, controllerKey, snapshot);
    storage.records.set(otherMacFp, { schemaVersion: 1, junk: true });
    expect((await vault.loadAll()).map(entry => entry.macFp)).toEqual([macFp]);
    expect(storage.records.has(otherMacFp)).toBe(false);
    clock = Date.parse(expiresAt) + 1;
    expect(await vault.load(macFp)).toBeNull();
    expect(storage.records.size).toBe(0);
  });

  test('a controller key that is not a P-256 point is refused', async () => {
    const vault = new RemoteControlScreenDirectVault({ storage: new MemoryStorage(), now: () => now });
    const { snapshot } = await claimedSnapshot();
    await expect(vault.save(macFp, 'A'.repeat(87), snapshot)).rejects.toThrow();
  });
});

describe('screen-direct pairing url', () => {
  test('is a nominal relay bootstrap that never names a real page', async () => {
    const fixture = await hostFixture();
    expect(fixture.pairingUrl.startsWith(SCREEN_DIRECT_PAIRING_CONTROLLER_URL)).toBe(true);
    expect(new URL(SCREEN_DIRECT_PAIRING_CONTROLLER_URL).hostname.endsWith('.invalid')).toBe(true);
    expect(REMOTE_CONTROL_RELAY_SCHEMA_VERSION).toBeGreaterThan(0);
  });
});

describe('screen-direct copy', () => {
  test('every open failure has its own sentence; what the phone cannot tell apart reads the same', () => {
    for (const reason of SCREEN_WORKROOM_OPEN_FAILURES) expect(screenWorkroomOpenFailureText(reason).length).toBeGreaterThan(8);
    expect(screenWorkroomOpenFailureText('not-enabled')).toBe('Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다');
    expect(screenWorkroomOpenFailureText('safety-not-ready')).toBe('Mac이 원격 차단 확인을 마칠 때까지 잠시 멈춥니다');
    expect(SCREEN_WORKROOM_NOT_ADVERTISED_TEXT).toBe('Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다');
    expect(screenWorkroomOpenFailureText('not-advertised')).toBe(SCREEN_WORKROOM_NOT_ADVERTISED_TEXT);
    expect(screenWorkroomDiscoveryHint('screen-only')).toBe(SCREEN_WORKROOM_NOT_ADVERTISED_TEXT);
    expect(screenWorkroomDiscoveryHint('workroom')).toBeNull();
    // 2026-12-12: a rebind refused as `session-unknown` no longer claims a restart it cannot see; the phone's two readings
    // from the Mac's host key say which (`mac-restarted` before Face ID, `session-expired` with the same Mac run).
    expect(screenWorkroomOpenFailureText('session-unknown')).toBe(SCREEN_WORKROOM_SESSION_GONE_TEXT);
    expect(SCREEN_WORKROOM_SESSION_GONE_TEXT).toBe('Mac에 이 워크룸 연결이 남아 있지 않습니다 — Mac 앱이 다시 시작됐거나 오래 쓰지 않아 닫혔습니다. 아래 버튼을 누르면 생체 인증으로 새로 엽니다');
    expect(screenWorkroomOpenFailureText('session-expired')).toBe(SCREEN_WORKROOM_EXPIRED_TEXT);
    expect(SCREEN_WORKROOM_EXPIRED_TEXT).toBe('오래 쓰지 않아 Mac이 이 워크룸 연결을 닫았습니다(Mac 앱은 그대로 켜져 있습니다). 아래 버튼을 누르면 생체 인증으로 새로 엽니다');
    expect(SCREEN_WORKROOM_EXPIRED_TEXT).not.toContain('다시 시작되어');
    expect(screenWorkroomOpenFailureText('mac-restarted')).toBe('Mac 앱이 다시 시작되어 이전 워크룸 연결은 끝났습니다. 다시 누르면 생체 인증으로 새로 엽니다');
    // A close 1012 on a live connection is a restart the phone saw: that wording stays.
    expect(SCREEN_WORKROOM_RESTARTED_TEXT).toBe('Mac 앱이 다시 시작되어 다시 확인이 필요합니다');
    expect(SCREEN_WORKROOM_HELD_TEXT).toBe('Mac에서 입력을 막아 두어 보기만 됩니다');
    expect(screenWorkroomOpenFailureText('unknown-reason' as never)).toBe('Mac의 워크룸을 열지 못했습니다. 잠시 후 다시 여세요');
    // The unauthenticated hint is never put in the Mac's mouth.
    expect(screenWorkroomOpenFailureText('mac-unavailable')).not.toMatch(/Mac이 .*알렸습니다/);
  });

  test('`screen-outdated` names both Mac apps: the phone also hears it for an AgentsToZ older than Screen (contract, C3)', () => {
    const text = 'Mac의 아젠투지와 화면 제어 앱 버전이 맞지 않습니다. Mac에서 두 앱을 모두 최신으로 업데이트해 주세요';
    expect(screenWorkroomOpenFailureText('screen-outdated')).toBe(text);
    expect(screenWorkroomOpenFailureText('screen-outdated')).not.toBe('Mac의 화면 제어 앱을 업데이트해야 워크룸을 열 수 있습니다');
  });

  test('the iPad mini (Touch ID) is one of the registered devices: no sentence names only Face ID or only the iPhone', () => {
    const sentences = [
      SCREEN_WORKROOM_REAUTH_TEXT, SCREEN_WORKROOM_FACE_ID_BUTTON, SCREEN_WORKROOM_APPROVING_TEXT,
      ...SCREEN_WORKROOM_OPEN_FAILURES.map(reason => screenWorkroomOpenFailureText(reason)),
    ];
    for (const sentence of sentences) {
      // The Mac's own section name (「iPhone·iPad 직접 등록 · QR」, where the switch is) is quoted, not this device's name.
      expect(sentence.replaceAll('iPhone·iPad 직접 등록 · QR', '')).not.toContain('iPhone');
      if (sentence.includes('Face ID')) expect(sentence).toContain('Touch ID');
    }
    // Paused and resumable, not a fault (2026-12-12).
    expect(SCREEN_WORKROOM_FACE_ID_BUTTON).toBe('생체 인증으로 이어 열기');
    expect(SCREEN_WORKROOM_REAUTH_TEXT).toBe('쉬는 동안 이 기기의 워크룸을 잠가 두었습니다. Mac의 작업은 그대로이고, Face ID 또는 Touch ID로 확인하면 이어 엽니다');
    for (const why of ['restarted', 'expired'] as const) {
      expect(screenWorkroomReopenedText(why).replaceAll('iPhone·iPad 직접 등록 · QR', '')).not.toContain('iPhone');
      expect(screenWorkroomReopenedText(why)).toContain('새 연결로 열었습니다');
    }
    expect(SCREEN_WORKROOM_APPROVING_TEXT).toBe('Mac이 이 기기의 생체 인증 확인을 받는 중입니다');
    // A scan that was not recognized reaches the page as this reason too (the app keeps 「쓸 수 없습니다」 for a device that
    // reports it): the sentence claims neither a cancel nor a broken Face ID, and says what to do next.
    expect(screenWorkroomOpenFailureText('face-id-cancelled')).toBe('생체 인증을 마치지 못했습니다. 열려면 다시 누르세요');
    expect(screenWorkroomOpenFailureText('face-id-cancelled')).not.toMatch(/취소|쓸 수 없/);
    // Lockout (too many failed tries) is told apart from switched off: the passcode unlocks the phone, never the Workroom.
    expect(screenWorkroomOpenFailureText('face-id-unavailable')).toBe(
      '이 기기에서 Face ID 또는 Touch ID를 쓸 수 없습니다. 꺼져 있으면 설정에서 켜고, 여러 번 실패해 잠겼으면 기기 잠금을 암호로 한 번 푼 뒤 다시 여세요(워크룸은 암호로 열 수 없습니다)');
  });

  test('the card names the registered Mac', () => {
    expect(screenWorkroomCardTitle('아젠투지 1호')).toBe('화면 제어로 등록된 아젠투지 1호 — 워크룸 열기');
  });
});

describe('an open Screen-registered session (design §4.4, owner decision 6)', () => {
  test('paused and out of reach each have their own banner sentence', () => {
    expect(SCREEN_WORKROOM_PAUSED_BANNER).toBe('Mac의 화면 제어가 꺼져 있거나 원격 차단 확인 중이라 워크룸이 잠시 멈췄습니다');
    // Phase 1 is the same Wi‑Fi only (owner decision 10; real-device step 14 expects 「같은 Wi‑Fi에서만」).
    expect(SCREEN_WORKROOM_OUT_OF_REACH_BANNER).toBe('지금 이 Mac에 닿지 않습니다. 워크룸은 Mac과 같은 Wi‑Fi에서만 열립니다');
    expect(SCREEN_WORKROOM_OUT_OF_REACH_BANNER).toContain('같은 Wi‑Fi에서만');
    expect(screenWorkroomSessionNotice('REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED')).toEqual({ text: SCREEN_WORKROOM_PAUSED_BANNER, card: false });
    expect(screenWorkroomSessionNotice(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.notSent)).toEqual({ text: SCREEN_WORKROOM_OUT_OF_REACH_BANNER, card: false });
  });

  test('Face ID due, a restarted Mac and an ended session are the card\'s to say: no banner beside it', () => {
    expect(screenWorkroomSessionNotice(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth)).toEqual({ text: SCREEN_WORKROOM_REAUTH_TEXT, card: true });
    expect(screenWorkroomSessionNotice(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.sessionUnknown)).toEqual({ text: SCREEN_WORKROOM_RESTARTED_TEXT, card: true });
    expect(screenWorkroomSessionNotice(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.sessionEnded)).toEqual({ text: SCREEN_WORKROOM_ENDED_TEXT, card: true });
  });

  // Review 2026-12-08: only this bridge's own 「not sent」 is held. The internet relay's RELAY_CONNECTION_FAILED is thrown after a
  // fetch that may have reached the relay, so it must stay outcome-unknown (an expired 「not run」 there would invite a duplicate).
  test('「not sent」 is only the bridge\'s REAUTH and its marked RELAY_CONNECTION_FAILED', () => {
    expect(screenWorkroomBridgeUnsent(new ScreenWorkroomBridgeError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth))).toBe(true);
    expect(screenWorkroomBridgeUnsent(new ScreenWorkroomBridgeError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.notSent))).toBe(true);
    // The controller's own Face ID refusal carries the same code (REAUTH is never the relay's).
    expect(screenWorkroomBridgeUnsent(Object.assign(new Error('x'), { code: SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth }))).toBe(true);
    expect(screenWorkroomBridgeUnsent(new RemoteControlRelayRpcError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.notSent))).toBe(false);
    expect(screenWorkroomBridgeUnsent(Object.assign(new Error('RELAY_CONNECTION_FAILED'), { code: 'RELAY_CONNECTION_FAILED' }))).toBe(false);
    expect(screenWorkroomBridgeUnsent(new ScreenWorkroomBridgeError(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.outcomeUnknown))).toBe(false);
    expect(screenWorkroomBridgeUnsent(new ScreenWorkroomBridgeError('REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED'))).toBe(false);
    for (const value of [null, undefined, 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH', 42]) expect(screenWorkroomBridgeUnsent(value)).toBe(false);
    // What never reached the Mac (2026-12-12): the same two plus the bridge's own `invalid`; never `outcome-unknown`.
    const E = SCREEN_WORKROOM_BRIDGE_ERROR_CODES;
    for (const code of [E.reauth, E.notSent, E.invalid]) expect(screenDirectCallNeverLeft(new ScreenWorkroomBridgeError(code))).toBe(true);
    for (const code of [E.outcomeUnknown, E.sessionUnknown, E.sessionEnded, 'RELAY_RESPONSE_INVALID']) expect(screenDirectCallNeverLeft(new ScreenWorkroomBridgeError(code))).toBe(false);
    expect(screenDirectCallNeverLeft(new RemoteControlRelayRpcError(E.invalid))).toBe(false);
    expect(screenDirectCallNeverLeft(new RemoteControlRelayRpcError(E.notSent))).toBe(false);
    for (const value of [null, undefined, E.invalid, 42]) expect(screenDirectCallNeverLeft(value)).toBe(false);
  });

  test('an unknown outcome and every other code keep the general wording', () => {
    for (const code of [SCREEN_WORKROOM_BRIDGE_ERROR_CODES.outcomeUnknown, SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid, 'RELAY_RESPONSE_INVALID',
      'REMOTE_CONTROL_SESSION_ACCESS_DENIED', '', 'remote_control_screen_workroom_paused']) {
      expect(screenWorkroomSessionNotice(code)).toBeNull();
    }
  });

  test('the generic 「Mac과 인터넷 상태를 확인해 주세요」 is never what a Screen-registered failure says', () => {
    for (const code of ['REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED', ...Object.values(SCREEN_WORKROOM_BRIDGE_ERROR_CODES)]) {
      expect(screenWorkroomSessionNotice(code)?.text ?? '').not.toContain('인터넷');
    }
  });

  // iPhone 13 Pro Max, 2026-12-07: back after more than ten minutes, the reauth card was drawn after the whole Workroom content —
  // under the open session (a body-level dialog at z-index 1100) and below the fold on the list — and the header said
  // 「Mac 응답 없음」 from the frozen last-seen stamp. The person saw only the 「실행 중일 수 있으니」 banner.
  // Review 2026-12-08: the first fix floated a body-level card over every phone screen. It covered the header chip, the Mac tabs
  // and the session view's only way out (「← 워크룸」, no swipe-back in the app), and VoiceOver could not reach it outside the
  // aria-modal dialog. The card is now in the page's flow on the list and inside the session dialog (and 「새 작업」 sheet) under its
  // bar; a failed open is said on it, and its button spins while the open runs.
  test('Face ID due is shown on the list, inside an open session, and in the selected Mac settings', async () => {
    const portal = readFileSync(join(import.meta.dir, '../src/remote-control-portal-main.tsx'), 'utf8');
    const panel = readFileSync(join(import.meta.dir, '../src/AiTerminalPanel.tsx'), 'utf8');
    const css = readFileSync(join(import.meta.dir, '../src/remote-control-portal.css'), 'utf8');
    // The list's card comes before the Workroom content, so it is above the fold.
    const cardStart = portal.indexOf('const screenReauthCard = ');
    expect(cardStart).toBeGreaterThan(-1);
    const card = portal.slice(cardStart, portal.indexOf('const recheckStatusAt =', cardStart));
    expect(card).toContain("const testId = where === 'inline' ? 'remote-screen-workroom-reauth' : `remote-screen-workroom-reauth-${where}`");
    expect(portal).toContain("phoneOnline && overviewAttention === 'reauth' && screenReauthCard('status')");
    expect(card).toContain('selectedHostIdRef.current === hostId && workspaceTabRef.current === workspaceTab');
    expect(portal).toContain("settingsConnectionNotice={screenReauthCard('settings')}");
    expect(portal).toContain('data-testid="remote-status-retry-connection"');
    const inline = portal.indexOf("{screenReauthCard('inline')}");
    expect(inline).toBeGreaterThan(-1);
    expect(inline).toBeLessThan(portal.indexOf('{directWorkroomOpen && <div className={`remote-panel remote-workroom-content'));
    expect(portal.split("screenReauthCard('inline')").length - 1).toBe(1);
    // The phone's session view gets the same card as a prop; the panel draws it inside that dialog, after its bar.
    expect(portal).toContain("sessionViewNotice={sessionFullscreen?screenReauthCard('session'):undefined}");
    const viewOpen = panel.indexOf('{viewShown&&typeof document!==\'undefined\'&&createPortal(<div ref={viewRoot} className="ai-terminal-panel ai-terminal-session-view" role="dialog" aria-modal="true"');
    expect(viewOpen).toBeGreaterThan(-1);
    const back = panel.indexOf('data-testid="workroom-session-view-back"');
    const viewNotice = panel.indexOf('<div className="ai-terminal-session-view-status">{sessionViewNotice}');
    expect(back).toBeGreaterThan(viewOpen);
    expect(viewNotice).toBeGreaterThan(back);
    expect(panel.slice(back, viewNotice)).toContain('</header>');
    expect(panel).toContain('||!!sessionViewNotice)&&<div className="ai-terminal-session-view-status">');
    const sheetOpen = panel.indexOf('{newTaskShown&&typeof document!==\'undefined\'&&createPortal(<div ref={sheetRoot} className="ai-terminal-panel ai-terminal-new-task-sheet" role="dialog" aria-modal="true"');
    const sheetClose = panel.indexOf('data-testid="workroom-new-task-close"');
    expect(sheetOpen).toBeGreaterThan(-1);
    expect(sheetClose).toBeGreaterThan(sheetOpen);
    // Wrapped (2026-12-12) so the sheet's first focus can land on the card's button rather than the request box.
    const sheetNotice = panel.indexOf('<div className="ai-terminal-new-task-body">\n    {sessionViewNotice&&<div ref={sheetNotice} className="ai-terminal-new-task-notice">{sessionViewNotice}</div>}');
    expect(sheetClose).toBeGreaterThan(-1);
    expect(sheetNotice).toBeGreaterThan(sheetClose);
    expect(panel.slice(sheetClose, sheetNotice)).toContain('</header>');
    // Exactly those two places: nowhere else in the panel (the list never draws it).
    expect(panel.split('{sessionViewNotice}').length - 1).toBe(2);
    // Nothing floats: no fixed position, no z-index, no literal colors on the card's rules.
    expect(portal).not.toContain('remote-screen-reauth--floating');
    expect(css).not.toContain('remote-screen-reauth--floating');
    const rules = css.match(/[^}]*\.remote-screen-reauth[^{]*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThanOrEqual(3);
    for (const rule of rules) {
      expect(rule).not.toMatch(/position\s*:\s*(?:fixed|absolute|sticky)/);
      expect(rule).not.toMatch(/z-index/);
      expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
    }
    // A failed open is said on the card, for this Mac; the button spins (and says busy) while the open runs.
    expect(card).toContain('screenNotice?.macFp === mac.macFp && <p className="remote-screen-reauth-notice" data-testid="remote-screen-workroom-reauth-notice">{screenNotice.text}</p>');
    expect(card).toContain('const opening = screenOpening === mac.macFp;');
    expect(card).toContain('aria-busy={opening || undefined}');
    expect(card).toContain('{opening ? <Loader2 className="remote-spin" aria-hidden="true" /> : <LockKeyhole aria-hidden="true" />}');
    // Only the person's tap asks for Face ID.
    expect(card).toContain("onClick={() => void openScreenWorkroom({ macFp: mac.macFp, name: mac.macName, discovery: 'workroom' }, stayOnTab)}");
    // The header chip, the device tab and the fleet row name Face ID, not a silent Mac; this phone's own network still comes first.
    const { connectionStateLabel, connectionStateTone } = await import('../src/remoteConnectionState');
    expect(connectionStateLabel('online', true, false, true, 'reauth')).toBe('잠겨 있음 · 이어 열기');
    expect(connectionStateTone('online', true, false, true, 'reauth')).toBe('reauth');
    expect(connectionStateLabel('online', true, false, true, null)).toBe('Mac 응답 없음');
    expect(connectionStateLabel('online', false, false, true, 'reauth')).toBe('휴대폰 오프라인');
    expect(connectionStateLabel('closed', true, false, false, 'reauth')).toBe('종료됨');
    for (const call of portal.match(/connectionState(?:Label|Tone)\([^\n]*?hostSilent\([^)]*\)[^)\n]*\)/g) ?? []) {
      expect(call).toContain('screenAttention[');
    }
    // A refusal the controller words for Face ID is the card's, like the bridge's own: no banner beside the card.
    const notice = portal.slice(portal.indexOf('function screenDirectNotice('), portal.indexOf('function userFacingError('));
    expect(notice).toContain('SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth');
  });
});

describe('a Screen-registered Mac never reaches Supabase (shared invariants)', () => {
  const screen = 'a'.repeat(64), relayHost = 'b'.repeat(64), otherRelay = 'c'.repeat(64);

  test('signed out, denied or re-checking, only Screen-registered Macs are polled', () => {
    const due = [relayHost, screen, otherRelay];
    expect(screenDirectPollTargets(due, false, new Set([screen]))).toEqual([screen]);
    expect(screenDirectPollTargets(due, false, new Set())).toEqual([]);
    expect(screenDirectPollTargets(due, true, new Set([screen]))).toEqual(due);
  });

  test('the OAuth round trip seals only the relay\'s own QR bootstraps, never a Screen-registered pairing', async () => {
    const fixture = await hostFixture();
    const relayQr = 'https://portal.example/remote/#relay-bootstrap';
    expect(relayBootstrapsToSeal([
      { pairingUrl: relayQr },
      { pairingUrl: fixture.pairingUrl, screenDirect: {} },
      { pairingUrl: undefined },
      {},
    ])).toEqual([relayQr]);
  });

  test('the portal polls, seals and reports through these rules', () => {
    const portal = readFileSync(join(import.meta.dir, '../src/remote-control-portal-main.tsx'), 'utf8');
    expect(portal).toContain('screenDirectPollTargets(manager.dueForRefresh(');
    expect(portal).toContain('relayBootstrapsToSeal(sources)');
    expect(portal).not.toMatch(/for \(const source of sources\) \{\s*const pairingUrl = source\.pairingUrl;/);
    expect(portal).toContain('screenWorkroomSessionNotice(');
    const pushHosts = portal.slice(portal.indexOf('const workroomPushAllowedHosts'), portal.indexOf('useWorkroomPushTaps<AiTerminalSummary>'));
    expect(pushHosts).toContain("screenDirectPollTargets(hosts.map(host => host.hostId), authState === 'signed-in', screenDirectHostIdsRef.current)");
    expect(pushHosts).toContain("probe:workroomPushAllowedHosts.has(host.hostId)&&mac?.reach==='ready'&&mac.workspace===true&&!!mac.controlId&&!!pairing");
  });
});

// Verify open item (2026-12-07): the controller turns a bridge's RELAY_* code into its own fallback line (its status carries no
// code), so while a Screen-registered Workroom opened, 「외부 원격제어 연결을 처리하지 못했습니다.」 could stand for about a second
// whenever the page's own error was not up. Review B3 (2026-12-07): a failure before the session ever opened also puts the
// controller in 'error' itself, so the rule follows whether the session ever opened (an authenticated project page arrived),
// not the state's name — the internet-relay sentence never stands for a Screen-registered Mac that has not opened.
describe('the Screen-registered status line', () => {
  const line = (error: string | null, state: string, projectListReceived = false) =>
    screenDirectStatusError({ error, state, projectListReceived });
  test('a dropped RELAY_* code is not shown while the session has never opened, in any state', () => {
    expect(SCREEN_DIRECT_RELAY_FALLBACK_ERROR).toBe(REMOTE_CONTROL_RELAY_FALLBACK_ERROR);
    for (const state of ['idle', 'claiming', 'approval-required', 'connecting', 'error', 'closed'] as const)
      expect(line(REMOTE_CONTROL_RELAY_FALLBACK_ERROR, state)).toBeNull();
    // Once opened, the line stays until the page's own error, re-reported by the next poll, says it in its words.
    expect(line(REMOTE_CONTROL_RELAY_FALLBACK_ERROR, 'online')).toBe(REMOTE_CONTROL_RELAY_FALLBACK_ERROR);
    for (const state of ['online', 'connecting', 'error'] as const)
      expect(line(REMOTE_CONTROL_RELAY_FALLBACK_ERROR, state, true)).toBe(REMOTE_CONTROL_RELAY_FALLBACK_ERROR);
  });
  test('the real failure path: claim, then status RELAY_CONNECTION_FAILED, then refresh', async () => {
    const fixture = await hostFixture();
    const port = new FakePort(message => message.method === 'claim' ? ok(fixture.claim) : ok(null));
    const controller = new RemoteControlRelayController({
      transport: new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId }),
      pairingUrl: fixture.pairingUrl, controllerName: '내 iPhone', now: () => now,
    });
    expect((await controller.initialize()).state).toBe('approval-required');
    port.reply = message => message.method === 'status' ? err('RELAY_CONNECTION_FAILED') : ok(null);
    await controller.refresh().catch(() => undefined);
    const status = controller.status();
    // The controller's own reading: 'error' with its fallback line (this is what the old state list let through).
    expect(status.state).toBe('error');
    expect(status.error).toBe(REMOTE_CONTROL_RELAY_FALLBACK_ERROR);
    expect(screenDirectStatusError(status)).not.toBe(REMOTE_CONTROL_RELAY_FALLBACK_ERROR);
    expect(screenDirectStatusError(status)).toBeNull();
  });
  test('its own codes keep their sentence or their card, in every state', () => {
    expect(line('REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED', 'claiming')).toBe(SCREEN_WORKROOM_PAUSED_BANNER);
    expect(line('RELAY_CONNECTION_FAILED', 'online', true)).toBe(SCREEN_WORKROOM_OUT_OF_REACH_BANNER);
    for (const code of ['REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH', 'REMOTE_CONTROL_SESSION_NOT_FOUND', 'REMOTE_CONTROL_SESSION_REVOKED'])
      expect(line(code, 'online', true)).toBeNull();
    expect(line(null, 'claiming')).toBeNull();
    expect(line('REMOTE_CONTROL_HOST_KEY_MISMATCH', 'claiming')).toBe('REMOTE_CONTROL_HOST_KEY_MISMATCH');
  });
  test('the portal and the controller use them', () => {
    const portal = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
    expect(portal).toContain('return selectedScreenDirect ? { ...controllerStatus, error: screenDirectStatusError(controllerStatus) } : controllerStatus;');
    const controller = readFileSync(join(import.meta.dir, '..', 'src/remoteControlRelayController.ts'), 'utf8');
    expect(controller).toContain('  return REMOTE_CONTROL_RELAY_FALLBACK_ERROR;\n}');
  });
});

// Build 4048 audit, D17: a restarted or ended Screen-registered Workroom is dropped and its notice written for that Mac's card.
// The card was drawn only by the no-Mac guide (no other direct connection) or as the selected Mac's Face ID card, so with a
// second Mac connected the Workroom became the other Mac's with no word and nothing on the page to reopen it.
describe('a Screen-registered Mac\'s notice with another Mac connected', () => {
  const mac = 'a'.repeat(64), other = 'b'.repeat(64);
  test('each notice has exactly one place, and with another Mac connected it is the Mac\'s own card', () => {
    expect(screenWorkroomNoticePlace({ noticeMacFp: null, guideDrawsMac: false, reauthMacFp: null })).toBe('none');
    expect(screenWorkroomNoticePlace({ noticeMacFp: null, guideDrawsMac: true, reauthMacFp: mac })).toBe('none');
    // No other direct connection: the guide's card for that Mac says it (as before).
    expect(screenWorkroomNoticePlace({ noticeMacFp: mac, guideDrawsMac: true, reauthMacFp: null })).toBe('guide');
    // The selected Mac waits for Face ID and its open failed: its Face ID card says it (as before).
    expect(screenWorkroomNoticePlace({ noticeMacFp: mac, guideDrawsMac: false, reauthMacFp: mac })).toBe('reauth');
    // Dropped while another Mac is connected: neither is on screen, so the Mac's own card is.
    expect(screenWorkroomNoticePlace({ noticeMacFp: mac, guideDrawsMac: false, reauthMacFp: null })).toBe('own');
    // Another Mac waiting for Face ID does not speak for this one.
    expect(screenWorkroomNoticePlace({ noticeMacFp: mac, guideDrawsMac: false, reauthMacFp: other })).toBe('own');
  });

  test('the portal draws that card on 워크룸 with the notice, the same button and a way to put it away', () => {
    const portal = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
    // The drop still writes the notice for that Mac and moves on; the banner stays down for these (the card speaks).
    expect(portal).toContain('    setScreenNotice({ macFp, text });\n    syncHosts();');
    expect(portal).toContain('if (screenNotice?.card) { clearScreenBanner(); return; }');
    const start = portal.indexOf('const screenNoticeMac = screenNotice ?');
    expect(start).toBeGreaterThan(-1);
    const card = portal.slice(start, portal.indexOf('const viewOnlyGuide=screenWorkroomGuide||(', start));
    // The guide speaks only while it is what the page draws (no direct connection) and lists that Mac.
    expect(card).toContain("guideDrawsMac: missingPairing && !waiting && authState !== 'unavailable' && !!screenNoticeMac,");
    expect(card).toContain('reauthMacFp: selectedReauth ? selectedScreenDirect?.macFp ?? null : null,');
    expect(card).toContain("const screenNoticeCard = screenNoticePlace === 'own' && screenNotice && workspaceTab === 'workroom' && (");
    // With two Macs on the page the sentence names the Mac it is about.
    expect(card).toContain('<p role="status">{screenNoticeMac && <><strong>{screenNoticeMac.name}</strong> · </>}<span data-testid="remote-screen-workroom-notice">{screenNotice.text}</span></p>');
    // 「…다시 열려면 아래 버튼을 누르세요」: the button comes after the sentence, names the Mac and is the person's tap (Face ID).
    const sentence = card.indexOf('data-testid="remote-screen-workroom-notice"');
    const button = card.indexOf('data-testid="remote-screen-workroom-open"');
    expect(button).toBeGreaterThan(sentence);
    expect(card).toContain('onClick={() => void openScreenWorkroom(screenNoticeMac)}>');
    expect(card).toContain('{screenWorkroomCardTitle(screenNoticeMac.name)}');
    expect(card).toContain('disabled={screenOpening !== null}');
    expect(card).toContain('data-testid="remote-screen-workroom-notice-close" onClick={() => setScreenNotice(null)}>닫기</button>');
    // Nothing opens by itself: the only calls are the cards' buttons and the app's own 「워크룸」 row.
    expect(card).not.toContain('useEffect');
    // Drawn in the Workroom's flow, before its content, next to the Face ID card.
    const inline = portal.indexOf("{screenReauthCard('inline')}\n      {screenNoticeCard}");
    expect(inline).toBeGreaterThan(-1);
    expect(inline).toBeLessThan(portal.indexOf('{directWorkroomOpen && <div className={`remote-panel remote-workroom-content'));
    expect(portal.split('{screenNoticeCard}').length - 1).toBe(1);
    // The guide's cards are unchanged.
    expect(portal).toContain('{screenNotice?.macFp === mac.macFp && <p role="status" data-testid="remote-screen-workroom-notice">{screenNotice.text}</p>}');
    expect(SCREEN_WORKROOM_ENDED_TEXT).toContain('아래 버튼');
  });
});

// Owner report 2026-12-12: the iPhone Workroom looked 「not connected」. A locked (Face ID due) Screen-registered Mac read as a
// fault, the person had to find a card, an idle-expired session was blamed on a Mac restart that never happened, and a
// restarted Mac cost a second Face ID for a rebind that could only fail.
describe('locked is paused, not broken; one Face ID where a rebind cannot succeed (2026-12-12)', () => {
  const portal = readFileSync(join(import.meta.dir, '../src/remote-control-portal-main.tsx'), 'utf8');
  const css = readFileSync(join(import.meta.dir, '../src/remote-control-portal.css'), 'utf8');

  test('the locked state reads as paused-and-resumable in a neutral tone', async () => {
    const { SCREEN_REAUTH_STATE_LABEL, SCREEN_REAUTH_HOST_LINE, connectionStateTone } = await import('../src/remoteConnectionState');
    expect(SCREEN_REAUTH_STATE_LABEL).toBe('잠겨 있음 · 이어 열기');
    expect(SCREEN_REAUTH_HOST_LINE).toBe('잠겨 있음 · 생체 인증으로 이어 열기');
    for (const text of [SCREEN_REAUTH_STATE_LABEL, SCREEN_REAUTH_HOST_LINE, SCREEN_WORKROOM_REAUTH_TEXT, SCREEN_WORKROOM_FACE_ID_BUTTON]) {
      expect(text).not.toMatch(/오류|실패|응답 없음|연결 안 됨|다시 확인 필요/);
    }
    // Not the error chip: its own tone, styled with neutral tokens only.
    expect(connectionStateTone('online', true, false, false, 'reauth')).toBe('reauth');
    expect(connectionStateTone('error', true, false, false, 'reauth')).toBe('reauth');
    const rule = (selector: string) => css.split('\n').find(line => line.startsWith(selector))!;
    for (const selector of ['.remote-state--reauth {', '.remote-host-dot--reauth {', '.remote-screen-reauth {',
      '.remote-toolbar div[data-reach="reauth"] {', '.workspace-fleet-state[data-tone="reauth"] {',
      '.workspace-home-status[data-tone="paused"] .workspace-home-status-dot {']) {
      const line = rule(selector);
      expect(line).toBeDefined();
      expect(line).not.toMatch(/--warn|--danger|--accent|#[0-9a-f]{3,8}\b|rgba?\(\d/i);
      expect(line).toMatch(/var\(--(ink-2|ink-3|sunken|line-2)\)/);
    }
  });

  test('only the person moving onto 워크룸 starts Face ID by itself, once per move', () => {
    const base = { from: 'home', to: 'workroom', reauth: true, phoneOnline: true, opening: false };
    expect(screenWorkroomOpensOnTabTap(base)).toBe(true);
    expect(screenWorkroomOpensOnTabTap({ ...base, from: 'workroom' })).toBe(false); // the tab already shown
    expect(screenWorkroomOpensOnTabTap({ ...base, to: 'usage' })).toBe(false);
    expect(screenWorkroomOpensOnTabTap({ ...base, reauth: false })).toBe(false);
    expect(screenWorkroomOpensOnTabTap({ ...base, phoneOnline: false })).toBe(false); // this phone's network is said first
    expect(screenWorkroomOpensOnTabTap({ ...base, opening: true })).toBe(false);
    // Wired into the tab bar's click handler only — not an effect, a poll or a page jump (`navigateWorkspace`).
    const nav = portal.slice(portal.indexOf('<nav className="workspace-navigation"'), portal.indexOf('</nav>', portal.indexOf('<nav className="workspace-navigation"')));
    expect(nav).toContain('screenWorkroomOpensOnTabTap({ from: workspaceTab, to: tab, reauth: selectedReauth, phoneOnline,');
    expect(nav).toContain("if (autoOpen && selectedScreenDirect) void openScreenWorkroom({ macFp: selectedScreenDirect.macFp, name: selectedScreenDirect.macName, discovery: 'workroom' });");
    const navigate = portal.slice(portal.indexOf('const navigateWorkspace = (tab: WorkspaceTab) => {'), portal.indexOf('useEffect(() => {', portal.indexOf('const navigateWorkspace = (tab: WorkspaceTab) => {')));
    expect(navigate).not.toContain('openScreenWorkroom');
    expect(portal.match(/screenWorkroomOpensOnTabTap\(/g)).toHaveLength(1);
    // Every place that opens is a person's tap (the card, the notice card, the guide card, the tab bar) or the app's
    // 「워크룸」 row / a verified notification tap, 「다른 기기에서 승인」 on the card (2026-12-17), and Home's 「워크룸 열기」 when a
    // Screen-registered Mac is this phone's way in (2026-12-19): no other caller.
    expect(portal.match(/openScreenWorkroom\(/g)).toHaveLength(8);
    expect(portal).toContain('data-testid="remote-home-screen-workroom"\n          disabled={screenOpening !== null} onClick={() => void openScreenWorkroom(screenMacs[0]!)}>');
    expect(portal.match(/openScreenWorkroom\(mac, tapCurrent, 'peer'\)/g)).toHaveLength(1);
  });

  test('the page calls a session over only past the Mac\'s own limits, from its last call', async () => {
    const idleMs = 60 * 60_000;
    const absoluteMs = 12 * 60 * 60_000;
    expect(SCREEN_DIRECT_EXPIRY_MARGIN_MS).toBe(120_000);
    expect(screenDirectSessionSurelyOver({ lastCallAt: 0, idleMs, absoluteBound: absoluteMs, now: idleMs })).toBeNull();
    expect(screenDirectSessionSurelyOver({ lastCallAt: 0, idleMs, absoluteBound: absoluteMs, now: idleMs + 119_999 })).toBeNull();
    expect(screenDirectSessionSurelyOver({ lastCallAt: 0, idleMs, absoluteBound: absoluteMs, now: idleMs + 120_000 })).toBe('idle-expired');
    expect(screenDirectSessionSurelyOver({ lastCallAt: absoluteMs, idleMs, absoluteBound: absoluteMs, now: absoluteMs + 120_000 })).toBe('absolute-expired');
    // Without the Mac's policy, never.
    expect(screenDirectSessionSurelyOver({ lastCallAt: 0, idleMs: null, absoluteBound: null, now: 10 * absoluteMs })).toBeNull();
    expect(screenDirectSessionSurelyOver({ lastCallAt: Number.NaN, idleMs, absoluteBound: null, now: 10 * absoluteMs })).toBeNull();

    let clock = now;
    const port = new FakePort(() => ok([]));
    const fixture = await hostFixture();
    const transport = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId,
      policy: { idleMs, absoluteMs }, now: () => clock });
    clock += idleMs + 120_000 - 1;
    expect(transport.sessionSurelyOver()).toBeNull();
    // A call the Mac may have seen counts (answered, or failed with an unknown outcome).
    await transport.receiveEnvelopes(fixture.hostId, sessionId, '0');
    clock += idleMs + 60_000;
    expect(transport.sessionSurelyOver()).toBeNull();
    clock += 60_000;
    expect(transport.sessionSurelyOver()).toBe('idle-expired');
    port.reply = () => err(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.outcomeUnknown);
    await expect(transport.receiveEnvelopes(fixture.hostId, sessionId, '0')).rejects.toMatchObject({ code: SCREEN_WORKROOM_BRIDGE_ERROR_CODES.outcomeUnknown });
    expect(transport.sessionSurelyOver()).toBeNull();
    clock += idleMs + 120_000;
    expect(transport.sessionSurelyOver()).toBe('idle-expired');
    // A call native refused before anything left (Face ID due, no channel, invalid) never reached the Mac: it does not
    // count, however often the 1 s poll repeats it while the session is locked.
    for (const code of [SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth, SCREEN_WORKROOM_BRIDGE_ERROR_CODES.notSent, SCREEN_WORKROOM_BRIDGE_ERROR_CODES.invalid]) {
      port.reply = () => err(code);
      for (let poll = 0; poll < 3; poll += 1) {
        await expect(transport.status(fixture.hostId, sessionId)).rejects.toMatchObject({ code });
        clock += 1_000;
      }
      expect(transport.sessionSurelyOver()).toBe('idle-expired');
    }
    // The case it exists for: answered last at t, then locked and polled with `reauth` every second for longer than
    // idle + margin — the tap that follows sees 「surely over」 and opens new (one Face ID), not a rebind that must fail.
    const lockedPort = new FakePort(() => ok([]));
    const locked = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(lockedPort), connectionId,
      policy: { idleMs, absoluteMs }, now: () => clock });
    await locked.receiveEnvelopes(fixture.hostId, sessionId, '0');
    lockedPort.reply = () => err(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth);
    const lockedAt = clock;
    while (clock - lockedAt < idleMs + 120_000) {
      clock += 1_000;
      await expect(locked.status(fixture.hostId, sessionId)).rejects.toMatchObject({ code: SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth });
    }
    expect(locked.sessionSurelyOver()).toBe('idle-expired');
    // A call still in flight may reach the Mac: it counts until it is answered.
    let release!: (value: unknown) => void;
    const pendingPort = new FakePort(() => new Promise(resolve => { release = resolve; }));
    const pending = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(pendingPort), connectionId,
      policy: { idleMs, absoluteMs }, now: () => clock });
    clock += idleMs + 120_000;
    expect(pending.sessionSurelyOver()).toBe('idle-expired');
    const inFlight = pending.status(fixture.hostId, sessionId);
    expect(pending.sessionSurelyOver()).toBeNull();
    release(err(SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth));
    await expect(inFlight).rejects.toMatchObject({ code: SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth });
    clock += idleMs + 120_000;
    expect(pending.sessionSurelyOver()).toBe('idle-expired');
    // An answered call counts from when its answer came: the Mac touched the session somewhere inside it.
    const slow = pending.status(fixture.hostId, sessionId);
    clock += 30_000;
    release(ok({ sessionId, controllerId, approvalState: 'approved', hostEnabled: true, hostExpiresAt: new Date(clock + 60_000).toISOString(),
      sessionExpiresAt: new Date(clock + 60_000).toISOString(), revokedAt: null, hostLastSeenAt: null }));
    await slow;
    clock += idleMs + 120_000 - 1;
    expect(pending.sessionSurelyOver()).toBeNull();
    clock += 1;
    expect(pending.sessionSurelyOver()).toBe('idle-expired');
    // A rebind is a fresh start for the page's bound, and the absolute bound only ever tightens.
    transport.rebind('conn_fedcba9876543210', { idleMs, absoluteMs: 60_000 });
    expect(transport.sessionSurelyOver()).toBeNull();
    clock += 60_000 + 120_000;
    expect(transport.sessionSurelyOver()).toBe('absolute-expired');
    // An older transport (no policy) behaves as before: never called over.
    const plain = new RemoteControlScreenDirectTransport({ bridge: new ScreenWorkroomBridge(port), connectionId, now: () => clock });
    clock += 100 * idleMs;
    expect(plain.sessionSurelyOver()).toBeNull();
  });

  test('a rebind that cannot continue opens new on the same tap; what could not be done is said accurately', () => {
    expect(screenWorkroomRebindEndedText('session-expired')).toBe(SCREEN_WORKROOM_EXPIRED_TEXT);
    expect(screenWorkroomRebindEndedText('session-unknown')).toBe(SCREEN_WORKROOM_SESSION_GONE_TEXT);
    expect(screenWorkroomRebindEndedText('mac-restarted')).toBe(screenWorkroomOpenFailureText('mac-restarted'));
    expect(screenWorkroomRebindEndedText('face-id-cancelled')).toBeNull();
    expect(screenWorkroomRebindEndedText('not-enabled')).toBeNull();
    expect(SCREEN_WORKROOM_OPEN_FAILURES.slice(-4)).toEqual(['mac-restarted', 'session-expired', 'peer-cancelled', 'peer-unsupported']);
    const open = portal.slice(portal.indexOf('const openScreenWorkroom = async'), portal.indexOf('// The person tapped 「워크룸」 on that Mac\'s row'));
    // The page's own knowledge first: a session past the Mac's limits is not rebound.
    expect(open).toContain('const over = live?.screenDirect?.transport.sessionSurelyOver() ?? null;');
    expect(open).toContain('const liveSnapshot = live && !over ? manager.controller(hostId)?.snapshot() ?? null : null;');
    // `mac-restarted` came before Face ID: drop the old session and open new once, in the same call.
    const restarted = open.slice(open.indexOf("if (!reply.ok && reply.reason === 'mac-restarted' && rebind) {"));
    expect(restarted.indexOf('await discardScreenSession(hostId, mac.macFp, !!live);')).toBeGreaterThan(0);
    // The same way the tap came: Face ID here, or another device's approval (2026-12-17).
    expect(restarted).toContain("reply = await openVia({ macFp: mac.macFp, controllerKey, mode: 'new', sessionId: null });");
    expect(open).toContain("via === 'peer' ? screenBridge.openPeer(input) : screenBridge.open(input);");
    expect(open.match(/screenBridge\.open\(/g)).toHaveLength(1);
    expect(open.match(/screenBridge\.openPeer\(/g)).toHaveLength(1);
    // The new session is told; held requests were never sent and are not resent.
    expect(open).toContain('reopened && reply.mode === \'new\' ? screenWorkroomReopenedText(reopened)');
    expect(screenWorkroomReopenedText('expired')).toContain('보관한 요청은 보내지 않았습니다');
    // Each text says what it is for right above it (no doc comment left attached to nothing).
    const texts = readFileSync(join(import.meta.dir, '../src/remoteControlScreenText.ts'), 'utf8');
    expect(texts).toMatch(/with the one Face ID \(2026-12-12\)\.\n \*\/\nexport function screenWorkroomReopenedText\(/);
    expect(texts).not.toMatch(/\*\/\n\/\*\*/);
    // The lock of the old session does not stay on the new one; the transport learns the Mac's policy.
    expect(open).toContain("if (reply.mode === 'new') setScreenAttention(current =>");
    expect(open).toContain('policy: reply.policy });');
    expect(open).toContain('live.screenDirect.transport.rebind(reply.connectionId, reply.policy);');
  });
});

// iPhone 13, build 4194: one lock, five wordings — 「잠겨 있음 · 이어 열기」 in the header beside an orange 「아젠투지 1호 연결 오류」
// on the Mac tab, 「…에 연결하지 못했습니다」 on Home, 「연결이 끊겼습니다」 under the agents and 「Mac 연결 끊김」 under 아젠투지 라이브.
// The lock now has one source (remoteControlScreenText.ts) and no surface says a connection error for it.
describe('a locked Workroom is said one way on every phone surface, never as a connection error', () => {
  const portal = readFileSync(join(import.meta.dir, '../src/remote-control-portal-main.tsx'), 'utf8');
  const css = readFileSync(join(import.meta.dir, '../src/remote-control-portal.css'), 'utf8');

  test('every lock wording starts with the one word and none of them names a fault', async () => {
    const text = await import('../src/remoteControlScreenText');
    const { SCREEN_REAUTH_STATE_LABEL, SCREEN_REAUTH_HOST_LINE, connectionStateLabel, connectionStateTone, remoteStatusReachLine } = await import('../src/remoteConnectionState');
    const { describeHostLink, NO_LINK_SAMPLES } = await import('../src/remoteHostLink');
    expect(SCREEN_REAUTH_STATE_LABEL).toBe(text.SCREEN_LOCK_STATE_LABEL);
    expect(SCREEN_REAUTH_HOST_LINE).toBe(text.SCREEN_LOCK_HOST_LINE);
    for (const line of [text.SCREEN_LOCK_STATE_LABEL, text.SCREEN_LOCK_HOST_LINE, text.SCREEN_LOCK_STALE_LIST, text.SCREEN_LOCK_TAP_REASON]) {
      expect(line.startsWith(text.SCREEN_LOCK_WORD)).toBe(true);
      expect(line).not.toMatch(/오류|실패|끊|연결하지 못|응답 없음/);
    }
    // The controller may sit in its error state under the lock: still the lock, in its neutral tone.
    expect(connectionStateLabel('error', true, false, false, 'reauth')).toBe(text.SCREEN_LOCK_STATE_LABEL);
    expect(connectionStateTone('error', true, false, false, 'reauth')).toBe('reauth');
    expect(connectionStateLabel('error', true, false, false, null)).toBe('연결 오류');
    expect(remoteStatusReachLine(true, false, true, 'reauth')).toBe(`${text.SCREEN_LOCK_STATE_LABEL} · 마지막으로 받은 값입니다`);
    // The fleet row's link chip says the same words as the header chip.
    expect(describeHostLink({ reach: 'reauth', stateLabel: '연결 오류', hostLastSeenAt: null, samples: NO_LINK_SAMPLES, now: Date.now() }).short)
      .toBe(text.SCREEN_LOCK_STATE_LABEL);
    expect(describeHostLink({ reach: 'not-online', stateLabel: '연결 오류', hostLastSeenAt: null, samples: NO_LINK_SAMPLES, now: Date.now() }).short)
      .toBe('연결 오류');
  });

  test('the Mac tab, 아젠투지 라이브 and the kept lists take the lock\'s words before any connection words', async () => {
    // Mac tab: the lock branch comes before the controller's own state label, in the neutral ink.
    const tabs = portal.slice(portal.indexOf('data-testid="remote-host-tab-phone-offline"'), portal.indexOf('{controllerStateLabels[host.status.state]}'));
    expect(tabs).toContain("screenAttention[host.hostId] === 'reauth' && host.status.state !== 'closed' ? (");
    expect(tabs).toContain('data-testid="remote-host-tab-locked">{SCREEN_LOCK_STATE_LABEL}</span>');
    const rule = css.split('\n').find(line => line.startsWith('.remote-host-tab-state--reauth {'))!;
    expect(rule).toBe('.remote-host-tab-state--reauth { color: var(--ink-2); }');
    // 아젠투지 라이브's call button: the lock is said before the generic 「Mac 연결 끊김」.
    const voice = portal.slice(portal.indexOf('const voiceConnectionIssue ='), portal.indexOf("{label: 'Mac 연결 끊김'"));
    expect(voice).toContain("selectedReauth && status.state !== 'closed'\n        ? {label: SCREEN_LOCK_STATE_LABEL, reason: SCREEN_LOCK_TAP_REASON}");
    // Home's lists get the lock from the portal (no DTO key: `selectedReauth` is page state).
    expect(portal.match(/locked=\{phoneOnline&&selectedReauth\}/g)?.length).toBe(2);
    for (const file of ['RemoteAgentsList.tsx', 'RemoteWorkroomFeed.tsx', 'RemoteAgentScreen.tsx']) {
      const source = readFileSync(join(import.meta.dir, '../src', file), 'utf8');
      expect(source).toMatch(/locked\?`?\$?\{?SCREEN_LOCK_STALE_LIST/);
      expect(source.indexOf('SCREEN_LOCK_STALE_LIST', source.indexOf('locked?'))).toBeLessThan(source.indexOf("연결이 끊겼습니다.", source.indexOf('locked?')));
    }
    // Rendered: the kept agents list and Workroom feed say the lock; without it, the lost connection stays as it was.
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { RemoteAgentsList } = await import('../src/RemoteAgentsList');
    const { RemoteWorkroomFeed } = await import('../src/RemoteWorkroomFeed');
    const { SCREEN_LOCK_STALE_LIST } = await import('../src/remoteControlScreenText');
    const never = () => new Promise<never>(() => {});
    const agents = (locked: boolean) => renderToStaticMarkup(createElement(RemoteAgentsList, { host: 'lock-test-host', hostName: '잠금 Mac', online: false, locked, ready: true,
      projects: [], transport: never as never, onOpenWorkroom: () => {}, fallback: null }));
    const feed = (locked: boolean) => renderToStaticMarkup(createElement(RemoteWorkroomFeed, { host: 'lock-test-host', hostName: '잠금 Mac', online: false, locked, ready: true,
      projects: [], transport: never as never, onOpen: () => {}, onOpenAll: () => {} }));
    for (const html of [agents(true), feed(true)]) {
      expect(html).toContain(SCREEN_LOCK_STALE_LIST);
      expect(html).not.toContain('연결이 끊겼습니다');
    }
    for (const html of [agents(false), feed(false)]) expect(html).toContain('연결이 끊겼습니다.');
  });
});
