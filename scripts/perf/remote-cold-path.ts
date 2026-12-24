/**
 * (G) 휴대폰 냉시작 경로 — 실제 휴대폰 컨트롤러와 실제 Mac 에이전트를 가상 시계 위의 메모리 릴레이로 잇는다.
 *
 *   bun run perf:baseline -- --only coldpath --out docs/perf/remote-cold-path.json
 *   bun run perf:baseline -- --only coldpath --compare docs/perf/remote-cold-path.json
 *
 * ⚠️ `--out`을 빼면 `docs/perf/baseline.json`(다른 Mac에서 잰 26개)을 이 그룹 하나로 덮어쓴다 — 항상 자기 파일을 쓴다.
 *
 * 무엇이 실제이고 무엇이 모형인가:
 * - 실제: `RemoteControlRelayController`(휴대폰), `RemoteControlInternetAgent`(Mac — 박자·dormant 분할·깨우기 조건·
 *   `session.ready`·기능 목록), E2EE 봉투와 순번 검사. 둘 다 이 파일의 가상 시계(`now`·`sleep`·`setTimer`)만 본다.
 * - 모형: 릴레이(메모리. 도장 규칙은 `src/remoteControlRelaySql.ts`와 같다 — 휴대폰 보내기는 항상, 받기는 10초 넘게
 *   묵었을 때만 세션 도장을, Mac 목록·받기는 10초 넘게 묵었을 때만, 보내기는 항상 호스트 도장을 찍는다), RPC 지연 L
 *   (호출마다 L/2 뒤에 릴레이에 반영되고 다시 L/2 뒤에 돌아온다), Mac의 처리 시간(`macWorkMs`, `agents.list`만),
 *   부팅 시간(`bootMs`: 앱 아이콘 → 첫 릴레이 접촉, 측정된 `t_saved` 하한), 포털(React 효과 대신 아래 `PortalDriver`가
 *   `src/remote-control-portal-main.tsx`·`src/RemoteAgentsList.tsx`의 냉시작 읽기를 같은 조건으로 부른다).
 * - 모형에 없는 것: 워크룸 피드·외부 에이전트 피드·사용량 같은 다른 홈 카드의 첫 읽기, 분당 60건 거절,
 *   네트워크 오류. 시간은 그래서 「모형 추정」이고 `reproducible: false`다. 교환 수·RPC 수만 비교 대상이다.
 *
 * 가상 시계는 실제 시간을 쓰지 않는다: 타이머 큐를 차례로 꺼내고, 그 사이에는 마이크로태스크와 진행 중인 WebCrypto
 * 호출(`crypto.subtle`을 감싸 센다)이 모두 끝날 때까지 기다린다. 같은 입력이면 같은 결과다(테스트가 두 번 돌려 본다).
 */
import {
  RemoteControlInternetAgent,
  type RemoteControlInternetHostRegistration,
  type RemoteControlInternetHostTransport,
  type RemoteControlInternetReceivedEnvelope,
  type RemoteControlInternetRelayMessageType,
  type RemoteControlInternetSessionRow,
} from '../../src/remoteControlInternetAgent';
import type {RemoteControlHostRecord} from '../../src/remoteControlHostVault';
import type {RemoteControlGateway} from '../../src/remoteControlCore';
import type {RemoteControlRegisteredTarget} from '../../src/remoteControlProcessGateway';
import type {RemoteControlRelayEnvelope} from '../../src/remoteControlRelayContract';
import {
  isRemoteControlFeaturesUnknown,
  RemoteControlRelayController,
  REMOTE_CONTROL_SELECTED_HOST_POLL_MS,
  type RemoteControlRelayControllerTransport,
} from '../../src/remoteControlRelayController';
import {
  REMOTE_COLD_HINT_RESULT_ATTEMPTS, remoteColdAgentsHint, remoteColdGateNote, remoteColdHintStandsIn, remoteColdGateStart, remoteColdOtherReadsMayRun,
  remoteColdPollProbeMayRun, remoteColdProbeFirst, remoteColdRestOpen, remoteColdRestOpensInMs, remoteColdSweepMayRun, type RemoteColdGate,
} from '../../src/remoteColdStart';
import {fingerprintRemoteControlRelayPublicKey} from '../../src/remoteControlRelayCrypto';
import type {RemoteTerminalGateway} from '../../src/remoteControlTerminalProtocol';
import {normalizeMobileWorkspaceResult} from '../../src/mobileWorkspaceProtocol';
import {MOBILE_AGENTS_ACTION, MOBILE_AGENTS_PERMISSION} from '../../src/mobileAgents';
import {log, record, type Sampled} from './environment';
import {round, type PerfMeasurement} from './stats';

// ── 가상 시계 ────────────────────────────────────────────────────────────────────────────────────────────────

const SUBTLE_METHODS = ['encrypt', 'decrypt', 'sign', 'verify', 'digest', 'generateKey', 'deriveKey', 'deriveBits', 'importKey', 'exportKey', 'wrapKey', 'unwrapKey'] as const;

type Timer = {at: number; seq: number; fn: () => void};

/** A clock that only moves when everything else is waiting on it. `now` is ms since the start of the run. */
export class VirtualClock {
  now = 0;
  #queue: Timer[] = [];
  #seq = 0;
  #activity = 0;
  #crypto = 0;
  #restore: Array<() => void> = [];

  /** Count WebCrypto calls in flight, so `settle()` never moves the clock past a decryption still running. */
  install(): void {
    const subtle = crypto.subtle as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of SUBTLE_METHODS) {
      const original = subtle[name];
      if (typeof original !== 'function') continue;
      const bound = original.bind(subtle);
      subtle[name] = (...args: unknown[]) => {
        this.#crypto += 1; this.#activity += 1;
        return bound(...args).finally(() => { this.#crypto -= 1; this.#activity += 1; });
      };
      this.#restore.push(() => { delete subtle[name]; });
    }
  }
  uninstall(): void { for (const undo of this.#restore.splice(0)) undo(); }

  setTimer = ((fn: () => void, delay: number) => {
    this.#seq += 1; this.#activity += 1;
    this.#queue.push({at: this.now + Math.max(0, Number(delay) || 0), seq: this.#seq, fn});
    return this.#seq as unknown as ReturnType<typeof setTimeout>;
  });
  clearTimer = ((timer: ReturnType<typeof setTimeout>) => {
    const index = this.#queue.findIndex(item => item.seq === (timer as unknown as number));
    if (index >= 0) { this.#queue.splice(index, 1); this.#activity += 1; }
  });
  sleep = (ms: number): Promise<void> => new Promise(resolve => { this.setTimer(resolve, ms); });

  /** Let every promise chain that is not waiting on this clock run to its next wait. */
  async settle(): Promise<void> {
    let last = -1, quiet = 0;
    for (let turn = 0; quiet < 3; turn += 1) {
      if (turn > 200_000) throw new Error('virtual clock: work never settled');
      await new Promise(resolve => setImmediate(resolve));
      if (this.#crypto > 0 || this.#activity !== last) { last = this.#activity; quiet = 0; } else quiet += 1;
    }
  }

  /** Run timers in order until `stop()` or the clock would pass `untilMs`. `afterEach` runs after every settled event. */
  async run(untilMs: number, stop: () => boolean = () => false, afterEach?: () => void): Promise<void> {
    for (;;) {
      await this.settle();
      afterEach?.();
      await this.settle();
      if (stop()) return;
      let next = -1;
      for (let index = 0; index < this.#queue.length; index += 1) {
        const item = this.#queue[index]!, best = next < 0 ? null : this.#queue[next]!;
        if (!best || item.at < best.at || (item.at === best.at && item.seq < best.seq)) next = index;
      }
      if (next < 0 || this.#queue[next]!.at > untilMs) { this.now = Math.max(this.now, untilMs); return; }
      const [timer] = this.#queue.splice(next, 1);
      this.now = timer!.at;
      this.#activity += 1;
      timer!.fn();
    }
  }

  /** Run until a promise settles (it must be waiting on this clock), and return its value. */
  async drive<T>(promise: Promise<T>, limitMs = 10 * 60_000): Promise<T> {
    let done = false, value: T | undefined, failure: unknown, failed = false;
    promise.then(result => { value = result; done = true; }, error => { failure = error; failed = true; done = true; });
    await this.run(this.now + limitMs, () => done);
    if (!done) throw new Error('virtual clock: driven promise did not settle');
    if (failed) throw failure;
    return value as T;
  }
}

// ── 메모리 릴레이 ────────────────────────────────────────────────────────────────────────────────────────────

const EPOCH = Date.parse('2099-08-30T12:00:00.000Z');
const DAY = 86_400_000;
const STAMP_GAP_MS = 10_000;
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const CONTROLLER_ID = '33333333-3333-4333-8333-333333333333';

export type PhoneRpc = 'status' | 'receive' | 'send' | 'ack';
export type MacRpc = 'list' | 'receive' | 'send' | 'ack' | 'other';

type Queued = {relaySequence: string; envelope: RemoteControlRelayEnvelope; at: number};

class ColdRelay implements RemoteControlInternetHostTransport {
  registration: RemoteControlInternetHostRegistration | null = null;
  session: RemoteControlInternetSessionRow | null = null;
  controllerLastSeenAt: number | null = null;
  hostLastSeenAt: number | null = null;
  toHost: Queued[] = [];
  toPhone: Queued[] = [];
  phoneRpc: Record<PhoneRpc, number> = {status: 0, receive: 0, send: 0, ack: 0};
  macRpc: Record<MacRpc, number> = {list: 0, receive: 0, send: 0, ack: 0, other: 0};
  hostStampWrites = 0;
  phoneSendTimes: number[] = [];
  /** When the Mac asked for its session list (its cadence is the gap between two). */
  macListTimes: number[] = [];
  /** From this time on, the Mac's first sight of the phone is recorded (the cold open). */
  watchFrom: number | null = null;
  macSawPhoneAt: number | null = null;
  #lastListedControllerSeen: number | null | undefined = undefined;
  #sequence = 0;
  #accepted = new Map<string, RemoteControlRelayEnvelope>();
  pairings = 0;

  #seed: number;

  /** `jitter`: each RPC takes L × (1 ± jitter), drawn from a seeded sequence — deterministic, but no two timers stay in lockstep. */
  constructor(private readonly clock: VirtualClock, private readonly rpcMs: number, private readonly jitter = 0, seed = 1) { this.#seed = seed >>> 0 || 1; }

  #latency(): number {
    if (!this.jitter) return this.rpcMs;
    this.#seed = (this.#seed * 1_664_525 + 1_013_904_223) >>> 0;
    return Math.round(this.rpcMs * (1 - this.jitter + 2 * this.jitter * (this.#seed / 2 ** 32)) / 10) * 10;
  }

  #at(): number { return EPOCH + this.clock.now; }
  #iso(ms: number | null): string | null { return ms === null ? null : new Date(EPOCH + ms).toISOString(); }
  async #call<T>(op: () => T | Promise<T>): Promise<T> {
    const latency = this.#latency();
    const half = Math.floor(latency / 2);
    await this.clock.sleep(half);
    const value = await op();
    await this.clock.sleep(latency - half);
    return value;
  }
  #stampHost(always: boolean): void {
    const now = this.clock.now;
    if (always || this.hostLastSeenAt === null || now - this.hostLastSeenAt >= STAMP_GAP_MS) { this.hostLastSeenAt = now; this.hostStampWrites += 1; }
  }
  /** The relay returns an envelope only before its own expiry (10 min after it was sealed). */
  #live(item: Queued): boolean { return Date.parse(item.envelope.expiresAt) > this.#at(); }
  #row(): RemoteControlInternetSessionRow { return {...this.session!, controllerLastSeenAt: this.#iso(this.controllerLastSeenAt)}; }
  #sawPhone(): void {
    if (this.watchFrom !== null && this.macSawPhoneAt === null && this.clock.now >= this.watchFrom) this.macSawPhoneAt = this.clock.now;
  }

  // The Mac's side.
  async registerHost(input: RemoteControlInternetHostRegistration) {
    this.registration = input;
    return {expiresAt: new Date(EPOCH + 3 * DAY).toISOString(), hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(input.hostPublicKey)};
  }
  async createPairing() {
    this.macRpc.other += 1;
    return this.#call(async () => {
      this.pairings += 1;
      return {
        pairingId: `1111111${this.pairings % 10}-1111-4111-8111-11111111111${this.pairings % 10}`, expiresAt: new Date(EPOCH + DAY).toISOString(),
        hostPublicKey: this.registration!.hostPublicKey,
        hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(this.registration!.hostPublicKey),
      };
    });
  }
  async listSessions() {
    this.macRpc.list += 1;
    this.macListTimes.push(this.clock.now);
    return this.#call(() => {
      this.#stampHost(false);
      if (!this.session) return [];
      if (this.#lastListedControllerSeen !== undefined && this.#lastListedControllerSeen !== this.controllerLastSeenAt) this.#sawPhone();
      this.#lastListedControllerSeen = this.controllerLastSeenAt;
      return [this.#row()];
    });
  }
  async approveSession() {
    this.macRpc.other += 1;
    return this.#call(() => {
      this.session = {...this.session!, approvalState: 'approved', approvedAt: new Date(this.#at()).toISOString()};
      return this.#row();
    });
  }
  async revokeSession() { this.macRpc.other += 1; }
  async disableHost() { this.macRpc.other += 1; }
  async receiveEnvelopes(_hostId: string, _hostSecret: string, after: string) {
    this.macRpc.receive += 1;
    return this.#call(() => {
      this.#stampHost(false);
      const waiting = this.toHost.filter(item => BigInt(item.relaySequence) > BigInt(after) && this.#live(item));
      if (waiting.some(item => this.watchFrom !== null && item.at >= this.watchFrom)) this.#sawPhone();
      return waiting.map(({relaySequence, envelope}): RemoteControlInternetReceivedEnvelope => ({relaySequence, envelope}));
    });
  }
  async sendEnvelope(_h: string, _s: string, _sessionId: string, _type: RemoteControlInternetRelayMessageType, envelope: RemoteControlRelayEnvelope) {
    this.macRpc.send += 1;
    return this.#call(() => {
      this.#stampHost(true);
      if (this.#accepted.has(envelope.messageId)) return;
      this.#accepted.set(envelope.messageId, envelope);
      this.#sequence += 1;
      this.toPhone.push({relaySequence: String(this.#sequence), envelope, at: this.clock.now});
    });
  }
  async acknowledge() { this.macRpc.ack += 1; return this.#call(() => undefined); }

  /** The phone's side of the same relay. */
  phone(): RemoteControlRelayControllerTransport {
    const relay = this;
    return {
      async claimPairing(input) {
        relay.phoneRpc.send += 1;
        return relay.#call(async () => {
          const fingerprint = await fingerprintRemoteControlRelayPublicKey(input.controllerPublicKey);
          relay.session = {
            sessionId: SESSION_ID, pairingId: input.pairingId, controllerId: CONTROLLER_ID, controllerName: input.controllerName,
            controllerPublicKey: input.controllerPublicKey, controllerKeyFingerprint: fingerprint,
            approvalState: 'pending', createdAt: new Date(relay.#at()).toISOString(), expiresAt: new Date(EPOCH + 29 * DAY).toISOString(),
            approvedAt: null, revokedAt: null,
          };
          return {
            sessionId: SESSION_ID, controllerId: CONTROLLER_ID, hostId: relay.registration!.hostId, hostName: relay.registration!.hostName,
            hostPublicKey: relay.registration!.hostPublicKey,
            hostPublicKeyFingerprint: await fingerprintRemoteControlRelayPublicKey(relay.registration!.hostPublicKey),
            approvalState: 'pending' as const, expiresAt: relay.session.expiresAt,
          };
        });
      },
      async status() {
        relay.phoneRpc.status += 1;
        return relay.#call(() => ({
          sessionId: SESSION_ID, controllerId: CONTROLLER_ID, approvalState: relay.session!.approvalState, hostEnabled: true,
          hostExpiresAt: new Date(EPOCH + 3 * DAY).toISOString(), sessionExpiresAt: relay.session!.expiresAt, revokedAt: null,
          hostLastSeenAt: relay.#iso(relay.hostLastSeenAt),
        }));
      },
      async sendEnvelope(_hostId, _sessionId, envelope) {
        relay.phoneRpc.send += 1;
        return relay.#call(() => {
          relay.controllerLastSeenAt = relay.clock.now;
          if (relay.#accepted.has(envelope.messageId)) return;
          relay.#accepted.set(envelope.messageId, envelope);
          relay.#sequence += 1;
          relay.phoneSendTimes.push(relay.clock.now);
          relay.toHost.push({relaySequence: String(relay.#sequence), envelope, at: relay.clock.now});
        });
      },
      async receiveEnvelopes(_hostId, _sessionId, after) {
        relay.phoneRpc.receive += 1;
        return relay.#call(() => {
          const now = relay.clock.now;
          if (relay.controllerLastSeenAt === null || now - relay.controllerLastSeenAt >= STAMP_GAP_MS) relay.controllerLastSeenAt = now;
          return relay.toPhone.filter(item => BigInt(item.relaySequence) > BigInt(after) && relay.#live(item)).map(({relaySequence, envelope}) => ({relaySequence, envelope}));
        });
      },
      async acknowledge() { relay.phoneRpc.ack += 1; return relay.#call(() => undefined); },
      async revoke() {},
    };
  }

  resetCounts(): void {
    for (const key of Object.keys(this.phoneRpc) as PhoneRpc[]) this.phoneRpc[key] = 0;
    for (const key of Object.keys(this.macRpc) as MacRpc[]) this.macRpc[key] = 0;
    this.hostStampWrites = 0;
    this.phoneSendTimes = [];
  }
}

// ── Mac ─────────────────────────────────────────────────────────────────────────────────────────────────────

function uuidSequence(prefix: string) {
  let index = 0;
  return () => { index += 1; return `${prefix}${index.toString(16).padStart(7, '0')}-1111-4111-8111-111111111111`; };
}

function projectTargets(count: number): RemoteControlRegisteredTarget[] {
  return Array.from({length: count}, (_, index) => ({
    internalId: `project-${String(index).padStart(3, '0')}`, name: `프로젝트 ${index + 1}`, port: 4000 + index, kind: 'main' as const,
    folderPath: `/fixture/project-${index}`, command: 'bun run dev', status: 'stopped' as const, actions: ['start' as const],
  }));
}

// ── 포털 모형 ────────────────────────────────────────────────────────────────────────────────────────────────

export type ColdRequestLabel = 'probe' | 'probe.extended' | `projects.list#${number}` | 'workspace-roots.list' | 'agents.list' | string;
export interface ColdRequest {label: ColdRequestLabel; calledAt: number; settledAt: number | null; ok: boolean | null; error?: string}

/**
 * Which order the phone asks in. `current`: the portal before S2 (the baseline the later commits are judged against).
 * `s2`: after S2 — the same decisions as src/remoteColdStart.ts (probe first only with unknown features, the poll's probe,
 * the sweep, roots and the weekly card behind the gate the visible screen's first read opens). `planned`: today's portal,
 * S2 and S5 — 「에이전트」 read first with the anchor this phone saved last time, then page 0.
 */
export type ColdOrder = 'current' | 's2' | 'planned';

/**
 * The portal's cold-start reads, under the same conditions as the real effects (each is named after its source):
 * - `connectHost` (remote-control-portal-main.tsx): refresh → owed capability probe → `projects.list` page 0.
 * - the 1 s poll: refresh, then the owed probe when online, idle and without an error.
 * - the sweep effect + `loadAllProjects`: the remaining pages, when online, not busy and a next page exists (3 attempts).
 * - the first-list retry: 1.5 s after online without a list, up to 10 tries, probe then page 0 when idle.
 * - workspace roots: once, when online and idle.
 * - `RemoteAgentsList`: `agents.list` once online, the first page is in and `workspace-v1` is known, anchored on the first
 *   project of that page; again every 20 s.
 */
class PortalDriver {
  requests: ColdRequest[] = [];
  #pollInFlight = false;
  #stopped = false;
  #sweeping = false;
  #sweepAttempts = 0;
  #sweepScheduled = false;
  #rootsRequested = false;
  #weeklyAsked = false;
  #firstListArmed = false;
  #agentsInFlight = false;
  #agentsAskedAt: number | null = null;
  /** S5: the saved-anchor read's answer (when, and the id it named), standing in for the list's first read. */
  #agentsHint: {at: number; anchor: string} | null = null;
  liveAt: number | null = null;
  projectsAt: number | null = null;
  #gate: RemoteColdGate | null = null;
  #gateTimerFor: RemoteColdGate | null = null;

  constructor(private readonly clock: VirtualClock, readonly controller: RemoteControlRelayController, readonly order: ColdOrder,
    /** S5: the first project id this phone saved last time (src/remoteProjectOptionsCache.ts) and the token it was minted under. */
    readonly saved: {anchor: string | null; token: string} | null = null) {
    const sendAction = controller.sendAction.bind(controller);
    controller.sendAction = ((action: string, controlId?: string, page?: number, ...rest: unknown[]) => {
      const label = action === 'protocol.capabilities' ? 'probe' : action === 'protocol.capabilities.extended' ? 'probe.extended'
        : action === 'projects.list' ? `projects.list#${page ?? 0}` : action;
      return this.#track(label, () => (sendAction as (...args: unknown[]) => Promise<unknown>)(action, controlId, page, ...rest));
    }) as typeof controller.sendAction;
  }

  #track<T>(label: string, run: () => Promise<T>): Promise<T> {
    const entry: ColdRequest = {label, calledAt: this.clock.now, settledAt: null, ok: null};
    this.requests.push(entry);
    return run().then(value => { entry.settledAt = this.clock.now; entry.ok = true; return value; },
      error => { entry.settledAt = this.clock.now; entry.ok = false; entry.error = error instanceof Error ? error.message.slice(0, 120) : String(error); throw error; });
  }

  stop(): void { this.#stopped = true; }

  /** S2's order (and everything after it). */
  get #planned(): boolean { return this.order !== 'current'; }
  /** The cold-start gate (planned only): open = steps 4–5 may start. An open gate is dropped, as the portal does. */
  #restOpen(): boolean {
    if (!this.#planned) return true;
    if (this.#gate && remoteColdRestOpen(this.#gate, this.clock.now)) this.#gate = null;
    return this.#gate === null;
  }
  #note(event: 'connected' | 'projects' | 'screen' | 'open'): void {
    if (!this.#gate) return;
    this.#gate = event === 'open' ? null : remoteColdGateNote(this.#gate, event, this.clock.now);
    void this.#restOpen();
  }

  async connectHost(): Promise<void> {
    const controller = this.controller;
    if (this.#planned) this.#gate = remoteColdGateStart(this.clock.now);
    try {
      let next = await controller.refresh();
      // The portal renders the refreshed status before this continuation reaches the request lane: the e2e timeline on the
      // real bundle (「cold-path-timeline」) sees the roots read go out ahead of the probe. Its effects run here to keep that order.
      this.effects();
      if (next.state === 'online' && !next.busy) {
        const probeNow = this.#planned ? remoteColdProbeFirst({featuresKnown: next.supportedFeatures !== null}) : true;
        if (probeNow && controller.capabilityProbeOwed()) next = await controller.probeSupportedFeatures(false, true);
        // S5, as connectHost: the saved anchor's read on its own path, capped, before page 0.
        const hint = this.order === 'planned' && this.saved ? remoteColdAgentsHint({
          featuresKnown: next.supportedFeatures !== null, workspaceSupported: next.supportedFeatures?.includes('workspace-v1') ?? false,
          sameToken: controller.snapshot()?.sessionToken === this.saved.token, projectsReceived: next.projectListReceived,
          savedAnchor: this.saved.anchor,
        }) : null;
        let hinted = false;
        if (hint && !next.busy) {
          this.#agentsInFlight = true;
          try {
            await this.#track('agents.hint', () => controller.sendTerminal({operation: 'workspace', requestId: crypto.randomUUID(), targetId: hint,
              workspace: {action: MOBILE_AGENTS_ACTION}}, undefined, {resultAttempts: REMOTE_COLD_HINT_RESULT_ATTEMPTS}));
            hinted = true;
            this.#agentsHint = {at: this.clock.now, anchor: hint};
            if (this.liveAt === null) this.liveAt = this.clock.now;
          } catch { /* a hint */ } finally { this.#agentsInFlight = false; }
          next = controller.status();
          if (next.state === 'online' && remoteColdProbeFirst({featuresKnown: next.supportedFeatures !== null}) && controller.capabilityProbeOwed() && !next.busy) {
            next = await controller.probeSupportedFeatures(false, true);
          }
        }
        const page0 = !next.busy && next.state === 'online' ? controller.sendAction('projects.list', undefined, 0) : null;
        if (hinted) this.#note('screen');
        if (page0) await page0;
        this.#note('connected');
      } else this.#note('open');
    } catch (error) { this.#note('connected'); throw error; }
  }

  startPoll(): void {
    const tick = () => {
      if (this.#stopped) return;
      this.clock.setTimer(tick, REMOTE_CONTROL_SELECTED_HOST_POLL_MS);
      if (this.#pollInFlight) return;
      this.#pollInFlight = true;
      void (async () => {
        try {
          const next = await this.controller.refresh();
          if (next.state === 'online' && this.controller.capabilityProbeOwed() && !next.busy && !next.error
            && (!this.#planned || remoteColdPollProbeMayRun({restOpen: this.#restOpen(), featuresKnown: next.supportedFeatures !== null,
              connecting: this.#gate?.connecting ?? false,
              screenWaitsOnProbe: next.supportedFeatures !== null && !next.supportedFeatures.includes('workspace-v1') && next.extendedCapabilitiesChecked !== true}))) {
            await this.controller.probeSupportedFeatures(false, true);
          }
        } catch { /* the portal reports it; the next poll asks again */ } finally { this.#pollInFlight = false; }
      })();
    };
    this.clock.setTimer(tick, REMOTE_CONTROL_SELECTED_HOST_POLL_MS);
  }

  /** The React effects, evaluated after every settled event. */
  effects(): void {
    if (this.#stopped) return;
    const status = this.controller.status();
    if (status.projectListReceived && this.projectsAt === null) this.projectsAt = this.clock.now;
    if (status.projectListReceived && status.supportedFeatures !== null) this.#note('projects');
    const restOpen = this.#restOpen();
    // The portal's timer for a gate that opens on time alone.
    if (this.#gate && this.#gateTimerFor !== this.#gate) {
      this.#gateTimerFor = this.#gate;
      this.clock.setTimer(() => {}, remoteColdRestOpensInMs(this.#gate, this.clock.now));
    }
    if (status.state !== 'online') return;
    // Sweep: the remaining pages (planned: step 5; the Home screen is what is on screen here).
    if (status.nextPage !== null && !status.busy && !this.#sweeping && !this.#sweepScheduled && this.#sweepAttempts < 3
      && remoteColdSweepMayRun({restOpen, workroomPanelVisible: false, olderMac: false})) {
      this.#sweepScheduled = true;
      this.clock.setTimer(() => { this.#sweepScheduled = false; this.#sweepAttempts += 1; void this.#sweep(); }, 0);
    }
    // First-list retry (armed once; its attempts re-check the list).
    if (!status.projectListReceived && !this.#firstListArmed) {
      this.#firstListArmed = true;
      const attempt = async (left: number): Promise<void> => {
        const now = this.controller.status();
        if (this.#stopped || now.state !== 'online' || now.projectListReceived) return;
        if (now.busy) { if (left > 0) this.clock.setTimer(() => void attempt(left - 1), 1500); return; }
        try {
          const probeNow = this.#planned ? remoteColdProbeFirst({featuresKnown: this.controller.status().supportedFeatures !== null}) : true;
          if (probeNow && this.controller.capabilityProbeOwed()) await this.controller.probeSupportedFeatures(false, true);
          if (!this.controller.status().busy) await this.controller.sendAction('projects.list', undefined, 0);
          else if (left > 0) this.clock.setTimer(() => void attempt(left - 1), 1500);
        } catch { if (left > 0) this.clock.setTimer(() => void attempt(left - 1), 1500); }
      };
      this.clock.setTimer(() => void attempt(10), 1500);
    }
    // Workspace roots, once.
    if (!status.busy && !this.#rootsRequested && remoteColdOtherReadsMayRun({restOpen})) {
      this.#rootsRequested = true;
      void this.controller.sendAction('workspace-roots.list').catch(() => undefined);
    }
    // Home's 주간 잔여 card: mounted (folded) beside 「에이전트」 with the same anchor, it reads once the features name the
    // workspace and page 0 is in — usage.weekly, then the per-account read (src/RemoteWeeklyUsageCard.tsx). The e2e timeline
    // on the real bundle sends it ahead of 「에이전트」, so it is evaluated first.
    const weeklyAnchor = status.projects[0]?.controlId;
    if (weeklyAnchor && status.supportedFeatures?.includes('workspace-v1') && !this.#weeklyAsked && remoteColdOtherReadsMayRun({restOpen})) {
      this.#weeklyAsked = true;
      const read = (action: string) => this.#track(action, () => this.controller.sendTerminal({operation: 'workspace', requestId: crypto.randomUUID(),
        targetId: weeklyAnchor, workspace: {action} as never}));
      void read('usage.weekly').then(() => read('usage.weekly.accounts')).catch(() => undefined);
    }
    // 「에이전트」.
    const anchor = status.projects[0]?.controlId;
    // As the list: the hint stands in for its first read only while its id is a live project's (src/remoteColdStart.ts).
    const due = this.#agentsAskedAt === null ? !remoteColdHintStandsIn(this.#agentsHint, status.projects, this.clock.now)
      : this.clock.now - this.#agentsAskedAt >= 20_000;
    if (anchor && status.projectListReceived && status.supportedFeatures?.includes('workspace-v1') && !this.#agentsInFlight && due) {
      this.#agentsInFlight = true;
      this.#agentsAskedAt = this.clock.now;
      void this.#track('agents.list', () => this.controller.sendTerminal({operation: 'workspace', requestId: crypto.randomUUID(), targetId: anchor, workspace: {action: MOBILE_AGENTS_ACTION}}))
        .then(() => { this.#note('screen'); if (this.liveAt === null) this.liveAt = this.clock.now; })
        .catch(error => { if (!isRemoteControlFeaturesUnknown(error)) this.#note('screen'); })
        .finally(() => { this.#agentsInFlight = false; });
    }
  }

  async #sweep(): Promise<void> {
    if (this.#sweeping) return;
    this.#sweeping = true;
    try {
      let previous = -1;
      for (let guard = 0; guard < 50; guard += 1) {
        const next = this.controller.status().nextPage;
        if (next === null || next <= previous || this.#stopped) return;
        await this.controller.sendAction('projects.list', undefined, next);
        previous = next;
      }
    } catch { /* bounded by the attempt budget */ } finally { this.#sweeping = false; }
  }
}

// ── 한 번의 냉시작 ────────────────────────────────────────────────────────────────────────────────────────────

export type MacCadence = 'active' | 'idle' | 'dormant';

export interface ColdOpenOptions {
  /** One relay RPC's latency L (ms): the middle of the spread `rpcJitter` gives each call. */
  rpcMs: number;
  /** Each RPC takes L × (1 ± this), seeded from the run's own options (default 0.25). 0 = every call exactly L. */
  rpcJitter?: number;
  /** How long the phone was closed: active < 60 s, idle < 10 min, dormant beyond (the Mac's own cadence windows). */
  mac: MacCadence;
  /** The Mac was restarted (an update) while the phone was closed: a new token, no feature list, `session.ready` waiting. */
  macRestarted?: boolean;
  /** Where in the Mac's poll cycle the phone opens: added to the closed time (0..19 s sweeps a dormant cycle). */
  phaseMs?: number;
  /** App icon → first relay contact (bundle, vault, getSession, membership). Measured `t_saved` lower bound: 2.2 s. */
  bootMs?: number;
  /** The Mac's work time for `agents.list` (other requests answer at once). */
  macWorkMs?: number;
  /** How long one open lasts (RPCs are counted over it). */
  windowMs?: number;
  /** Registered projects (20 per page). */
  projects?: number;
  order?: ColdOrder;
}

export interface ColdOpenRun {
  options: Required<ColdOpenOptions>;
  /** All times are ms after the app icon was tapped (open = 0). */
  touchAt: number | null;
  /** The Mac first saw the phone (its stamp moved in a session list, or a message from it was read). */
  macSawPhoneAt: number | null;
  /** W: from the phone's first relay contact to the Mac seeing it. */
  wakeMs: number | null;
  projectsAt: number | null;
  liveAt: number | null;
  /** Phone requests that finished at or before `liveAt`, in finishing order (the lane is FIFO). */
  critical: string[];
  requests: ColdRequest[];
  phoneRpc: Record<PhoneRpc, number>;
  macRpc: Record<MacRpc, number>;
  /** Phone → Mac messages in the busiest 60 s of the open. */
  maxPhoneSendsPerMinute: number;
  /** The gap between the Mac's last two session lists before the open (its cadence: 1 s, 5 s or 20 s). */
  macCadenceAtOpen: number;
}

const CLOSED_MS: Record<MacCadence, number> = {active: 20_000, idle: 3 * 60_000, dormant: 12 * 60_000};

export async function simulateColdOpen(input: ColdOpenOptions): Promise<ColdOpenRun> {
  const options: Required<ColdOpenOptions> = {
    macRestarted: false, phaseMs: 0, bootMs: 2_200, macWorkMs: 250, windowMs: 120_000, projects: 50, order: 'planned', rpcJitter: 0.25, ...input,
  };
  const clock = new VirtualClock();
  clock.install();
  const seed = options.rpcMs * 7_919 + options.phaseMs + (options.macRestarted ? 104_729 : 0) + ['active', 'idle', 'dormant'].indexOf(options.mac) * 15_485_863;
  const relay = new ColdRelay(clock, options.rpcMs, options.rpcJitter, seed);
  const targets = projectTargets(options.projects);
  const gateway: RemoteControlGateway = {listRegisteredProjects: () => targets, executeRegisteredProjectAction: async () => {}};
  const terminalGateway: RemoteTerminalGateway = async (request, bindings) => {
    // Home's 주간 잔여 card (mounted inside the folded 「더 보기」): an empty answer, like a Mac with nothing read yet.
    if (request.operation === 'workspace' && request.workspace.action === 'usage.weekly') {
      return normalizeMobileWorkspaceResult({kind: 'workspace', action: 'usage.weekly', weeklyUsage: []});
    }
    if (request.operation === 'workspace' && request.workspace.action === 'usage.weekly.accounts') {
      return normalizeMobileWorkspaceResult({kind: 'workspace', action: 'usage.weekly.accounts', weeklyAccounts: []});
    }
    if (request.operation !== 'workspace' || request.workspace.action !== MOBILE_AGENTS_ACTION) throw new Error('이 측정 Mac에는 없는 요청입니다.');
    await clock.sleep(options.macWorkMs);
    // A control id is HMAC(session token, project): after a restart the phone's saved ids name nothing here.
    if (!bindings.some(binding => binding.controlId === request.targetId)) throw new Error(MOBILE_AGENTS_PERMISSION);
    return normalizeMobileWorkspaceResult({kind: 'workspace', action: MOBILE_AGENTS_ACTION, agents: {rows: []}});
  };
  let hostRecord: RemoteControlHostRecord | null = null;
  let processes = 0;
  let alive = {value: true};
  const build = (restore?: RemoteControlHostRecord) => {
    processes += 1;
    // One Mac process: when it is replaced (an update), its timers never fire again and its relay calls never return.
    const process = {value: true};
    alive = process;
    const transport = new Proxy(relay, {get: (target, property) => {
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? (...args: unknown[]) => process.value ? value.apply(target, args) : new Promise(() => {}) : value;
    }});
    return new RemoteControlInternetAgent({
      gateway, transport, controllerOrigin: 'https://controller.example.test', hostName: '측정 Mac',
      now: () => EPOCH + clock.now, monotonicNow: () => clock.now,
      randomUuid: uuidSequence(String.fromCharCode(96 + processes)), randomSecret: () => 'H'.repeat(43),
      autoPoll: true, clearTimer: clock.clearTimer,
      setTimer: ((fn: () => void, delay: number) => clock.setTimer(() => { if (process.value) fn(); }, delay)) as typeof clock.setTimer,
      terminalGateway, workspaceSupported: true,
      onRecordChanged: next => { hostRecord = next ? structuredClone(next) : null; },
      ...(restore ? {restore} : {}),
    });
  };
  try {
    // Pairing, approval and a few seconds of use (as on the phone the person used last).
    let agent = build();
    const {pairingUrl} = await clock.drive(agent.initialize());
    const first = new RemoteControlRelayController({
      transport: relay.phone(), pairingUrl, controllerName: '측정 iPhone',
      now: () => EPOCH + clock.now, sleep: clock.sleep, isOnline: () => true,
    });
    await clock.drive(first.initialize());
    await clock.drive(agent.pollNow());
    const pending = agent.status().sessions.find(session => session.sessionId === SESSION_ID);
    if (!pending?.sasCode) throw new Error('cold path: the session did not reach the Mac');
    await clock.drive(agent.approveSession(SESSION_ID, pending.sasCode));
    for (let index = 0; index < 4 && first.status().state !== 'online'; index += 1) {
      await clock.drive(first.refresh());
      await clock.drive(clock.sleep(1_000));
    }
    if (first.status().state !== 'online') throw new Error(`cold path: pairing ended ${first.status().state}`);
    const lastUse = new PortalDriver(clock, first, options.order === 'planned' ? 's2' : options.order);
    lastUse.startPoll();
    // Let the pairing settle (a slow relay can bring a second `session.ready`), then learn the features and the first page.
    await clock.run(clock.now + 5_000);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await clock.drive(first.probeSupportedFeatures(true, true));
        await clock.drive(first.sendAction('projects.list', undefined, 0));
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
        await clock.run(clock.now + 2_000);
      }
    }
    await clock.run(clock.now + 10_000);
    lastUse.stop();
    await clock.run(clock.now + 3_000);
    const snapshot = first.snapshot();
    if (!snapshot) throw new Error('cold path: no session snapshot to restore');
    // What the portal saved from that page 0 (rememberRemoteProjectOptions): S5's anchor.
    const saved = {anchor: first.status().projects[0]?.controlId ?? null, token: snapshot.sessionToken};

    // Closed.
    const closedMs = CLOSED_MS[options.mac] + options.phaseMs;
    const openAt = clock.now + closedMs;
    if (options.macRestarted) {
      // Updated soon after the phone closed: by the open the new process has settled into the same cadence, and on a dormant
      // Mac its `session.ready` has passed the relay's 10-minute TTL.
      await clock.run(clock.now + 5_000);
      const stored = hostRecord;
      if (!stored) throw new Error('cold path: the Mac kept no record to restart from');
      alive.value = false;
      agent = build(stored);
      await clock.drive(agent.restore());
    }
    await clock.run(openAt);
    const lists = relay.macListTimes;
    const cadenceAtOpen = lists.length >= 2 ? lists.at(-1)! - lists.at(-2)! : -1;
    relay.resetCounts();
    relay.watchFrom = openAt;

    // Open: boot, then the portal.
    await clock.run(openAt + options.bootMs);
    const controller = new RemoteControlRelayController({
      transport: relay.phone(), restoredSession: snapshot, controllerName: '측정 iPhone',
      now: () => EPOCH + clock.now, sleep: clock.sleep, isOnline: () => true,
    });
    const touchStart = relay.phoneRpc.status + relay.phoneRpc.receive + relay.phoneRpc.send;
    const driver = new PortalDriver(clock, controller, options.order, saved);
    driver.startPoll();
    void driver.connectHost().catch(() => undefined);
    const touchAt = openAt + options.bootMs; // the restored path's first call is the relay status, at once
    await clock.run(openAt + options.windowMs, () => false, () => driver.effects());
    driver.stop();
    alive.value = false;
    void touchStart;

    const at = (value: number | null) => value === null ? null : value - openAt;
    const liveAt = at(driver.liveAt);
    const critical = driver.requests.filter(request => request.settledAt !== null && driver.liveAt !== null && request.settledAt <= driver.liveAt)
      .sort((a, b) => a.settledAt! - b.settledAt!).map(request => request.label);
    const sends = relay.phoneSendTimes;
    let maxPerMinute = 0;
    for (let index = 0; index < sends.length; index += 1) {
      let count = 0;
      for (let other = index; other < sends.length && sends[other]! - sends[index]! < 60_000; other += 1) count += 1;
      maxPerMinute = Math.max(maxPerMinute, count);
    }
    return {
      options, touchAt: at(touchAt), macSawPhoneAt: at(relay.macSawPhoneAt),
      wakeMs: relay.macSawPhoneAt === null ? null : relay.macSawPhoneAt - touchAt,
      projectsAt: at(driver.projectsAt), liveAt, critical,
      requests: driver.requests.map(request => ({...request, calledAt: request.calledAt - openAt, settledAt: at(request.settledAt)})),
      phoneRpc: {...relay.phoneRpc}, macRpc: {...relay.macRpc}, maxPhoneSendsPerMinute: maxPerMinute, macCadenceAtOpen: cadenceAtOpen,
    };
  } finally {
    clock.uninstall();
  }
}

// ── 묶음 · 기준선 ─────────────────────────────────────────────────────────────────────────────────────────────

export const COLD_PATH_RPC_MS = [100, 200, 300, 400, 500, 600] as const;
export const COLD_PATH_CADENCES: readonly MacCadence[] = ['active', 'idle', 'dormant'];
/** Phases across one dormant cycle (the Mac's 20 s), one second apart. */
export const COLD_PATH_PHASES_MS: readonly number[] = Array.from({length: 20}, (_, index) => index * 1_000);

export interface ColdPathSummary {
  key: string;
  mac: MacCadence;
  macRestarted: boolean;
  rpcMs: number;
  runs: number;
  liveMean: number; liveP50: number; liveMax: number;
  projectsMean: number; projectsMax: number;
  wakeMean: number; wakeMax: number;
  criticalExchanges: number;
  phoneRpcPerOpen: number;
  maxPhoneSendsPerMinute: number;
  failures: number;
}

const mean = (values: number[]) => round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length), 1);
const p50 = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.ceil(sorted.length * 0.5) - 1] ?? 0; };

export function summarizeColdRuns(runs: readonly ColdOpenRun[]): ColdPathSummary {
  const first = runs[0]!.options;
  const ok = runs.filter(run => run.liveAt !== null);
  const live = ok.map(run => run.liveAt!), projects = runs.filter(run => run.projectsAt !== null).map(run => run.projectsAt!);
  const wake = runs.filter(run => run.wakeMs !== null).map(run => run.wakeMs!);
  const phoneRpc = runs.map(run => run.phoneRpc.status + run.phoneRpc.receive + run.phoneRpc.send + run.phoneRpc.ack);
  return {
    key: `${first.mac}${first.macRestarted ? '.restarted' : ''}.rpc${first.rpcMs}`,
    mac: first.mac, macRestarted: first.macRestarted, rpcMs: first.rpcMs, runs: runs.length,
    liveMean: mean(live), liveP50: p50(live), liveMax: live.length ? Math.max(...live) : 0,
    projectsMean: mean(projects), projectsMax: projects.length ? Math.max(...projects) : 0,
    wakeMean: mean(wake), wakeMax: wake.length ? Math.max(...wake) : 0,
    criticalExchanges: Math.max(0, ...ok.map(run => run.critical.length)),
    phoneRpcPerOpen: Math.max(0, ...phoneRpc),
    maxPhoneSendsPerMinute: Math.max(0, ...runs.map(run => run.maxPhoneSendsPerMinute)),
    failures: runs.length - ok.length,
  };
}

export async function simulateColdGrid(input: {rpcMs: readonly number[]; cadences: readonly MacCadence[]; restarted: readonly boolean[]; phasesMs: readonly number[]; order?: ColdOrder}): Promise<ColdPathSummary[]> {
  const out: ColdPathSummary[] = [];
  for (const restarted of input.restarted) for (const mac of input.cadences) for (const rpcMs of input.rpcMs) {
    const runs: ColdOpenRun[] = [];
    for (const phaseMs of input.phasesMs) runs.push(await simulateColdOpen({rpcMs, mac, macRestarted: restarted, phaseMs, order: input.order ?? 'planned'}));
    out.push(summarizeColdRuns(runs));
  }
  return out;
}

/** (G) for `run-baseline.ts`: one measurement per Mac state × restart × L, plus the counts that are reproducible. */
export async function measureColdPath(): Promise<Record<string, PerfMeasurement>> {
  log('G 휴대폰 냉시작 경로 — 실제 컨트롤러 + 실제 Mac 에이전트, 가상 시계 (L 100–600ms × active/idle/dormant × Mac 재시작 × 위상 20)');
  const started = performance.now();
  const summaries = await simulateColdGrid({rpcMs: COLD_PATH_RPC_MS, cadences: COLD_PATH_CADENCES, restarted: [false, true], phasesMs: COLD_PATH_PHASES_MS});
  log(`G 끝 — ${summaries.length}조합 × ${COLD_PATH_PHASES_MS.length}위상, ${Math.round(performance.now() - started)}ms`);
  return coldPathMeasurements(summaries);
}

export function coldPathMeasurements(summaries: readonly ColdPathSummary[]): Record<string, PerfMeasurement> {
  const where = 'scripts/perf/remote-cold-path.ts: 실제 RemoteControlRelayController + 실제 RemoteControlInternetAgent(가상 시계, 박자·dormant 분할 그대로) + 메모리 릴레이(SQL과 같은 도장 규칙) + 포털 냉시작 읽기 모형. 앱 아이콘 = 0, 부팅 2.2초, agents.list 처리 0.25초. 표본 = 위상 0..19초(1초 간격).';
  const data = (samples: number[]): Sampled => ({samples, loadavg: {start: [0, 0, 0], end: [0, 0, 0]}});
  const out: Record<string, PerfMeasurement> = {};
  for (const summary of summaries) {
    const id = `remote.coldpath.${summary.key}`;
    const state = `${summary.mac}${summary.macRestarted ? ' · Mac 재시작 뒤' : ''} · L ${summary.rpcMs}ms`;
    // The model's times are not a measured speed: shown, never a regression gate.
    out[`${id}.t-live`] = record({method: `${where} ${state}: 앱 아이콘부터 「에이전트」 agents.list 답까지(가상 시각).`, reproducible: false,
      notes: `평균 ${summary.liveMean}ms · 최대 ${summary.liveMax}ms · t_projects 평균 ${summary.projectsMean}ms · W 평균 ${summary.wakeMean}ms(최대 ${summary.wakeMax}) · 실패 ${summary.failures}`,
      data: data([summary.liveMean, summary.liveP50, summary.liveMax])});
    out[`${id}.critical-exchanges`] = record({unit: 'count', method: `${where} ${state}: t_live까지 끝난 휴대폰 요청 수(직렬 레인, 위상 중 최대).`, reproducible: true,
      data: data([summary.criticalExchanges, summary.criticalExchanges, summary.criticalExchanges])});
    out[`${id}.phone-rpc-per-open`] = record({unit: 'count', method: `${where} ${state}: 한 번 열 때(120초) 휴대폰 RPC 수(status·receive·send·ack, 위상 중 최대).`, reproducible: true,
      regressionFloor: 10, data: data([summary.phoneRpcPerOpen, summary.phoneRpcPerOpen, summary.phoneRpcPerOpen])});
    out[`${id}.stalled-opens`] = record({unit: 'count', method: `${where} ${state}: 120초 안에 「에이전트」가 살아나지 않은 위상 수(0쪽을 다시 묻는 길이 없어 멈춘 열기).`, reproducible: true,
      regressionFloor: 1, data: data([summary.failures, summary.failures, summary.failures])});
  }
  return out;
}
