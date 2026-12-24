/**
 * C6: the Screen-registered Workroom listener — the handshake host side against a phone that checks the challenge with the
 * Mac's registered key and signs the authority with its device key, the oracle gate per request, the session table applied
 * on polls (end / pause / read-only), revocation clean-up, the listener's admission limits, and its small pure helpers.
 * Fake oracle and sockets; the real relay and the real screen-bound agent.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteControlInternetAgent } from '../src/remoteControlInternetAgent';
import { decodeRemoteControlRelayBase64Url, encodeRemoteControlRelayBase64Url } from '../src/remoteControlRelayContract';
import { exportRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from '../src/remoteControlRelayCrypto';
import {
  parseScreenWorkroomNote,
  SCREEN_WORKROOM_NOTE_REFRESH_MS,
  type ScreenWorkroomNote,
  type ScreenWorkroomOracleOutcome,
  type ScreenWorkroomVerdict,
} from '../src/screenWorkroomDirectContracts';
import {
  deriveScreenWorkroomChannelKeys,
  generateScreenWorkroomEphemeral,
  parseScreenWorkroomChallenge,
  screenDeviceFingerprint,
  screenWorkroomAuthorityBytes,
  screenWorkroomHostStatementBytes,
  verifyScreenWorkroomChallenge,
  ScreenWorkroomDirectChannel,
  SCREEN_WORKROOM_DIRECT_LIMITS,
} from '../src/screenWorkroomDirectProtocol';
import { ScreenWorkroomGrantStore } from '../src/screenWorkroomGrantStore';
import {
  guardScreenWorkroomGateway,
  screenWorkroomBindAddresses,
  screenWorkroomBonjourCommand,
  screenWorkroomReadOnlyRequest,
  screenWorkroomUnavailableFor,
  screenWorkroomUpgradeDecision,
  ScreenWorkroomBonjour,
  ScreenWorkroomHost,
  ScreenWorkroomListener,
  ScreenWorkroomNoteMailbox,
  SCREEN_WORKROOM_NOTE_OUTBOX_LIMIT,
  SCREEN_WORKROOM_PAUSED_CODE,
  SCREEN_WORKROOM_PROTOCOL_CLOSE,
} from '../src/screenWorkroomListener';
import type { ScreenWorkroomHostStatementResult } from '../src/screenWorkroomOracle';

const ORIGIN = 'ws://192.168.1.20:52100';
const start = Date.parse('2099-08-30T12:00:00.000Z');
const encode = encodeRemoteControlRelayBase64Url;
const utf8 = (text: string) => new TextEncoder().encode(text);

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function p256() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const x963 = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { pair, x963, b64: encode(x963), fp: (await screenDeviceFingerprint(x963))! };
}
type Key = Awaited<ReturnType<typeof p256>>;
async function sign(key: Key, data: Uint8Array): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.pair.privateKey, new Uint8Array(data))));
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await Bun.sleep(2); }
  throw new Error(`timed out waiting for ${what}`);
}

class FakeSocket {
  readonly texts: string[] = [];
  readonly frames: Uint8Array[] = [];
  closed: number | null = null;
  #textAt = 0;
  #frameAt = 0;
  sendText(text: string) { this.texts.push(text); }
  sendBinary(bytes: Uint8Array) { this.frames.push(new Uint8Array(bytes)); }
  close(code: number) { this.closed ??= code; }
  async nextText(): Promise<string> { await until(() => this.texts.length > this.#textAt, 'a text'); return this.texts[this.#textAt++]!; }
  async nextFrame(): Promise<Uint8Array> { await until(() => this.frames.length > this.#frameAt, 'a frame'); return this.frames[this.#frameAt++]!; }
  async closedWith(): Promise<number> { await until(() => this.closed !== null, 'a close'); return this.closed!; }
}

async function harness(options: { devices?: ScreenWorkroomVerdict['devices']; ensureDefaultGrant?: (event: { hostId: string; deviceFp: string }) => Promise<unknown> } = {}) {
  const mac = await p256();
  const device = await p256();
  const other = await p256();
  const clock = { now: start };
  const dir = mkdtempSync(join(tmpdir(), 'screen-listener-'));
  dirs.push(dir);
  const verdict = (patch: Partial<ScreenWorkroomVerdict> = {}): ScreenWorkroomOracleOutcome => ({
    kind: 'verdict', at: clock.now,
    verdict: {
      v: 1, macFp: mac.fp, epoch: 7, screenRunning: true, power: 'on', pushReady: true, held: false, canControl: true,
      devices: options.devices ?? [{ fp: device.fp, workroom: true, name: '내 iPhone' }], ...patch,
    },
  });
  const state = {
    outcome: verdict(), statementCalls: 0, statement: null as ScreenWorkroomHostStatementResult | null, polling: false,
    freshReads: 0,
  };
  const oracle = {
    outcome: async (read?: { fresh?: boolean }) => { if (read?.fresh) state.freshReads += 1; return state.outcome; },
    peek: () => state.outcome,
    hostStatement: async (fields: Parameters<typeof screenWorkroomHostStatementBytes>[0]): Promise<ScreenWorkroomHostStatementResult> => {
      state.statementCalls += 1;
      if (state.statement) return state.statement;
      return { kind: 'signed', macFp: mac.fp, sig: await sign(mac, await screenWorkroomHostStatementBytes(fields)) };
    },
    subscribe: () => () => {},
    setPolling: (active: boolean) => { state.polling = active; },
  };
  const timers: Array<{ fn: () => void; delay: number; live: boolean }> = [];
  const grants = new ScreenWorkroomGrantStore(dir, { now: () => clock.now });
  const closed: string[] = [];
  const opened: Array<{ sessionId: string; deviceFp: string; name: string }> = [];
  const continued: Array<{ sessionId: string; deviceFp: string; name: string; mode: string }> = [];
  const notes: Array<{ sessionId: string; note: ScreenWorkroomNote }> = [];
  const agents: RemoteControlInternetAgent[] = [];
  const host = new ScreenWorkroomHost({
    oracle, grants, now: () => clock.now,
    createAgent: (relay, hostId) => {
      const agent = new RemoteControlInternetAgent({
        gateway: { listRegisteredProjects: () => [], executeRegisteredProjectAction: async () => {} },
        transport: relay, controllerOrigin: 'https://controller.example.test', hostName: '아젠투지 1호', now: () => clock.now,
        autoPoll: false, hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false,
        terminalGateway: async () => ({ sessions: [] }) as never,
      } as never);
      agents.push(agent);
      return agent;
    },
    closeStartedBy: owner => { closed.push(owner); },
    sessionOpened: event => { opened.push(event); },
    sessionContinued: event => { continued.push(event); },
    note: event => { notes.push(event); },
    ...(options.ensureDefaultGrant ? { ensureDefaultGrant: options.ensureDefaultGrant } : {}),
    setTimer: (fn, delay) => { const timer = { fn, delay, live: true }; timers.push(timer); return timer as never; },
    clearTimer: timer => { (timer as unknown as { live: boolean }).live = false; },
  });
  await host.bind(mac.fp);
  return { mac, device, other, clock, state, verdict, host, grants, closed, opened, continued, notes, timers, agents, dir, oracle };
}
type H = Awaited<ReturnType<typeof harness>>;

/** The supervisor over the harness host, without sockets (no private address to serve on). */
function supervisor(h: H): ScreenWorkroomListener {
  return new ScreenWorkroomListener({ host: h.host, oracle: h.oracle, addresses: () => [] });
}

async function grantRow(h: H): Promise<void> {
  await h.grants.update({
    hostId: h.host.hostId!, controllerId: `screen:${h.device.fp}`, scope: { kind: 'targets', targetIds: ['t'] },
    grantedAt: new Date(h.clock.now).toISOString(), expiresAt: new Date(h.clock.now + 60_000).toISOString(), revision: 1, revokedAt: null,
  }, null);
}

/** A phone up to the sealed channel: hello, the challenge checked with the Mac key it registered, the channel keys. */
async function phone(h: H, source = '192.168.1.30') {
  const socket = new FakeSocket();
  const connection = h.host.connect(socket, { origin: ORIGIN, source });
  if (!connection) return { socket, connection: null } as const;
  const ephemeral = await generateScreenWorkroomEphemeral();
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const hello = { type: 'screen-workroom.hello' as const, v: 1 as const, screenFp: h.mac.fp, clientEph: encode(ephemeral.publicKey), nonce: encode(nonce) };
  connection.receive(JSON.stringify(hello));
  const challenge = parseScreenWorkroomChallenge(JSON.parse(await socket.nextText()));
  const { transcriptHash } = await verifyScreenWorkroomChallenge({ hello, challenge, macPublicKey: h.mac.x963, dialedOrigin: ORIGIN, now: h.clock.now });
  const keys = await deriveScreenWorkroomChannelKeys({ privateKey: ephemeral.privateKey, peerPublicKey: decodeRemoteControlRelayBase64Url(challenge.hostEph), nonce, transcriptHash });
  const channel = await ScreenWorkroomDirectChannel.create('phone', keys);
  const send = async (message: unknown) => { connection.receive(await channel.seal(utf8(JSON.stringify(message)))); };
  const read = async () => JSON.parse(new TextDecoder().decode(await channel.open(await socket.nextFrame())));
  return { socket, connection, challenge, transcriptHash, channel, send, read } as const;
}
type Phone = Exclude<Awaited<ReturnType<typeof phone>>, { connection: null }>;

async function authorize(h: H, p: Phone, key: Key, controllerKey: string, mode: 'new' | 'rebind' = 'new', sessionId: string | null = null) {
  const signed = await screenWorkroomAuthorityBytes({
    screenFp: h.mac.fp, transcriptHash: p.transcriptHash, hostId: p.challenge.hostId, hostKey: p.challenge.hostKey, controllerKey, mode, sessionId,
  });
  await p.send({ type: 'screen-workroom.authorize', deviceKey: key.b64, controllerKey, mode, sessionId, sig: await sign(key, signed) });
  return p.read();
}

async function controllerKey(): Promise<string> {
  return exportRemoteControlRelayPublicKey((await generateRemoteControlRelayKeyPair()).publicKey);
}

/** precheck → authorize{new} → claim: an approved Screen-bound session. */
async function openSession(h: H) {
  const p = await phone(h) as Phone;
  await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
  expect(await p.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
  const key = await controllerKey();
  const authorized = await authorize(h, p, h.device, key);
  await p.send({
    type: 'screen-workroom.rpc', id: 1, method: 'claim',
    params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key },
  });
  const claim = await p.read();
  expect(claim.ok).toBe(true);
  await h.agents.at(-1)!.pollNow();
  return { p, authorized, sessionId: claim.result.sessionId as string, hostId: claim.result.hostId as string, key };
}

describe('handshake', () => {
  test('a hello for another Mac is dropped before the Screen CLI runs', async () => {
    const h = await harness();
    const socket = new FakeSocket();
    const connection = h.host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' })!;
    const ephemeral = await generateScreenWorkroomEphemeral();
    connection.receive(JSON.stringify({ type: 'screen-workroom.hello', v: 1, screenFp: h.device.fp, clientEph: encode(ephemeral.publicKey), nonce: encode(new Uint8Array(32).fill(1)) }));
    expect(await socket.closedWith()).toBe(1008);
    expect(h.state.statementCalls).toBe(0);
    expect(socket.texts).toEqual([]);
  });

  test('no signed statement: `unavailable` with the mapped reason, then 1008', async () => {
    expect(screenWorkroomUnavailableFor({ kind: 'refused', code: 'malformed' })).toBe('screen-outdated');
    expect(screenWorkroomUnavailableFor({ kind: 'refused', code: 'no-identity' })).toBe('screen-not-running');
    for (const code of ['clock', 'lifetime', 'origin-not-local', 'no-enabled-phone'] as const) expect(screenWorkroomUnavailableFor({ kind: 'refused', code })).toBe('busy');
    for (const cause of ['capability-missing', 'capability-newer', 'malformed'] as const) expect(screenWorkroomUnavailableFor({ kind: 'unavailable', cause })).toBe('screen-outdated');
    for (const cause of ['not-installed', 'signature'] as const) expect(screenWorkroomUnavailableFor({ kind: 'unavailable', cause })).toBe('screen-not-running');
    for (const cause of ['timeout', 'exit'] as const) expect(screenWorkroomUnavailableFor({ kind: 'unavailable', cause })).toBe('busy');
    const h = await harness();
    h.state.statement = { kind: 'refused', code: 'no-identity' };
    const socket = new FakeSocket();
    const connection = h.host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' })!;
    const ephemeral = await generateScreenWorkroomEphemeral();
    connection.receive(JSON.stringify({ type: 'screen-workroom.hello', v: 1, screenFp: h.mac.fp, clientEph: encode(ephemeral.publicKey), nonce: encode(new Uint8Array(32).fill(2)) }));
    expect(JSON.parse(await socket.nextText())).toEqual({ type: 'screen-workroom.unavailable', v: 1, reason: 'screen-not-running' });
    expect(await socket.closedWith()).toBe(1008);
  });

  test('new: the phone checks the challenge, Face ID authorizes, the claim opens an approved screen:<fp> session', async () => {
    const h = await harness();
    const { authorized, sessionId, p } = await openSession(h);
    expect(authorized).toMatchObject({ type: 'screen-workroom.authorized', mode: 'new', sessionId: null, policy: { readOnly: false, idleMs: 3_600_000, absoluteMs: 43_200_000 } });
    expect(authorized.pairing.hostId).toBe(h.host.hostId);
    expect(Date.parse(authorized.pairing.expiresAt) - h.clock.now).toBeLessThanOrEqual(SCREEN_WORKROOM_DIRECT_LIMITS.pairingTtlMs);
    expect(h.opened).toEqual([{ sessionId, deviceFp: h.device.fp, name: '내 iPhone', at: h.clock.now } as never]);
    expect(h.host.binding(`screen:${sessionId}`)).toEqual({ hostId: h.host.hostId!, controllerId: `screen:${h.device.fp}`, expiresAt: new Date(start + 43_200_000).toISOString() });
    expect(h.host.gate(`screen:${sessionId}`)).toBe('open');
    expect(h.host.deviceExecution(`screen:${h.device.fp}`)).toBe(new Date(start + 43_200_000).toISOString());
    expect(h.host.admission.preauth).toBe(0);
    expect(h.state.polling).toBe(true);
    expect(p.socket.closed).toBeNull();
    expect(h.host.sessions().map(row => ({ name: row.name, gate: row.gate }))).toEqual([{ name: '내 iPhone', gate: 'open' }]);
  });

  test('an authorized connection stays open when its preauth timeout queued during grant preparation', async () => {
    const entered = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    const h = await harness({ ensureDefaultGrant: async () => {
      entered.resolve();
      await prepared.promise;
    } });
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await p.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
    const key = await controllerKey();
    const ready = authorize(h, p, h.device, key);
    await entered.promise;
    try {
      expect(h.host.admission.preauth).toBe(1);
      const timeout = h.timers.find(timer => timer.live && timer.delay === SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs)!;
      h.clock.now += timeout.delay;
      timeout.live = false;
      timeout.fn();
    } finally {
      prepared.resolve();
    }

    const authorized = await ready;
    expect(authorized).toMatchObject({ type: 'screen-workroom.authorized', mode: 'new' });
    await p.send({
      type: 'screen-workroom.rpc', id: 1, method: 'claim',
      params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key },
    });
    await until(() => p.socket.closed !== null || p.socket.frames.length === 3, 'the next message after authorization');
    expect(p.socket.closed).toBeNull();
    expect(p.connection.state).toBe('open');
    expect(await p.read()).toMatchObject({ type: 'screen-workroom.rpc.result', id: 1, ok: true });
    expect(h.host.admission.preauth).toBe(0);
  });

  test('an authorization received after the preauth timeout cannot prepare a device grant', async () => {
    let grantWrites = 0;
    const h = await harness({ ensureDefaultGrant: async () => { grantWrites++; } });
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await p.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
    const key = await controllerKey();
    const signed = await screenWorkroomAuthorityBytes({
      screenFp: h.mac.fp, transcriptHash: p.transcriptHash, hostId: p.challenge.hostId, hostKey: p.challenge.hostKey,
      controllerKey: key, mode: 'new', sessionId: null,
    });
    const frame = await p.channel.seal(utf8(JSON.stringify({
      type: 'screen-workroom.authorize', deviceKey: h.device.b64, controllerKey: key, mode: 'new', sessionId: null,
      sig: await sign(h.device, signed),
    })));
    const timeout = h.timers.find(timer => timer.live && timer.delay === SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs)!;
    h.clock.now += timeout.delay;
    timeout.live = false;
    timeout.fn();
    p.connection.receive(frame);
    expect(await p.socket.closedWith()).toBe(1008);
    expect(p.socket.frames).toHaveLength(1);
    expect(h.state.freshReads).toBe(0);
    expect(grantWrites).toBe(0);
    expect(h.host.admission.preauth).toBe(0);
  });

  test('a signature from another key is refused `authority-invalid`', async () => {
    const h = await harness();
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await p.read();
    expect(await authorize(h, p, h.other, await controllerKey())).toEqual({ type: 'screen-workroom.refused', reason: 'authority-invalid' });
    expect(await p.socket.closedWith()).toBe(1008);
  });

  test('a device key whose signature was made for another connection is refused', async () => {
    const h = await harness();
    const first = await phone(h) as Phone;
    const second = await phone(h, '192.168.1.31') as Phone;
    for (const p of [first, second]) { await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp }); await p.read(); }
    const key = await controllerKey();
    const signed = await screenWorkroomAuthorityBytes({ screenFp: h.mac.fp, transcriptHash: first.transcriptHash, hostId: first.challenge.hostId, hostKey: first.challenge.hostKey, controllerKey: key, mode: 'new', sessionId: null });
    await second.send({ type: 'screen-workroom.authorize', deviceKey: h.device.b64, controllerKey: key, mode: 'new', sessionId: null, sig: await sign(h.device, signed) });
    expect(await second.read()).toEqual({ type: 'screen-workroom.refused', reason: 'authority-invalid' });
  });

  test('precheck: a switched-off device hears `not-enabled` and is closed', async () => {
    const h = await harness();
    h.state.outcome = h.verdict({ devices: [{ fp: h.device.fp, workroom: false, name: '내 iPhone' }] });
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await p.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: false, reason: 'not-enabled' });
    expect(await p.socket.closedWith()).toBe(1008);
  });

  test('held: opened read-only; binding stays, execution is closed', async () => {
    const h = await harness();
    h.state.outcome = h.verdict({ held: true });
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await p.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: 'held' });
    const key = await controllerKey();
    const authorized = await authorize(h, p, h.device, key);
    expect(authorized.policy.readOnly).toBe(true);
    await p.send({ type: 'screen-workroom.rpc', id: 1, method: 'claim', params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key } });
    const sessionId = (await p.read()).result.sessionId;
    await h.agents[0]!.pollNow();
    expect(h.host.gate(`screen:${sessionId}`)).toBe('read-only');
    expect(h.host.binding(`screen:${sessionId}`)?.controllerId).toBe(`screen:${h.device.fp}`);
    expect(h.host.deviceExecution(`screen:${h.device.fp}`)).toBeNull();
    expect(h.host.macGate()).toBe('read-only');
  });

  test('out of order, a text frame after the challenge, and a tampered frame all close 1002', async () => {
    const h = await harness();
    const early = await phone(h) as Phone;
    await early.send({ type: 'screen-workroom.authorize', deviceKey: h.device.b64, controllerKey: await controllerKey(), mode: 'new', sessionId: null, sig: encode(new Uint8Array(64)) });
    expect(await early.socket.closedWith()).toBe(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    const text = await phone(h) as Phone;
    text.connection.receive(JSON.stringify({ type: 'screen-workroom.precheck', deviceFp: h.device.fp }));
    expect(await text.socket.closedWith()).toBe(SCREEN_WORKROOM_PROTOCOL_CLOSE);
    const tampered = await phone(h) as Phone;
    const frame = await tampered.channel.seal(utf8(JSON.stringify({ type: 'screen-workroom.precheck', deviceFp: h.device.fp })));
    frame[frame.length - 1]! ^= 1;
    tampered.connection.receive(frame);
    expect(await tampered.socket.closedWith()).toBe(SCREEN_WORKROOM_PROTOCOL_CLOSE);
  });
});

describe('listener defenses', () => {
  test('45 s without authorized closes 1008; at most four before authentication; ten per source per minute', async () => {
    const h = await harness();
    const sockets = Array.from({ length: 5 }, () => new FakeSocket());
    const connections = sockets.map((socket, index) => h.host.connect(socket, { origin: ORIGIN, source: `192.168.1.${40 + index}` }));
    expect(connections.filter(Boolean)).toHaveLength(4);
    expect(connections[4]).toBeNull();
    const ttl = h.timers.filter(timer => timer.delay === SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs);
    expect(ttl).toHaveLength(4);
    ttl[0]!.fn();
    expect(await sockets[0]!.closedWith()).toBe(1008);
    expect(h.host.admission.preauth).toBe(3);
    for (const connection of connections.slice(1, 4)) connection!.peerClosed();
    await until(() => h.host.admission.preauth === 0, 'released');
    let admitted = 0;
    for (let i = 0; i < 12; i++) {
      const connection = h.host.connect(new FakeSocket(), { origin: ORIGIN, source: '192.168.1.99' });
      if (connection) { admitted++; connection.peerClosed(); await until(() => h.host.admission.preauth === 0, 'released'); }
    }
    expect(admitted).toBe(SCREEN_WORKROOM_DIRECT_LIMITS.perSourcePerMinute);
    h.clock.now += 60_001;
    expect(h.host.connect(new FakeSocket(), { origin: ORIGIN, source: '192.168.1.99' })).not.toBeNull();
  });

  // The phone's re-dial after a slow Face ID (ScreenWorkroomConnector `signable`) relies on these, with the Mac unchanged.
  test('Face ID outlasting the 45 s limit: one re-dial gets a fresh challenge and precheck, and the authority over the new transcript opens', async () => {
    const h = await harness();
    const first = await phone(h) as Phone;
    const ttl = h.timers.filter(timer => timer.delay === SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs && timer.live);
    expect(ttl).toHaveLength(1);
    await first.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await first.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
    // The prompt is up; the Mac's limit fires.
    ttl[0]!.fn();
    expect(await first.socket.closedWith()).toBe(1008);
    await until(() => h.host.admission.preauth === 0, 'the first pre-auth slot released');
    const second = await phone(h) as Phone;
    expect(second.connection).not.toBeNull();
    // The same Mac run (what the phone's `matches` requires), a new transcript.
    expect(second.challenge.hostId).toBe(first.challenge.hostId);
    expect(second.challenge.hostKey).toBe(first.challenge.hostKey);
    expect(encode(second.transcriptHash)).not.toBe(encode(first.transcriptHash));
    await second.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await second.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
    const key = await controllerKey();
    const authorized = await authorize(h, second, h.device, key);
    expect(authorized).toMatchObject({ type: 'screen-workroom.authorized', mode: 'new', sessionId: null });
    await second.send({
      type: 'screen-workroom.rpc', id: 1, method: 'claim',
      params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key },
    });
    expect((await second.read()).ok).toBe(true);
    expect(second.socket.closed).toBeNull();
    expect(h.host.admission.preauth).toBe(0);
  });

  test('switched off between Face ID and the re-dial: the fresh precheck says so, or the authorize\'s fresh read refuses', async () => {
    // (a) The re-dial's precheck reads the switch-off.
    const h = await harness();
    const first = await phone(h) as Phone;
    await first.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect((await first.read()).ok).toBe(true);
    first.connection.peerClosed();
    h.state.outcome = h.verdict({ devices: [{ fp: h.device.fp, workroom: false, name: '내 iPhone' }] });
    h.clock.now += 6_000;
    const second = await phone(h) as Phone;
    await second.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    expect(await second.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: false, reason: 'not-enabled' });
    expect(await second.socket.closedWith()).toBe(1008);

    // (b) A precheck answered from the oracle's cache still lets the phone in; the authorize reads fresh and refuses.
    const g = await harness();
    const on = g.verdict(), off = g.verdict({ devices: [{ fp: g.device.fp, workroom: false, name: '내 iPhone' }] });
    g.oracle.outcome = async (read?: { fresh?: boolean }) => (read?.fresh ? off : on);
    const redial = await phone(g) as Phone;
    await redial.send({ type: 'screen-workroom.precheck', deviceFp: g.device.fp });
    expect(await redial.read()).toEqual({ type: 'screen-workroom.precheck.result', ok: true, reason: null });
    expect(await authorize(g, redial, g.device, await controllerKey())).toEqual({ type: 'screen-workroom.refused', reason: 'not-enabled' });
    expect(await redial.socket.closedWith()).toBe(1008);
    expect(g.opened).toEqual([]);
  });

  test('a sidecar restart keeps the hostId but makes a new hostKey, so an approval never crosses it', async () => {
    const h = await harness();
    const before = await phone(h) as Phone;
    await h.host.unbind();
    expect(await before.socket.closedWith()).toBe(1012);
    await h.host.bind(h.mac.fp);
    const after = await phone(h) as Phone;
    expect(after.challenge.hostId).toBe(before.challenge.hostId);
    expect(after.challenge.hostKey).not.toBe(before.challenge.hostKey);
  });

  test('only GET on the exact path upgrades, never with an Origin header', () => {
    const request = (url: string, headers: Record<string, string>, method = 'GET') => ({ method, url, headers: new Headers(headers) });
    const ok = { upgrade: 'websocket' };
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/screen-workroom/v1', ok))).toEqual({ ok: true });
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/screen-workroom/v1', { ...ok, origin: 'http://evil.test' }))).toEqual({ ok: false, status: 403 });
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/screen-workroom/v1', { ...ok, origin: 'null' }))).toEqual({ ok: false, status: 403 });
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/remote/', ok))).toEqual({ ok: false, status: 404 });
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/screen-workroom/v1', ok, 'POST'))).toEqual({ ok: false, status: 405 });
    expect(screenWorkroomUpgradeDecision(request('http://192.168.1.20:52100/screen-workroom/v1', {}))).toEqual({ ok: false, status: 426 });
  });

  test('binds private IPv4 interfaces only', () => {
    const row = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4', internal = false) => ({ address, family, internal, netmask: '', mac: '', cidr: null }) as never;
    expect(screenWorkroomBindAddresses({
      lo0: [row('127.0.0.1', 'IPv4', true)], en0: [row('192.168.1.20'), row('fe80::1', 'IPv6')], utun3: [row('100.82.1.2')],
      en1: [row('10.0.0.5'), row('172.20.1.1'), row('172.32.0.1'), row('8.8.8.8')],
    })).toEqual(['10.0.0.5', '172.20.1.1', '192.168.1.20']);
  });
});

describe('sessions under the oracle', () => {
  test('resume continues on a new connection with a rotated token and supersedes the old one', async () => {
    const h = await harness();
    const first = await openSession(h);
    const second = await phone(h, '192.168.1.31') as Phone;
    await second.send({ type: 'screen-workroom.resume', deviceFp: h.device.fp, sessionId: first.sessionId, resumeToken: first.authorized.resumeToken });
    const resumed = await second.read();
    expect(resumed).toMatchObject({ type: 'screen-workroom.resumed', sessionId: first.sessionId, policy: { readOnly: false } });
    expect(resumed.resumeToken).not.toBe(first.authorized.resumeToken);
    expect(await first.p.socket.closedWith()).toBe(1000);
    const third = await phone(h, '192.168.1.32') as Phone;
    await third.send({ type: 'screen-workroom.resume', deviceFp: h.device.fp, sessionId: first.sessionId, resumeToken: first.authorized.resumeToken });
    expect(await third.read()).toEqual({ type: 'screen-workroom.refused', reason: 'session-unknown' });
    await second.send({ type: 'screen-workroom.rpc', id: 2, method: 'status', params: { hostId: first.hostId, sessionId: first.sessionId } });
    expect((await second.read()).ok).toBe(true);
  });

  test('paused: every RPC is refused, the gates close; a stale last read closes them too', async () => {
    const h = await harness();
    const { p, sessionId, hostId } = await openSession(h);
    h.state.outcome = { kind: 'unavailable', cause: 'timeout', at: h.clock.now };
    await p.send({ type: 'screen-workroom.rpc', id: 2, method: 'status', params: { hostId, sessionId } });
    expect(await p.read()).toEqual({ type: 'screen-workroom.rpc.result', id: 2, ok: false, error: { code: SCREEN_WORKROOM_PAUSED_CODE } });
    expect(h.host.gate(`screen:${sessionId}`)).toBe('paused');
    expect(h.host.binding(`screen:${sessionId}`)).toBeNull();
    expect(h.host.macGate()).toBe('paused');
    h.state.outcome = h.verdict();
    expect(h.host.gate(`screen:${sessionId}`)).toBe('open');
    h.clock.now += 21_000;
    expect(h.host.gate(`screen:${sessionId}`)).toBe('paused');
    expect(p.socket.closed).toBeNull();
  });

  test('a revoked device: its session ends `not-registered`, its grant row goes, its terminals close', async () => {
    const h = await harness();
    const { p, sessionId } = await openSession(h);
    await h.grants.update({
      hostId: h.host.hostId!, controllerId: `screen:${h.device.fp}`, scope: { kind: 'targets', targetIds: ['t'] },
      grantedAt: new Date(h.clock.now).toISOString(), expiresAt: new Date(h.clock.now + 60_000).toISOString(), revision: 1, revokedAt: null,
    }, null);
    h.state.outcome = h.verdict({ devices: [] });
    await h.host.apply(h.state.outcome);
    expect(await p.read()).toEqual({ type: 'screen-workroom.ended', reason: 'not-registered' });
    expect(await p.socket.closedWith()).toBe(1008);
    expect(h.grants.list(h.host.hostId!)).toEqual([]);
    expect(h.closed).toEqual([`screen:${sessionId}`, `device:${h.host.hostId}:screen:${h.device.fp}`]);
    expect(h.host.binding(`screen:${sessionId}`)).toBeNull();
    expect(h.state.polling).toBe(false);
  });

  // Review finding (decision 7): the oracle polls only while a session lives, so the supervisor applies every verdict it reads.
  test('revoked after its session ended: the supervisor closes its terminals and forgets its row', async () => {
    const h = await harness();
    const { p, sessionId } = await openSession(h);
    await grantRow(h);
    const hostId = h.host.hostId!;
    expect(h.host.disconnect(sessionId)).toBe(true);
    expect(await p.read()).toEqual({ type: 'screen-workroom.ended', reason: 'ended-at-mac' });
    expect(h.state.polling).toBe(false);
    expect(h.closed).toEqual([]);
    h.state.outcome = h.verdict({ devices: [] });
    expect(await supervisor(h).refresh()).toBe(false);
    expect(h.closed).toEqual([`screen:${sessionId}`, `device:${hostId}:screen:${h.device.fp}`]);
    expect(h.grants.list(hostId)).toEqual([]);
    expect(h.host.bound).toBeNull();
  });

  test('revoked while the listener was already stopped: the clean-up still runs under the last identity', async () => {
    const h = await harness();
    const { p, sessionId } = await openSession(h);
    await grantRow(h);
    const hostId = h.host.hostId!;
    h.host.disconnect(sessionId);
    await p.read();
    const listener = supervisor(h);
    h.state.outcome = h.verdict({ devices: [{ fp: h.device.fp, workroom: false, name: '내 iPhone' }] });
    expect(await listener.refresh()).toBe(false);
    expect(h.host.bound).toBeNull();
    expect(h.closed).toEqual([]);
    expect(h.grants.list(hostId)).toHaveLength(1);
    h.state.outcome = h.verdict({ devices: [] });
    expect(await listener.refresh()).toBe(false);
    expect(h.closed).toEqual([`screen:${sessionId}`, `device:${hostId}:screen:${h.device.fp}`]);
    expect(h.grants.list(hostId)).toEqual([]);
    expect(h.state.polling).toBe(false);
  });

  test('switched off: the session ends `not-enabled` and the grant row stays', async () => {
    const h = await harness();
    const { p } = await openSession(h);
    await h.grants.update({
      hostId: h.host.hostId!, controllerId: `screen:${h.device.fp}`, scope: { kind: 'targets', targetIds: ['t'] },
      grantedAt: new Date(h.clock.now).toISOString(), expiresAt: new Date(h.clock.now + 60_000).toISOString(), revision: 1, revokedAt: null,
    }, null);
    h.state.outcome = h.verdict({ devices: [{ fp: h.device.fp, workroom: false, name: '내 iPhone' }] });
    await h.host.apply(h.state.outcome);
    expect(await p.read()).toEqual({ type: 'screen-workroom.ended', reason: 'not-enabled' });
    expect(h.grants.list(h.host.hostId!)).toHaveLength(1);
    expect(h.closed).toEqual([]);
  });

  test('an epoch change ends the session `epoch-changed`; 끊기 on the Mac ends it `ended-at-mac`', async () => {
    const h = await harness();
    const first = await openSession(h);
    h.state.outcome = h.verdict({ epoch: 8 });
    await h.host.apply(h.state.outcome);
    expect(await first.p.read()).toEqual({ type: 'screen-workroom.ended', reason: 'epoch-changed' });
    h.state.outcome = h.verdict({ epoch: 8 });
    const second = await openSession(h);
    expect(h.host.disconnect(second.sessionId)).toBe(true);
    expect(await second.p.read()).toEqual({ type: 'screen-workroom.ended', reason: 'ended-at-mac' });
    expect(await second.p.socket.closedWith()).toBe(1008);
  });

  test('a rebind with Face ID continues the same session id on a new connection', async () => {
    const h = await harness();
    const first = await openSession(h);
    const second = await phone(h, '192.168.1.31') as Phone;
    await second.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await second.read();
    const rebound = await authorize(h, second, h.device, first.key, 'rebind', first.sessionId);
    expect(rebound).toMatchObject({ type: 'screen-workroom.authorized', mode: 'rebind', pairing: null, sessionId: first.sessionId });
    expect(await first.p.socket.closedWith()).toBe(1000);
    const third = await phone(h, '192.168.1.32') as Phone;
    await third.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await third.read();
    expect(await authorize(h, third, h.device, await controllerKey(), 'rebind', first.sessionId)).toEqual({ type: 'screen-workroom.refused', reason: 'session-unknown' });
  });
});

describe('the Screen mailbox notes (contract (f))', () => {
  const opened = (h: H, sessionId: string, openedAt: number, at: number): { sessionId: string; note: ScreenWorkroomNote } =>
    ({ sessionId, note: { kind: 'workroom-opened', deviceFp: h.device.fp, openedAt, at } });
  const closed = (h: H, sessionId: string, openedAt: number, at: number): { sessionId: string; note: ScreenWorkroomNote } =>
    ({ sessionId, note: { kind: 'workroom-closed', deviceFp: h.device.fp, openedAt, at } });

  test('announced when it opens, again ten minutes after the last note, on pause and back, and closed once when it ends', async () => {
    const h = await harness();
    const { sessionId } = await openSession(h);
    expect(h.notes).toEqual([opened(h, sessionId, start, start)]);
    // A verdict within ten minutes of the last note says nothing new.
    h.clock.now += 60_000;
    h.state.outcome = h.verdict();
    await h.host.apply(h.state.outcome);
    expect(h.notes).toHaveLength(1);
    // Ten minutes after the last note: announced again, still naming when the session opened.
    h.clock.now = start + SCREEN_WORKROOM_NOTE_REFRESH_MS;
    h.state.outcome = h.verdict();
    await h.host.apply(h.state.outcome);
    expect(h.notes).toEqual([opened(h, sessionId, start, start), opened(h, sessionId, start, h.clock.now)]);
    // Paused (Screen stopped running): announced; still paused: nothing; open again: announced.
    h.clock.now += 15_000;
    h.state.outcome = h.verdict({ screenRunning: false });
    await h.host.apply(h.state.outcome);
    expect(h.notes.at(-1)).toEqual(opened(h, sessionId, start, h.clock.now));
    h.clock.now += 15_000;
    h.state.outcome = h.verdict({ screenRunning: false });
    await h.host.apply(h.state.outcome);
    expect(h.notes).toHaveLength(3);
    h.clock.now += 15_000;
    h.state.outcome = h.verdict();
    await h.host.apply(h.state.outcome);
    expect(h.notes).toHaveLength(4);
    expect(h.notes.at(-1)).toEqual(opened(h, sessionId, start, h.clock.now));
    // Ended (an epoch change): closed exactly once.
    h.clock.now += 15_000;
    h.state.outcome = h.verdict({ epoch: 8 });
    await h.host.apply(h.state.outcome);
    expect(h.notes.at(-1)).toEqual(closed(h, sessionId, start, h.clock.now));
    await h.host.apply(h.state.outcome);
    expect(h.notes).toHaveLength(5);
    expect(h.notes.filter(event => event.note.kind === 'workroom-closed')).toHaveLength(1);
  });

  test('a resume and a rebind announce it again; the Mac ending it and the sidecar stopping each close it', async () => {
    const h = await harness();
    const first = await openSession(h);
    h.clock.now += 1_000;
    const same = await phone(h) as Phone;
    await same.send({ type: 'screen-workroom.resume', deviceFp: h.device.fp, sessionId: first.sessionId, resumeToken: first.authorized.resumeToken });
    expect((await same.read()).type).toBe('screen-workroom.resumed');
    expect(h.notes.at(-1)).toEqual(opened(h, first.sessionId, start, h.clock.now));
    h.clock.now += 1_000;
    const again = await phone(h, '10.0.0.7') as Phone;
    await again.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await again.read();
    expect(await authorize(h, again, h.device, first.key, 'rebind', first.sessionId)).toMatchObject({ mode: 'rebind' });
    expect(h.notes.at(-1)).toEqual(opened(h, first.sessionId, start, h.clock.now));
    expect(h.notes).toHaveLength(3);
    h.clock.now += 1_000;
    expect(h.host.disconnect(first.sessionId)).toBe(true);
    expect(h.notes.at(-1)).toEqual(closed(h, first.sessionId, start, h.clock.now));
    h.clock.now += 1_000;
    const secondAt = h.clock.now;
    const second = await openSession(h);
    expect(h.notes.at(-1)).toEqual(opened(h, second.sessionId, secondAt, secondAt));
    // The sidecar stops (1012): its sessions are gone with the host key, so each is closed, not left for Screen to count.
    h.clock.now += 1_000;
    await h.host.unbind();
    expect(h.notes.at(-1)).toEqual(closed(h, second.sessionId, secondAt, h.clock.now));
    expect(h.notes.filter(event => event.note.kind === 'workroom-closed').map(event => event.sessionId)).toEqual([first.sessionId, second.sessionId]);
    // Nothing in a note names the connection: no session id, address or key.
    expect(h.notes.every(event => Object.keys(event.note).sort().join() === 'at,deviceFp,kind,openedAt')).toBe(true);
  });
});

describe('the agent wakes on the phone\'s own activity', () => {
  test('a claim alone approves the session: no wait for the agent\'s next poll', async () => {
    const h = await harness();
    const p = await phone(h) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await p.read();
    const key = await controllerKey();
    const authorized = await authorize(h, p, h.device, key);
    await p.send({
      type: 'screen-workroom.rpc', id: 1, method: 'claim',
      params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: key },
    });
    const claim = await p.read();
    expect(claim.ok).toBe(true);
    // The harness agent never polls on its own (`autoPoll:false`): only the relay's activity can have woken it.
    await until(() => h.host.binding(`screen:${claim.result.sessionId}`) !== null, 'the claim to be approved');
  });
});

describe('the Mac sees a session continued, not only opened', () => {
  test('a rebind (re-authenticated) is shown; a resume is shown only from another network than the last connection', async () => {
    const h = await harness();
    const first = await openSession(h);
    expect(h.continued).toEqual([]);
    // Same network (the phone's default source in this harness): a routine reconnect, no banner.
    const same = await phone(h) as Phone;
    await same.send({ type: 'screen-workroom.resume', deviceFp: h.device.fp, sessionId: first.sessionId, resumeToken: first.authorized.resumeToken });
    const resumed = await same.read();
    expect(resumed.type).toBe('screen-workroom.resumed');
    expect(h.continued).toEqual([]);
    // Another network: shown.
    const elsewhere = await phone(h, '10.0.0.7') as Phone;
    await elsewhere.send({ type: 'screen-workroom.resume', deviceFp: h.device.fp, sessionId: first.sessionId, resumeToken: resumed.resumeToken });
    expect((await elsewhere.read()).type).toBe('screen-workroom.resumed');
    expect(h.continued).toEqual([{ sessionId: first.sessionId, deviceFp: h.device.fp, name: '내 iPhone', at: h.clock.now, mode: 'resume-elsewhere' } as never]);
    // Re-authenticated (Face ID on the phone), even from the same network: shown.
    const again = await phone(h, '10.0.0.7') as Phone;
    await again.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await again.read();
    expect(await authorize(h, again, h.device, first.key, 'rebind', first.sessionId)).toMatchObject({ mode: 'rebind' });
    expect(h.continued.map(event => event.mode)).toEqual(['resume-elsewhere', 'rebind']);
    // The source is never part of what is reported.
    expect(JSON.stringify(h.continued)).not.toContain('10.0.0.7');
  });
});

describe('the verdict an execution is decided on', () => {
  test('`freshen` reads the oracle (its cache is at most 5 s), so the synchronous gates decide on that read', async () => {
    const h = await harness();
    const { sessionId } = await openSession(h);
    let reads = 0;
    const read = h.oracle.outcome;
    h.oracle.outcome = async (options?: { fresh?: boolean }) => { reads += 1; return read(options); };
    // Screen paused the Workroom after the last poll: the next execution's own read sees it.
    h.state.outcome = h.verdict({ power: 'off' });
    await h.host.freshen();
    expect(reads).toBe(1);
    expect(h.host.gate(`screen:${sessionId}`)).toBe('paused');
    // A failed read never throws into the request; the gate then decides on what it has.
    h.oracle.outcome = async () => { throw new Error('cli'); };
    await h.host.freshen();
  });
});

describe('a Screen identity change', () => {
  test('the statement signed by another identity re-binds now, from a fresh verdict, not at the next supervisor round', async () => {
    const h = await harness();
    const listener = supervisor(h);
    expect(await listener.refresh()).toBe(false);
    expect(h.host.bound?.macFp).toBe(h.mac.fp);
    // Screen was reinstalled: a new identity signs, and the verdict names it.
    h.state.outcome = h.verdict({ macFp: h.other.fp });
    h.state.statement = { kind: 'signed', macFp: h.other.fp, sig: 'x'.repeat(86) };
    const fresh = h.state.freshReads;
    const socket = new FakeSocket();
    const connection = h.host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' })!;
    const ephemeral = await generateScreenWorkroomEphemeral();
    connection.receive(JSON.stringify({ type: 'screen-workroom.hello', v: 1, screenFp: h.mac.fp, clientEph: encode(ephemeral.publicKey), nonce: encode(new Uint8Array(32).fill(3)) }));
    expect(JSON.parse(await socket.nextText())).toEqual({ type: 'screen-workroom.unavailable', v: 1, reason: 'busy' });
    await until(() => h.host.bound?.macFp === h.other.fp, 'the re-bind to the new identity');
    expect(h.state.freshReads).toBeGreaterThan(fresh);
  });
});

describe('the default scope (owner decisions 2 and 3)', () => {
  test('a new session writes the device\'s default grant before `authorized`; a rebind does not write it again', async () => {
    const defaults: Array<{ hostId: string; deviceFp: string }> = [];
    const h = await harness({
      // Slower than the answer would be: `authorized` must still wait for it (the phone's first listing reads the row).
      ensureDefaultGrant: async event => { await new Promise(resolve => setTimeout(resolve, 20)); defaults.push(event); },
    });
    const first = await openSession(h);
    expect(first.authorized.type).toBe('screen-workroom.authorized');
    expect(defaults).toEqual([{ hostId: h.host.hostId!, deviceFp: h.device.fp }]);
    const second = await phone(h, '192.168.1.31') as Phone;
    await second.send({ type: 'screen-workroom.precheck', deviceFp: h.device.fp });
    await second.read();
    expect(await authorize(h, second, h.device, first.key, 'rebind', first.sessionId)).toMatchObject({ mode: 'rebind' });
    expect(defaults).toHaveLength(1);
  });

  test('a default that cannot be written does not stop the session; a switched-off device never gets one', async () => {
    const h = await harness({ ensureDefaultGrant: async () => { throw new Error('store unreadable'); } });
    const { authorized } = await openSession(h);
    expect(authorized).toMatchObject({ type: 'screen-workroom.authorized', mode: 'new' });
    const calls: string[] = [];
    const off = await harness({ ensureDefaultGrant: async event => { calls.push(event.deviceFp); } });
    const p = await phone(off) as Phone;
    await p.send({ type: 'screen-workroom.precheck', deviceFp: off.device.fp });
    expect(await p.read()).toMatchObject({ ok: true });
    // Switched off in Screen while Face ID was up: the fresh read at authorize refuses, and nothing is written.
    off.state.outcome = off.verdict({ devices: [{ fp: off.device.fp, workroom: false, name: '내 iPhone' }] });
    expect(await authorize(off, p, off.device, await controllerKey())).toMatchObject({ type: 'screen-workroom.refused' });
    expect(calls).toEqual([]);
  });
});

describe('helpers', () => {
  test('read-only requests and the gateway guard', () => {
    expect(screenWorkroomReadOnlyRequest({ operation: 'list' })).toBe(true);
    expect(screenWorkroomReadOnlyRequest({ operation: 'read', sessionId: 's' })).toBe(true);
    expect(screenWorkroomReadOnlyRequest({ operation: 'input', sessionId: 's', data: 'x' })).toBe(false);
    expect(screenWorkroomReadOnlyRequest({ operation: 'start' })).toBe(false);
    expect(screenWorkroomReadOnlyRequest({ operation: 'resize' })).toBe(false);
    expect(screenWorkroomReadOnlyRequest({ operation: 'accounts', accountAction: 'list' })).toBe(true);
    expect(screenWorkroomReadOnlyRequest({ operation: 'accounts', accountAction: 'select' })).toBe(false);
    expect(screenWorkroomReadOnlyRequest({ operation: 'workspace', workspace: { action: 'files.read' } })).toBe(true);
    expect(screenWorkroomReadOnlyRequest({ operation: 'workspace', workspace: { action: 'tester.run' } })).toBe(false);
    expect(screenWorkroomReadOnlyRequest({ operation: 'workspace', workspace: { action: 'new.thing' } })).toBe(false);
    let allowed = true;
    const calls: unknown[] = [];
    const gateway = guardScreenWorkroomGateway({ run: (value: number) => { calls.push(value); return value * 2; }, name: 'x' }, () => { if (!allowed) throw new Error('paused'); });
    expect(gateway.run(2)).toBe(4);
    expect(gateway.name).toBe('x');
    allowed = false;
    expect(() => gateway.run(3)).toThrow('paused');
    expect(calls).toEqual([2]);
    class Counter { #n = 1; bump() { return ++this.#n; } }
    const counter = guardScreenWorkroomGateway(new Counter(), () => { if (!allowed) throw new Error('paused'); });
    expect(() => counter.bump()).toThrow('paused');
    allowed = true;
    expect(counter.bump()).toBe(2);
    allowed = false;
    const fn = guardScreenWorkroomGateway((value: number) => value + 1, () => { if (!allowed) throw new Error('paused'); });
    expect(() => fn(1)).toThrow('paused');
  });

  // Contract (f): the layout AgentsToZ Screen's `ScreenWorkroomNote.decode` reads; the old `{deviceFp, at}` one is dropped there.
  test('the Screen mailbox holds exactly the contract (f) note, one unread per session, oldest out beyond the cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'screen-mailbox-'));
    dirs.push(dir);
    const outbox = join(dir, 'workroom-push', 'push-outbox');
    let n = 0;
    const owned: string[] = [];
    const mailbox = new ScreenWorkroomNoteMailbox(outbox, {
      write: (directory: string, name: string, text: string) => { writeFileSync(join(directory, name), text); },
      ownedDirectory: path => { owned.push(path); },
      random: () => (n++).toString(16).padStart(8, '0'),
    });
    const fp = 'fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a';
    const note = (kind: ScreenWorkroomNote['kind'], at: number, openedAt = start): ScreenWorkroomNote => ({ kind, deviceFp: fp, openedAt, at });
    const names = () => readdirSync(outbox).sort();
    mailbox.write('s1', note('workroom-opened', start));
    expect(names()).toEqual([`${start}-workroom-opened-00000000.json`]);
    const text = readFileSync(join(outbox, names()[0]!), 'utf8');
    expect(text).toBe(`{"version":1,"kind":"workroom-opened","deviceFp":"${fp}","openedAt":${start},"at":${start}}`);
    expect(parseScreenWorkroomNote(text)).toEqual(note('workroom-opened', start));
    expect(owned).toEqual([join(outbox, '..'), outbox]);
    // The same session's next note replaces its unread one; another session's note stays.
    mailbox.write('s2', note('workroom-opened', start + 1, start + 1));
    mailbox.write('s1', note('workroom-opened', start + 2));
    expect(names()).toEqual([`${start + 1}-workroom-opened-00000001.json`, `${start + 2}-workroom-opened-00000002.json`]);
    // Screen already took the unread one: the next note is written all the same.
    unlinkSync(join(outbox, `${start + 2}-workroom-opened-00000002.json`));
    mailbox.write('s1', note('workroom-closed', start + 3));
    expect(names()).toEqual([`${start + 1}-workroom-opened-00000001.json`, `${start + 3}-workroom-closed-00000003.json`]);
    expect(readFileSync(join(outbox, `${start + 3}-workroom-closed-00000003.json`), 'utf8'))
      .toBe(`{"version":1,"kind":"workroom-closed","deviceFp":"${fp}","openedAt":${start},"at":${start + 3}}`);
    // A closed session is forgotten: a later note under the same key never takes its closing note away.
    mailbox.write('s1', note('workroom-opened', start + 4, start + 4));
    expect(names()).toContain(`${start + 3}-workroom-closed-00000003.json`);
    // Never more than the cap of unread notes: the oldest go first.
    for (let i = 0; i < SCREEN_WORKROOM_NOTE_OUTBOX_LIMIT; i++) mailbox.write(`x${i}`, note('workroom-opened', start + 100 + i, start + 100 + i));
    expect(names()).toHaveLength(SCREEN_WORKROOM_NOTE_OUTBOX_LIMIT);
    expect(names()[0]).toBe(`${start + 100}-workroom-opened-${(5).toString(16).padStart(8, '0')}.json`);
    // A malformed note is refused before anything is written (Screen would drop it).
    const before = names();
    expect(() => mailbox.write('bad', { ...note('workroom-opened', start), deviceFp: 'ABC' })).toThrow();
    expect(() => mailbox.write('bad', note('workroom-opened', start - 1))).toThrow();
    expect(names()).toEqual(before);
  });

  test('Bonjour: dns-sd under a shell that ends with stdin; a stale pidfile is cleared only for dns-sd', () => {
    const fp = '256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0';
    const argv = screenWorkroomBonjourCommand({ macFp: fp, port: 52100, addresses: ['192.168.1.20'], pidfile: '/tmp/x.pid' });
    expect(argv.slice(0, 2)).toEqual(['/bin/sh', '-c']);
    expect(argv[2]).toContain('cat >/dev/null; kill "$child"');
    expect(argv.slice(3)).toEqual(['screen-workroom-bonjour', '/tmp/x.pid', 'az-wr-256b1be32745', '_atzworkroom._tcp', 'local.', '52100', 'v=1', 'a=192.168.1.20', 'p=52100']);
    expect(() => screenWorkroomBonjourCommand({ macFp: fp, port: 52100, addresses: ['8.8.8.8'], pidfile: '/tmp/x.pid' })).toThrow();
    const dir = mkdtempSync(join(tmpdir(), 'screen-bonjour-'));
    dirs.push(dir);
    const pidfile = join(dir, 'bonjour.pid');
    const killed: number[] = [];
    const spawned: string[][] = [];
    let ended = 0;
    const bonjour = new ScreenWorkroomBonjour(pidfile, {
      isDnsSd: pid => pid === 4242, kill: pid => { killed.push(pid); },
      spawn: command => { spawned.push(command); return { pid: 1, kill: () => true, stdin: { end: () => { ended++; } } } as never; },
    });
    writeFileSync(pidfile, '4243\n');
    bonjour.clearStale();
    writeFileSync(pidfile, '4242\n');
    bonjour.advertise({ macFp: fp, port: 52100, addresses: ['192.168.1.20'] });
    expect(killed).toEqual([4242]);
    expect(spawned).toHaveLength(1);
    bonjour.advertise({ macFp: fp, port: 52100, addresses: ['192.168.1.20'] });
    expect(spawned).toHaveLength(1);
    bonjour.stop();
    expect(ended).toBe(1);
  });
});
