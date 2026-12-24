/**
 * Action receipts on the phone: the real controller and real E2EE against a scripted Mac, so every answer the Mac can
 * give — and every Mac that cannot give one — is driven on purpose. What is pinned here:
 *   - a request whose result never arrived is settled by the Mac's receipt (completed / failed / never ran), from the
 *     same page or after a reload, and is never sent again by the phone;
 *   - a Mac that cannot say, does not answer, or does not keep receipts leaves the phone exactly where it was: locked
 *     for the envelope's ten minutes plus one, then the same 「completion unknown」 sentence;
 *   - the phone's own questions are never reported as the user's request.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTION_IN_PROGRESS_MESSAGE, actionReceiptScreenChange, actionReceiptScreenKey } from '../src/remoteActionReceiptScreen';
import { REMOTE_CONTROL_PROTOCOL_VERSION } from '../src/remoteControlCore';
import {
  ACTION_RECEIPT_FEATURE,
  ACTION_RECEIPT_QUERY_ACTION,
  ACTION_RECEIPT_UNRECORDED_ACTIONS,
} from '../src/remoteControlActionReceipts';
import {
  REMOTE_CONTROL_RELAY_SCHEMA_VERSION,
  buildRemoteControlRelayPairingUrl,
  encodeRemoteControlRelayBase64Url,
  type RemoteControlRelayEnvelope,
} from '../src/remoteControlRelayContract';
import {
  ACTION_RECEIPT_FOLLOW_MS,
  READ_ONLY_RELAY_ACTIONS,
  REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES,
  RemoteControlRelayController,
  parseServerMessage,
  type RemoteControlActionReceiptNotice,
  type RemoteControlRelayControllerTransport,
} from '../src/remoteControlRelayController';
import { RemoteControlRelayRpcError } from '../src/remoteControlRelayRpcClient';
import { ScreenWorkroomBridgeError } from '../src/remoteControlScreenDirectTransport';
import {
  decryptRemoteControlRelayEnvelope,
  deriveRemoteControlRelaySessionKey,
  encryptRemoteControlRelayEnvelope,
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
  importRemoteControlRelayPublicKey,
} from '../src/remoteControlRelayCrypto';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const start = Date.parse('2099-08-30T12:00:00.000Z');
const expiresAt = '2099-09-29T12:00:00.000Z';
const pairingExpiresAt = '2099-08-30T12:05:00.000Z';
const hostId = '11111111-1111-4111-8111-111111111111';
const pairingId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const controllerId = '44444444-4444-4444-8444-444444444444';
const pairingSecret = encodeRemoteControlRelayBase64Url(new Uint8Array(32).fill(4));
const CONTROL_ID = 'C'.repeat(43);
const project = { controlId: CONTROL_ID, name: '테스트 프로젝트', port: 4317, kind: 'main', status: 'stopped', actions: ['start'] };

/** The sentences the phone shows today when it gives up on a request. They must not change. */
const STILL_RUNNING = 'Mac이 아직 결과를 보내지 않았습니다. 요청은 전달되었고 아직 실행 중일 수 있으니, 목록을 새로고침해 확인한 뒤에 다시 실행하세요.';
const UNANSWERED = 'Mac의 응답을 받지 못해 이전 요청의 완료 여부를 알 수 없습니다. 이미 실행됐을 수 있으니 프로젝트 상태를 확인한 뒤 판단하세요.';
const RESTARTED = 'Mac이 다시 시작되어 연결을 복구했습니다. 이전 요청의 완료 여부는 확인할 수 없으니, 목록을 새로고침해 상태를 확인한 뒤 판단하세요.';
const MISSED = 'Mac이 보낸 결과 일부가 만료되어 받지 못했습니다. 그 요청의 완료 여부는 알 수 없으니 목록을 새로고침해 확인하세요.';
const NOT_ALLOWED = '허용되지 않은 원격 제어 기능입니다.';
const ELEVEN_MINUTES = 11 * 60_000;

const CODEX_V2 = 'codex-new-receipt-v1';
/** A Mac that keeps receipts: both lists as they are today, and the new name only in the `protocol.codex-new-v2` answer. */
const CURRENT_MAC = { legacy: ['tasks-v1', 'workspace-v1'], extended: ['tasks-v1', 'workspace-v1', CODEX_V2], codexV2: [CODEX_V2, ACTION_RECEIPT_FEATURE] };

type Receipt = Record<string, unknown> | null | 'bare';
interface Script {
  legacy: string[];
  /** null: this Mac does not know the extended read (refuses it without an id). */
  extended: string[] | null;
  /** null: this Mac does not know `protocol.codex-new-v2`. */
  codexV2: string[] | null;
  /** What becomes of an ordinary action: answered, or its answer lost on the way. */
  actions: 'answer' | 'lose';
  /** The Mac's answer to 「what happened to X?」. null: no answer. 'bare': it does not know the question. */
  receipt: (actionId: string) => Receipt;
  token: string;
  /** That many `protocol.codex-new-v2` reads are refused under their id first (another action is still running). */
  probeRefusals: number;
}

const loadFailed = () => new RemoteControlRelayRpcError('RELAY_REQUEST_FAILED', 'TypeError: Load failed');

class Relay implements RemoteControlRelayControllerTransport {
  /** Sending fails on this phone's network while status and reading still work. */
  sendDown = false;
  accepted = new Map<string, RemoteControlRelayEnvelope>();
  approvalState: 'pending' | 'approved' = 'pending';
  hostLastSeenAt: string | null = null;
  deliveries: Array<{ relaySequence: string; envelope: RemoteControlRelayEnvelope }> = [];
  controllerPublicKey = '';
  host!: (envelope: RemoteControlRelayEnvelope) => Promise<void>;
  constructor(readonly hostPublicKey: string, readonly hostFingerprint: string) {}
  async claimPairing(input: { controllerPublicKey: string }) {
    this.controllerPublicKey = input.controllerPublicKey;
    return { sessionId, controllerId, hostId, hostName: '내 Mac', hostPublicKey: this.hostPublicKey,
      hostPublicKeyFingerprint: this.hostFingerprint, approvalState: 'pending' as const, expiresAt };
  }
  async status() {
    return { sessionId, controllerId, approvalState: this.approvalState, hostEnabled: true,
      hostExpiresAt: expiresAt, sessionExpiresAt: expiresAt, revokedAt: null, hostLastSeenAt: this.hostLastSeenAt };
  }
  async sendEnvelope(_h: string, _s: string, envelope: RemoteControlRelayEnvelope) {
    if (this.sendDown) throw loadFailed();
    const previous = this.accepted.get(envelope.messageId);
    if (previous) { expect(previous).toEqual(envelope); return; }
    // The real relay refuses a sender sequence it has already seen: a sequence is never used twice.
    for (const earlier of this.accepted.values()) expect(earlier.sequence).not.toBe(envelope.sequence);
    this.accepted.set(envelope.messageId, { ...envelope });
    await this.host(envelope);
  }
  async receiveEnvelopes(_h: string, _s: string, after: string) {
    return this.deliveries.filter(delivery => BigInt(delivery.relaySequence) > BigInt(after));
  }
  async acknowledge() {}
  async revoke() {}
}

async function phone(mac: Partial<Script> = {}) {
  const clock = { now: start };
  const script: Script = { ...CURRENT_MAC, actions: 'answer', receipt: () => null, token: 'T'.repeat(43), probeRefusals: 0, ...mac };
  const hostKeys = await generateRemoteControlRelayKeyPair();
  const hostPublicKey = await exportRemoteControlRelayPublicKey(hostKeys.publicKey);
  const relay = new Relay(hostPublicKey, await fingerprintRemoteControlRelayPublicKey(hostPublicKey));
  const pairingUrl = buildRemoteControlRelayPairingUrl('https://remote.example.test/remote/', {
    schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, hostId, pairingId, pairingSecret, hostPublicKey, expiresAt: pairingExpiresAt,
  });
  const build = (restoredSession?: unknown) => new RemoteControlRelayController({
    transport: relay,
    ...(restoredSession ? { restoredSession } : { pairingUrl }),
    controllerName: '내 iPhone',
    now: () => clock.now,
    sleep: async () => {},
    isOnline: () => true,
  });
  const controller = build();
  await controller.initialize();
  const peer = await importRemoteControlRelayPublicKey(relay.controllerPublicKey);
  const hostReceive = await deriveRemoteControlRelaySessionKey({ privateKey: hostKeys.privateKey, peerPublicKey: peer,
    sessionId, controllerId, direction: 'controller-to-host', usages: ['decrypt'] });
  const hostSend = await deriveRemoteControlRelaySessionKey({ privateKey: hostKeys.privateKey, peerPublicKey: peer,
    sessionId, controllerId, direction: 'host-to-controller', usages: ['encrypt'] });
  let hostSequence = 0;
  let relaySequence = 0;
  const seen: Array<Record<string, any>> = [];
  /** What the Mac sends. `skip`: that many of its earlier messages expired unread at the relay first. */
  const reply = async (message: unknown, skip = 0) => {
    hostSequence += 1 + skip;
    relaySequence += 1;
    relay.deliveries.push({ relaySequence: String(relaySequence), envelope: await encryptRemoteControlRelayEnvelope({
      key: hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId, controllerId,
        sequence: hostSequence, expiresAt: new Date(clock.now + 10 * 60_000).toISOString() },
      plaintext: encoder.encode(JSON.stringify(message)), now: clock.now,
    }) });
  };
  const ready = () => ({ type: 'session.ready', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, sessionToken: script.token,
    hostName: '내 Mac', expiresAt, idleExpiresAt: expiresAt, projects: [project], projectCount: 1, nextPage: null });
  const bare = () => reply({ type: 'error', code: 'ACTION_NOT_ALLOWED', message: NOT_ALLOWED });
  const features = (actionId: string, supportedFeatures: string[] | null) => supportedFeatures
    ? reply({ type: 'action.result', actionId, ok: true, supportedFeatures }) : bare();
  relay.host = async envelope => {
    const message = JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: hostReceive, envelope, now: clock.now })));
    seen.push(message);
    if (message.type === 'controller.pair') return reply(ready());
    if (message.type !== 'action.request') return;
    if (message.action === 'protocol.capabilities') return features(message.actionId, script.legacy);
    if (message.action === 'protocol.capabilities.extended') return features(message.actionId, script.extended);
    if (message.action === 'protocol.codex-new-v2' && script.probeRefusals > 0) {
      script.probeRefusals -= 1;
      return reply({ type: 'action.result', actionId: message.actionId, ok: false, error: { code: 'ACTION_IN_PROGRESS', message: '다른 원격 제어 작업이 진행 중입니다.' } });
    }
    if (message.action === 'protocol.codex-new-v2') return features(message.actionId, script.codexV2);
    if (message.action === ACTION_RECEIPT_QUERY_ACTION) {
      const answer = script.receipt(message.input);
      if (answer === 'bare') return bare();
      if (answer) await reply({ type: 'action.result', actionId: message.actionId, ok: true, actionReceipt: answer });
      return;
    }
    if (script.actions === 'answer') {
      await reply({ type: 'action.result', actionId: message.actionId, ok: true, project: { ...project, status: 'running', actions: ['stop'] } });
    }
  };
  relay.approvalState = 'approved';
  await controller.refresh();
  expect(controller.status().state).toBe('online');
  await controller.probeSupportedFeatures(true, true);

  const of = (action: string) => seen.filter(message => message.type === 'action.request' && message.action === action);
  return {
    controller, relay, seen, clock, script, reply, ready, build,
    probes: () => of('protocol.codex-new-v2'),
    queries: () => of(ACTION_RECEIPT_QUERY_ACTION),
    actions: (action: string) => of(action),
    /** The phone's own questions, whichever kind. */
    asked: () => seen.filter(message => String(message.actionId ?? '').startsWith('rcpt-')),
  };
}

/** Tap 「start」 on a Mac whose answer is lost: the tap waits its minute, then says what it says today. */
async function tapWithLostResult(setup: Awaited<ReturnType<typeof phone>>): Promise<string> {
  setup.script.actions = 'lose';
  await expect(setup.controller.sendAction('start', CONTROL_ID)).rejects.toThrow(STILL_RUNNING);
  const sent = setup.actions('start');
  expect(sent).toHaveLength(1);
  // Locked, exactly as before: nothing that changes something may be sent on top of it.
  expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
  await expect(setup.controller.sendAction('stop', CONTROL_ID)).rejects.toThrow('REMOTE_CONTROL_ACTION_IN_PROGRESS');
  return sent[0]!.actionId as string;
}

/** Poll like the portal does (once a second), `times` times. */
async function poll(setup: Awaited<ReturnType<typeof phone>>, times: number, stepMs = 1_000) {
  for (let index = 0; index < times; index += 1) {
    setup.clock.now += stepMs;
    await setup.controller.refresh();
  }
}

describe('the phone asks the Mac what became of a request whose result never arrived', () => {
  test('completed: the lock opens with the outcome, the request is never sent again, and the next tap is a new request', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });

    await setup.controller.refresh();
    // First, whether this Mac keeps receipts at all: a read every Mac that is asked answers under the request's id.
    expect(setup.probes()).toHaveLength(1);
    expect(setup.probes()[0]!.actionId).toMatch(/^rcpt-/);
    expect(setup.queries()).toHaveLength(0);
    await setup.controller.refresh();
    expect(setup.queries()).toHaveLength(1);
    expect(setup.queries()[0]).toMatchObject({ type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
      sessionToken: setup.script.token, action: ACTION_RECEIPT_QUERY_ACTION, input: actionId,
      // The token the request went out with: the Mac says 「not executed」 only about a request addressed to itself.
      sentWith: setup.script.token });
    expect(Object.keys(setup.queries()[0]!).sort()).toEqual(['action', 'actionId', 'input', 'protocolVersion', 'sentWith', 'sessionToken', 'type']);
    const settled = await setup.controller.refresh();

    expect(settled).toMatchObject({ busy: false, error: null, unsentRequest: false });
    expect(settled.actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(settled.actionReceipt!.message).toContain('완료된 것으로 확인');
    // Asking is all the phone did: the request itself went out once.
    expect(setup.actions('start')).toHaveLength(1);
    await poll(setup, 5);
    expect(setup.asked()).toHaveLength(2);

    setup.script.actions = 'answer';
    await setup.controller.sendAction('stop', CONTROL_ID);
    expect(setup.actions('stop')).toHaveLength(1);
    expect(setup.controller.status().actionReceipt).toBeNull();
  });

  test('failed: the Mac\'s own reason is shown and the lock opens', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'failed', error: { code: 'COMMAND_FAILED', message: '포트 4317이 이미 사용 중입니다.' } });
    await poll(setup, 3);
    const status = setup.controller.status();
    expect(status).toMatchObject({ busy: false, error: null });
    expect(status.actionReceipt).toMatchObject({ actionId, outcome: 'failed', errorCode: 'COMMAND_FAILED' });
    expect(status.actionReceipt!.message).toContain('포트 4317이 이미 사용 중입니다.');
    expect(setup.actions('start')).toHaveLength(1);
  });

  test('never ran: the lock opens at once and the same thing can be asked for again as a new request', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'not-executed' });
    await poll(setup, 3);
    const status = setup.controller.status();
    expect(status).toMatchObject({ busy: false, error: null });
    expect(status.actionReceipt).toMatchObject({ actionId, outcome: 'not-executed' });
    expect(status.actionReceipt!.message).toContain('실행된 작업은 없습니다');

    setup.script.actions = 'answer';
    await setup.controller.sendAction('start', CONTROL_ID);
    const sent = setup.actions('start');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.actionId).not.toBe(actionId);
  });

  test('after a reload the page still knows what to ask about, and settles the same way', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    const stored = setup.controller.snapshot()!;
    expect(stored.pendingActionId).toBe(actionId);
    // Nothing about receipts is stored: the snapshot has the keys it had before.
    expect(Object.keys(stored).some(key => /receipt/i.test(key))).toBe(false);

    const reloaded = setup.build(stored);
    expect(reloaded.status()).toMatchObject({ state: 'online', busy: true, actionReceipt: null });
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    for (let index = 0; index < 3; index += 1) { setup.clock.now += 1_000; await reloaded.refresh(); }
    expect(reloaded.status()).toMatchObject({ busy: false, error: null });
    expect(reloaded.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(setup.actions('start')).toHaveLength(1);
    // The stored token beside a stored pending request is the one that request went out with.
    expect(setup.queries()[0]).toMatchObject({ input: actionId, sentWith: setup.script.token });
  });

  test('a result that arrives after all wins: nothing is asked once the request is answered', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    // The result was only late. It is read before anything is asked.
    await setup.reply({ type: 'action.result', actionId, ok: true, project: { ...project, status: 'running', actions: ['stop'] } });
    await poll(setup, 5);
    expect(setup.controller.status()).toMatchObject({ busy: false, error: null, actionReceipt: null });
    expect(setup.asked()).toHaveLength(0);
  });
});

describe('when the Mac cannot say, nothing changes', () => {
  for (const state of ['unknown', 'running', 'interrupted'] as const) {
    test(`「${state}」 keeps the lock for the envelope's ten minutes plus one, then says what it said before`, async () => {
      const setup = await phone();
      const actionId = await tapWithLostResult(setup);
      setup.script.receipt = asked => ({ actionId: asked, state });
      await poll(setup, 90);
      expect(setup.controller.status()).toMatchObject({ busy: true, error: null, unsentRequest: false, actionReceipt: null });
      await expect(setup.controller.sendAction('stop', CONTROL_ID)).rejects.toThrow('REMOTE_CONTROL_ACTION_IN_PROGRESS');
      // Asked again now and then, at a widening interval — a handful in ninety seconds, not one per poll.
      const asked = setup.queries().length;
      expect(asked).toBeGreaterThanOrEqual(3);
      expect(asked).toBeLessThanOrEqual(6);
      expect(new Set(setup.asked().map(message => message.actionId)).size).toBe(setup.asked().length);
      expect(setup.queries().every(message => message.input === actionId)).toBe(true);

      setup.clock.now = start + ELEVEN_MINUTES + 1_000;
      const expired = await setup.controller.refresh();
      expect(expired).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
      expect(setup.actions('start')).toHaveLength(1);
    });
  }

  test('a Mac that never answers the question: the same lock, the same sentence, and the question is never the user\'s request', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    setup.script.receipt = () => null;
    for (let index = 0; index < 60; index += 1) {
      setup.clock.now += 1_000;
      const status = await setup.controller.refresh();
      expect(status).toMatchObject({ busy: true, error: null, unsentRequest: false, actionReceipt: null });
    }
    setup.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
    // It keeps asking for a little while after giving up, then stops for good.
    const before = setup.queries().length;
    await poll(setup, 10);
    expect(setup.queries().length).toBeGreaterThan(before);
    setup.clock.now += ACTION_RECEIPT_FOLLOW_MS;
    const atEnd = setup.queries().length;
    await poll(setup, 30);
    expect(setup.queries()).toHaveLength(atEnd);
    expect(setup.actions('start')).toHaveLength(1);
  });

  test('a Mac that has been silent for a minute is not asked', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    setup.relay.hostLastSeenAt = new Date(setup.clock.now - 5 * 60_000).toISOString();
    // S7: an approved poll reuses a status read within 5 s; the phone learns of the silence on its next status read.
    setup.clock.now += 5_000;
    await poll(setup, 20);
    expect(setup.asked()).toHaveLength(0);
    expect(setup.controller.status()).toMatchObject({ busy: true, actionReceipt: null });
  });
});

describe('an older Mac is never sent a message it does not know', () => {
  test('a Mac without `codex-new-receipt-v1`: nothing is sent, for the whole life of the lock', async () => {
    const setup = await phone({ legacy: ['tasks-v1', 'workspace-v1'], extended: ['tasks-v1', 'workspace-v1'], codexV2: null });
    await tapWithLostResult(setup);
    const sentBefore = setup.seen.length;
    await poll(setup, 120);
    expect(setup.seen).toHaveLength(sentBefore);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
    setup.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
    await poll(setup, 20);
    expect(setup.seen).toHaveLength(sentBefore);
  });

  test('a Mac that predates the extended feature list: nothing is sent', async () => {
    const setup = await phone({ legacy: ['tasks-v1', 'workspace-v1'], extended: null, codexV2: null });
    await tapWithLostResult(setup);
    const sentBefore = setup.seen.length;
    await poll(setup, 120);
    expect(setup.seen).toHaveLength(sentBefore);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
  });

  test('a Mac with new chats but no receipts: one read it already answers, then nothing — and the lock is today\'s', async () => {
    const setup = await phone({ codexV2: [CODEX_V2] });
    await tapWithLostResult(setup);
    await poll(setup, 120);
    expect(setup.probes()).toHaveLength(1);
    expect(setup.queries()).toHaveLength(0);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
    setup.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
    await poll(setup, 20);
    expect(setup.asked()).toHaveLength(1);
  });

  test('a Mac that leaves the read unanswered is asked three times at most', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    // The read's answers are lost too.
    const answer = setup.relay.host;
    setup.relay.host = async envelope => {
      const before = setup.relay.deliveries.length;
      await answer(envelope);
      if (setup.seen.at(-1)!.action === 'protocol.codex-new-v2') setup.relay.deliveries.length = before;
    };
    await poll(setup, 300);
    expect(setup.probes()).toHaveLength(3);
    expect(setup.queries()).toHaveLength(0);
  });

  test('a Mac that refuses the read while the action is still running is asked again — a refusal is an answer, not silence', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    // The action outlived its reply (which was lost): the Mac takes one action at a time and turns the read away,
    // more often than the three reads a silent Mac is given.
    setup.script.probeRefusals = 5;
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    await poll(setup, 60);
    expect(setup.probes().length).toBeGreaterThan(3);
    expect(setup.queries()).toHaveLength(0);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
    await poll(setup, 60);
    // The sixth read is answered, and the question follows under the same token.
    expect(setup.probes()).toHaveLength(6);
    expect(setup.queries()).toHaveLength(1);
    expect(setup.controller.status()).toMatchObject({ busy: false, error: null });
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(setup.actions('start')).toHaveLength(1);
  });

  test('the Mac changed to a build without receipts while the question was on its way: the refusal is the question\'s, not the user\'s', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    setup.script.receipt = () => 'bare';
    await poll(setup, 3);
    // A refusal without an id used to release every lock and print itself. This one answered our question.
    expect(setup.queries()).toHaveLength(1);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
    await poll(setup, 120);
    expect(setup.queries()).toHaveLength(1);
    setup.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED });
  });

  test('a refusal without an id that is not about the question still does what it did: release and say so', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    // Nothing has been asked yet: this refusal can only be about the user's request.
    await setup.reply({ type: 'error', code: 'ACTION_NOT_ALLOWED', message: NOT_ALLOWED });
    const status = await setup.controller.refresh();
    expect(status).toMatchObject({ busy: false, error: NOT_ALLOWED });

    // Only the read that every asked Mac knows is out (its answer still on the way): a refusal is not about it.
    const reading = await phone();
    await tapWithLostResult(reading);
    const answer = reading.relay.host;
    reading.relay.host = async envelope => {
      const before = reading.relay.deliveries.length;
      await answer(envelope);
      if (reading.seen.at(-1)!.action === 'protocol.codex-new-v2') reading.relay.deliveries.length = before;
    };
    await reading.controller.refresh();
    expect(reading.probes()).toHaveLength(1);
    await reading.reply({ type: 'error', code: 'ACTION_NOT_ALLOWED', message: NOT_ALLOWED });
    expect(await reading.controller.refresh()).toMatchObject({ busy: false, error: NOT_ALLOWED });

    // The question is out, but the person's next request went after it: the refusal may be that request's.
    const overtaken = await phone();
    await tapWithLostResult(overtaken);
    overtaken.script.token = 'U'.repeat(43);
    await overtaken.reply(overtaken.ready());
    await overtaken.controller.refresh();
    await overtaken.controller.probeSupportedFeatures(true, true);
    await poll(overtaken, 2);
    expect(overtaken.queries()).toHaveLength(1);
    // A read, so the earlier request is still being asked about; the Mac refuses it without an id.
    const answered = overtaken.relay.host;
    overtaken.relay.host = async envelope => {
      const before = overtaken.relay.deliveries.length;
      await answered(envelope);
      if (overtaken.seen.at(-1)!.action === 'projects.list') {
        overtaken.relay.deliveries.length = before;
        await overtaken.reply({ type: 'error', code: 'ACTION_NOT_ALLOWED', message: NOT_ALLOWED });
      }
    };
    await expect(overtaken.controller.sendAction('projects.list', undefined, 0)).rejects.toThrow(NOT_ALLOWED);
  });
});

describe('a request the phone already gave up on', () => {
  test('expired: the sentence is today\'s, a later 「completed」 replaces it, and a late 「never ran」 is not believed', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'running' });
    await poll(setup, 5);
    const askedWhilePending = setup.queries().length;
    // The Mac's memory for a request this old may begin after it ran: 「no record」 proves nothing.
    setup.script.receipt = asked => ({ actionId: asked, state: 'not-executed' });
    setup.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
    expect(setup.queries()).toHaveLength(askedWhilePending + 1);
    expect(setup.queries().at(-1)!.input).toBe(actionId);
    await poll(setup, 30);
    expect(setup.controller.status().actionReceipt).toBeNull();
    // Told 「no record」 once, it does not go on asking.
    expect(setup.queries()).toHaveLength(askedWhilePending + 1);

    const again = await phone();
    const second = await tapWithLostResult(again);
    again.script.receipt = asked => ({ actionId: asked, state: 'running' });
    await poll(again, 5);
    again.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    again.clock.now = start + ELEVEN_MINUTES + 1_000;
    expect(await again.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED, actionReceipt: null });
    await poll(again, 2);
    expect(again.controller.status()).toMatchObject({ busy: false, error: null });
    expect(again.controller.status().actionReceipt).toMatchObject({ actionId: second, outcome: 'completed' });
  });

  test('a Mac that says it cannot tell about a request already given up on is not asked again', async () => {
    for (const state of ['unknown', 'interrupted'] as const) {
      const setup = await phone();
      await tapWithLostResult(setup);
      setup.script.receipt = asked => ({ actionId: asked, state });
      await poll(setup, 5);
      const before = setup.queries().length;
      setup.clock.now = start + ELEVEN_MINUTES + 1_000;
      expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: UNANSWERED });
      await poll(setup, 60);
      expect(setup.queries()).toHaveLength(before + 1);
      expect(setup.controller.status().actionReceipt).toBeNull();
    }
  });

  test('the Mac restarted: today\'s sentence first, then what the restarted Mac says its record holds', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    // The restarted Mac resumes this phone on its own, with a new token.
    setup.script.token = 'U'.repeat(43);
    await setup.reply(setup.ready());
    const released = await setup.controller.refresh();
    expect(released).toMatchObject({ busy: false, error: RESTARTED, actionReceipt: null, supportedFeatures: null });
    // Nothing is asked of a Mac whose features are not known again yet.
    await poll(setup, 3);
    expect(setup.asked()).toHaveLength(0);

    await setup.controller.probeSupportedFeatures(true, true);
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    await poll(setup, 3);
    expect(setup.probes()).toHaveLength(1);
    expect(setup.probes()[0]!.sessionToken).toBe('U'.repeat(43));
    expect(setup.queries()).toHaveLength(1);
    // Asked under the new process's token, about a request that went out with the old one — and the phone says so:
    // the new process may not vouch for what the old one did with it.
    expect(setup.queries()[0]).toMatchObject({ input: actionId, sessionToken: 'U'.repeat(43), sentWith: 'T'.repeat(43) });
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
  });

  test('whether a Mac keeps receipts is asked again of every new process', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'unknown' });
    await poll(setup, 3);
    expect(setup.probes()).toHaveLength(1);
    // Restarted into a build that has new chats but no receipts.
    setup.script.token = 'U'.repeat(43);
    setup.script.codexV2 = [CODEX_V2];
    await setup.reply(setup.ready());
    await setup.controller.refresh();
    await setup.controller.probeSupportedFeatures(true, true);
    const queriesBefore = setup.queries().length;
    await poll(setup, 30);
    expect(setup.probes()).toHaveLength(2);
    expect(setup.queries()).toHaveLength(queriesBefore);
  });

  test('a result lost at the relay: the Mac\'s receipt about that very request answers it, with no 「unknown」 in between', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    await setup.controller.refresh();
    await setup.controller.refresh();
    expect(setup.queries()).toHaveLength(1);
    // The answer to the question arrives two sequences past the last message this phone read: the action's own
    // result (and one more) expired unread at the relay.
    await setup.reply({ type: 'action.result', actionId: setup.queries()[0]!.actionId, ok: true, actionReceipt: { actionId, state: 'completed' } }, 2);
    const status = await setup.controller.refresh();
    expect(status).toMatchObject({ busy: false, error: null });
    expect(status.actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
  });

  test('the same gap with a Mac that only says 「running」: released with today\'s sentence, then followed to its end', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    await setup.controller.refresh();
    await setup.controller.refresh();
    expect(setup.queries()).toHaveLength(1);
    await setup.reply({ type: 'action.result', actionId: setup.queries()[0]!.actionId, ok: true, actionReceipt: { actionId, state: 'running' } }, 2);
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: MISSED, actionReceipt: null });
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    await poll(setup, 15);
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
  });

  test('once the person sends something new, the old request is no longer asked about, and a late answer is not shown', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.token = 'U'.repeat(43);
    await setup.reply(setup.ready());
    await setup.controller.refresh();
    await setup.controller.probeSupportedFeatures(true, true);
    setup.script.receipt = () => null;
    await poll(setup, 3);
    const question = setup.queries().at(-1)!;
    expect(question.input).toBe(actionId);

    setup.script.actions = 'answer';
    await setup.controller.sendAction('stop', CONTROL_ID);
    await setup.reply({ type: 'action.result', actionId: question.actionId, ok: true, actionReceipt: { actionId, state: 'completed' } });
    const asked = setup.queries().length;
    await poll(setup, 30);
    expect(setup.queries()).toHaveLength(asked);
    expect(setup.controller.status()).toMatchObject({ busy: false, error: null, actionReceipt: null });
  });

  test('a creation retried under the same id: an answer about the earlier attempt is never read as the retry\'s', async () => {
    const setup = await phone({ extended: ['tasks-v1', 'workspace-v1', CODEX_V2] });
    const intent = 'create-intent-0001';
    setup.script.actions = 'lose';
    await expect(setup.controller.sendAction('project.create', undefined, undefined, '새 프로젝트', 'R'.repeat(43), intent)).rejects.toThrow(STILL_RUNNING);
    setup.script.token = 'U'.repeat(43);
    await setup.reply(setup.ready());
    await setup.controller.refresh();
    await setup.controller.probeSupportedFeatures(true, true);
    setup.script.receipt = () => null;
    await poll(setup, 3);
    const question = setup.queries().at(-1)!;
    expect(question.input).toBe(intent);

    // The person retries; the portal sends the same intent id again, and this attempt is now the one in flight.
    await expect(setup.controller.sendAction('project.create', undefined, undefined, '새 프로젝트', 'R'.repeat(43), intent)).rejects.toThrow(STILL_RUNNING);
    expect(setup.actions('project.create')).toHaveLength(2);
    // The Mac's answer to the question asked before the retry: true of the first attempt only.
    await setup.reply({ type: 'action.result', actionId: question.actionId, ok: true, actionReceipt: { actionId: intent, state: 'not-executed' } });
    const status = await setup.controller.refresh();
    expect(status).toMatchObject({ busy: true, actionReceipt: null });
  });
});

describe('the phone\'s own question is never the user\'s request', () => {
  test('held back by this phone\'s network: no 「요청을 보내지 못했습니다」, the same envelope goes out once, later', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    setup.relay.sendDown = true;
    // The poll that tried to ask ends quietly: nothing was a request of the user's.
    expect(await setup.controller.refresh()).toMatchObject({ busy: true, error: null, unsentRequest: false, actionReceipt: null });
    const held = setup.controller.snapshot()!.pendingOutbound!;
    expect(held).not.toBeNull();
    // Later polls fail like any poll on a network that drops sends — about the network, never 「your request was not sent」.
    for (let index = 0; index < 5; index += 1) {
      setup.clock.now += 1_000;
      await expect(setup.controller.refresh()).rejects.toThrow('Load failed');
      const status = setup.controller.status();
      expect(status).toMatchObject({ busy: true, unsentRequest: false, actionReceipt: null });
      expect(status.error ?? '').not.toMatch(/요청|다시 누르지/);
      expect(setup.controller.snapshot()!.pendingOutbound).toEqual(held);
    }
    expect(setup.asked()).toHaveLength(0);
    setup.relay.sendDown = false;
    await poll(setup, 4);
    // The very envelope that was held went out, once.
    expect(setup.relay.accepted.has(held.messageId)).toBe(true);
    expect(setup.probes()).toHaveLength(1);
    expect(setup.controller.status()).toMatchObject({ busy: false, error: null });
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
  });

  test('held back until it expired: its sequence is spent, the pairing checkpoint repairs the gap, and nothing says a request could not be sent', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    setup.relay.sendDown = true;
    await setup.controller.refresh();
    const stuck = setup.controller.snapshot()!.pendingOutbound!;
    expect(stuck).not.toBeNull();
    setup.clock.now = start + ELEVEN_MINUTES + 5_000;
    setup.relay.sendDown = false;
    const status = await setup.controller.refresh();
    // The user's request was handed to the relay long ago: its sentence is the delivered one, as before.
    expect(status).toMatchObject({ busy: false, error: UNANSWERED, unsentRequest: false });
    const pair = setup.seen.filter(message => message.type === 'controller.pair');
    expect(pair).toHaveLength(2);
    // The expired question was never sent, and its sequence was not used for anything else.
    expect([...setup.relay.accepted.values()].some(envelope => envelope.messageId === stuck.messageId)).toBe(false);
    expect([...setup.relay.accepted.values()].map(envelope => envelope.sequence)).not.toContain(stuck.sequence);
    const after = await setup.controller.refresh();
    expect(after.state).toBe('online');
    expect(after.error ?? '').not.toMatch(/보내지 못|다시 시작되어/);
  });

  test('expired while the user\'s request was still locked: the release says 「completion unknown」, never 「could not be sent」 or 「Mac restarted」', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.relay.sendDown = true;
    await setup.controller.refresh();
    expect(setup.controller.snapshot()!.pendingOutbound).not.toBeNull();
    // Ten and a half minutes on: the question's envelope has expired, the request's lock has thirty seconds left.
    setup.clock.now = start + 10 * 60_000 + 30_000;
    setup.relay.sendDown = false;
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    // The Mac mints a token for every pairing checkpoint.
    setup.script.token = 'V'.repeat(43);
    const released = await setup.controller.refresh();
    // The checkpoint that repaired the sequence brought a new session; the request was delivered long ago and the Mac
    // did not restart, so neither of those sentences would be true.
    expect(released).toMatchObject({ state: 'online', busy: false, error: UNANSWERED, unsentRequest: false });
    await setup.controller.probeSupportedFeatures(true, true);
    await poll(setup, 3);
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(setup.actions('start')).toHaveLength(1);
    // The repair emptied the phone's token and brought another; the question still names the one the request used.
    expect(setup.queries().at(-1)).toMatchObject({ input: actionId, sessionToken: 'V'.repeat(43), sentWith: 'T'.repeat(43) });
  });

  test('a page reloaded while that repair was on its way no longer knows the request\'s token, and names none', async () => {
    const setup = await phone();
    const actionId = await tapWithLostResult(setup);
    setup.relay.sendDown = true;
    await setup.controller.refresh();
    setup.clock.now = start + 10 * 60_000 + 30_000;
    // The expired question is replaced by the checkpoint, which cannot leave either: the token is given up, the
    // request is still locked — and the page is reloaded right there.
    await setup.controller.refresh().catch(() => undefined);
    const stored = setup.controller.snapshot()!;
    expect(stored).toMatchObject({ pendingActionId: actionId, sessionToken: '' });
    const reloaded = setup.build(stored);
    setup.relay.sendDown = false;
    setup.script.token = 'V'.repeat(43);
    setup.script.receipt = asked => ({ actionId: asked, state: 'unknown' });
    await reloaded.refresh();
    expect(reloaded.status()).toMatchObject({ state: 'online', busy: false });
    await reloaded.probeSupportedFeatures(true, true);
    for (let index = 0; index < 3; index += 1) { setup.clock.now += 1_000; await reloaded.refresh(); }
    const query = setup.queries().at(-1)!;
    expect(query).toMatchObject({ input: actionId, sessionToken: 'V'.repeat(43) });
    // Without the key the Mac answers 「unknown」 at most: a guess here could make it vouch for another process.
    expect(Object.keys(query).sort()).toEqual(['action', 'actionId', 'input', 'protocolVersion', 'sessionToken', 'type']);
    expect(reloaded.status().actionReceipt).toBeNull();
  });

  test('an answer to a question is not an action\'s result, and a refused question shows nothing', async () => {
    const setup = await phone();
    await tapWithLostResult(setup);
    await setup.controller.refresh();
    const probe = setup.probes()[0]!;
    // The Mac refuses the next question (asked too fast): nothing on screen, asked again later.
    const answer = setup.relay.host;
    let refuse = true;
    setup.relay.host = async envelope => {
      const before = setup.seen.length;
      await answer(envelope);
      const message = setup.seen[before];
      if (refuse && message?.action === ACTION_RECEIPT_QUERY_ACTION) {
        refuse = false;
        await setup.reply({ type: 'action.result', actionId: message.actionId, ok: false, error: { code: 'RATE_LIMITED', message: '요청이 너무 많습니다.' } });
      }
    };
    await poll(setup, 3);
    expect(probe.actionId).toMatch(/^rcpt-/);
    expect(setup.controller.status()).toMatchObject({ busy: true, error: null, actionReceipt: null });
    setup.script.receipt = asked => ({ actionId: asked, state: 'completed' });
    await poll(setup, 15);
    expect(setup.controller.status().actionReceipt).toMatchObject({ outcome: 'completed' });
  });

  // Review 2026-12-08: the pairing checkpoint that replaces our expired receipt read is ours too. Its sends being refused by the
  // Screen bridge before they left the phone say nothing about the tap — which reached the Mac — so the tap is never released with
  // 「이 휴대폰에서 나가지 않은 요청이라 실행되지 않았으니, 필요하면 다시 요청하세요」 (that invites running it twice).
  for (const refusal of ['RELAY_CONNECTION_FAILED', 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH']) {
    test(`a delivered tap whose receipt read and checkpoint were refused by the bridge (${refusal}) is never said not to have run`, async () => {
      const setup = await phone();
      await tapWithLostResult(setup);
      const send = setup.relay.sendEnvelope.bind(setup.relay);
      // The Screen bridge refuses sends before they leave the phone; status reads still go through.
      setup.relay.sendEnvelope = async () => { throw new ScreenWorkroomBridgeError(refusal); };
      await setup.controller.refresh().catch(() => null);
      expect(setup.controller.snapshot()!.pendingOutbound).not.toBeNull();
      setup.clock.now = start + 10.5 * 60_000;
      await setup.controller.refresh().catch(() => null);
      setup.clock.now = start + 11.5 * 60_000;
      setup.relay.sendEnvelope = send;
      await setup.controller.refresh().catch(() => null);
      // The Mac did receive the tap, once.
      expect(setup.actions('start')).toHaveLength(1);
      const notice = setup.controller.status().error ?? '';
      expect(notice).not.toContain('실행되지 않았으니');
      expect(notice).not.toContain('필요하면 다시 요청하세요');
    });
  }
});

describe('what the phone accepts as a receipt', () => {
  const answer = (extra: Record<string, unknown> = {}, receipt: unknown = { actionId: 'a-1', state: 'completed' }) => ({
    type: 'action.result', actionId: 'rcpt-1', ok: true, actionReceipt: receipt, ...extra,
  });

  test('exactly the four keys, under one of its own question ids', () => {
    expect(parseServerMessage(answer())).toEqual({ type: 'action.result', actionId: 'rcpt-1', ok: true, actionReceipt: { actionId: 'a-1', state: 'completed' } });
    expect(parseServerMessage(answer({}, { actionId: 'a-1', state: 'failed', error: { code: 'X', message: 'y' } }))).toMatchObject({ actionReceipt: { state: 'failed', error: { code: 'X', message: 'y' } } });
    for (const state of ['running', 'interrupted', 'not-executed', 'unknown']) {
      expect(parseServerMessage(answer({}, { actionId: 'a-1', state }))).toMatchObject({ actionReceipt: { state } });
    }
  });

  test('anything more, less or different rejects the whole message', () => {
    const invalid = (value: unknown) => expect(() => parseServerMessage(value)).toThrow('REMOTE_CONTROL_RESPONSE_INVALID');
    invalid(answer({ extra: 1 }));
    invalid(answer({ project }));
    invalid(answer({ supportedFeatures: [] }));
    invalid(answer({ actionId: 'not-a-question' }));
    invalid(answer({}, { actionId: 'a-1', state: 'completed', more: true }));
    invalid(answer({}, { actionId: 'a-1', state: 'cancelled' }));
    invalid(answer({}, { actionId: 'a-1', state: 'failed' }));
    invalid(answer({}, { actionId: 'a-1', state: 'completed', error: { code: 'X', message: 'y' } }));
    invalid(answer({}, { actionId: '', state: 'completed' }));
    invalid(answer({}, { state: 'completed' }));
    invalid(answer({}, null));
    invalid(answer({}, 'completed'));
    invalid({ type: 'action.result', actionId: 'rcpt-1', ok: false, actionReceipt: { actionId: 'a-1', state: 'completed' }, error: { code: 'X', message: 'y' } });
    // An ordinary result still may not carry the key.
    invalid({ type: 'action.result', actionId: 'a-1', ok: true, project, actionReceipt: { actionId: 'a-1', state: 'completed' } });
  });

  test('the actions the Mac keeps no receipt for are exactly the ones the phone treats as reads', () => {
    expect([...ACTION_RECEIPT_UNRECORDED_ACTIONS].sort()).toEqual([...READ_ONLY_RELAY_ACTIONS].sort());
  });
});

describe('what the screen does with a receipt', () => {
  const receipt = (outcome: RemoteControlActionReceiptNotice['outcome'], extra: Partial<RemoteControlActionReceiptNotice> = {}): RemoteControlActionReceiptNotice => (
    { actionId: 'a-1', outcome, message: `Mac: ${outcome}`, ...extra }
  );

  test('the sentences that only said 「not known yet」 are exactly the ones the controller shows, unchanged', () => {
    expect([...REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES].sort()).toEqual([STILL_RUNNING, UNANSWERED, RESTARTED, MISSED].sort());
  });

  test('completed or never ran: a notice, and the error line is cleared only when it was about that request', () => {
    for (const outcome of ['completed', 'not-executed'] as const) {
      for (const outdated of [STILL_RUNNING, UNANSWERED, RESTARTED, MISSED, ACTION_IN_PROGRESS_MESSAGE]) {
        expect(actionReceiptScreenChange(receipt(outcome), outdated)).toEqual({ notice: `Mac: ${outcome}`, error: { message: '', detail: '' } });
      }
      // Nothing on the error line, or something about another matter: it is left alone.
      expect(actionReceiptScreenChange(receipt(outcome), '')).toEqual({ notice: `Mac: ${outcome}` });
      expect(actionReceiptScreenChange(receipt(outcome), '작업 폴더에 커밋하지 않은 변경이 있습니다.')).toEqual({ notice: `Mac: ${outcome}` });
    }
  });

  test('failed: the Mac\'s reason becomes the error line, with its code, whatever was there', () => {
    expect(actionReceiptScreenChange(receipt('failed', { errorCode: 'COMMAND_FAILED' }), STILL_RUNNING))
      .toEqual({ error: { message: 'Mac: failed', detail: 'COMMAND_FAILED' } });
    expect(actionReceiptScreenChange(receipt('failed'), '다른 오류')).toEqual({ error: { message: 'Mac: failed', detail: '' } });
  });

  test('one receipt is shown once per Mac', () => {
    expect(actionReceiptScreenKey('mac-1', receipt('completed'))).toBe(actionReceiptScreenKey('mac-1', receipt('completed')));
    expect(actionReceiptScreenKey('mac-1', receipt('completed'))).not.toBe(actionReceiptScreenKey('mac-2', receipt('completed')));
    expect(actionReceiptScreenKey('mac-1', receipt('completed'))).not.toBe(actionReceiptScreenKey('mac-1', receipt('failed')));
    expect(actionReceiptScreenKey('mac-1', receipt('completed'))).not.toBe(actionReceiptScreenKey('mac-1', receipt('completed', { actionId: 'a-2' })));
  });

  test('the portal shows it through this rule, and its 「still in progress」 sentence is the one the rule knows', () => {
    const portal = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
    expect(portal).toContain('actionReceiptScreenChange(actionReceipt, error)');
    expect(portal).toContain('REMOTE_CONTROL_ACTION_IN_PROGRESS: ACTION_IN_PROGRESS_MESSAGE');
    expect(ACTION_IN_PROGRESS_MESSAGE).toBe('앞선 요청이 아직 끝나지 않았습니다. Mac 연결은 정상이며, 진행 중인 요청이 끝나면 다시 누를 수 있습니다.');
  });
});
