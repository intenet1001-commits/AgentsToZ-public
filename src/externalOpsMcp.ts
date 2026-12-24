import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {constants, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {open, type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {opsRequestId, opsRequestText} from './opsRequestProtocol';
import {managedSessionActionProperties,parseManagedSessionAction,type ManagedSessionAction} from './managedSessionControlProtocol';
import {externalOpsServerTitle} from './externalOpsMcpTitle';
import {ExternalOpsOAuthError, OAUTH_PROVIDER_NAME, externalOpsOAuthMetadata, type ExternalOpsOAuth} from './externalOpsOAuth';
export {externalOpsServerTitle};

export const EXTERNAL_OPS_MCP_PORT = 32142;
export const EXTERNAL_OPS_MCP_PATH = '/mcp';
export const EXTERNAL_OPS_MCP_CONFIG = 'external-ops-mcp.v1.json';
const MCP_AUTHENTICATION_CHALLENGE = 'Bearer realm="AgentsToZ OPS"';
const EXTERNAL_OPS_PROBE_PATH = '/atz-ops-preflight';
export type ExternalOpsRouteProbe = 'ready' | 'unconfigured' | 'local-unavailable' | 'https-unreachable' | 'wrong-route' | 'changed' | 'busy';
/**
 * A grant has no fixed end: it lasts until 「연결 해제」 or 「토큰 다시 발급」 (the owner, 2026-12-06: a 30-day end
 * 「너무 짧은데? 쭉 가야지」). Grants issued before that carry a 30-day `expiresAt` and keep it until re-issued; this
 * bound only rejects a legacy expiry that was pushed further out.
 */
export const EXTERNAL_OPS_MCP_LEGACY_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_BODY = 12_288;
const MAX_GRANT_BYTES = 1024;
const DEFAULT_ANSWER_WAIT_MS = 6000;
const MAX_ANSWER_WAIT_MS = 12000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
type Dict = Record<string, unknown>;
export type ExternalSessionProject = {projectId:string; identity:string};
export type ExternalOpsGrant = {tokenHash: string; host: string; expiresAt?: number; profileScope: string; sessionProject?:ExternalSessionProject};
/** False only for a legacy grant whose 30-day expiry has passed. */
export const externalOpsGrantLive = (grant: ExternalOpsGrant, now = Date.now()) => grant.expiresAt === undefined || grant.expiresAt > now;
const validSessionProject = (value:ExternalSessionProject) => !!value && typeof value.projectId==='string'
  && /^[A-Za-z0-9_-]{8,128}$/.test(value.projectId) && /^[a-f0-9]{64}$/.test(value.identity);

export async function readExternalOpsGrant(appDataDir: string): Promise<ExternalOpsGrant | null> {
  let file: FileHandle | undefined;
  try {
    const mode = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    file = await open(join(appDataDir, EXTERNAL_OPS_MCP_CONFIG), mode);
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_GRANT_BYTES
      || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) return null;
    const bytes = Buffer.alloc(MAX_GRANT_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const {bytesRead} = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== stat.size) return null;
    const grant = JSON.parse(bytes.toString('utf8', 0, size)) as ExternalOpsGrant;
    if (!/^[a-f0-9]{64}$/.test(grant.tokenHash) || !validExternalOpsHost(grant.host)
      || typeof grant.profileScope !== 'string' || !grant.profileScope || grant.profileScope.length > 256
      || grant.sessionProject!==undefined&&!validSessionProject(grant.sessionProject)
      || grant.expiresAt !== undefined && (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now()
        || grant.expiresAt > Date.now() + EXTERNAL_OPS_MCP_LEGACY_MAX_AGE)) return null;
    return grant;
  } catch {
    return null;
  } finally {
    await file?.close().catch(() => {});
  }
}

export function issueExternalOpsGrant(appDataDir: string, host: string, profileScope: string, sessionProject?:ExternalSessionProject) {
  if (!validExternalOpsHost(host)) throw new ExternalOpsError('HTTPS 서버의 도메인을 확인하세요.');
  if (sessionProject&&!validSessionProject(sessionProject)) throw new ExternalOpsError('등록 프로젝트를 확인하세요.');
  const token = randomBytes(32).toString('base64url');
  const grant: ExternalOpsGrant = {tokenHash: sha256(token), host, profileScope, ...(sessionProject?{sessionProject}:{})};
  const file = join(appDataDir, EXTERNAL_OPS_MCP_CONFIG), temporary = file + '.' + randomBytes(8).toString('hex');
  writeFileSync(temporary, JSON.stringify(grant), {flag: 'wx', mode: 0o600});
  try { renameSync(temporary, file); }
  catch (error) { unlinkSync(temporary); throw error; }
  return {token, url: 'https://' + host + EXTERNAL_OPS_MCP_PATH};
}

export function revokeExternalOpsGrant(appDataDir: string) {
  try { unlinkSync(join(appDataDir, EXTERNAL_OPS_MCP_CONFIG)); }
  catch (error) { if ((error as {code?: string})?.code !== 'ENOENT') throw error; }
}

export function validExternalOpsHost(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value);
}

/** Read-only from this Mac. It makes no MCP call and sends no authorization, redirects or request contents. */
export async function checkExternalOpsMcpRoute(host: string, options: {
  request?: (url: string, init: RequestInit) => Promise<Response>; signal: AbortSignal;
}): Promise<ExternalOpsRouteProbe> {
  if (!validExternalOpsHost(host)) return 'unconfigured';
  const request = options.request ?? fetch;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(5_000)]);
  const check = async (url: string, method: 'POST' | 'GET' = 'POST') => {
    const response = await request(url, {method, redirect: 'manual', signal});
    const authentication = response.headers.get('www-authenticate');
    void response.body?.cancel().catch(() => {});
    return {status: response.status, authentication};
  };
  const isEndpoint = ({status, authentication}: Awaited<ReturnType<typeof check>>) =>
    status === 401 && authentication === MCP_AUTHENTICATION_CHALLENGE;
  try {
    if (!isEndpoint(await check(`http://127.0.0.1:${EXTERNAL_OPS_MCP_PORT}${EXTERNAL_OPS_MCP_PATH}`))) return 'local-unavailable';
  } catch {
    return 'local-unavailable';
  }
  try {
    if (!isEndpoint(await check(`https://${host}${EXTERNAL_OPS_MCP_PATH}`))) return 'wrong-route';
    return (await check(`https://${host}${EXTERNAL_OPS_PROBE_PATH}`, 'GET')).status === 404 ? 'ready' : 'wrong-route';
  } catch {
    return 'https-unreachable';
  }
}

const answerWaitSchema = {type: 'integer', minimum: 0, maximum: MAX_ANSWER_WAIT_MS, default: DEFAULT_ANSWER_WAIT_MS,
  description: 'Time budget for additional answer checks, in milliseconds. Use 0 for the initial receipt only.'};
const TOOL_DEFINITIONS = [
  {name: 'list_ops', description: 'List registered OPS devices and the current lead designated in AgentsToZ Conversations. The MCP server is the gateway. Select the OPS recipient using the exact device reference or the lead target. Report connection separately as local, recent-response, recent-unreachable, or unverified. ready describes platform eligibility. current describes a recent directory signal. Use the receipt of each question to verify delivery and completion.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}, annotations: {readOnlyHint: true}},
  {name: 'ask_ops', description: 'Send one explicitly requested read-only question to a device, the current lead designated in AgentsToZ Conversations, or all listed OPS. Generate one UUID and keep it. If the response includes followUp, call get_ops_result with its arguments in this conversation without asking the user to send the question again. Never infer all or substitute a different lead.',
    inputSchema: {type: 'object', properties: {
      requestId: {type: 'string', format: 'uuid'}, question: {type: 'string', minLength: 1, maxLength: 2500},
      target: {type: 'string', enum: ['device', 'lead', 'all']}, deviceRef: {type: 'string', pattern: '^[a-f0-9]{32}$'}, waitMs: answerWaitSchema,
    }, required: ['requestId', 'question', 'target'], additionalProperties: false},
    annotations: {destructiveHint: false, idempotentHint: true, openWorldHint: true}},
  {name: 'get_ops_result', description: 'Wait briefly for each OPS answer to the original question. Use the original requestId. Show answers already returned, and use followUp to check any remaining OPS while this conversation can still call tools. If you must stop while a result is pending, say how to check this same request on the next turn. Promise a later update only when the client can actually deliver it. Retry status on uncertainty without submitting another question.',
    inputSchema: {type: 'object', properties: {requestId: {type: 'string', format: 'uuid'}, waitMs: answerWaitSchema}, required: ['requestId'], additionalProperties: false},
    annotations: {readOnlyHint: true}},
] as const;
const PROJECT_SESSIONS_TOOL = {
  name:'project_sessions', description:'List existing sessions in the project selected when this connection was issued. Status takes the exact sessionNumber. For an explicit user request, instruct or interrupt a session that supports the operation. Mutations require a UUID requestId. Use receipt with the original ID for an uncertain result. No session is launched.',
  inputSchema:{type:'object',properties:managedSessionActionProperties,required:['operation'],additionalProperties:false},
};

type Ask = {requestId: string; question: string} & (
  {target: 'device'; deviceRef: string} | {target: 'lead' | 'all'}
);
export type ExternalOpsActivity = () => Promise<boolean>;
/** The parts of the grant check that need no file read: request abort, grant expiry and the device binding.
 * A caller that must decide synchronously adds its own revocation fence (the host's grant epoch). */
export type ExternalOpsCurrentRequest = () => boolean;
/** The loopback TCP peer of the request, which the host traces to the calling app before entering another app. */
export type ExternalOpsPeer = {address: string; port: number} | null;
export interface ExternalOpsActions {
  list(scope: string, active: ExternalOpsActivity): Promise<unknown>;
  ask(scope: string, input: Ask, active: ExternalOpsActivity, answerDeadline: number): Promise<unknown>;
  result(scope: string, requestId: string, active: ExternalOpsActivity, answerDeadline: number): Promise<unknown>;
  session?(scope: string, project: ExternalSessionProject, input: ManagedSessionAction, active: ExternalOpsActivity,
    current: ExternalOpsCurrentRequest, peer: ExternalOpsPeer): Promise<unknown>;
}
export class ExternalOpsError extends Error {}
const object = (value: unknown): value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Dict, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const responseHeaders = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};

async function readBody(request: Request): Promise<unknown> {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY)) throw new RangeError();
  if (!request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('MCP request body timed out')), 5_000);
    timer.unref?.();
  });
  try {
    for (;;) {
      const {done, value} = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        throw new RangeError();
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

async function callTool(actions: ExternalOpsActions, grant: ExternalOpsGrant, params: Dict, active: ExternalOpsActivity,
  current: ExternalOpsCurrentRequest, peer: ExternalOpsPeer) {
  if (!exact(params, ['name', 'arguments', '_meta']) || !object(params.arguments ?? {})) throw new TypeError();
  const args = (params.arguments ?? {}) as Dict;
  const scope = grant.tokenHash;
  if (params.name==='project_sessions') {
    if(!grant.sessionProject||!actions.session)throw new ExternalOpsError('This connection has no project session permission.');
    return actions.session(scope, grant.sessionProject, parseManagedSessionAction(args), active, current, peer);
  }
  if (params.name === 'list_ops' && exact(args, [])) return actions.list(scope, active);
  const waitMs = args.waitMs === undefined ? DEFAULT_ANSWER_WAIT_MS : args.waitMs;
  if (typeof waitMs !== 'number' || !Number.isInteger(waitMs) || waitMs < 0 || waitMs > MAX_ANSWER_WAIT_MS) throw new TypeError();
  const answerDeadline = performance.now() + waitMs;
  if (params.name === 'get_ops_result' && exact(args, ['requestId', 'waitMs']))
    return actions.result(scope, opsRequestId(args.requestId), active, answerDeadline);
  if (params.name !== 'ask_ops' || !exact(args, ['requestId', 'question', 'target', 'deviceRef', 'waitMs'])) throw new TypeError();
  const requestId = opsRequestId(args.requestId);
  const question = opsRequestText(args.question, 2500);
  if (args.target === 'device' && typeof args.deviceRef === 'string' && /^[a-f0-9]{32}$/.test(args.deviceRef))
    return actions.ask(scope, {target: 'device', deviceRef: args.deviceRef, requestId, question}, active, answerDeadline);
  if ((args.target === 'lead' || args.target === 'all') && args.deviceRef === undefined)
    return actions.ask(scope, {target: args.target, requestId, question}, active, answerDeadline);
  throw new TypeError();
}

const htmlEscape = (value: string) => value.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);
/**
 * The sign-in page Claude opens in the person's browser. No script: it reloads itself every two seconds until
 * the owner decides on the Mac, then sends the browser back to that AI. It shows the code the Mac shows, so a request
 * someone else started (with its own code) is not approved by mistake.
 */
function oauthWaitPage(title: string, body: string, refreshUrl: string | null) {
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${
    refreshUrl ? `<meta http-equiv="refresh" content="2;url=${htmlEscape(refreshUrl)}">` : ''}<title>${htmlEscape(title)}</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}code{font-size:2rem;letter-spacing:.15em}</style>
</head><body><h1>${htmlEscape(title)}</h1>${body}</body></html>`;
  return new Response(html, {status: 200, headers: {...responseHeaders, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer'}});
}
async function oauthRoute(oauth: ExternalOpsOAuth, request: Request, url: URL, status: (code: number, headers?: HeadersInit) => Response) {
  const stored = await oauth.read();
  if (!stored || request.headers.get('host') !== stored.host) return status(404);
  const meta = externalOpsOAuthMetadata(stored.host);
  const oauthError = (error: unknown) => {
    const known = error instanceof ExternalOpsOAuthError;
    return Response.json({error: known ? error.code : 'server_error', error_description: known ? error.message : 'Try again.'},
      {status: known && error.code === 'invalid_client' ? 401 : known ? 400 : 500, headers: responseHeaders});
  };
  if (request.method === 'GET' && !url.search && (url.pathname === '/.well-known/oauth-protected-resource'
    || url.pathname === '/.well-known/oauth-protected-resource/mcp')) return Response.json(meta.resource, {headers: responseHeaders});
  if (request.method === 'GET' && !url.search && url.pathname === '/.well-known/oauth-authorization-server')
    return Response.json(meta.server, {headers: responseHeaders});
  if (url.pathname === '/oauth/register') {
    if (request.method !== 'POST') return status(405, {Allow: 'POST'});
    try { return Response.json(await oauth.register(await readBody(request)), {status: 201, headers: responseHeaders}); }
    catch (error) { return error instanceof RangeError ? status(413) : error instanceof SyntaxError ? oauthError(new ExternalOpsOAuthError('invalid_request', 'Invalid JSON.')) : oauthError(error); }
  }
  if (url.pathname === '/oauth/token') {
    if (request.method !== 'POST') return status(405, {Allow: 'POST'});
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') return status(415);
    const text = await request.text();
    if (text.length > MAX_BODY) return status(413);
    const form = new URLSearchParams(text);
    // A client that sends its ID in HTTP Basic (RFC 6749 §2.3.1) instead of the form: only the ID is read. Every client
    // here is public, so a secret proves nothing; PKCE is what binds the code to the browser that asked for it.
    const basic = /^Basic ([A-Za-z0-9+/=]{1,512})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!form.has('client_id') && basic) {
      const id = Buffer.from(basic, 'base64').toString('utf8').split(':', 1)[0] ?? '';
      try { form.set('client_id', decodeURIComponent(id)); } catch { form.set('client_id', id); }
    }
    try { return Response.json(await oauth.token(form), {headers: responseHeaders}); }
    catch (error) { return oauthError(error); }
  }
  if (url.pathname === '/oauth/authorize' && request.method === 'GET') {
    try {
      const started = await oauth.authorize(url.searchParams);
      if ('redirect' in started) return status(303, {Location: started.redirect});
      return status(303, {Location: `/oauth/wait/${started.requestId}`});
    } catch {
      // No known client or redirect URI: nothing may be sent anywhere, so the page says it here.
      return oauthWaitPage('연결할 수 없습니다', '<p>이 요청은 아젠투지에 등록된 Claude 연결이 아닙니다. Mac에서 「연결 시작」을 누른 뒤 그 AI에서 커넥터를 다시 추가해 보세요.</p>', null);
    }
  }
  const wait = /^\/oauth\/wait\/([A-Za-z0-9_-]{43})$/.exec(url.pathname);
  if (wait && request.method === 'GET' && !url.search) {
    const next = await oauth.poll(wait[1]!);
    if ('redirect' in next) return status(303, {Location: next.redirect});
    if (next.state === 'waiting') {
      const name = htmlEscape(OAUTH_PROVIDER_NAME[next.provider]);
      return oauthWaitPage('Mac에서 승인하세요',
        `<p>아젠투지 Mac에서 <b>아젠투지 설정 → AI 연결 (MCP) → ${name}</b>를 열고, 아래 코드가 같을 때만 「승인」을 누르세요.</p><p><code>${htmlEscape(next.userCode)}</code></p><p>승인하면 이 창이 ${name}(으)로 돌아갑니다.</p>`,
        url.pathname);
    }
    return oauthWaitPage('요청이 끝났습니다', '<p>시간이 지났거나 이미 처리된 요청입니다. 그 AI에서 다시 연결하세요.</p>', null);
  }
  return status(404);
}

export function createExternalOpsMcpHandler(deps: {
  grant(): Promise<ExternalOpsGrant | null>;
  actions: ExternalOpsActions;
  isCurrent(grant: ExternalOpsGrant): boolean;
  /** This Mac's seat (「1호」) for the listed server name; null when unseated or unknown. */
  label?(): Promise<string | null>;
  /** Claude's OAuth sign-in on the same host (src/externalOpsOAuth.ts). Absent: Vooy's bearer only, as before. */
  oauth?: ExternalOpsOAuth;
}) {
  let inFlight = 0;
  const serverTitle = async () => {
    if (!deps.label) return externalOpsServerTitle(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_500); timer.unref?.(); });
    try { return externalOpsServerTitle(await Promise.race([deps.label().catch(() => null), late])); }
    finally { clearTimeout(timer); }
  };
  return async (request: Request, server?: {requestIP(request: Request): {address: string; port: number} | null}): Promise<Response> => {
    const status = (code: number, headers: HeadersInit = {}) =>
      new Response(null, {status: code, headers: {...responseHeaders, ...headers}});
    const url = new URL(request.url);
    if (deps.oauth && (url.pathname.startsWith('/.well-known/') || url.pathname.startsWith('/oauth/'))) {
      if (inFlight >= 6) return status(429, {'Retry-After': '3'});
      inFlight++;
      try { return await oauthRoute(deps.oauth, request, url, status); }
      finally { inFlight--; }
    }
    if (url.pathname !== EXTERNAL_OPS_MCP_PATH || url.search) return status(404);
    if (inFlight >= 6) return status(429, {'Retry-After': '3'});
    inFlight++;
    try {
      const vooy = await deps.grant().then(grant => grant && deps.isCurrent(grant) ? grant : null);
      const oauthHost = deps.oauth ? (await deps.oauth.read())?.host ?? null : null;
      if (!vooy && !oauthHost) return status(404);
      if (request.headers.has('origin')
        || ![vooy?.host, oauthHost, `127.0.0.1:${EXTERNAL_OPS_MCP_PORT}`].includes(request.headers.get('host') ?? '')) return status(403);
      const challenge = oauthHost
        ? `${MCP_AUTHENTICATION_CHALLENGE}, resource_metadata="https://${oauthHost}/.well-known/oauth-protected-resource"`
        : MCP_AUTHENTICATION_CHALLENGE;
      const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
      // Vooy's bearer and an OAuth access token (Claude) have the same shape; each is checked against its own grant only.
      let grant: ExternalOpsGrant | null = null, oauthAccess: string | null = null;
      if (credential && vooy && timingSafeEqual(Buffer.from(sha256(credential), 'hex'), Buffer.from(vooy.tokenHash, 'hex'))) grant = vooy;
      else if (credential && deps.oauth) {
        const signedIn = await deps.oauth.authenticate(credential);
        const candidate = signedIn && {tokenHash: signedIn.tokenHash, host: signedIn.host, profileScope: signedIn.profileScope};
        if (candidate && deps.isCurrent(candidate)) { grant = candidate; oauthAccess = signedIn.accessHash; }
      }
      if (!grant) return status(401, {'WWW-Authenticate': challenge});
      const signed: ExternalOpsGrant = grant;
      const oauth = deps.oauth, viaOAuth = oauthAccess !== null;
      if (oauth && viaOAuth) void oauth.touch(oauthAccess!).catch(() => {});
      if (request.method !== 'POST') return status(405, {Allow: 'POST'});
      if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return status(415);
      const protocol = request.headers.get('mcp-protocol-version');
      if (protocol && !PROTOCOLS.includes(protocol)) return status(400);
      const current = () => !request.signal.aborted && externalOpsGrantLive(signed) && deps.isCurrent(signed);
      const address = server?.requestIP(request);
      const peer: ExternalOpsPeer = address ? {address: address.address, port: address.port} : null;
      const active = async () => {
        if (request.signal.aborted) return false;
        if (viaOAuth) {
          const again = await oauth!.authenticate(credential!);
          return !request.signal.aborted && again?.tokenHash === signed.tokenHash && again.accessHash === oauthAccess
            && deps.isCurrent(signed);
        }
        const current = await deps.grant();
        return !request.signal.aborted && externalOpsGrantLive(signed) && deps.isCurrent(signed) && current?.tokenHash === signed.tokenHash
          && current.host === signed.host && current.expiresAt === signed.expiresAt && current.profileScope === signed.profileScope
          && current.sessionProject?.identity === signed.sessionProject?.identity && current.sessionProject?.projectId === signed.sessionProject?.projectId;
      };
      const json = (id: unknown, result: Dict, isError = false) =>
        Response.json({jsonrpc: '2.0', id, [isError ? 'error' : 'result']: result}, {headers: responseHeaders});
      let body: unknown;
      try { body = await readBody(request); }
      catch (error) { return error instanceof RangeError ? status(413) : json(null, {code: -32700, message: 'Parse error'}, true); }
      if (!object(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string'
        || !exact(body, ['jsonrpc', 'id', 'method', 'params']) || (!object(body.params) && body.params !== undefined))
        return json(null, {code: -32600, message: 'Invalid Request'}, true);
      const {id, method} = body;
      const params = (body.params ?? {}) as Dict;
      if (id === undefined) return status(202);
      if (typeof id !== 'string' && !(typeof id === 'number' && Number.isSafeInteger(id)))
        return json(null, {code: -32600, message: 'Invalid Request'}, true);
      if (method === 'initialize') {
        if (typeof params.protocolVersion !== 'string') return json(id, {code: -32602, message: 'Invalid params'}, true);
        return json(id, {protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          capabilities: {tools: {}}, serverInfo: {name: 'agentstoz-ops', title: await serverTitle(), version: '1.0.0'}});
      }
      if (method === 'ping') return json(id, {});
      // active() reads the grant file; an unawaited Promise would always pass and list a revoked grant's tools.
      if (method === 'tools/list') return await active() ? json(id, {tools: signed.sessionProject && deps.actions.session
        ? [...TOOL_DEFINITIONS, PROJECT_SESSIONS_TOOL] : TOOL_DEFINITIONS}) : status(401);
      if (method !== 'tools/call') return json(id, {code: -32601, message: 'Method not found'}, true);
      try {
        if (!await active()) return status(401);
        const result = await callTool(deps.actions, signed, params, active, current, peer);
        return await active() ? json(id, {content: [{type: 'text', text: JSON.stringify(result)}]}) : status(401);
      } catch (error) {
        if (!await active()) return status(401);
        const message = error instanceof ExternalOpsError ? error.message
          : error instanceof TypeError || (error as {code?: string})?.code === 'OPS_REQUEST_INVALID' ? 'Check the tool arguments.'
          : 'OPS is unavailable. Check status using the original request ID.';
        return json(id, {isError: true, content: [{type: 'text', text: message}]});
      }
    } finally {
      inFlight--;
    }
  };
}

export function startExternalOpsMcp(grant: () => Promise<ExternalOpsGrant | null>, actions: ExternalOpsActions,
  isCurrent: (grant: ExternalOpsGrant) => boolean, label?: () => Promise<string | null>, oauth?: ExternalOpsOAuth) {
  return Bun.serve({hostname: '127.0.0.1', port: EXTERNAL_OPS_MCP_PORT, maxRequestBodySize: MAX_BODY,
    idleTimeout: 30, fetch: createExternalOpsMcpHandler({grant, actions, isCurrent, label, oauth})});
}
