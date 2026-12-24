/**
 * The two Mac-app routes of 외부 AI 서비스 스위치 (Round 1). Both sit behind the agent-runtime capability in api-server.ts.
 *
 * - `POST /api/agent-runtime/external-ai` (plain): view and OFF only. `{}`, `{service, operation:'view'}` or
 *   `{service, operation:'off', source}`. An owner or UI-token operation here is refused (403); anything else is 409.
 * - `POST /api/agent-runtime/external-ai/owner`: first `{peerChallenge}` (answered `{peerProof}` only with the owner key, so
 *   Main never sends an owner body to a server without it), then a body signed by Main (src-tauri/src/external_ai_owner.rs). `ext-ai-v1`
 *   after the owner's sheet for on/arm/add-key/remove-key/reorder/set-key/acknowledge, `ext-ai-ui-v1` (focused main, no
 *   sheet) for check and cleanup. Each operation's args are closed. While a service is `available:false` (all of Round 1)
 *   only operations supported by its credential adapter may prepare or test a key.
 *
 * Errors are fixed Korean strings (protocol.ts); no argument, key or path is ever echoed. Server-only.
 */
import {ExternalAiRequestError,externalAiError} from './errors';
import {ExternalAiOwnerError} from './ownerProof';
import {EXTERNAL_AI_OWNER_OPERATIONS,EXTERNAL_AI_UI_OPERATIONS,isExternalAiServiceId,type ExternalAiServiceId,
  type ExternalAiServiceView,type ExternalAiSwitchSource} from './protocol';
import type {ExternalAiRuntime} from './runtime';

export {ExternalAiRequestError};

const PLAIN_OFF_SOURCES:readonly ExternalAiSwitchSource[]=['card','workroom-menu','run-tool'];
const CHECK_SPACING_MS=60_000;
const CHECK_DEADLINE_MS=20_000;
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exactKeys=(v:Record<string,unknown>,required:string[],optional:string[]=[])=>
  required.every(k=>k in v)&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const invalid=()=>externalAiError('EXT_AI_REQUEST_INVALID');
const ownerRequired=()=>externalAiError('EXT_AI_OWNER_REQUIRED',403);

/** Plain route: view and OFF, no proof. */
export async function handleExternalAiRequest(body:unknown,rt:ExternalAiRuntime):Promise<unknown>{
  if(!plain(body))throw invalid();
  if(Object.keys(body).length===0)return rt.view();
  const operation=body.operation;
  if(typeof operation==='string'&&((EXTERNAL_AI_OWNER_OPERATIONS as readonly string[]).includes(operation)
    ||(EXTERNAL_AI_UI_OPERATIONS as readonly string[]).includes(operation)))throw ownerRequired();
  if(!isExternalAiServiceId(body.service))throw invalid();
  if(operation==='view'){
    if(!exactKeys(body,['service','operation']))throw invalid();   // `cleanup` needs a UI token (비평 2)
    return rt.view(body.service);
  }
  if(operation==='off'){
    if(!exactKeys(body,['service','operation','source'])||!PLAIN_OFF_SOURCES.includes(body.source as ExternalAiSwitchSource))throw invalid();
    return rt.off(body.service,body.source as ExternalAiSwitchSource);
  }
  throw invalid();
}

const revision=(v:unknown)=>{if(typeof v!=='string'||!/^[0-9a-f]{16}$/.test(v))throw invalid();return v;};
const epoch=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0)throw invalid();return v;};
const version=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0||v>1000)throw invalid();return v;};
const keyId=(v:unknown)=>{if(typeof v!=='string'||!/^xk_[0-9a-f]{16}$/.test(v))throw invalid();return v;};
const cap=(v:unknown)=>{
  if(v===null)return null;
  if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1||v>1_000_000)throw invalid();
  return v;
};

type OwnerResult={view:ExternalAiServiceView; keyId?:string;checkResult?:'ready'|'rejected'|'unknown'};

/** Owner route: a valid `ext-ai-v1` proof or `ext-ai-ui-v1` token first, then the operation's closed args. */
export async function handleExternalAiOwnerRequest(body:unknown,rt:ExternalAiRuntime):Promise<unknown>{
  if(!plain(body))throw ownerRequired();
  // Main's peer challenge, asked on the same connection right before an owner body (external_ai_owner.rs).
  if(Object.keys(body).length===1&&'peerChallenge' in body){
    try{return {peerProof:rt.verifier.peerProof(body.peerChallenge)};}catch(error){
      if(error instanceof ExternalAiOwnerError)throw new ExternalAiRequestError(error.code,error.message,403);
      throw ownerRequired();
    }
  }
  let verified;
  try{verified=rt.verifier.verify(body);}catch(error){
    if(error instanceof ExternalAiOwnerError)throw new ExternalAiRequestError(error.code,error.message,403);
    throw ownerRequired();
  }
  const {service,operation,args}=verified;
  if(operation==='cleanup'){
    if(!exactKeys(args,[]))throw invalid();
    return {view:(await rt.view(service,{cleanup:true})).services[0]!} satisfies OwnerResult;
  }
  if(rt.platform!=='darwin')throw externalAiError('EXT_AI_UNSUPPORTED_HOST');
  const credentialSetup=rt.adapters[service]?.credentialSetupAvailable===true
    && (operation==='add-key'||operation==='remove-key'||operation==='check');
  if(!rt.specs[service].available&&!credentialSetup)throw externalAiError('EXT_AI_NOT_READY');
  switch(operation){
    case 'check':return check(rt,service,args);
    case 'on':return turnOn(rt,service,args);
    case 'arm':return arm(rt,service,args);
    case 'add-key':{
      if(!exactKeys(args,['key','label','expectedRevision'],['monthlyCap']))throw invalid();
      const monthlyCap='monthlyCap' in args?cap(args.monthlyCap):null;
      rt.hold.clear('add-key');
      const added=await rt.keyrings[service].add({key:args.key as string,label:args.label as string,monthlyCap,expectedRevision:revision(args.expectedRevision)});
      await event(rt,service,'add-key',added.keyId);
      return {view:rt.serviceView(service),keyId:added.keyId} satisfies OwnerResult;
    }
    case 'remove-key':{
      if(!exactKeys(args,['keyId','expectedRevision']))throw invalid();
      const id=keyId(args.keyId);
      await rt.keyrings[service].remove({keyId:id,expectedRevision:revision(args.expectedRevision)});
      await event(rt,service,'remove-key',id);
      return {view:rt.serviceView(service)} satisfies OwnerResult;
    }
    case 'reorder':{
      if(!exactKeys(args,['keyIds','expectedRevision'])||!Array.isArray(args.keyIds))throw invalid();
      await rt.keyrings[service].reorder({keyIds:(args.keyIds as unknown[]).map(keyId),expectedRevision:revision(args.expectedRevision)});
      await event(rt,service,'reorder');
      return {view:rt.serviceView(service)} satisfies OwnerResult;
    }
    case 'set-key':{
      if(!exactKeys(args,['keyId','expectedRevision'],['label','monthlyCap']))throw invalid();
      const id=keyId(args.keyId);
      if('label' in args&&typeof args.label!=='string')throw invalid();
      await rt.keyrings[service].update({keyId:id,expectedRevision:revision(args.expectedRevision),
        ...('label' in args?{label:args.label as string}:{}),...('monthlyCap' in args?{monthlyCap:cap(args.monthlyCap)}:{})});
      await event(rt,service,'set-key',id);
      return {view:rt.serviceView(service)} satisfies OwnerResult;
    }
    case 'acknowledge':{
      if(!exactKeys(args,['consentVersion']))throw invalid();
      if(version(args.consentVersion)!==rt.specs[service].consentVersion)throw externalAiError('EXT_AI_NEEDS_CONSENT');
      rt.switches[service].acknowledge(rt.specs[service].consentVersion);
      await event(rt,service,'acknowledge');
      return {view:rt.serviceView(service)} satisfies OwnerResult;
    }
  }
  throw invalid();
}

async function event(rt:ExternalAiRuntime,service:ExternalAiServiceId,name:'on'|'arm'|'acknowledge'|'add-key'|'remove-key'|'reorder'|'set-key'|'key-rejected',
  id?:string,source:'owner'|'check'='owner'){
  await rt.audit.event({at:new Date(rt.now()).toISOString(),service,event:name,source,...(id?{keyId:id}:{})}).catch(()=>{});
}

function requireKeyRevision(rt:ExternalAiRuntime,service:ExternalAiServiceId,expectedRevision:unknown){
  const expected=revision(expectedRevision);
  let current:string;try{current=rt.keyrings[service].listSync().revision;}catch{throw invalid();}
  if(expected!==current)throw externalAiError('EXT_AI_REVISION_CHANGED');
}

function turnOn(rt:ExternalAiRuntime,service:ExternalAiServiceId,args:Record<string,unknown>):Promise<OwnerResult>|OwnerResult{
  if(!exactKeys(args,['consentVersion','expectedRevision','expectedEpoch']))throw invalid();
  const spec=rt.specs[service];
  const consent=version(args.consentVersion),expectedEpoch=epoch(args.expectedEpoch);
  if(consent!==spec.consentVersion)throw externalAiError('EXT_AI_NEEDS_CONSENT');
  if(expectedEpoch!==rt.switches[service].epoch())throw externalAiError('EXT_AI_REVISION_CHANGED');
  requireKeyRevision(rt,service,args.expectedRevision);
  if(!rt.hasReadyKey(service))throw externalAiError('EXT_AI_NEEDS_KEY');
  rt.switches[service].turnOn(spec.consentVersion);
  rt.noteSwitch(service,'on','owner');
  return event(rt,service,'on').then(()=>({view:rt.serviceView(service)}));
}

function arm(rt:ExternalAiRuntime,service:ExternalAiServiceId,args:Record<string,unknown>):Promise<OwnerResult>{
  if(!exactKeys(args,['expectedEpoch'])){
    if(!exactKeys(args,['consentVersion','expectedRevision','expectedEpoch']))throw invalid();
    if(version(args.consentVersion)!==rt.specs[service].consentVersion)throw externalAiError('EXT_AI_NEEDS_CONSENT');
    requireKeyRevision(rt,service,args.expectedRevision);
  }
  if(epoch(args.expectedEpoch)!==rt.switches[service].epoch())throw externalAiError('EXT_AI_REVISION_CHANGED');
  const read=rt.switches[service].read();
  if(read.status!=='ok'||read.file.mode!=='on')throw externalAiError('EXT_AI_OFF');
  if(read.file.consentVersion!==rt.specs[service].consentVersion)throw externalAiError('EXT_AI_NEEDS_CONSENT');
  rt.hold.clear('arm');
  if(!rt.hasReadyKey(service))throw externalAiError('EXT_AI_NEEDS_KEY');
  rt.switches[service].arm();
  rt.noteSwitch(service,'arm','owner');
  return event(rt,service,'arm').then(()=>({view:rt.serviceView(service)}));
}

const lastCheck=new WeakMap<ExternalAiRuntime,Map<ExternalAiServiceId,number>>();
async function check(rt:ExternalAiRuntime,service:ExternalAiServiceId,args:Record<string,unknown>):Promise<OwnerResult>{
  if(!exactKeys(args,['keyId']))throw invalid();
  const id=keyId(args.keyId);
  const adapter=rt.adapters[service];
  if(!adapter)throw externalAiError('EXT_AI_NOT_READY');
  if(service==='tavily'){
    const times=lastCheck.get(rt)??new Map<ExternalAiServiceId,number>();lastCheck.set(rt,times);
    const at=rt.now();
    const previous=times.get(service);
    if(previous!==undefined&&at-previous<CHECK_SPACING_MS)throw externalAiError('EXT_AI_CHECK_TOO_SOON');
    times.set(service,at);
  }
  if(!await rt.usage[service].reserveCheck())throw externalAiError('EXT_AI_CHECK_TOO_SOON');
  rt.hold.clear('check');
  const signal=AbortSignal.timeout(CHECK_DEADLINE_MS);
  const read=await rt.keyrings[service].read(id,signal);
  if(!read.ok){
    if(read.reason==='missing')return {view:rt.serviceView(service),checkResult:'unknown'};
    throw externalAiError('EXT_AI_KEYCHAIN_UNAVAILABLE');
  }
  let result:'ready'|'rejected'|'unknown';
  try{result=await adapter.checkKey(read.key,signal);}catch{result='unknown';}
  if(result==='ready')await rt.usage[service].markKey(id,'ready');
  if(result==='rejected'){await rt.usage[service].markKey(id,'rejected');await event(rt,service,'key-rejected',id,'check');}
  return {view:rt.serviceView(service),checkResult:result};
}
