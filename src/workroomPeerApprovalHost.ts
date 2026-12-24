import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { verifyScreenWorkroomSignature } from './screenWorkroomDirectProtocol';
import {
  parseWorkroomPeerApprovalBinding, parseWorkroomPeerApprovalChallenge, workroomPeerApprovalBytes,
  workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, workroomPeerApprovalUuid, workroomPeerChallengeBytes,
  AGENT_MOBILE_CONFIRMATION, SCREEN_WORKROOM_PEER_OPEN, WORKROOM_PEER_APPROVAL_TTL_MS,
  type SignedWorkroomPeerApprovalChallenge, type WorkroomPeerApprovalBinding, type WorkroomPeerApprovalChallenge,
  type WorkroomPeerApprovalReceipt, type WorkroomPeerApprovalState,
} from './workroomPeerApprovalProtocol';

const MAX_REQUESTS = 64;
const MAX_PENDING = 8;
/** One requester cannot take every open slot and block other devices' approvals until expiry. */
const MAX_PENDING_PER_REQUESTER = 2;
const MAX_APPROVERS = 8;
const RECEIPT_TTL_MS = 10 * 60_000;

type ApprovalRequester = Pick<WorkroomPeerApprovalBinding, 'controllerSessionId' | 'requesterDeviceId' | 'requesterKeyFingerprint'>;
type LiveApproval = {
  /** The approval key from this host's own explicit approver enrollment. */
  approverPublicKey: Uint8Array;
  workroomLabel: string;
};
type Entry = {
  challenge: WorkroomPeerApprovalChallenge;
  group: Entry[];
  signature: Promise<string | null>;
  state: WorkroomPeerApprovalState;
  approvedSignature?: string;
  deadline: number;
};
type ApprovalHostOptions = {
  /** Synchronously verify the original controller, running Workroom, current grant revision and approved device. */
  binding: (binding: Readonly<WorkroomPeerApprovalBinding>) => LiveApproval | null;
  /** Use the host signing key previously pinned at enrollment, separate from the relay ECDH key. */
  signChallenge: (challenge: Uint8Array) => Promise<string>;
  wallClock?: () => number;
  monotonicClock?: () => number;
  nonce?: () => string;
  bootId?: string;
};

function sameRequester(first: ApprovalRequester, second: ApprovalRequester): boolean {
  return first.controllerSessionId === second.controllerSessionId && first.requesterDeviceId === second.requesterDeviceId &&
    first.requesterKeyFingerprint === second.requesterKeyFingerprint;
}

function sameBinding(first: WorkroomPeerApprovalBinding, second: WorkroomPeerApprovalBinding): boolean {
  return sameRequester(first, second) && first.purpose === second.purpose && first.workroomSessionId === second.workroomSessionId &&
    first.approverKeyFingerprint === second.approverKeyFingerprint && first.grantRevision === second.grantRevision;
}

/** A host-scoped ledger. The transport supplies authenticated requester and approver identities. */
export class WorkroomPeerApprovalHost {
  readonly bootId: string;
  private readonly entries = new Map<string, Entry>();
  private readonly clock: () => number;
  private readonly wallClock: () => number;
  private readonly nonce: () => string;
  /** Told the nonce of a request whose state an approver changed (a waiting Screen open wakes on it). Never throws into approve. */
  private readonly listeners = new Set<(nonce: string) => void>();

  constructor(readonly hostId: string, private readonly options: ApprovalHostOptions) {
    this.bootId = options.bootId ?? randomUUID();
    if (!workroomPeerApprovalUuid(hostId) || !workroomPeerApprovalUuid(this.bootId)) throw new TypeError('Invalid Workroom approval host identity.');
    this.clock = options.monotonicClock ?? (() => performance.now());
    this.wallClock = options.wallClock ?? Date.now;
    this.nonce = options.nonce ?? (() => randomBytes(32).toString('hex'));
  }

  private live(binding: WorkroomPeerApprovalBinding): LiveApproval | null {
    try {
      const live = this.options.binding(binding);
      if (!live || live.approverPublicKey.byteLength !== 65 || live.approverPublicKey[0] !== 4 ||
          createHash('sha256').update(live.approverPublicKey).digest('hex') !== binding.approverKeyFingerprint) return null;
      return live;
    } catch {
      return null;
    }
  }

  private current(row: Entry): LiveApproval | null {
    if (row.state !== 'pending' && row.state !== 'approved') return null;
    if (this.clock() >= row.deadline) {
      row.state = 'expired';
      return null;
    }
    const live = this.live(row.challenge);
    if (!live) row.state = 'revoked';
    // A renamed session is still the exact session with the signed label the person reviewed.
    return live;
  }

  private receipt(row: Entry): WorkroomPeerApprovalReceipt {
    return { requestId: row.challenge.requestId, nonce: row.challenge.nonce, state: row.state };
  }

  private prune() {
    const now = this.clock();
    for (const row of this.entries.values()) {
      if (now >= row.deadline + RECEIPT_TTL_MS) this.entries.delete(row.challenge.nonce);
      else if (now >= row.deadline && (row.state === 'pending' || row.state === 'approved')) row.state = 'expired';
    }
  }

  async begin(input: unknown, requestId: string): Promise<SignedWorkroomPeerApprovalChallenge | null> {
    return this.beginMany([input], requestId);
  }

  async beginMany(inputs: readonly unknown[], requestId: string): Promise<SignedWorkroomPeerApprovalChallenge | null> {
    if (inputs.length < 1 || inputs.length > MAX_APPROVERS || !workroomPeerApprovalUuid(requestId)) return null;
    const bindings: WorkroomPeerApprovalBinding[] = [];
    for (const input of inputs) {
      const binding = parseWorkroomPeerApprovalBinding(input);
      if (!binding || bindings.some(other => !sameRequester(other, binding) || other.workroomSessionId !== binding.workroomSessionId || other.purpose !== binding.purpose ||
        other.approverKeyFingerprint === binding.approverKeyFingerprint)) return null;
      bindings.push(binding);
    }
    const binding = bindings[0];
    if (!binding) return null;
    this.prune();
    for (const row of this.entries.values()) {
      const prior = row.challenge;
      if (!sameRequester(prior, binding) || prior.purpose !== binding.purpose) continue;
      if (prior.requestId === requestId) {
        if (row.group.length !== bindings.length || !bindings.every(item => row.group.some(entry => sameBinding(entry.challenge, item)))) return null;
        return this.signedGroup(row.group);
      }
      if ((prior.workroomSessionId === binding.workroomSessionId || binding.purpose === AGENT_MOBILE_CONFIRMATION) && this.current(row)) return null;
    }
    const requests = [...this.entries.values()].filter(row => row.group[0] === row);
    const open = requests.filter(row => row.group.some(entry => entry.state === 'pending' || entry.state === 'approved'));
    if (requests.length >= MAX_REQUESTS || open.length >= MAX_PENDING ||
      open.filter(row => sameRequester(row.challenge, binding)).length >= MAX_PENDING_PER_REQUESTER) return null;

    const issuedAt = this.wallClock();
    const deadline = this.clock() + WORKROOM_PEER_APPROVAL_TTL_MS;
    const challenges: WorkroomPeerApprovalChallenge[] = [];
    for (const item of bindings) {
      const live = this.live(item);
      if (!live) return null;
      const challenge = parseWorkroomPeerApprovalChallenge({
        ...item, hostId: this.hostId, hostBootId: this.bootId, requestId, nonce: this.nonce(),
        issuedAt, expiresAt: issuedAt + WORKROOM_PEER_APPROVAL_TTL_MS, workroomLabel: live.workroomLabel,
      });
      if (!challenge || this.entries.has(challenge.nonce) || challenges.some(other => other.nonce === challenge.nonce)) return null;
      challenges.push(challenge);
    }

    const group: Entry[] = [];
    for (const challenge of challenges) {
      const row: Entry = {
        challenge: Object.freeze(challenge), group,
        signature: Promise.resolve().then(() => this.options.signChallenge(workroomPeerChallengeBytes(challenge)))
          .then(signature => workroomPeerApprovalSignature(signature) ? signature : null, () => null),
        state: 'pending', deadline,
      };
      group.push(row);
      this.entries.set(challenge.nonce, row);
    }
    return this.signedGroup(group);
  }

  private async signedGroup(group: Entry[]): Promise<SignedWorkroomPeerApprovalChallenge | null> {
    const signed = await Promise.all(group.map(async row => ({ row, reply: await this.signed(row) })));
    return signed.find(({ row, reply }) => reply && this.current(row))?.reply ?? null;
  }

  private async signed(row: Entry): Promise<SignedWorkroomPeerApprovalChallenge | null> {
    const signature = await row.signature;
    if (!signature) {
      if (row.state === 'pending') row.state = 'cancelled';
      return null;
    }
    return this.current(row) ? { challenge: { ...row.challenge }, signature } : null;
  }

  /**
   * An approver's inbox. Screen opens are left out unless the approver asked for them (`screen`): an approver app that
   * predates them would refuse its whole inbox over one row it cannot read (review 2026-12-17).
   */
  async pending(approverKeyFingerprint: string, options: { screen?: boolean } = {}): Promise<SignedWorkroomPeerApprovalChallenge[]> {
    if (!workroomPeerApprovalFingerprint(approverKeyFingerprint)) return [];
    this.prune();
    const signed = await Promise.all([...this.entries.values()]
      .filter(row => row.challenge.approverKeyFingerprint === approverKeyFingerprint && row.state === 'pending' && this.current(row) &&
        (options.screen === true || row.challenge.purpose !== SCREEN_WORKROOM_PEER_OPEN))
      .map(async row => {
        const result = await this.signed(row);
        return row.state === 'pending' ? result : null;
      }));
    return signed.filter((row): row is SignedWorkroomPeerApprovalChallenge => row !== null);
  }

  async approve(approverKeyFingerprint: string, nonce: string, signature: string, approverActive = () => true): Promise<WorkroomPeerApprovalReceipt | null> {
    const row = this.entries.get(nonce);
    if (!row || row.challenge.approverKeyFingerprint !== approverKeyFingerprint || !workroomPeerApprovalSignature(signature) || !approverActive()) return null;
    if (row.state !== 'pending') {
      if (row.approvedSignature !== signature || (row.state !== 'approved' && row.state !== 'consumed')) return null;
      this.current(row);
      return this.receipt(row);
    }
    if (!await row.signature) return null;
    const live = this.current(row);
    if (!live || !await verifyScreenWorkroomSignature(live.approverPublicKey, workroomPeerApprovalBytes(row.challenge), signature)) return null;
    if (!this.current(row) || !approverActive()) return null;
    if (row.state === 'pending') {
      row.approvedSignature = signature;
      row.state = 'approved';
      // Every nonce of the group: a waiter may hold any of them (the one `signedGroup` returned is the first that signed,
      // not always the first of the group — review 2026-12-17).
      for (const entry of row.group.length ? row.group : [row]) this.notify(entry.challenge.nonce);
    }
    return row.approvedSignature === signature ? this.receipt(row) : null;
  }

  /** Called with each nonce of a request's group when one of its approvers approved. Returns the unsubscribe. */
  onApproved(listener: (nonce: string) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(nonce: string): void {
    for (const listener of [...this.listeners]) {
      try { listener(nonce); } catch { /* a waiter must not break an approval */ }
    }
  }

  status(requester: ApprovalRequester, nonce: string): WorkroomPeerApprovalReceipt | null {
    this.prune();
    const row = this.entries.get(nonce);
    if (!row || !sameRequester(row.challenge, requester)) return null;
    for (const entry of row.group) this.current(entry);
    const states = row.group.map(entry => entry.state);
    const state = (['consumed', 'approved', 'pending'] as const).find(value => states.includes(value)) ?? row.state;
    return { ...this.receipt(row), state };
  }

  cancel(requester: ApprovalRequester, nonce: string): WorkroomPeerApprovalReceipt | null {
    const row = this.entries.get(nonce);
    if (!row || !sameRequester(row.challenge, requester)) return null;
    for (const entry of row.group) if (this.current(entry)) entry.state = 'cancelled';
    return this.status(requester, nonce);
  }

  agentRequest(requester: ApprovalRequester, requestId: string): WorkroomPeerApprovalChallenge | undefined {
    this.prune();
    return [...this.entries.values()].find(({ challenge }) => challenge.purpose === AGENT_MOBILE_CONFIRMATION &&
      challenge.requestId === requestId && sameRequester(challenge, requester))?.challenge;
  }

  approvedForRoom(requester: ApprovalRequester, workroomSessionId: string, nonce: string): WorkroomPeerApprovalBinding[] {
    return this.approvedFor(requester, workroomSessionId, nonce);
  }

  approvedForAgent(requester: ApprovalRequester, requestId: string, nonce: string): WorkroomPeerApprovalBinding[] {
    const challenge = this.entries.get(nonce)?.challenge;
    return challenge?.requestId === requestId ? this.approvedFor(requester, challenge.workroomSessionId, nonce, AGENT_MOBILE_CONFIRMATION) : [];
  }

  /** The approved rows of a Screen open (`SCREEN_WORKROOM_PEER_OPEN`) for exactly this open id. */
  approvedForScreen(requester: ApprovalRequester, openId: string, nonce: string): WorkroomPeerApprovalBinding[] {
    return this.approvedFor(requester, openId, nonce, SCREEN_WORKROOM_PEER_OPEN);
  }

  private approvedFor(requester: ApprovalRequester, workroomSessionId: string, nonce: string,
    purpose?: WorkroomPeerApprovalBinding['purpose']): WorkroomPeerApprovalBinding[] {
    const row = this.entries.get(nonce);
    if (!row || !sameRequester(row.challenge, requester) || row.challenge.workroomSessionId !== workroomSessionId || row.challenge.purpose !== purpose) return [];
    return row.group.filter(entry => entry.state === 'approved' && this.current(entry)).map(({ challenge }) => ({
      ...requester, workroomSessionId, ...(purpose ? { purpose } : {}), approverKeyFingerprint: challenge.approverKeyFingerprint, grantRevision: challenge.grantRevision,
    }));
  }

  /** The only operation that spends an approval. It must share the host's guarded reconnect transaction. */
  consume(input: unknown, nonce: string): WorkroomPeerApprovalReceipt | null {
    const binding = parseWorkroomPeerApprovalBinding(input);
    const row = this.entries.get(nonce);
    if (!row || !binding) return null;
    const approved = row.group.find(entry => entry.state === 'approved' && sameBinding(entry.challenge, binding) && this.current(entry));
    if (!approved) return null;
    approved.state = 'consumed';
    for (const entry of row.group) if (entry.state === 'pending' || entry.state === 'approved') entry.state = 'cancelled';
    return { ...this.receipt(row), state: 'consumed' };
  }
}
