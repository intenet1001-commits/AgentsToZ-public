import {createHash, randomBytes} from 'node:crypto';
import type {CommunityAnchorLink} from './communityTrustAnchorStatus';
import {isCommunityEnrollmentBinding, isCommunityEnrollmentTrust, type LocalCommunityEnrollmentTrust, type CommunityEnrollmentTrust, type CommunityEnrollmentBinding} from './communityEnrollmentTrust';

export interface EnrollmentChannelScope {
  /** Captured at construction of this internet agent's actual authenticated database transport. */
  relayProject: string;
  /** Host-minted session, stable approved controller/host, exact project and current grant revision. */
  owner: string; device: string; target: string; revision: number;
  active(): boolean;
}

/** One short lease per internet session. A native, separately signed Main owns the actual one-use
 * transaction; this sidecar never supplies a device approval or a caller-selected channel. */
export function createCommunityEnrollmentChannel(link: CommunityAnchorLink | undefined | null,
    read: () => Promise<LocalCommunityEnrollmentTrust | null>, isCurrentProject: (project: string) => boolean, now: () => number = () => performance.now()) {
  type Lease = {channel: string; scopeID: string; project: string; valid: () => boolean; until: number;
    trust?: LocalCommunityEnrollmentTrust; bound?: CommunityEnrollmentBinding};
  const leases = new Map<string, Lease>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const cancel = async (owner: string, lease: Lease) => {
    if (leases.get(owner) !== lease) return;
    leases.delete(owner);
    if (!leases.size && timer) {clearInterval(timer); timer = undefined;}
    if (link?.verifiedMain) await link.request({operation: 'community-invite-cancel', channel: lease.channel}).catch(() => {});
  };
  const current = (lease: Lease) => {
    try { return !!link?.verifiedMain && now() < lease.until && lease.valid(); } catch { return false; }
  };
  const sameTrust = (a: LocalCommunityEnrollmentTrust, b: LocalCommunityEnrollmentTrust) =>
    a.adoption === b.adoption && a.profileId === b.profileId && a.anchorDigest === b.anchorDigest && a.screenFingerprint === b.screenFingerprint;
  const sweep = () => { for (const [owner, lease] of leases) if (!current(lease)) void cancel(owner, lease); };
  async function request(scope: EnrollmentChannelScope, binding?: CommunityEnrollmentBinding): Promise<CommunityEnrollmentTrust> {
    if (!link?.verifiedMain || !scope.active() || !scope.owner.startsWith('internet:') || !isCurrentProject(scope.relayProject)) throw Error('승인된 인터넷 워크룸을 다시 여세요.');
    const scopeID = createHash('sha256').update(JSON.stringify(['agentstoz.channel.v1', scope.relayProject,
      scope.owner, scope.device, scope.target, scope.revision])).digest('hex');
    sweep();
    let lease = leases.get(scope.owner);
    if (lease && lease.scopeID !== scopeID) {void cancel(scope.owner, lease); lease = undefined;}
    if (!lease) {
      if (binding || leases.size >= 4) throw Error('iPhone에서 커뮤니티 연결 준비를 다시 시작하세요.');
      // A delayed cancellation from a completed/expired attempt cannot cancel the next attempt
      // by the same user and device. This identifier never leaves the two trusted Mac processes.
      lease = {channel: randomBytes(32).toString('hex'), scopeID, project: scope.relayProject, until: now() + 120_000, valid: scope.active};
      leases.set(scope.owner, lease);
      if (!timer) {timer = setInterval(sweep, 500); timer.unref();}
    }
    const activeLease = lease;
    const live = () => leases.get(scope.owner) === activeLease && current(activeLease) && scope.active() && isCurrentProject(scope.relayProject);
    try {
      const local = await read();
      if (!local || !live() || (lease.trust && !sameTrust(lease.trust, local))) throw Error('커뮤니티 등록 또는 인터넷 워크룸 권한을 확인하세요.');
      const trust = {screenFingerprint: local.screenFingerprint, profileId: local.profileId, anchorDigest: local.anchorDigest};
      if (!binding && lease.bound) {
        // The phone re-checks the currently selected account after Mac approval and Face ID.
        // A consumed native transaction must never be re-armed by that read.
        return trust;
      }
      const reply = await link.request({operation: binding ? 'community-invite-bind' : 'community-invite-ready',
        channel: lease.channel, ...trust, ...binding});
      if (Object.keys(reply).length !== 1 || reply.success !== true || !live()) throw Error('이 Mac과 iPhone에서 같은 커뮤니티 연결을 다시 준비하세요.');
      lease.trust = local;
      if (binding) lease.bound = {...binding};
      return trust;
    } catch (error) {await cancel(scope.owner, lease); throw error;}
  }

  // Main calls this again on the private local route at both acceptance and final consumption.
  // No username, key material or transaction proof is returned to the native peer.
  async function verifies(input: unknown): Promise<boolean> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    const v = input as Record<string, unknown>;
    if (typeof v.channel !== 'string') return false;
    const lease = [...leases.values()].find(entry => entry.channel === v.channel);
    if (!lease?.trust || !current(lease) || !isCurrentProject(lease.project)) return false;
    const before = lease.trust, bound = lease.bound;
    if (v.phase === 'ready') {
      const {channel, phase, ...coordinates} = v;
      if (!isCommunityEnrollmentTrust(coordinates) || coordinates.profileId !== before.profileId
          || coordinates.anchorDigest !== before.anchorDigest || coordinates.screenFingerprint !== before.screenFingerprint) return false;
    } else if (Object.keys(v).length !== 4 || !bound || !isCommunityEnrollmentBinding(bound)
        || bound.inviteBinding !== v.inviteBinding || bound.recordHash !== v.recordHash || bound.devicePublicKey !== v.devicePublicKey) return false;
    const after = await read();
    return !!after && sameTrust(before, after) && current(lease) && isCurrentProject(lease.project)
      && !!lease.trust && sameTrust(lease.trust, before) && (v.phase === 'ready' || lease.bound === bound) && [...leases.values()].includes(lease);
  }
  return {request, verifies};
}
