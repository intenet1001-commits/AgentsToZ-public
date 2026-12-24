import {Database} from 'bun:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, constants, fstatSync, openSync} from 'node:fs';
import {communityObject, type CommunityAccessEnvelope} from './communityAccessClient';
import type {CommunityComponentAuthorization, NativeCommunityComponentIdentity} from './communityComponentIdentity';
import {verifyCommunityLocalConsent, type CommunityLocalConsentBody} from './communityLocalConsent';

export const COMMUNITY_LOCAL_CONSENT_PATH = '/api/community/local-consent';
export const COMMUNITY_LOCAL_CONSENT_REQUEST_LIMIT = 16_384;
const REVIEW_MS = 90_000;
const MAX_REVIEWS = 128;
const KEEP_MS = 7 * 24 * 3600_000;

type Item = CommunityLocalConsentBody['items'][number];
export type LocalSetupItem = Extract<Item, 'agent.instructions' | `agent.mcp.${string}`>;
type Result = 'applied' | 'conflict' | 'unavailable' | 'unconfirmed' | 'pending';
type Effects = (item: LocalSetupItem, english: boolean, reviewedAt: number) => Promise<Exclude<Result, 'pending' | 'unconfirmed'>>;
type StoredReview = {binding: string; earliest: number; digest: string | null; results: string | null};
type Results = Partial<Record<LocalSetupItem, Result>>;

function envelope(value: unknown, max: number): CommunityAccessEnvelope {
  const e = communityObject(value, ['payload', 'signature']);
  if (typeof e.payload !== 'string' || !/^[A-Za-z0-9_-]+$/.test(e.payload) || e.payload.length > max
    || typeof e.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(e.signature)) throw Error('invalid consent envelope');
  return {payload: e.payload, signature: e.signature};
}

export function parseCommunityLocalConsentSetup(value: unknown) {
  const operation = (value as Record<string, unknown> | null)?.operation;
  if (operation === 'begin') {
    const input = communityObject(value, ['operation', 'authorization']);
    return {operation, authorization: envelope(input.authorization, 12_000)} as const;
  }
  if (operation === 'apply') {
    const input = communityObject(value, ['operation', 'authorization', 'receipt']);
    return {operation, authorization: envelope(input.authorization, 12_000), receipt: envelope(input.receipt, 1366)} as const;
  }
  throw Error('invalid consent operation');
}

/** The issuer authorization already signs each field of the accepted plan in its original order. */
export function currentCommunityConsentPlanDigest(body: CommunityComponentAuthorization['body']): string {
  const tuple: unknown[] = [body.version, body.profileId, body.deviceId, body.name, body.deviceKind, body.hostPublicKey,
    body.biometricPublicKey, body.publicKey, body.controlKey, body.agentDeviceId, body.capabilities];
  if (body.version === 2) tuple.push(body.authenticationPolicy);
  return createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
}

export class CommunityLocalConsentSetup {
  private readonly db: Database;
  private readonly active = new Set<string>();

  constructor(path: string, private readonly identity: Pick<NativeCommunityComponentIdentity, 'currentAuthorization' | 'verifyAuthorization'>,
    private readonly effect: Effects, private readonly now = Date.now) {
    const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw Error('unsafe local consent journal');
      this.db = new Database(path, {strict: true});
    } finally { closeSync(fd); }
    try {
      this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=200; PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, binding TEXT NOT NULL, earliest INTEGER NOT NULL,
          digest TEXT, results TEXT, CHECK((digest IS NULL)=(results IS NULL)));`);
    } catch (error) { this.db.close(); throw error; }
  }

  private async current(authorization: CommunityAccessEnvelope) {
    const current = await this.identity.currentAuthorization('agent');
    const provided = await this.identity.verifyAuthorization(authorization, current.body.deviceId);
    if (provided.policyDigest !== current.policyDigest || !current.isCurrent(this.now())) throw Error('local enrollment changed');
    return current;
  }

  async handle(request: ReturnType<typeof parseCommunityLocalConsentSetup>) {
    const current = await this.current(request.authorization);
    const binding = current.policyDigest;
    if (request.operation === 'begin') {
      const consentId = randomUUID();
      const now = this.now();
      this.db.transaction(() => {
        this.db.query('DELETE FROM reviews WHERE earliest < ?').run(now - KEEP_MS);
        // A newer explicit review replaces an earlier unused review for this same enrollment policy.
        this.db.query('DELETE FROM reviews WHERE binding = ? AND digest IS NULL').run(binding);
        const {total} = this.db.query('SELECT count(*) AS total FROM reviews').get() as {total: number};
        if (total >= MAX_REVIEWS) throw Error('local consent journal full');
        this.db.query('INSERT INTO reviews (id, binding, earliest) VALUES (?, ?, ?)').run(consentId, binding, now);
      }).immediate();
      return {success: true, consentId} as const;
    }

    const now = this.now();
    const body = await verifyCommunityLocalConsent(request.receipt, {
      communityId: current.body.communityId, profileId: current.body.profileId, deviceId: current.body.deviceId,
      keyEpoch: current.body.keyEpoch, planDigest: currentCommunityConsentPlanDigest(current.body),
      biometricPublicKey: current.body.biometricPublicKey, earliestIssuedAt: 1, now,
    });
    const selected = body.items.filter((item): item is LocalSetupItem => item === 'agent.instructions' || item.startsWith('agent.mcp.'));
    if (!selected.length) throw Error('no local setup choices');
    const digest = createHash('sha256').update(request.receipt.payload).digest('hex');
    const initial = Object.fromEntries(selected.map(item => [item, 'pending'])) as Results;
    const {id, results, claimed, reviewedAt} = this.db.transaction(() => {
      const id = body.consentId;
      const review = this.db.query('SELECT binding, earliest, digest, results FROM reviews WHERE id = ?').get(id) as StoredReview | null;
      if (!review || review.binding !== binding || body.issuedAt < review.earliest || now < review.earliest
        || body.issuedAt > review.earliest + REVIEW_MS) throw Error('local consent review unavailable');
      if (review.digest !== null) {
        if (review.digest !== digest || review.results === null) throw Error('local consent review differs');
        return {id, results: JSON.parse(review.results) as Results, claimed: false, reviewedAt: review.earliest};
      }
      if (now > review.earliest + REVIEW_MS || !current.isCurrent(this.now())) throw Error('local consent review expired');
      const live = this.db.query('SELECT 1 FROM reviews WHERE digest IS NOT NULL AND earliest >= ? AND results LIKE ?').get(now - REVIEW_MS, '%"pending"%');
      if (live) throw Error('another consent is applying');
      this.db.query('UPDATE reviews SET digest = ?, results = ? WHERE id = ?').run(digest, JSON.stringify(initial), id);
      return {id, results: initial, claimed: true, reviewedAt: review.earliest};
    }).immediate();
    if (claimed) {
      this.active.add(id);
      void this.apply(id, binding, selected, body.items.includes('agent.instructions.english-translation'), reviewedAt);
    }
    if (!this.active.has(id)) for (const item of selected) if (results[item] === 'pending') results[item] = 'unconfirmed';
    return {success: true, results} as const;
  }

  private async apply(id: string, binding: string, selected: readonly LocalSetupItem[], english: boolean, reviewedAt: number) {
    const results: Results = Object.fromEntries(selected.map(item => [item, 'pending']));
    try {
      for (const item of selected) {
        let current: CommunityComponentAuthorization;
        try {
          current = await this.identity.currentAuthorization('agent');
        } catch { break; }
        if (current.policyDigest !== binding || this.now() > reviewedAt + REVIEW_MS || !current.isCurrent(this.now())) break;
        try {
          results[item] = await this.effect(item, english, reviewedAt);
        } catch {
          results[item] = 'unconfirmed';
        }
        this.db.query('UPDATE reviews SET results = ? WHERE id = ?').run(JSON.stringify(results), id);
      }
    } catch { /* A partial or unreadable result is shown as unconfirmed and is never re-executed. */ }
    finally { this.active.delete(id); }
  }

  close() { this.db.close(); }
}
