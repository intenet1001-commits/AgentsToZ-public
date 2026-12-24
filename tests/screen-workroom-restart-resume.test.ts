/**
 * Restart-kept Screen-registered Workroom sessions (owner decision 2026-12-17): a phone that opened the Workroom with Face ID
 * resumes it WITHOUT Face ID after the AgentsToZ sidecar restarts (app update), while the session's own limits hold — and
 * every row of the 멈춤/끝 table still ends it (absolute, idle, workroom:false, epoch, another Screen identity, an old token).
 * Two hosts over one store stand for the process before and after the restart; the real relay and the real screen agent.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteControlInternetAgent } from '../src/remoteControlInternetAgent';
import { decodeRemoteControlRelayBase64Url, encodeRemoteControlRelayBase64Url } from '../src/remoteControlRelayContract';
import { exportRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from '../src/remoteControlRelayCrypto';
import type { ScreenWorkroomOracleOutcome, ScreenWorkroomVerdict } from '../src/screenWorkroomDirectContracts';
import {
  deriveScreenWorkroomChannelKeys,
  generateScreenWorkroomEphemeral,
  parseScreenWorkroomChallenge,
  screenDeviceFingerprint,
  screenWorkroomAuthorityBytes,
  screenWorkroomHostStatementBytes,
  verifyScreenWorkroomChallenge,
  ScreenWorkroomDirectChannel,
  SCREEN_WORKROOM_DIRECT_CLOSE,
} from '../src/screenWorkroomDirectProtocol';
import { ScreenWorkroomGrantStore } from '../src/screenWorkroomGrantStore';
import { ScreenWorkroomHost } from '../src/screenWorkroomListener';
import type { ScreenWorkroomHostStatementResult } from '../src/screenWorkroomOracle';
import {
  parseScreenWorkroomResumeFile,
  screenWorkroomResumeFileIo,
  ScreenWorkroomResumeStore,
  SCREEN_WORKROOM_RESUME_FILENAME,
  type ScreenWorkroomResumeIo,
} from '../src/screenWorkroomResumeStore';

const ORIGIN = 'ws://192.168.1.20:52100';
const start = Date.parse('2099-08-30T12:00:00.000Z');
const encode = encodeRemoteControlRelayBase64Url;
const utf8 = (text: string) => new TextEncoder().encode(text);
const MINUTE = 60_000;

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

/** The disk under test: a real private file in a temporary app data folder, with switches to fail a write. */
function disk() {
  const dir = mkdtempSync(join(tmpdir(), 'screen-resume-'));
  dirs.push(dir);
  const real = screenWorkroomResumeFileIo(dir);
  const io = {
    failWrites: false as boolean,
    writes: 0,
    read: () => real.read(),
    write: (text: string) => { io.writes += 1; if (io.failWrites) throw new Error('disk full'); real.write(text); },
    remove: () => real.remove(),
  } satisfies ScreenWorkroomResumeIo & { failWrites: boolean; writes: number };
  const path = join(dir, SCREEN_WORKROOM_RESUME_FILENAME);
  const text = () => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
  return { dir, io, path, text };
}
type Disk = ReturnType<typeof disk>;

/** The world outside one sidecar process: Screen's keys and verdict, the clock, the grants folder, the store's disk. */
async function world() {
  const mac = await p256();
  const device = await p256();
  const clock = { now: start };
  const d = disk();
  const devices: ScreenWorkroomVerdict['devices'] = [{ fp: device.fp, workroom: true, name: '내 iPhone' }];
  const verdict = (patch: Partial<ScreenWorkroomVerdict> = {}): ScreenWorkroomOracleOutcome => ({
    kind: 'verdict', at: clock.now,
    verdict: { v: 1, macFp: mac.fp, epoch: 7, screenRunning: true, power: 'on', pushReady: true, held: false, canControl: true, devices, ...patch },
  });
  return { mac, device, clock, disk: d, verdict, state: { outcome: verdict() } };
}
type World = Awaited<ReturnType<typeof world>>;

/** One sidecar process: its own host, relay and agent; the store reads and writes the shared disk. */
async function proc(w: World, options: { signer?: Key; storeIo?: ScreenWorkroomResumeIo; withoutStore?: boolean } = {}) {
  const signer = options.signer ?? w.mac;
  const notes: Array<{ sessionId: string; kind: string }> = [];
  const continued: Array<{ sessionId: string; mode: string }> = [];
  const agents: RemoteControlInternetAgent[] = [];
  let polling = false;
  const oracle = {
    outcome: async () => w.state.outcome,
    peek: () => w.state.outcome,
    hostStatement: async (fields: Parameters<typeof screenWorkroomHostStatementBytes>[0]): Promise<ScreenWorkroomHostStatementResult> =>
      ({ kind: 'signed', macFp: signer.fp, sig: await sign(signer, await screenWorkroomHostStatementBytes(fields)) }),
    subscribe: () => () => {},
    setPolling: (active: boolean) => { polling = active; },
  };
  const store = options.withoutStore ? undefined : new ScreenWorkroomResumeStore(options.storeIo ?? w.disk.io);
  const host = new ScreenWorkroomHost({
    oracle, grants: new ScreenWorkroomGrantStore(w.disk.dir, { now: () => w.clock.now }), now: () => w.clock.now,
    createAgent: (relay, hostId, screenRecord) => {
      const agent = new RemoteControlInternetAgent({
        gateway: { listRegisteredProjects: () => [], executeRegisteredProjectAction: async () => {} },
        transport: relay, controllerOrigin: 'https://controller.example.test', hostName: '아젠투지 1호', now: () => w.clock.now,
        autoPoll: false, hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false,
        terminalGateway: async () => ({ sessions: [] }) as never,
        ...(screenRecord ? { screenRecord } : {}),
      } as never);
      agents.push(agent);
      return agent;
    },
    closeStartedBy: () => {},
    sessionOpened: () => {},
    sessionContinued: event => { continued.push({ sessionId: event.sessionId, mode: event.mode }); },
    note: event => { notes.push({ sessionId: event.sessionId, kind: event.note.kind }); },
    setTimer: () => ({}) as never,
    clearTimer: () => {},
    ...(store ? { resume: store } : {}),
  });
  await host.bind(signer.fp, w.state.outcome);
  return { host, store, notes, continued, agents, polling: () => polling, signer };
}
type Proc = Awaited<ReturnType<typeof proc>>;

/** A phone up to the sealed channel; it checks the challenge with the Mac key it registered (always Screen's real one). */
async function phone(w: World, p: Proc, source = '192.168.1.30') {
  const socket = new FakeSocket();
  const connection = p.host.connect(socket, { origin: ORIGIN, source })!;
  const ephemeral = await generateScreenWorkroomEphemeral();
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const hello = { type: 'screen-workroom.hello' as const, v: 1 as const, screenFp: w.mac.fp, clientEph: encode(ephemeral.publicKey), nonce: encode(nonce) };
  connection.receive(JSON.stringify(hello));
  const challenge = parseScreenWorkroomChallenge(JSON.parse(await socket.nextText()));
  const { transcriptHash } = await verifyScreenWorkroomChallenge({ hello, challenge, macPublicKey: w.mac.x963, dialedOrigin: ORIGIN, now: w.clock.now });
  const keys = await deriveScreenWorkroomChannelKeys({ privateKey: ephemeral.privateKey, peerPublicKey: decodeRemoteControlRelayBase64Url(challenge.hostEph), nonce, transcriptHash });
  const channel = await ScreenWorkroomDirectChannel.create('phone', keys);
  const send = async (message: unknown) => { connection.receive(await channel.seal(utf8(JSON.stringify(message)))); };
  const read = async () => JSON.parse(new TextDecoder().decode(await channel.open(await socket.nextFrame())));
  return { socket, challenge, transcriptHash, send, read };
}
type Phone = Awaited<ReturnType<typeof phone>>;

/** Face ID once: precheck → authorize{new} (the device key's signature) → claim. */
async function faceIdSession(w: World, p: Proc) {
  const ph = await phone(w, p);
  await ph.send({ type: 'screen-workroom.precheck', deviceFp: w.device.fp });
  expect((await ph.read()).ok).toBe(true);
  const controllerKey = await exportRemoteControlRelayPublicKey((await generateRemoteControlRelayKeyPair()).publicKey);
  const signed = await screenWorkroomAuthorityBytes({
    screenFp: w.mac.fp, transcriptHash: ph.transcriptHash, hostId: ph.challenge.hostId, hostKey: ph.challenge.hostKey, controllerKey, mode: 'new', sessionId: null,
  });
  await ph.send({ type: 'screen-workroom.authorize', deviceKey: w.device.b64, controllerKey, mode: 'new', sessionId: null, sig: await sign(w.device, signed) });
  const authorized = await ph.read();
  expect(authorized.type).toBe('screen-workroom.authorized');
  await ph.send({
    type: 'screen-workroom.rpc', id: 1, method: 'claim',
    params: { pairingId: authorized.pairing.pairingId, pairingSecret: authorized.pairing.pairingSecret, controllerName: '내 iPhone', controllerPublicKey: controllerKey },
  });
  const claim = await ph.read();
  expect(claim.ok).toBe(true);
  await p.agents.at(-1)!.pollNow();
  return { ph, sessionId: claim.result.sessionId as string, hostId: claim.result.hostId as string, token: authorized.resumeToken as string, hostKey: ph.challenge.hostKey };
}

/** The phone's resume with the token it holds in memory: no device-key signature, so no Face ID. */
async function resume(w: World, p: Proc, sessionId: string, token: string, source = '192.168.1.30') {
  const ph = await phone(w, p, source);
  await ph.send({ type: 'screen-workroom.resume', deviceFp: w.device.fp, sessionId, resumeToken: token });
  return { ph, answer: await ph.read() };
}

/** Face ID, then the sidecar restarts (the listener's stop: `unbind()` = restart), then the new process starts. */
async function restarted(w: World, between?: () => void | Promise<void>) {
  const before = await proc(w);
  const opened = await faceIdSession(w, before);
  await before.host.unbind();
  const closeCode = await opened.ph.socket.closedWith();
  await between?.();
  w.state.outcome = { ...w.state.outcome, at: w.clock.now } as ScreenWorkroomOracleOutcome;
  const after = await proc(w);
  return { before, after, opened, closeCode };
}

describe('a sidecar restart keeps the session (no Face ID)', () => {
  test('within its limits the phone resumes on the restarted Mac with its in-memory token, and the session works', async () => {
    const w = await world();
    const { before, after, opened, closeCode } = await restarted(w, () => { w.clock.now += 5 * MINUTE; });
    // The phone hears 「kept」 (4012), not 「restart — gone」 (1012); Screen hears no `ended` for it.
    expect(closeCode).toBe(SCREEN_WORKROOM_DIRECT_CLOSE.restartKept);
    expect(before.notes.filter(note => note.kind === 'workroom-closed')).toEqual([]);
    // Same host id and host key: the portal's end-to-end session keys stay valid.
    expect(after.host.hostId).toBe(opened.hostId);
    expect(after.host.sessions().map(session => session.sessionId)).toEqual([opened.sessionId]);
    const { ph, answer } = await resume(w, after, opened.sessionId, opened.token);
    expect(answer).toMatchObject({ type: 'screen-workroom.resumed', sessionId: opened.sessionId, policy: { readOnly: false } });
    expect(ph.challenge.hostKey).toBe(opened.hostKey);
    expect(answer.resumeToken).not.toBe(opened.token);
    // The first resume after a restart stays quiet (its last address was never stored).
    expect(after.continued).toEqual([]);
    await ph.send({ type: 'screen-workroom.rpc', id: 2, method: 'status', params: { hostId: opened.hostId, sessionId: opened.sessionId } });
    expect((await ph.read()).ok).toBe(true);
    expect(after.host.gate(`screen:${opened.sessionId}`)).toBe('open');
    expect(after.polling()).toBe(true);
    // The restored agent still knows the session as approved under screen:<deviceFp>.
    await after.agents.at(-1)!.pollNow();
    expect(after.agents.at(-1)!.status().sessions.map(session => [session.sessionId, session.approvalState])).toEqual([[opened.sessionId, 'approved']]);
  });

  test('the Mac never stores a resume token, only its SHA-256; the file is private and names this Screen identity', async () => {
    const w = await world();
    const { after, opened } = await restarted(w);
    // Polling the restored session announces that it is ready, which writes the first sequence reservation.
    await after.agents.at(-1)!.pollNow();
    const text = w.disk.text()!;
    const tokenBytes = decodeRemoteControlRelayBase64Url(opened.token);
    expect(text).not.toContain(opened.token);
    expect(text).not.toContain(Buffer.from(tokenBytes).toString('hex'));
    const file = parseScreenWorkroomResumeFile(text)!;
    expect(file.macFp).toBe(w.mac.fp);
    expect(file.hostId).toBe(opened.hostId);
    const verifier = new Uint8Array(new Bun.CryptoHasher('sha256').update(tokenBytes).digest());
    expect(file.relay.sessions.map(row => row.resumeVerifier)).toEqual([encode(verifier)]);
    expect(statSync(w.disk.path).mode & 0o777).toBe(0o600);
    // Relay sequence numbers are written ahead in blocks: a restored relay starts past every number this one may use.
    expect(file.relay.relaySequence).toBeGreaterThanOrEqual(1024);
  });

  test('a second restart keeps it again; each resume rotates the token and writes the new verifier first', async () => {
    const w = await world();
    const { after, opened } = await restarted(w);
    const first = await resume(w, after, opened.sessionId, opened.token);
    expect(first.answer.type).toBe('screen-workroom.resumed');
    await after.host.unbind();
    expect(await first.ph.socket.closedWith()).toBe(SCREEN_WORKROOM_DIRECT_CLOSE.restartKept);
    const third = await proc(w);
    // The token from before the first resume is spent; the rotated one works.
    expect((await resume(w, third, opened.sessionId, opened.token)).answer).toEqual({ type: 'screen-workroom.refused', reason: 'session-unknown' });
    const again = await resume(w, third, opened.sessionId, first.answer.resumeToken);
    expect(again.answer.type).toBe('screen-workroom.resumed');
  });
});

describe('every 끝 row still ends it (→ Face ID)', () => {
  const refused = { type: 'screen-workroom.refused', reason: 'session-unknown' };

  test('past the absolute twelve hours', async () => {
    const w = await world();
    const { after, opened } = await restarted(w, () => {
      // Kept busy (inside the idle limit) right up to the absolute limit, then over it while the Mac restarts.
      w.clock.now += 12 * 60 * MINUTE + MINUTE;
    });
    expect((await resume(w, after, opened.sessionId, opened.token)).answer).toEqual(refused);
    expect(after.host.sessions()).toEqual([]);
    expect(w.disk.text()).toBeNull();
  });

  test('idle sixty minutes (the restart does not reset the idle clock)', async () => {
    const w = await world();
    const { after, opened } = await restarted(w, () => { w.clock.now += 61 * MINUTE; });
    expect((await resume(w, after, opened.sessionId, opened.token)).answer).toEqual(refused);
    expect(after.host.sessions()).toEqual([]);
  });

  test('the owner switched the device off (workroom:false) while the Mac restarted', async () => {
    const w = await world();
    const { after, opened } = await restarted(w, () => {
      w.state.outcome = w.verdict({ devices: [{ fp: w.device.fp, workroom: false, name: '내 iPhone' }] });
    });
    expect(after.host.sessions()).toEqual([]);
    const { answer } = await resume(w, after, opened.sessionId, opened.token);
    expect(answer.type).toBe('screen-workroom.refused');
    expect(w.disk.text()).toBeNull();
  });

  test('the device was deregistered from Screen', async () => {
    const w = await world();
    const { after, opened } = await restarted(w, () => { w.state.outcome = w.verdict({ devices: [] }); });
    expect(after.host.sessions()).toEqual([]);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer.type).toBe('screen-workroom.refused');
  });

  test('Screen\'s epoch changed', async () => {
    const w = await world();
    const { after, opened } = await restarted(w, () => { w.state.outcome = w.verdict({ epoch: 8 }); });
    expect(after.host.sessions()).toEqual([]);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer.type).toBe('screen-workroom.refused');
  });

  test('a replayed (already used) resume token', async () => {
    const w = await world();
    const { after, opened } = await restarted(w);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer.type).toBe('screen-workroom.resumed');
    expect((await resume(w, after, opened.sessionId, opened.token, '192.168.1.31')).answer).toEqual(refused);
  });

  test('a token for another session, or a forged one, is refused', async () => {
    const w = await world();
    const { after, opened } = await restarted(w);
    expect((await resume(w, after, opened.sessionId, encode(new Uint8Array(32).fill(9)))).answer).toEqual(refused);
    // A refused resume does not spend the real token.
    expect((await resume(w, after, opened.sessionId, opened.token)).answer.type).toBe('screen-workroom.resumed');
  });

  test('another Screen identity (a different Mac key, so a different hostId): nothing comes back and the file is removed', async () => {
    const w = await world();
    const before = await proc(w);
    const opened = await faceIdSession(w, before);
    await before.host.unbind();
    expect(w.disk.text()).not.toBeNull();
    const replaced = await p256();
    const after = await proc(w, { signer: replaced });
    expect(after.host.hostId).not.toBe(opened.hostId);
    expect(after.host.sessions()).toEqual([]);
    expect(w.disk.text()).toBeNull();
  });

  test('a stored file naming another hostId is refused as a whole', async () => {
    const w = await world();
    const before = await proc(w);
    const opened = await faceIdSession(w, before);
    await before.host.unbind();
    const file = JSON.parse(w.disk.text()!);
    file.hostId = '00000000-0000-4000-8000-000000000000';
    w.disk.io.write(JSON.stringify(file));
    const after = await proc(w);
    expect(after.host.sessions()).toEqual([]);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer).toEqual(refused);
    expect(w.disk.text()).toBeNull();
  });

  test('the Mac ended the session before the restart: the file goes with it', async () => {
    const w = await world();
    const before = await proc(w);
    const opened = await faceIdSession(w, before);
    expect(before.host.disconnect(opened.sessionId)).toBe(true);
    expect(w.disk.text()).toBeNull();
    await before.host.unbind();
    const after = await proc(w);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer).toEqual(refused);
  });
});

describe('fails closed to today\'s behavior (1012, Face ID)', () => {
  test('a write that fails: the file is removed, the restart closes with 1012 and nothing comes back', async () => {
    const w = await world();
    const before = await proc(w);
    w.disk.io.failWrites = true;
    const opened = await faceIdSession(w, before);
    expect(before.store!.state).toBe('broken');
    await before.host.unbind();
    expect(await opened.ph.socket.closedWith()).toBe(SCREEN_WORKROOM_DIRECT_CLOSE.restart);
    expect(before.notes.some(note => note.sessionId === opened.sessionId && note.kind === 'workroom-closed')).toBe(true);
    w.disk.io.failWrites = false;
    const after = await proc(w);
    expect((await resume(w, after, opened.sessionId, opened.token)).answer.type).toBe('screen-workroom.refused');
  });

  test('an unreadable or malformed file is removed and the Mac starts new', async () => {
    const w = await world();
    const before = await proc(w);
    const opened = await faceIdSession(w, before);
    await before.host.unbind();
    w.disk.io.write('{"v":1,');
    const after = await proc(w);
    expect(after.host.sessions()).toEqual([]);
    expect(w.disk.text()).toBeNull();
    const { ph, answer } = await resume(w, after, opened.sessionId, opened.token);
    expect(answer.type).toBe('screen-workroom.refused');
    expect(ph.challenge.hostKey).not.toBe(opened.hostKey);
  });

  test('without the store a restart is exactly today\'s: 1012, an `ended` note, nothing written', async () => {
    const w = await world();
    const before = await proc(w, { withoutStore: true });
    const opened = await faceIdSession(w, before);
    expect(w.disk.text()).toBeNull();
    await before.host.unbind();
    expect(await opened.ph.socket.closedWith()).toBe(SCREEN_WORKROOM_DIRECT_CLOSE.restart);
    expect(before.notes.some(note => note.kind === 'workroom-closed')).toBe(true);
  });

  test('another Screen identity while running ends every session with 1008 and removes the file', async () => {
    const w = await world();
    const before = await proc(w);
    const opened = await faceIdSession(w, before);
    const replaced = await p256();
    await before.host.bind(replaced.fp);
    expect(await opened.ph.socket.closedWith()).toBe(SCREEN_WORKROOM_DIRECT_CLOSE.ended);
    expect(w.disk.text()).toBeNull();
  });
});
