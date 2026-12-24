/**
 * The Screen-registered Workroom end to end, across the three streams (integration of C2–C9):
 *
 * 1. The Mac listener answers the phone's **exact bytes** from the shared vectors — the same file the Swift phone core
 *    (`bun run test:ios`, ScreenWorkroomDirectChecks) is held to — and asks the Screen CLI with exactly the stdin the Swift
 *    Screen app (`bun run test:screen-control`, ScreenWorkroomTests) is held to, reading exactly what that CLI prints. So the
 *    phone's hello, precheck and Face ID authorize frames open a session on the real listener, and the listener's challenge,
 *    precheck answer and `authorized` are the bytes the phone checks.
 * 2. The bundled portal's transport, over a phone bridge that speaks contract (b), reaches the real listener, the in-memory
 *    relay and the real screen-bound agent: every RPC name and params pass the listener's parsers, every result passes the
 *    portal's, and the portal's relay controller comes online and runs an action as `screen:<deviceFp>`.
 *
 * No socket, no Supabase, no Screen app: the Screen CLI is replaced by a runner that answers as the vectors say (part 1) or
 * signs with the vectors' Mac key (part 2). Deterministic randomness enters only through the host's test seam.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RemoteControlInternetAgent } from '../src/remoteControlInternetAgent';
import { RemoteControlRelayController } from '../src/remoteControlRelayController';
import {
  buildRemoteControlRelayPairingUrl,
  decodeRemoteControlRelayBase64Url,
  encodeRemoteControlRelayBase64Url,
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
} from '../src/remoteControlRelayContract';
import { exportRemoteControlRelayPublicKey, generateRemoteControlRelayKeyPair } from '../src/remoteControlRelayCrypto';
import {
  RemoteControlScreenDirectTransport,
  ScreenWorkroomBridge,
  screenDirectPairingUrl,
  type ScreenWorkroomBridgePort,
} from '../src/remoteControlScreenDirectTransport';
import { ScreenDirectRelayTransport } from '../src/screenDirectRelayTransport';
import {
  SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG,
  SCREEN_WORKROOM_CLI_VERDICT_FLAG,
  type ScreenWorkroomNote,
} from '../src/screenWorkroomDirectContracts';
import {
  deriveScreenWorkroomChannelKeys,
  generateScreenWorkroomEphemeral,
  importScreenWorkroomEphemeral,
  parseScreenWorkroomChallenge,
  screenWorkroomAuthorityBytes,
  screenWorkroomHostStatementBytesFromHash,
  verifyScreenWorkroomChallenge,
  ScreenWorkroomDirectChannel,
} from '../src/screenWorkroomDirectProtocol';
import { ScreenWorkroomGrantStore } from '../src/screenWorkroomGrantStore';
import {
  ScreenWorkroomHost,
  type ScreenWorkroomAgentPort,
  type ScreenWorkroomConnection,
  type ScreenWorkroomSocket,
} from '../src/screenWorkroomListener';
import { ScreenWorkroomOracle, type ScreenWorkroomCliRun } from '../src/screenWorkroomOracle';

const vectors = JSON.parse(await Bun.file(join(import.meta.dir, 'fixtures/screen-workroom-direct-vectors.json')).text());
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hexOf = (value: Uint8Array) => Buffer.from(value).toString('hex');
const b64u = encodeRemoteControlRelayBase64Url;
const utf8 = (text: string) => new TextEncoder().encode(text);
const MAC_FP: string = vectors.keys.macFingerprint;
const DEVICE_FP: string = vectors.keys.deviceFingerprint;
const ISSUED_AT: number = vectors.handshake.issuedAt;
const ORIGIN: string = vectors.handshake.origin;
const SCREEN_EXECUTABLE = '/Applications/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen';

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) { if (check()) return; await Bun.sleep(2); }
  throw new Error(`timed out waiting for ${what}`);
}

/** A P-256 signing key from a vector scalar (the Mac identity, the phone's Face ID key). */
async function signingKey(scalarHex: string, publicHex: string): Promise<CryptoKey> {
  const point = bytes(publicHex);
  return crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: b64u(bytes(scalarHex)), x: b64u(point.slice(1, 33)), y: b64u(point.slice(33, 65)), ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

async function sign(key: CryptoKey, data: Uint8Array): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new Uint8Array(data))));
}

class Socket implements ScreenWorkroomSocket {
  readonly texts: string[] = [];
  readonly frames: Uint8Array[] = [];
  closed: number | null = null;
  #text = 0;
  #frame = 0;
  sendText(text: string) { this.texts.push(text); }
  sendBinary(frame: Uint8Array) { this.frames.push(new Uint8Array(frame)); }
  close(code: number) { this.closed ??= code; }
  async nextText(): Promise<string> { await until(() => this.texts.length > this.#text, 'a text frame'); return this.texts[this.#text++]!; }
  async nextFrame(): Promise<Uint8Array> { await until(() => this.frames.length > this.#frame, 'a sealed frame'); return this.frames[this.#frame++]!; }
}

interface CliCall { flag: string; stdin: string }

function checkedScreen() {
  return async () => ({ ok: true as const, executable: SCREEN_EXECUTABLE });
}

function workdir(): { dir: string; done(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'screen-workroom-e2e-'));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe('the listener and the phone speak the same bytes (shared vectors)', () => {
  test('hello → challenge, precheck → ok, Face ID authorize → authorized, claim → session; the Screen CLI asked exactly as Screen reads', async () => {
    const work = workdir();
    try {
      const clock = { now: ISSUED_AT };
      const calls: CliCall[] = [];
      // The Screen CLI as the Swift ScreenWorkroomTests pin it: this stdin in, this stdout out — any other stdin fails it.
      const run: ScreenWorkroomCliRun = async input => {
        calls.push({ flag: input.flag, stdin: input.stdin });
        expect(input.executable).toBe(SCREEN_EXECUTABLE);
        if (input.flag === SCREEN_WORKROOM_CLI_VERDICT_FLAG && input.stdin === vectors.cli.verdictRequest) return { exitCode: 0, stdout: vectors.cli.verdictOutput };
        if (input.flag === SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG && input.stdin === vectors.cli.hostStatementInput) return { exitCode: 0, stdout: vectors.cli.hostStatementOutput };
        return { exitCode: 1, stdout: '' };
      };
      const oracle = new ScreenWorkroomOracle({ run, checkBinary: checkedScreen(), now: () => clock.now, setTimer: (() => 0) as never, clearTimer: () => {} });
      const hostKey = b64u(bytes(vectors.keys.hostKeyX963));
      const pairingSecret = JSON.parse(vectors.messages.authorized).pairing.pairingSecret as string;
      const ids = [JSON.parse(vectors.messages.authorized).pairing.pairingId as string, '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c'];
      // The agent's side of the relay with the vectors' host key (the real agent makes a random one).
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
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(pairingSecret)));
            const row = await relay.createPairing({ hostId, hostSecret, pairingSecretHash: hexOf(digest) });
            return { pairingUrl: url(row.pairingId, pairingSecret, row.expiresAt) };
          },
          pollNow: async () => {},
          status: () => ({ sessions: [] }),
          disable: async () => null,
        };
      };
      const notes: Array<{ sessionId: string; note: ScreenWorkroomNote }> = [];
      const host = new ScreenWorkroomHost({
        oracle, grants: new ScreenWorkroomGrantStore(work.dir, { now: () => clock.now }), createAgent, now: () => clock.now,
        note: event => { notes.push(event); },
        random: {
          ephemeral: () => importScreenWorkroomEphemeral(bytes(vectors.keys.hostEphPrivate)),
          resumeToken: () => new Uint8Array(32).fill(0x55),
          uuid: () => ids.shift()!,
        },
        setTimer: (() => 0) as never, clearTimer: () => {},
      });
      await host.bind(MAC_FP);
      expect(host.hostId).toBe(vectors.hostId.hostId);

      const socket = new Socket();
      const connection = host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' })!;
      expect(connection).not.toBeNull();
      // The phone (Swift ScreenWorkroomDirect.swift emits exactly these bytes for these keys).
      connection.receive(vectors.messages.hello);
      expect(await socket.nextText()).toBe(vectors.messages.challenge);
      expect(calls).toEqual([{ flag: SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG, stdin: vectors.cli.hostStatementInput }]);

      connection.receive(bytes(vectors.frames.phoneToMac[0].frame));
      expect(hexOf(await socket.nextFrame())).toBe(vectors.frames.macToPhone[0].frame);
      connection.receive(bytes(vectors.frames.phoneToMac[1].frame));
      expect(hexOf(await socket.nextFrame())).toBe(vectors.frames.macToPhone[1].frame);
      expect(calls.map(call => call.flag)).toEqual([SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG, SCREEN_WORKROOM_CLI_VERDICT_FLAG, SCREEN_WORKROOM_CLI_VERDICT_FLAG]);
      expect(calls.slice(1).every(call => call.stdin === vectors.cli.verdictRequest)).toBe(true);
      expect(socket.closed).toBeNull();

      // The channel goes on at counter 2 with the vectors' keys: the claim the portal sends through the phone opens the session.
      const phone = await ScreenWorkroomDirectChannel.create('phone', {
        phoneToMac: bytes(vectors.handshake.phoneToMacKey), macToPhone: bytes(vectors.handshake.macToPhoneKey),
      });
      for (const row of vectors.frames.phoneToMac) expect(hexOf(await phone.seal(utf8(row.plaintext)))).toBe(row.frame);
      for (const row of vectors.frames.macToPhone) expect(new TextDecoder().decode(await phone.open(bytes(row.frame)))).toBe(row.plaintext);
      const controllerPublicKey = b64u(bytes(vectors.keys.controllerKeyX963));
      connection.receive(await phone.seal(utf8(JSON.stringify({
        type: 'screen-workroom.rpc', id: 1, method: 'claim',
        params: { pairingId: JSON.parse(vectors.messages.authorized).pairing.pairingId, pairingSecret, controllerName: '아이폰 13 Pro Max', controllerPublicKey },
      }))));
      const claim = JSON.parse(new TextDecoder().decode(await phone.open(await socket.nextFrame())));
      expect(claim).toMatchObject({ type: 'screen-workroom.rpc.result', id: 1, ok: true, result: { hostId: vectors.hostId.hostId, hostPublicKey: hostKey } });
      const sessionId = claim.result.sessionId as string;
      expect(host.sessions().map(session => ({ sessionId: session.sessionId, deviceFp: session.deviceFp, name: session.name })))
        .toEqual([{ sessionId, deviceFp: DEVICE_FP, name: '아이폰 13 Pro Max' }]);
      // Contract (f): Screen hears the session opened at the first authorize.
      expect(notes).toEqual([{ sessionId, note: { kind: 'workroom-opened', deviceFp: DEVICE_FP, openedAt: ISSUED_AT, at: ISSUED_AT } }]);
      await host.dispose();
    } finally {
      work.done();
    }
  });
});

/**
 * The phone app's bridge (contract (b)) as the Swift ScreenWorkroomConnector speaks it, over the real listener: hello, the
 * challenge checked with the Mac key the phone registered, precheck, the Face ID authorize, then each `rpc` sealed and its
 * `rpc.result` turned into the bridge reply. The resume token stays here, never in a reply.
 */
class PhoneBridge implements ScreenWorkroomBridgePort {
  readonly posted: Array<Record<string, unknown>> = [];
  #link: { socket: Socket; channel: ScreenWorkroomDirectChannel; connection: ScreenWorkroomConnection } | null = null;
  #rpcs: Promise<unknown> = Promise.resolve();
  constructor(private readonly host: ScreenWorkroomHost, private readonly deviceKey: CryptoKey, private readonly clock: { now: number }) {}

  async postMessage(message: unknown): Promise<unknown> {
    const request = message as Record<string, unknown>;
    this.posted.push(request);
    if (request.op === 'open') return this.#open(request);
    // One RPC at a time on the channel, as the connector's `pending` table pairs each answer with its id.
    if (request.op === 'rpc') { const answer = this.#rpcs.then(() => this.#rpc(request)); this.#rpcs = answer.catch(() => {}); return answer; }
    if (request.op === 'close') return { v: 1, ok: true };
    return { v: 1, ok: false, error: { code: 'REMOTE_CONTROL_SCREEN_WORKROOM_BRIDGE_INVALID' } };
  }

  async #open(request: Record<string, unknown>): Promise<unknown> {
    const socket = new Socket();
    const connection = this.host.connect(socket, { origin: ORIGIN, source: '192.168.1.30' });
    if (!connection) return { v: 1, ok: false, reason: 'unreachable' };
    const ephemeral = await generateScreenWorkroomEphemeral();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const hello = { type: 'screen-workroom.hello' as const, v: 1 as const, screenFp: request.macFp as string, clientEph: b64u(ephemeral.publicKey), nonce: b64u(nonce) };
    connection.receive(JSON.stringify(hello));
    const challenge = parseScreenWorkroomChallenge(JSON.parse(await socket.nextText()));
    const { transcriptHash } = await verifyScreenWorkroomChallenge({
      hello, challenge, macPublicKey: bytes(vectors.keys.macPublicX963), dialedOrigin: ORIGIN, now: this.clock.now,
    });
    const channel = await ScreenWorkroomDirectChannel.create('phone', await deriveScreenWorkroomChannelKeys({
      privateKey: ephemeral.privateKey, peerPublicKey: decodeRemoteControlRelayBase64Url(challenge.hostEph), nonce, transcriptHash,
    }));
    const send = async (value: unknown) => { connection.receive(await channel.seal(utf8(JSON.stringify(value)))); };
    const read = async () => JSON.parse(new TextDecoder().decode(await channel.open(await socket.nextFrame())));
    await send({ type: 'screen-workroom.precheck', deviceFp: DEVICE_FP });
    const precheck = await read();
    if (!precheck.ok) return { v: 1, ok: false, reason: precheck.reason };
    const mode = request.mode as 'new' | 'rebind';
    const sessionId = (request.sessionId ?? null) as string | null;
    const controllerKey = request.controllerKey as string;
    const authority = await screenWorkroomAuthorityBytes({
      screenFp: request.macFp as string, transcriptHash, hostId: challenge.hostId, hostKey: challenge.hostKey, controllerKey, mode, sessionId,
    });
    await send({
      type: 'screen-workroom.authorize', deviceKey: b64u(bytes(vectors.keys.devicePublicX963)), controllerKey, mode, sessionId,
      sig: await sign(this.deviceKey, authority),
    });
    const authorized = await read();
    if (authorized.type !== 'screen-workroom.authorized') return { v: 1, ok: false, reason: authorized.reason };
    this.#link = { socket, channel, connection };
    return {
      v: 1, ok: true, connectionId: 'phone_connection_0001', mode: authorized.mode, pairing: authorized.pairing,
      sessionId: authorized.sessionId, policy: authorized.policy,
    };
  }

  async #rpc(request: Record<string, unknown>): Promise<unknown> {
    const link = this.#link;
    if (!link || request.connectionId !== 'phone_connection_0001') return { v: 1, ok: false, error: { code: 'RELAY_CONNECTION_FAILED' } };
    link.connection.receive(await link.channel.seal(utf8(JSON.stringify({
      type: 'screen-workroom.rpc', id: request.id, method: request.method, params: request.params,
    }))));
    for (;;) {
      const answer = JSON.parse(new TextDecoder().decode(await link.channel.open(await link.socket.nextFrame())));
      if (answer.type === 'screen-workroom.ended') return { v: 1, ok: false, error: { code: 'REMOTE_CONTROL_SESSION_REVOKED' } };
      if (answer.type !== 'screen-workroom.rpc.result' || answer.id !== request.id) continue;
      return answer.ok ? { v: 1, ok: true, result: answer.result } : { v: 1, ok: false, error: answer.error };
    }
  }
}

describe('the portal, the phone bridge and the listener fit (contract (b) over the channel)', () => {
  test('the portal opens a Screen-registered Workroom, comes online through the real agent and acts as screen:<deviceFp>', async () => {
    const work = workdir();
    try {
      const clock = { now: ISSUED_AT };
      const macKey = await signingKey(vectors.keys.macPrivateScalar, vectors.keys.macPublicX963);
      // The Screen CLI: the verdict the vectors pin, and a statement signed with the vectors' Mac identity over its stdin.
      const run: ScreenWorkroomCliRun = async input => {
        if (input.flag === SCREEN_WORKROOM_CLI_VERDICT_FLAG && input.stdin === vectors.cli.verdictRequest) return { exitCode: 0, stdout: vectors.cli.verdictOutput };
        if (input.flag !== SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG) return { exitCode: 1, stdout: '' };
        const fields = JSON.parse(input.stdin);
        expect(Object.keys(fields)).toEqual(Object.keys(JSON.parse(vectors.cli.hostStatementInput)));
        const sig = await sign(macKey, screenWorkroomHostStatementBytesFromHash(fields));
        return { exitCode: 0, stdout: JSON.stringify({ v: 1, macFp: MAC_FP, sig }) };
      };
      const oracle = new ScreenWorkroomOracle({ run, checkBinary: checkedScreen(), now: () => clock.now, setTimer: (() => 0) as never, clearTimer: () => {} });
      const performed: string[] = [];
      const authorities: unknown[] = [];
      const agents: RemoteControlInternetAgent[] = [];
      const host = new ScreenWorkroomHost({
        oracle, grants: new ScreenWorkroomGrantStore(work.dir, { now: () => clock.now }), now: () => clock.now,
        createAgent: (relay, hostId) => {
          const agent = new RemoteControlInternetAgent({
            gateway: {
              listRegisteredProjects: (authority: unknown) => { authorities.push(authority); return [{
                internalId: 'project-1', name: '내 프로젝트', port: 4317, kind: 'main' as const, folderPath: '/Users/private/project',
                command: 'bun run dev', status: 'stopped' as const, actions: ['start' as const],
              }]; },
              executeRegisteredProjectAction: async (request: { actionId: string }) => { performed.push(request.actionId); },
            },
            transport: relay, controllerOrigin: 'https://controller.example.test', hostName: '아젠투지 1호', now: () => clock.now,
            autoPoll: false, hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false,
            terminalGateway: async () => ({ sessions: [] }) as never,
          } as never);
          agents.push(agent);
          return agent;
        },
        setTimer: (() => 0) as never, clearTimer: () => {},
      });
      await host.bind(MAC_FP);

      const native = new PhoneBridge(host, await signingKey(vectors.keys.devicePrivateScalar, vectors.keys.devicePublicX963), clock);
      const bridge = new ScreenWorkroomBridge(native);
      // The portal, as `openScreenWorkroom` in remote-control-portal-main.tsx does it.
      const keyPair = await generateRemoteControlRelayKeyPair();
      const controllerKey = await exportRemoteControlRelayPublicKey(keyPair.publicKey);
      const reply = await bridge.open({ macFp: MAC_FP, controllerKey, mode: 'new', sessionId: null });
      if (!reply.ok) throw new Error(`open refused: ${reply.reason}`);
      expect(reply.mode).toBe('new');
      expect(reply.policy).toEqual({ readOnly: false, idleMs: 3_600_000, absoluteMs: 43_200_000 });
      expect(JSON.stringify(reply)).not.toContain('resumeToken');
      const transport = new RemoteControlScreenDirectTransport({ bridge, connectionId: reply.connectionId });
      const controller = new RemoteControlRelayController({
        transport, pairingUrl: screenDirectPairingUrl(reply.pairing!), keyPair, controllerName: 'AgentsToZ 앱 (iPhone·iPad)',
        now: () => clock.now, sleep: async () => {}, isOnline: () => true,
      } as never);
      await controller.initialize();
      await agents[0]!.pollNow();
      await controller.refresh();
      await controller.refresh();
      expect(controller.status().state).toBe('online');
      expect(agents[0]!.status().sessions).toEqual([expect.objectContaining({ approvalState: 'approved' })]);
      const project = controller.status().projects[0]!;
      await controller.sendAction('start', project.controlId);
      await agents[0]!.pollNow();
      expect(performed).toHaveLength(1);
      // The core lists (and acts on) projects under the device's own authority: `screen:<deviceFp>`, never the claim's name.
      expect(authorities.length).toBeGreaterThan(0);
      expect(authorities.every(authority => (authority as { controllerId?: string }).controllerId === `screen:${DEVICE_FP}`)).toBe(true);
      // Every RPC the portal sent went through the bridge as one of the listener's methods.
      const methods = native.posted.filter(message => message.op === 'rpc').map(message => message.method);
      expect(new Set(methods)).toEqual(new Set(['claim', 'status', 'send', 'receive', 'ack']));
      await host.dispose();
    } finally {
      work.done();
    }
  });
});
