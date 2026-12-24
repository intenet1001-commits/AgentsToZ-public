// The runtime community trust anchor (Phase 1, self-hosted community): the anchor value, its digest and fingerprint,
// the shared keychain record and the one change rule. Pure and Node-only (it reuses the build-time seal parser), so it
// is mirrored byte-for-byte by the two Swift cores, CommunityControlTrustAnchor.swift and ScreenCommunityTrustAnchor.swift,
// and all three are held to tests/fixtures/community-anchor-golden.json. A sealed owner build never reaches any of it.
// Never import this from communityControlFailureText.ts or from a portal bundle (tests/community-trust-anchor.test.ts).
import {createHash} from 'node:crypto';
import {COMMUNITY_CONFIG_INFO_KEY, COMMUNITY_RUNTIME_TRUST_INFO_KEY, COMMUNITY_SHARED_KEYCHAIN_GROUP, parseCommunityBuildConfig,
  type CommunityBuildConfig} from '../scripts/communityBuildConfig';

export const COMMUNITY_ANCHOR_DIGEST_DOMAIN = 'agentstoz.community-anchor/v1';
/**
 * The one access group Control, Screen and Viewer share. Only Control writes the record; the others read it. The same
 * constant the runtime build's entitlements name (scripts/communityBuildConfig.ts), so the two cannot drift.
 */
export const COMMUNITY_ANCHOR_KEYCHAIN_GROUP = COMMUNITY_SHARED_KEYCHAIN_GROUP;
export const COMMUNITY_ANCHOR_KEYCHAIN_SERVICE = 'com.intenet.agentstozbycs.community-anchor.v1';
export const COMMUNITY_ANCHOR_KEYCHAIN_ACCOUNT = 'anchor';
export const COMMUNITY_ANCHOR_RECORD_MAX_BYTES = 1024;
export const COMMUNITY_ANCHOR_PIN_MAX_BYTES = 256;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const HEX64 = /^[0-9a-f]{64}$/;
const RECORD_KEYS = 'adoption,anchor,digest,generation,previous,setAt,source,state,v';
const PIN_KEYS = 'adoption,confirmedAt,digest,v';

export type CommunityAnchor = CommunityBuildConfig;
export type CommunityTrustMode = 'sealed' | 'runtime' | 'none' | 'malformed';
export type CommunityAnchorState = 'provisional' | 'active' | 'cleared';
export type CommunityAnchorRecord = Readonly<{adoption: number; anchor: CommunityAnchor | null; digest: string | null; generation: number;
  previous: string | null; setAt: number; source: 'control'; state: CommunityAnchorState; v: 1}>;
export type CommunityAnchorPin = Readonly<{adoption: number; confirmedAt: number; digest: string; v: 1}>;
export type CommunityAnchorEvent =
  | Readonly<{type: 'confirm'; anchor: unknown; now: number}>
  | Readonly<{type: 'activate'; digest: string; adoption: number; now: number}>
  | Readonly<{type: 'reset'; now: number}>;
/** `expectedGeneration` null is SecItemAdd from no item; a number is a compare-and-swap on kSecAttrGeneric. */
export type CommunityAnchorDecision =
  | Readonly<{result: 'write'; expectedGeneration: number | null; record: CommunityAnchorRecord}>
  | Readonly<{result: 'no-write'}>
  | Readonly<{result: 'refuse'; code: 'community-anchor-invalid' | 'community-anchor-mismatch' | 'community-anchor-unavailable'}>;

const invalidRecord = () => new Error('Invalid community anchor record');
const counter = (value: unknown, min: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The build's mode, fixed at signing time by its Info.plist. Only `runtime` ever reads an anchor. */
export function communityTrustMode(info: Readonly<Record<string, unknown>>): CommunityTrustMode {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(info, key);
  const seal = has(COMMUNITY_CONFIG_INFO_KEY), marker = has(COMMUNITY_RUNTIME_TRUST_INFO_KEY);
  if (seal && marker) return 'malformed';
  if (seal) return 'sealed';
  if (marker) return info[COMMUNITY_RUNTIME_TRUST_INFO_KEY] === 'runtime' ? 'runtime' : 'malformed';
  return 'none';
}

/** Exactly the seal's rules: an anchor is what a seal would be. */
export function parseAnchor(value: unknown): CommunityAnchor { return parseCommunityBuildConfig(value); }

/** Each field as a 4-byte big-endian UTF-8 byte length and its bytes, so no two field lists share a preimage. */
export function lpPreimage(fields: readonly string[]): Buffer {
  return Buffer.concat(fields.flatMap(field => {
    const bytes = Buffer.from(field, 'utf8'), length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return [length, bytes];
  }));
}
export function lpDigest(fields: readonly string[]): string { return createHash('sha256').update(lpPreimage(fields)).digest('hex'); }
export function anchorDigest(anchor: unknown): string {
  const a = parseAnchor(anchor);
  return lpDigest([COMMUNITY_ANCHOR_DIGEST_DOMAIN, a.origin, a.issuerPublicKey, a.profileId]);
}
/** A sealed build's effective digest: the same function over its seal's three values. */
export function sealDigest(seal: unknown): string { return anchorDigest(seal); }

/** The first 80 digest bits in Crockford base32, most significant bit first: XXXX-XXXX-XXXX-XXXX. */
export function fingerprint(digest: string): string {
  if (!HEX64.test(digest)) throw Error('Invalid community anchor digest');
  let value = 0, bits = 0, out = '';
  for (const byte of Buffer.from(digest.slice(0, 20), 'hex')) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; out += CROCKFORD[(value >>> bits) & 31]; }
    value &= (1 << bits) - 1;
  }
  return out.match(/.{4}/g)!.join('-');
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'number') return JSON.stringify(value);
  if (plainObject(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  throw invalidRecord();
}
function decodeCanonical(input: Uint8Array | string, max: number): {bytes: Buffer; value: Record<string, unknown>} {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  if (bytes.length > max) throw invalidRecord();
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); } catch { throw invalidRecord(); }
  if (!plainObject(value)) throw invalidRecord();
  return {bytes, value};
}

function checkedRecord(v: Record<string, unknown>): CommunityAnchorRecord {
  if (Object.keys(v).sort().join(',') !== RECORD_KEYS || v.v !== 1 || v.source !== 'control'
    || !counter(v.generation, 1) || !counter(v.adoption, 1) || !counter(v.setAt, 0)
    || !(v.previous === null || (typeof v.previous === 'string' && HEX64.test(v.previous)))) throw invalidRecord();
  let anchor: CommunityAnchor | null = null;
  if (v.anchor !== null) { try { anchor = parseAnchor(v.anchor); } catch { throw invalidRecord(); } }
  if (v.state === 'provisional' || v.state === 'active') {
    if (!anchor || v.digest !== anchorDigest(anchor)) throw invalidRecord();
  } else if (v.state === 'cleared') {
    if (anchor || v.digest !== null || v.previous === null) throw invalidRecord();
  } else throw invalidRecord();
  return Object.freeze({adoption: v.adoption as number, anchor, digest: v.digest as string | null, generation: v.generation as number,
    previous: v.previous as string | null, setAt: v.setAt as number, source: 'control', state: v.state, v: 1});
}
/** Only the canonical bytes of a valid record; `generation` is the item's kSecAttrGeneric text when it was read. */
export function parseRecord(input: Uint8Array | string, generation?: string): CommunityAnchorRecord {
  const {bytes, value} = decodeCanonical(input, COMMUNITY_ANCHOR_RECORD_MAX_BYTES);
  const record = checkedRecord(value);
  if (!Buffer.from(canonical(record), 'utf8').equals(bytes)) throw invalidRecord();
  if (generation !== undefined && generation !== String(record.generation)) throw invalidRecord();
  return record;
}
export function serializeRecord(record: CommunityAnchorRecord): string {
  const text = canonical(checkedRecord(record as Record<string, unknown>));
  if (Buffer.byteLength(text, 'utf8') > COMMUNITY_ANCHOR_RECORD_MAX_BYTES) throw invalidRecord();
  return text;
}
export function parsePin(input: Uint8Array | string): CommunityAnchorPin {
  const {bytes, value: v} = decodeCanonical(input, COMMUNITY_ANCHOR_PIN_MAX_BYTES);
  if (Object.keys(v).sort().join(',') !== PIN_KEYS || v.v !== 1 || !counter(v.adoption, 1) || !counter(v.confirmedAt, 0)
    || typeof v.digest !== 'string' || !HEX64.test(v.digest)) throw invalidRecord();
  const pin: CommunityAnchorPin = Object.freeze({adoption: v.adoption, confirmedAt: v.confirmedAt, digest: v.digest, v: 1});
  if (!Buffer.from(canonical(pin), 'utf8').equals(bytes)) throw invalidRecord();
  return pin;
}
export function serializePin(pin: CommunityAnchorPin): string {
  const text = canonical({adoption: pin.adoption, confirmedAt: pin.confirmedAt, digest: pin.digest, v: pin.v});
  parsePin(text);
  return text;
}
/** A component is pinned to exactly this adoption of this anchor; a re-adoption needs fresh pins. */
export function anchorPinned(record: CommunityAnchorRecord | null, pin: CommunityAnchorPin | null): boolean {
  return !!record && !!pin && record.state !== 'cleared' && pin.digest === record.digest && pin.adoption === record.adoption;
}

/** The one change rule. No warn-then-switch, no replacement, no expiry: a different anchor waits for this Mac's own reset. */
export function transition(record: CommunityAnchorRecord | null, event: CommunityAnchorEvent): CommunityAnchorDecision {
  if (record) { try { checkedRecord(record as unknown as Record<string, unknown>); } catch { return {result: 'refuse', code: 'community-anchor-unavailable'}; } }
  if (!counter(event.now, 0)) return {result: 'refuse', code: 'community-anchor-invalid'};
  const write = (expectedGeneration: number | null, next: Omit<CommunityAnchorRecord, 'source' | 'v'>): CommunityAnchorDecision =>
    ({result: 'write', expectedGeneration, record: Object.freeze({...next, source: 'control', v: 1})});
  const exhausted = (r: CommunityAnchorRecord, adoption = false) => r.generation >= Number.MAX_SAFE_INTEGER || (adoption && r.adoption >= Number.MAX_SAFE_INTEGER);
  switch (event.type) {
  case 'confirm': {
    let anchor: CommunityAnchor;
    try { anchor = parseAnchor(event.anchor); } catch { return {result: 'refuse', code: 'community-anchor-invalid'}; }
    const digest = anchorDigest(anchor);
    if (!record) return write(null, {adoption: 1, anchor, digest, generation: 1, previous: null, setAt: event.now, state: 'provisional'});
    if (record.state === 'cleared') {
      if (exhausted(record, true)) return {result: 'refuse', code: 'community-anchor-unavailable'};
      return write(record.generation, {adoption: record.adoption + 1, anchor, digest, generation: record.generation + 1,
        previous: record.previous, setAt: event.now, state: 'provisional'});
    }
    return record.digest === digest ? {result: 'no-write'} : {result: 'refuse', code: 'community-anchor-mismatch'};
  }
  case 'activate':
    if (!record || record.state !== 'provisional' || record.digest !== event.digest || record.adoption !== event.adoption) return {result: 'no-write'};
    if (exhausted(record)) return {result: 'refuse', code: 'community-anchor-unavailable'};
    return write(record.generation, {adoption: record.adoption, anchor: record.anchor, digest: record.digest, generation: record.generation + 1,
      previous: record.previous, setAt: event.now, state: 'active'});
  case 'reset':
    if (!record || record.state === 'cleared') return {result: 'no-write'};
    if (exhausted(record)) return {result: 'refuse', code: 'community-anchor-unavailable'};
    return write(record.generation, {adoption: record.adoption, anchor: null, digest: null, generation: record.generation + 1,
      previous: record.digest, setAt: event.now, state: 'cleared'});
  }
}
