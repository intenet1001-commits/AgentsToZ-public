import {commonMemoryHash} from '../src/commonMemory';
import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCommonMemoryProjectManager,readCommonMemoryProjectRegistration} from '../common-memory-projects-server';
import {planCommonMemoryProjects} from '../src/commonMemoryProjects';
import {A,B} from './fixtures/common-memory/cloud';
const dirs:string[]=[];afterEach(()=>{for(const p of dirs.splice(0))rmSync(p,{recursive:true,force:true});});
const sources=[A,B].map((memoryId,i)=>({memoryId,revisionId:crypto.randomUUID(),contentHash:'a'.repeat(64),name:i?'Beta':'Alpha',githubUrl:'https://github.com/example/'+(i?'Beta':'Alpha')}));
function fixture(){const root=mkdtempSync(join(tmpdir(),'common-projects-'));dirs.push(root);const local:any[]=[];let clones=0,live=true;const cloud={version:1,scopeId:'b'.repeat(64),state:{goalVersion:1},projects:structuredClone(sources)};
  const deps={appDataDir:join(root,'private'),roots:async()=>[{workspaceRootId:'root_id',name:'작업 루트',path:root}],sources:async(id:string,kind?:'long-term-memory')=>kind?{...cloud,projects:cloud.projects.filter(project=>project.memoryId===id)}:cloud,inventory:async()=>local,lease:async<T>(_root:string,task:()=>Promise<T>)=>task(),clone:async(_url:string,path:string)=>{clones++;mkdirSync(join(path,'.git'),{recursive:true});},restore:async(path:string,m:any)=>{writeFileSync(join(path,'CORE.md'),m.memoryId);},register:async(_path:string,_name:string,id:string,memoryId:string,githubUrl:string)=>{local.push({id,memoryId,githubUrl,available:true});}};
  return {root,local,cloud,deps,manager:createCommonMemoryProjectManager(deps),clones:()=>clones,active:()=>{if(!live)throw Error('revoked');},revoke:()=>{live=false;},allow:()=>{live=true;}};
}
test('overlapping collection clones exactly one explicit member, retry never advances another and original identities survive',async()=>{const f=fixture(),plan=await f.manager.plan(A,'root_id'),id=crypto.randomUUID();expect(plan.members.map(m=>m.status)).toEqual(['missing','missing']);const first=await f.manager.add(plan,id,A);expect(first.outcomes.map(o=>o.state)).toEqual(['added','pending']);await f.manager.add(plan,id,A);expect(f.clones()).toBe(1);expect(readFileSync(join(f.root,'Alpha','CORE.md'),'utf8')).toBe(A);expect((await f.manager.status(id)).state).toBe('registered');await expect(f.manager.add(plan,id,B)).rejects.toThrow('다른 프로젝트');await f.manager.add(plan,crypto.randomUUID(),B);expect(f.clones()).toBe(2);expect((await f.manager.plan(A,'root_id')).members.every(m=>m.status==='present')).toBe(true);});
test('changed source head or group rejects the whole plan before materialization',async()=>{const f=fixture(),plan=await f.manager.plan(A,'root_id');f.cloud.projects[0]!.revisionId=crypto.randomUUID();await expect(f.manager.add(plan,crypto.randomUUID(),A)).rejects.toThrow('바뀌었습니다');expect(f.clones()).toBe(0);});
test('revoked before publication removes its unpublished stage; explicit retry clones and registers safely',async()=>{const f=fixture(),base=f.deps.clone;f.deps.clone=async(url,path)=>{await base(url,path);f.revoke();};const plan=await f.manager.plan(A,'root_id'),id=crypto.randomUUID();const first=await f.manager.add(plan,id,A,'phone',f.active);expect(first.outcomes[0]!.state).toBe('failed');expect(f.local).toHaveLength(0);f.allow();f.deps.clone=base;const next=await f.manager.add(plan,id,A,'phone',f.active);expect(next.outcomes[0]!.state).toBe('added');expect(f.clones()).toBe(2);});
test('a first attempt never adopts a preexisting folder even with a copied public plan fingerprint',async()=>{const f=fixture(),plan=await f.manager.plan(A,'root_id');mkdirSync(join(f.root,'Alpha','.git'),{recursive:true});writeFileSync(join(f.root,'Alpha','.git','agentstoz-common-project-receipt'),plan.planHash);writeFileSync(join(f.root,'Alpha','user.txt'),'keep');const result=await f.manager.add(plan,crypto.randomUUID(),A);expect(result.outcomes[0]!.state).toBe('failed');expect(f.clones()).toBe(0);expect(readFileSync(join(f.root,'Alpha','user.txt'),'utf8')).toBe('keep');});
test('same name is not identity; conflicting repository aliases and unavailable registrations never look missing',async()=>{const base={groupId:A,version:1,goalVersion:1,scopeId:'b'.repeat(64),workspaceRootId:'root',rootIdentity:'a'.repeat(64),sources,occupied:[]};const p=await planCommonMemoryProjects({...base,local:[{id:'local',memoryId:B,githubUrl:sources[0]!.githubUrl,available:true}]});expect(p.members[0]!.status).toBe('conflict');expect(p.members[1]!.status).toBe('present');const unavailable=await planCommonMemoryProjects({...base,local:[{id:'unknown',memoryId:null,githubUrl:null,available:false}]});expect(unavailable.members.every(m=>m.status==='unavailable')).toBe(true);});

test('source change after an owned clone retains files without registering a stale member',async()=>{const f=fixture(),base=f.deps.restore;f.deps.restore=async(path,member)=>{await base(path,member);f.cloud.projects[0]!.revisionId=crypto.randomUUID();};const p=await f.manager.plan(A,'root_id'),r=await f.manager.add(p,crypto.randomUUID(),A);expect(r.outcomes[0]!.state).toBe('failed');expect(f.clones()).toBe(1);expect(f.local).toHaveLength(0);expect(existsSync(join(f.root,'Alpha','CORE.md'))).toBe(true);});

test("client preview flags cannot report a missing project as already registered",async()=>{const f=fixture(),p=await f.manager.plan(A,"root_id");p.members[0]!.status="present";const {planHash,...body}=p;p.planHash=await commonMemoryHash(JSON.stringify(body));const r=await f.manager.add(p,crypto.randomUUID(),A);expect(r.complete).toBe(false);expect(r.outcomes[0]!.state).toBe("review-required");expect(f.clones()).toBe(0);});


test('a long-term memory plans only its own repository and rejects changed URLs or remote execution before cloning', async()=>{
  const f=fixture(),plan=await f.manager.plan(B,'root_id','long-term-memory');
  expect(plan.members.map(member=>member.memoryId)).toEqual([B]);
  expect(plan.members[0]?.githubUrl).toBe(sources[1]?.githubUrl);
  await expect(f.manager.add(plan,crypto.randomUUID(),B,'phone')).rejects.toThrow('호스트 앱');
  f.cloud.projects[1]!.githubUrl='https://github.com/example/changed';
  await expect(f.manager.add(plan,crypto.randomUUID(),B)).rejects.toThrow('바뀌었습니다');
  expect(f.clones()).toBe(0);
  expect(f.local).toHaveLength(0);
});

test('an unrelated missing checkout allows import while its known repositories and registered path remain reserved',async()=>{
  const f=fixture();
  const identify=async()=>{throw Error('missing checkout must not be inspected');};
  f.local.push(await readCommonMemoryProjectRegistration({id:'removed',folderPath:join(f.root,'Beta')},identify,'git'));
  f.local.push(await readCommonMemoryProjectRegistration({id:'other-root',folderPath:join(f.root,'Old'),githubUrl:'git@github.com:example/Other.git'},identify,'git'));
  expect(f.local.map(row=>row.folderMissing)).toEqual([true,true]);
  expect(f.local[1].repositoryAliases).toEqual(['https://github.com/example/Other']);
  const allowed=await f.manager.plan(A,'root_id','long-term-memory');
  expect(allowed.members[0]?.status).toBe('missing');
  const reserved=await f.manager.plan(B,'root_id','long-term-memory');
  expect(reserved.members[0]?.status).toBe('conflict');
  f.local[1].repositoryAliases.push(sources[0]!.githubUrl);
  const sameRepository=await f.manager.plan(A,'root_id','long-term-memory');
  expect(sameRepository.members[0]?.status).toBe('unavailable');
  expect(sameRepository.members[0]?.message).toContain('같은 GitHub 저장소');
  const first=await f.manager.add(allowed,crypto.randomUUID(),A);
  expect(first.outcomes[0]?.state).toBe('unavailable');
  expect(f.clones()).toBe(0);
});
