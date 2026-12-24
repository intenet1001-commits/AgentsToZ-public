import { describe, expect, test } from 'bun:test';
import type { RemoteControlGateway } from '../src/remoteControlCore';
import {
  REMOTE_CONTROL_HOST_ACTIVE_WINDOW_MS,
  REMOTE_CONTROL_HOST_DORMANT_LISTEN_AFTER_MS,
  REMOTE_CONTROL_HOST_IDLE_WINDOW_MS,
  RemoteControlInternetAgent,
  remoteControlHostNextPoll,
  remoteControlHostPollDelayMs,
  type RemoteControlHostPollStep,
  type RemoteControlInternetHostRegistration,
  type RemoteControlInternetHostTransport,
  type RemoteControlInternetPairingRegistration,
  type RemoteControlInternetReceivedEnvelope,
  type RemoteControlInternetSessionRow,
  type RemoteControlInternetUnusableDelivery,
} from '../src/remoteControlInternetAgent';
import { parseRemoteControlRelayPairingUrl } from '../src/remoteControlRelayContract';
import {
  exportRemoteControlRelayPublicKey,
  fingerprintRemoteControlRelayPublicKey,
  generateRemoteControlRelayKeyPair,
} from '../src/remoteControlRelayCrypto';
import {
  REMOTE_CONTROL_RELAY_RPCS,
  RemoteControlRelayHostRpcTransport,
  type RemoteControlRelayRpcInvoker,
} from '../src/remoteControlRelayRpcClient';
import { REMOTE_CONTROL_HOST_SILENT_MS } from '../src/remoteControlRelayController';

const start = Date.parse('2099-08-30T12:00:00.000Z');
const sessionId = '22222222-2222-4222-8222-222222222222';
const controllerId = '33333333-3333-4333-8333-333333333333';

class CadenceTransport implements RemoteControlInternetHostTransport {
  registration: RemoteControlInternetHostRegistration | null = null;
  sessions: RemoteControlInternetSessionRow[] = [];
  deliveries: Array<RemoteControlInternetReceivedEnvelope | RemoteControlInternetUnusableDelivery> = [];
  listCalls = 0;
  receiveCalls = 0;
  async registerHost(input: RemoteControlInternetHostRegistration) {
    this.registration = input;
    return {
      expiresAt: '2099-10-30T12:00:00.000Z',
      hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(input.hostPublicKey),
    };
  }
  async createPairing(_input: RemoteControlInternetPairingRegistration) {
    return {
      pairingId: '00000001-1111-4111-8111-111111111111',
      expiresAt: '2099-09-29T12:00:00.000Z',
      hostPublicKey: this.registration!.hostPublicKey,
      hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(this.registration!.hostPublicKey),
      retiredPairingIds: [],
    };
  }
  async listSessions() {
    this.listCalls += 1;
    return this.sessions.map(row => ({ ...row }));
  }
  async approveSession(_hostId: string, _hostSecret: string, id: string) {
    const row = this.sessions.find(candidate => candidate.sessionId === id)!;
    const approved = { ...row, approvalState: 'approved' as const, approvedAt: new Date(start).toISOString() };
    this.sessions = this.sessions.map(candidate => candidate.sessionId === id ? approved : candidate);
    return approved;
  }
  async revokeSession() {}
  async disableHost() {}
  async receiveEnvelopes() {
    this.receiveCalls += 1;
    const waiting = this.deliveries;
    this.deliveries = [];
    return waiting;
  }
  async sendEnvelope() {}
  async acknowledge() {}
}

const gateway: RemoteControlGateway = {
  listRegisteredProjects: () => [],
  executeRegisteredProjectAction: async () => undefined,
};

async function approvedHost(options: { withLastSeen: boolean }) {
  let now = start;
  const delays: number[] = [];
  const timers: Array<() => void> = [];
  const transport = new CadenceTransport();
  const agent = new RemoteControlInternetAgent({
    gateway,
    transport,
    controllerOrigin: 'https://controller.example.test',
    hostName: '테스트 Mac',
    now: () => now,
    randomSecret: () => 'H'.repeat(43),
    onRecordChanged: () => undefined,
    setTimer: (callback, delay) => {
      delays.push(delay);
      timers.push(callback);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => undefined,
  });
  const pairing = await agent.initialize();
  const parsed = parseRemoteControlRelayPairingUrl(pairing.pairingUrl);
  const keys = await generateRemoteControlRelayKeyPair();
  const controllerPublicKey = await exportRemoteControlRelayPublicKey(keys.publicKey);
  transport.sessions = [{
    sessionId,
    pairingId: parsed.bootstrap.pairingId,
    controllerId,
    controllerName: '내 iPhone',
    controllerPublicKey,
    controllerKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(controllerPublicKey),
    approvalState: 'pending',
    createdAt: new Date(start).toISOString(),
    expiresAt: '2099-09-29T12:00:00.000Z',
    approvedAt: null,
    revokedAt: null,
    ...(options.withLastSeen ? { controllerLastSeenAt: new Date(start).toISOString() } : {}),
  }];
  await agent.pollNow();
  const sas = agent.status().sessions[0]!.sasCode!;
  await agent.approveSession(sessionId, sas);
  return {
    agent,
    transport,
    delays,
    advance(ms: number) { now += ms; },
    now: () => now,
    /** Let the host's own timer fire: the poll it scheduled last runs, as it would after that delay. */
    async fireTimer() {
      now += delays.at(-1)!;
      timers.at(-1)!();
      // `pollNow()` joins the poll the timer just started; it does not start another.
      await agent.pollNow().catch(() => undefined);
    },
    calls: () => ({ list: transport.listCalls, receive: transport.receiveCalls }),
    setControllerLastSeen(iso: string) {
      transport.sessions = transport.sessions.map(row => ({ ...row, controllerLastSeenAt: iso }));
    },
  };
}

describe('host relay poll cadence follows controller activity, not session existence', () => {
  test('pure cadence: 1s while a controller is recent, 5s up to 10 minutes, then 20s', () => {
    const base = { nowMs: start, controllerLastSeenAvailable: true, hasSessions: true };
    expect(remoteControlHostPollDelayMs({ ...base, lastControllerActivityAtMs: start - 5_000 })).toBe(1_000);
    expect(remoteControlHostPollDelayMs({ ...base, lastControllerActivityAtMs: start - REMOTE_CONTROL_HOST_ACTIVE_WINDOW_MS })).toBe(5_000);
    expect(remoteControlHostPollDelayMs({ ...base, lastControllerActivityAtMs: start - REMOTE_CONTROL_HOST_IDLE_WINDOW_MS })).toBe(20_000);
  });

  test('an older relay without the controller stamp never sleeps past 5s while a session exists', () => {
    expect(remoteControlHostPollDelayMs({
      nowMs: start,
      lastControllerActivityAtMs: start - 60 * 60_000,
      controllerLastSeenAvailable: false,
      hasSessions: true,
    })).toBe(5_000);
  });

  test('the slowest cadence stays well inside the phone\'s host-silent threshold', () => {
    const slowest = remoteControlHostPollDelayMs({
      nowMs: start,
      lastControllerActivityAtMs: 0,
      controllerLastSeenAvailable: true,
      hasSessions: false,
    });
    // The relay stamps hosts.last_seen_at at most every 10s; poll + stamp gap
    // must still leave the phone room before it calls the Mac silent.
    expect(slowest + 10_000).toBeLessThan(REMOTE_CONTROL_HOST_SILENT_MS / 2 + 1);
  });

  test('an approved but idle session backs off instead of polling every second forever', async () => {
    const host = await approvedHost({ withLastSeen: true });
    host.advance(2 * 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(5_000);
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(20_000);
  });

  test('a phone polling the relay (its last-seen stamp moves) brings the host back to 1s', async () => {
    const host = await approvedHost({ withLastSeen: true });
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(20_000);
    // Relay clock can disagree with ours; only the movement matters.
    host.setControllerLastSeen('2099-08-30T09:00:00.000Z');
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(1_000);
  });

  test('the operator opening the panel wakes a dormant host immediately', async () => {
    const host = await approvedHost({ withLastSeen: true });
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(20_000);
    host.agent.noteOperatorActivity();
    expect(host.delays.at(-1)).toBe(1_000);
  });

  test('the operator panel does not cut short the error backoff of a failing relay', async () => {
    const host = await approvedHost({ withLastSeen: true });
    host.transport.listSessions = async () => { throw new Error('relay down'); };
    for (let i = 0; i < 6; i += 1) await host.agent.pollNow().catch(() => undefined);
    expect(host.delays.at(-1)).toBe(30_000);
    // The dialog polls status every 3s; each call must not force a 1s retry.
    host.agent.noteOperatorActivity();
    expect(host.delays.at(-1)).toBe(30_000);
  });

  test('without the relay stamp an approved session still backs off to 5s, not 1s', async () => {
    const host = await approvedHost({ withLastSeen: false });
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(5_000);
  });

  test('a pending pairing keeps the host at 1s so the approval prompt shows up at once', async () => {
    const host = await approvedHost({ withLastSeen: true });
    host.transport.sessions = host.transport.sessions.map(row => ({ ...row, approvalState: 'pending' as const, approvedAt: null }));
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow().catch(() => undefined);
    expect(host.delays.at(-1)).toBe(1_000);
  });
});

describe('relay rpc exposes the controller last-seen stamp without breaking older schemas', () => {
  class FakeRpc implements RemoteControlRelayRpcInvoker {
    constructor(private readonly row: Record<string, unknown>) {}
    async rpc(name: string) {
      if (name !== REMOTE_CONTROL_RELAY_RPCS.hostListSessions) return { data: [], error: null };
      return { data: [this.row], error: null };
    }
  }
  const publicKey = `B${'A'.repeat(86)}`;
  const row = {
    session_id: sessionId,
    pairing_id: '11111111-1111-4111-8111-111111111111',
    controller_id: controllerId,
    controller_name: '내 iPhone',
    controller_public_key: publicKey,
    controller_key_fingerprint: 'F'.repeat(43),
    approval_state: 'approved',
    created_at: '2099-08-30T12:00:00+00:00',
    expires_at: '2099-08-30T12:30:00+00:00',
    approved_at: '2099-08-30T12:00:00+00:00',
    revoked_at: null,
  };

  test('maps last_seen_at when the relay returns it', async () => {
    const transport = new RemoteControlRelayHostRpcTransport(new FakeRpc({ ...row, last_seen_at: '2099-08-30T12:01:00+00:00' }));
    const [session] = await transport.listSessions('11111111-1111-4111-8111-111111111111', 'S'.repeat(43));
    expect(session?.controllerLastSeenAt).toBe('2099-08-30T12:01:00.000Z');
  });

  test('keeps the field absent (not null) on a relay that predates it', async () => {
    const transport = new RemoteControlRelayHostRpcTransport(new FakeRpc(row));
    const [session] = await transport.listSessions('11111111-1111-4111-8111-111111111111', 'S'.repeat(43));
    expect(session).toBeDefined();
    expect('controllerLastSeenAt' in session!).toBe(false);
  });
});

describe('a dormant host spreads its two relay calls over the cycle so a phone wakes it sooner', () => {
  const DAY_MS = 24 * 60 * 60_000;
  const dormantMs = remoteControlHostPollDelayMs({
    nowMs: start, lastControllerActivityAtMs: 0, controllerLastSeenAvailable: true, hasSessions: true,
  });
  /** The relay stamps `hosts.last_seen_at` only when it is at least this old (migration 20260925010000). */
  const RELAY_STAMP_GAP_MS = 10_000;

  /** One quiet dormant day as the relay sees it: every call, every stamp write, every chance to notice a phone. */
  function quietDormantDay() {
    let at = 0, lastStamp = -Infinity, calls = 0, writes = 0, longestStampGap = 0;
    let step: RemoteControlHostPollStep = 'sessions';
    const noticeAt: number[] = [];
    while (at < DAY_MS) {
      calls += step === 'full' ? 2 : 1;
      if (at - lastStamp >= RELAY_STAMP_GAP_MS) {
        if (Number.isFinite(lastStamp)) longestStampGap = Math.max(longestStampGap, at - lastStamp);
        lastStamp = at;
        writes += 1;
      }
      noticeAt.push(at);
      const next = remoteControlHostNextPoll({ cadenceMs: dormantMs, finished: step, receiveDeferred: step === 'sessions' });
      at += next.delayMs;
      step = next.step;
    }
    const gaps = noticeAt.slice(1).map((value, index) => value - noticeAt[index]!);
    return {
      calls, writes, longestStampGap,
      longestWaitMs: Math.max(...gaps),
      // A phone arriving at a uniformly random moment waits gap/2 inside a gap it lands in with probability gap/total.
      meanWaitMs: gaps.reduce((sum, gap) => sum + gap * gap, 0) / (2 * gaps.reduce((sum, gap) => sum + gap, 0)),
    };
  }

  test('budget: a quiet dormant day makes no more relay calls and no more stamp writes than one poll every 20s', () => {
    // The documented dormant cost: one poll (two calls, one stamp write) every 20s.
    const pollsPerDay = DAY_MS / dormantMs;
    expect(pollsPerDay).toBe(4_320);
    const day = quietDormantDay();
    expect(day.calls).toBeLessThanOrEqual(pollsPerDay * 2);
    expect(day.calls).toBe(8_640);
    expect(day.writes).toBeLessThanOrEqual(pollsPerDay);
    expect(day.writes).toBe(4_320);
  });

  test('wake: the longest wait drops from 20s to 12s and the average from 10s to 5.2s', () => {
    const day = quietDormantDay();
    expect(day.longestWaitMs).toBe(dormantMs - REMOTE_CONTROL_HOST_DORMANT_LISTEN_AFTER_MS);
    expect(day.longestWaitMs).toBe(12_000);
    expect(Math.round(day.meanWaitMs)).toBe(5_200);
    // The message read must land inside the relay's stamp gap, or every call would write.
    expect(REMOTE_CONTROL_HOST_DORMANT_LISTEN_AFTER_MS).toBeLessThan(RELAY_STAMP_GAP_MS);
  });

  test('the host is stamped as often as before, so the phone never calls a sleeping Mac silent', () => {
    const day = quietDormantDay();
    expect(day.longestStampGap).toBe(dormantMs);
    expect(day.longestStampGap + RELAY_STAMP_GAP_MS).toBeLessThan(REMOTE_CONTROL_HOST_SILENT_MS / 2 + 1);
  });

  test('only a dormant cadence is split; every other cadence keeps the whole poll', () => {
    for (const cadenceMs of [1_000, 5_000, 30_000]) {
      for (const finished of ['full', 'sessions', 'messages'] as const) {
        expect(remoteControlHostNextPoll({ cadenceMs, finished, receiveDeferred: finished === 'sessions' }))
          .toEqual({ step: 'full', delayMs: cadenceMs });
      }
    }
    expect(remoteControlHostNextPoll({ cadenceMs: dormantMs, finished: 'full', receiveDeferred: false })).toEqual({ step: 'sessions', delayMs: 20_000 });
    expect(remoteControlHostNextPoll({ cadenceMs: dormantMs, finished: 'sessions', receiveDeferred: true })).toEqual({ step: 'messages', delayMs: 8_000 });
    expect(remoteControlHostNextPoll({ cadenceMs: dormantMs, finished: 'messages', receiveDeferred: false })).toEqual({ step: 'sessions', delayMs: 12_000 });
  });

  async function dormantHost() {
    const host = await approvedHost({ withLastSeen: true });
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(20_000);
    return host;
  }

  test('the timer alternates one call at a time: sessions, then messages 8s later, then sessions 12s later', async () => {
    const host = await dormantHost();
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive });
    expect(host.delays.at(-1)).toBe(8_000);
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(12_000);
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 2, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(8_000);
    // Three steps, three calls — a whole poll would have made six.
    expect(host.calls().list + host.calls().receive - before.list - before.receive).toBe(3);
  });

  test('a message found by the 8s read wakes the host: 1s cadence and whole polls again', async () => {
    const host = await dormantHost();
    await host.fireTimer();
    expect(host.delays.at(-1)).toBe(8_000);
    host.transport.deliveries = [{ relaySequence: '7', unusable: { sessionId, code: 'TEST_UNUSABLE' } }];
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(1_000);
    expect(host.agent.record()?.relayCursor).toBe('7');
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 2 });
  });

  test('a phone whose stamp moved is noticed by the session list, which reads its messages in the same poll', async () => {
    const host = await dormantHost();
    host.setControllerLastSeen('2099-08-30T09:00:00.000Z');
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(1_000);
  });

  test('pollNow() is always a whole poll, even in the middle of a dormant cycle', async () => {
    const host = await dormantHost();
    await host.fireTimer();
    expect(host.delays.at(-1)).toBe(8_000);
    const before = host.calls();
    await host.agent.pollNow();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(20_000);
  });

  test('the operator panel turns the waiting split step into a whole poll at once', async () => {
    const host = await dormantHost();
    await host.fireTimer();
    expect(host.delays.at(-1)).toBe(8_000);
    host.agent.noteOperatorActivity();
    expect(host.delays.at(-1)).toBe(1_000);
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
  });

  test('a failed message read backs off and retries as a whole poll', async () => {
    const host = await dormantHost();
    await host.fireTimer();
    expect(host.delays.at(-1)).toBe(8_000);
    const receive = host.transport.receiveEnvelopes.bind(host.transport);
    host.transport.receiveEnvelopes = async () => { throw new Error('relay down'); };
    await host.fireTimer();
    expect(host.delays.at(-1)).toBe(16_000);
    expect(host.agent.status().error).not.toBeNull();
    host.transport.receiveEnvelopes = receive;
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
    expect(host.agent.status().error).toBeNull();
  });

  test('a relay without the controller stamp never splits: it keeps whole polls at 5s', async () => {
    const host = await approvedHost({ withLastSeen: false });
    host.advance(REMOTE_CONTROL_HOST_IDLE_WINDOW_MS + 60_000);
    await host.agent.pollNow();
    expect(host.delays.at(-1)).toBe(5_000);
    const before = host.calls();
    await host.fireTimer();
    expect(host.calls()).toEqual({ list: before.list + 1, receive: before.receive + 1 });
    expect(host.delays.at(-1)).toBe(5_000);
  });
});
