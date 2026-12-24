/**
 * An external AI service's ordered key list. Each key lives only in the login keychain (in-process `Bun.secrets`,
 * service `com.agentstoz.ext-ai.<service>.v1`, account `xk_<16 hex>`); `keys.json` holds the person's labels, order and
 * caps — never a fragment, length or hash of a key.
 *
 * Keychain discipline (13-3, 비평 3):
 * - every keychain call has a deadline (get 3 s, set/delete 15 s) and a late answer is discarded;
 * - no file lock is held across a keychain call (pending row → release → set → lock → active);
 * - a failing or locked keychain is read once per episode: the shared KeychainHold then answers every read with `held`
 *   and no timer clears it — only a token-checked `check`, a proof `arm` or a proof `add-key` does.
 * Server-only.
 */
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {withOwnedPortalFileLock} from '../portalFileLock';
import {containsHighConfidenceWhatISaidSecret} from '../whatISaidRedaction';
import {externalAiError} from './errors';
import {checkServiceDir,ensureServiceDir,externalAiFileIo,externalAiServiceDir,readPrivate} from './fsPrivate';
import {EXTERNAL_AI_LABEL_REFUSED,EXTERNAL_AI_SERVICES,type ExternalAiKeyState,type ExternalAiServiceSpec} from './protocol';

export interface ExternalAiSecrets {
  get(keychainService:string,keyId:string):Promise<string|null>;
  /** Confirms the exact value by reading it back, else throws. */
  set(keychainService:string,keyId:string,value:string):Promise<void>;
  /** An absent item counts as deleted. */
  delete(keychainService:string,keyId:string):Promise<void>;
}
type BunSecretsApi={
  get(o:{service:string;name:string}):Promise<string|null|undefined>;
  set(o:{service:string;name:string;value:string}):Promise<unknown>;
  delete(o:{service:string;name:string}):Promise<unknown>;
};
/** The in-process keychain (13-7: never the `security` command-line tool). Unrestricted access is never requested. */
export function bunExternalAiSecrets():ExternalAiSecrets{
  const api=():BunSecretsApi=>{
    const s=(globalThis as {Bun?:{secrets?:BunSecretsApi}}).Bun?.secrets;
    if(!s)throw Error('no-credential-store');
    return s;
  };
  return {
    async get(service,name){const v=await api().get({service,name});return typeof v==='string'?v:null;},
    async set(service,name,value){
      await api().set({service,name,value});
      if(await api().get({service,name})!==value)throw Error('readback');
    },
    async delete(service,name){
      try{await api().delete({service,name});}catch{}
      const left=await api().get({service,name});
      if(typeof left==='string'&&left.length>0)throw Error('delete');
    },
  };
}

/** One per sidecar, shared by every service: one keychain episode never turns into repeated unlock prompts. */
export class KeychainHold {
  private reason:'timeout'|'error'|null=null;
  constructor(private readonly onSet?:(reason:'timeout'|'error')=>void){}
  held(){return this.reason!==null;}
  set(reason:'timeout'|'error'){const first=this.reason===null;this.reason=reason;if(first)try{this.onSet?.(reason);}catch{}}
  clear(_by:'check'|'arm'|'add-key'){this.reason=null;}
}

export interface KeyRow {keyId:string; label:string; monthlyCap:number|null; addedAt:string; phase:'pending'|'active'|'removing'}
export interface KeysFile {version:1; revision:string; keys:KeyRow[]}
/** Machine state for each key (usage.json); the keyring only reports what it learned. */
export interface ExternalAiKeyStateSink {
  markKey(keyId:string,state:ExternalAiKeyState):Promise<void>;
  forgetKey(keyId:string):Promise<void>;
}

export const EXTERNAL_AI_EMPTY_REVISION='0000000000000000';
const MAX_KEYS_FILE_BYTES=16_384;
const PENDING_FLOOR_MS=5*60_000;
const KEY_ID=/^xk_[0-9a-f]{16}$/;
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const newKeyId=()=>'xk_'+randomBytes(8).toString('hex');
const newRevision=()=>{let r;do{r=randomBytes(8).toString('hex');}while(r===EXTERNAL_AI_EMPTY_REVISION);return r;};

function validLabelText(label:unknown):label is string{
  return typeof label==='string'&&label.length>=1&&label.length<=32&&label.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(label);
}
/** True when a label looks like a key or holds part of the key being added (비평 10). */
export function externalAiLabelProblem(label:string,key:string|null):boolean{
  const tokens=[label,...label.split(/\s+/)];
  if(Object.values(EXTERNAL_AI_SERVICES).some(s=>tokens.some(t=>s.keyShape.test(t))))return true;
  if(containsHighConfidenceWhatISaidSecret(label))return true;
  if(/[A-Za-z0-9_-]{20,}/.test(label))return true;
  if(/tvly-[A-Za-z0-9_-]{6,}/i.test(label))return true;
  if(key)for(let i=0;i+8<=key.length;i++)if(label.includes(key.slice(i,i+8)))return true;
  return false;
}
function checkLabel(label:unknown,key:string|null):string{
  // A pasted key is usually too long for a label too: name it as a key first.
  if(typeof label==='string'&&label.length<=4096&&externalAiLabelProblem(label,key))throw externalAiError('EXT_AI_REQUEST_INVALID',409,EXTERNAL_AI_LABEL_REFUSED);
  if(!validLabelText(label))throw externalAiError('EXT_AI_REQUEST_INVALID');
  return label;
}
function checkCap(cap:unknown):number|null{
  if(cap===null)return null;
  if(typeof cap!=='number'||!Number.isSafeInteger(cap)||cap<1||cap>1_000_000)throw externalAiError('EXT_AI_REQUEST_INVALID');
  return cap;
}

type Settled<T>={ok:true;value:T}|{ok:false;reason:'timeout'|'error'|'aborted'};
/** The keychain call cannot be killed; a late answer is simply dropped. */
function withDeadline<T>(start:()=>Promise<T>,ms:number,signal?:AbortSignal):{result:Promise<Settled<T>>;raw:Promise<unknown>}{
  let raw:Promise<T>;
  try{raw=start();}catch(error){raw=Promise.reject(error);}
  const quiet=raw.then(()=>undefined,()=>undefined);
  const result=new Promise<Settled<T>>(resolve=>{
    if(signal?.aborted){resolve({ok:false,reason:'aborted'});return;}
    const timer=setTimeout(()=>finish({ok:false,reason:'timeout'}),ms);timer.unref?.();
    const onAbort=()=>finish({ok:false,reason:'aborted'});
    signal?.addEventListener('abort',onAbort,{once:true});
    let done=false;
    function finish(v:Settled<T>){if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);resolve(v);}
    raw.then(value=>finish({ok:true,value}),()=>finish({ok:false,reason:'error'}));
  });
  return {result,raw:quiet};
}

export class ExternalAiKeyring {
  private readonly now:()=>number;
  private readonly readDeadlineMs:number;
  private readonly writeDeadlineMs:number;
  private readonly inFlight=new Map<string,number>();
  constructor(private readonly o:{appDataDir:string; spec:ExternalAiServiceSpec; secrets:ExternalAiSecrets; hold:KeychainHold;
    states:ExternalAiKeyStateSink; now?:()=>number; readDeadlineMs?:number; writeDeadlineMs?:number}){
    this.now=o.now??Date.now;this.readDeadlineMs=o.readDeadlineMs??3000;this.writeDeadlineMs=o.writeDeadlineMs??15_000;
  }
  private get dir(){return externalAiServiceDir(this.o.appDataDir,this.o.spec.id);}
  private get file(){return join(this.dir,'keys.json');}
  private hold(keyId:string){this.inFlight.set(keyId,(this.inFlight.get(keyId)??0)+1);let once=false;
    return ()=>{if(once)return;once=true;const n=(this.inFlight.get(keyId)??1)-1;if(n<=0)this.inFlight.delete(keyId);else this.inFlight.set(keyId,n);};}
  private parse(raw:string):KeysFile|null{
    let v:unknown;try{v=JSON.parse(raw);}catch{return null;}
    if(!v||typeof v!=='object'||Array.isArray(v))return null;
    const f=v as Record<string,unknown>;
    if(Object.keys(f).sort().join(',')!=='keys,revision,version'||f.version!==1||typeof f.revision!=='string'||!/^[0-9a-f]{16}$/.test(f.revision)||!Array.isArray(f.keys)||f.keys.length>this.o.spec.maxKeys*2)return null;
    const keys:KeyRow[]=[];const ids=new Set<string>();
    for(const row of f.keys){
      if(!row||typeof row!=='object'||Array.isArray(row))return null;
      const k=row as Record<string,unknown>;
      if(Object.keys(k).sort().join(',')!=='addedAt,keyId,label,monthlyCap,phase')return null;
      if(typeof k.keyId!=='string'||!KEY_ID.test(k.keyId)||ids.has(k.keyId)||!validLabelText(k.label)||typeof k.addedAt!=='string'||!ISO.test(k.addedAt)
        ||!(k.phase==='pending'||k.phase==='active'||k.phase==='removing'))return null;
      if(!(k.monthlyCap===null||typeof k.monthlyCap==='number'&&Number.isSafeInteger(k.monthlyCap)&&k.monthlyCap>=1&&k.monthlyCap<=1_000_000))return null;
      ids.add(k.keyId);keys.push({keyId:k.keyId,label:k.label,monthlyCap:k.monthlyCap as number|null,addedAt:k.addedAt,phase:k.phase});
    }
    return {version:1,revision:f.revision,keys};
  }
  /** Never touches the keychain. Throws EXT_AI_REQUEST_INVALID for a damaged file (the view then reads `unreadable`). */
  listSync():KeysFile{
    if(checkServiceDir(this.o.appDataDir,this.o.spec.id)==='missing')return {version:1,revision:EXTERNAL_AI_EMPTY_REVISION,keys:[]};
    let s;try{s=lstatSync(this.file);}catch(error){
      if((error as {code?:string})?.code==='ENOENT')return {version:1,revision:EXTERNAL_AI_EMPTY_REVISION,keys:[]};
      throw externalAiError('EXT_AI_REQUEST_INVALID');
    }
    if(!s.isFile()||s.isSymbolicLink()||s.size>MAX_KEYS_FILE_BYTES)throw externalAiError('EXT_AI_REQUEST_INVALID');
    const raw=readPrivate(this.file);const parsed=raw===null?null:this.parse(raw);
    if(!parsed)throw externalAiError('EXT_AI_REQUEST_INVALID');
    return parsed;
  }
  async list():Promise<KeysFile>{return this.listSync();}
  /** Under the keys lock; answers the revision this very write produced (never a later one). */
  private async change(update:(f:KeysFile)=>void):Promise<string>{
    const dir=ensureServiceDir(this.o.appDataDir,this.o.spec.id);
    return withOwnedPortalFileLock(this.file+'.lock',()=>{
      const f=this.listSync();
      update(f);
      f.revision=newRevision();
      externalAiFileIo.write(dir,this.file,JSON.stringify({version:1,revision:f.revision,keys:f.keys}));
      return f.revision;
    },{label:'external-ai keys',attempts:50,retryMs:20,deadOwnerRecoveryClass:'manual',canRecoverDeadOwner:()=>false});
  }
  private cas(f:KeysFile,expected:unknown){if(typeof expected!=='string'||expected!==f.revision)throw externalAiError('EXT_AI_REVISION_CHANGED');}
  private async secretGet(keyId:string,signal?:AbortSignal){
    return withDeadline(()=>this.o.secrets.get(this.o.spec.keychainService,keyId),this.readDeadlineMs,signal).result;
  }
  private async secretDelete(keyId:string):Promise<boolean>{
    const release=this.hold(keyId);
    const d=withDeadline(()=>this.o.secrets.delete(this.o.spec.keychainService,keyId),this.writeDeadlineMs);
    void d.raw.finally(release);
    return (await d.result).ok;
  }

  async add(i:{key:string; label:string; monthlyCap?:number|null; expectedRevision:string}):Promise<{keyId:string; revision:string}>{
    const spec=this.o.spec;
    if(typeof i.key!=='string'||!spec.keyShape.test(i.key))throw externalAiError('EXT_AI_KEY_SHAPE');
    const label=checkLabel(i.label,i.key);
    const monthlyCap=i.monthlyCap===undefined?spec.limits.defaultMonthlyCap:checkCap(i.monthlyCap);
    this.o.hold.clear('add-key');
    const before=this.listSync();
    this.cas(before,i.expectedRevision);
    if(before.keys.length>=spec.maxKeys)throw externalAiError('EXT_AI_KEY_LIMIT');
    // Duplicates: read each stored key in memory and compare in constant time. Only add-key ever does this.
    const wanted=Buffer.from(i.key,'utf8');
    for(const row of before.keys.filter(r=>r.phase==='active')){
      const got=await this.secretGet(row.keyId);
      if(!got.ok){this.o.hold.set(got.reason==='timeout'?'timeout':'error');throw externalAiError('EXT_AI_KEYCHAIN_UNAVAILABLE');}
      if(got.value===null)continue;
      const have=Buffer.from(got.value,'utf8');
      if(have.length===wanted.length&&timingSafeEqual(have,wanted))throw externalAiError('EXT_AI_KEY_DUPLICATE');
    }
    const keyId=newKeyId();
    const release=this.hold(keyId);
    try{
      await this.change(f=>{
        this.cas(f,i.expectedRevision);
        if(f.keys.length>=spec.maxKeys)throw externalAiError('EXT_AI_KEY_LIMIT');
        f.keys.push({keyId,label,monthlyCap,addedAt:new Date(this.now()).toISOString(),phase:'pending'});
      });
      const setRelease=this.hold(keyId);
      const stored=withDeadline(()=>this.o.secrets.set(spec.keychainService,keyId,i.key),this.writeDeadlineMs);
      void stored.raw.finally(setRelease);
      const outcome=await stored.result;
      if(!outcome.ok){
        // A set past its deadline may still land: leave the pending row for cleanup after the 5-minute floor.
        if(outcome.reason==='error'){await this.secretDelete(keyId);await this.dropRow(keyId);}
        throw externalAiError('EXT_AI_KEYCHAIN_UNAVAILABLE');
      }
      let present=false;
      const revision=await this.change(f=>{
        const row=f.keys.find(r=>r.keyId===keyId);
        if(row&&row.phase==='pending'){row.phase='active';present=true;}
      });
      if(!present){await this.secretDelete(keyId);throw externalAiError('EXT_AI_REVISION_CHANGED');}
      await this.o.states.markKey(keyId,'unchecked');
      return {keyId,revision};
    }finally{release();}
  }
  private async dropRow(keyId:string){
    try{await this.change(f=>{f.keys=f.keys.filter(r=>r.keyId!==keyId);});}catch{}
  }
  async remove(i:{keyId:string; expectedRevision:string}):Promise<{revision:string}>{
    if(typeof i.keyId!=='string'||!KEY_ID.test(i.keyId))throw externalAiError('EXT_AI_REQUEST_INVALID');
    await this.change(f=>{
      this.cas(f,i.expectedRevision);
      const row=f.keys.find(r=>r.keyId===i.keyId);
      if(!row)throw externalAiError('EXT_AI_REVISION_CHANGED');
      row.phase='removing';
    });
    if(!await this.secretDelete(i.keyId))throw externalAiError('EXT_AI_KEYCHAIN_UNAVAILABLE');
    const revision=await this.change(f=>{f.keys=f.keys.filter(r=>r.keyId!==i.keyId);});
    await this.o.states.forgetKey(i.keyId);
    return {revision};
  }
  async reorder(i:{keyIds:string[]; expectedRevision:string}):Promise<{revision:string}>{
    if(!Array.isArray(i.keyIds)||i.keyIds.some(id=>typeof id!=='string'||!KEY_ID.test(id)))throw externalAiError('EXT_AI_REQUEST_INVALID');
    return {revision:await this.change(f=>{
      this.cas(f,i.expectedRevision);
      // The view lists active keys only, so a reorder names exactly those. A pending or removing row left by a keychain
      // hiccup must not refuse every reorder: those rows keep their relative order after the active ones.
      const active=f.keys.filter(r=>r.phase==='active').map(r=>r.keyId);
      if(i.keyIds.length!==active.length||new Set(i.keyIds).size!==i.keyIds.length||i.keyIds.some(id=>!active.includes(id)))
        throw externalAiError('EXT_AI_REQUEST_INVALID');
      f.keys=[...i.keyIds.map(id=>f.keys.find(r=>r.keyId===id)!),...f.keys.filter(r=>r.phase!=='active')];
    })};
  }
  async update(i:{keyId:string; label?:string; monthlyCap?:number|null; expectedRevision:string}):Promise<{revision:string}>{
    if(typeof i.keyId!=='string'||!KEY_ID.test(i.keyId)||i.label===undefined&&i.monthlyCap===undefined)throw externalAiError('EXT_AI_REQUEST_INVALID');
    const label=i.label===undefined?undefined:checkLabel(i.label,null);
    const cap=i.monthlyCap===undefined?undefined:checkCap(i.monthlyCap);
    return {revision:await this.change(f=>{
      this.cas(f,i.expectedRevision);
      const row=f.keys.find(r=>r.keyId===i.keyId);
      if(!row||row.phase!=='active')throw externalAiError('EXT_AI_REVISION_CHANGED');
      if(label!==undefined)row.label=label;
      if(cap!==undefined)row.monthlyCap=cap;
    })};
  }
  /** One keychain read, or none while the hold is set. A missing item marks only that key. */
  async read(keyId:string,signal:AbortSignal):Promise<{ok:true; key:string}|{ok:false; reason:'missing'|'unavailable'|'held'}>{
    if(this.o.hold.held())return {ok:false,reason:'held'};
    let row:KeyRow|undefined;
    try{row=this.listSync().keys.find(r=>r.keyId===keyId);}catch{return {ok:false,reason:'unavailable'};}
    if(!row||row.phase!=='active')return {ok:false,reason:'missing'};
    if(signal.aborted)return {ok:false,reason:'unavailable'};
    const got=await this.secretGet(keyId,signal);
    if(!got.ok){
      if(got.reason==='aborted')return {ok:false,reason:'unavailable'};
      this.o.hold.set(got.reason==='timeout'?'timeout':'error');
      return {ok:false,reason:'unavailable'};
    }
    if(got.value===null||!this.o.spec.keyShape.test(got.value)){await this.o.states.markKey(keyId,'missing');return {ok:false,reason:'missing'};}
    return {ok:true,key:got.value};
  }
  /** Only from a token-checked `cleanup` (focused main). Skips rows still in flight and pending rows under 5 minutes old. */
  async cleanupPending():Promise<void>{
    let rows:KeyRow[];try{rows=this.listSync().keys;}catch{return;}
    const now=this.now();
    for(const row of rows){
      if(this.inFlight.has(row.keyId))continue;
      const stale=row.phase==='removing'||row.phase==='pending'&&now-Date.parse(row.addedAt)>=PENDING_FLOOR_MS;
      if(!stale)continue;
      if(!await this.secretDelete(row.keyId))continue;
      await this.change(f=>{
        const current=f.keys.find(r=>r.keyId===row.keyId);
        if(current&&current.phase===row.phase&&!this.inFlight.has(row.keyId))f.keys=f.keys.filter(r=>r.keyId!==row.keyId);
      }).catch(()=>{});
      await this.o.states.forgetKey(row.keyId).catch(()=>{});
    }
  }
}
