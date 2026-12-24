import {afterEach,expect,test} from 'bun:test';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PGlite} from '@electric-sql/pglite';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';
import {pg_trgm} from '@electric-sql/pglite/contrib/pg_trgm';
import {OnboardingCloudHost,CloudJoinRefused,CLOUD_DISCOVER_MESSAGES,CLOUD_JOIN_MESSAGES,CLOUD_RESET_MESSAGES,onboardingSchemaHash,type CloudDiscovery,type CloudEffects,type CloudJob,type CloudJoinJob,type CloudJoinTarget,type CloudSetupJob,type CloudView} from '../src/onboardingCloudHost';
import {createOnboardingCloudEffects,cloudDeviceActivitySql,cloudDiscoverySql,cloudSecuredTablesSql,type CloudDiscoveryLimits} from '../src/onboardingCloudEffects';
import {PlatformCliStore} from '../src/platformCliStore';
import {PlatformCliHost} from '../src/platformCliHost';
import {migrationSqlForAllowedEmails,PORTMGR_TABLES} from '../src/schemaSql';

const roots:string[]=[],hosts:OnboardingCloudHost[]=[];
afterEach(async()=>{for(const h of hosts.splice(0))await h.shutdown();for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
const R=(c:string)=>c.repeat(20),JOIN_REF=R('c'),OTHER_REF=R('b');
async function settle(h:OnboardingCloudHost){for(let n=0;n<400;n++){const v=h.status();if(!v.job?.active)return v;await Bun.sleep(2);}throw Error('setup did not settle');}

/** Host with fake effects: every effect call is recorded, and the on-disk stage/message is captured at verify and save time. */
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'atz-cloud-join-'));roots.push(root);const file=join(root,'cloud-setup.json');
  const calls:string[]=[],stages:[string,string][]=[],account={id:'pcli_'+crypto.randomUUID(),revision:'account-1',email:'owner@example.test'},org={id:'organization-free',name:'본인 조직',plan:'free'};
  const target:CloudJoinTarget={ref:JOIN_REF,name:'회사 저장소',organization:{id:'organization-team',name:'팀 조직',plan:'other'},active:true};
  const state={configured:false,savedRef:null as string|null,adoptable:false};
  const observe=()=>{const job=JSON.parse(readFileSync(file,'utf8')).job;stages.push([job.stage,job.message]);};
  const effects:CloudEffects={
    configured:()=>state.configured,configuredRef:()=>state.savedRef,connected:j=>state.configured&&state.savedRef===j.ref,
    account:async()=>({...account}),organizations:async()=>[{...org}],projectRefs:async()=>[],
    create:async()=>{calls.push('create');return R('a');},find:async()=>{calls.push('find');return R('a');},wait:async()=>{calls.push('wait');},
    schemaPresent:async()=>false,schema:async()=>{calls.push('schema');},verify:async()=>{calls.push('verify');},
    save:async j=>{calls.push('save:'+(j.mode??'create'));observe();state.configured=true;state.savedRef=j.ref;},
    discover:async()=>{calls.push('discover');return {candidates:[],unchecked:[]};},
    joinTarget:async(_a,ref)=>{calls.push('target');return ref===target.ref?{...target,organization:{...target.organization}}:null;},
    joinVerify:async()=>{calls.push('joinVerify');observe();},
    adoptable:async()=>{calls.push('adoptable');return state.adoptable;},
  };
  const host=new OnboardingCloudHost(root,effects);hosts.push(host);
  const joinRequest=(over:Record<string,unknown>={})=>({operation:'cloud-join',accountId:account.id,ref:JOIN_REF,requestId:crypto.randomUUID(),expectedRevision:host.status().revision,consent:true,...over});
  const start=()=>({operation:'cloud-start',accountId:account.id,organizationId:org.id,requestId:crypto.randomUUID(),expectedRevision:host.status().revision,consent:true});
  const reset=()=>({operation:'cloud-reset',requestId:crypto.randomUUID(),expectedRevision:host.status().revision});
  return {root,file,host,effects,calls,stages,account,target,state,joinRequest,start,reset,record:()=>JSON.parse(readFileSync(file,'utf8'))};
}

test('a join verifies, saves exactly once and shows this computer connected, with plain stage messages',async()=>{
  const f=fixture(),request=f.joinRequest();
  const admitted=await f.host.handle(request) as CloudView;
  expect(admitted.job).toMatchObject({id:request.requestId,mode:'join',ref:JOIN_REF,name:'회사 저장소',organization:{id:'organization-team',plan:'other'},stage:'verifying'});
  const v=await settle(f.host);
  expect(v).toMatchObject({configured:true,connected:true,job:{mode:'join',stage:'ready',active:false,message:CLOUD_JOIN_MESSAGES.ready}});
  expect(f.calls).toEqual(['target','target','joinVerify','save:join']);
  expect(f.stages).toEqual([['verifying',CLOUD_JOIN_MESSAGES.verifying],['saving',CLOUD_JOIN_MESSAGES.saving]]);
  expect(v.job).not.toHaveProperty('ownerPid');
  expect(Object.keys(f.record().job).sort()).toEqual(['account','active','createdAt','id','message','mode','name','organization','ownerPid','ref','stage']);
  // The same request again, or a new one for the project already connected (even with an old revision), does no work.
  await f.host.handle(request);await f.host.handle(f.joinRequest({expectedRevision:0}));expect(f.calls).toHaveLength(4);
  // A finished connection is never reset, and another project is refused.
  await expect(f.host.handle(f.reset())).rejects.toThrow(CLOUD_RESET_MESSAGES.ready);
  await expect(f.host.handle(f.joinRequest({ref:OTHER_REF}))).rejects.toThrow(CLOUD_JOIN_MESSAGES.otherProject);
  expect(f.calls).toHaveLength(4);
  // Without the saved address (an older wiring) the finished record alone still refuses another project.
  delete f.effects.configuredRef;await expect(f.host.handle(f.joinRequest({ref:OTHER_REF}))).rejects.toThrow(CLOUD_JOIN_MESSAGES.otherProject);
  expect(f.calls).toHaveLength(4);
});

test('the saved address, not an old finished record, decides which project this computer may join',async()=>{
  const f=fixture();await f.host.handle(f.joinRequest());expect((await settle(f.host)).connected).toBe(true);
  // The person later pointed this computer at another project in settings: that one can be joined (its administrator key added).
  f.state.savedRef=OTHER_REF;f.target.ref=OTHER_REF;
  await f.host.handle(f.joinRequest({ref:OTHER_REF}));
  expect(await settle(f.host)).toMatchObject({connected:true,job:{mode:'join',ref:OTHER_REF,stage:'ready'}});
  expect(f.calls.filter(c=>c==='save:join')).toHaveLength(2);
});

test('join refusals at admission: another project, unattributable storage, missing consent, an unknown or paused project',async()=>{
  const cases:[(f:ReturnType<typeof fixture>)=>Record<string,unknown>,string][]=[
    [f=>{f.state.configured=true;f.state.savedRef=OTHER_REF;return f.joinRequest();},CLOUD_JOIN_MESSAGES.otherProject],
    [f=>{f.state.configured=true;f.state.savedRef=null;return f.joinRequest();},CLOUD_JOIN_MESSAGES.otherProject],
    [f=>f.joinRequest({consent:false}),CLOUD_JOIN_MESSAGES.consent],
    [f=>{const {consent:_,...rest}=f.joinRequest();return rest;},CLOUD_JOIN_MESSAGES.consent],
    [f=>f.joinRequest({ref:R('d')}),CLOUD_JOIN_MESSAGES.notInAccount],
    [f=>{f.target.active=false;return f.joinRequest();},CLOUD_JOIN_MESSAGES.notActive],
    [f=>f.joinRequest({ref:'NOT-A-PROJECT'}),CLOUD_JOIN_MESSAGES.target],
    [f=>f.joinRequest({sql:'select 1'}),'요청'],
  ];
  for(const [build,message] of cases){
    const f=fixture();await expect(f.host.handle(build(f))).rejects.toThrow(message);
    expect(f.host.status().job).toBeNull();expect(existsSync(f.file)).toBe(false);expect(f.calls.filter(c=>c!=='target')).toEqual([]);
  }
  // Without the lookup effects (an older wiring) nothing is admitted either.
  const old=fixture();delete old.effects.joinTarget;await expect(old.host.handle(old.joinRequest())).rejects.toThrow(CLOUD_JOIN_MESSAGES.unsupported);
});

test('join refusals: a create job that is still running or unfinished keeps priority',async()=>{
  const f=fixture();let release:(()=>void)|null=null;f.effects.wait=()=>new Promise<void>(resolve=>{release=resolve;});
  await f.host.handle(f.start());for(let n=0;n<500&&!release;n++)await Bun.sleep(2);expect(release).not.toBeNull();
  // Another window of the same app sees the running create through the shared record.
  const other=new OnboardingCloudHost(f.root,f.effects);hosts.push(other);
  await expect(other.handle({...f.joinRequest(),expectedRevision:other.status().revision})).rejects.toThrow(CLOUD_JOIN_MESSAGES.createUnfinished);
  await expect(f.host.handle(f.joinRequest())).rejects.toThrow();
  release!();expect((await settle(f.host)).job).toMatchObject({mode:'create',stage:'ready'});
  const g=fixture();g.effects.create=async()=>{g.calls.push('create');throw Error('lost acknowledgement');};
  await g.host.handle(g.start());expect((await settle(g.host)).job).toMatchObject({mode:'create',stage:'creating',active:false});
  await expect(g.host.handle(g.joinRequest())).rejects.toThrow(CLOUD_JOIN_MESSAGES.createUnfinished);
  expect(g.calls).toEqual(['create']);
});

test('join refusals during the run: incomplete structure, a paused or missing project, a changed sign-in save nothing',async()=>{
  const schema=fixture();schema.effects.joinVerify=async()=>{schema.calls.push('joinVerify');throw new CloudJoinRefused(CLOUD_JOIN_MESSAGES.schema);};
  await schema.host.handle(schema.joinRequest());
  expect(await settle(schema.host)).toMatchObject({configured:false,connected:false,job:{mode:'join',stage:'verifying',active:false,message:CLOUD_JOIN_MESSAGES.schema}});
  expect(schema.calls).toEqual(['target','target','joinVerify']);
  for(const [later,message] of [[{active:false},CLOUD_JOIN_MESSAGES.notActive],[null,CLOUD_JOIN_MESSAGES.notInAccount],[{organization:{id:'organization-else',name:'다른 조직',plan:'free'}},CLOUD_JOIN_MESSAGES.notInAccount]] as const){
    const f=fixture();let first=true;f.effects.joinTarget=async()=>{f.calls.push('target');const now=first;first=false;return now?{...f.target}:later&&{...f.target,...later};};
    await f.host.handle(f.joinRequest());expect((await settle(f.host)).job).toMatchObject({stage:'verifying',active:false,message});expect(f.calls).toEqual(['target','target']);
  }
  const moved=fixture();moved.effects.joinTarget=async()=>{moved.calls.push('target');moved.account.revision='account-2';return {...moved.target};};
  await moved.host.handle(moved.joinRequest());expect((await settle(moved.host)).job?.message).toBe(CLOUD_JOIN_MESSAGES.accountChanged);expect(moved.calls).toEqual(['target']);
  const lost=fixture();lost.effects.joinVerify=async()=>{lost.calls.push('joinVerify');throw Error('SUPABASE_SETUP_HTTP_503');};
  await lost.host.handle(lost.joinRequest());expect((await settle(lost.host)).job?.message).toBe(CLOUD_JOIN_MESSAGES.failed);
  // A save refused by the existing local connection reads as plainly as the admission refusal.
  const kept=fixture();kept.effects.save=async()=>{kept.calls.push('save:join');throw Error('기존 저장소 연결을 보존합니다.');};
  await kept.host.handle(kept.joinRequest());expect((await settle(kept.host)).job).toMatchObject({stage:'saving',message:CLOUD_JOIN_MESSAGES.otherProject});
  // After the structure is fixed, the same join continues to the end.
  schema.effects.joinVerify=async()=>{schema.calls.push('joinVerify');};
  await schema.host.handle({operation:'cloud-continue',requestId:schema.host.status().job!.id,expectedRevision:schema.host.status().revision});
  expect(await settle(schema.host)).toMatchObject({connected:true,job:{stage:'ready'}});
});

test('a crash mid-join leaves an inactive job; only an explicit continue resumes it, from verification',async()=>{
  const f=fixture();let snapshot='';
  f.effects.save=async()=>{f.calls.push('save:join');snapshot=readFileSync(f.file,'utf8');throw Error('process ended');};
  const request=f.joinRequest();await f.host.handle(request);await settle(f.host);
  // Restore the record exactly as it was on disk while saving: still active, owned by a process that no longer exists.
  const child=Bun.spawn([process.execPath,'--version'],{stdout:'ignore',stderr:'ignore'});await child.exited;
  const crashed=JSON.parse(snapshot);expect(crashed.job).toMatchObject({mode:'join',stage:'saving',active:true});crashed.job.ownerPid=child.pid;writeFileSync(f.file,JSON.stringify(crashed),{mode:0o600});
  f.effects.save=async j=>{f.calls.push('save:join');f.state.configured=true;f.state.savedRef=j.ref;};
  const next=new OnboardingCloudHost(f.root,f.effects);hosts.push(next);const before=f.calls.length;
  let v=next.status();expect(v).toMatchObject({connected:false,job:{mode:'join',stage:'saving',active:false,message:CLOUD_JOIN_MESSAGES.crashed}});
  // Reading the status, waiting, or replaying the original join request runs nothing.
  await Bun.sleep(20);await next.handle({...f.joinRequest(),requestId:request.requestId});expect(f.calls).toHaveLength(before);expect(next.status().job?.active).toBe(false);
  await next.handle({operation:'cloud-continue',requestId:request.requestId,expectedRevision:next.status().revision});v=await settle(next);
  expect(v).toMatchObject({connected:true,job:{stage:'ready',message:CLOUD_JOIN_MESSAGES.ready}});
  expect(f.calls.slice(before)).toEqual(['target','joinVerify','save:join']);
});

test('reset of a create job: refused while a project to adopt exists or the listing fails, allowed when absent; then a setup can start',async()=>{
  const f=fixture();f.effects.create=async()=>{f.calls.push('create');throw Error('lost acknowledgement');};f.effects.find=async()=>{f.calls.push('find');return null;};
  await f.host.handle(f.start());let v=await settle(f.host);const stuck=v.job!;expect(stuck).toMatchObject({mode:'create',stage:'creating',active:false,ref:null});
  f.state.adoptable=true;await expect(f.host.handle(f.reset())).rejects.toThrow(CLOUD_RESET_MESSAGES.adoptable);expect(f.host.status().job?.id).toBe(stuck.id);
  f.effects.adoptable=async()=>{f.calls.push('adoptable');throw Error('network');};await expect(f.host.handle(f.reset())).rejects.toThrow(CLOUD_RESET_MESSAGES.listing);
  f.effects.adoptable=async j=>{f.calls.push('adoptable');expect(j.id).toBe(stuck.id);return false;};
  const request=f.reset();v=await f.host.handle(request) as CloudView;expect(v.job).toBeNull();
  expect(f.calls).toEqual(['create','adoptable','adoptable','adoptable']);
  expect(f.record().resets).toEqual([{id:request.requestId,jobId:stuck.id,mode:'create',name:stuck.name,ref:null,stage:'creating',createdAt:stuck.createdAt,resetAt:expect.any(Number)}]);
  // The same confirmation again changes nothing; then discover, join and start are all open again.
  const revision=f.host.status().revision;await f.host.handle(request);expect(f.host.status().revision).toBe(revision);
  f.effects.create=async()=>{f.calls.push('create');return R('a');};await f.host.handle(f.start());expect((await settle(f.host)).job).toMatchObject({mode:'create',stage:'ready'});
});

test('reset: refused while a job runs or after it finished; an unfinished join needs no listing; the trace keeps the last five',async()=>{
  const f=fixture();let release:(()=>void)|null=null;f.effects.wait=()=>new Promise<void>(resolve=>{release=resolve;});
  await f.host.handle(f.start());for(let n=0;n<500&&!release;n++)await Bun.sleep(2);
  const other=new OnboardingCloudHost(f.root,f.effects);hosts.push(other);
  await expect(other.handle({operation:'cloud-reset',requestId:crypto.randomUUID(),expectedRevision:other.status().revision})).rejects.toThrow(CLOUD_RESET_MESSAGES.active);
  await expect(f.host.handle(f.reset())).rejects.toThrow();
  release!();expect((await settle(f.host)).job?.stage).toBe('ready');
  await expect(f.host.handle(f.reset())).rejects.toThrow(CLOUD_RESET_MESSAGES.ready);expect(f.calls).not.toContain('adoptable');
  const g=fixture();g.effects.joinVerify=async()=>{g.calls.push('joinVerify');throw new CloudJoinRefused(CLOUD_JOIN_MESSAGES.schema);};
  await expect(g.host.handle(g.reset())).rejects.toThrow(CLOUD_RESET_MESSAGES.none);
  const ids:string[]=[];
  for(let n=0;n<6;n++){await g.host.handle(g.joinRequest());await settle(g.host);const r=g.reset();ids.push(r.requestId);expect((await g.host.handle(r) as CloudView).job).toBeNull();}
  expect(g.calls).not.toContain('adoptable');
  const kept=g.record().resets;expect(kept.map((t:{id:string})=>t.id)).toEqual(ids.slice(1));
  expect(kept.every((t:{mode:string;stage:string;ref:string;name:string})=>t.mode==='join'&&t.stage==='verifying'&&t.ref===JOIN_REF&&t.name==='회사 저장소')).toBe(true);
});

test('an old-format record without mode still parses as a create and continues; new create records still omit mode',async()=>{
  const f=fixture();
  const old={schema:1,revision:7,job:{id:crypto.randomUUID(),account:{...f.account},organization:{id:'organization-free',name:'본인 조직',plan:'free'},name:'AgentsToZ-0123456789abcdef',ref:null,createRejected:false,priorRefs:[OTHER_REF],schemaHash:onboardingSchemaHash(f.account.email),stage:'creating',createdAt:Date.now()-60_000,active:false,message:'준비를 마치지 못했습니다.',ownerPid:process.pid}};
  writeFileSync(f.file,JSON.stringify(old),{mode:0o600});
  let v=f.host.status();expect(v.revision).toBe(7);expect(v.job).toMatchObject({mode:'create',stage:'creating',ref:null,createRejected:false});expect(v.job).not.toHaveProperty('priorRefs');
  await f.host.handle({operation:'cloud-continue',requestId:old.job.id,expectedRevision:7});v=await settle(f.host);
  expect(v.job).toMatchObject({mode:'create',stage:'ready',ref:R('a')});expect(f.calls).toEqual(['find','wait','schema','verify','save:create']);
  expect(f.record().job).not.toHaveProperty('mode');expect(f.record()).not.toHaveProperty('resets');
});

test('join and reset records are validated exactly',async()=>{
  const f=fixture();await f.host.handle(f.joinRequest());await settle(f.host);const good=f.record();
  const trace={id:'reset-'+'x'.repeat(8),jobId:'job-'+'y'.repeat(8),mode:'join',name:'회사 저장소',ref:JOIN_REF,stage:'verifying',createdAt:1,resetAt:2};
  const bad:[(d:any)=>void,string][]=[
    [d=>{d.job.priorRefs=[];},'형식'],[d=>{d.job.schemaHash='a'.repeat(64);},'형식'],[d=>{d.job.token='private';},'형식'],[d=>{d.job.organization.plan='pro';},'형식'],
    [d=>{d.job.name='회사\u0007저장소';},'기록이 올바르지'],[d=>{d.job.name='회사\u202e저장소';},'기록이 올바르지'],[d=>{d.job.name='가'.repeat(65);},'기록이 올바르지'],[d=>{d.job.name='';},'기록이 올바르지'],
    [d=>{d.job.ref=null;},'기록이 올바르지'],[d=>{d.job.stage='creating';},'기록이 올바르지'],[d=>{d.job.mode='other';},'형식'],[d=>{d.extra=1;},'형식'],
    [d=>{d.resets=Array.from({length:6},(_,n)=>({...trace,id:'reset-'+n+'-'+'x'.repeat(8)}));},'형식'],[d=>{d.resets=[{...trace,stage:'ready'}];},'형식'],
    [d=>{d.resets=[{...trace,token:'private'}];},'형식'],[d=>{d.resets=[{...trace,mode:'create'}];},'형식'],[d=>{d.resets={};},'형식'],
  ];
  for(const [mutate,message] of bad){const d=structuredClone(good);mutate(d);writeFileSync(f.file,JSON.stringify(d),{mode:0o600});expect(()=>f.host.status()).toThrow(message);}
  const d=structuredClone(good);d.job.name='가'.repeat(64);d.resets=[trace,{...trace,id:'reset-'+'z'.repeat(8),mode:'create',name:'AgentsToZ-0123456789abcdef',ref:null,stage:'creating'}];
  writeFileSync(f.file,JSON.stringify(d),{mode:0o600});expect(f.host.status().job).toMatchObject({mode:'join',name:'가'.repeat(64)});
});

test('every new message is plain language without keys, addresses or technical terms',()=>{
  for(const message of [...Object.values(CLOUD_JOIN_MESSAGES),...Object.values(CLOUD_RESET_MESSAGES),...Object.values(CLOUD_DISCOVER_MESSAGES)])
    expect(message).not.toMatch(/anon|service.?role|\bSQL\b|\bCLI\b|UUID|\bref\b|RLS|token|api|키|토큰|https?:/i);
});

test('cloud-discover at the host is read-only: no record, no lock file, exact fields, plain failures',async()=>{
  const f=fixture(),candidates=[{ref:JOIN_REF,name:'회사 저장소',region:'ap-northeast-2',status:'active' as const,createdAt:null,deviceCount:2,lastActivityAt:null,joinable:true}];
  f.effects.discover=async a=>{f.calls.push('discover');expect(a).toEqual(f.account);return {candidates,unchecked:[{name:'portmanager',paused:true}]};};
  expect(await f.host.handle({operation:'cloud-discover',accountId:f.account.id})).toEqual({account:f.account,candidates,unchecked:[{name:'portmanager',paused:true}]});
  expect(existsSync(f.file)).toBe(false);expect(existsSync(f.file+'.lock')).toBe(false);
  await expect(f.host.handle({operation:'cloud-discover',accountId:f.account.id,ref:JOIN_REF})).rejects.toThrow('요청');
  await expect(f.host.handle({operation:'cloud-discover',accountId:'x'})).rejects.toThrow('계정');
  f.effects.discover=async()=>{throw Error('SUPABASE_SETUP_HTTP_500');};await expect(f.host.handle({operation:'cloud-discover',accountId:f.account.id})).rejects.toThrow(CLOUD_DISCOVER_MESSAGES.failed);
  delete f.effects.discover;await expect(f.host.handle({operation:'cloud-discover',accountId:f.account.id})).rejects.toThrow(CLOUD_DISCOVER_MESSAGES.unsupported);
});

interface FakeDatabase {ports?:boolean;devices?:boolean;count?:number;secured?:boolean|null;activity?:boolean;deviceCount?:number;lastActivity?:number|null;fail?:boolean;hang?:boolean}
interface FakeProject {ref:string;name:string;status?:string;created?:string;db?:FakeDatabase}
const COMPLETE:FakeDatabase={ports:true,devices:true,count:PORTMGR_TABLES.length,secured:true,activity:true,deviceCount:1};
const at=(iso:string)=>Date.parse(iso)/1000;
/** Production effects over a fake Management API and project endpoints; every request is recorded. */
async function cloud(projects:FakeProject[],limits:Partial<CloudDiscoveryLimits>={}){
  const dir=mkdtempSync(join(tmpdir(),'atz-cloud-discover-'));roots.push(dir);const secrets=new Map<string,string>();
  const store=new PlatformCliStore(dir,{get:async id=>secrets.get(id)??null,set:async(id,v)=>{secrets.set(id,v);}});
  let a=await store.create('supabase','owner','sbp_'+'a'.repeat(40),crypto.randomUUID());a=await store.checked(a,'owner',crypto.randomUUID());a=await store.verified(a,'owner@example.test',crypto.randomUUID());
  const platform=new PlatformCliHost({store,executable:()=>{throw Error('REST operations must not resolve a CLI executable');},resolveProject:async id=>({id,cwd:dir,label:id}),env:{}});
  const account={id:a.id,revision:a.revision,email:a.verifiedEmail!},calls:{method:string;path:string;body:any}[]=[],saves:{value:unknown;jobId:string}[]=[],portal={url:null as string|null,key:null as string|null};
  const publicKey='sb_publishable_'+'x'.repeat(24),serviceKey='sb_secret_'+'y'.repeat(40);let inflight=0,peak=0,anonStatus=401;
  const fetcher=(async(input:any,init:any={})=>{
    const url=new URL(String(input)),body=init.body?JSON.parse(init.body):null,method=init.method??'GET',project=url.hostname.endsWith('.supabase.co');
    calls.push({method,path:project?url.hostname:url.pathname+url.search,body});
    if(project)return new Response(null,{status:new Headers(init.headers).get('apikey')===serviceKey?200:anonStatus});
    if(url.pathname==='/v1/projects'&&method==='GET')return Response.json(projects.map(p=>({id:p.ref,ref:p.ref,name:p.name,organization_id:'organization-team',organization_slug:'organization-team',region:'ap-northeast-2',status:p.status??'ACTIVE_HEALTHY',created_at:p.created??'2026-01-01T00:00:00Z'})));
    if(url.pathname.startsWith('/v1/organizations/'))return Response.json({id:'organization-team',name:'팀 조직',plan:'pro'});
    const match=/^\/v1\/projects\/([a-z0-9]{20})\/(database\/query|api-keys)$/.exec(url.pathname),found=projects.find(p=>p.ref===match?.[1]);
    if(!match||!found)return new Response('missing',{status:404});
    if(match[2]==='api-keys')return Response.json([{name:'anon',api_key:publicKey},{name:'service_role',api_key:serviceKey}]);
    const db=found.db??{},query:string=body.query;inflight++;peak=Math.max(peak,inflight);
    try{
      if(db.hang)await new Promise((_,reject)=>init.signal?.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
      await Bun.sleep(3);
      if(db.fail)return new Response('failed',{status:500});
      // Measured: the query endpoint answers 201.
      if(query.startsWith("select to_regclass('public.portmgr_ports')"))return Response.json([{ports:db.ports??false,devices:db.devices??false,count:db.count??0,secured:db.secured??null,activity:db.activity??false}],{status:201});
      if(query.startsWith('select count(*)::int as device_count'))return Response.json([{device_count:db.deviceCount??0,last_activity:db.lastActivity??null}],{status:201});
      if(query.startsWith('select count(*)::int as count'))return Response.json([{count:db.count??0,secured:db.secured??null}],{status:201});
      return Response.json([],{status:201});
    }finally{inflight--;}
  }) as typeof fetch;
  const configuration={configured:()=>!!portal.url||!!portal.key,configuredUrl:()=>portal.url,connected:(j:CloudSetupJob)=>portal.url===`https://${j.ref}.supabase.co`&&!!portal.key,
    save:async(value:{ref:string;publicKey:string;serviceKey:string;email:string},j:CloudSetupJob)=>{saves.push({value,jobId:j.id});portal.url=`https://${value.ref}.supabase.co`;portal.key=value.serviceKey;}};
  const effects=createOnboardingCloudEffects(platform,configuration,fetcher,limits);
  return {account,effects,calls,saves,portal,publicKey,serviceKey,peak:()=>peak,allowAnon:()=>{anonStatus=200;}};
}

test('discover classifies AgentsToZ storage, sorts it, and sends nothing but reads',async()=>{
  const c=await cloud([
    {ref:R('a'),name:'AgentsToZ-0123456789abcdef',db:{...COMPLETE,deviceCount:2,lastActivity:at('2026-12-01T00:00:00Z')}},
    {ref:R('b'),name:'portmanager',db:{...COMPLETE,deviceCount:5,lastActivity:at('2026-11-01T00:00:00Z')}},
    {ref:R('c'),name:'AgentsToZ-fedcba9876543210',db:{...COMPLETE,deviceCount:2,lastActivity:at('2026-12-10T00:00:00Z')}},
    {ref:R('d'),name:'old-install',db:{ports:true,devices:true,count:PORTMGR_TABLES.length-3,secured:true,activity:false,deviceCount:7}},
    {ref:R('e'),name:'AgentsToZ-1111111111111111',status:'INACTIVE',created:'2026-09-01T00:00:00Z'},
    {ref:R('f'),name:'other-app',db:{}},
    {ref:R('g'),name:'AgentsToZ-2222222222222222',created:'2026-08-01T00:00:00Z',db:{fail:true}},
    {ref:R('h'),name:'broken-app',db:{fail:true}},
    {ref:R('i'),name:'sleeping-app',status:'INACTIVE'},
    {ref:R('j'),name:'AgentsToZ-3333333333333333',status:'COMING_UP',created:'2026-07-01T00:00:00Z'},
    {ref:R('k'),name:'ports-only',created:'2026-10-05T00:00:00Z',db:{ports:true,count:1,secured:true}},
    {ref:R('m'),name:'open\u0007 tables',db:{...COMPLETE,secured:false,activity:false,deviceCount:0}},
    {ref:R('n'),name:'AgentsToZ-4444444444444444',status:'REMOVED'},
  ]);
  const {candidates,unchecked}=await c.effects.discover!(c.account,new AbortController().signal);
  // Not candidates, but never silently 「없음」: an unanswered and a paused project whose names say nothing about AgentsToZ.
  // A project that was read and holds other data (other-app) is not in doubt, and a removed one is gone.
  expect(unchecked).toEqual([{name:'broken-app',paused:false},{name:'sleeping-app',paused:true}]);
  expect(candidates.map(x=>x.ref)).toEqual([R('b'),R('c'),R('a'),R('d'),R('m'),R('k'),R('e'),R('g'),R('j')]);
  const by=(ref:string)=>candidates.find(x=>x.ref===ref);
  expect(by(R('b'))).toEqual({ref:R('b'),name:'portmanager',region:'ap-northeast-2',status:'active',createdAt:'2026-01-01T00:00:00.000Z',deviceCount:5,lastActivityAt:'2026-11-01T00:00:00.000Z',joinable:true});
  expect(by(R('d'))).toMatchObject({joinable:false,reason:'schema-incomplete',deviceCount:7,lastActivityAt:null});
  expect(by(R('m'))).toMatchObject({name:'open tables',joinable:false,reason:'schema-incomplete',deviceCount:0});
  expect(by(R('k'))).toMatchObject({joinable:false,reason:'schema-incomplete',deviceCount:null,lastActivityAt:null});
  expect(by(R('e'))).toEqual({ref:R('e'),name:'AgentsToZ-1111111111111111',region:'ap-northeast-2',status:'paused',createdAt:'2026-09-01T00:00:00.000Z',deviceCount:null,lastActivityAt:null,joinable:false,reason:'paused'});
  expect(by(R('j'))).toMatchObject({status:'other',joinable:false,reason:'paused'});
  expect(by(R('g'))).toMatchObject({status:'active',joinable:false,reason:'unreadable',deviceCount:null});
  // Reads only: GETs and read-only queries. No create, no key reveal, no request to any project's own endpoint.
  expect(c.calls.every(x=>x.method==='GET'||x.path.endsWith('/database/query')&&x.body?.read_only===true)).toBe(true);
  expect(c.calls.some(x=>x.path.includes('api-keys')||x.path.endsWith('.supabase.co'))).toBe(false);
  for(const ref of [R('e'),R('i'),R('j'),R('n')])expect(c.calls.some(x=>x.path.includes(ref))).toBe(false);
  const deviceQueries=c.calls.filter(x=>x.body?.query?.startsWith('select count(*)::int as device_count'));
  expect(deviceQueries.find(x=>x.path.includes(R('b')))?.body.query).toContain('max(last_push_at)');
  expect(deviceQueries.find(x=>x.path.includes(R('d')))?.body.query).not.toContain('last_push_at');
  expect(deviceQueries.some(x=>x.path.includes(R('k')))).toBe(false);
});

test('discover reads at most 20 running projects, four at a time; generated names go first and the rest stay visible as unreadable',async()=>{
  const refOf=(n:number)=>('p'+String(n).padStart(3,'0')).padEnd(20,'x'),hex=(n:number)=>n.toString(16).padStart(16,'0');
  const c=await cloud([{ref:refOf(0),name:'listed-first',db:COMPLETE},...Array.from({length:22},(_,n)=>({ref:refOf(n+1),name:'AgentsToZ-'+hex(n+1),db:COMPLETE}))]);
  const {candidates,unchecked}=await c.effects.discover!(c.account,new AbortController().signal);
  expect(new Set(c.calls.filter(x=>x.path.endsWith('/database/query')).map(x=>x.path)).size).toBe(20);
  expect(c.peak()).toBeLessThanOrEqual(4);expect(c.peak()).toBeGreaterThan(1);
  expect(candidates.filter(x=>x.joinable)).toHaveLength(20);
  expect(candidates.filter(x=>x.reason==='unreadable').map(x=>x.ref)).toEqual([refOf(21),refOf(22)]);
  expect(candidates.some(x=>x.ref===refOf(0))).toBe(false);expect(unchecked).toEqual([{name:'listed-first',paused:false}]);
});

test('discover finishes within its time bound: hung named projects are unreadable, hung other projects are omitted',async()=>{
  const c=await cloud([{ref:R('a'),name:'AgentsToZ-0123456789abcdef',db:{hang:true}},{ref:R('b'),name:'hung-app',db:{hang:true}},{ref:R('c'),name:'portmanager',db:COMPLETE}],{deadlineMs:400,projectMs:150});
  let started=performance.now(),{candidates,unchecked}=await c.effects.discover!(c.account,new AbortController().signal);
  expect(performance.now()-started).toBeLessThan(2_000);
  expect(candidates.map(x=>[x.ref,x.joinable,x.reason??null])).toEqual([[R('c'),true,null],[R('a'),false,'unreadable']]);
  expect(unchecked).toEqual([{name:'hung-app',paused:false}]);
  // When the overall bound ends first, projects still waiting for a slot are not queried at all.
  const hex=(n:number)=>n.toString(16).padStart(16,'0'),many=await cloud(Array.from({length:6},(_,n)=>({ref:R(String.fromCharCode(97+n)),name:'AgentsToZ-'+hex(n),db:{hang:true}})),{deadlineMs:120,projectMs:10_000});
  started=performance.now();({candidates,unchecked}=await many.effects.discover!(many.account,new AbortController().signal));expect(unchecked).toEqual([]);
  expect(performance.now()-started).toBeLessThan(2_000);expect(candidates.map(x=>x.reason)).toEqual(Array(6).fill('unreadable'));
  expect(many.calls.filter(x=>x.path.endsWith('/database/query'))).toHaveLength(4);
});

test('join effects: a listed project only, no installation receipt, one owned probe, a working administrator key and a refused public key',async()=>{
  const c=await cloud([{ref:R('a'),name:'portmanager',db:COMPLETE},{ref:R('b'),name:'AgentsToZ-0123456789abcdef',status:'INACTIVE'},{ref:R('c'),name:'half',db:{ports:true,devices:true,count:3,secured:true}}]);
  const signal=new AbortController().signal;
  expect(await c.effects.joinTarget!(c.account,R('a'),signal)).toEqual({ref:R('a'),name:'portmanager',active:true,organization:{id:'organization-team',name:'팀 조직',plan:'other'}});
  expect(await c.effects.joinTarget!(c.account,R('b'),signal)).toMatchObject({active:false});
  expect(await c.effects.joinTarget!(c.account,R('z'),signal)).toBeNull();
  const job=(ref:string):CloudJoinJob=>({id:crypto.randomUUID(),mode:'join',account:c.account,organization:{id:'organization-team',name:'팀 조직',plan:'other'},name:'portmanager',ref,stage:'verifying',createdAt:Date.now(),active:true,message:'',ownerPid:process.pid});
  const ok=job(R('a'));c.calls.length=0;await c.effects.joinVerify!(ok,signal);
  const writes=c.calls.filter(x=>x.body?.read_only===false);expect(writes).toHaveLength(1);expect(writes[0]!.body.query).toContain(`'onboarding-${ok.id}'`);
  expect(c.calls.some(x=>x.body?.query?.includes('agentstoz_onboarding'))).toBe(false);
  expect(c.calls.filter(x=>x.path.includes('api-keys'))).toHaveLength(1);expect(c.calls.filter(x=>x.path.endsWith('.supabase.co'))).toHaveLength(2);
  c.calls.length=0;await expect(c.effects.joinVerify!(job(R('c')),signal)).rejects.toThrow(CLOUD_JOIN_MESSAGES.schema);
  expect(c.calls.some(x=>x.body?.read_only===false||x.path.includes('api-keys'))).toBe(false);
  c.allowAnon();await expect(c.effects.joinVerify!(job(R('a')),signal)).rejects.toThrow(CLOUD_JOIN_MESSAGES.protection);
  expect(c.saves).toEqual([]);
});

test('reset listing: a create job may still adopt its generated name (unless listed before the request) or its own project; reads only',async()=>{
  const c=await cloud([{ref:R('a'),name:'AgentsToZ-0123456789abcdef'},{ref:R('b'),name:'다른 프로젝트'}]),signal=new AbortController().signal;
  const job=(over:Partial<CloudJob>={}):CloudJob=>({id:crypto.randomUUID(),account:c.account,organization:{id:'organization-free',name:'본인 조직',plan:'free'},name:'AgentsToZ-0123456789abcdef',ref:null,priorRefs:[],schemaHash:'a'.repeat(64),stage:'creating',createdAt:Date.now(),active:false,message:'',ownerPid:process.pid,...over});
  expect(await c.effects.adoptable!(job(),signal)).toBe(true);
  expect(await c.effects.adoptable!(job({priorRefs:undefined}),signal)).toBe(true);
  expect(await c.effects.adoptable!(job({priorRefs:[R('a')]}),signal)).toBe(false);
  expect(await c.effects.adoptable!(job({name:'AgentsToZ-ffffffffffffffff'}),signal)).toBe(false);
  expect(await c.effects.adoptable!(job({name:'AgentsToZ-ffffffffffffffff',ref:R('b')}),signal)).toBe(true);
  expect(c.calls.every(x=>x.method==='GET'&&x.path==='/v1/projects')).toBe(true);
  // A listing row that cannot be read is not proof of absence.
  const malformed=await cloud([{ref:'',name:'no project id'}]);await expect(malformed.effects.adoptable!(job({account:malformed.account}),signal)).rejects.toThrow('기존 저장소 목록');
});

test('join through the production effects: discover, join, one configuration save, and this computer shows connected',async()=>{
  const c=await cloud([{ref:R('a'),name:'portmanager',db:{...COMPLETE,deviceCount:3,lastActivity:at('2026-12-17T00:00:00Z')}},{ref:R('b'),name:'other-app',db:{}}]);
  const root=mkdtempSync(join(tmpdir(),'atz-cloud-join-host-'));roots.push(root);const host=new OnboardingCloudHost(root,c.effects);hosts.push(host);
  // Connected earlier by invite code: the same project's address, no administrator key yet.
  c.portal.url=`https://${R('a')}.supabase.co`;
  const found=await host.handle({operation:'cloud-discover',accountId:c.account.id}) as CloudDiscovery;
  expect(found.account).toEqual(c.account);expect(found.candidates.map(x=>[x.ref,x.joinable,x.deviceCount,x.lastActivityAt])).toEqual([[R('a'),true,3,'2026-12-17T00:00:00.000Z']]);
  const requestId=crypto.randomUUID();
  await host.handle({operation:'cloud-join',accountId:c.account.id,ref:R('a'),requestId,expectedRevision:host.status().revision,consent:true});
  expect(await settle(host)).toMatchObject({configured:true,connected:true,job:{mode:'join',stage:'ready',ref:R('a'),name:'portmanager',organization:{plan:'other'}}});
  expect(c.saves).toHaveLength(1);expect(c.saves[0]).toEqual({value:{ref:R('a'),publicKey:c.publicKey,serviceKey:c.serviceKey,email:'owner@example.test'},jobId:requestId});
  expect(c.calls.filter(x=>x.method==='POST'&&!x.path.endsWith('/database/query'))).toEqual([]);expect(c.calls.filter(x=>x.body?.read_only===false)).toHaveLength(1);
  // Another project is refused before anything is read or written.
  const before=c.calls.length;
  await expect(host.handle({operation:'cloud-join',accountId:c.account.id,ref:R('b'),requestId:crypto.randomUUID(),expectedRevision:host.status().revision,consent:true})).rejects.toThrow(CLOUD_JOIN_MESSAGES.otherProject);
  expect(c.calls).toHaveLength(before);
});

test('the discovery reads run in a read-only transaction on an empty, a partial and the canonical schema',async()=>{
  const read=async(db:PGlite,sql:string)=>{await db.exec('begin transaction read only');try{return (await db.query<Record<string,unknown>>(sql)).rows[0];}finally{await db.exec('rollback');}};
  const empty=new PGlite();
  try{expect(await read(empty,cloudDiscoverySql())).toEqual({ports:false,devices:false,count:0,secured:null,activity:false});}finally{await empty.close();}
  const partial=new PGlite();
  try{
    await partial.exec('create table public.portmgr_ports(id text primary key); alter table public.portmgr_ports enable row level security; create table public.portmgr_devices(id text primary key, name text);');
    expect(await read(partial,cloudDiscoverySql())).toEqual({ports:true,devices:true,count:2,secured:false,activity:false});
    await partial.exec("insert into public.portmgr_devices values ('d1','one')");
    expect(await read(partial,cloudDeviceActivitySql(false))).toEqual({device_count:1,last_activity:null});
  }finally{await partial.close();}
  const db=new PGlite({extensions:{pgcrypto,pg_trgm}});
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema extensions; create schema auth; create table auth.users(id uuid primary key);
      create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key,bucket_id text,name text);alter table storage.objects enable row level security;
      create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;`);
    try{await db.exec(migrationSqlForAllowedEmails(['owner@example.test']));}catch(e:any){throw Error(String(e.message).slice(0,600));}
    expect(await read(db,cloudDiscoverySql())).toEqual({ports:true,devices:true,count:PORTMGR_TABLES.length,secured:true,activity:true});
    expect(await read(db,cloudSecuredTablesSql())).toEqual({count:PORTMGR_TABLES.length,secured:true});
    await db.exec("insert into public.portmgr_devices(id,name,last_push_at) values ('d1','one','2026-12-01T00:00:00Z'),('d2','two','2026-12-10T08:30:00Z')");
    const row=await read(db,cloudDeviceActivitySql(true));expect(row?.device_count).toBe(2);expect(new Date(Number(row?.last_activity)*1000).toISOString()).toBe('2026-12-10T08:30:00.000Z');
  }finally{await db.close();}
},60_000);
