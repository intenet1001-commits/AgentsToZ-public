import {PlatformCliHost} from './platformCliHost';
import {platformCliManagedId} from './platformCliProtocol';
import {PORTMGR_TABLES} from './schemaSql';
import {selectServiceRoleKey} from './supabaseServiceKeyCli';
import {isPublicSupabaseClientKey} from './onboardingHandoff';
import type {CloudAccount,CloudCandidate,CloudUncheckedProject,CloudEffects,CloudJob,CloudSetupJob} from './onboardingCloudHost';
import {CLOUD_JOIN_MESSAGES,CLOUD_STORAGE_NAME,CloudCreateRejected,CloudJoinRefused,cloudProjectDisplayName} from './onboardingCloudHost';
import {supabaseApiKeyHeaders} from './supabaseApiKeyHeaders';

export const CLOUD_SCHEMA_RECEIPT='agentstoz_onboarding.installation';
export function cloudWriteReadProbeSql(id:string){
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(id))throw Error('준비 기록을 확인하세요.');
  return `begin; insert into public.portmgr_ports(id,name) values ('onboarding-${id}','onboarding connection check'); do $probe$ begin if not exists(select 1 from public.portmgr_ports where id='onboarding-${id}') then raise exception 'ONBOARDING_WRITE_READ_FAILED'; end if; end $probe$; delete from public.portmgr_ports where id='onboarding-${id}'; commit;`;
}
export function cloudSchemaTransaction(job:CloudJob,sql:string){
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(job.id)||!/^[a-f0-9]{64}$/.test(job.schemaHash))throw Error('준비 기록을 확인하세요.');
  return `begin;
select pg_advisory_xact_lock(8726102201);
do $guard$ begin if exists(select 1 from pg_tables where schemaname='public') then raise exception 'NONEMPTY_ONBOARDING_TARGET'; end if; end $guard$;
${sql}
create schema agentstoz_onboarding;
revoke all on schema agentstoz_onboarding from public, anon, authenticated;
create table ${CLOUD_SCHEMA_RECEIPT}(request_id text primary key, schema_hash text not null);
alter table ${CLOUD_SCHEMA_RECEIPT} enable row level security;
revoke all on ${CLOUD_SCHEMA_RECEIPT} from public, anon, authenticated;
insert into ${CLOUD_SCHEMA_RECEIPT} values ('${job.id}','${job.schemaHash}');
notify pgrst, 'reload schema';
commit;`;
}
/** The verify check: every canonical table exists in `public` with row security on. Discovery and join reuse it verbatim. */
export function cloudSecuredTablesSql(){
  const names=PORTMGR_TABLES.map(name=>"'"+name+"'").join(',');
  return `select count(*)::int as count, bool_and(c.relrowsecurity) as secured from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relname in (${names})`;
}
/** Read-only detection: the two marker tables, the verify check, and whether devices carry a push timestamp to read. */
export function cloudDiscoverySql(){
  return `select to_regclass('public.portmgr_ports') is not null as ports, to_regclass('public.portmgr_devices') is not null as devices, s.count, s.secured, exists(select 1 from pg_attribute a where a.attrelid=to_regclass('public.portmgr_devices') and a.attname='last_push_at' and a.attnum>0 and not a.attisdropped and a.atttypid in ('timestamptz'::regtype,'timestamp'::regtype)) as activity from (${cloudSecuredTablesSql()}) s`;
}
/** Read-only counts, sent only when `portmgr_devices` exists. The timestamp column is named only when detection found it. */
export function cloudDeviceActivitySql(activity:boolean){
  return `select count(*)::int as device_count, ${activity?'extract(epoch from max(last_push_at))::float8':'null::float8'} as last_activity from public.portmgr_devices`;
}
export interface CloudDiscoveryLimits {deadlineMs:number;projectMs:number;projects:number;concurrency:number}
/** About 45 seconds overall, 15 per project, at most 20 running projects inspected, 4 at a time. */
export const CLOUD_DISCOVERY_LIMITS:CloudDiscoveryLimits={deadlineMs:45_000,projectMs:15_000,projects:20,concurrency:4};
interface ListedProject {ref:string;rawName:string;name:string;organization:string|null;status:string;region:string|null;createdAt:string|null}
const isoTime=(v:unknown)=>{if(typeof v!=='string'||v.length>64)return null;const t=Date.parse(v);return Number.isFinite(t)?new Date(t).toISOString():null;};
const epochTime=(v:unknown)=>{const seconds=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN,ms=seconds*1000;return Number.isFinite(ms)&&Math.abs(ms)<=8.64e15?new Date(ms).toISOString():null;};
const descending=(x:number,y:number)=>x===y?0:x>y?-1:1;
const timeValue=(v:string|null)=>v===null?Number.NEGATIVE_INFINITY:Date.parse(v);
/** Joinable first, then more devices, then more recent activity; creation time and ref only make the order stable. */
export function rankCloudCandidates(x:CloudCandidate,y:CloudCandidate){
  return descending(Number(x.joinable),Number(y.joinable))||descending(x.deviceCount??-1,y.deviceCount??-1)||descending(timeValue(x.lastActivityAt),timeValue(y.lastActivityAt))||descending(timeValue(x.createdAt),timeValue(y.createdAt))||(x.ref<y.ref?-1:x.ref>y.ref?1:0);
}
async function pool<T,R>(items:T[],limit:number,work:(item:T)=>Promise<R>){
  const results:R[]=[];let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const index=next++;results[index]=await work(items[index]!);}}));
  return results;
}
export function createOnboardingCloudEffects(host:PlatformCliHost,configuration:{configured():boolean;configuredUrl?():string|null;connected(job:CloudSetupJob):boolean;save(value:{ref:string;publicKey:string;serviceKey:string;email:string},job:CloudSetupJob,signal:AbortSignal):Promise<void>},fetcher:typeof fetch=fetch,limits:Partial<CloudDiscoveryLimits>={}):CloudEffects{
  const bounds={...CLOUD_DISCOVERY_LIMITS,...limits};
  const account=async(id:string):Promise<CloudAccount>=>{
    if(!platformCliManagedId(id))throw Error('본인 계정 인증을 먼저 완료하세요.');const a=host.store.account(id);
    if(a.provider!=='supabase'||a.state!=='ready'||!a.verifiedEmail)throw Error('본인 계정 인증을 먼저 완료하세요.');
    return {id:a.id,revision:a.revision,email:a.verifiedEmail};
  };
  const api=async(a:CloudAccount,path:string,signal?:AbortSignal,body?:unknown):Promise<any>=>{
    const now=host.store.account(a.id);if(now.provider!=='supabase'||now.state!=='ready'||now.revision!==a.revision||now.verifiedEmail!==a.email)throw Error('인증한 계정이 바뀌었습니다.');
    if(!/^\/(?:organizations(?:\/[a-zA-Z0-9_-]+)?|projects(?:\/[a-z0-9]{20}(?:\/(?:database\/query|api-keys(?:\?reveal=true)?))?)?)$/.test(path))throw Error('지원하지 않는 준비 요청입니다.');
    const token=await host.store.credential(now);
    const response=await fetcher('https://api.supabase.com/v1'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60_000)]):AbortSignal.timeout(20_000)});
    if(!response.ok)throw Error('SUPABASE_SETUP_HTTP_'+response.status);
    const text=await response.text();if(Buffer.byteLength(text)>2_000_000)throw Error('준비 응답 한도를 초과했습니다.');return JSON.parse(text);
  };
  const query=(a:CloudAccount,ref:string|null,sql:string,signal:AbortSignal,readOnly=true)=>api(a,`/projects/${ref}/database/query`,signal,{query:sql,read_only:readOnly});
  const receipt=async(j:CloudJob,signal:AbortSignal)=>{
    const exists=await query(j.account,j.ref,`select to_regclass('${CLOUD_SCHEMA_RECEIPT}') is not null as present`,signal);
    if(!Array.isArray(exists)||exists[0]?.present!==true)return false;
    const rows=await query(j.account,j.ref,`select request_id, schema_hash from ${CLOUD_SCHEMA_RECEIPT}`,signal);
    if(!Array.isArray(rows)||rows.length!==1||rows[0]?.request_id!==j.id||rows[0]?.schema_hash!==j.schemaHash)throw Error('다른 준비 기록의 데이터베이스를 변경하지 않습니다.');return true;
  };
  const keys=async(a:CloudAccount,ref:string|null,signal:AbortSignal)=>{
    const rows=await api(a,`/projects/${ref}/api-keys?reveal=true`,signal);const serviceKey=selectServiceRoleKey(rows);
    const publicKey=Array.isArray(rows)?(rows.find(r=>r.type==='publishable'&&typeof r.api_key==='string'&&r.api_key.startsWith('sb_publishable_')&&isPublicSupabaseClientKey(r.api_key))??rows.find(r=>r.name==='anon'&&isPublicSupabaseClientKey(r.api_key)))?.api_key:null;
    if(!serviceKey||!publicKey)throw Error('프로젝트 연결 키를 확인하지 못했습니다.');return {serviceKey,publicKey};
  };
  const securedTables=async(a:CloudAccount,ref:string|null,signal:AbortSignal)=>{
    const rows=await query(a,ref,cloudSecuredTablesSql(),signal);
    return Array.isArray(rows)&&rows[0]?.count===PORTMGR_TABLES.length&&rows[0]?.secured===true;
  };
  /** The administrator key reads and the public key is refused. Bodies are released only after a pass, as before. */
  const keysWork=async(a:CloudAccount,ref:string|null,signal:AbortSignal)=>{
    const {serviceKey,publicKey}=await keys(a,ref,signal),url=`https://${ref}.supabase.co/rest/v1/portmgr_ports?select=id&limit=1`;
    const fetchKey=(key:string)=>fetcher(url,{headers:supabaseApiKeyHeaders(key),redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(20_000)])});
    const [admin,anon]=await Promise.all([fetchKey(serviceKey),fetchKey(publicKey)]);
    if(!admin.ok||![401,403].includes(anon.status))return false;
    await Promise.all([admin.body?.cancel(),anon.body?.cancel()]);return true;
  };
  /** GET /projects. `strict` refuses a row without a valid ref (a reset must see the whole account); otherwise it is skipped. */
  const listProjects=async(a:CloudAccount,signal:AbortSignal,strict:boolean):Promise<ListedProject[]>=>{
    const rows=await api(a,'/projects',signal);if(!Array.isArray(rows)||rows.length>256)throw Error('기존 저장소 목록을 확인하세요.');
    return rows.flatMap((r:any):ListedProject[]=>{
      const ref=r?.ref??r?.id;if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref)){if(strict)throw Error('기존 저장소 목록을 확인하세요.');return [];}
      const organization=r.organization_slug??r.organization_id,rawName=typeof r.name==='string'?r.name:'';
      return [{ref,rawName,name:cloudProjectDisplayName(rawName,ref),organization:typeof organization==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(organization)?organization:null,status:typeof r.status==='string'?r.status:'',region:typeof r.region==='string'&&/^[a-z0-9-]{1,40}$/.test(r.region)?r.region:null,createdAt:isoTime(r.created_at)}];
    });
  };
  const configuredUrl=configuration.configuredUrl;
  return {
    configured:configuration.configured,connected:j=>{try{const a=host.store.account(j.account.id);return a.state==='ready'&&a.revision===j.account.revision&&a.verifiedEmail===j.account.email&&configuration.connected(j);}catch{return false;}},account,
    ...(configuredUrl?{configuredRef:()=>{const url=configuredUrl();return url?/^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url)?.[1]??'':null;}}:{}),
    organizations:async a=>{
      const rows=await api(a,'/organizations');if(!Array.isArray(rows)||rows.length>64)throw Error('조직 목록을 확인하세요.');
      return Promise.all(rows.map(async row=>{const id=row.slug??row.id;if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(id))throw Error('조직 식별자를 확인하세요.');const info=await api(a,'/organizations/'+id);return {id,name:typeof info.name==='string'?info.name.slice(0,120):id,plan:info.plan==='free'?'free':'other'};}));
    },
    create:async(j,password,signal)=>{
      const org=await api(j.account,'/organizations/'+j.organization.id,signal);if(org.plan!=='free'||configuration.configured())throw new CloudCreateRejected('무료 조직과 현재 저장소를 다시 확인하세요.');
      // New free storage lives in Seoul (decision D15, 2026-12-18); nothing else about the create request changed.
      let row:any;try{row=await api(j.account,'/projects',signal,{name:j.name,organization_slug:j.organization.id,db_pass:password,region:'ap-northeast-2'});}catch(e){if(e instanceof Error&&/^SUPABASE_SETUP_HTTP_(400|401|403|404|422|429)$/.test(e.message))throw new CloudCreateRejected('클라우드가 생성 요청을 거절했습니다.');throw e;}
      const ref=row.ref??row.id;if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref)||row.name!==j.name||(row.organization_slug??row.organization_id)!==j.organization.id)throw Error('생성 결과를 확인하지 못했습니다.');return ref;
    },
    projectRefs:async(j,signal)=>{
      const rows=await api(j.account,'/projects',signal);if(!Array.isArray(rows)||rows.length>256)throw Error('기존 저장소 목록을 확인하세요.');
      return rows.map(r=>{const ref=r?.ref??r?.id;if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref))throw Error('기존 저장소 목록을 확인하세요.');return ref;});
    },
    find:async(j,signal)=>{
      // created_at is not evidence: a create can return a pre-provisioned project made long before the request.
      // Ours is the one ref with the exact generated name that the pre-create inventory did not list.
      // Without that inventory a project that existed before cannot be ruled out, so nothing is adopted.
      if(!Array.isArray(j.priorRefs))return null;const prior=new Set(j.priorRefs);
      const rows=await api(j.account,'/projects',signal);if(!Array.isArray(rows)||rows.length>256)throw Error('생성 결과를 확인하세요.');
      const matches=rows.filter(r=>r.name===j.name&&(r.organization_slug??r.organization_id)===j.organization.id&&!prior.has(r.ref??r.id));
      if(matches.length!==1)return null;const ref=matches[0].ref??matches[0].id;return typeof ref==='string'&&/^[a-z0-9]{20}$/.test(ref)?ref:null;
    },
    wait:async(j,signal)=>{
      for(let i=0;i<80;i++){
        const row=await api(j.account,'/projects/'+j.ref,signal);
        if((row.ref??row.id)!==j.ref||row.name!==j.name||(row.organization_slug??row.organization_id)!==j.organization.id)throw Error('원래 전용 저장소를 확인하세요.');
        if(row.status==='ACTIVE_HEALTHY')return;
        await new Promise<void>((resolve,reject)=>{if(signal.aborted)return reject(Error('중단'));const abort=()=>{clearTimeout(timer);reject(Error('중단'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},5000);signal.addEventListener('abort',abort,{once:true});});
      }throw Error('데이터베이스 준비가 지연되고 있습니다.');
    },
    schemaPresent:receipt,
    schema:async(j,sql,signal)=>{if(configuration.configured())throw Error('기존 저장소 설정을 보존합니다.');await query(j.account,j.ref,cloudSchemaTransaction(j,sql),signal,false);},
    verify:async(j,signal)=>{
      if(!await receipt(j,signal))throw Error('데이터 구조 준비를 확인하지 못했습니다.');
      if(!await securedTables(j.account,j.ref,signal))throw Error('데이터 구조와 보안 정책을 확인하세요.');
      // The transaction writes and reads an owned probe, then removes it before commit.
      await query(j.account,j.ref,cloudWriteReadProbeSql(j.id),signal,false);
      if(!await keysWork(j.account,j.ref,signal))throw Error('실제 연결 또는 익명 접근 차단을 확인하지 못했습니다.');
    },
    save:async(j,signal)=>{const {serviceKey,publicKey}=await keys(j.account,j.ref,signal);signal.throwIfAborted();const current=await account(j.account.id);if(current.revision!==j.account.revision)throw Error('인증한 계정이 바뀌었습니다.');await configuration.save({ref:j.ref!,serviceKey,publicKey,email:j.account.email},j,signal);},
    discover:async(a,signal)=>{
      // Read-only end to end: one GET listing, then read-only queries; never a create, restore, key reveal or project change.
      const deadline=AbortSignal.any([signal,AbortSignal.timeout(bounds.deadlineMs)]);
      const projects=await listProjects(a,deadline,false),named=(p:ListedProject)=>CLOUD_STORAGE_NAME.test(p.rawName);
      const base=(p:ListedProject,status:CloudCandidate['status'])=>({ref:p.ref,name:p.name,region:p.region,status,createdAt:p.createdAt});
      // A project without the generated name stays out of the candidates when it cannot be read, but is reported by name: a storage
      // made by hand before automatic setup looks exactly like this, and 「없음」 would lead to a second, empty storage.
      const unchecked:CloudUncheckedProject[]=projects.filter(p=>p.status!=='ACTIVE_HEALTHY'&&p.status!=='REMOVED'&&!named(p)).map(p=>({name:p.name,paused:true}));
      const unreadable=(p:ListedProject):CloudCandidate|null=>{
        if(named(p))return {...base(p,'active'),deviceCount:null,lastActivityAt:null,joinable:false,reason:'unreadable'};
        unchecked.push({name:p.name,paused:false});return null;
      };
      const paused=projects.filter(p=>p.status!=='ACTIVE_HEALTHY'&&p.status!=='REMOVED'&&named(p)).map((p):CloudCandidate=>({...base(p,['INACTIVE','PAUSING','GOING_DOWN'].includes(p.status)?'paused':'other'),deviceCount:null,lastActivityAt:null,joinable:false,reason:'paused'}));
      // Generated names first, so a capped scan still reaches the projects most likely to be AgentsToZ storage.
      const running=projects.filter(p=>p.status==='ACTIVE_HEALTHY'),ordered=[...running.filter(named),...running.filter(p=>!named(p))];
      const inspect=async(p:ListedProject):Promise<CloudCandidate|null>=>{
        if(deadline.aborted)return unreadable(p);
        const projectSignal=AbortSignal.any([deadline,AbortSignal.timeout(bounds.projectMs)]);
        try{
          const detected=await query(a,p.ref,cloudDiscoverySql(),projectSignal),found=Array.isArray(detected)?detected[0]:null;
          if(!found||typeof found.ports!=='boolean'||typeof found.devices!=='boolean')return unreadable(p);
          if(!found.ports&&!found.devices)return null;
          let deviceCount:number|null=null,lastActivityAt:string|null=null;
          if(found.devices){
            const counted=await query(a,p.ref,cloudDeviceActivitySql(found.activity===true),projectSignal),row=Array.isArray(counted)?counted[0]:null;
            if(!row||!Number.isSafeInteger(row.device_count)||row.device_count<0)return unreadable(p);
            deviceCount=row.device_count;lastActivityAt=found.activity===true?epochTime(row.last_activity):null;
          }
          const complete=found.count===PORTMGR_TABLES.length&&found.secured===true;
          return {...base(p,'active'),deviceCount,lastActivityAt,joinable:complete,...(complete?{}:{reason:'schema-incomplete' as const})};
        }catch{return unreadable(p);}
      };
      const inspected=await pool(ordered.slice(0,bounds.projects),bounds.concurrency,inspect);
      const candidates=[...paused,...inspected,...ordered.slice(bounds.projects).map(unreadable)].filter((c):c is CloudCandidate=>c!==null).sort(rankCloudCandidates);
      return {candidates,unchecked:unchecked.sort((x,y)=>x.name.localeCompare(y.name))};
    },
    joinTarget:async(a,ref,signal)=>{
      // Listed by this account = belongs to it. The organization is read only to record its name and plan.
      const project=(await listProjects(a,signal,false)).find(p=>p.ref===ref);if(!project)return null;
      if(!project.organization)throw Error('조직 식별자를 확인하세요.');
      const info=await api(a,'/organizations/'+project.organization,signal);
      return {ref,name:project.name,active:project.status==='ACTIVE_HEALTHY',organization:{id:project.organization,name:cloudProjectDisplayName(info?.name,project.organization),plan:info?.plan==='free'?'free':'other'}};
    },
    joinVerify:async(j,signal)=>{
      // No installation receipt: that belongs to whichever setup created the project. Only the canonical tables and row security.
      if(!await securedTables(j.account,j.ref,signal))throw new CloudJoinRefused(CLOUD_JOIN_MESSAGES.schema);
      // The same owned probe as a new setup, under this join's request id: written, read back and removed in one transaction.
      await query(j.account,j.ref,cloudWriteReadProbeSql(j.id),signal,false);
      if(!await keysWork(j.account,j.ref,signal))throw new CloudJoinRefused(CLOUD_JOIN_MESSAGES.protection);
    },
    adoptable:async(j,signal)=>{
      // The job's own account id with its current sign-in, as long as it is the same verified person.
      const current=await account(j.account.id);if(current.email!==j.account.email)throw Error('준비를 시작한 계정을 확인하세요.');
      const prior=new Set(j.priorRefs??[]);
      return (await listProjects(current,signal,true)).some(p=>p.ref===j.ref||p.rawName===j.name&&!prior.has(p.ref));
    },
  };
}
