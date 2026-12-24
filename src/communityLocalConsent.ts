import {communityBase64, communityBytes, communityObject} from './communityAccessClient';

const DOMAIN = new TextEncoder().encode('agentstoz.community-local-consent/v1\0');
const MAX_PAYLOAD_BYTES = 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ITEMS = [
  'agent-dialogue.ops-receive',
  'agent.instructions',
  'agent.instructions.english-translation',
  'agent.mcp.agy',
  'agent.mcp.claude',
  'agent.mcp.codex',
  'agent.mcp.hermes',
  'community.enroll',
  'computer-use.receive',
  'computer-use.standing',
  'screen.desktop-trust',
  'screen.trusted-receive',
  'teams.receive',
] as const;

type Item = typeof ITEMS[number];

export interface CommunityLocalConsentBody {
  readonly consentId: string;
  readonly communityId: string;
  readonly profileId: string;
  readonly deviceId: string;
  readonly planDigest: string;
  readonly keyEpoch: number;
  readonly items: readonly Item[];
  readonly issuedAt: number;
}

/** Obtain these values from the current, verified local enrollment and a trusted local clock. */
export interface CommunityLocalConsentBinding {
  readonly communityId: string;
  readonly profileId: string;
  readonly deviceId: string;
  readonly planDigest: string;
  readonly keyEpoch: number;
  readonly biometricPublicKey: string;
  readonly earliestIssuedAt: number;
  readonly now: number;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parsePayload(value: unknown): CommunityLocalConsentBody {
  if (!Array.isArray(value) || value.length !== 9 || value[0] !== 1) throw Error('Malformed local consent payload');
  const [, consentId, communityId, profileId, deviceId, planDigest, keyEpoch, rawItems, issuedAt]: unknown[] = value;
  const isId = (id: unknown): id is string => typeof id === 'string' && id.length === 36 && UUID.test(id);
  if (!isId(consentId) || !isId(communityId) || !isId(profileId) || !isId(deviceId)
    || typeof planDigest !== 'string' || planDigest.length !== 64 || !SHA256_HEX.test(planDigest)
    || !positiveInteger(keyEpoch) || !positiveInteger(issuedAt)
    || !Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > ITEMS.length) {
    throw Error('Malformed local consent payload');
  }
  const items = ITEMS.filter(item => rawItems.includes(item));
  if (items.length !== rawItems.length || items.some((item, index) => item !== rawItems[index])
    || (items.includes('agent.instructions.english-translation') && !items.includes('agent.instructions'))) {
    throw Error('Invalid local consent items');
  }
  return Object.freeze({consentId, communityId, profileId, deviceId, planDigest, keyEpoch, items: Object.freeze(items), issuedAt});
}

/** The items must already be in canonical order, exactly as shown in the reviewed intent. */
export function communityLocalConsentPayload(body: CommunityLocalConsentBody): Uint8Array<ArrayBuffer> {
  const {consentId, communityId, profileId, deviceId, planDigest, keyEpoch, items, issuedAt} = parsePayload(
    [1, body.consentId, body.communityId, body.profileId, body.deviceId, body.planDigest, body.keyEpoch, body.items, body.issuedAt],
  );
  return new TextEncoder().encode(JSON.stringify([1, consentId, communityId, profileId, deviceId, planDigest, keyEpoch, items, issuedAt]));
}

export function communityLocalConsentSigningBytes(payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(DOMAIN.length + payload.length);
  bytes.set(DOMAIN);
  bytes.set(payload, DOMAIN.length);
  return bytes;
}

/** Pure verifier. A consumer still owns current-state policy checks and durable replay handling. */
export async function verifyCommunityLocalConsent(envelope: unknown, expected: CommunityLocalConsentBinding): Promise<CommunityLocalConsentBody> {
  const fields = communityObject(envelope, ['payload', 'signature']);
  const payload = communityBytes(fields.payload, MAX_PAYLOAD_BYTES);
  const signature = communityBytes(fields.signature, 64);
  const body = parsePayload(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(payload)));
  if (communityBase64(communityLocalConsentPayload(body)) !== fields.payload) throw Error('Noncanonical local consent payload');
  if (body.communityId !== expected.communityId || body.profileId !== expected.profileId || body.deviceId !== expected.deviceId
    || body.planDigest !== expected.planDigest || body.keyEpoch !== expected.keyEpoch
    || !positiveInteger(expected.earliestIssuedAt) || !positiveInteger(expected.now)
    || body.issuedAt < expected.earliestIssuedAt || body.issuedAt > expected.now) {
    throw Error('Wrong local consent binding');
  }
  const publicKey = communityBytes(expected.biometricPublicKey, 65);
  if (publicKey.length !== 65 || publicKey[0] !== 4 || signature.length !== 64) throw Error('Invalid local consent key or signature');
  const key = await crypto.subtle.importKey('raw', new Uint8Array(publicKey), {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
  if (!await crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, key, new Uint8Array(signature), communityLocalConsentSigningBytes(payload))) {
    throw Error('Invalid local consent signature');
  }
  return body;
}
