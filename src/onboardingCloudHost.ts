import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {withOwnedPortalFileLock} from './portalFileLock';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {migrationSqlForAllowedEmails} from './schemaSql';

export interface CloudAccount {id:string;revision:string;email:string}
export interface CloudOrganization {id:string;name:string;plan:string}
export type CloudStage='creating'|'waiting'|'schema'|'verifying'|'saving'|'ready';
export type CloudJobMode='create'|'join';
/** `priorRefs`: every project ref the account listed just before the create request was sent.
 * Reconciliation adopts only a ref absent from it; created_at is not evidence (Supabase can hand
 * out a pre-provisioned project created about an hour before the request, measured 2026-11-10).
 * A record without `mode` is a create record: every file written before joins existed parses as one. */
export interface CloudJob {id:string;mode?:'create';account:CloudAccount;organization:CloudOrganization;name:string;ref:string|null;createRejected?:boolean;priorRefs?:string[];schemaHash:string;stage:CloudStage;createdAt:number;active:boolean;message:string;ownerPid:number}
/** Connects this computer to an existing project of the same verified account. It never creates a project, applies structure
 * or deletes anything, so it carries no schema hash or inventory; `name` is that project's own display name (1-64 printable
 * characters) and its organization may be on any plan. */
export interface CloudJoinJob {id:string;mode:'join';account:CloudAccount;organization:CloudOrganization;name:string;ref:string;stage:'verifying'|'saving'|'ready';createdAt:number;active:boolean;message:string;ownerPid:number}
export type CloudSetupJob=CloudJob|CloudJoinJob;
export class CloudCreateRejected extends Error {}
/** A definite, plainly worded reason a join stops. Its message is shown to the person as is. */
export class CloudJoinRefused extends Error {}
export interface CloudJobView {id:string;mode:CloudJobMode;account:CloudAccount;organization:CloudOrganization;name:string;ref:string|null;createRejected?:boolean;schemaHash?:string;stage:CloudStage;createdAt:number;active:boolean;message:string}
export interface CloudView {revision:number;configured:boolean;connected:boolean;job:CloudJobView|null}
/** Contract 1 discovery row: a project holding AgentsToZ tables, or a paused/unreadable project with the generated name. */
export interface CloudCandidate {ref:string;name:string;region:string|null;status:'active'|'paused'|'other';createdAt:string|null;deviceCount:number|null;lastActivityAt:string|null;joinable:boolean;reason?:'paused'|'schema-incomplete'|'unreadable'}
/** A listed project whose content nobody read: paused, unanswered or past the scan limit, and without the generated name that
 * would make it a candidate. An older storage made by hand can be one of these, so 「없음」 is never claimed over them. */
export interface CloudUncheckedProject {name:string;paused:boolean}
export interface CloudDiscoveryResult {candidates:CloudCandidate[];unchecked:CloudUncheckedProject[]}
export interface CloudDiscovery extends CloudDiscoveryResult {account:CloudAccount}
export interface CloudJoinTarget {ref:string;name:string;organization:CloudOrganization;active:boolean}
/** What one person-confirmed reset removed. Local only; the last five are kept beside the job. */
export interface CloudResetTrace {id:string;jobId:string;mode:CloudJobMode;name:string;ref:string|null;stage:CloudStage;createdAt:number;resetAt:number}
export interface CloudEffects {
  configured():boolean;
  /** The project this computer's saved connection points to: its ref, null when no project address is saved, '' when the address
   * is not a Supabase project. Absent when the host cannot tell; a join then relies on the save step's own preservation check. */
  configuredRef?():string|null;
  connected?(job:CloudSetupJob):boolean;
  account(id:string):Promise<CloudAccount>;
  organizations(account:CloudAccount):Promise<CloudOrganization[]>;
  /** Read-only inventory of the account's project refs, taken before every create request. */
  projectRefs(job:CloudJob,signal:AbortSignal):Promise<string[]>;
  create(job:CloudJob,password:string,signal:AbortSignal):Promise<string>;
  find(job:CloudJob,signal:AbortSignal):Promise<string|null>;
  wait(job:CloudJob,signal:AbortSignal):Promise<void>;
  schemaPresent(job:CloudJob,signal:AbortSignal):Promise<boolean>;
  schema(job:CloudJob,sql:string,signal:AbortSignal):Promise<void>;
  verify(job:CloudJob,signal:AbortSignal):Promise<void>;
  save(job:CloudSetupJob,signal:AbortSignal):Promise<void>;
  /** Read-only: the account's projects that hold AgentsToZ storage, classified and sorted (Contract 1). */
  discover?(account:CloudAccount,signal:AbortSignal):Promise<CloudDiscoveryResult>;
  /** Read-only: the account's listed project with this ref, or null when the account does not list it. */
  joinTarget?(account:CloudAccount,ref:string,signal:AbortSignal):Promise<CloudJoinTarget|null>;
  /** Every canonical table with row security, the owned write-read probe, the administrator key works and the public key is refused. */
  joinVerify?(job:CloudJoinJob,signal:AbortSignal):Promise<void>;
  /** Read-only fresh listing: could this create job still adopt a project (its generated name absent from priorRefs, or its ref)? */
  adoptable?(job:CloudJob,signal:AbortSignal):Promise<boolean>;
}
/** Plain wording for the hub. None names a key, address, query or other technical term. */
export const CLOUD_JOIN_MESSAGES={
  verifying:'고른 저장소가 이 계정의 것인지, 데이터 구조와 보안 설정, 실제 저장과 조회를 확인하고 있습니다.',
  saving:'이 컴퓨터에 연결 설정을 안전하게 저장하고 있습니다.',
  ready:'기존 저장소와 이 컴퓨터를 연결했습니다.',
  resumed:'멈췄던 연결을 이어서 확인부터 다시 합니다.',
  crashed:'앱이 종료돼 연결이 멈췄습니다. 이어가면 확인부터 다시 하며, 저절로 다시 시작하지 않습니다.',
  aborted:'연결이 중단됐습니다. 이어가면 확인부터 다시 합니다.',
  failed:'연결을 마치지 못했습니다. 인터넷 연결과 Supabase 로그인을 확인한 뒤 같은 연결을 이어가세요.',
  consent:'이 컴퓨터를 고른 저장소에 연결하도록 승인하세요.',
  target:'연결할 저장소를 다시 고르세요.',
  unreadable:'고른 저장소를 확인하지 못했습니다. 인터넷 연결과 Supabase 로그인을 확인한 뒤 다시 시도하세요.',
  createUnfinished:'끝나지 않은 새 저장소 만들기가 있습니다. 먼저 이어가거나, 확인한 뒤 정리하세요.',
  busy:'진행 중인 준비가 끝날 때까지 기다리세요.',
  otherProject:'이 컴퓨터는 이미 다른 저장소에 연결돼 있습니다. 기존 연결을 그대로 둡니다.',
  notInAccount:'로그인한 Supabase 계정에서 고른 저장소를 찾지 못했습니다.',
  notActive:'고른 저장소가 쉬고 있거나 준비 중이라 연결하지 않았습니다. Supabase에서 다시 켠 뒤 시도하세요.',
  schema:'고른 저장소의 데이터 구조나 보안 설정이 완전하지 않아 연결하지 않았습니다.',
  protection:'고른 저장소의 실제 연결과 접근 보호를 확인하지 못해 연결하지 않았습니다.',
  accountChanged:'로그인한 Supabase 계정이 바뀌어 멈췄습니다. 이 연결 기록을 정리한 뒤 다시 연결하세요.',
  unsupported:'이 버전에서는 기존 저장소에 연결할 수 없습니다.',
} as const;
export const CLOUD_RESET_MESSAGES={
  none:'정리할 준비 기록이 없습니다.',
  ready:'연결을 마친 기록은 정리하지 않습니다.',
  active:'진행 중인 준비는 정리하지 않습니다. 끝날 때까지 기다리세요.',
  listing:'계정의 저장소 목록을 확인하지 못해 정리하지 않았습니다. 인터넷 연결과 Supabase 로그인을 확인한 뒤 다시 시도하세요.',
  adoptable:'이 준비가 만든 저장소가 계정에 있어 정리하지 않았습니다. 이어가기로 마무리하세요.',
} as const;
export const CLOUD_DISCOVER_MESSAGES={
  failed:'계정의 저장소 목록을 확인하지 못했습니다. 인터넷 연결과 Supabase 로그인을 확인한 뒤 다시 시도하세요.',
  unsupported:'이 버전에서는 기존 저장소를 찾을 수 없습니다.',
} as const;
export const onboardingSchemaHash=(email:string)=>createHash('sha256').update(migrationSqlForAllowedEmails([email])).digest('hex');
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(v);
const CLOUD_REF=/^[a-z0-9]{20}$/;
/** The generated name of a dedicated project. Discovery also uses it to keep paused or unreadable AgentsToZ storage visible. */
export const CLOUD_STORAGE_NAME=/^AgentsToZ-[a-f0-9]{16}$/;
const STAGES:readonly unknown[]=['creating','waiting','schema','verifying','saving','ready'],JOIN_STAGES:readonly unknown[]=['verifying','saving','ready'];
const UNPRINTABLE=/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
/** A join record's project name: 1 to 64 characters, none of them control, format, surrogate, private-use or line separators. */
export const validCloudProjectName=(v:unknown):v is string=>typeof v==='string'&&!UNPRINTABLE.test(v)&&Array.from(v).length>=1&&Array.from(v).length<=64;
/** The listed project name made printable and at most 64 characters; the ref when nothing printable is left. */
export function cloudProjectDisplayName(raw:unknown,fallback:string){
  const name=typeof raw==='string'?Array.from(raw.replace(new RegExp(UNPRINTABLE.source,'gu'),'').trim()).slice(0,64).join('').trim():'';
  return validCloudProjectName(name)?name:fallback;
}
const exact=(v:unknown,keys:readonly string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const ownerAlive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(e:any){return e.code!=='ESRCH';}};
/** Reads made while answering a join or reset request stay inside the local API's ordinary answer window (15 s on the web
 * client, 20 s through the app). A slower read is refused plainly and nothing is written. */
const ADMISSION_READ_MS=12_000;
const CREATE_KEYS=['id','mode','account','organization','name','ref','createRejected','priorRefs','schemaHash','stage','createdAt','active','message','ownerPid'];
const JOIN_KEYS=['id','mode','account','organization','name','ref','stage','createdAt','active','message','ownerPid'];
const RESET_KEYS=['id','jobId','mode','name','ref','stage','createdAt','resetAt'];
const resetsValid=(v:unknown)=>v===undefined||Array.isArray(v)&&v.length<=5&&v.every((t:any)=>exact(t,RESET_KEYS)&&validId(t.id)&&validId(t.jobId)&&(t.mode==='create'?CLOUD_STORAGE_NAME.test(t.name):t.mode==='join'&&validCloudProjectName(t.name))&&(t.ref===null||typeof t.ref==='string'&&CLOUD_REF.test(t.ref))&&STAGES.includes(t.stage)&&t.stage!=='ready'&&Number.isFinite(t.createdAt)&&Number.isFinite(t.resetAt));
/** Public status shape: no owner process or pre-create inventory, and `mode` always present (`'create'` for old records). */
export function cloudJobView(j:CloudSetupJob):CloudJobView{
  if(j.mode==='join'){const {ownerPid:_,...view}=j;return view;}
  const {ownerPid:_,priorRefs:__,mode:___,...view}=j;return {...view,mode:'create'};
}
type CloudRecord={schema:1;revision:number;job:CloudSetupJob|null;resets?:CloudResetTrace[]};
/** One durable setup, bound to one verified account: either a newly created dedicated project, or a join to an existing one.
 * Reads never create projects. An unknown create outcome is reconciled by the exact generated name
 * among refs absent from the pre-create inventory, never repeated. A join only verifies and saves, so its every step may be
 * repeated after a crash, but only when the person continues it. A reset is a person-confirmed exit that deletes nothing remote. */
export class OnboardingCloudHost {
  private file:string;private work:{abort:AbortController;done:Promise<void>}|null=null;private closed=false;private reads=new Set<AbortController>();
  constructor(private directory:string,private effects:CloudEffects){mkdirSync(directory,{recursive:true,mode:0o700});this.file=join(directory,'cloud-setup.json');}
  private read():CloudRecord{
    const raw=readPrivateFileStrict(this.file);
    if(raw===null){if(pathEntryExists(this.file))throw Error('클라우드 준비 기록을 안전하게 읽지 못했습니다.');return {schema:1,revision:0,job:null};}
    if(Buffer.byteLength(raw)>16_384)throw Error('클라우드 준비 기록 한도를 확인하세요.');
    const d=JSON.parse(raw),j=d?.job,joined=j?.mode==='join';
    const createShape=()=>exact(j,CREATE_KEYS)&&(j.mode===undefined||j.mode==='create')&&exact(j.account,['id','revision','email'])&&exact(j.organization,['id','name','plan'])&&typeof j.organization.name==='string'&&j.organization.name.length<=120&&j.organization.plan==='free'&&(j.createRejected===undefined||typeof j.createRejected==='boolean')&&(j.priorRefs===undefined||Array.isArray(j.priorRefs)&&j.priorRefs.length<=256&&j.priorRefs.every((r:unknown)=>typeof r==='string'&&CLOUD_REF.test(r)));
    const joinShape=()=>exact(j,JOIN_KEYS)&&exact(j.account,['id','revision','email'])&&exact(j.organization,['id','name','plan'])&&typeof j.organization.name==='string'&&j.organization.name.length<=120&&(j.organization.plan==='free'||j.organization.plan==='other');
    if(!exact(d,['schema','revision','job','resets'])||j!==null&&!(joined?joinShape():createShape())||!resetsValid(d.resets))throw Error('클라우드 준비 기록 형식이 올바르지 않습니다. 원본을 보존했습니다.');
    if(d.schema!==1||!Number.isSafeInteger(d.revision)||d.revision<0||j&&(!validId(j.id)||!validId(j.account?.id)||typeof j.account?.revision!=='string'||typeof j.account?.email!=='string'||!validId(j.organization?.id)||!Number.isSafeInteger(j.ownerPid)||typeof j.active!=='boolean'||typeof j.message!=='string'||j.message.length>1000||!Number.isFinite(j.createdAt)||(joined
      ?!validCloudProjectName(j.name)||!JOIN_STAGES.includes(j.stage)||typeof j.ref!=='string'||!CLOUD_REF.test(j.ref)
      :!CLOUD_STORAGE_NAME.test(j.name)||!STAGES.includes(j.stage)||j.ref!==null&&!CLOUD_REF.test(j.ref)||!/^[a-f0-9]{64}$/.test(j.schemaHash))))throw Error('클라우드 준비 기록이 올바르지 않습니다. 원본을 보존했습니다.');
    return d;
  }
  private save(d:CloudRecord){d.revision++;writePrivateFileAtomically(this.directory,this.file,JSON.stringify(d));}
  private connected(j:CloudSetupJob){return j.stage==='ready'&&(this.effects.connected?.(j)??this.effects.configured());}
  /** A saved connection to another project, or a saved address/key this computer cannot attribute to `ref`: keep it. */
  private otherStorage(ref:string){if(!this.effects.configured())return false;const saved=this.effects.configuredRef?.();return saved!==undefined&&saved!==ref;}
  status():CloudView{
    const d=this.read();if(d.job?.active&&!this.work&&!ownerAlive(d.job.ownerPid))d.job={...d.job,active:false,message:d.job.mode==='join'?CLOUD_JOIN_MESSAGES.crashed:'앱이 종료됐습니다. 같은 준비 결과를 확인한 뒤 이어가세요. 자동으로 다시 생성하지 않습니다.'};
    const configured=this.effects.configured();return {revision:d.revision,configured,connected:!!d.job&&d.job.stage==='ready'&&(this.effects.connected?.(d.job)??configured),job:d.job?cloudJobView(d.job):null};
  }
  async handle(value:unknown):Promise<CloudView|{organizations:CloudOrganization[];account:CloudAccount}|CloudDiscovery>{
    const r=value as Record<string,unknown>,fields:Record<string,string[]>={'cloud-status':[],'cloud-options':['accountId'],'cloud-discover':['accountId'],'cloud-start':['accountId','organizationId','requestId','expectedRevision','consent'],'cloud-continue':['requestId','expectedRevision'],'cloud-join':['accountId','ref','requestId','expectedRevision','consent'],'cloud-reset':['requestId','expectedRevision']};
    if(!r||typeof r!=='object'||Array.isArray(r)||typeof r.operation!=='string'||!Object.hasOwn(fields,r.operation)||Object.keys(r).some(k=>k!=='operation'&&!fields[r.operation as string]!.includes(k)))throw Error('클라우드 준비 요청을 확인하세요.');
    if(r.operation==='cloud-status')return this.status();
    if(r.operation==='cloud-options'){
      if(!validId(r.accountId))throw Error('인증한 Supabase 계정을 선택하세요.');const account=await this.effects.account(r.accountId);return {account,organizations:await this.effects.organizations(account)};
    }
    if(r.operation==='cloud-discover')return this.discover(r.accountId);
    if(this.closed||!validId(r.requestId)||!Number.isSafeInteger(r.expectedRevision))throw Error('같은 준비 기록을 다시 확인하세요.');
    if(r.operation==='cloud-join'){if(!validId(r.accountId)||typeof r.ref!=='string'||!CLOUD_REF.test(r.ref))throw Error(CLOUD_JOIN_MESSAGES.target);if(r.consent!==true)throw Error(CLOUD_JOIN_MESSAGES.consent);}
    await withOwnedPortalFileLock(this.file+'.lock',async()=>{
      const d=this.read();
      if(r.operation==='cloud-start'&&d.job&&d.job.id===r.requestId){if(d.job.account.id!==r.accountId||d.job.organization.id!==r.organizationId||r.consent!==true)throw Error('같은 준비 번호의 대상이 달라졌습니다.');return;}
      if(r.operation==='cloud-join'&&d.job&&d.job.id===r.requestId){if(d.job.mode!=='join'||d.job.account.id!==r.accountId||d.job.ref!==r.ref)throw Error('같은 준비 번호의 대상이 달라졌습니다.');return;}
      // The same project already saved and connected: nothing to verify or write.
      if(r.operation==='cloud-join'&&d.job&&d.job.ref===r.ref&&this.connected(d.job))return;
      if(r.operation==='cloud-reset'&&d.resets?.some(t=>t.id===r.requestId))return;
      if(d.revision!==r.expectedRevision||this.work)throw Error('현재 준비 결과를 먼저 확인하세요.');
      if(r.operation==='cloud-reset'){await this.reset(d,r.requestId as string);return;}
      if(r.operation==='cloud-start'){
        if(d.job||this.effects.configured())throw Error('기존 저장소 또는 준비 기록을 유지합니다. 추가 기기는 기존 저장소에 연결하세요.');
        if(!validId(r.accountId)||!validId(r.organizationId)||r.consent!==true)throw Error('본인 계정의 무료 조직에 전용 저장소 생성을 승인하세요.');
        const account=await this.effects.account(r.accountId),organizations=await this.effects.organizations(account),organization=organizations.find(o=>o.id===r.organizationId);
        if(!organization||organization.plan!=='free')throw Error('무료 요금제를 확인한 조직을 선택하세요. 유료 전환은 자동으로 하지 않습니다.');
        // Until the dispatch barrier is saved, the job may safely issue its first create after a crash.
        d.job={id:r.requestId as string,account,organization,name:'AgentsToZ-'+randomBytes(8).toString('hex'),ref:null,createRejected:true,schemaHash:onboardingSchemaHash(account.email),stage:'creating',createdAt:Date.now(),active:true,message:'전용 저장소를 만들고 있습니다.',ownerPid:process.pid};
      }else if(r.operation==='cloud-join')await this.admitJoin(d,r.requestId as string,r.accountId as string,r.ref as string);
      else{
        if(!d.job||d.job.id!==r.requestId)throw Error('원래 준비 번호를 확인하세요.');
        if(d.job.stage==='ready')return;
        if(d.job.active&&ownerAlive(d.job.ownerPid))throw Error('실행 중인 원래 준비가 끝날 때까지 같은 결과를 확인하세요.');
        d.job.active=true;d.job.ownerPid=process.pid;d.job.message=d.job.mode==='join'?CLOUD_JOIN_MESSAGES.resumed:'이전 준비 결과를 확인하고 이어갑니다.';
      }
      this.save(d);const abort=new AbortController(),joining=d.job?.mode==='join';this.work={abort,done:Promise.resolve()};
      this.work.done=(joining?this.runJoin(d,abort.signal):this.run(d,r.operation==='cloud-start',abort.signal)).catch(()=>{});
    },{label:'Helpdesk cloud setup admission'});
    return this.status();
  }
  /** Read-only and lock-free: the record is neither read nor written. Bounded by the effect (about 45 seconds). */
  private async discover(accountId:unknown):Promise<CloudDiscovery>{
    if(!validId(accountId))throw Error('인증한 Supabase 계정을 선택하세요.');
    if(this.closed)throw Error('같은 준비 기록을 다시 확인하세요.');
    if(!this.effects.discover)throw Error(CLOUD_DISCOVER_MESSAGES.unsupported);
    const account=await this.effects.account(accountId),abort=new AbortController();this.reads.add(abort);
    try{const {candidates,unchecked}=await this.effects.discover(account,abort.signal);return {account,candidates,unchecked};}
    catch{throw Error(CLOUD_DISCOVER_MESSAGES.failed);}
    finally{this.reads.delete(abort);}
  }
  /** Runs under the admission lock with expectedRevision already matched. Refusals here leave the record untouched. */
  private async admitJoin(d:CloudRecord,id:string,accountId:string,ref:string){
    const m=CLOUD_JOIN_MESSAGES;
    if(d.job){
      if(d.job.mode!=='join'&&d.job.stage!=='ready')throw Error(m.createUnfinished);
      if(d.job.active&&ownerAlive(d.job.ownerPid))throw Error(m.busy);
      // The saved address is the current truth about this computer's project. Only without it does a finished record for another
      // project stand in for it (the person may since have pointed this computer elsewhere in settings).
      if(d.job.stage==='ready'&&d.job.ref!==ref&&!this.effects.configuredRef)throw Error(m.otherProject);
    }
    if(this.otherStorage(ref))throw Error(m.otherProject);
    if(!this.effects.joinTarget||!this.effects.joinVerify)throw Error(m.unsupported);
    const account=await this.effects.account(accountId);let target:CloudJoinTarget|null;
    try{target=await this.effects.joinTarget(account,ref,AbortSignal.timeout(ADMISSION_READ_MS));}catch{throw Error(m.unreadable);}
    if(!target)throw Error(m.notInAccount);
    if(!target.active)throw Error(m.notActive);
    const o=target.organization;
    if(target.ref!==ref||!validCloudProjectName(target.name)||!validId(o?.id)||typeof o.name!=='string'||o.name.length>120||o.plan!=='free'&&o.plan!=='other')throw Error(m.unreadable);
    // An unfinished join (inactive, not ready) is replaced: joins never create anything, so there is nothing to reconcile.
    d.job={id,mode:'join',account,organization:{id:o.id,name:o.name,plan:o.plan},name:target.name,ref,stage:'verifying',createdAt:Date.now(),active:true,message:m.verifying,ownerPid:process.pid};
  }
  /** Person-confirmed exit from a stuck job (E7). Deletes and changes nothing in Supabase; a create job additionally needs a fresh
   * read-only listing without anything the same setup could still adopt, so a lost create can never be orphaned silently. */
  private async reset(d:CloudRecord,id:string){
    const j=d.job,m=CLOUD_RESET_MESSAGES;
    if(!j)throw Error(m.none);
    if(j.stage==='ready')throw Error(m.ready);
    if(j.active&&ownerAlive(j.ownerPid))throw Error(m.active);
    if(j.mode!=='join'){
      if(!this.effects.adoptable)throw Error(m.listing);
      let adoptable:boolean;try{adoptable=await this.effects.adoptable(j,AbortSignal.timeout(ADMISSION_READ_MS));}catch{throw Error(m.listing);}
      if(adoptable)throw Error(m.adoptable);
    }
    const trace:CloudResetTrace={id,jobId:j.id,mode:j.mode==='join'?'join':'create',name:j.name,ref:j.ref,stage:j.stage,createdAt:j.createdAt,resetAt:Date.now()};
    d.resets=[...(d.resets??[]),trace].slice(-5);d.job=null;this.save(d);
  }
  private async run(d:CloudRecord,create:boolean,signal:AbortSignal){
    await new Promise<void>(resolve=>setTimeout(resolve,0));const j=d.job as CloudJob;const timer=setTimeout(()=>this.work?.abort.abort(),15*60_000);
    const update=(stage:CloudStage,message:string)=>{j.stage=stage;j.message=message;this.save(d);};
    const binding=async()=>{if(signal.aborted)throw Error();const now=await this.effects.account(j.account.id);if(now.revision!==j.account.revision||now.email!==j.account.email||j.schemaHash!==onboardingSchemaHash(now.email))throw Error('계정 또는 앱의 준비 규격이 바뀌었습니다. 원래 결과를 확인하세요.');};
    try{
      await binding();
      if(!j.ref){
        if(create||j.createRejected){
          if(this.effects.configured())throw Error('기존 저장소 설정을 보존했습니다.');
          // The inventory is durable before the request leaves. If it cannot be read, nothing was sent,
          // so the same setup may still create once.
          try{j.priorRefs=await this.effects.projectRefs(j,signal);}catch(e){j.createRejected=true;throw e;}
          await binding();
          if(this.effects.configured())throw Error('기존 저장소 설정을 보존했습니다.');
          j.createRejected=false;this.save(d);try{j.ref=await this.effects.create(j,randomBytes(32).toString('base64url'),signal);}catch(e){if(e instanceof CloudCreateRejected)j.createRejected=true;throw e;}
        }
        else j.ref=await this.effects.find(j,signal);
        if(!j.ref||!/^[a-z0-9]{20}$/.test(j.ref))throw Error('생성 결과를 확정하지 못했습니다. 같은 결과만 확인하며 저장소를 다시 만들지 않습니다.');
        update('waiting','클라우드 데이터베이스가 준비되는 동안 기다리고 있습니다.');
      }
      await binding();await this.effects.wait(j,signal);
      if(['waiting','schema','creating'].includes(j.stage)){
        update('schema','아젠투지의 데이터 구조와 접근 권한을 준비하고 있습니다.');
        await binding();if(!await this.effects.schemaPresent(j,signal))await this.effects.schema(j,migrationSqlForAllowedEmails([j.account.email]),signal);
      }
      update('verifying','테이블·보안 정책과 실제 저장·조회를 검사하고 있습니다.');await binding();await this.effects.verify(j,signal);
      update('saving','이 Mac에 연결 설정을 안전하게 저장하고 있습니다.');await binding();await this.effects.save(j,signal);
      update('ready','전용 저장소와 이 Mac의 연결을 확인했습니다.');
    }catch(error){j.message=signal.aborted?'준비가 중단됐습니다. 같은 결과를 확인한 뒤 이어가세요.':error instanceof CloudCreateRejected?'클라우드가 생성 요청을 거절했습니다. 무료 프로젝트 한도·조직·계정 권한을 확인한 뒤 같은 준비 이어가기를 누르세요.':error instanceof Error&&error.message.startsWith('생성 결과')?error.message:'준비를 마치지 못했습니다. 계정 권한·네트워크·무료 프로젝트 한도를 확인한 뒤 같은 결과에서 이어가세요. 저장소를 다시 만들지 않습니다.';}
    finally{clearTimeout(timer);j.active=false;this.save(d);this.work=null;}
  }
  /** Order: account binding, project in this account and running, tables with row security, owned probe, key checks, save. */
  private async runJoin(d:CloudRecord,signal:AbortSignal){
    await new Promise<void>(resolve=>setTimeout(resolve,0));const j=d.job as CloudJoinJob,m=CLOUD_JOIN_MESSAGES;const timer=setTimeout(()=>this.work?.abort.abort(),5*60_000);
    const update=(stage:CloudJoinJob['stage'],message:string)=>{j.stage=stage;j.message=message;this.save(d);};
    const binding=async()=>{
      if(signal.aborted)throw Error();let now:CloudAccount;
      try{now=await this.effects.account(j.account.id);}catch{throw new CloudJoinRefused(m.accountChanged);}
      if(now.revision!==j.account.revision||now.email!==j.account.email)throw new CloudJoinRefused(m.accountChanged);
      if(this.otherStorage(j.ref))throw new CloudJoinRefused(m.otherProject);
    };
    try{
      update('verifying',m.verifying);await binding();
      if(!this.effects.joinTarget||!this.effects.joinVerify)throw new CloudJoinRefused(m.unsupported);
      const target=await this.effects.joinTarget(j.account,j.ref,signal);
      if(!target||target.ref!==j.ref||target.organization.id!==j.organization.id)throw new CloudJoinRefused(m.notInAccount);
      if(!target.active)throw new CloudJoinRefused(m.notActive);
      await binding();await this.effects.joinVerify(j,signal);
      update('saving',m.saving);await binding();await this.effects.save(j,signal);
      update('ready',m.ready);
    }catch(error){j.message=signal.aborted?m.aborted:error instanceof CloudJoinRefused?error.message:error instanceof Error&&error.message.startsWith('기존')?m.otherProject:m.failed;}
    finally{clearTimeout(timer);j.active=false;this.save(d);this.work=null;}
  }
  async shutdown(){this.closed=true;for(const read of this.reads)read.abort();this.work?.abort.abort();await this.work?.done;}
}
