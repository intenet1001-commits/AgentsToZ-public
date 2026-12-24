import {PGlite} from '@electric-sql/pglite';
import {portableCommonMemory} from '../src/commonMemoryPortableKnowledge';
import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {COMMON_MEMORY_SQL} from '../src/commonMemorySql';
import {createCommonMemory,publishCommonMemory,reviewCommonMemoryItem,commonMemoryHash} from '../src/commonMemory';
const enabled=!!Bun.which('initdb')&&!!Bun.which('pg_ctl')&&!!Bun.which('psql');
(enabled?test:test.skip)('isolated PostgreSQL enforces cloud roles, immutable publications, concurrent CAS and source head guards',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'common-memory-pg-')),data=join(dir,'data'),port=41000+Math.floor(Math.random()*15000);let running=false;
  const command=async(argv:string[],stdin?:string)=>{const proc=Bun.spawn(argv,{stdin:stdin?'pipe':'ignore',stdout:'pipe',stderr:'pipe'});if(stdin){proc.stdin!.write(stdin);proc.stdin!.end();}const out=Promise.all([new Response(proc.stdout).text(),new Response(proc.stderr).text()]);const exitCode=await proc.exited;const [stdout,stderr]=await out;return {exitCode,stdout:stdout.trim(),stderr:stderr.trim()};};
  const sql=(text:string)=>command(['psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres'],text);
  const required=async(text:string)=>{const r=await sql(text);if(r.exitCode!==0)throw Error(r.stderr);return r.stdout;};
  const quoted=(v:any)=>"'"+JSON.stringify(v).replaceAll("'","''")+"'::jsonb";
  try{
    const initialized=await command(['initdb','-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);expect(initialized.exitCode).toBe(0);
    const started=await command(['pg_ctl','-D',data,'-l',join(dir,'server.log'),'-o',`-p ${port} -k ${dir} -h 127.0.0.1`,'-w','start']);expect(started.exitCode).toBe(0);running=true;
    await required(`create role anon;create role authenticated;create role service_role bypassrls;grant usage on schema public to anon,authenticated,service_role;
      create function public.portmgr_is_member() returns boolean language sql stable as $$select coalesce(current_setting('test.member',true),'no')='yes'$$;
      create function public.portmgr_resolve_project_memory_id(p_memory_id text) returns text language sql as $$select p_memory_id$$;
      create table portmgr_project_memory_heads(memory_id text primary key,head_revision_id text);
      create table portmgr_project_memory_revisions(id text primary key,memory_id text,content_hash text);
      create table portmgr_project_memory_trash(memory_id text primary key,trashed_at timestamptz);
      grant select,update on portmgr_project_memory_heads to service_role;grant select on portmgr_project_memory_revisions,portmgr_project_memory_trash to service_role;`);
    await required(COMMON_MEMORY_SQL);await required(COMMON_MEMORY_SQL);
    const memoryId='11111111-1111-4111-8111-111111111111',revisionId=crypto.randomUUID(),contentHash='f'.repeat(64),head={memoryId,revisionId,contentHash};
    await required(`insert into portmgr_project_memory_heads values('${memoryId}','${revisionId}');insert into portmgr_project_memory_revisions values('${revisionId}','${memoryId}','${contentHash}');`);
    let group=createCommonMemory({name:'운전게임',goal:{objective:'운전게임 조작'},sourceMemoryIds:[memoryId]});
    const requestHash=await commonMemoryHash('request');const write=(s:any,v:number,id:string)=>`set role service_role;select public.portmgr_write_common_memory('${group.id}',${v},${quoted(s)},'${id}','${requestHash}');`;
    expect(JSON.parse(await required(write(group,0,'create'))).version).toBe(1);
    const contenders=await Promise.all([sql(write({...group,name:'Mac A'},1,'mac-a')),sql(write({...group,name:'Mac B'},1,'mac-b'))]);expect(contenders.filter(r=>r.exitCode===0)).toHaveLength(1);expect(contenders.find(r=>r.exitCode!==0)!.stderr).toContain('COMMON_MEMORY_VERSION_CHANGED');
    group=await reviewCommonMemoryItem(group,{sourceEntries:[{...head,entryId:'a'.repeat(24),contentHash:'b'.repeat(32),title:'운전 조작',excerpt:'게임 조작 테스트',section:'Decisions'}],reason:'운전게임 조작 안정화',conditions:['게임 구현']},[head]);group=publishCommonMemory(group,[head]);
    const publication=await required(write(group,2,'publish'));expect(JSON.parse(publication).version).toBe(3);
    expect(JSON.parse(await required(write(group,2,'publish'))).replayed).toBe(true);
    expect((await sql(`set role anon;select * from portmgr_common_memories;`)).exitCode).not.toBe(0);
    expect(await required(`set role authenticated;select count(*) from portmgr_common_memories;`)).toBe('0');
    expect(await required(`set role authenticated;set test.member='yes';select count(*) from portmgr_common_memories;`)).toBe('1');
    expect((await sql(`set role authenticated;update portmgr_common_memories set version=90;`)).stderr).toContain('permission denied');
    expect((await sql(`set role authenticated;select portmgr_write_common_memory('${group.id}',3,${quoted(group)},'auth','${requestHash}');`)).stderr).toContain('permission denied');
    expect((await sql(`set role service_role;update portmgr_common_memory_revisions set payload='{}';`)).stderr).toContain('permission denied');
    expect((await sql(`set role service_role;delete from portmgr_common_memory_applications;`)).stderr).toContain('permission denied');
    const selection=[{groupId:group.id,revisionId:group.publication!.id,goalVersion:1}];
    const bind=(v:number)=>`set role service_role;select portmgr_bind_common_memory('${memoryId}','아이폰 앱',${quoted(selection)},${v});`;
    expect(JSON.parse((await required(bind(0))).split('\n').at(-1)!).version).toBe(1);const bindings=await Promise.all([sql(bind(1)),sql(bind(1))]);expect(bindings.filter(r=>r.exitCode===0)).toHaveLength(1);
    await required(`update portmgr_project_memory_heads set head_revision_id='changed' where memory_id='${memoryId}';`);
    const stale=await sql(write(publishCommonMemory(group,[head]),3,'stale-source'));expect(stale.stderr).toContain('COMMON_MEMORY_SOURCE_CHANGED');expect(await required('select version from portmgr_common_memories;')).toBe('3');
    expect((await sql(bind(2))).stderr).toContain('COMMON_MEMORY_SOURCE_CHANGED');expect(await required('select version from portmgr_common_memory_bindings;')).toBe('2');
    const unreviewed={...group,publication:{...group.publication,id:crypto.randomUUID(),items:group.items.map(i=>({...i,state:'needs-review'}))}};expect((await sql(write(unreviewed,3,'unreviewed'))).stderr).toContain('COMMON_MEMORY_REVIEW_REQUIRED');
    expect((await sql(write({...group,schemaVersion:2},3,'future'))).stderr).toContain('COMMON_MEMORY_INPUT_INVALID');
    expect(await required('select count(*) from portmgr_common_memory_revisions;')).toBe('1');
    const now=new Date().toISOString(),legacy={id:crypto.randomUUID(),revision:1,name:'공통 지식',description:'기존 결정 보존',tags:[],categories:[],archived:false,entries:[],members:[],createdAt:now,updatedAt:now},portable=await portableCommonMemory(legacy,legacy);
    const portableWrite=(state:any,version:number,requestId:string)=>`set role service_role;select portmgr_write_common_memory('${portable.id}',${version},${quoted(state)},'${requestId}','${requestHash}');`;
    expect(JSON.parse(await required(portableWrite(portable,0,'portable-create'))).version).toBe(1);
    const {portableKnowledge,knowledgeSummary,goalConfigured,...dropped}=portable;
    expect((await sql(portableWrite({...dropped,sourceMemoryIds:[memoryId]},1,'old-writer-drops-knowledge'))).stderr).toContain('COMMON_MEMORY_KNOWLEDGE_INVALID');
    expect((await sql(portableWrite({...portable,portableKnowledge:{...portableKnowledge,snapshot:{...portableKnowledge!.snapshot,name:'changed immutable original'}}},1,'changes-snapshot'))).stderr).toContain('COMMON_MEMORY_KNOWLEDGE_INVALID');
    expect((await sql(portableWrite({...portable,goalConfigured:true,publication:{id:crypto.randomUUID(),goalVersion:1,goal:portable.goal,sourceHeads:[],items:[{id:'rule',state:'reviewed',goalVersion:1}],publishedAt:now}},1,'publishes-zero-sources'))).stderr).toContain('COMMON_MEMORY_REVIEW_REQUIRED');
    const ordinaryEmpty={...dropped,id:crypto.randomUUID(),sourceMemoryIds:[]};expect((await sql(`set role service_role;select portmgr_write_common_memory('${ordinaryEmpty.id}',0,${quoted(ordinaryEmpty)},'empty-create','${requestHash}');`)).stderr).toContain('COMMON_MEMORY_INPUT_INVALID');
    expect(await required(`select version from portmgr_common_memories where group_id='${portable.id}';`)).toBe('1');

  }finally{if(running)await command(['pg_ctl','-D',data,'-m','immediate','-w','stop']);rmSync(dir,{recursive:true,force:true});}
},30_000);

test('the automatic refresh RPC checks the exact sources and group version under the production SQL contract',async()=>{
  const migration=readFileSync(join(import.meta.dir,'../supabase/migrations/20261213234245_common_memory_verified_refresh.sql'),'utf8');
  expect(COMMON_MEMORY_SQL).toContain(migration.trim());
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      grant usage on schema public to anon,authenticated,service_role;
      create function public.portmgr_is_member() returns boolean language sql stable as $$select false$$;
      create function public.portmgr_resolve_project_memory_id(p_memory_id text) returns text language sql as $$select p_memory_id$$;
      create table public.portmgr_project_memory_heads(memory_id text primary key,head_revision_id text);
      create table public.portmgr_project_memory_revisions(id text primary key,memory_id text,content_hash text);
      create table public.portmgr_project_memory_trash(memory_id text primary key,trashed_at timestamptz);
      grant select,update on public.portmgr_project_memory_heads to service_role;
      grant select on public.portmgr_project_memory_revisions,public.portmgr_project_memory_trash to service_role;
    `);
    await db.exec(COMMON_MEMORY_SQL);
    const heads=['source-a','source-b'].map(memoryId=>({memoryId,revisionId:crypto.randomUUID(),contentHash:'a'.repeat(64)}));
    for(const head of heads){
      await db.query('insert into public.portmgr_project_memory_heads values ($1,$2)',[head.memoryId,head.revisionId]);
      await db.query('insert into public.portmgr_project_memory_revisions values ($1,$2,$3)',[head.revisionId,head.memoryId,head.contentHash]);
    }
    const now=new Date().toISOString();
    const snapshot={id:crypto.randomUUID(),revision:1,name:'공유 절차',description:'',tags:[],categories:[],
      archived:false,entries:[],members:[],createdAt:now,updatedAt:now};
    const group=await portableCommonMemory(snapshot,snapshot);
    await db.query("select public.portmgr_write_common_memory($1,0,$2::jsonb,'fixture',$3)",
      [group.id,JSON.stringify(group),'b'.repeat(64)]);
    const next={...group,portableKnowledge:{...group.portableKnowledge!,current:{...snapshot,revision:2}}};
    const args=[group.id,JSON.stringify(next),'verified-refresh:'+'c'.repeat(64),'c'.repeat(64),JSON.stringify(heads)];
    const call="select public.portmgr_refresh_common_memory($1,1,$2::jsonb,$3,$4,$5::jsonb) as result";
    await db.exec('set role authenticated');
    await expect(db.query(call,args)).rejects.toThrow('permission denied');
    await db.exec('reset role; set role service_role');
    await db.query("update public.portmgr_project_memory_heads set head_revision_id='moved' where memory_id='source-b'");
    await expect(db.query(call,args)).rejects.toThrow('COMMON_MEMORY_SOURCE_CHANGED');
    expect((await db.query<{version:number}>("select version from public.portmgr_common_memories")).rows[0]!.version).toBe(1);
    await db.query("update public.portmgr_project_memory_heads set head_revision_id=$1 where memory_id='source-b'",[heads[1]!.revisionId]);
    const saved=await db.query<{result:{version:number}}>(call,args);
    expect(saved.rows[0]!.result.version).toBe(2);
    await db.query("update public.portmgr_project_memory_heads set head_revision_id='moved again' where memory_id='source-b'");
    expect((await db.query<{result:{replayed:boolean}}>(call,args)).rows[0]!.result.replayed).toBe(true);
    await expect(db.query(call,[...args.slice(0,2),'verified-refresh:'+'d'.repeat(64),...args.slice(3)])).rejects.toThrow('COMMON_MEMORY_VERSION_CHANGED');
    expect((await db.query<{count:number}>("select count(*)::int as count from public.portmgr_common_memory_operations")).rows[0]!.count).toBe(2);
  }finally{await db.close();}
},20_000);
