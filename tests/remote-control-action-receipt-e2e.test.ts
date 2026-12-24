/**
 * Action receipts end to end: the real phone controller and the real Mac agent, joined by one in-memory relay and
 * speaking real E2EE — so the question the phone sends is the one the Mac reads, and the answer the Mac seals is the
 * one the phone's strict parser accepts. The Mac's record is a real file in a temp directory (never the app-data
 * directory), and 「the Mac restarted」 is a new agent restored from that file.
 *
 * Each case loses something on purpose and then checks two things: what the phone ends up saying, and how many times
 * the Mac actually ran the action.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RemoteControlGateway } from '../src/remoteControlCore';
import type { RemoteControlRegisteredTarget } from '../src/remoteControlProcessGateway';
import {
  HOST_TASK_DEADLINE_MS,
  RemoteControlInternetAgent,
  type RemoteControlInternetHostRegistration,
  type RemoteControlInternetHostTransport,
  type RemoteControlInternetReceivedEnvelope,
  type RemoteControlInternetRelayMessageType,
  type RemoteControlInternetSessionRow,
} from '../src/remoteControlInternetAgent';
import {
  readRemoteControlHostRecord,
  writeRemoteControlHostRecord,
  type RemoteControlHostRecord,
} from '../src/remoteControlHostVault';
import type { RemoteControlRelayEnvelope } from '../src/remoteControlRelayContract';
import {
  RemoteControlRelayController,
  type RemoteControlRelayControllerTransport,
} from '../src/remoteControlRelayController';
import { fingerprintRemoteControlRelayPublicKey } from '../src/remoteControlRelayCrypto';

const start = Date.parse('2099-08-30T12:00:00.000Z');
const hostExpiresAt = '2099-09-02T12:00:00.000Z';
const pairingExpiresAt = '2099-08-31T12:00:00.000Z';
const sessionExpiresAt = '2099-08-31T12:00:00.000Z';
const sessionId = '22222222-2222-4222-8222-222222222222';
const controllerId = '33333333-3333-4333-8333-333333333333';

const STILL_RUNNING = 'Mac이 아직 결과를 보내지 않았습니다. 요청은 전달되었고 아직 실행 중일 수 있으니, 목록을 새로고침해 확인한 뒤에 다시 실행하세요.';
const RESTARTED = 'Mac이 다시 시작되어 연결을 복구했습니다. 이전 요청의 완료 여부는 확인할 수 없으니, 목록을 새로고침해 상태를 확인한 뒤 판단하세요.';
const MISSED = 'Mac이 보낸 결과 일부가 만료되어 받지 못했습니다. 그 요청의 완료 여부는 알 수 없으니 목록을 새로고침해 확인하세요.';

type Gate = { hold: Promise<void> | null; fail: string | null };

/** One relay between one Mac and one phone, with switches for what gets lost on the way. */
class Wire implements RemoteControlInternetHostTransport {
  registration: RemoteControlInternetHostRegistration | null = null;
  pairings = 0;
  session: RemoteControlInternetSessionRow | null = null;
  toHost: RemoteControlInternetReceivedEnvelope[] = [];
  toPhone: RemoteControlInternetReceivedEnvelope[] = [];
  /** The next N envelopes in that direction are accepted by the relay and never read (expired unread). */
  loseToHost = 0;
  loseToPhone = 0;
  lostToHost: RemoteControlRelayEnvelope[] = [];
  #relaySequence = 0;
  #accepted = new Map<string, RemoteControlRelayEnvelope>();
  /** Lets the Mac read what is waiting for it. Replaced when the Mac restarts; null while it is down. */
  macPoll: (() => Promise<void>) | null = null;

  next() { this.#relaySequence += 1; return String(this.#relaySequence); }

  // The Mac's side.
  async registerHost(input: RemoteControlInternetHostRegistration) {
    this.registration = input;
    return { expiresAt: hostExpiresAt, hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(input.hostPublicKey) };
  }
  async createPairing() {
    this.pairings += 1;
    return {
      pairingId: `1111111${this.pairings}-1111-4111-8111-111111111111`, expiresAt: pairingExpiresAt,
      hostPublicKey: this.registration!.hostPublicKey,
      hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(this.registration!.hostPublicKey),
    };
  }
  async listSessions() { return this.session ? [{ ...this.session }] : []; }
  async approveSession() {
    this.session = { ...this.session!, approvalState: 'approved', approvedAt: new Date(start).toISOString() };
    return { ...this.session };
  }
  async revokeSession() {}
  async disableHost() {}
  async receiveEnvelopes(_hostId: string, _hostSecret: string, after: string) {
    return this.toHost.filter(item => BigInt(item.relaySequence) > BigInt(after));
  }
  async sendEnvelope(_h: string, _s: string, _sessionId: string, _type: RemoteControlInternetRelayMessageType, envelope: RemoteControlRelayEnvelope) {
    if (this.#accepted.has(envelope.messageId)) return;
    this.#accepted.set(envelope.messageId, envelope);
    if (this.loseToPhone > 0) { this.loseToPhone -= 1; return; }
    this.toPhone.push({ relaySequence: this.next(), envelope });
  }
  async acknowledge() {}

  /** The phone's side of the same relay. */
  phone(): RemoteControlRelayControllerTransport {
    const wire = this;
    return {
      async claimPairing(input) {
        const fingerprint = await fingerprintRemoteControlRelayPublicKey(input.controllerPublicKey);
        wire.session = {
          sessionId, pairingId: input.pairingId, controllerId, controllerName: input.controllerName,
          controllerPublicKey: input.controllerPublicKey, controllerKeyFingerprint: fingerprint,
          approvalState: 'pending', createdAt: new Date(start).toISOString(), expiresAt: sessionExpiresAt, approvedAt: null, revokedAt: null,
        };
        return {
          sessionId, controllerId, hostId: wire.registration!.hostId, hostName: wire.registration!.hostName,
          hostPublicKey: wire.registration!.hostPublicKey,
          hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(wire.registration!.hostPublicKey),
          approvalState: 'pending' as const, expiresAt: sessionExpiresAt,
        };
      },
      async status() {
        return { sessionId, controllerId, approvalState: wire.session!.approvalState, hostEnabled: true,
          hostExpiresAt, sessionExpiresAt, revokedAt: null, hostLastSeenAt: null };
      },
      async sendEnvelope(_hostId, _sessionId, envelope) {
        const previous = wire.#accepted.get(envelope.messageId);
        if (previous) { expect(previous).toEqual(envelope); return; }
        wire.#accepted.set(envelope.messageId, envelope);
        if (wire.loseToHost > 0) { wire.loseToHost -= 1; wire.lostToHost.push(envelope); return; }
        wire.toHost.push({ relaySequence: wire.next(), envelope });
        await wire.macPoll?.();
      },
      async receiveEnvelopes(_hostId, _sessionId, after) {
        return wire.toPhone.filter(item => BigInt(item.relaySequence) > BigInt(after));
      },
      async acknowledge() {},
      async revoke() {},
    };
  }
}

function uuidSequence(prefix: string) {
  let index = 0;
  return () => {
    index += 1;
    return `${prefix}${index.toString(16).padStart(7, '0')}-1111-4111-8111-111111111111`;
  };
}

const temps: string[] = [];
afterAll(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

async function pair(options: { deadlineSoon?: boolean } = {}) {
  const appData = mkdtempSync(join(tmpdir(), 'atz-receipts-e2e-'));
  temps.push(appData);
  /**
   * What becomes of the Mac's record on its way to the disk. `strip`: written as a build from before receipts
   * writes it (the same record without that section). `fail`: every save throws, as on a full disk.
   */
  const faults = { strip: false, fail: false };
  const wire = new Wire();
  const clock = { now: start };
  const gate: Gate = { hold: null, fail: null };
  const executions: string[] = [];
  const targets: RemoteControlRegisteredTarget[] = [{
    internalId: 'private-project-id', name: '내 프로젝트', port: 4317, kind: 'main' as const,
    folderPath: '/Users/private/project', command: 'bun run secret', status: 'stopped' as const,
    actions: ['start' as const],
  }];
  const gateway: RemoteControlGateway = {
    listRegisteredProjects: () => targets,
    executeRegisteredProjectAction: async request => {
      executions.push(request.actionId);
      if (gate.hold) await gate.hold;
      if (gate.fail) throw new Error(gate.fail);
    },
  };
  let processes = 0;
  const build = (restore?: RemoteControlHostRecord) => {
    processes += 1;
    return new RemoteControlInternetAgent({
      gateway, transport: wire, controllerOrigin: 'https://controller.example.test', hostName: '테스트 Mac',
      now: () => clock.now, randomUuid: uuidSequence(String.fromCharCode(96 + processes)), randomSecret: () => 'H'.repeat(43),
      autoPoll: false, ...(restore ? { restore } : {}),
      // Only the per-request deadline fires (at once); every other timer is inert.
      ...(options.deadlineSoon ? {
        setTimer: ((callback: () => void, delay: number) => delay === HOST_TASK_DEADLINE_MS
          ? setTimeout(callback, 20) : 0 as unknown as ReturnType<typeof setTimeout>) as never,
        clearTimer: ((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer)) as never,
      } : {}),
      onRecordChanged: record => {
        if (faults.fail) throw new Error('ENOSPC: no space left on device');
        if (!record) return;
        writeRemoteControlHostRecord(appData, faults.strip
          ? { ...record, sessions: record.sessions.map(({ actionReceipts: _dropped, ...rest }) => rest) }
          : record);
      },
    });
  };
  let agent = build();
  wire.macPoll = () => agent.pollNow();
  const { pairingUrl } = await agent.initialize();

  const controller = new RemoteControlRelayController({
    transport: wire.phone(), pairingUrl, controllerName: '내 iPhone',
    now: () => clock.now, sleep: async () => {}, isOnline: () => true,
  });
  await controller.initialize();
  await agent.pollNow();
  await agent.approveSession(sessionId, agent.status().sessions.find(session => session.sessionId === sessionId)!.sasCode!);
  await controller.refresh();
  await controller.refresh();
  expect(controller.status().state).toBe('online');
  await controller.probeSupportedFeatures(true, true);
  expect(controller.status().supportedFeatures).toContain('codex-new-receipt-v1');
  const controlId = () => controller.status().projects[0]!.controlId;

  return {
    wire, clock, gate, executions, controller, controlId, appData, faults,
    record: () => readRemoteControlHostRecord(appData)!,
    /** The app is updated and reopened: a new process restored from the record file. It resumes the phone itself. */
    async restartMac() {
      const stored = readRemoteControlHostRecord(appData);
      expect(stored).not.toBeNull();
      agent = build(stored!);
      wire.macPoll = () => agent.pollNow();
      await agent.restore();
      await agent.pollNow();
    },
    /** Poll like the portal, once a second. */
    async poll(times: number) {
      for (let index = 0; index < times; index += 1) { clock.now += 1_000; await controller.refresh(); }
    },
  };
}

describe('the phone and the Mac agree on what became of a request', () => {
  test('the Mac ran it and its result expired unread: the phone learns 「completed」, and the Mac ran it once', async () => {
    const setup = await pair();
    setup.wire.loseToPhone = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    expect(setup.executions).toHaveLength(1);
    const actionId = setup.executions[0]!;
    expect(setup.controller.status()).toMatchObject({ busy: true, actionReceipt: null });

    // The first answer the phone reads next arrives past the lost result: it gives the request up as it did before…
    await setup.poll(1);
    const released = await setup.controller.refresh();
    expect(released).toMatchObject({ busy: false, error: MISSED, actionReceipt: null });
    // …and goes on asking, until the Mac says how it ended.
    await setup.poll(3);
    const status = setup.controller.status();
    expect(status).toMatchObject({ busy: false, error: null });
    expect(status.actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(setup.executions).toEqual([actionId]);
    expect(setup.record().sessions[0]!.actionReceipts).toEqual([expect.objectContaining({ actionId, state: 'ok' })]);
  });

  test('the action failed on the Mac and the failure never arrived: the phone shows the Mac\'s reason', async () => {
    const setup = await pair();
    setup.gate.fail = 'port already in use';
    setup.wire.loseToPhone = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    const actionId = setup.executions[0]!;
    await setup.poll(5);
    const stored = setup.record().sessions[0]!.actionReceipts!.find(entry => entry.actionId === actionId)!;
    expect(stored.state).toBe('failed');
    const receipt = setup.controller.status().actionReceipt!;
    expect(receipt).toMatchObject({ actionId, outcome: 'failed', errorCode: stored.code });
    expect(receipt.message).toContain(stored.message!);
    expect(setup.executions).toEqual([actionId]);
  });

  test('the Mac was restarted after running it: the new process answers from its record file', async () => {
    const setup = await pair();
    setup.wire.loseToPhone = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    const actionId = setup.executions[0]!;

    await setup.restartMac();
    const released = await setup.controller.refresh();
    expect(released).toMatchObject({ state: 'online', busy: false, error: RESTARTED, actionReceipt: null });
    await setup.controller.probeSupportedFeatures(true, true);
    await setup.poll(3);
    expect(setup.controller.status().actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    // Asking never ran anything: one execution, by the process that is gone.
    expect(setup.executions).toEqual([actionId]);
  });

  test('the Mac was restarted while running it: it cannot say how it ended, and the phone keeps what it said', async () => {
    const setup = await pair();
    setup.gate.hold = new Promise(() => {});
    // The first process never answers: it is still inside the action when it is replaced.
    const stuck = setup.wire.macPoll!;
    setup.wire.macPoll = async () => { void stuck(); await new Promise(resolve => setTimeout(resolve, 20)); };
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    const actionId = setup.executions[0]!;
    expect(setup.record().sessions[0]!.actionReceipts).toEqual([expect.objectContaining({ actionId, state: 'started' })]);

    setup.gate.hold = null;
    await setup.restartMac();
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: RESTARTED });
    await setup.controller.probeSupportedFeatures(true, true);
    const sentBefore = setup.wire.toHost.length;
    await setup.poll(40);
    // Asked once (the read that finds out whether this process keeps receipts, then the question), told
    // 「interrupted」, and not asked again: nothing on screen changes.
    expect(setup.wire.toHost).toHaveLength(sentBefore + 2);
    expect(setup.controller.status()).toMatchObject({ busy: false, actionReceipt: null });
    expect(setup.record().sessions[0]!.actionReceipts).toEqual([expect.objectContaining({ actionId, state: 'started' })]);
    expect(setup.executions).toEqual([actionId]);
  });

  test('the request never reached the Mac: 「never ran」 is final — the stray envelope is refused, and the retry runs once', async () => {
    const setup = await pair();
    setup.wire.loseToHost = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    expect(setup.executions).toHaveLength(0);
    expect(setup.wire.lostToHost).toHaveLength(1);
    const lost = setup.controller.snapshot()!.pendingActionId!;

    // The phone's question meets the gap; the pairing checkpoint repairs it; the question is asked again.
    await setup.poll(3);
    expect(setup.controller.status()).toMatchObject({ state: 'online', busy: false });
    await setup.controller.probeSupportedFeatures(true, true);
    await setup.poll(3);
    const status = setup.controller.status();
    expect(status.actionReceipt).toMatchObject({ actionId: lost, outcome: 'not-executed' });
    expect(setup.record().sessions[0]!.actionReceipts).toEqual([expect.objectContaining({ actionId: lost, state: 'voided' })]);

    // The envelope turns up after all (it had only been slow): the Mac does not run it.
    setup.wire.toHost.push({ relaySequence: setup.wire.next(), envelope: setup.wire.lostToHost[0]! });
    await setup.wire.macPoll!();
    expect(setup.executions).toHaveLength(0);

    // The person asks again: a new request, run once.
    await setup.controller.sendAction('start', setup.controlId());
    expect(setup.executions).toHaveLength(1);
    expect(setup.executions[0]).not.toBe(lost);
    expect(setup.controller.status().actionReceipt).toBeNull();
  });

  test('the question itself is ordinary traffic: the Mac answers it without running or spending anything', async () => {
    const setup = await pair();
    setup.wire.loseToPhone = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    await setup.poll(6);
    expect(setup.controller.status().actionReceipt).toMatchObject({ outcome: 'completed' });
    // The Mac allows six requests that change something per ten seconds. The first was one; five more still go
    // through inside the same window: asking used none of that budget.
    expect(setup.clock.now - start).toBeLessThan(10_000);
    for (let index = 0; index < 5; index += 1) await setup.controller.sendAction('start', setup.controlId());
    expect(setup.executions).toHaveLength(6);
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow();
    expect(setup.executions).toHaveLength(6);
  });
});

/** The Mac process is ended while it is still inside the action: the tap never gets an answer from it. */
async function endedWhileRunning(setup: Awaited<ReturnType<typeof pair>>): Promise<string> {
  setup.gate.hold = new Promise(() => {});
  const stuck = setup.wire.macPoll!;
  setup.wire.macPoll = async () => { void stuck(); await new Promise(resolve => setTimeout(resolve, 20)); };
  await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
  expect(setup.executions).toHaveLength(1);
  setup.gate.hold = null;
  return setup.executions[0]!;
}

describe('the earlier process ran it and left no trace: the new one never says 「never ran」', () => {
  /**
   * The new process restores the cursor from before the action and reads the same envelope again at the next
   * sequence, carrying a token it never minted. That is all it knows — and the action did run.
   */
  async function afterTheRestart(setup: Awaited<ReturnType<typeof pair>>, actionId: string) {
    await setup.restartMac();
    expect(setup.executions).toEqual([actionId]);
    expect(await setup.controller.refresh()).toMatchObject({ state: 'online', busy: false, error: RESTARTED, actionReceipt: null });
    await setup.controller.probeSupportedFeatures(true, true);
    const sentBefore = setup.wire.toHost.length;
    await setup.poll(40);
    // Asked (the read that finds out whether this process keeps receipts, then the question), told 「unknown」, and
    // not asked again. Nothing on screen changes: the sentence the release showed is still the truth.
    expect(setup.wire.toHost).toHaveLength(sentBefore + 2);
    expect(setup.controller.status()).toMatchObject({ busy: false, actionReceipt: null });
    // Nothing was written about it either — no tombstone a later process could take for a fact.
    expect((setup.record().sessions[0]!.actionReceipts ?? []).some(entry => entry.actionId === actionId)).toBe(false);
    // The person decides: a second tap is a new request, run once.
    await setup.controller.sendAction('start', setup.controlId());
    expect(setup.executions).toHaveLength(2);
    expect(setup.executions[1]).not.toBe(actionId);
  }

  test('a build from before receipts was running it when the app was updated to this one', async () => {
    const setup = await pair();
    setup.faults.strip = true;
    const actionId = await endedWhileRunning(setup);
    expect(setup.record().sessions[0]!.actionReceipts).toBeUndefined();
    // This build keeps receipts from here on.
    setup.faults.strip = false;
    await afterTheRestart(setup, actionId);
  });

  test('this build was running it while every save of its record failed (a full disk)', async () => {
    const setup = await pair();
    setup.faults.fail = true;
    const actionId = await endedWhileRunning(setup);
    expect(setup.record().sessions[0]!.actionReceipts).toBeUndefined();
    // Space is back when the app is opened again.
    setup.faults.fail = false;
    await afterTheRestart(setup, actionId);
  });
});

describe('an action that outlives its reply', () => {
  test('the timed-out reply is lost and the Mac refuses the phone\'s reads while it works: the phone keeps asking and learns how it ended', async () => {
    const setup = await pair({ deadlineSoon: true });
    let release!: () => void;
    setup.gate.hold = new Promise<void>(resolve => { release = resolve; });
    // The Mac answers 「still running, past the deadline」, and that answer expires unread.
    setup.wire.loseToPhone = 1;
    await expect(setup.controller.sendAction('start', setup.controlId())).rejects.toThrow(STILL_RUNNING);
    const actionId = setup.executions[0]!;
    const sentBefore = setup.wire.toHost.length;
    // The first thing the phone reads next shows the hole the lost reply left: it gives the request up as before,
    // and goes on asking about it.
    await setup.poll(1);
    expect(await setup.controller.refresh()).toMatchObject({ busy: false, error: MISSED, actionReceipt: null });
    // A minute of polling while the action still runs. Each read is refused under its id (one action at a time),
    // which is an answer: the phone asks again, with its usual delays — more than the three reads a silent Mac gets.
    await setup.poll(59);
    expect(setup.wire.toHost.length - sentBefore).toBeGreaterThan(3);
    expect(setup.controller.status()).toMatchObject({ busy: false, actionReceipt: null });
    release();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(setup.record().sessions[0]!.actionReceipts).toEqual([expect.objectContaining({ actionId, state: 'ok' })]);
    await setup.poll(60);
    const status = setup.controller.status();
    expect(status).toMatchObject({ busy: false, error: null });
    expect(status.actionReceipt).toMatchObject({ actionId, outcome: 'completed' });
    expect(setup.executions).toEqual([actionId]);
  });
});
