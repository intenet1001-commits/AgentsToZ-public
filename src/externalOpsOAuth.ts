import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {constants, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {open, type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';

/**
 * Claude's custom connectors (claude.ai, the Claude app and Claude Duet, which "uses … connectors from your Claude account")
 * sign in to a remote MCP with OAuth, so the Vooy bearer (src/externalOpsMcp.ts) is not how they connect:
 * Duet's 「Add custom connector」 takes only the server address, so its client registers itself (DCR) and comes back to
 * claude.ai's callback (support.claude.com 11175166 and the Duet for Mac app's own strings, read 2026-12-11).
 * This is the smallest authorization server those ask for, on the same HTTPS host and listener as Vooy:
 * - protected-resource and authorization-server metadata, PKCE S256 only, public clients (no secret), RFC 9207 `iss`;
 * - dynamic client registration that accepts only one provider's own redirect URIs, and only while the owner armed that
 *   provider on the Mac;
 * - the owner approves on the Mac after matching a short code shown on both screens — nothing is approved from the web;
 * - one grant per provider (only Claude now), kept apart from the Vooy grant, so connecting or ending it never touches Vooy;
 * The ChatGPT line was removed on 2026-12-11 (owner's decision: it was meant for Dot, which ChatGPT is not).
 * - rotating refresh tokens; a refresh token used twice ends that provider's grant (it may have been copied).
 * Client metadata documents (a URL as client_id) are not advertised: supporting them would make this Mac fetch URLs.
 * Claude then registers with DCR instead, which its connector form offers as 「Automatic registration」.
 */
export const EXTERNAL_OPS_OAUTH_FILE = 'external-ops-oauth.v1.json';
export const OAUTH_SCOPE = 'ops.read';
export const OAUTH_ARM_MS = 10 * 60_000;
export const OAUTH_REQUEST_MS = 5 * 60_000;
export const OAUTH_CODE_MS = 60_000;
export const OAUTH_ACCESS_MS = 60 * 60_000;
export const OAUTH_REFRESH_MS = 30 * 24 * 60 * 60_000;
const MAX_FILE_BYTES = 8192;
const MAX_CLIENTS = 6;
const MAX_PENDING = 3;
export type OAuthProvider = 'claude';
export const OAUTH_PROVIDERS: readonly OAuthProvider[] = ['claude'];
export const OAUTH_PROVIDER_NAME: Record<OAuthProvider, string> = {claude: 'Claude'};
export const isOAuthProvider = (value: unknown): value is OAuthProvider => value === 'claude';
/** The removed ChatGPT connection's key in a saved file: its clients and grant are dropped when read. */
const REMOVED_PROVIDER = 'chatgpt';
/** Each provider's own redirect URIs. Claude: the callback its custom connector help names (claude.ai) and the same path on claude.com. */
const REDIRECTS: Record<OAuthProvider, RegExp> = {
  claude: /^https:\/\/claude\.(?:ai|com)\/api\/mcp\/auth_callback$/,
};
const redirectsOf = (provider: OAuthProvider, uris: unknown): uris is string[] => Array.isArray(uris) && uris.length > 0 && uris.length <= 4
  && uris.every(u => typeof u === 'string' && REDIRECTS[provider].test(u));
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class ExternalOpsOAuthError extends Error {
  constructor(readonly code: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_scope'
    | 'access_denied' | 'unauthorized_client' | 'temporarily_unavailable' | 'invalid_redirect_uri', message: string) { super(message); }
}

type Client = {clientId: string; name: string; provider: OAuthProvider; redirectUris: string[]; createdAt: number};
type Grant = {clientId: string; scope: string; createdAt: number; lastUsedAt: number; profileScope: string;
  accessHash: string; accessExpiresAt: number; refreshHash: string; refreshExpiresAt: number; retiredRefreshHashes: string[]};
type Grants = Partial<Record<OAuthProvider, Grant>>;
/** Version 1 held only the removed ChatGPT connection (`grant`); version 2 may still hold it under `chatgpt`. Both are dropped when read. */
type Stored = {version: 2; host: string; clients: Client[]; grants: Grants};
export type ExternalOpsOAuthPending = {requestId: string; userCode: string; clientName: string; expiresAt: number};
type Pending = ExternalOpsOAuthPending & {provider: OAuthProvider; clientId: string; redirectUri: string; challenge: string; state: string | null;
  scope: string; decision?: 'approved' | 'denied'; codeHash?: string; codeExpiresAt?: number; profileScope?: string};
/** One provider's line: what is armed, waiting and connected for it. Another provider's state never shows here. */
export type ExternalOpsOAuthStatus = {host: string | null; armedUntil: number | null; pending: ExternalOpsOAuthPending[];
  connected: {clientName: string; since: number; lastUsedAt: number} | null};
/** `tokenHash` is the grant's stable key (questions are kept under it across hourly access tokens); `accessHash` the token's. */
export type ExternalOpsOAuthGrant = {provider: OAuthProvider; tokenHash: string; accessHash: string; host: string; profileScope: string};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const b64sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');
const token = () => randomBytes(32).toString('base64url');
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
export const validOAuthHost = (value: unknown): value is string => typeof value === 'string' && value.length <= 253
  && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);
function userCode() {
  const bytes = randomBytes(8);
  const chars = [...bytes].map(byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
const HASH = /^[a-f0-9]{64}$/;
const validClient = (c: any, provider: OAuthProvider) => !!c && typeof c.clientId === 'string' && TOKEN.test(c.clientId)
  && typeof c.name === 'string' && c.name.length <= 100 && redirectsOf(provider, c.redirectUris) && Number.isSafeInteger(c.createdAt);
const validGrant = (g: any) => !!g && typeof g.clientId === 'string' && HASH.test(g.accessHash) && HASH.test(g.refreshHash)
  && Number.isSafeInteger(g.accessExpiresAt) && Number.isSafeInteger(g.refreshExpiresAt) && typeof g.profileScope === 'string'
  && g.profileScope.length > 0 && g.scope === OAUTH_SCOPE && Array.isArray(g.retiredRefreshHashes) && g.retiredRefreshHashes.length <= 8
  && g.retiredRefreshHashes.every((h: unknown) => typeof h === 'string' && HASH.test(h));
/**
 * The file as version 2, or null. The removed ChatGPT connection is left out — a version 1 file reads as empty, and
 * `chatgpt` clients and grant in version 2 are filtered (the next write drops them) — so Claude's connection beside it stays.
 */
function storedFrom(value: any): Stored | null {
  if (!value || !validOAuthHost(value.host) || !Array.isArray(value.clients) || value.clients.length > MAX_CLIENTS) return null;
  if (value.version === 1) return {version: 2, host: value.host, clients: [], grants: {}};
  if (value.version !== 2 || !value.grants || typeof value.grants !== 'object' || Array.isArray(value.grants)) return null;
  const clients = value.clients.filter((c: any) => c?.provider !== REMOVED_PROVIDER);
  const grants = Object.entries(value.grants).filter(([key]) => key !== REMOVED_PROVIDER);
  if (!clients.every((c: any) => c && isOAuthProvider(c.provider) && validClient(c, c.provider))) return null;
  if (!grants.every(([key, grant]) => isOAuthProvider(key) && validGrant(grant))) return null;
  return {version: 2, host: value.host, clients, grants: Object.fromEntries(grants)};
}

/** Reads the owner-only file the same way the Vooy grant is read: no links, owner-only mode, bounded size. */
async function readStored(appDataDir: string): Promise<Stored | null> {
  let file: FileHandle | undefined;
  try {
    file = await open(join(appDataDir, EXTERNAL_OPS_OAUTH_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES
      || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) return null;
    return storedFrom(JSON.parse((await file.readFile()).toString('utf8')));
  } catch { return null; }
  finally { await file?.close().catch(() => {}); }
}
function writeStored(appDataDir: string, value: Stored | null) {
  const path = join(appDataDir, EXTERNAL_OPS_OAUTH_FILE);
  if (!value) { try { unlinkSync(path); } catch (error) { if ((error as {code?: string})?.code !== 'ENOENT') throw error; } return; }
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new ExternalOpsOAuthError('temporarily_unavailable', 'OAuth state is too large.');
  const temporary = `${path}.${randomBytes(8).toString('hex')}`;
  writeFileSync(temporary, text, {flag: 'wx', mode: 0o600});
  try { renameSync(temporary, path); } catch (error) { unlinkSync(temporary); throw error; }
}

export function externalOpsOAuthMetadata(host: string) {
  const issuer = `https://${host}`;
  return {
    resource: {resource: `${issuer}/mcp`, authorization_servers: [issuer], scopes_supported: [OAUTH_SCOPE], bearer_methods_supported: ['header'],
      resource_name: 'AgentsToZ OPS'},
    server: {issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`, response_types_supported: ['code'], response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], scopes_supported: [OAUTH_SCOPE, 'offline_access'],
      authorization_response_iss_parameter_supported: true},
  };
}

/**
 * One instance per sidecar. Arming, pending requests and codes live in memory only: a restart ends a sign-in in progress,
 * never a finished connection. Every change to the file is serialized and fenced by `epoch`, so a revoke wins over a
 * token exchange that was already reading.
 */
export function createExternalOpsOAuth(deps: {appDataDir: string; now?: () => number; profileScope(): string | null}) {
  const now = deps.now ?? Date.now;
  let armed: {host: string; provider: OAuthProvider; until: number} | null = null;
  let pending: Pending[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let epoch = 0;
  const serial = <T>(work: () => Promise<T>) => { const next = queue.catch(() => {}).then(work); queue = next; return next; };
  const live = () => { const t = now(); pending = pending.filter(p => p.expiresAt > t); if (armed && armed.until <= t) armed = null; };
  const empty = (host: string): Stored => ({version: 2, host, clients: [], grants: {}});
  /** The provider an access token belongs to, with its grant, or null. */
  const signedIn = (stored: Stored | null, accessHash: string) => {
    for (const provider of OAUTH_PROVIDERS) {
      const grant = stored?.grants[provider];
      if (grant && sameHash(grant.accessHash, accessHash)) return {provider, grant};
    }
    return null;
  };

  return {
    get epoch() { return epoch; },
    read: () => readStored(deps.appDataDir),
    async status(provider: OAuthProvider): Promise<ExternalOpsOAuthStatus> {
      live();
      const stored = await readStored(deps.appDataDir);
      const found = stored?.grants[provider];
      const grant = found && found.refreshExpiresAt > now() ? found : null;
      const client = grant ? stored!.clients.find(c => c.clientId === grant.clientId) : undefined;
      return {host: armed?.host ?? stored?.host ?? null, armedUntil: armed?.provider === provider ? armed.until : null,
        pending: pending.filter(p => !p.decision && p.provider === provider)
          .map(({requestId, userCode, clientName, expiresAt}) => ({requestId, userCode, clientName, expiresAt})),
        connected: grant ? {clientName: client?.name ?? OAUTH_PROVIDER_NAME[provider], since: grant.createdAt, lastUsedAt: grant.lastUsedAt} : null};
    },
    /**
     * The owner's 「Claude 연결 시작」: for ten minutes, registration and sign-in requests from
     * that provider only are accepted for approval. Arming another provider replaces it; a new host starts over.
     */
    arm(host: string, provider: OAuthProvider) {
      if (!validOAuthHost(host)) throw new ExternalOpsOAuthError('invalid_request', 'HTTPS 서버의 도메인을 확인하세요.');
      if (!isOAuthProvider(provider)) throw new ExternalOpsOAuthError('invalid_request', '연결할 AI를 확인하세요.');
      if (!deps.profileScope()) throw new ExternalOpsOAuthError('temporarily_unavailable', '이 기기의 OPS 연결을 먼저 준비하세요.');
      return serial(async () => {
        const stored = await readStored(deps.appDataDir);
        if (stored && stored.host !== host) { writeStored(deps.appDataDir, empty(host)); epoch++; }
        else if (!stored) writeStored(deps.appDataDir, empty(host));
        armed = {host, provider, until: now() + OAUTH_ARM_MS};
        return armed.until;
      });
    },
    disarm() { armed = null; pending = []; },
    /**
     * RFC 7591 for the armed provider's redirect URIs only. Every client is public with PKCE: a request for a secret-based
     * method is answered as `none` (the server may replace requested metadata, RFC 7591 §3.2.1), and no secret is issued.
     */
    register(body: unknown) {
      live();
      return serial(async () => {
        if (!armed) throw new ExternalOpsOAuthError('access_denied', 'Registration is closed. Start the connection on the Mac first.');
        const provider = armed.provider;
        const input = body as Record<string, unknown> | null;
        const uris = input && Array.isArray(input.redirect_uris) ? input.redirect_uris : null;
        if (!redirectsOf(provider, uris))
          throw new ExternalOpsOAuthError('invalid_redirect_uri', `Only ${OAUTH_PROVIDER_NAME[provider]} redirect URIs are accepted.`);
        const name = typeof input!.client_name === 'string' && input!.client_name.trim() ? input!.client_name.slice(0, 100) : OAUTH_PROVIDER_NAME[provider];
        const stored = await readStored(deps.appDataDir) ?? empty(armed.host);
        const inUse = new Set(Object.values(stored.grants).map(grant => grant!.clientId));
        const kept = stored.clients.filter(c => inUse.has(c.clientId));
        const others = stored.clients.filter(c => !inUse.has(c.clientId)).slice(-(MAX_CLIENTS - 1 - kept.length));
        const client: Client = {clientId: token(), name, provider, redirectUris: uris, createdAt: now()};
        writeStored(deps.appDataDir, {...stored, clients: [...kept, ...others, client]});
        return {client_id: client.clientId, client_id_issued_at: Math.floor(client.createdAt / 1000), client_name: client.name,
          redirect_uris: client.redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
          token_endpoint_auth_method: 'none'};
      });
    },
    /** The browser's sign-in request. Valid only while its provider is armed; returns the waiting request the owner will see on the Mac. */
    async authorize(query: URLSearchParams): Promise<{requestId: string; userCode: string; provider: OAuthProvider} | {redirect: string}> {
      live();
      const stored = await readStored(deps.appDataDir);
      const clientId = query.get('client_id') ?? '', redirectUri = query.get('redirect_uri') ?? '';
      const client = stored?.clients.find(c => c.clientId === clientId);
      // Without a known client and its exact redirect URI, nothing may be sent to that URI.
      if (!stored || !client) throw new ExternalOpsOAuthError('invalid_client', 'Unknown client.');
      if (!client.redirectUris.includes(redirectUri)) throw new ExternalOpsOAuthError('invalid_redirect_uri', 'Unknown redirect URI.');
      const state = query.get('state');
      const back = (error: string) => {
        const url = new URL(redirectUri);
        url.searchParams.set('error', error);
        if (state !== null) url.searchParams.set('state', state);
        url.searchParams.set('iss', `https://${stored.host}`);
        return {redirect: url.toString()};
      };
      if (!armed || armed.host !== stored.host || armed.provider !== client.provider) return back('access_denied');
      if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256'
        || !/^[A-Za-z0-9_-]{43}$/.test(query.get('code_challenge') ?? '') || (state !== null && state.length > 512)) return back('invalid_request');
      const resource = query.get('resource');
      if (resource !== null && resource.replace(/\/$/, '') !== `https://${stored.host}/mcp`) return back('invalid_target');
      const scopes = (query.get('scope') ?? OAUTH_SCOPE).split(' ').filter(Boolean);
      if (!scopes.every(s => s === OAUTH_SCOPE || s === 'offline_access')) return back('invalid_scope');
      if (pending.filter(p => !p.decision).length >= MAX_PENDING) return back('temporarily_unavailable');
      const request: Pending = {requestId: token(), userCode: userCode(), clientName: client.name, expiresAt: now() + OAUTH_REQUEST_MS,
        provider: client.provider, clientId, redirectUri, challenge: query.get('code_challenge')!, state, scope: OAUTH_SCOPE};
      pending.push(request);
      return {requestId: request.requestId, userCode: request.userCode, provider: request.provider};
    },
    /** The owner's 승인/거절 on the Mac, for one request by its ID and the code they compared. */
    decide(requestId: string, userCodeSeen: string, approve: boolean) {
      live();
      const request = pending.find(p => p.requestId === requestId && !p.decision);
      if (!request) throw new ExternalOpsOAuthError('invalid_request', '연결 요청이 끝났습니다. 그 AI에서 다시 연결하세요.');
      if (approve && request.userCode !== userCodeSeen) throw new ExternalOpsOAuthError('invalid_request', '확인 코드가 다릅니다.');
      if (!approve) { request.decision = 'denied'; return; }
      const profileScope = deps.profileScope();
      if (!profileScope) throw new ExternalOpsOAuthError('temporarily_unavailable', '이 기기의 OPS 연결을 먼저 준비하세요.');
      const code = token();
      Object.assign(request, {decision: 'approved', codeHash: sha256(code), codeExpiresAt: now() + OAUTH_CODE_MS, profileScope,
        expiresAt: now() + OAUTH_CODE_MS});
      // The code itself leaves only through the browser that started this request (`poll`).
      (request as Pending & {code?: string}).code = code;
      armed = null;
    },
    /** What the waiting page does next: keep waiting, go back to the provider with the code, or say it ended. */
    async poll(requestId: string): Promise<{state: 'waiting'; userCode: string; provider: OAuthProvider} | {redirect: string} | {state: 'ended'}> {
      live();
      const request = pending.find(p => p.requestId === requestId) as (Pending & {code?: string}) | undefined;
      const stored = await readStored(deps.appDataDir);
      if (!request || !stored) return {state: 'ended'};
      if (!request.decision) return {state: 'waiting', userCode: request.userCode, provider: request.provider};
      const url = new URL(request.redirectUri);
      if (request.decision === 'denied') url.searchParams.set('error', 'access_denied');
      else if (request.code) { url.searchParams.set('code', request.code); delete request.code; }
      else return {state: 'ended'};
      if (request.state !== null) url.searchParams.set('state', request.state);
      url.searchParams.set('iss', `https://${stored.host}`);
      if (request.decision === 'denied') pending = pending.filter(p => p !== request);
      return {redirect: url.toString()};
    },
    /**
     * POST /oauth/token (form). Codes are single-use; a refresh token is rotated, and a retired one ends that provider's
     * grant. The grant written is always the client's own provider's, so providers never replace each other.
     */
    token(form: URLSearchParams) {
      live();
      return serial(async () => {
        const stored = await readStored(deps.appDataDir);
        const clientId = form.get('client_id') ?? '';
        const client = stored?.clients.find(c => c.clientId === clientId);
        if (!stored || !client) throw new ExternalOpsOAuthError('invalid_client', 'Unknown client.');
        const provider = client.provider;
        const issue = (grant: Omit<Grant, 'accessHash' | 'accessExpiresAt' | 'refreshHash' | 'refreshExpiresAt'>) => {
          const access = token(), refresh = token(), t = now();
          const next: Grant = {...grant, lastUsedAt: t, accessHash: sha256(access), accessExpiresAt: t + OAUTH_ACCESS_MS,
            refreshHash: sha256(refresh), refreshExpiresAt: t + OAUTH_REFRESH_MS};
          writeStored(deps.appDataDir, {...stored, grants: {...stored.grants, [provider]: next}});
          epoch++;
          return {access_token: access, token_type: 'Bearer', expires_in: OAUTH_ACCESS_MS / 1000, refresh_token: refresh, scope: OAUTH_SCOPE};
        };
        const type = form.get('grant_type');
        if (type === 'authorization_code') {
          const code = form.get('code') ?? '', verifier = form.get('code_verifier') ?? '';
          const request = pending.find(p => p.decision === 'approved' && p.codeHash && TOKEN.test(code) && sameHash(p.codeHash, sha256(code)));
          if (!request) throw new ExternalOpsOAuthError('invalid_grant', 'The code is not valid.');
          pending = pending.filter(p => p !== request);   // single use, whatever happens next
          if (request.clientId !== clientId || request.redirectUri !== form.get('redirect_uri') || (request.codeExpiresAt ?? 0) <= now()
            || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64sha256(verifier) !== request.challenge)
            throw new ExternalOpsOAuthError('invalid_grant', 'The code is not valid.');
          return issue({clientId, scope: OAUTH_SCOPE, createdAt: now(), lastUsedAt: now(), profileScope: request.profileScope!, retiredRefreshHashes: []});
        }
        if (type === 'refresh_token') {
          const refresh = form.get('refresh_token') ?? '';
          const grant = stored.grants[provider];
          if (!grant || grant.clientId !== clientId || !TOKEN.test(refresh)) throw new ExternalOpsOAuthError('invalid_grant', 'The refresh token is not valid.');
          const hash = sha256(refresh);
          if (grant.retiredRefreshHashes.some(old => sameHash(old, hash))) {
            // A rotated-out token came back: someone else may hold a copy. End this connection; the owner connects again.
            const {[provider]: _ended, ...rest} = stored.grants;
            writeStored(deps.appDataDir, {...stored, grants: rest});
            epoch++;
            throw new ExternalOpsOAuthError('invalid_grant', 'The refresh token is not valid.');
          }
          if (!sameHash(grant.refreshHash, hash) || grant.refreshExpiresAt <= now()) throw new ExternalOpsOAuthError('invalid_grant', 'The refresh token is not valid.');
          return issue({...grant, retiredRefreshHashes: [grant.refreshHash, ...grant.retiredRefreshHashes].slice(0, 8)});
        }
        throw new ExternalOpsOAuthError('unsupported_grant_type', 'Unsupported grant type.');
      });
    },
    /** The grant an access token stands for, or null. The MCP handler calls this again before and after each tool. */
    async authenticate(accessToken: string): Promise<ExternalOpsOAuthGrant | null> {
      if (!TOKEN.test(accessToken)) return null;
      const stored = await readStored(deps.appDataDir);
      const found = signedIn(stored, sha256(accessToken));
      if (!stored || !found || found.grant.accessExpiresAt <= now()) return null;
      const {provider, grant} = found;
      return {provider, tokenHash: sha256(`${provider}:${grant.clientId}:${grant.createdAt}`), accessHash: grant.accessHash, host: stored.host,
        profileScope: grant.profileScope};
    },
    /** Remembers the last use for the settings row, at most once a minute. */
    touch(accessHash: string) {
      return serial(async () => {
        const stored = await readStored(deps.appDataDir);
        const found = signedIn(stored, accessHash);
        if (!stored || !found || now() - found.grant.lastUsedAt < 60_000) return;
        writeStored(deps.appDataDir, {...stored, grants: {...stored.grants, [found.provider]: {...found.grant, lastUsedAt: now()}}});
      });
    },
    /**
     * 「연결 끊기」 for one provider: its grant, its registered clients and its sign-in in progress go. Another provider's
     * connection stays; the file goes only when nothing is left. The Vooy grant is a different file.
     */
    revoke(provider: OAuthProvider) {
      return serial(async () => {
        if (armed?.provider === provider) armed = null;
        pending = pending.filter(p => p.provider !== provider);
        const stored = await readStored(deps.appDataDir);
        const {[provider]: _ended, ...grants} = stored?.grants ?? {};
        const clients = stored?.clients.filter(c => c.provider !== provider) ?? [];
        writeStored(deps.appDataDir, stored && (Object.keys(grants).length > 0 || clients.length > 0 || armed) ? {...stored, clients, grants} : null);
        epoch++;
      });
    },
  };
}
export type ExternalOpsOAuth = ReturnType<typeof createExternalOpsOAuth>;
