import type {CommunityAnchorStatusAnswer} from './communityTrustAnchorStatus';

export const COMMUNITY_ENROLLMENT_TRUST_ACTION = 'community.enrollmentTrust' as const;

export interface CommunityEnrollmentTrust {
  screenFingerprint: string;
  profileId: string;
  anchorDigest: string;
}

export interface LocalCommunityEnrollmentTrust extends CommunityEnrollmentTrust { adoption: number }

export function isCommunityEnrollmentTrust(value: unknown): value is CommunityEnrollmentTrust {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const digest = (x: unknown) => typeof x === 'string' && x.length === 64 && /^[0-9a-f]+$/.test(x);
  return Object.keys(v).length === 3 && digest(v.screenFingerprint) && digest(v.anchorDigest)
    && typeof v.profileId === 'string' && v.profileId.length === 36
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v.profileId);
}

/** Control's verified private main link, and the signed Screen helper's existing identity. Re-read
 * the live registration around the independent Screen read to reject removal and same-key re-adoption. */
export async function readCommunityEnrollmentTrust(status: () => Promise<CommunityAnchorStatusAnswer>,
    fingerprint: () => Promise<string | null>): Promise<LocalCommunityEnrollmentTrust | null> {
  const read = async () => {
    const reply = await status();
    if (reply.supported !== true) return null;
    const s = reply.status;
    return s.mode === 'runtime' && s.state === 'active' && s.pinned && s.anchor && s.digest && s.adoption > 0
      ? {profileId: s.anchor.profileId, anchorDigest: s.digest, adoption: s.adoption} : null;
  };
  const first = await read();
  if (!first) return null;
  const screenFingerprint = await fingerprint();
  const last = await read();
  if (!last || last.profileId !== first.profileId || last.anchorDigest !== first.anchorDigest || last.adoption !== first.adoption) return null;
  const result = {screenFingerprint, profileId: last.profileId, anchorDigest: last.anchorDigest};
  return isCommunityEnrollmentTrust(result) ? {...result, adoption: last.adoption} : null;
}

export const COMMUNITY_ENROLLMENT_BIND_ACTION = 'community.enrollmentBind' as const;

export interface CommunityEnrollmentBinding {
  inviteBinding: string;
  recordHash: string;
  devicePublicKey: string;
  deviceSignature: string;
}

/** Canonical unpadded base64url. Keep the browser request and the host's internal bridge on one schema. */
export function isCommunityEnrollmentBinding(value: unknown): value is CommunityEnrollmentBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const hex = (x: unknown) => typeof x === 'string' && x.length === 64 && /^[0-9a-f]+$/.test(x);
  const bytes = (x: unknown, n: number): string | null => {
    if (typeof x !== 'string' || x.length !== Math.ceil(n * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(x)) return null;
    try {
      const raw = atob(x.replace(/-/g, '+').replace(/_/g, '/'));
      return raw.length === n && btoa(raw).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_') === x ? raw : null;
    } catch { return null; }
  };
  return Object.keys(v).length === 4 && hex(v.inviteBinding) && hex(v.recordHash)
    && bytes(v.devicePublicKey, 65)?.charCodeAt(0) === 4 && !!bytes(v.deviceSignature, 64);
}
