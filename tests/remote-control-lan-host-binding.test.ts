/**
 * LAN pairing bound to the Mac's identity, run end to end without a browser and without a listener
 * (docs/claude/remote-lan.md, 「LAN 페어링을 주소가 아니라 Mac의 신원에 묶는다」).
 *
 * Both ends are the shipped code. The Mac is the real RemoteControlLanServer driven through the handlers it gives
 * Bun.serve (pattern of remote-control-lan-resource.test.ts). The phone is the page's own connect/reconnect code,
 * lifted verbatim out of the bundle (pattern of remote-control-mobile-offline-reconnect.test.ts) and given a fake
 * WebSocket, fake web storage and inert stand-ins for the parts of the page that draw.
 *
 * "Whoever answers at the address" is a variable here, because that is the defect: the phone's origin is
 * http://<private ip>:<port>, and a device that takes that address answers in the Mac's place.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REMOTE_CONTROL_PROTOCOL_VERSION, parseRemoteControlClientJson, remoteControlPublicError } from '../src/remoteControlCore';
import {
  LAN_BINDING_CLIENT_TYPES,
  LAN_BINDING_HOST_TYPES,
  LAN_BINDING_NOTICES,
  LAN_BINDING_REVOKED_REASON,
  LAN_BINDING_STORAGE_PREFIX,
  lanBindingKit,
} from '../src/remoteControlLanBinding';
import {
  createRemoteControlLanEphemeralKey,
  loadOrCreateRemoteControlLanHostIdentity,
  type RemoteControlLanHostIdentity,
} from '../src/remoteControlLanHostIdentity';
import { RemoteControlLanServer, type RemoteControlLanRestore, type RemoteControlLanSecurityEvent } from '../src/remoteControlLanServer';
import { readRemoteControlLanRecord, remoteControlLanRecordPath, writeRemoteControlLanRecord } from '../src/remoteControlLanVault';
import { REMOTE_CONTROL_MOBILE_JS } from '../src/remoteControlMobilePage';

type Frame = Record<string, any>;

const ADDRESS = '10.99.99.99';
const PORT = 41001;
const HOST = `${ADDRESS}:${PORT}`;
const VERSION = REMOTE_CONTROL_PROTOCOL_VERSION;
const BINDING_KEY = LAN_BINDING_STORAGE_PREFIX + HOST;
/** Where the page before this change kept the session token itself. */
const LEGACY_KEY = 'agentstoz-remote-session-' + HOST;
const kit = lanBindingKit();

const cleanup: (() => void)[] = [];
afterEach(() => { for (const run of cleanup.splice(0)) run(); });

/** Delivery between the two ends: events are queued and handed over in order, as a network does. */
class Wire {
  readonly #queue: (() => void)[] = [];
  readonly waiting: Promise<unknown>[] = [];
  later(run: () => void): void { this.#queue.push(run); }
  async settle(): Promise<void> {
    for (let turn = 0; turn < 1_000; turn += 1) {
      const next = this.#queue.shift();
      if (next) { next(); continue; }
      const waiting = this.waiting.splice(0);
      if (!waiting.length) return;
      await Promise.all(waiting);
    }
    throw new Error('the exchange did not settle');
  }
}

/** The page's end of one WebSocket. */
type PhoneSocket = {
  readyState: number;
  /** What the phone sent to whoever answered. */
  out: Frame[];
  /** What it was sent. */
  incoming: Frame[];
  toHost: (data: string) => void;
  hungUp: () => void;
  opened: () => void;
  fromHost: (data: string) => void;
  closedByHost: (code: number, reason: string) => void;
};
type Answerer = (socket: PhoneSocket) => void;
/** Who holds the address right now. */
type Network = { wire: Wire; answer: Answerer };

// ---------------------------------------------------------------------------------------------------------------
// The Mac
// ---------------------------------------------------------------------------------------------------------------

function mac(options: { identity?: RemoteControlLanHostIdentity; restore?: RemoteControlLanRestore } = {}) {
  let handlers: any;
  const now = Date.parse('2026-11-24T03:00:00.000Z');
  const records: (Frame | null)[] = [];
  const events: RemoteControlLanSecurityEvent[] = [];
  const disk = { failing: false };
  /** Runs inside the core's read of the project list, which a restore waits for. May throw, or drop the socket. */
  const gateway = { beforeList: null as null | (() => void | Promise<void>) };
  const identity = options.identity ?? createRemoteControlLanEphemeralKey();
  const server = new RemoteControlLanServer({
    bindAddress: ADDRESS,
    hostName: 'Binding fixture',
    now: () => now,
    hostIdentity: identity,
    restore: options.restore,
    onRecordChanged: record => {
      if (disk.failing) throw new Error('The restart record could not be written (fixture)');
      records.push(record ? JSON.parse(JSON.stringify(record)) : null);
    },
    onSecurityEvent: event => { events.push(event); },
    gateway: {
      listRegisteredProjects: async () => { await gateway.beforeList?.(); return []; },
      executeRegisteredProjectAction: () => { throw new Error('No project action is permitted in this fixture'); },
    },
  });
  // No interface is bound: Bun.serve is replaced for the one call that would bind it, and its handlers are kept.
  const serve = spyOn(Bun, 'serve').mockImplementation(((value: any) => { handlers = value; return { port: PORT, stop: () => {} }; }) as any);
  let started: ReturnType<typeof server.start>;
  try { started = server.start(); } finally { serve.mockRestore(); }
  cleanup.push(() => { try { server.stop(); } catch { /* already stopped */ } });
  const tokenOf = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('pair')!;

  function attach(socket: any): void {
    handlers.fetch(new Request(`http://${HOST}/remote/ws`, { headers: { host: HOST, origin: `http://${HOST}` } }), {
      upgrade: (_request: Request, value: any) => { socket.data = value.data; return true; },
    });
    handlers.websocket.open(socket);
  }

  return {
    server,
    identity,
    records,
    events,
    /** Make the app's write of the restart record fail, as a full disk would. */
    disk,
    gateway,
    /** The token in the QR on this Mac's screen. */
    qr: () => tokenOf(started.pairing.pairingUrl),
    newQr: () => tokenOf(server.rotatePairing().pairingUrl),
    /** The latest restart record: what the app would write to disk. */
    record: () => records.at(-1) ?? null,
    bindings: () => (records.at(-1)?.sessions ?? []).map((session: Frame) => session.binding ?? null),
    /** A page's socket reaching this Mac. */
    answer: (wire: Wire): Answerer => phone => {
      const socket: any = {
        data: undefined,
        send: (data: string) => wire.later(() => phone.fromHost(data)),
        close: (code: number, reason: string) => wire.later(() => phone.closedByHost(code, reason)),
      };
      attach(socket);
      phone.toHost = data => { handlers.websocket.message(socket, data); wire.waiting.push(socket.data.messageQueue); };
      phone.hungUp = () => handlers.websocket.close(socket);
      phone.opened();
    },
    /** A raw connection: what any device on the network can open and write anything into. */
    dial: () => {
      const sent: Frame[] = [];
      const closed: { code: number; reason: string }[] = [];
      const socket: any = {
        data: undefined,
        send: (data: string) => { sent.push(JSON.parse(data)); },
        close: (code: number, reason: string) => { closed.push({ code, reason }); },
      };
      attach(socket);
      return {
        sent,
        closed,
        say: async (frame: Frame) => { handlers.websocket.message(socket, JSON.stringify(frame)); await socket.data.messageQueue; },
        hangUp: () => handlers.websocket.close(socket),
      };
    },
  };
}

/** A device at the address that is not the Mac: it answers each frame however the test says. */
function standIn(wire: Wire, script: (frame: Frame, reply: (frame: Frame) => void, close: (code: number, reason?: string) => void) => void) {
  const seen: Frame[] = [];
  const answer: Answerer = phone => {
    phone.toHost = data => {
      const frame = JSON.parse(data) as Frame;
      seen.push(frame);
      script(frame, reply => wire.later(() => phone.fromHost(JSON.stringify(reply))), (code, reason = '') => wire.later(() => phone.closedByHost(code, reason)));
    };
    phone.hungUp = () => {};
    phone.opened();
  };
  return { answer, seen };
}

/** A Mac from before this change: its parser, unchanged, is what refuses the new message types. */
function olderMac(wire: Wire) {
  return standIn(wire, (frame, reply, close) => {
    try {
      parseRemoteControlClientJson(JSON.stringify(frame));
    } catch (error) {
      const refusal = remoteControlPublicError(error);
      reply({ type: 'error', ...refusal });
      close(1008, refusal.code);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The phone: the page's own code
// ---------------------------------------------------------------------------------------------------------------

function lift(start: string, end: string): string {
  const from = REMOTE_CONTROL_MOBILE_JS.indexOf(start);
  const to = REMOTE_CONTROL_MOBILE_JS.indexOf(end, from);
  expect(from).toBeGreaterThan(0);
  expect(REMOTE_CONTROL_MOBILE_JS.indexOf(start, from + 1)).toBe(-1);
  expect(to).toBeGreaterThan(from);
  return REMOTE_CONTROL_MOBILE_JS.slice(from, to);
}
// Stored pairing, reconnect policy, then connect() and attemptReconnect() with every handler they install.
const PAGE = `${lift('// --- Reconnection state ---', '// Action labels come from')}\n${lift('function connect() {', 'refreshButton.addEventListener("click"')}`;
const runPage = new Function('page', `with (page) {\n${PAGE}\nreturn { connect, reconnectWhenOnline, attempts: () => reconnectAttempts };\n}`);

/** One origin's local storage, shared by every tab of that browser. */
function browser(initial: Record<string, string> = {}) {
  const local = new Map<string, string>(Object.entries(initial));
  return {
    local,
    /** Nothing can be stored at all: a private window of an older browser. */
    refuseWrites: false,
    /** Local storage refuses, the per-tab storage works. */
    refuseLocalWrites: false,
    /** The stored pairing, parsed; null when there is none. */
    pairing: (): Frame | null => { const raw = local.get(BINDING_KEY); return raw ? JSON.parse(raw) : null; },
    /** What a page served by whoever holds this origin can read: all of it. */
    copy: () => browser(Object.fromEntries(local)),
  };
}

function storage(map: Map<string, string>, refuses: () => boolean) {
  return {
    getItem: (key: string) => map.has(key) ? map.get(key)! : null,
    setItem: (key: string, value: string) => { if (refuses()) throw new Error('QuotaExceededError'); map.set(key, String(value)); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

/**
 * One tab showing the page. `pair` is the token from a scanned QR, absent when the page is merely reopened.
 * `session` is that tab's own storage: pass the same one again for a reload of the same tab.
 */
function tab(network: Network, shared: ReturnType<typeof browser>, pair = '', session = new Map<string, string>()) {
  const sockets: PhoneSocket[] = [];
  const timers: { run: () => void; delay: number; cancelled: boolean }[] = [];
  const said: string[] = [];

  class FakeWebSocket implements PhoneSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    out: Frame[] = [];
    incoming: Frame[] = [];
    toHost: (data: string) => void = () => {};
    hungUp: () => void = () => {};
    readonly #listeners: Record<string, ((event: any) => void)[]> = { open: [], message: [], close: [], error: [] };
    constructor(readonly url: string) {
      sockets.push(this);
      network.wire.later(() => network.answer(this));
    }
    addEventListener(type: string, listener: (event: any) => void): void { this.#listeners[type]!.push(listener); }
    #emit(type: string, event: unknown): void { for (const listener of this.#listeners[type]!) listener(event); }
    send(data: string): void {
      if (this.readyState !== 1) throw new Error('the page wrote to a socket that is not open');
      this.out.push(JSON.parse(data));
      network.wire.later(() => this.toHost(data));
    }
    close(): void {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      network.wire.later(() => { this.hungUp(); this.#emit('close', { code: 1005, reason: '' }); });
    }
    opened(): void { this.readyState = 1; this.#emit('open', {}); }
    fromHost(data: string): void {
      if (this.readyState !== 1) return;
      this.incoming.push(JSON.parse(data));
      this.#emit('message', { data });
    }
    closedByHost(code: number, reason: string): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.#emit('close', { code, reason });
    }
  }

  // The parts of the page that draw or belong to other features. Anything can be read from, written to or called.
  const inert: any = new Proxy(function () {}, {
    get: (_target, key) => typeof key === 'symbol' || key === 'then' ? undefined : inert,
    set: () => true,
    apply: () => undefined,
  });
  const state: Record<string, any> = {
    location: { host: HOST, protocol: 'http:' },
    PROTOCOL_VERSION: VERSION,
    localStorage: storage(shared.local, () => shared.refuseWrites || shared.refuseLocalWrites),
    sessionStorage: storage(session, () => shared.refuseWrites),
    WebSocket: FakeWebSocket,
    pairToken: pair,
    sessionToken: '',
    socket: null,
    projects: [],
    intro: { hidden: true },
    introMessage: { textContent: '' },
    status: '',
    setStatus: (text: string) => { state.status = text; },
    notify: (message: unknown) => { said.push(String(message)); },
    phoneOnline: () => true,
    setTimeout: (run: () => void, delay: number) => { const timer = { run, delay, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout: (timer: { cancelled: boolean } | null) => { if (timer) timer.cancelled = true; },
  };
  const page = runPage(new Proxy(state, {
    has: () => true,
    get: (target, key) => typeof key === 'symbol' ? undefined : key in target ? target[key] : key in globalThis ? (globalThis as any)[key] : inert,
    set: (target, key, value) => { target[key as string] = value; return true; },
  })) as { connect: () => void; reconnectWhenOnline: () => void; attempts: () => number };

  return {
    /** What loading the page does. */
    open: async () => { page.connect(); await network.wire.settle(); },
    /** Start without waiting, for two tabs racing. */
    start: () => page.connect(),
    /** The reconnect the page scheduled for itself after a dropped connection. */
    retry: async () => {
      const due = timers.splice(0).filter(timer => !timer.cancelled && timer.delay >= 1_000);
      for (const timer of due) timer.run();
      await network.wire.settle();
      return due.length;
    },
    status: () => state.status as string,
    /** The explanation on screen, '' while it is hidden. */
    notice: () => state.intro.hidden ? '' : state.introMessage.textContent as string,
    said,
    session,
    sessionToken: () => state.sessionToken as string,
    sockets,
    sent: () => sockets.flatMap(socket => socket.out),
    heard: () => sockets.flatMap(socket => socket.incoming),
  };
}

function scene(options: Parameters<typeof mac>[0] = {}) {
  const wire = new Wire();
  const host = mac(options);
  const network: Network = { wire, answer: host.answer(wire) };
  return { wire, host, network };
}

/** A phone that scanned this Mac's QR with the current page and is connected. */
async function paired(options: Parameters<typeof mac>[0] = {}) {
  const made = scene(options);
  const phone = browser();
  const first = tab(made.network, phone, made.host.qr());
  await first.open();
  expect(first.status()).toBe('연결됨');
  return { ...made, phone, first };
}

/** A phone whose page stored the session token itself, connected the old way. */
async function olderPairing(options: Parameters<typeof mac>[0] = {}) {
  const made = scene(options);
  const old = made.host.dial();
  await old.say({ type: 'controller.pair', protocolVersion: VERSION, token: made.host.qr() });
  const ready = old.sent.find(frame => frame.type === 'session.ready')!;
  const token = ready.sessionToken as string;
  expect(made.host.bindings()).toEqual([null]);
  return { ...made, old, token, phone: browser({ [LEGACY_KEY]: token }) };
}

/** Any device on the network asking to resume `handle`, with what it needs to work out proofs for the answer. */
async function rawResume(host: ReturnType<typeof mac>, handle: string) {
  const caller = host.dial();
  const privateKey = new Uint8Array(randomBytes(32));
  const clientKey = kit.publicKey(privateKey);
  await caller.say({ type: 'session.resume', protocolVersion: VERSION, handle, clientKey: kit.hex(clientKey) });
  const challenge = caller.sent.find(frame => frame.type === 'session.resume.challenge')!;
  expect(challenge).toBeDefined();
  const hostKey = kit.unhex(challenge.hostKey, 32)!;
  const hostEphemeral = kit.unhex(challenge.hostEphemeral, 32)!;
  /** The keys of this exchange for someone who holds `secret` (or not) and `lineage`. */
  const keysFor = (secret: Uint8Array | null, lineage: Uint8Array) => kit.resumeKeys(secret, lineage, handle, challenge.generation, clientKey, hostEphemeral, hostKey, kit.x25519(privateKey, hostKey)!, kit.x25519(privateKey, hostEphemeral)!);
  return { caller, challenge, keysFor };
}

/**
 * A device at the Mac's address that passes everything on to the real Mac. It may change or drop a frame in either
 * direction, and say things of its own to the phone.
 */
function relay(host: ReturnType<typeof mac>, wire: Wire, change: {
  toPhone?: (frame: Frame, tellPhone: (frame: Frame) => void) => Frame | null;
  toMac?: (frame: Frame, tellPhone: (frame: Frame) => void) => Frame | null;
} = {}) {
  const seen: { from: 'mac' | 'phone'; frame: Frame }[] = [];
  /** The device's own connections to the Mac, one per phone connection it answered. */
  const upstreams: PhoneSocket[] = [];
  const answer: Answerer = phone => {
    const tellPhone = (frame: Frame) => wire.later(() => phone.fromHost(JSON.stringify(frame)));
    const upstream: PhoneSocket = {
      readyState: 1, out: [], incoming: [], toHost: () => {}, hungUp: () => {}, opened: () => {},
      fromHost: data => {
        const frame = JSON.parse(data) as Frame;
        seen.push({ from: 'mac', frame });
        const passed = change.toPhone ? change.toPhone(frame, tellPhone) : frame;
        if (passed) phone.fromHost(JSON.stringify(passed));
      },
      closedByHost: (code, reason) => phone.closedByHost(code, reason),
    };
    host.answer(wire)(upstream);
    upstreams.push(upstream);
    phone.toHost = data => {
      const frame = JSON.parse(data) as Frame;
      seen.push({ from: 'phone', frame });
      const passed = change.toMac ? change.toMac(frame, tellPhone) : frame;
      if (passed) upstream.toHost(JSON.stringify(passed));
    };
    phone.hungUp = () => upstream.hungUp();
    phone.opened();
  };
  return { answer, seen, upstreams, fromMac: () => seen.filter(entry => entry.from === 'mac').map(entry => entry.frame) };
}

/** Every secret a stored pairing holds, as the strings that would appear in a frame if one leaked. */
function secretsOf(pairing: Frame | null): string[] {
  if (!pairing) return [];
  return [pairing.secret, pairing.lineage, pairing.next?.secret].filter((value): value is string => typeof value === 'string');
}

function expectNoSecret(frames: Frame[], secrets: string[]): void {
  const text = JSON.stringify(frames);
  for (const secret of secrets) expect(text.includes(secret)).toBe(false);
}

const temporary = () => { const directory = mkdtempSync(join(tmpdir(), 'agentstoz-lan-binding-')); cleanup.push(() => rmSync(directory, { recursive: true, force: true })); return directory; };

// ---------------------------------------------------------------------------------------------------------------

describe('pairing', () => {
  test('is done by proof: the QR token is not sent, and what is stored is bound to this Mac', async () => {
    const { host, phone, first } = await paired();
    const qr = host.qr();

    expect(first.sent().map(frame => frame.type)).toEqual(['pairing.begin', 'pairing.proof']);
    expect(first.heard().map(frame => frame.type)).toEqual(['pairing.challenge', 'pairing.accept', 'session.ready']);
    expect(Object.keys(first.sent()[0]!).sort()).toEqual(['clientKey', 'protocolVersion', 'type']);
    expect(Object.keys(first.sent()[1]!).sort()).toEqual(['proof', 'protocolVersion', 'type']);
    expect(JSON.stringify(first.sent()).includes(qr)).toBe(false);

    const stored = phone.pairing()!;
    expect(Object.keys(stored).sort()).toEqual(['generation', 'handle', 'hostKey', 'lineage', 'next', 'secret', 'token', 'v']);
    expect(stored.hostKey).toBe(Buffer.from(host.identity.publicKey).toString('hex'));
    expect(stored.generation).toBe(1);
    expect(stored.next).toBeNull();
    expect(stored.token).toBe(first.sessionToken());
    // The session token is no longer kept as a credential of its own.
    expect(phone.local.has(LEGACY_KEY)).toBe(false);

    // Both ends hold the same secret, and neither it nor the lineage key crossed the wire in either direction.
    expect(host.bindings()).toEqual([{ handle: stored.handle, secret: stored.secret, generation: 1, lineage: stored.lineage }]);
    expectNoSecret([...first.sent(), ...first.heard()], secretsOf(stored));
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
  });

  test('a wrong QR is refused as it always was, and the real QR is still good afterwards', async () => {
    const { host, network } = scene();
    const stranger = browser();
    const guess = tab(network, stranger, randomBytes(32).toString('base64url'));
    await guess.open();
    expect(guess.heard().map(frame => frame.type === 'error' ? frame.code : frame.type)).toEqual(['pairing.challenge', 'INVALID_PAIRING']);
    expect(guess.status()).toBe('연결 종료');
    expect(stranger.pairing()).toBeNull();
    expect(host.server.status().sessions).toHaveLength(0);

    const owner = tab(network, browser(), host.qr());
    await owner.open();
    expect(owner.status()).toBe('연결됨');
    // One use, as before.
    const late = tab(network, browser(), host.qr());
    await late.open();
    expect(late.heard().at(-1)?.code).toBe('PAIRING_EXPIRED');
    expect(host.server.status().sessions).toHaveLength(1);
  });

  test('a device at the address that does not hold the QR cannot finish a pairing, and what it collected is useless at the Mac', async () => {
    const { host, network, wire } = scene();
    const other = createRemoteControlLanEphemeralKey();
    const otherEphemeral = createRemoteControlLanEphemeralKey();
    const scripts: ((frame: Frame, reply: (frame: Frame) => void) => void)[] = [
      // Its own key, then a made-up acceptance and a session of its own.
      (frame, reply) => {
        if (frame.type === 'pairing.begin') reply({ type: 'pairing.challenge', hostKey: kit.hex(other.publicKey), hostEphemeral: kit.hex(otherEphemeral.publicKey) });
        if (frame.type === 'pairing.proof') {
          reply({ type: 'pairing.accept', proof: frame.proof });
          reply({ type: 'session.ready', protocolVersion: VERSION, sessionToken: randomBytes(32).toString('base64url'), hostName: 'not the Mac', projects: [] });
        }
      },
      // The real Mac's public key, which anyone can learn, without the private half.
      (frame, reply) => {
        if (frame.type === 'pairing.begin') reply({ type: 'pairing.challenge', hostKey: kit.hex(host.identity.publicKey), hostEphemeral: kit.hex(otherEphemeral.publicKey) });
        if (frame.type === 'pairing.proof') reply({ type: 'pairing.accept', proof: randomBytes(32).toString('hex') });
      },
      // No handshake at all: straight to a session.
      (frame, reply) => {
        if (frame.type === 'pairing.begin') reply({ type: 'session.ready', protocolVersion: VERSION, sessionToken: randomBytes(32).toString('base64url'), hostName: 'not the Mac', projects: [] });
      },
    ];
    for (const script of scripts) {
      const taker = standIn(wire, script);
      network.answer = taker.answer;
      const phone = browser();
      const victim = tab(network, phone, host.qr());
      await victim.open();
      expect(victim.status()).toBe('Mac 확인 실패');
      expect(victim.notice()).toBe(LAN_BINDING_NOTICES.wrongHostPairing);
      expect(victim.sessionToken()).toBe('');
      expect(phone.pairing()).toBeNull();
      expect(JSON.stringify(taker.seen).includes(host.qr())).toBe(false);

      // Everything the device was sent, played back to the real Mac on a connection of its own.
      const replay = host.dial();
      for (const frame of taker.seen) await replay.say(frame);
      expect(replay.sent.some(frame => frame.type === 'session.ready' || frame.type === 'pairing.accept')).toBe(false);
      expect(host.server.status().sessions).toHaveLength(0);
      replay.hangUp();
    }
    // The QR was never spent: the person can still pair with the Mac once it holds its address again.
    network.answer = host.answer(wire);
    const owner = tab(network, browser(), host.qr());
    await owner.open();
    expect(owner.status()).toBe('연결됨');
  });
});

describe('reconnecting', () => {
  test('is done by proof, and the secret moves on every time', async () => {
    const { host, network, phone, first } = await paired();
    const paired1 = phone.pairing()!;
    const seen: string[] = [paired1.secret];

    let previous = first;
    for (const generation of [2, 3]) {
      const before = phone.pairing()!;
      const next = tab(network, phone);
      await next.open();
      expect(next.status()).toBe('연결됨');
      expect(next.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.proof']);
      expect(next.heard().map(frame => frame.type)).toEqual(['session.resume.challenge', 'session.restored']);
      expect(Object.keys(next.sent()[0]!).sort()).toEqual(['clientKey', 'handle', 'protocolVersion', 'type']);
      // Nothing the phone says can be used again: no token, no secret.
      expect(JSON.stringify(next.sent()).includes(before.token)).toBe(false);
      const after = phone.pairing()!;
      expectNoSecret([...next.sent(), ...next.heard()], [...secretsOf(before), ...secretsOf(after)]);

      expect(after.generation).toBe(generation);
      expect(after.next).toBeNull();
      expect(after.handle).toBe(before.handle);
      expect(after.lineage).toBe(before.lineage);
      expect(seen).not.toContain(after.secret);
      seen.push(after.secret);
      expect(host.bindings()).toEqual([{ handle: after.handle, secret: after.secret, generation, lineage: after.lineage }]);

      // The connection it replaced was moved, not ended: that tab says so and leaves the pairing where it is.
      expect(previous.notice()).toBe(LAN_BINDING_NOTICES.moved);
      expect(previous.status()).toBe('연결 종료');
      expect(phone.pairing()).toEqual(after);
      expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
      previous = next;
    }
  });

  test('survives a restart of the Mac through the record on disk', async () => {
    const directory = temporary();
    const identity = loadOrCreateRemoteControlLanHostIdentity(directory);
    const { host, network, wire, phone, first } = await paired({ identity });
    const record = host.record()!;
    writeRemoteControlLanRecord(directory, { schemaVersion: 1, bindAddress: record.bindAddress, port: record.port, sessions: record.sessions });
    // A record with a bound session is one an app from before this change must not accept.
    expect(JSON.parse(readFileSync(remoteControlLanRecordPath(directory), 'utf8')).schemaVersion).toBe(2);

    host.server.stop({ keepRecord: true });
    await wire.settle();
    expect(phone.pairing()).not.toBeNull();

    const onDisk = readRemoteControlLanRecord(directory)!;
    expect(onDisk.sessions[0]!.binding).toEqual(record.sessions[0].binding);
    const restarted = mac({ identity: loadOrCreateRemoteControlLanHostIdentity(directory), restore: { sessions: onDisk.sessions } });
    expect(restarted.server.status().sessions.map(session => session.connected)).toEqual([false]);
    network.answer = restarted.answer(wire);
    expect(await first.retry()).toBe(1);
    expect(first.status()).toBe('연결됨');
    expect(phone.pairing()!.generation).toBe(2);
    expect(restarted.server.status().sessions.map(session => session.connected)).toEqual([true]);
  });

  test('a Mac put back to an older record cannot tell the phone from a copy: one new QR, and the phone says so', async () => {
    const identity = createRemoteControlLanEphemeralKey();
    const { host, network, wire, phone } = await paired({ identity });
    // What a backup taken now would hold.
    const older = JSON.parse(JSON.stringify(host.record()!.sessions));
    const next = tab(network, phone);
    await next.open();
    expect(phone.pairing()).toMatchObject({ generation: 2, next: null });
    host.server.stop({ keepRecord: true });
    await wire.settle();

    const restored = mac({ identity, restore: { sessions: older } });
    network.answer = restored.answer(wire);
    const back = tab(network, phone);
    await back.open();
    // The phone holds a generation this Mac has never seen. A residual risk the note names: it ends like a copy would.
    expect(back.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(back.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(phone.pairing()).toBeNull();
    expect(restored.events.map(event => event.kind)).toEqual(['session-diverged']);
    expect(restored.server.status().sessions).toHaveLength(0);
  });

  // Tabs of one browser share what is stored and reconnect at the same moment when the Mac restarts (the backoff has
  // no jitter). Each of these orders once left storage a generation behind the Mac, or made the slower tab look like a
  // second holder of the pairing — and the next reconnect then ended the session for a phone nobody had copied.
  describe('two tabs of one browser, whatever order their messages land in', () => {
    /** After the race: storage and the Mac agree, nothing was reported, and the phone reconnects with no new QR. */
    async function expectUnharmed(made: Awaited<ReturnType<typeof paired>>, generation: number): Promise<void> {
      const stored = made.phone.pairing()!;
      expect(stored.next).toBeNull();
      expect(made.host.bindings()).toEqual([{ handle: stored.handle, secret: stored.secret, generation, lineage: stored.lineage }]);
      expect(made.host.events).toEqual([]);
      made.network.answer = made.host.answer(made.wire);
      const again = tab(made.network, made.phone);
      await again.open();
      expect(again.status()).toBe('연결됨');
      expect(made.host.events).toEqual([]);
      expect(made.host.server.status().sessions).toHaveLength(1);
      expect(made.phone.pairing()).toMatchObject({ generation: generation + 1, next: null });
    }

    test('both are answered before either finishes', async () => {
      const made = await paired();
      const { network, wire, phone } = made;
      const one = tab(network, phone);
      const two = tab(network, phone);
      one.start();
      two.start();
      await wire.settle();
      const [winner, loser] = one.status() === '연결됨' ? [one, two] : [two, one];
      expect(winner.status()).toBe('연결됨');
      // The other tab saw that what is stored had changed under it, and sent no proof of its own.
      expect(loser.sent().map(frame => frame.type)).toEqual(['session.resume']);
      expect(loser.status()).toBe('연결 종료');
      expect(loser.notice()).toBe(LAN_BINDING_NOTICES.moved);
      await expectUnharmed(made, 2);
    });

    test('the second tab is handed its challenge after the first has finished', async () => {
      const made = await paired();
      const { host, network, wire, phone } = made;
      const real = host.answer(wire);
      const late: (() => void)[] = [];
      let connections = 0;
      network.answer = socket => {
        real(socket);
        if ((connections += 1) !== 2) return;
        const deliver = socket.fromHost.bind(socket);
        socket.fromHost = data => { late.push(() => deliver(data)); };
      };
      const one = tab(network, phone);
      const two = tab(network, phone);
      one.start();
      two.start();
      await wire.settle();
      expect(one.status()).toBe('연결됨');
      expect(host.bindings()[0].generation).toBe(2);
      // What the Mac sent the second tab while it was still on the first generation.
      expect(late).toHaveLength(1);
      for (const deliver of late.splice(0)) deliver();
      await wire.settle();
      // It neither answers from its older copy nor stores over the newer one.
      expect(two.sent().map(frame => frame.type)).toEqual(['session.resume']);
      expect(two.status()).toBe('연결 종료');
      expect(two.notice()).toBe(LAN_BINDING_NOTICES.moved);
      expect(one.status()).toBe('연결됨');
      await expectUnharmed(made, 2);
    });

    test('the second tab\'s request reaches the Mac after the first has finished', async () => {
      const made = await paired();
      const { host, network, wire, phone } = made;
      const real = host.answer(wire);
      const late: (() => void)[] = [];
      let connections = 0;
      network.answer = socket => {
        real(socket);
        if ((connections += 1) !== 2) return;
        const forward = socket.toHost;
        socket.toHost = data => { late.push(() => forward(data)); };
      };
      const one = tab(network, phone);
      const two = tab(network, phone);
      one.start();
      // It has read what is stored (generation 1) and is on its way.
      two.start();
      await wire.settle();
      expect(one.status()).toBe('연결됨');
      expect(late).toHaveLength(1);
      for (const deliver of late.splice(0)) deliver();
      await wire.settle();
      // The Mac is on a generation the second tab's copy has no secret for. That is not a second holder.
      expect(two.heard().map(frame => frame.type)).toEqual(['session.resume.challenge']);
      expect(two.sent().map(frame => frame.type)).toEqual(['session.resume']);
      expect(two.notice()).toBe(LAN_BINDING_NOTICES.moved);
      expect(one.status()).toBe('연결됨');
      await expectUnharmed(made, 2);
    });

    test('the first tab handles the Mac\'s answer after the second has reconnected past it', async () => {
      const made = await paired();
      const { host, network, wire, phone } = made;
      const real = host.answer(wire);
      const late: (() => void)[] = [];
      let connections = 0;
      network.answer = socket => {
        real(socket);
        if ((connections += 1) !== 1) return;
        const deliver = socket.fromHost.bind(socket);
        const close = socket.closedByHost.bind(socket);
        let holding = false;
        socket.fromHost = data => {
          if (!holding && JSON.parse(data).type !== 'session.restored') { deliver(data); return; }
          holding = true;
          late.push(() => deliver(data));
        };
        socket.closedByHost = (code, reason) => { if (holding) late.push(() => close(code, reason)); else close(code, reason); };
      };
      const one = tab(network, phone);
      one.start();
      await wire.settle();
      // The Mac accepted the first tab's proof; that tab has not handled the answer yet.
      expect(host.bindings()[0].generation).toBe(2);
      expect(phone.pairing()).toMatchObject({ generation: 1, next: { generation: 2 } });
      const two = tab(network, phone);
      await two.open();
      expect(two.status()).toBe('연결됨');
      expect(phone.pairing()).toMatchObject({ generation: 3, next: null });
      // Now the first tab gets to it: the answer, then the close that moved its session to the other tab.
      expect(late.length).toBeGreaterThanOrEqual(2);
      for (const deliver of late.splice(0)) deliver();
      await wire.settle();
      expect(one.notice()).toBe(LAN_BINDING_NOTICES.moved);
      expect(two.status()).toBe('연결됨');
      await expectUnharmed(made, 3);
    });
  });

  test('an answer lost on the way does not strand the phone a generation behind', async () => {
    const { host, network, wire, phone } = await paired();
    // The Mac accepts the proof and moves on; its answer never arrives and the connection drops.
    const real = host.answer(wire);
    network.answer = socket => {
      real(socket);
      const deliver = socket.fromHost.bind(socket);
      socket.fromHost = data => {
        if (JSON.parse(data).type !== 'session.restored') { deliver(data); return; }
        socket.closedByHost(1006, '');
      };
    };
    const cut = tab(network, phone);
    await cut.open();
    expect(cut.status()).not.toBe('연결됨');
    expect(host.bindings()[0].generation).toBe(2);
    expect(phone.pairing()).toMatchObject({ generation: 1, next: { generation: 2, secret: host.bindings()[0].secret } });

    network.answer = real;
    expect(await cut.retry()).toBe(1);
    expect(cut.status()).toBe('연결됨');
    expect(phone.pairing()).toMatchObject({ generation: 3, next: null });
    expect(host.events).toEqual([]);
  });

  test('the Mac cannot write its restart record: the reconnect is refused in words, nothing ends, and the phone is back once it can', async () => {
    const { host, network, phone } = await paired();
    const written = host.records.length;
    host.disk.failing = true;
    const one = tab(network, phone);
    await one.open();
    expect(one.heard().at(-1)).toMatchObject({ type: 'error', code: 'REMOTE_CONTROL_FAILED' });
    expect(one.status()).toBe('연결 오류');
    expect(one.notice()).toBe('Mac에 연결하지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.');
    expect(phone.pairing()).toMatchObject({ generation: 1, next: { generation: 2 } });
    // The generation is written when the proof is accepted, before the session is attached to this connection. So
    // the refusal reaches a connection that holds no session, and ends none. (When the write came after the attach,
    // this same failure ended the session and cost a QR.)
    expect(host.server.status().sessions).toHaveLength(1);
    expect(host.records.length).toBe(written);
    host.disk.failing = false;
    const two = tab(network, phone);
    await two.open();
    expect(two.status()).toBe('연결됨');
    // The Mac put its generation back when the write failed: what it holds in memory never leads its record.
    expect(host.bindings()[0].generation).toBe(2);
    expect(phone.pairing()).toMatchObject({ generation: 2, next: null });
    expect(host.events).toEqual([]);
  });

  // The Mac moves to the next generation when it accepts a proof, and the phone already holds that secret. If the
  // rest of the reconnect then fails — and the page itself says to refresh and try again — the record has to hold
  // the new generation too. Otherwise a restart brings back a Mac that is behind its own phone, which it cannot tell
  // from a copy: it ended a healthy pairing with the notice about another device.
  for (const mode of ['the project list cannot be read', 'the connection drops'] as const) {
    test(`a proof the Mac accepted but could not finish, twice, then a restart (${mode}): still the same phone`, async () => {
      const identity = createRemoteControlLanEphemeralKey();
      const { host, network, wire, phone } = await paired({ identity });
      const real = host.answer(wire);
      let current: PhoneSocket | null = null;
      network.answer = socket => { current = socket; real(socket); };
      host.gateway.beforeList = () => {
        if (mode === 'the connection drops') { current!.hungUp(); current!.closedByHost(1006, ''); return; }
        throw new Error('The project list could not be read (fixture)');
      };
      for (const round of [1, 2]) {
        const cut = tab(network, phone);
        await cut.open();
        expect(cut.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.proof']);
        expect({ round, status: cut.status() === '연결됨' }).toEqual({ round, status: false });
        if (mode === 'the project list cannot be read') {
          expect(cut.heard().at(-1)).toMatchObject({ type: 'error', code: 'GATEWAY_UNAVAILABLE' });
          expect(cut.notice()).toBe('Mac이 프로젝트 목록을 불러오지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.');
        }
        // Written at once, and the same secret the phone stored before it sent the proof.
        expect({ round, written: host.bindings()[0].generation }).toEqual({ round, written: 1 + round });
        expect(phone.pairing()).toMatchObject({ generation: round, next: { generation: 1 + round, secret: host.bindings()[0].secret } });
        expect(host.server.status().sessions).toHaveLength(1);
      }
      // The app is updated or crashes here: it comes back from what was written.
      host.server.stop({ keepRecord: true });
      await wire.settle();
      const restarted = mac({ identity, restore: { sessions: host.record()!.sessions } });
      network.answer = restarted.answer(wire);
      const back = tab(network, phone);
      await back.open();
      expect(back.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.proof']);
      expect(back.status()).toBe('연결됨');
      expect(phone.pairing()).toMatchObject({ generation: 4, next: null });
      expect(restarted.bindings()[0].generation).toBe(4);
      expect([...host.events, ...restarted.events]).toEqual([]);
    });
  }

  test('a secret that cannot be stored is not used: the phone stops before the Mac moves on', async () => {
    const { host, network, phone } = await paired();
    const before = phone.local.get(BINDING_KEY);
    phone.refuseWrites = true;
    const next = tab(network, phone);
    await next.open();
    expect(next.status()).toBe('저장 실패');
    expect(next.notice()).toBe(LAN_BINDING_NOTICES.storage);
    expect(next.sent().map(frame => frame.type)).toEqual(['session.resume']);
    expect(phone.local.get(BINDING_KEY)).toBe(before!);
    expect(host.bindings()[0].generation).toBe(1);
    phone.refuseWrites = false;
    const retried = tab(network, phone);
    await retried.open();
    expect(retried.status()).toBe('연결됨');
  });
});

describe('a host that is not the paired Mac', () => {
  test('is reported in words, nothing stored is given up, and what it collected is useless at the Mac', async () => {
    const { host, network, wire, phone, first } = await paired();
    // One honest reconnect first, so a real challenge exists for the device to replay.
    const honest = tab(network, phone);
    await honest.open();
    const oldChallenge = honest.heard().find(frame => frame.type === 'session.resume.challenge')!;
    void first;

    const other = createRemoteControlLanEphemeralKey();
    const ephemeral = () => kit.hex(createRemoteControlLanEphemeralKey().publicKey);
    const garbage = () => randomBytes(32).toString('hex');
    const cases: { name: string; script: Parameters<typeof standIn>[1]; status: string; notice: string }[] = [
      {
        name: 'answers with its own key',
        script: (frame, reply) => { if (frame.type === 'session.resume') reply({ type: 'session.resume.challenge', generation: 2, hostKey: kit.hex(other.publicKey), hostEphemeral: ephemeral(), identityProof: garbage(), proof: garbage() }); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'claims the Mac key without its private half',
        script: (frame, reply) => { if (frame.type === 'session.resume') reply({ type: 'session.resume.challenge', generation: 2, hostKey: kit.hex(host.identity.publicKey), hostEphemeral: ephemeral(), identityProof: garbage(), proof: garbage() }); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'replays a challenge the Mac really sent earlier',
        script: (frame, reply) => { if (frame.type === 'session.resume') reply(oldChallenge); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'hands over a session without proving anything',
        script: (frame, reply) => { if (frame.type === 'session.resume') reply({ type: 'session.restored', protocolVersion: VERSION, sessionToken: randomBytes(32).toString('base64url'), hostName: 'not the Mac', projects: [] }); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'says the Mac has forgotten this phone',
        script: (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'session.resume.unknown', hostKey: kit.hex(host.identity.publicKey), proof: garbage() }); close(1008, 'SESSION_UNKNOWN'); } },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'says the session was revoked for having two holders',
        script: (frame, reply) => { if (frame.type === 'session.resume') reply({ type: 'session.resume.revoked' }); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'says the session expired',
        script: (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'error', code: 'SESSION_EXPIRED', message: '원격 제어 연결 시간이 만료되었습니다.' }); close(1008, 'SESSION_EXPIRED'); } },
        status: '연결 오류', notice: 'Mac에 연결하지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.',
      },
      {
        name: 'says the Mac closed the session',
        script: (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'session.closed', reason: 'Mac에서 이 원격 제어 연결을 해제했습니다.' }); close(1000, 'session revoked'); } },
        status: '연결 종료', notice: '',
      },
      {
        name: 'closes as if the session had ended',
        script: (frame, _reply, close) => { if (frame.type === 'session.resume') close(1008, 'SESSION_EXPIRED'); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
      {
        name: 'closes normally',
        script: (frame, _reply, close) => { if (frame.type === 'session.resume') close(1000, ''); },
        status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost,
      },
    ];
    const stored = phone.local.get(BINDING_KEY)!;
    const collected: Frame[] = [];
    for (const { name, script, status, notice } of cases) {
      const taker = standIn(wire, script);
      network.answer = taker.answer;
      const victim = tab(network, phone);
      await victim.open();
      expect({ name, status: victim.status(), notice: victim.notice() }).toEqual({ name, status, notice });
      expect({ name, kept: phone.local.get(BINDING_KEY) === stored }).toEqual({ name, kept: true });
      expect({ name, session: victim.sessionToken() }).toEqual({ name, session: '' });
      // All it was given: an identifier and a public key made for this one attempt.
      expect({ name, types: taker.seen.map(frame => frame.type) }).toEqual({ name, types: ['session.resume'] });
      expectNoSecret(taker.seen, [...secretsOf(JSON.parse(stored)), JSON.parse(stored).token]);
      collected.push(...taker.seen);
    }

    // Played back to the real Mac, with a guess for the part it does not have.
    for (const frame of collected.slice(0, 3)) {
      const replay = host.dial();
      await replay.say(frame);
      expect(replay.sent.map(sent => sent.type)).toEqual(['session.resume.challenge']);
      await replay.say({ type: 'session.resume.proof', protocolVersion: VERSION, proof: garbage() });
      expect(replay.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
      expect(replay.closed).toEqual([{ code: 1008, reason: 'INVALID_SESSION_PROOF' }]);
    }
    // None of that ended, moved or advanced the session, and the phone still gets back in.
    expect(host.bindings()[0].generation).toBe(2);
    expect(host.events).toEqual([]);
    network.answer = host.answer(wire);
    const back = tab(network, phone);
    await back.open();
    expect(back.status()).toBe('연결됨');
  });

  test('cannot put words of its own on the phone: before the Mac has proved itself the page shows only its own text', async () => {
    const lure = '보안 점검: http://10.0.0.9/login 에서 다시 로그인하세요.';
    const { network, wire, phone } = await paired();
    const stored = phone.local.get(BINDING_KEY)!;
    const scripts: [string, Parameters<typeof standIn>[1]][] = [
      ['an error with a message', (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'error', code: 'X', message: lure }); close(1008, 'X'); } }],
      ['an error under a code the page knows', (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'error', code: 'RESUME_SUPERSEDED', message: lure }); close(1008, 'X'); } }],
      ['an expiry it has not earned', (frame, reply) => { if (frame.type === 'session.resume') reply({ type: 'error', code: 'SESSION_EXPIRED', message: lure }); }],
      ['a session.closed with a reason', (frame, reply, close) => { if (frame.type === 'session.resume') { reply({ type: 'session.closed', reason: lure }); close(1000, ''); } }],
    ];
    for (const [name, script] of scripts) {
      network.answer = standIn(wire, script).answer;
      const victim = tab(network, phone);
      await victim.open();
      expect({ name, shown: [victim.notice(), victim.status(), ...victim.said].some(text => text.includes('10.0.0.9') || text.includes('보안 점검')) }).toEqual({ name, shown: false });
      expect({ name, kept: phone.local.get(BINDING_KEY) === stored }).toEqual({ name, kept: true });
    }
    // The same while pairing: the QR is not spent, and nothing of the responder's is shown.
    const scanning = browser();
    for (const reply of [{ type: 'error', code: 'X', message: lure }, { type: 'session.closed', reason: lure }]) {
      network.answer = standIn(wire, (frame, say) => { if (frame.type === 'pairing.begin') say(reply); }).answer;
      const pairing = tab(network, scanning, randomBytes(32).toString('base64url'));
      await pairing.open();
      expect([pairing.notice(), pairing.status(), ...pairing.said].some(text => text.includes('10.0.0.9') || text.includes('보안 점검'))).toBe(false);
      expect(pairing.said).toContain(reply.type === 'error' ? 'Mac에 연결하지 못했습니다.' : '연결이 종료되었습니다.');
    }
    // The refusals a real Mac gives before it has proved itself still read as what they are, in the page's words.
    const worded: [string, string][] = [
      ['SESSION_LIMIT', '이 Mac에 연결된 휴대폰이 너무 많습니다. Mac에서 쓰지 않는 연결을 먼저 해제하세요.'],
      ['REMOTE_CONTROL_DISABLED', 'Mac에서 원격 제어가 꺼져 있습니다.'],
      ['PAIRING_EXPIRED', 'QR 연결 시간이 만료되었습니다.'],
    ];
    for (const [code, text] of worded) {
      network.answer = standIn(wire, (frame, say) => { if (frame.type === 'pairing.begin') say({ type: 'error', code, message: lure }); }).answer;
      const pairing = tab(network, scanning, randomBytes(32).toString('base64url'));
      await pairing.open();
      expect({ code, said: pairing.said.at(-1) }).toEqual({ code, said: text });
    }
  });

  test('includes this Mac after its identity key was replaced: said plainly, and one new QR fixes it', async () => {
    const directory = temporary();
    const { host, network, wire, phone } = await paired({ identity: loadOrCreateRemoteControlLanHostIdentity(directory) });
    const record = host.record()!;
    host.server.stop({ keepRecord: true });
    await wire.settle();
    rmSync(join(directory, 'remote-control-lan-identity.json'));
    const replaced = mac({ identity: loadOrCreateRemoteControlLanHostIdentity(directory), restore: { sessions: record.sessions } });
    network.answer = replaced.answer(wire);
    const stored = phone.local.get(BINDING_KEY)!;
    const back = tab(network, phone);
    await back.open();
    expect(back.status()).toBe('Mac 확인 실패');
    expect(back.notice()).toBe(LAN_BINDING_NOTICES.wrongHost);
    expect(phone.local.get(BINDING_KEY)).toBe(stored);

    const rescanned = tab(network, phone, replaced.qr());
    await rescanned.open();
    expect(rescanned.status()).toBe('연결됨');
    expect(phone.pairing()!.hostKey).toBe(Buffer.from(replaced.identity.publicKey).toString('hex'));
  });
});

describe('a copy of what the phone stores', () => {
  test('is stale once the phone has reconnected: the Mac refuses it, token and all', async () => {
    const { host, network, phone } = await paired();
    const stolen = phone.copy();
    const copy = stolen.pairing()!;
    const real = tab(network, phone);
    await real.open();
    expect(host.bindings()[0].generation).toBe(2);

    // The session token, the way a page before this change resumed.
    const byToken = host.dial();
    await byToken.say({ type: 'session.restore', protocolVersion: VERSION, sessionToken: copy.token });
    expect(byToken.sent.map(frame => frame.type === 'error' ? frame.code : frame.type)).toEqual(['SESSION_EXPIRED']);
    expect(byToken.closed).toEqual([{ code: 1008, reason: 'SESSION_EXPIRED' }]);

    // The stored secret, answering the Mac's challenge as well as the copy allows.
    const bySecret = host.dial();
    const privateKey = new Uint8Array(randomBytes(32));
    const clientKey = kit.publicKey(privateKey);
    await bySecret.say({ type: 'session.resume', protocolVersion: VERSION, handle: copy.handle, clientKey: kit.hex(clientKey) });
    const challenge = bySecret.sent.find(frame => frame.type === 'session.resume.challenge')!;
    expect(challenge.generation).toBe(2);
    const hostKey = kit.unhex(challenge.hostKey, 32)!;
    const hostEphemeral = kit.unhex(challenge.hostEphemeral, 32)!;
    const keys = kit.resumeKeys(kit.unhex(copy.secret, 32), kit.unhex(copy.lineage, 32), copy.handle, challenge.generation, clientKey, hostEphemeral, hostKey, kit.x25519(privateKey, hostKey)!, kit.x25519(privateKey, hostEphemeral)!);
    await bySecret.say({ type: 'session.resume.proof', protocolVersion: VERSION, proof: kit.hex(keys.clientProof!) });
    expect(bySecret.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(bySecret.closed).toEqual([{ code: 1008, reason: 'INVALID_SESSION_PROOF' }]);

    // Neither attempt touched the session: the phone is still connected and still gets back in.
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(real.status()).toBe('연결됨');
    expect(host.events).toEqual([]);
    const again = tab(network, phone);
    await again.open();
    expect(again.status()).toBe('연결됨');
    expect(host.bindings()[0].generation).toBe(3);
  });

  test('shown to the Mac after the phone moved on ends the session for both, and both are told why', async () => {
    const { host, network, phone } = await paired();
    const stolen = phone.copy();
    const real = tab(network, phone);
    await real.open();
    const listed = host.server.status().sessions[0]!.controllerId;

    // The copy, run by the page's own code: it holds this pairing but not the secret the Mac is on.
    const thief = tab(network, stolen);
    await thief.open();
    expect(thief.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(thief.status()).toBe('연결 종료');
    expect(thief.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(stolen.pairing()).toBeNull();

    expect(host.server.status().sessions).toHaveLength(0);
    expect(host.events).toEqual([{ kind: 'session-diverged', controllerId: listed, at: '2026-11-24T03:00:00.000Z' }]);
    expect(host.record()!.sessions).toEqual([]);
    // The phone that was connected hears it from the Mac it had verified, and lets go of the pairing.
    expect(real.heard().at(-1)).toEqual({ type: 'session.closed', reason: LAN_BINDING_REVOKED_REASON });
    expect(real.said).toContain(LAN_BINDING_REVOKED_REASON);
    expect(phone.pairing()).toBeNull();
  });

  test('used before the phone comes back works once, and is caught at the phone\'s next reconnect', async () => {
    const { host, network, phone, first } = await paired();
    const stolen = phone.copy();
    const listed = host.server.status().sessions[0]!.controllerId;

    // The residual risk, stated as a test: at rest, before the phone reconnects, the stored half is enough.
    const thief = tab(network, stolen);
    await thief.open();
    expect(thief.status()).toBe('연결됨');
    // The phone's own connection was moved. It keeps its pairing; that is what makes the next step possible.
    expect(first.notice()).toBe(LAN_BINDING_NOTICES.moved);
    expect(phone.pairing()).toMatchObject({ generation: 1 });
    expect(host.events).toEqual([]);

    const back = tab(network, phone);
    await back.open();
    expect(back.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(back.status()).toBe('연결 종료');
    expect(back.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(phone.pairing()).toBeNull();
    expect(host.events).toEqual([{ kind: 'session-diverged', controllerId: listed, at: '2026-11-24T03:00:00.000Z' }]);
    expect(host.server.status().sessions).toHaveLength(0);
    // The holder of the copy is put out, and the copy opens nothing afterwards.
    expect(thief.heard().at(-1)).toEqual({ type: 'session.closed', reason: LAN_BINDING_REVOKED_REASON });
    const later = tab(network, stolen.copy());
    await later.open();
    expect(later.status()).not.toBe('연결됨');
    expect(host.server.status().sessions).toHaveLength(0);

    // One scan, and the phone is paired again with nothing the copy shares.
    const rescanned = tab(network, phone, host.newQr());
    await rescanned.open();
    expect(rescanned.status()).toBe('연결됨');
  });

  test('racing the phone to the Mac: one is restored, the other is told and keeps what it has, and the next reconnect exposes the copy', async () => {
    const { host, network, wire, phone } = await paired();
    const stolen = phone.copy();
    const listed = host.server.status().sessions[0]!.controllerId;
    const real = tab(network, phone);
    const thief = tab(network, stolen);
    real.start();
    thief.start();
    await wire.settle();
    // Two holders of one generation, each with a valid proof. The Mac takes the first and moves on.
    const [winner, loser, losing] = real.status() === '연결됨' ? [real, thief, stolen] : [thief, real, phone];
    expect(winner.status()).toBe('연결됨');
    expect(loser.heard().at(-1)).toMatchObject({ type: 'error', code: 'RESUME_SUPERSEDED' });
    expect(loser.status()).toBe('연결 오류');
    expect(loser.notice()).toBe('다른 연결이 먼저 다시 연결했습니다. 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.');
    expect(losing.pairing()).not.toBeNull();
    expect(host.bindings()[0].generation).toBe(2);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
    // Whichever lost comes back a generation behind with a valid lineage: now the Mac knows there are two.
    const back = tab(network, losing);
    await back.open();
    expect(back.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(back.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(host.events).toEqual([{ kind: 'session-diverged', controllerId: listed, at: '2026-11-24T03:00:00.000Z' }]);
    expect(host.server.status().sessions).toHaveLength(0);
    expect(winner.heard().at(-1)).toEqual({ type: 'session.closed', reason: LAN_BINDING_REVOKED_REASON });
  });

  // Known and written down: the record is all a restart has. A session the Mac ended but could not write off is
  // back after a restart, on the generation in the record, for whoever holds that generation.
  test('caught while the record cannot be written: ended in memory, back after a restart, and caught again', async () => {
    const identity = createRemoteControlLanEphemeralKey();
    const { host, network, wire, phone } = await paired({ identity });
    const stolen = phone.copy();
    const moved = tab(network, phone);
    await moved.open();
    host.disk.failing = true;
    const behind = tab(network, stolen);
    await behind.open();
    // The app is told and the session is gone from memory, but the claimant gets an error, not the Mac's word that
    // the pairing is over, and keeps what it has.
    expect(host.events.map(event => event.kind)).toEqual(['session-diverged']);
    expect(host.server.status().sessions).toHaveLength(0);
    expect(behind.heard().at(-1)).toMatchObject({ type: 'error', code: 'REMOTE_CONTROL_FAILED' });
    expect(stolen.pairing()).not.toBeNull();
    expect(host.record()!.sessions.map((session: Frame) => session.binding.generation)).toEqual([2]);

    host.server.stop({ keepRecord: true });
    await wire.settle();
    const restarted = mac({ identity, restore: { sessions: host.record()!.sessions } });
    network.answer = restarted.answer(wire);
    expect(restarted.server.status().sessions).toHaveLength(1);
    // Whoever holds generation 2 is let in; here that is the phone.
    const back = tab(network, phone);
    await back.open();
    expect(back.status()).toBe('연결됨');
    // And the other holder, a generation behind, is what gives it away again — this time on the record.
    const again = tab(network, stolen);
    await again.open();
    expect(again.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(restarted.events.map(event => event.kind)).toEqual(['session-diverged']);
    expect(restarted.server.status().sessions).toHaveLength(0);
    expect(restarted.record()!.sessions).toEqual([]);
  });

  test('a claim of divergence that is not backed by the pairing ends nothing', async () => {
    const { host, phone } = await paired();
    const stored = phone.pairing()!;
    const outsider = host.dial();
    await outsider.say({ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey: kit.hex(kit.publicKey(new Uint8Array(randomBytes(32)))) });
    await outsider.say({ type: 'session.resume.diverged', protocolVersion: VERSION, proof: randomBytes(32).toString('hex') });
    expect(outsider.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
  });
});

describe('a pairing from before this change', () => {
  test('keeps working for a page that has not been reloaded yet', async () => {
    const directory = temporary();
    const { host, old, token } = await olderPairing();
    old.hangUp();
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([false]);
    const again = host.dial();
    await again.say({ type: 'session.restore', protocolVersion: VERSION, sessionToken: token });
    expect(again.sent.map(frame => frame.type)).toEqual(['session.restored']);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    // Still unbound, and still the record an older app reads.
    const record = host.record()!;
    expect(record.sessions.map((session: Frame) => 'binding' in session)).toEqual([false]);
    writeRemoteControlLanRecord(directory, { schemaVersion: 1, bindAddress: record.bindAddress, port: record.port, sessions: record.sessions });
    expect(JSON.parse(readFileSync(remoteControlLanRecordPath(directory), 'utf8')).schemaVersion).toBe(1);
  });

  test('is upgraded on the first reload without sending its token, and the token alone then opens nothing', async () => {
    const { host, network, phone, token, old } = await olderPairing();
    old.hangUp();
    const reloaded = tab(network, phone);
    await reloaded.open();
    expect(reloaded.status()).toBe('연결됨');
    expect(reloaded.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.proof']);
    expect(JSON.stringify(reloaded.sent()).includes(token)).toBe(false);
    // The same session, not a new pairing: the operator still sees the phone they approved.
    expect(reloaded.sessionToken()).toBe(token);
    expect(host.server.status().sessions).toHaveLength(1);

    const stored = phone.pairing()!;
    expect(stored).toMatchObject({ token, generation: 1, next: null, hostKey: Buffer.from(host.identity.publicKey).toString('hex') });
    expect(phone.local.has(LEGACY_KEY)).toBe(false);
    expect(host.bindings()).toEqual([{ handle: stored.handle, secret: stored.secret, generation: 1, lineage: stored.lineage }]);
    expectNoSecret([...reloaded.sent(), ...reloaded.heard()], secretsOf(stored));

    // What every listener on this network has seen so far is now only an identifier.
    const byToken = host.dial();
    await byToken.say({ type: 'session.restore', protocolVersion: VERSION, sessionToken: token });
    expect(byToken.sent.map(frame => frame.type === 'error' ? frame.code : frame.type)).toEqual(['SESSION_EXPIRED']);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(reloaded.status()).toBe('연결됨');

    const next = tab(network, phone);
    await next.open();
    expect(next.status()).toBe('연결됨');
    expect(phone.pairing()!.generation).toBe(2);
  });

  test('is upgraded the same way after the Mac restarted from a version 1 record', async () => {
    const directory = temporary();
    const { host, wire, network, phone, token } = await olderPairing();
    const record = host.record()!;
    writeRemoteControlLanRecord(directory, { schemaVersion: 1, bindAddress: record.bindAddress, port: record.port, sessions: record.sessions });
    host.server.stop({ keepRecord: true });
    const restarted = mac({ restore: { sessions: readRemoteControlLanRecord(directory)!.sessions } });
    network.answer = restarted.answer(wire);
    const reloaded = tab(network, phone);
    await reloaded.open();
    expect(reloaded.status()).toBe('연결됨');
    expect(reloaded.sessionToken()).toBe(token);
    expect(restarted.bindings()[0]).toMatchObject({ generation: 1 });
  });

  test('that a device at the address answers for gives that device no token', async () => {
    const { network, wire, phone, token } = await olderPairing();
    const taker = standIn(wire, (frame, reply) => {
      if (frame.type === 'session.resume') reply({ type: 'session.resume.challenge', generation: 0, hostKey: kit.hex(createRemoteControlLanEphemeralKey().publicKey), hostEphemeral: kit.hex(createRemoteControlLanEphemeralKey().publicKey), identityProof: randomBytes(32).toString('hex'), proof: randomBytes(32).toString('hex') });
    });
    network.answer = taker.answer;
    const reloaded = tab(network, phone);
    await reloaded.open();
    expect(reloaded.status()).not.toBe('연결됨');
    expect(JSON.stringify(taker.seen).includes(token)).toBe(false);
    // It may be able to make the phone give the old pairing up (the older page did that on any refusal), but the
    // token stays on the phone and the phone does not treat the device as its Mac.
    expect(reloaded.sessionToken()).toBe('');
    expect(phone.pairing()).toBeNull();
  });

  // Known and written down (docs/claude/remote-lan.md): the upgrade derives the handle and the lineage key from the
  // session token, and that token still travels in every later session.restored and action.request. So for the rest
  // of that session's life anyone who hears it can report "a second holder" and have the Mac end the session. They
  // cannot take it over: the secret has moved on and was never sent.
  test('after its upgrade can still be ended by anyone who hears its token, for as long as that session lasts', async () => {
    const { host, network, phone, token, old } = await olderPairing();
    old.hangUp();
    const reloaded = tab(network, phone);
    await reloaded.open();
    const heard = reloaded.heard().find(frame => frame.type === 'session.restored')!.sessionToken as string;
    expect(heard).toBe(token);
    const derived = kit.legacyBinding(heard);
    expect({ handle: derived.handle, lineage: kit.hex(derived.lineage) }).toEqual({ handle: phone.pairing()!.handle, lineage: phone.pairing()!.lineage });
    expect(kit.hex(derived.secret)).not.toBe(phone.pairing()!.secret);

    const listener = await rawResume(host, derived.handle);
    // Taking the session over needs the current secret: the one from the token is a generation old.
    const takeover = await rawResume(host, derived.handle);
    await takeover.caller.say({ type: 'session.resume.proof', protocolVersion: VERSION, proof: kit.hex(takeover.keysFor(derived.secret, derived.lineage).clientProof!) });
    expect(takeover.caller.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    // Ending it needs only the lineage.
    await listener.caller.say({ type: 'session.resume.diverged', protocolVersion: VERSION, proof: kit.hex(listener.keysFor(null, derived.lineage).divergedProof!) });
    expect(listener.caller.sent.at(-1)!.type).toBe('session.resume.revoked');
    await network.wire.settle();
    expect(host.server.status().sessions).toHaveLength(0);
    expect(host.events.map(event => event.kind)).toEqual(['session-diverged']);
    expect(reloaded.said).toContain(LAN_BINDING_REVOKED_REASON);
    expect(phone.pairing()).toBeNull();
  });

  test('whereas a pairing made by this page gives a listener nothing to end it with', async () => {
    const { host, phone, first } = await paired();
    const derived = kit.legacyBinding(first.sessionToken());
    expect(derived.handle).not.toBe(phone.pairing()!.handle);
    const listener = await rawResume(host, phone.pairing()!.handle);
    await listener.caller.say({ type: 'session.resume.diverged', protocolVersion: VERSION, proof: kit.hex(listener.keysFor(null, derived.lineage).divergedProof!) });
    expect(listener.caller.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
  });

  // Also known: until the phone's page has upgraded it, the token is the whole credential, as it was before this
  // change. Whoever holds it can be the one who upgrades. What happens next depends on what the real phone runs.
  test('upgraded first by someone who took the token: a client on the older messages is refused, and the taker keeps the session', async () => {
    const { host, token, old } = await olderPairing();
    old.hangUp();
    const derived = kit.legacyBinding(token);
    const taker = await rawResume(host, derived.handle);
    await taker.caller.say({ type: 'session.resume.proof', protocolVersion: VERSION, proof: kit.hex(taker.keysFor(derived.secret, derived.lineage).clientProof!) });
    expect(taker.caller.sent.at(-1)!.type).toBe('session.restored');
    expect(host.bindings()[0].generation).toBe(1);

    // The phone on the older page, or the older native client, comes back the only way it knows.
    const real = host.dial();
    await real.say({ type: 'session.restore', protocolVersion: VERSION, sessionToken: token });
    expect(real.sent.map(frame => frame.type === 'error' ? frame.code : frame.type)).toEqual(['SESSION_EXPIRED']);
    expect(real.closed).toEqual([{ code: 1008, reason: 'SESSION_EXPIRED' }]);
    // It is told to scan again; nothing tells the Mac there are two, and the taker stays connected.
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
  });

  test('upgraded first by someone who took the token: the real phone on this page ends it for both', async () => {
    const { host, network, wire, phone, token, old } = await olderPairing();
    old.hangUp();
    const taker = tab(network, browser({ [LEGACY_KEY]: token }));
    await taker.open();
    expect(taker.status()).toBe('연결됨');
    const real = tab(network, phone);
    await real.open();
    expect(real.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(real.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(phone.local.has(LEGACY_KEY)).toBe(false);
    await wire.settle();
    expect(taker.heard().at(-1)).toEqual({ type: 'session.closed', reason: LAN_BINDING_REVOKED_REASON });
    expect(host.server.status().sessions).toHaveLength(0);
    expect(host.events.map(event => event.kind)).toEqual(['session-diverged']);
  });

  test('that the Mac no longer holds costs one scan, and the phone says why', async () => {
    const { host, network, phone } = await olderPairing();
    host.server.revokeAllSessions();
    const reloaded = tab(network, phone);
    await reloaded.open();
    expect(reloaded.status()).toBe('연결 종료');
    expect(reloaded.notice()).toBe(LAN_BINDING_NOTICES.unknown);
    expect(phone.local.has(LEGACY_KEY)).toBe(false);
    const rescanned = tab(network, phone, host.newQr());
    await rescanned.open();
    expect(rescanned.status()).toBe('연결됨');
  });
});

describe('a session the Mac ended', () => {
  test('while the phone was away: the Mac proves it is the one saying so, and the phone lets go', async () => {
    const { host, network, wire, phone, first } = await paired();
    first.sockets[0]!.closedByHost(1006, '');
    host.server.revokeSession(host.server.status().sessions[0]!.id);
    await wire.settle();
    const back = tab(network, phone);
    await back.open();
    expect(back.heard().map(frame => frame.type)).toEqual(['session.resume.unknown']);
    expect(back.status()).toBe('연결 종료');
    expect(back.notice()).toBe(LAN_BINDING_NOTICES.unknown);
    expect(phone.pairing()).toBeNull();
  });

  test('while the phone was connected: as before', async () => {
    const { host, wire, phone, first } = await paired();
    host.server.revokeSession(host.server.status().sessions[0]!.id);
    await wire.settle();
    expect(first.status()).toBe('연결 종료');
    expect(first.said).toContain('Mac에서 이 원격 제어 연결을 해제했습니다.');
    expect(phone.pairing()).toBeNull();
  });
});

describe('a Mac that does not answer', () => {
  // Five attempts with nobody proving anything: a sleeping Mac does this, and so does any device at the address that
  // drops the connection. A closed socket is not a revoked session, and neither are five of them.
  test('five unanswered reconnects stop the retrying and keep a pairing pinned to the Mac', async () => {
    const { host, network, wire, phone, first } = await paired();
    const stored = phone.local.get(BINDING_KEY)!;
    const silent = standIn(wire, (_frame, _reply, close) => close(1006, ''));
    network.answer = silent.answer;
    first.sockets[0]!.closedByHost(1006, '');
    await wire.settle();
    let attempts = 0;
    while (attempts < 12 && (await first.retry()) > 0) attempts += 1;
    expect(attempts).toBe(5);
    expect(first.status()).toBe('연결 실패');
    expect(first.notice()).toBe(LAN_BINDING_NOTICES.unreachable);
    expect(first.notice()).toContain('저장된 연결 정보는 지우지 않았습니다');
    // Nothing more is scheduled, and what the device was shown is an identifier and five one-time public keys.
    expect(await first.retry()).toBe(0);
    expect(silent.seen.map(frame => frame.type)).toEqual(Array(5).fill('session.resume'));
    expectNoSecret(silent.seen, [...secretsOf(JSON.parse(stored)), JSON.parse(stored).token]);
    expect(phone.local.get(BINDING_KEY)).toBe(stored);

    // The Mac wakes up: reloading the page is all it takes.
    network.answer = host.answer(wire);
    const back = tab(network, phone);
    await back.open();
    expect(back.status()).toBe('연결됨');
    expect(phone.pairing()).toMatchObject({ generation: 2, next: null });
    expect(host.events).toEqual([]);
  });

  test('the same for a pairing this page holds only in memory', async () => {
    const { host, network, wire } = scene();
    const phone = browser();
    phone.refuseWrites = true;
    const only = tab(network, phone, host.qr());
    await only.open();
    expect(only.status()).toBe('연결됨');
    network.answer = standIn(wire, (_frame, _reply, close) => close(1006, '')).answer;
    only.sockets[0]!.closedByHost(1006, '');
    await wire.settle();
    while ((await only.retry()) > 0) { /* until the page gives up */ }
    expect(only.notice()).toBe(LAN_BINDING_NOTICES.unreachable);
    expect(host.server.status().sessions).toHaveLength(1);
  });

  test('a token an older page left, not yet upgraded, is given up after five as it always was', async () => {
    const { host, network, wire, phone, old, token } = await olderPairing();
    old.hangUp();
    network.answer = standIn(wire, (_frame, _reply, close) => close(1006, '')).answer;
    const reloaded = tab(network, phone);
    await reloaded.open();
    let attempts = 0;
    while (attempts < 12 && (await reloaded.retry()) > 0) attempts += 1;
    expect(attempts).toBe(5);
    expect(reloaded.status()).toBe('연결 실패');
    expect(reloaded.notice()).toBe('여러 번 재연결을 시도했지만 Mac에 연결할 수 없습니다. QR을 다시 스캔하세요.');
    expect(phone.local.has(LEGACY_KEY)).toBe(false);
    // The Mac still holds that session; it was the phone that let go, as before this change.
    expect(host.server.status().sessions).toHaveLength(1);
    void token;
  });
});

describe('a device at the address that passes frames on to the Mac', () => {
  const garbage = () => randomBytes(32).toString('hex');

  // Not addressed by this change, and written down as such (docs/claude/remote-lan.md): the proofs say who the two
  // ends are, not which connection they are on. A device in the path that changes nothing ends up holding the
  // connection the Mac attached the session to, and what follows on it is in the clear.
  test('unchanged, it ends up holding the attached connection: for a reconnect and for a pairing', async () => {
    const { host, network, wire, phone } = await paired();
    const injected = '11111111-1111-4111-8111-111111111111';
    const middle = relay(host, wire, { toPhone: frame => frame.actionId === injected ? null : frame });
    network.answer = middle.answer;
    const victim = tab(network, phone);
    await victim.open();
    expect(victim.status()).toBe('연결됨');
    const restored = middle.fromMac().find(frame => frame.type === 'session.restored')!;
    // Its own request on its own connection to the Mac, with the token it read on the way.
    middle.upstreams.at(-1)!.toHost(JSON.stringify({ type: 'action.request', protocolVersion: VERSION, sessionToken: restored.sessionToken, actionId: injected, action: 'projects.list', page: 0 }));
    await wire.settle();
    expect(middle.fromMac().at(-1)).toMatchObject({ type: 'action.result', actionId: injected, ok: true });
    // It still cannot come back by itself: it never saw a secret, and a later reconnect needs one.
    expectNoSecret(middle.seen.map(entry => entry.frame), secretsOf(phone.pairing()));

    const fresh = scene();
    const between = relay(fresh.host, fresh.wire);
    fresh.network.answer = between.answer;
    const scanned = tab(fresh.network, browser(), fresh.host.qr());
    await scanned.open();
    expect(scanned.status()).toBe('연결됨');
    expect(between.fromMac().map(frame => frame.type)).toEqual(['pairing.challenge', 'pairing.accept', 'session.ready']);
  });

  // What it cannot do is make the phone speak against its own pairing. The Mac's identity proof covers the whole
  // challenge, so a challenge changed on the way is not the Mac's statement, and the phone reports nothing on it.
  test('changing any part of the Mac\'s challenge reads as "not the Mac": no claim of a copy, nothing ended', async () => {
    const changes: [string, (frame: Frame) => Frame][] = [
      ['the proof', frame => ({ ...frame, proof: garbage() })],
      ['one bit of the proof', frame => ({ ...frame, proof: (frame.proof[0] === '0' ? '1' : '0') + frame.proof.slice(1) })],
      ['the generation, to one the phone does not hold', frame => ({ ...frame, generation: frame.generation + 5 })],
      ['the generation, to the one before', frame => ({ ...frame, generation: frame.generation - 1 })],
      ['the identity proof', frame => ({ ...frame, identityProof: garbage() })],
      ['the one-time key', frame => ({ ...frame, hostEphemeral: kit.hex(createRemoteControlLanEphemeralKey().publicKey) })],
      ['the Mac key', frame => ({ ...frame, hostKey: kit.hex(createRemoteControlLanEphemeralKey().publicKey) })],
    ];
    for (const [name, change] of changes) {
      const { host, network, wire, phone } = await paired();
      const stored = phone.local.get(BINDING_KEY)!;
      network.answer = relay(host, wire, { toPhone: frame => frame.type === 'session.resume.challenge' ? change(frame) : frame }).answer;
      const victim = tab(network, phone);
      await victim.open();
      expect({ name, sent: victim.sent().map(frame => frame.type) }).toEqual({ name, sent: ['session.resume'] });
      expect({ name, status: victim.status(), notice: victim.notice() }).toEqual({ name, status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost });
      expect({ name, kept: phone.local.get(BINDING_KEY) === stored }).toEqual({ name, kept: true });
      expect({ name, sessions: host.server.status().sessions.length, events: host.events }).toEqual({ name, sessions: 1, events: [] });
      // And once the device is out of the way the phone is simply back.
      network.answer = host.answer(wire);
      const back = tab(network, phone);
      await back.open();
      expect({ name, status: back.status() }).toEqual({ name, status: '연결됨' });
    }
  });

  test('a real copy is still caught through it, because that challenge is the Mac\'s own', async () => {
    const { host, network, wire, phone } = await paired();
    const stolen = phone.copy();
    const moved = tab(network, phone);
    await moved.open();
    network.answer = relay(host, wire).answer;
    const behind = tab(network, stolen);
    await behind.open();
    expect(behind.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(behind.heard().map(frame => frame.type)).toEqual(['session.resume.challenge', 'session.resume.revoked']);
    expect(behind.notice()).toBe(LAN_BINDING_NOTICES.revoked);
    expect(stolen.pairing()).toBeNull();
    expect(host.events.map(event => event.kind)).toEqual(['session-diverged']);
    expect(host.server.status().sessions).toHaveLength(0);
  });

  test('it cannot answer the phone\'s report itself: only the Mac that was told can say the pairing is over', async () => {
    for (const answer of [{}, { proof: garbage() }, { proof: 7 }] as Frame[]) {
      const { host, network, wire, phone } = await paired();
      const stolen = phone.copy();
      const moved = tab(network, phone);
      await moved.open();
      const stored = stolen.local.get(BINDING_KEY)!;
      // The report is kept from the Mac, and the phone is told what the Mac would have said.
      network.answer = relay(host, wire, {
        toMac: (frame, tellPhone) => {
          if (frame.type !== 'session.resume.diverged') return frame;
          tellPhone({ type: 'session.resume.revoked', ...answer });
          return null;
        },
      }).answer;
      const behind = tab(network, stolen);
      await behind.open();
      expect(behind.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
      expect({ answer, status: behind.status(), notice: behind.notice() }).toEqual({ answer, status: 'Mac 확인 실패', notice: LAN_BINDING_NOTICES.wrongHost });
      expect(stolen.local.get(BINDING_KEY)).toBe(stored);
      expect(host.server.status().sessions).toHaveLength(1);
      expect(host.events).toEqual([]);
    }
  });

  // An older page's token being upgraded has no pinned key, so nothing vouches for the challenge. There the phone
  // only reports a copy for a generation it does not hold; and a report made on a changed challenge does not match
  // what the Mac sent, so the Mac refuses it.
  test('for a pairing being upgraded: a wrong proof is no report, and a report on a changed generation is refused by the Mac', async () => {
    const wrongProof = await olderPairing();
    wrongProof.old.hangUp();
    wrongProof.network.answer = relay(wrongProof.host, wrongProof.wire, { toPhone: frame => frame.type === 'session.resume.challenge' ? { ...frame, proof: garbage() } : frame }).answer;
    const one = tab(wrongProof.network, wrongProof.phone);
    await one.open();
    expect(one.sent().map(frame => frame.type)).toEqual(['session.resume']);
    expect(one.notice()).toBe(LAN_BINDING_NOTICES.wrongHost);
    expect(wrongProof.phone.local.get(LEGACY_KEY)).toBe(wrongProof.token);
    expect(wrongProof.host.server.status().sessions).toHaveLength(1);
    expect(wrongProof.host.events).toEqual([]);

    const wrongGeneration = await olderPairing();
    wrongGeneration.old.hangUp();
    wrongGeneration.network.answer = relay(wrongGeneration.host, wrongGeneration.wire, { toPhone: frame => frame.type === 'session.resume.challenge' ? { ...frame, generation: 7 } : frame }).answer;
    const two = tab(wrongGeneration.network, wrongGeneration.phone);
    await two.open();
    expect(two.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.diverged']);
    expect(two.heard().at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(two.status()).toBe('연결 오류');
    expect(wrongGeneration.phone.local.get(LEGACY_KEY)).toBe(wrongGeneration.token);
    expect(wrongGeneration.host.server.status().sessions).toHaveLength(1);
    expect(wrongGeneration.host.events).toEqual([]);
    // Left alone, the same phone upgrades as usual.
    wrongGeneration.network.answer = wrongGeneration.host.answer(wrongGeneration.wire);
    const three = tab(wrongGeneration.network, wrongGeneration.phone);
    await three.open();
    expect(three.status()).toBe('연결됨');
  });
});

describe('a browser that keeps less', () => {
  test('local storage refused: the pairing lives in the tab, moves on with each reload of it, and no other tab has it', async () => {
    const { host, network } = scene();
    const phone = browser();
    phone.refuseLocalWrites = true;
    const first = tab(network, phone, host.qr());
    await first.open();
    expect(first.status()).toBe('연결됨');
    expect(phone.local.size).toBe(0);
    expect(JSON.parse(first.session.get(BINDING_KEY)!)).toMatchObject({ generation: 1, next: null });

    const reloaded = tab(network, phone, '', first.session);
    await reloaded.open();
    expect(reloaded.sent().map(frame => frame.type)).toEqual(['session.resume', 'session.resume.proof']);
    expect(reloaded.status()).toBe('연결됨');
    expect(phone.local.size).toBe(0);
    expect(JSON.parse(first.session.get(BINDING_KEY)!)).toMatchObject({ generation: 2, next: null, secret: host.bindings()[0].secret });

    const elsewhere = tab(network, phone);
    await elsewhere.open();
    expect(elsewhere.status()).toBe('QR 필요');
    expect(elsewhere.sockets).toHaveLength(0);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
  });

  test('nothing can be stored at all: paired for as long as the page stays open, reconnecting from memory', async () => {
    const { host, network, wire } = scene();
    const phone = browser();
    phone.refuseWrites = true;
    const only = tab(network, phone, host.qr());
    await only.open();
    expect(only.status()).toBe('연결됨');
    for (const generation of [2, 3]) {
      only.sockets.at(-1)!.closedByHost(1006, '');
      await wire.settle();
      expect(await only.retry()).toBe(1);
      expect({ generation, status: only.status() }).toEqual({ generation, status: '연결됨' });
      expect(host.bindings()[0].generation).toBe(generation);
    }
    expect(phone.local.size + only.session.size).toBe(0);
    expect(host.events).toEqual([]);
    // A reload has nothing to come back with: one new QR, which is what such a browser always cost.
    const reloaded = tab(network, phone, '', only.session);
    await reloaded.open();
    expect(reloaded.status()).toBe('QR 필요');
  });
});

describe('version combinations', () => {
  test('this page with an older Mac: no fallback to sending the token, and the reason is on screen', async () => {
    const { network, wire, phone } = await paired();
    const stored = phone.local.get(BINDING_KEY)!;
    const old = olderMac(wire);
    network.answer = old.answer;

    const reconnecting = tab(network, phone);
    await reconnecting.open();
    expect(reconnecting.heard().map(frame => frame.code)).toEqual(['ACTION_NOT_ALLOWED']);
    expect(reconnecting.status()).toBe('Mac 확인 실패');
    expect(reconnecting.notice()).toBe(LAN_BINDING_NOTICES.olderMac);
    expect(phone.local.get(BINDING_KEY)).toBe(stored);

    const qr = randomBytes(32).toString('base64url');
    const pairing = tab(network, browser(), qr);
    await pairing.open();
    expect(pairing.status()).toBe('Mac 확인 실패');
    expect(pairing.notice()).toBe(LAN_BINDING_NOTICES.olderMacPairing);

    // A phone that still holds an older page's token does not hand it over either.
    const legacy = randomBytes(32).toString('base64url');
    const holder = browser({ [LEGACY_KEY]: legacy });
    const upgrading = tab(network, holder);
    await upgrading.open();
    expect(upgrading.notice()).toBe(LAN_BINDING_NOTICES.olderMac);
    expect(holder.local.get(LEGACY_KEY)).toBe(legacy);

    const everything = JSON.stringify(old.seen);
    expect(old.seen.map(frame => frame.type)).toEqual(['session.resume', 'pairing.begin', 'session.resume']);
    expect(everything.includes(qr) || everything.includes(legacy) || everything.includes(JSON.parse(stored).token)).toBe(false);
  });

  test('the page has no code path that sends the older pairing or resume messages', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).not.toMatch(/type:\s*["']controller\.pair["']/);
    expect(REMOTE_CONTROL_MOBILE_JS).not.toMatch(/type:\s*["']session\.restore["']/);
    expect(REMOTE_CONTROL_MOBILE_JS).not.toMatch(/token:\s*pairToken/);
    // Additions only: no existing message type was renamed or reused.
    const existing = ['controller.pair', 'session.restore', 'session.end', 'action.request', 'terminal.request', 'session.ready', 'session.restored', 'session.closed', 'action.result', 'terminal.result', 'error'];
    for (const type of [...LAN_BINDING_CLIENT_TYPES, ...LAN_BINDING_HOST_TYPES]) expect(existing).not.toContain(type);
  });

  test('an older page with this Mac: the older messages still pair and resume', async () => {
    const { host } = scene();
    const old = host.dial();
    await old.say({ type: 'controller.pair', protocolVersion: VERSION, token: host.qr() });
    const token = old.sent.find(frame => frame.type === 'session.ready')!.sessionToken as string;
    old.hangUp();
    const again = host.dial();
    await again.say({ type: 'session.restore', protocolVersion: VERSION, sessionToken: token });
    expect(again.sent.map(frame => frame.type)).toEqual(['session.restored']);
    await again.say({ type: 'session.end', protocolVersion: VERSION, sessionToken: token });
    expect(host.server.status().sessions).toHaveLength(0);
  });
});

describe('the Mac\'s side of the handshake', () => {
  test('host.hello proves the key, and the QR while one is on screen', async () => {
    const { host } = scene();
    const privateKey = new Uint8Array(randomBytes(32));
    const clientKey = kit.publicKey(privateKey);
    const asker = host.dial();
    await asker.say({ type: 'host.hello', protocolVersion: VERSION, clientKey: kit.hex(clientKey) });
    const answer = asker.sent[0]!;
    expect(Object.keys(answer).sort()).toEqual(['hostKey', 'pairingProof', 'proof', 'type']);
    expect(answer.type).toBe('host.identity');
    const hostKey = kit.unhex(answer.hostKey, 32)!;
    expect(kit.hex(hostKey)).toBe(Buffer.from(host.identity.publicKey).toString('hex'));
    const shared = kit.x25519(privateKey, hostKey)!;
    expect(answer.proof).toBe(kit.hex(kit.identityProof(clientKey, hostKey, shared)));
    const digest = kit.sha256(kit.utf8(host.qr()));
    expect(answer.pairingProof).toBe(kit.hex(kit.identityPairingProof(kit.pairingKey(digest), clientKey, hostKey, shared)));
    // Asking pairs nothing and spends nothing.
    expect(host.server.status().sessions).toHaveLength(0);
    const owner = host.dial();
    await owner.say({ type: 'controller.pair', protocolVersion: VERSION, token: host.qr() });
    expect(owner.sent.some(frame => frame.type === 'session.ready')).toBe(true);
    // No QR pending now: the key is still proved, the QR part is absent.
    await asker.say({ type: 'host.hello', protocolVersion: VERSION, clientKey: kit.hex(clientKey) });
    expect(asker.sent[1]).toMatchObject({ type: 'host.identity', proof: answer.proof, pairingProof: null });
  });

  test('two proofs for one generation: the first is restored, the second is told, and the session stays', async () => {
    const { host, phone } = await paired();
    const stored = phone.pairing()!;
    /** A raw client holding the stored pairing: it asks to resume and works out its proof for the challenge it gets. */
    const resume = async () => {
      const caller = host.dial();
      const privateKey = new Uint8Array(randomBytes(32));
      const clientKey = kit.publicKey(privateKey);
      await caller.say({ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey: kit.hex(clientKey) });
      const challenge = caller.sent.find(frame => frame.type === 'session.resume.challenge')!;
      const hostKey = kit.unhex(challenge.hostKey, 32)!;
      const hostEphemeral = kit.unhex(challenge.hostEphemeral, 32)!;
      const keys = kit.resumeKeys(kit.unhex(stored.secret, 32), kit.unhex(stored.lineage, 32), stored.handle, challenge.generation, clientKey, hostEphemeral, hostKey, kit.x25519(privateKey, hostKey)!, kit.x25519(privateKey, hostEphemeral)!);
      return { caller, challenge, prove: () => caller.say({ type: 'session.resume.proof', protocolVersion: VERSION, proof: kit.hex(keys.clientProof!) }) };
    };
    const first = await resume();
    const second = await resume();
    expect([first.challenge.generation, second.challenge.generation]).toEqual([1, 1]);
    await first.prove();
    expect(first.caller.sent.at(-1)).toMatchObject({ type: 'session.restored', sessionToken: stored.token });
    await second.prove();
    expect(second.caller.sent.at(-1)).toMatchObject({ type: 'error', code: 'RESUME_SUPERSEDED' });
    expect(second.caller.closed).toEqual([{ code: 1008, reason: 'RESUME_SUPERSEDED' }]);
    // The refusal ended nothing: the first is still attached, on the next generation, and nothing was reported.
    expect(host.bindings()[0].generation).toBe(2);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.events).toEqual([]);
    // And the same proof again, after the fact, is no better.
    const third = await resume();
    expect(third.challenge.generation).toBe(2);
    await third.prove();
    expect(third.caller.sent.at(-1)).toMatchObject({ type: 'error', code: 'INVALID_SESSION_PROOF' });
    expect(host.bindings()[0].generation).toBe(2);
  });

  test('malformed or out-of-order handshake frames are refused and end no session', async () => {
    const { host, phone } = await paired();
    const stored = phone.pairing()!;
    const clientKey = kit.hex(kit.publicKey(new Uint8Array(randomBytes(32))));
    const refused: [string, Frame[], string][] = [
      ['another protocol version', [{ type: 'session.resume', protocolVersion: 'agentstoz-local-v0', handle: stored.handle, clientKey }], 'PROTOCOL_MISMATCH'],
      ['an extra key', [{ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey, sessionToken: stored.token }], 'INVALID_MESSAGE'],
      ['a handle that is not one', [{ type: 'session.resume', protocolVersion: VERSION, handle: stored.token, clientKey }], 'INVALID_MESSAGE'],
      ['a public key of the wrong size', [{ type: 'pairing.begin', protocolVersion: VERSION, clientKey: clientKey.slice(2) }], 'INVALID_MESSAGE'],
      ['a point that makes the shared secret zero', [{ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey: '00'.repeat(32) }], 'INVALID_MESSAGE'],
      ['a proof with no handshake before it', [{ type: 'session.resume.proof', protocolVersion: VERSION, proof: '00'.repeat(32) }], 'INVALID_MESSAGE'],
      ['a pairing proof answering a resume', [{ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey }, { type: 'pairing.proof', protocolVersion: VERSION, proof: '00'.repeat(32) }], 'INVALID_MESSAGE'],
      ['two handshakes on one connection', [{ type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey }, { type: 'session.resume', protocolVersion: VERSION, handle: stored.handle, clientKey }], 'INVALID_MESSAGE'],
    ];
    for (const [name, frames, code] of refused) {
      const caller = host.dial();
      for (const frame of frames) await caller.say(frame);
      expect({ name, code: caller.sent.at(-1)?.code, closed: caller.closed }).toEqual({ name, code, closed: [{ code: 1008, reason: code }] });
    }
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.bindings()[0].generation).toBe(1);
    expect(host.events).toEqual([]);
  });

  test('a public key of small order is refused before anything is keyed with it, whichever message carries it', async () => {
    const { host, phone } = await paired();
    const handle = phone.pairing()!.handle;
    // RFC 7748's seven, then two of them written with the unused top bit set.
    const points = [
      '0000000000000000000000000000000000000000000000000000000000000000',
      '0100000000000000000000000000000000000000000000000000000000000000',
      'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
      '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
      'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
      'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
      'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
      '0000000000000000000000000000000000000000000000000000000000000080',
      '0100000000000000000000000000000000000000000000000000000000000080',
    ];
    host.newQr();
    for (const clientKey of points) {
      for (const frame of [
        { type: 'host.hello', protocolVersion: VERSION, clientKey },
        { type: 'pairing.begin', protocolVersion: VERSION, clientKey },
        { type: 'session.resume', protocolVersion: VERSION, handle, clientKey },
      ]) {
        const caller = host.dial();
        await caller.say(frame);
        expect({ clientKey, type: frame.type, sent: caller.sent, closed: caller.closed }).toEqual({
          clientKey, type: frame.type,
          sent: [{ type: 'error', code: 'INVALID_MESSAGE', message: '원격 제어 메시지가 올바르지 않습니다.' }],
          closed: [{ code: 1008, reason: 'INVALID_MESSAGE' }],
        });
      }
    }
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);
    expect(host.bindings()[0].generation).toBe(1);
    expect(host.events).toEqual([]);
  });

  test('past the cap on open connections a socket is closed before it says anything, and that ends nothing', async () => {
    const { host, network, phone } = await paired();
    const stored = phone.local.get(BINDING_KEY)!;
    // The phone's own connection and seven more are the eight allowed.
    const held = Array.from({ length: 7 }, () => host.dial());
    expect(held.flatMap(caller => caller.closed)).toEqual([]);
    const ninth = host.dial();
    expect(ninth.closed).toEqual([{ code: 1008, reason: 'too many connections' }]);
    expect(ninth.sent).toEqual([]);
    expect(host.server.status().sessions.map(session => session.connected)).toEqual([true]);

    // The phone's own reload meets the same close. A 1008 with nothing proved is not the Mac ending the pairing:
    // the page says it could not confirm the Mac, and keeps what it has.
    const crowded = tab(network, phone);
    await crowded.open();
    expect(crowded.heard()).toEqual([]);
    expect(crowded.status()).toBe('Mac 확인 실패');
    expect(crowded.notice()).toBe(LAN_BINDING_NOTICES.wrongHost);
    expect(phone.local.get(BINDING_KEY)).toBe(stored);
    expect(host.server.status().sessions).toHaveLength(1);

    for (const caller of held) caller.hangUp();
    const back = tab(network, phone);
    await back.open();
    expect(back.status()).toBe('연결됨');
    expect(host.events).toEqual([]);
  });

  test('a stored session whose binding does not parse is not brought back as a token-only session', () => {
    const token = randomBytes(32).toString('base64url');
    const now = Date.parse('2026-11-24T03:00:00.000Z');
    const session = { sessionToken: token, createdAt: now - 1_000, lastActiveAt: now - 1_000, pairedAt: '2026-11-24T02:59:59.000Z' };
    expect(mac({ restore: { sessions: [session] } }).server.status().sessions).toHaveLength(1);
    const broken = { ...session, binding: { handle: 'ab'.repeat(16), secret: 'short', generation: 1, lineage: 'cd'.repeat(32) } };
    expect(mac({ restore: { sessions: [broken as never] } }).server.status().sessions).toHaveLength(0);
  });
});
