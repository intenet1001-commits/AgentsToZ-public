import {afterEach, expect, test} from 'bun:test';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExternalOpsMcpHandler, issueExternalOpsGrant, readExternalOpsGrant, revokeExternalOpsGrant, type ExternalOpsActions} from '../src/externalOpsMcp';
import {EXTERNAL_OPS_OAUTH_FILE, OAUTH_ACCESS_MS, OAUTH_ARM_MS, OAUTH_REFRESH_MS, createExternalOpsOAuth, type OAuthProvider} from '../src/externalOpsOAuth';
import {oauthStatusLine} from '../src/OAuthAssistantRow';

/**
 * Claude's (Duet·claude.ai) OAuth sign-in on the external OPS listener (2026-12-11). Every step goes through
 * the real handler: metadata, registration (the armed provider's redirect URIs only, only while armed), the browser's wait
 * page, the owner's approval with the code, PKCE, token rotation and reuse, that Vooy's bearer and each provider's token
 * never stand in for each other, and that a saved connection of the removed ChatGPT line is dropped without ending Claude's.
 */
const host = 'test-device.example.com';
/** The removed ChatGPT connector's callback: nothing registers with it any more. */
const WEB_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const REDIRECT = CLAUDE_REDIRECT;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'external-ops-oauth-')); dirs.push(root);
  let clock = 1_800_000_000_000;
  let scope: string | null = 'profile-A';
  const oauth = createExternalOpsOAuth({appDataDir: root, now: () => clock, profileScope: () => scope});
  const asked: string[] = [];
  const actions: ExternalOpsActions = {
    async list(questionScope) { asked.push(questionScope); return {devices: []}; },
    async ask() { return {}; }, async result() { return {}; },
  };
  const handler = createExternalOpsMcpHandler({grant: () => readExternalOpsGrant(root), actions,
    isCurrent: grant => grant.profileScope === 'profile-A', oauth});
  const call = (path: string, init: RequestInit & {headers?: Record<string, string>} = {}) =>
    handler(new Request(`http://${host}${path}`, {...init, headers: {host, ...(init.headers ?? {})}}));
  const form = (path: string, values: Record<string, string>) => call(path, {method: 'POST', body: new URLSearchParams(values).toString(),
    headers: {'Content-Type': 'application/x-www-form-urlencoded'}});
  const mcp = (token: string, method = 'tools/call', params: unknown = {name: 'list_ops', arguments: {}}) => call('/mcp', {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}), headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`}});
  return {root, oauth, call, form, mcp, asked, tick: (ms: number) => { clock += ms; }, setScope: (value: string | null) => { scope = value; }};
}
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return {verifier, challenge: createHash('sha256').update(verifier).digest('base64url')}; };
async function register(f: ReturnType<typeof fixture>, redirect = REDIRECT, extra: Record<string, unknown> = {token_endpoint_auth_method: 'none'}) {
  return f.call('/oauth/register', {method: 'POST', body: JSON.stringify({client_name: 'Claude', redirect_uris: [redirect], ...extra}),
    headers: {'Content-Type': 'application/json'}});
}
/** The whole sign-in up to the code: register, authorize, the owner approves on the Mac, the wait page sends the browser back. */
async function signIn(f: ReturnType<typeof fixture>, provider: OAuthProvider = 'claude', registration?: Record<string, unknown>) {
  const redirect = CLAUDE_REDIRECT;
  await f.oauth.arm(host, provider);
  const clientId = (await (await register(f, redirect, registration)).json()).client_id as string;
  const {verifier, challenge} = pkce();
  const authorize = await f.call(`/oauth/authorize?${new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: redirect,
    code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', scope: 'ops.read offline_access', resource: `https://${host}/mcp`})}`);
  expect(authorize.status).toBe(303);
  const waitPath = authorize.headers.get('location')!;
  const page = await (await f.call(waitPath)).text();
  const [pending] = (await f.oauth.status(provider)).pending;
  expect(page).toContain(pending!.userCode);
  expect(page).toContain(`AI 연결 (MCP) → Claude`);
  f.oauth.decide(pending!.requestId, pending!.userCode, true);
  const back = new URL((await f.call(waitPath)).headers.get('location')!);
  expect([back.origin + back.pathname, back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual([redirect, 'st-1', `https://${host}`]);
  return {clientId, verifier, code: back.searchParams.get('code')!, waitPath, redirect};
}

test('metadata advertises PKCE S256, public clients, iss and the protected resource; the MCP challenge points to it', async () => {
  const f = fixture();
  expect((await f.call('/.well-known/oauth-authorization-server')).status).toBe(404);   // nothing until the owner starts once
  await f.oauth.arm(host, 'claude');
  const server = await (await f.call('/.well-known/oauth-authorization-server')).json();
  expect(server).toMatchObject({issuer: `https://${host}`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true, registration_endpoint: `https://${host}/oauth/register`});
  expect(server).not.toHaveProperty('client_id_metadata_document_supported');   // this Mac never fetches client URLs
  expect(await (await f.call('/.well-known/oauth-protected-resource')).json()).toMatchObject({resource: `https://${host}/mcp`, authorization_servers: [`https://${host}`]});
  const denied = await f.mcp('A'.repeat(43));
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toContain(`resource_metadata="https://${host}/.well-known/oauth-protected-resource"`);
  expect((await f.call('/.well-known/oauth-authorization-server', {headers: {host: 'other.example.com'}})).status).toBe(404);
  const file = statSync(join(f.root, EXTERNAL_OPS_OAUTH_FILE));
  expect(file.mode & 0o077).toBe(0);
});

test('registration takes only Claude redirect URIs and only while armed', async () => {
  const f = fixture();
  await f.oauth.arm(host, 'claude');
  expect((await register(f, 'https://evil.example.com/cb')).status).toBe(400);
  expect((await register(f, WEB_REDIRECT)).status).toBe(400);   // the removed ChatGPT connector
  expect((await register(f, 'https://claude.ai.evil.example/api/mcp/auth_callback')).status).toBe(400);
  expect((await register(f, 'https://claude.ai/api/mcp/auth_callback/../x')).status).toBe(400);
  expect((await register(f, 'https://claude.com/api/mcp/auth_callback')).status).toBe(201);
  f.tick(OAUTH_ARM_MS + 1);
  expect((await register(f)).status).toBe(400);
  expect((await (await register(f)).json()).error).toBe('access_denied');
});

test('sign-in needs the owner to approve on the Mac with the matching code, then PKCE; the code works once', async () => {
  const f = fixture();
  const {clientId, verifier, code, waitPath} = await signIn(f);
  // The code went to the browser once; the wait page does not hand it out again.
  expect((await f.call(waitPath)).status).toBe(200);
  const wrong = await f.form('/oauth/token', {grant_type: 'authorization_code', code, code_verifier: randomBytes(32).toString('base64url'), client_id: clientId, redirect_uri: REDIRECT});
  expect([wrong.status, (await wrong.json()).error]).toEqual([400, 'invalid_grant']);
  // A failed exchange spent the code: the right verifier is too late now.
  const late = await f.form('/oauth/token', {grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT});
  expect(late.status).toBe(400);
  const again = await signIn(f);
  const tokens = await (await f.form('/oauth/token', {grant_type: 'authorization_code', code: again.code, code_verifier: again.verifier, client_id: again.clientId, redirect_uri: REDIRECT})).json();
  expect(tokens).toMatchObject({token_type: 'Bearer', expires_in: OAUTH_ACCESS_MS / 1000, scope: 'ops.read'});
  const listed = await f.mcp(tokens.access_token, 'tools/list', {});
  expect((await listed.json()).result.tools.map((t: {name: string}) => t.name)).toEqual(['list_ops', 'ask_ops', 'get_ops_result']);
  expect((await f.mcp(tokens.access_token)).status).toBe(200);
  expect(f.asked).toHaveLength(1);
  expect((await f.oauth.status('claude')).connected).toMatchObject({clientName: 'Claude'});
  const raw = readFileSync(join(f.root, EXTERNAL_OPS_OAUTH_FILE), 'utf8');
  expect(raw).not.toContain(tokens.access_token);
  expect(raw).not.toContain(tokens.refresh_token);
});

test('a wrong code, a denial or an unarmed request never yields a code', async () => {
  const f = fixture();
  await f.oauth.arm(host, 'claude');
  const clientId = (await (await register(f)).json()).client_id;
  const {challenge} = pkce();
  const query = new URLSearchParams({response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's'});
  const waitPath = (await f.call(`/oauth/authorize?${query}`)).headers.get('location')!;
  const [pending] = (await f.oauth.status('claude')).pending;
  expect(() => f.oauth.decide(pending!.requestId, 'XXXX-XXXX', true)).toThrow('확인 코드가 다릅니다');
  f.oauth.decide(pending!.requestId, pending!.userCode, false);
  const back = new URL((await f.call(waitPath)).headers.get('location')!);
  expect([back.searchParams.get('error'), back.searchParams.has('code')]).toEqual(['access_denied', false]);
  // Not armed any more (ten minutes later): the browser goes back with access_denied, nothing waits on the Mac.
  f.tick(OAUTH_ARM_MS + 1);
  const closed = await f.call(`/oauth/authorize?${query}`);
  expect(new URL(closed.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
  expect((await f.oauth.status('claude')).pending).toEqual([]);
  // An unknown client or redirect URI gets a page here, never a redirect.
  const unknown = await f.call(`/oauth/authorize?${new URLSearchParams({...Object.fromEntries(query), client_id: 'B'.repeat(43)})}`);
  expect([unknown.status, unknown.headers.get('location')]).toEqual([200, null]);
  expect(unknown.headers.get('content-security-policy')).toContain("default-src 'none'");
});

test('refresh tokens rotate; a retired one ends the connection; revoke ends it without touching Vooy', async () => {
  const f = fixture();
  const vooy = issueExternalOpsGrant(f.root, host, 'profile-A').token;
  const {clientId, verifier, code} = await signIn(f);
  const first = await (await f.form('/oauth/token', {grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT})).json();
  // Each token is checked against its own grant only.
  expect((await f.mcp(vooy)).status).toBe(200);
  expect((await f.mcp(first.access_token)).status).toBe(200);
  const second = await (await f.form('/oauth/token', {grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId})).json();
  expect(second.refresh_token).not.toBe(first.refresh_token);
  expect((await f.mcp(first.access_token)).status).toBe(401);   // the old access token ended with the rotation
  expect((await f.mcp(second.access_token)).status).toBe(200);
  const reuse = await f.form('/oauth/token', {grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: clientId});
  expect(reuse.status).toBe(400);
  expect((await f.mcp(second.access_token)).status).toBe(401);   // reuse ended the whole grant
  expect((await f.oauth.status('claude')).connected).toBeNull();
  expect((await f.mcp(vooy)).status).toBe(200);
  // Connect again, then revoke: ChatGPT ends, Vooy stays; revoking Vooy leaves ChatGPT's file alone.
  const next = await signIn(f);
  const tokens = await (await f.form('/oauth/token', {grant_type: 'authorization_code', code: next.code, code_verifier: next.verifier, client_id: next.clientId, redirect_uri: REDIRECT})).json();
  revokeExternalOpsGrant(f.root);
  expect((await f.mcp(tokens.access_token)).status).toBe(200);
  await f.oauth.revoke('claude');
  expect((await f.mcp(tokens.access_token)).status).toBe(404);
});

test('an access token expires, and a changed OPS binding stops it like the Vooy grant', async () => {
  const f = fixture();
  const {clientId, verifier, code} = await signIn(f);
  const tokens = await (await f.form('/oauth/token', {grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT})).json();
  f.tick(OAUTH_ACCESS_MS + 1);
  expect((await f.mcp(tokens.access_token)).status).toBe(401);
  const refreshed = await (await f.form('/oauth/token', {grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId})).json();
  expect((await f.mcp(refreshed.access_token)).status).toBe(200);
  // Approved under profile-A; a request is current only for profile-A (the handler's isCurrent), as Vooy's is.
  const other = fixture();
  other.setScope('profile-B');
  const b = await signIn(other);
  const bTokens = await (await other.form('/oauth/token', {grant_type: 'authorization_code', code: b.code, code_verifier: b.verifier, client_id: b.clientId, redirect_uri: REDIRECT})).json();
  expect((await other.mcp(bTokens.access_token)).status).toBe(401);
});

test('the settings line says what waits for the owner', () => {
  const base = {host, armedUntil: null, pending: [], connected: null};
  expect(oauthStatusLine(null, 'claude')).toBe('확인 중…');
  expect(oauthStatusLine(base, 'claude')).toBe('연결 안 됨');
  expect(oauthStatusLine({...base, pending: [{requestId: 'r', userCode: 'ABCD-2345', clientName: 'Claude', expiresAt: 2}]}, 'claude')).toMatch(/^승인 대기 1건/);
  expect(oauthStatusLine({...base, armedUntil: 2_000, pending: []}, 'claude', 1_000)).toMatch(/^연결 받는 중 .*Claude에서/);
  expect(oauthStatusLine({...base, armedUntil: 2_000, pending: []}, 'claude', 1_000)).toMatch(/^연결 받는 중 .*Claude에서/);
  expect(oauthStatusLine({...base, connected: {clientName: 'Claude', since: 1, lastUsedAt: 1}}, 'claude')).toMatch(/^연결됨 · Claude/);
});

test('Claude (Duet·claude.ai) connects with automatic registration to its own callback, as a public client', async () => {
  const f = fixture();
  // Claude may ask for a secret-based method; the answer is a public client with no secret (RFC 7591 §3.2.1 replacement).
  const {clientId, verifier, code, redirect} = await signIn(f, 'claude', {token_endpoint_auth_method: 'client_secret_post'});
  expect(redirect).toBe(CLAUDE_REDIRECT);
  // The client ID may come in HTTP Basic instead of the form; only the ID is read.
  const exchanged = await f.call('/oauth/token', {method: 'POST', body: new URLSearchParams({grant_type: 'authorization_code', code, code_verifier: verifier,
    redirect_uri: CLAUDE_REDIRECT}).toString(), headers: {'Content-Type': 'application/x-www-form-urlencoded',
    Authorization: `Basic ${Buffer.from(`${clientId}:`).toString('base64')}`}});
  expect(exchanged.status).toBe(200);
  const tokens = await exchanged.json();
  const listed = await f.mcp(tokens.access_token, 'tools/list', {});
  expect((await listed.json()).result.tools.map((t: {name: string}) => t.name)).toEqual(['list_ops', 'ask_ops', 'get_ops_result']);
  expect((await f.oauth.status('claude')).connected).toMatchObject({clientName: 'Claude'});
  // Questions are kept under Claude's own key.
  const grant = await f.oauth.authenticate(tokens.access_token);
  expect(grant).toMatchObject({provider: 'claude', tokenHash: createHash('sha256').update(`claude:${clientId}:1800000000000`).digest('hex')});
  const registered = await (await register(f, CLAUDE_REDIRECT, {token_endpoint_auth_method: 'client_secret_basic'})).json();
  expect(registered.error).toBe('access_denied');   // the approval ended arming: nothing more registers until the owner starts again
});

test('a saved ChatGPT connection (removed line) is dropped when read; Claude\'s connection in the same file stays', async () => {
  const f = fixture();
  const hash = (v: string) => createHash('sha256').update(v).digest('hex');
  const at = 1_800_000_000_000;
  const id = () => randomBytes(32).toString('base64url');
  const grantOf = (clientId: string, access: string) => ({clientId, scope: 'ops.read', createdAt: at, lastUsedAt: at, profileScope: 'profile-A',
    accessHash: hash(access), accessExpiresAt: at + OAUTH_ACCESS_MS, refreshHash: hash(id()), refreshExpiresAt: at + OAUTH_REFRESH_MS, retiredRefreshHashes: []});
  // Version 1 held ChatGPT only: its token no longer opens anything.
  const webAccess = id(), webClient = id();
  writeFileSync(join(f.root, EXTERNAL_OPS_OAUTH_FILE), JSON.stringify({version: 1, host, clients: [{clientId: webClient, name: 'ChatGPT',
    redirectUris: [WEB_REDIRECT], createdAt: at}], grant: grantOf(webClient, webAccess)}), {mode: 0o600});
  expect((await f.mcp(webAccess)).status).toBe(401);
  expect(await f.oauth.read()).toMatchObject({version: 2, clients: [], grants: {}});
  // Version 2 with ChatGPT beside Claude: ChatGPT goes, Claude keeps working and is written back alone.
  const claudeAccess = id(), claudeClient = id();
  writeFileSync(join(f.root, EXTERNAL_OPS_OAUTH_FILE), JSON.stringify({version: 2, host,
    clients: [{clientId: webClient, name: 'ChatGPT', provider: 'chatgpt', redirectUris: [WEB_REDIRECT], createdAt: at},
      {clientId: claudeClient, name: 'Claude', provider: 'claude', redirectUris: [CLAUDE_REDIRECT], createdAt: at}],
    grants: {chatgpt: grantOf(webClient, webAccess), claude: grantOf(claudeClient, claudeAccess)}}), {mode: 0o600});
  expect((await f.mcp(webAccess)).status).toBe(401);
  expect((await f.mcp(claudeAccess)).status).toBe(200);
  expect((await f.oauth.status('claude')).connected).toMatchObject({clientName: 'Claude'});
  await f.oauth.arm(host, 'claude');
  await register(f);
  const saved = JSON.parse(readFileSync(join(f.root, EXTERNAL_OPS_OAUTH_FILE), 'utf8'));
  expect(Object.keys(saved.grants)).toEqual(['claude']);
  expect(saved.clients.some((c: {provider: string}) => c.provider === 'chatgpt')).toBe(false);
});
