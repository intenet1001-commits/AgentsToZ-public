/**
 * One external AI runtime per sidecar (외부 AI 서비스 스위치, Round 1): it owns every service's switch, keyring, usage
 * store, the shared limiter, audit rings, the shared keychain hold and the owner-proof verifier. Service adapters arrive in
 * Rounds 2–3; Round 1 has none and both registry services are `available:false`, so nothing here reaches the network.
 *
 * `state()` re-reads the files on every call (no cache) and returns the first match of a fixed precedence list.
 * `effective()` is true only for `on`. `begin()` is synchronous: effective check, limiter reserve and abort-signal
 * registration with no await between them (13-5). Server-only.
 */
import {egressEnvironmentProblem} from './egress';
import {ExternalAiKeyring,KeychainHold,type ExternalAiSecrets,type KeyRow} from './keyring';
import {ExternalAiAudit} from './audit';
import {ExternalAiOwnerProofVerifier} from './ownerProof';
import {EXTERNAL_AI_SERVICE_IDS,EXTERNAL_AI_SERVICES,type ExternalAiErrorCode,type ExternalAiServiceId,type ExternalAiServiceSpec,
  type ExternalAiServiceView,type ExternalAiState,type ExternalAiSwitchSource,type ExternalAiView} from './protocol';
import {BASE_SWITCH_SCHEMA,ExternalAiSwitch,type BaseSwitchFile} from './switchStore';
import {ExternalAiLimiter,ExternalAiUsageStore} from './usage';

/** A service's key check (Round 2 Tavily, Round 3 Jev). It sends through egress.ts and never throws. */
export interface ExternalAiServiceAdapter {
  readonly credentialSetupAvailable?: true;
  checkKey(key:string,signal:AbortSignal):Promise<'ready'|'rejected'|'unknown'>;
}
export interface ExternalAiCallTicket {
  readonly signal:AbortSignal;
  /** Synchronous: the service is still effective, the switch epoch unchanged and this call not aborted. */
  stillOn():boolean;
  settle(sent:boolean):void;
}
export type ExternalAiLastSwitch={to:'on'|'off'|'arm'; source:string; at:string};

export interface ExternalAiRuntime {
  view(service?:ExternalAiServiceId,o?:{cleanup?:boolean}):Promise<ExternalAiView>;
  serviceView(service:ExternalAiServiceId):ExternalAiServiceView;
  effective(service:ExternalAiServiceId):boolean;
  state(service:ExternalAiServiceId):ExternalAiState;
  off(service:ExternalAiServiceId,source:ExternalAiSwitchSource):Promise<ExternalAiServiceView&{persisted:'written'|'removed'|'memory'}>;
  begin(service:ExternalAiServiceId,tag?:string):{ok:true; ticket:ExternalAiCallTicket}|{ok:false; code:ExternalAiErrorCode};
  /** Active keys whose last check said ready. */
  hasReadyKey(service:ExternalAiServiceId):boolean;
  noteSwitch(service:ExternalAiServiceId,to:'on'|'off'|'arm',source:string):void;
  readonly specs:Readonly<Record<ExternalAiServiceId,ExternalAiServiceSpec>>;
  readonly switches:Readonly<Record<ExternalAiServiceId,ExternalAiSwitch<BaseSwitchFile>>>;
  readonly keyrings:Readonly<Record<ExternalAiServiceId,ExternalAiKeyring>>;
  readonly usage:Readonly<Record<ExternalAiServiceId,ExternalAiUsageStore>>;
  readonly adapters:Readonly<Partial<Record<ExternalAiServiceId,ExternalAiServiceAdapter>>>;
  readonly audit:ExternalAiAudit;
  readonly hold:KeychainHold;
  readonly verifier:ExternalAiOwnerProofVerifier;
  readonly platform:'darwin'|'other';
  now():number;
}

/** What a caller is told when a service is not effective. */
const STATE_CODE:Record<ExternalAiState,ExternalAiErrorCode>={
  'unsupported-host':'EXT_AI_UNSUPPORTED_HOST','not-ready':'EXT_AI_NOT_READY',unreadable:'EXT_AI_OFF',off:'EXT_AI_OFF',
  'needs-consent':'EXT_AI_NEEDS_CONSENT','no-key':'EXT_AI_NEEDS_KEY','key-unavailable':'EXT_AI_KEYCHAIN_UNAVAILABLE',
  'key-rejected':'EXT_AI_NEEDS_CHECK','all-keys-exhausted':'EXT_AI_CAP','network-override':'EXT_AI_OFF',cap:'EXT_AI_CAP',
  'paused-after-restart':'EXT_AI_OFF',on:'EXT_AI_OFF',
};

export function createExternalAiRuntime(o:{appDataDir:string; platform:string; secrets:ExternalAiSecrets;
  verifier:ExternalAiOwnerProofVerifier; adapters?:Partial<Record<ExternalAiServiceId,ExternalAiServiceAdapter>>;
  /** Tests only. */
  specs?:Record<ExternalAiServiceId,ExternalAiServiceSpec>; now?:()=>number; env?:Record<string,string|undefined>;
  timeZone?:string|(()=>string|undefined)}):ExternalAiRuntime{
  const specs=o.specs??EXTERNAL_AI_SERVICES;
  const now=o.now??Date.now;
  const env=o.env??process.env;
  const platform:'darwin'|'other'=o.platform==='darwin'?'darwin':'other';
  const audit=new ExternalAiAudit({appDataDir:o.appDataDir,specs});
  const hold=new KeychainHold(()=>{
    for(const service of EXTERNAL_AI_SERVICE_IDS)void audit.event({at:new Date(now()).toISOString(),service,event:'hold',source:'keychain'}).catch(()=>{});
  });
  const perService=<T,>(make:(id:ExternalAiServiceId)=>T)=>Object.freeze(Object.fromEntries(EXTERNAL_AI_SERVICE_IDS.map(id=>[id,make(id)]))) as Record<ExternalAiServiceId,T>;
  const switches=perService(id=>new ExternalAiSwitch({appDataDir:o.appDataDir,spec:specs[id],schema:BASE_SWITCH_SCHEMA,now}));
  const usage=perService(id=>new ExternalAiUsageStore({appDataDir:o.appDataDir,spec:specs[id],now,timeZone:o.timeZone}));
  const keyrings=perService(id=>new ExternalAiKeyring({appDataDir:o.appDataDir,spec:specs[id],secrets:o.secrets,hold,states:usage[id],now}));
  const limiter=new ExternalAiLimiter({specs,todayCalls:(service,day)=>usage[service].dayCalls(day),
    newestDay:service=>usage[service].newestDay(),timeZone:o.timeZone});
  const lastSwitch=new Map<ExternalAiServiceId,ExternalAiLastSwitch>();

  const activeKeys=(service:ExternalAiServiceId):KeyRow[]|null=>{
    try{return keyrings[service].listSync().keys.filter(row=>row.phase==='active');}catch{return null;}
  };
  const monthlyCap=(service:ExternalAiServiceId,row:KeyRow)=>service==='jev'?null:row.monthlyCap??specs[service].limits.defaultMonthlyCap;
  const keyExhausted=(service:ExternalAiServiceId,row:KeyRow,at:number)=>{
    const s=usage[service].keyState(row.keyId);
    if(s&&(s.state==='exhausted'||s.state==='paygo-limit')&&(s.until===null||s.until>at))return true;
    // Same rule as the search's key order (tavily.ts): credits spent against the app cap, less the reserve.
    const cap=monthlyCap(service,row);
    return cap!==null&&usage[service].usedThisMonth(row.keyId,at).cost>=cap-specs[service].limits.reservePerKey;
  };
  const hasReadyKey=(service:ExternalAiServiceId)=>(activeKeys(service)??[]).some(row=>usage[service].keyState(row.keyId)?.state==='ready');

  function state(service:ExternalAiServiceId):ExternalAiState{
    const spec=specs[service];
    if(platform!=='darwin')return 'unsupported-host';
    if(!spec.available)return 'not-ready';
    const read=switches[service].read();
    const keys=activeKeys(service);
    // The usage ledger too: a ledger that cannot be read must never turn an exhausted or capped service back on.
    if(read.status==='unreadable'||keys===null||usage[service].health()!=='ok')return 'unreadable';
    if(read.status==='missing'||read.file.mode==='off')return 'off';
    if(read.file.consentVersion!==spec.consentVersion)return 'needs-consent';
    if(keys.length===0)return 'no-key';
    if(hold.held())return 'key-unavailable';
    const at=now();
    const dead=(row:KeyRow)=>{const s=usage[service].keyState(row.keyId)?.state;return s==='rejected'||s==='missing';};
    if(keys.every(dead))return 'key-rejected';
    if(keys.every(row=>dead(row)||keyExhausted(service,row,at)))return 'all-keys-exhausted';
    if(egressEnvironmentProblem(env))return 'network-override';
    if(spec.limits.perDay!==null&&limiter.peek(service,at).day>=spec.limits.perDay)return 'cap';
    if(!switches[service].armed())return 'paused-after-restart';
    return 'on';
  }
  const effective=(service:ExternalAiServiceId)=>state(service)==='on';

  function serviceView(service:ExternalAiServiceId):ExternalAiServiceView{
    const spec=specs[service];
    const read=switches[service].read();
    let keys:KeyRow[]=[];let revision:string|null=null;
    try{const file=keyrings[service].listSync();revision=file.revision;keys=file.keys.filter(row=>row.phase==='active');}catch{}
    const at=now();
    return {
      service,available:spec.available,state:state(service),default:'off',
      ...(platform==='darwin'&&o.adapters?.[service]?.credentialSetupAvailable?{credentialSetupAvailable:true as const}:{}),
      mode:read.status==='ok'?read.file.mode:null,armed:switches[service].armed(),
      consent:{version:spec.consentVersion,current:read.status==='ok'&&read.file.consentVersion===spec.consentVersion},
      keys:keys.map((row,position)=>{
        const s=usage[service].keyState(row.keyId);
        return {keyId:row.keyId,label:row.label,position,state:s?.state??'unchecked',monthlyCap:monthlyCap(service,row),
          usedThisMonth:usage[service].usedThisMonth(row.keyId,at).calls,until:s?.until?new Date(s.until).toISOString():null};
      }),
      revision,hold:hold.held(),today:usage[service].today(at),limits:spec.limits,epoch:switches[service].epoch(),
      lastSwitch:lastSwitch.get(service)??null,ownerProof:o.verifier.available?'available':'unavailable',platform,
    };
  }
  const noteSwitch=(service:ExternalAiServiceId,to:'on'|'off'|'arm',source:string)=>{
    lastSwitch.set(service,{to,source,at:new Date(now()).toISOString()});
  };

  return {
    specs,switches,keyrings,usage,adapters:Object.freeze({...o.adapters}),audit,hold,verifier:o.verifier,platform,now,
    state,effective,serviceView,hasReadyKey,noteSwitch,
    async view(service,options){
      const ids=service?[service]:[...EXTERNAL_AI_SERVICE_IDS];
      if(options?.cleanup)for(const id of ids)await keyrings[id].cleanupPending();
      return {version:1,services:ids.map(serviceView)};
    },
    async off(service,source){
      const {persisted}=switches[service].off(source);
      noteSwitch(service,'off',source);
      await audit.event({at:new Date(now()).toISOString(),service,event:'off',source,persisted}).catch(()=>{});
      return {...serviceView(service),persisted};
    },
    begin(service,tag){
      const current=state(service);
      if(current!=='on')return {ok:false,code:STATE_CODE[current]};
      const reserved=limiter.reserve(service,now(),tag);
      if(!reserved.ok)return reserved;
      const sw=switches[service];
      const epoch=sw.epoch();
      const signal=sw.aborts.signal(tag);
      let settled=false;
      return {ok:true,ticket:{
        signal,
        stillOn:()=>!settled&&!signal.aborted&&sw.epoch()===epoch&&effective(service),
        settle(sent){if(settled)return;settled=true;sw.aborts.release(signal);reserved.ticket.settle(sent);},
      }};
    },
  };
}
