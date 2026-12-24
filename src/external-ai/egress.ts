/**
 * The ONLY network sender for external AI services (외부 AI 서비스 스위치). Every request goes through the module-private
 * `fetchWithFixedTls`, which always adds `redirect:'error'` and `tls.rejectUnauthorized:true` and takes no TLS or proxy
 * argument. "Fixed TLS" means the options are fixed in code and environment overrides are refused — there is no SPKI
 * pinning (a provider's certificate rotation would break it silently).
 *
 * Refused before any network (`sent:false`): a host not in the service's registry entry, a path that is not a plain
 * `/segment/...`, an unknown operation, a proxy or TLS override in the environment, a body or path that carries the key or
 * any high-confidence secret, a closed gate. A non-2xx body is read up to the cap and thrown away, so a provider's echo
 * (e.g. Tavily's 422 `detail`) never reaches a caller. Errors map to fixed failures. It never throws and never logs.
 * Server-only.
 */
import {containsHighConfidenceWhatISaidSecret} from '../whatISaidRedaction';
import {EXTERNAL_AI_DEFAULT_MAX_RESPONSE_BYTES,EXTERNAL_AI_SERVICES,type ExternalAiServiceId} from './protocol';

export interface EgressRequest {
  service:ExternalAiServiceId; host:string; path:string; method:'GET'|'POST'; operation:string;
  key:string; body?:string; signal:AbortSignal; deadlineMs:number;
  /** Can only lower the registry's per-operation cap. */
  maxBytes?:number;
  /** Synchronous re-check (switch still effective, ticket not aborted) right before the fetch. */
  beforeFetch:()=>boolean;
}
export type EgressFailure='refused-host'|'refused-env'|'refused-body'|'gate-closed'|'timeout'|'aborted'|'network'|'too-large'|'redirect'|'invalid-json';
export type EgressResult=
  | {ok:true; status:number; json:unknown|null; bytes:number; retryAfterSeconds:number|null; sentBytes:number}
  | {ok:false; failure:EgressFailure; sent:boolean; sentBytes:number; status?:number};

const PROXY_NAMES=['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'];
const TLS_NAMES=['NODE_TLS_REJECT_UNAUTHORIZED','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR','NODE_USE_SYSTEM_CA'];
/** Read at every call: an app launched with `launchctl setenv HTTPS_PROXY …` must not route a key through a local proxy. */
export function egressEnvironmentProblem(env:Record<string,string|undefined>):null|'proxy'|'tls'{
  const present=(name:string)=>Object.entries(env).some(([k,v])=>k.toUpperCase()===name&&typeof v==='string'&&v.length>0);
  if(PROXY_NAMES.some(present))return 'proxy';
  if(TLS_NAMES.some(present))return 'tls';
  const options=Object.entries(env).find(([k])=>k.toUpperCase()==='NODE_OPTIONS')?.[1]??'';
  if(/--use-openssl-ca|--use-system-ca/.test(options))return 'tls';
  return null;
}

type FixedTlsInit={method:'GET'|'POST'; headers:Record<string,string>; body?:string; signal:AbortSignal};
/** The single place a request leaves for an external AI provider. No caller can pass TLS, proxy or redirect options. */
function fetchWithFixedTls(url:string,init:FixedTlsInit,deps?:{fetch?:typeof fetch}):Promise<Response>{
  const options:Record<string,unknown>={method:init.method,headers:init.headers,signal:init.signal,redirect:'error',tls:{rejectUnauthorized:true}};
  if(init.body!==undefined)options.body=init.body;
  return deps?.fetch?deps.fetch(url,options as RequestInit):fetch(url,options as RequestInit);
}
/** Reached only through `egress.tls.ts`, which only tests import (a static test checks it). */
export const testOnlyFetchWithFixedTls=(url:string,init:FixedTlsInit)=>fetchWithFixedTls(url,init);

const PATH=/^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
async function readCapped(response:Response,cap:number):Promise<Uint8Array|'too-large'>{
  const length=Number(response.headers.get('content-length'));
  if(Number.isFinite(length)&&length>cap){try{await response.body?.cancel();}catch{}return 'too-large';}
  const reader=response.body?.getReader();
  if(!reader)return new Uint8Array();
  const chunks:Uint8Array[]=[];let total=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>cap){try{await reader.cancel();}catch{}return 'too-large';}
    chunks.push(value);
  }
  const out=new Uint8Array(total);let at=0;for(const c of chunks){out.set(c,at);at+=c.byteLength;}
  return out;
}
function retryAfter(value:string|null):number|null{
  if(!value||!/^\d{1,6}$/.test(value.trim()))return null;
  const n=Number(value.trim());return n<=86_400?n:null;
}

function jevRetryAfter(value:string|null):number|null{
  const field=value?.trim();
  if(!field)return null;
  if(/^\d+$/.test(field)){
    const seconds=Number(field);
    return Number.isSafeInteger(seconds*1000)?seconds:null;
  }
  const date=Date.parse(field);
  if(!Number.isFinite(date)||new Date(date).toUTCString()!==field)return null;
  return Math.max(0,Math.ceil((date-Date.now())/1000));
}

export async function externalAiSend(r:EgressRequest,deps?:{fetch?:typeof fetch; env?:Record<string,string|undefined>}):Promise<EgressResult>{
  let sentBytes=0,started=false;
  try{
    const spec=EXTERNAL_AI_SERVICES[r.service];
    if(!spec||typeof r.host!=='string'||!spec.hosts.includes(r.host)||typeof r.path!=='string'||!PATH.test(r.path)
      ||typeof r.operation!=='string'||![...spec.operations,'check'].includes(r.operation)||(r.method!=='GET'&&r.method!=='POST'))
      return {ok:false,failure:'refused-host',sent:false,sentBytes:0};
    if(egressEnvironmentProblem(deps?.env??process.env))return {ok:false,failure:'refused-env',sent:false,sentBytes:0};
    if(typeof r.key!=='string'||!spec.keyShape.test(r.key))return {ok:false,failure:'refused-body',sent:false,sentBytes:0};
    const body=r.body;
    if(body!==undefined&&typeof body!=='string')return {ok:false,failure:'refused-body',sent:false,sentBytes:0};
    for(const text of [r.path,body??'']){
      if(text.includes(r.key)||containsHighConfidenceWhatISaidSecret(text)||/tvly-[A-Za-z0-9_-]{10,}/.test(text))
        return {ok:false,failure:'refused-body',sent:false,sentBytes:0};
    }
    const cap=Math.min(spec.limits.maxResponseBytes[r.operation]??EXTERNAL_AI_DEFAULT_MAX_RESPONSE_BYTES,
      typeof r.maxBytes==='number'&&r.maxBytes>0?r.maxBytes:Number.POSITIVE_INFINITY);
    if(r.signal.aborted)return {ok:false,failure:'aborted',sent:false,sentBytes:0};
    if(!Number.isSafeInteger(r.deadlineMs)||r.deadlineMs<1||r.deadlineMs>120_000)return {ok:false,failure:'refused-body',sent:false,sentBytes:0};
    let gate=false;try{gate=r.beforeFetch()===true;}catch{}
    if(!gate)return {ok:false,failure:'gate-closed',sent:false,sentBytes:0};
    const headers:Record<string,string>={accept:'application/json'};
    if(body!==undefined)headers['content-type']='application/json';
    headers.authorization=`Bearer ${r.key}`;
    headers['user-agent']='AgentsToZ';
    const deadline=AbortSignal.timeout(r.deadlineMs);
    const signal=AbortSignal.any([r.signal,deadline]);
    sentBytes=body===undefined?0:Buffer.byteLength(body,'utf8');
    let response:Response;
    started=true;
    try{
      response=await fetchWithFixedTls(`https://${r.host}${r.path}`,{method:r.method,headers,...(body===undefined?{}:{body}),signal},deps);
    }catch(error){
      if(deadline.aborted)return {ok:false,failure:'timeout',sent:true,sentBytes};
      if(r.signal.aborted)return {ok:false,failure:'aborted',sent:true,sentBytes};
      const redirect=error instanceof TypeError&&String((error as Error).message).toLowerCase().includes('redirect');
      return {ok:false,failure:redirect?'redirect':'network',sent:true,sentBytes};
    }
    const status=response.status;
    if(r.service==='jev'&&status===429){
      // A provider wait comes from the header, even if its error page is oversized or slow.
      void response.body?.cancel().catch(()=>{});
      return {ok:true,status,json:null,bytes:0,retryAfterSeconds:jevRetryAfter(response.headers.get('retry-after')),sentBytes};
    }
    if(status>=300&&status<400){try{await response.body?.cancel();}catch{}return {ok:false,failure:'redirect',sent:true,sentBytes,status};}
    let bytes:Uint8Array|'too-large';
    try{bytes=await readCapped(response,cap);}catch{
      if(deadline.aborted)return {ok:false,failure:'timeout',sent:true,sentBytes,status};
      if(r.signal.aborted)return {ok:false,failure:'aborted',sent:true,sentBytes,status};
      return {ok:false,failure:'network',sent:true,sentBytes,status};
    }
    if(bytes==='too-large')return {ok:false,failure:'too-large',sent:true,sentBytes,status};
    const retryAfterSeconds=retryAfter(response.headers.get('retry-after'));
    if(status<200||status>=300)return {ok:true,status,json:null,bytes:bytes.byteLength,retryAfterSeconds,sentBytes};
    let json:unknown;
    try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return {ok:false,failure:'invalid-json',sent:true,sentBytes,status};}
    return {ok:true,status,json,bytes:bytes.byteLength,retryAfterSeconds,sentBytes};
  }catch{
    return {ok:false,failure:'network',sent:started,sentBytes};
  }
}
