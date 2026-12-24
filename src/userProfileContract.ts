/** User-confirmed preference data. It grants no execution authority. */
export interface UserProfileEntry {
  id: string;
  title: string;
  body: string;
  scope: 'all-projects' | 'project';
  projectMemoryId: string | null;
  state: 'active' | 'inactive';
  updatedAt: string;
  origin: 'user-confirmed';
  /** Stable semantic rule, shared by project overrides; never an executable setting. */
  ruleKey?: string;
  expiresAt?: string;
}
export interface UserProfileSnapshot { revision: string; entries: UserProfileEntry[] }
export interface UserProfileSave { expectedRevision: string; entries: UserProfileEntry[] }
export interface UserProfileRecallRequest { projectMemoryId: string | null; query?: string; cursor?: string; includeExplanation?: boolean }
export interface UserProfileExplanation {
  scope: 'this-device' | 'community'; projectMemoryId: string | null; comparisonScope: 'returned-entries';
  selections: Array<{entryId: string; scope: UserProfileEntry['scope']; matchedTerms: string[]; fields: Array<'title' | 'body'>; reason: 'query-match' | 'active-in-scope'}>;
  overlaps: Array<{entryIds: [string, string]; reason: 'same-title-different-content'}>;
}
export interface UserProfileRecall extends UserProfileSnapshot { truncated: boolean; nextCursor?: string; fragment?: {entry: UserProfileEntry; offset: number; totalCharacters: number}; explanation?: UserProfileExplanation }
export type CeoProfileRequest = {operation: 'status'; profileRef?: string}
  | {operation: 'recall'; profileRef?: string; query?: string; portId?: string};
export const USER_PROFILE_MAX_ENTRIES = 64;
export const USER_PROFILE_MAX_BODY_BYTES = 4_000;
export const USER_PROFILE_RECALL_MAX_HITS = 5;
export const USER_PROFILE_RECALL_MAX_BYTES = 8_000;

export class UserProfileError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'UserProfileError'; }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).byteLength;
const isoDate = (value: unknown): value is string => typeof value === 'string'
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function invalid(): never { throw new UserProfileError('USER_PROFILE_INVALID_INPUT'); }
function record(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || keys.some(key => !Object.hasOwn(value, key))
    || Reflect.ownKeys(value).some(key => typeof key !== 'string' || ![...keys, ...optional].includes(key))) invalid();
  return value as Record<string, unknown>;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid();
  return value.toLowerCase();
}
function revision(value: unknown): string { return value === '0' ? '0' : uuid(value); }
function entries(value: unknown, maxEntries = USER_PROFILE_MAX_ENTRIES): UserProfileEntry[] {
  if (!Array.isArray(value) || value.length > maxEntries) invalid();
  const seen = new Set<string>();
  return value.map(item => {
    const row = record(item, ['id', 'title', 'body', 'scope', 'projectMemoryId', 'state', 'updatedAt', 'origin'], ['ruleKey', 'expiresAt']);
    const id = uuid(row.id);
    if (seen.has(id) || typeof row.title !== 'string' || !row.title.trim() || !row.title.isWellFormed()
      || Array.from(row.title).length > 120 || /[\x00-\x1f\x7f]/.test(row.title)
      || typeof row.body !== 'string' || !row.body.trim() || !row.body.isWellFormed()
      || bytes(row.body) > USER_PROFILE_MAX_BODY_BYTES || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(row.body)
      || (row.scope !== 'all-projects' && row.scope !== 'project')
      || (row.state !== 'active' && row.state !== 'inactive') || row.origin !== 'user-confirmed'
      || !isoDate(row.updatedAt)
      || (Object.hasOwn(row, 'ruleKey') && (typeof row.ruleKey !== 'string' || !/^[a-z][a-z0-9:._-]{0,119}$/.test(row.ruleKey)))
      || (Object.hasOwn(row, 'expiresAt') && !isoDate(row.expiresAt))) invalid();
    const projectMemoryId = row.scope === 'project' ? uuid(row.projectMemoryId) : null;
    if (row.scope === 'all-projects' && row.projectMemoryId !== null) invalid();
    if (row.ruleKey !== undefined && (typeof row.ruleKey !== 'string' || !/^[a-z][a-z0-9:._-]{0,119}$/.test(row.ruleKey))) invalid();
    if (row.expiresAt !== undefined && (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)) || new Date(row.expiresAt).toISOString() !== row.expiresAt)) invalid();
    seen.add(id);
    return { id, title: row.title, body: row.body, scope: row.scope, projectMemoryId,
      state: row.state, updatedAt: row.updatedAt, origin: 'user-confirmed',
      ...(typeof row.ruleKey === 'string' ? {ruleKey: row.ruleKey} : {}),
      ...(typeof row.expiresAt === 'string' ? {expiresAt: row.expiresAt} : {}) };
  });
}
export function normalizeUserProfileSave(value: unknown): UserProfileSave {
  const row = record(value, ['expectedRevision', 'entries']);
  const result = { expectedRevision: revision(row.expectedRevision), entries: entries(row.entries) };
  const rules = new Set<string>();
  for (const entry of result.entries) if (entry.ruleKey && entry.state === 'active') {
    const key = JSON.stringify([entry.scope, entry.projectMemoryId, entry.ruleKey]);
    if (rules.has(key)) invalid();
    rules.add(key);
  }
  return result;
}
export const validateUserProfileSave = normalizeUserProfileSave;
export function normalizeUserProfileSnapshot(value: unknown, maxEntries = USER_PROFILE_MAX_ENTRIES): UserProfileSnapshot {
  const row = record(value, ['revision', 'entries']);
  const result = { revision: revision(row.revision), entries: entries(row.entries, maxEntries) };
  if (result.revision === '0' && result.entries.length !== 0) invalid();
  return result;
}
export function normalizeUserProfileRecallRequest(value: unknown): UserProfileRecallRequest {
  const row = record(value, ['projectMemoryId'], ['query', 'cursor', 'includeExplanation']);
  const projectMemoryId = row.projectMemoryId === null ? null : uuid(row.projectMemoryId);
  if (Object.hasOwn(row, 'includeExplanation') && typeof row.includeExplanation !== 'boolean') invalid();
  const extra = row.includeExplanation === true ? {includeExplanation: true} : {};
  let cursor: string | undefined;
  if (row.cursor !== undefined) {
    if (typeof row.cursor !== 'string' || !/^(0|[0-9a-f-]{36}):([0-9a-f-]{36})(?::([0-9]{1,4}))?$/.test(row.cursor)) invalid();
    revision(row.cursor.split(':')[0]); uuid(row.cursor.split(':')[1]); cursor = row.cursor;
  }
  if (!Object.hasOwn(row, 'query')) return { projectMemoryId, ...(cursor ? {cursor} : {}), ...extra };
  if (typeof row.query !== 'string' || !row.query.isWellFormed() || bytes(row.query) > 1_024
    || /[\x00-\x1f\x7f]/.test(row.query)) invalid();
  const query = row.query.normalize('NFKC').trim();
  if (bytes(query) > 1_024) invalid();
  if (cursor) invalid();
  return { projectMemoryId, query, ...extra };
}
export function normalizeCeoProfileRequest(value: unknown): CeoProfileRequest {
  const operation = (value as {operation?: unknown} | null)?.operation;
  const row = record(value, ['operation'], operation === 'status' ? ['profileRef'] : ['query', 'portId', 'profileRef']);
  const profileRef = row.profileRef;
  if (Object.hasOwn(row, 'profileRef') && (typeof profileRef !== 'string' || !/^[0-9a-f]{64}$/.test(profileRef))) invalid();
  const binding = typeof profileRef === 'string' ? {profileRef} : {};
  if (operation === 'status') {
    return {operation, ...binding};
  }
  if (operation !== 'recall') invalid();
  const portId = row.portId;
  if (Object.hasOwn(row, 'portId') && (typeof portId !== 'string' || !portId || portId.length > 200
    || portId.trim() !== portId || !portId.isWellFormed() || /[\x00-\x1f\x7f]/.test(portId))) invalid();
  const {query} = normalizeUserProfileRecallRequest({projectMemoryId: null, ...(Object.hasOwn(row, 'query') ? {query: row.query} : {})});
  return {operation, ...binding, ...(query === undefined ? {} : {query}), ...(typeof portId === 'string' ? {portId} : {})};
}

/** Lexical matching over stored preferences. CEO recall also includes general defaults within the same budget. */
export function selectUserProfileRecall(value: UserProfileSnapshot, request: UserProfileRecallRequest,
  option: {community?: boolean; now?: number} | number = {}): UserProfileRecall {
  const options = typeof option === 'number' ? {now: option} : option;
  const snapshot = normalizeUserProfileSnapshot(value), input = normalizeUserProfileRecallRequest(request);
  const now = options.now ?? Date.now();
  const query = (input.query ?? '').toLocaleLowerCase('en-US');
  const tokens = [...new Set(query.match(/[\p{L}\p{N}]+/gu) ?? [])];
  const active = snapshot.entries.filter(entry => entry.state === 'active'
    && (entry.expiresAt === undefined || Date.parse(entry.expiresAt) > now)
    && (entry.scope === 'all-projects' || entry.projectMemoryId === input.projectMemoryId));
  const projectRules = new Set(active.filter(entry => entry.scope === 'project' && entry.ruleKey).map(entry => entry.ruleKey));
  const candidates = active.flatMap((entry, order) => {
    if (entry.scope === 'all-projects' && entry.ruleKey && projectRules?.has(entry.ruleKey)) return [];
    const title = entry.title.normalize('NFKC').toLocaleLowerCase('en-US'), body = entry.body.normalize('NFKC').toLocaleLowerCase('en-US');
    const score = query ? (title.includes(query) ? 8 : 0) + (body.includes(query) ? 2 : 0)
      + tokens.reduce((sum, token) => sum + (title.includes(token) ? 3 : 0) + (body.includes(token) ? 1 : 0), 0) : 1;
    return score > 0 || options.community ? [{ entry, score, order }] : [];
  }).sort((a, b) => b.score - a.score || a.order - b.order);
  const result: UserProfileRecall = { revision: snapshot.revision, entries: [], truncated: false };
  const explanation = (selected: UserProfileEntry[]): UserProfileExplanation => {
    const overlaps: UserProfileExplanation['overlaps'] = [];
    for (let a = 0; a < selected.length; a++) for (let b = a + 1; b < selected.length; b++) {
      const left = selected[a]!, right = selected[b]!;
      if (left.title.normalize('NFKC').toLocaleLowerCase('en-US').trim() === right.title.normalize('NFKC').toLocaleLowerCase('en-US').trim()
        && left.body.normalize('NFC').replace(/\r\n?/g, '\n') !== right.body.normalize('NFC').replace(/\r\n?/g, '\n'))
        overlaps.push({entryIds: [left.id, right.id], reason: 'same-title-different-content'});
    }
    return {scope: options.community ? 'community' : 'this-device', projectMemoryId: input.projectMemoryId, comparisonScope: 'returned-entries',
      selections: selected.map(entry => {
        const title = entry.title.normalize('NFKC').toLocaleLowerCase('en-US'), body = entry.body.normalize('NFKC').toLocaleLowerCase('en-US');
        const matched = tokens.length ? tokens.filter(token => title.includes(token) || body.includes(token)) : query && (title.includes(query) || body.includes(query)) ? [query] : [];
        return {entryId: entry.id, scope: entry.scope, matchedTerms: matched.slice(0, 8).map(token => [...token].slice(0, 64).join('')),
          fields: [...(query && (title.includes(query) || tokens.some(t => title.includes(t))) ? ['title' as const] : []),
            ...(query && (body.includes(query) || tokens.some(t => body.includes(t))) ? ['body' as const] : [])], reason: matched.length ? 'query-match' : 'active-in-scope'};
      }), overlaps};
  };
  let start = 0, fragmentOffset = 0;
  if (input.cursor) {
    const [atRevision, nextId, bodyOffset] = input.cursor.split(':');
    if (atRevision !== snapshot.revision) throw new UserProfileError('USER_PROFILE_CONFLICT');
    start = candidates.findIndex(candidate=>candidate.entry.id===nextId);
    if(start<0)throw new UserProfileError('USER_PROFILE_CONFLICT');
    fragmentOffset = Number(bodyOffset ?? 0);
    if (fragmentOffset > 4000) invalid();
  }
  for (let i = start; i < candidates.length; i++) {
    const {entry} = candidates[i]!;
    const characters = Array.from(entry.body);
    if (fragmentOffset >= characters.length && fragmentOffset > 0) invalid();
    if (fragmentOffset > 0 || result.entries.length >= USER_PROFILE_RECALL_MAX_HITS
      || bytes(JSON.stringify({ ...result, entries: [...result.entries, entry], truncated: true, ...(input.includeExplanation ? {explanation: explanation([...result.entries, entry])} : {}), ...(!query ? {nextCursor: `${snapshot.revision}:${entry.id}:4000`} : {}) })) > USER_PROFILE_RECALL_MAX_BYTES) {
      result.truncated = true;
      if (!query) {
        if (!result.entries.length) {
          const end = Math.min(characters.length, fragmentOffset + 1000);
          result.fragment = {entry: {...entry, body: characters.slice(fragmentOffset, end).join('')}, offset: fragmentOffset, totalCharacters: characters.length};
          if (end < characters.length) result.nextCursor = `${snapshot.revision}:${entry.id}:${end}`;
          else if (i + 1 < candidates.length) result.nextCursor = `${snapshot.revision}:${candidates[i+1]!.entry.id}`;
          result.truncated = !!result.nextCursor;
        } else result.nextCursor = `${snapshot.revision}:${entry.id}`;
        break;
      }
      continue;
    }
    result.entries.push(entry);
  }
  if (input.includeExplanation) result.explanation = explanation(result.entries);
  return result;
}
