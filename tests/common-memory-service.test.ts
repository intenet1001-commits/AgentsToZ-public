import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync,existsSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createCommonMemoryService,installProjectCommonMemory,installProjectIntent} from '../common-memory-server';
import {__setProjectMemoryDurabilityFaultForTests} from '../src/projectMemoryDurability';
import {CommonCloud,A,B,C,gameEntry,iosEntry} from './fixtures/common-memory/cloud';
import {createCommonMemory} from '../src/commonMemory';
const dirs:string[]=[];afterEach(()=>{__setProjectMemoryDurabilityFaultForTests(null);for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
async function publish(service:ReturnType<typeof createCommonMemoryService>,sourceMemoryIds:string[],objective:string,entryId:string){let r=await service.action({operation:'create',groupId:crypto.randomUUID(),name:objective,goal:{objective,sdkModules:['common-memory-sdk']},sourceMemoryIds,requestId:crypto.randomUUID()});const inspect=await service.inspect(r.state.id),entry=inspect.sourceEntries.find(e=>e.entryId===entryId)!;r=await service.action({operation:'review',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID(),evidence:[entry],reason:'목표에 필요한 규칙',conditions:['프로젝트 조건 확인']});return service.action({operation:'publish',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID()});}
test('two clients share goal-specific groups and keep B evidence separate; recommendation reads head metadata only',async()=>{const cloud=new CommonCloud(),mac1=createCommonMemoryService(()=>cloud),mac2=createCommonMemoryService(()=>cloud),game=await publish(mac1,[A,B],'운전게임 조작',gameEntry),ios=await publish(mac2,[B,C],'SwiftUI 아이폰 네이티브 앱',iosEntry);expect((await mac2.list()).map(r=>r.state.id)).toContain(game.state.id);expect((await mac1.inspect(ios.state.id)).state.items[0]!.evidence[0]!.memoryId).toBe(B);cloud.queries=[];const rec=await mac2.recommend('SwiftUI 아이폰 네이티브 앱');expect(rec.recommendations[0]!.groupId).toBe(ios.state.id);expect(rec.recommendations[0]!.goal.sdkModules).toEqual(['common-memory-sdk']);expect(cloud.queries.filter(q=>q.table==='portmgr_project_memory_revisions').every(q=>!q.select.split(',').includes('content'))).toBe(true);expect(rec.selectionRequired).toBe(true);});
test('goal changes block new recall while pinned publications remain readable and can be restored only as review drafts',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),r=await publish(s,[B],'운전게임 운전 조작',gameEntry),revision=r.state.publication!.id;const changed=await s.action({operation:'configure',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID(),name:'아이폰',goal:{objective:'SwiftUI 아이폰 앱'},sourceMemoryIds:[B]});await expect(s.recall(r.state.id,'운전게임')).rejects.toThrow('검토');expect((await s.recall(r.state.id,'운전 조작',revision)).pinned).toBe(true);expect((await s.history(r.state.id))[0].revision_id).toBe(revision);const restored=await s.action({operation:'restore-draft',groupId:r.state.id,revisionId:revision,expectedVersion:changed.version,requestId:crypto.randomUUID()});expect(restored.state.items[0]!.state).toBe('needs-review');expect(restored.state.goalVersion).toBe(2);});
test('idempotent retry returns the committed result even after later edits; reordered fields do not conflict',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),r=await publish(s,[B],'운전게임',gameEntry),input={operation:'configure',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID(),name:'운전게임 v2',goal:r.state.goal,sourceMemoryIds:[B]};const saved=await s.action(input);await s.action({operation:'archive',groupId:r.state.id,expectedVersion:saved.version,requestId:crypto.randomUUID()});const retry=await s.action(Object.fromEntries(Object.entries(input).reverse()));expect(retry.replayed).toBe(true);expect(retry.committedVersion).toBe(saved.version);expect(retry.state.archived).toBe(true);await expect(s.action({...input,name:'different'})).rejects.toThrow('요청 ID');});
test('source change during publication fails atomically; stale goals and aliases cannot be silently recommended',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),r=await publish(s,[B],'운전게임',gameEntry),oldRevision=r.state.publication!.id;cloud.beforePublish=()=>cloud.source(B,`### 게임 조작\n<!-- memory-entry-id:${gameEntry} -->\n새 운전게임 규칙`);await expect(s.action({operation:'publish',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID()})).rejects.toThrow('원본');expect((await s.get(r.state.id)).state.publication!.id).toBe(oldRevision);const rec=await s.recommend('운전게임');expect(rec.recommendations).toHaveLength(0);expect(rec.blocked).toHaveLength(1);cloud.aliases.set(B,C);const unavailable=await s.inspect(r.state.id);expect(unavailable.ready).toBe(false);expect(unavailable.sourceWarning).toContain('계보');expect(unavailable.state.id).toBe(r.state.id);});
test('missing migration, cloud errors and future formats stop explicitly rather than returning empty groups',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud);cloud.error={code:'PGRST205'};await expect(s.list()).rejects.toThrow('업데이트');cloud.error={message:'network failed'};await expect(s.list()).rejects.toThrow('확인하지');cloud.error=null;const r=await publish(s,[B],'운전게임',gameEntry);cloud.tables.portmgr_common_memories![0].state.schemaVersion=2;await expect(s.list()).rejects.toThrow('형식');await expect(s.get(r.state.id)).rejects.toThrow('형식');});
test('actual reported application failure creates a review signal and a recall never creates one',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),r=await publish(s,[B],'운전게임',gameEntry),pub=r.state.publication!;await s.recall(r.state.id,'운전게임');expect((await s.inspect(r.state.id)).applications).toHaveLength(0);const application={id:crypto.randomUUID(),revisionId:pub.id,goalVersion:pub.goalVersion,itemIds:[pub.items[0]!.id],task:'게임 조작 검사',outcome:'failed',evidence:'프레임 전환에서 입력 누락 재현'};const report=await s.report(r.state.id,application);expect((await s.report(r.state.id,application)).id).toBe(report.id);const inspection=await s.inspect(r.state.id);expect(inspection.reviewSignals).toHaveLength(1);expect(inspection.applicationEvidence).toBe('reported-results');await expect(s.report(r.state.id,{...application,evidence:'different'})).rejects.toThrow('적용 기록 ID');});
test('a newly published revision cannot silently replace the publication chosen in a recommendation',async()=>{const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),r=await publish(s,[B],'운전게임',gameEntry),expected=[{groupId:r.state.id,revisionId:r.state.publication!.id,goalVersion:1}];expect(await s.selections([r.state.id],expected)).toEqual(expected);const next=await s.action({operation:'publish',groupId:r.state.id,expectedVersion:r.version,requestId:crypto.randomUUID()});expect(next.state.publication!.id).not.toBe(expected[0]!.revisionId);await expect(s.selections([r.state.id],expected)).rejects.toThrow('게시본이 바뀌었습니다');expect((await s.selections([r.state.id]))[0]!.revisionId).toBe(next.state.publication!.id);});
test('one operation keeps one cloud client, and identical IDs in a different cloud cannot replace a selected source',async()=>{const first=Object.assign(new CommonCloud(),{commonMemoryScope:'a'.repeat(64)}),second=Object.assign(new CommonCloud(),{commonMemoryScope:'b'.repeat(64)});let calls=0;const s=createCommonMemoryService(()=>++calls===1?first:second);const created=await s.action({operation:'create',groupId:crypto.randomUUID(),requestId:crypto.randomUUID(),name:'운전게임',goal:{objective:'운전게임'},sourceMemoryIds:[A,B]});expect(calls).toBe(1);expect(first.tables.portmgr_common_memories).toHaveLength(1);expect(second.tables.portmgr_common_memories).toHaveLength(0);const active=createCommonMemoryService(()=>first),published=await publish(active,[B],'운전게임',gameEntry),refs=await active.selections([published.state.id]);second.tables=structuredClone(first.tables);const other=createCommonMemoryService(()=>second);await expect(other.selections([published.state.id],refs)).rejects.toThrow('클라우드');await expect(other.recall(published.state.id,'운전게임',refs[0]!.revisionId,refs[0]!.scopeId)).rejects.toThrow('클라우드');await expect(other.action({operation:'archive',groupId:created.state.id,expectedVersion:created.version,requestId:crypto.randomUUID(),scopeId:created.scopeId})).rejects.toThrow('클라우드');});
test('copied rule and evidence preserve meaningful Markdown indentation and trailing spaces under the existing entry hash',async()=>{const cloud=new CommonCloud(),body='    const speed = 42;  ';cloud.source(B,`### 게임 조작\n<!-- memory-entry-id:${gameEntry} -->\n${body}`);const r=await publish(createCommonMemoryService(()=>cloud),[B],'운전게임',gameEntry);expect(r.state.items[0]!.rule).toBe(body);expect(r.state.items[0]!.evidence[0]!.excerpt).toBe(body);expect(r.state.items[0]!.evidence[0]!.contentHash).toHaveLength(32);});
function project(){const root=mkdtempSync(join(tmpdir(),'common-binding-'));dirs.push(root);mkdirSync(join(root,'.agent-memory'));writeFileSync(join(root,'.agent-memory/config.json'),JSON.stringify({schemaVersion:1,memoryId:A,sourcePath:'.agent-memory/CORE.md',agent:'codex',autoBackup:false}));writeFileSync(join(root,'.agent-memory/CORE.md'),'original authority\n');writeFileSync(join(root,'AGENTS.md'),'custom instruction\n');writeFileSync(join(root,'CLAUDE.md'),'other custom instruction\n');return root;}
const emptyRecall=async()=>({goal:{objective:'SwiftUI 아이폰'},revisionId:B,goalVersion:1,items:[]});
test('project connection preserves original memory and directives, replaces pins on explicit update, rejects all symlinks before writing',async()=>{const root=project(),input={root,scopeId:'cloud-hash',projectGoal:'아이폰 앱',selections:[{groupId:C,revisionId:B,goalVersion:1}],recall:emptyRecall};await installProjectCommonMemory(input);expect(readFileSync(join(root,'.agent-memory/CORE.md'),'utf8')).toBe('original authority\n');expect(readFileSync(join(root,'AGENTS.md'),'utf8')).toContain('custom instruction');await installProjectCommonMemory({...input,projectGoal:'새 목표',selections:[]});expect(JSON.parse(readFileSync(join(root,'.agent-memory/common-memory.json'),'utf8')).selections).toEqual([]);const old=readFileSync(join(root,'.agent-memory/COMMON-MEMORY.md'),'utf8');rmSync(join(root,'CLAUDE.md'));symlinkSync(join(root,'.agent-memory/CORE.md'),join(root,'CLAUDE.md'));await expect(installProjectCommonMemory(input)).rejects.toThrow();expect(readFileSync(join(root,'.agent-memory/COMMON-MEMORY.md'),'utf8')).toBe(old);});
test('a failed durable binding commit is resumable without re-running source selection or changing CORE',async()=>{const root=project(),input={root,scopeId:'cloud',projectGoal:'아이폰 앱',selections:[],recall:emptyRecall};let once=true;__setProjectMemoryDurabilityFaultForTests((phase,path)=>{if(once&&phase==='file'&&path.includes('COMMON-MEMORY.md')){once=false;throw Error('injected power loss');}});await expect(installProjectCommonMemory(input)).rejects.toThrow('power loss');expect(existsSync(join(root,'.agent-memory/common-memory-transaction.json'))).toBe(true);__setProjectMemoryDurabilityFaultForTests(null);await installProjectCommonMemory(input);expect(existsSync(join(root,'.agent-memory/common-memory-transaction.json'))).toBe(false);expect(readFileSync(join(root,'.agent-memory/CORE.md'),'utf8')).toBe('original authority\n');});
test('initial Git staging cannot publish the copied memory capsule or private project intent',async()=>{const root=project();expect(Bun.spawnSync(['git','init','-q'],{cwd:root}).exitCode).toBe(0);await installProjectCommonMemory({root,scopeId:'cloud',projectGoal:'private project goal',selections:[],recall:emptyRecall});installProjectIntent(root,'private project goal');expect(Bun.spawnSync(['git','add','-A'],{cwd:root}).exitCode).toBe(0);const staged=Bun.spawnSync(['git','ls-files'],{cwd:root}).stdout.toString();expect(staged).not.toContain('COMMON-MEMORY.md');expect(staged).not.toContain('common-memory.json');expect(staged).not.toContain('project-intent.json');expect(staged).toContain('.agent-memory/.gitignore');expect(staged).toContain('AGENTS.md');});

test('catalog hides retired aliases and archives, uses shared labels, and never selects original contents',async()=>{const cloud=Object.assign(new CommonCloud(),{commonMemoryScope:'a'.repeat(64)});cloud.tables.portmgr_project_memory_aliases!.push({alias_memory_id:A,canonical_memory_id:B});cloud.tables.portmgr_project_memory_trash!.push({memory_id:C});cloud.tables.portmgr_project_memory_labels!.push({memory_id:B,display_name:'공유 원본 이름'});const r=await createCommonMemoryService(()=>cloud).catalog();expect(r.sources.map(s=>s.memoryId)).toEqual([B]);expect(r.sources[0]!.name).toBe('공유 원본 이름');expect(cloud.queries.some(q=>q.select.split(',').includes('content'))).toBe(false);});
test('migration commits reject a changed cloud scope before the first RPC write',async()=>{const cloud=Object.assign(new CommonCloud(),{commonMemoryScope:'b'.repeat(64)}),service=createCommonMemoryService(()=>cloud),state=createCommonMemory({name:'scoped creation',goal:{objective:'bounded cloud'},sourceMemoryIds:[B]});await expect(service.commit(state,0,crypto.randomUUID(),'a'.repeat(64),'a'.repeat(64))).rejects.toMatchObject({code:'COMMON_MEMORY_SCOPE_CHANGED'});expect(cloud.tables.portmgr_common_memories).toHaveLength(0);});
test('large escaped valid rules retain exact full entries and a mobile page remains below the transfer budget',async()=>{const cloud=Object.assign(new CommonCloud(),{commonMemoryScope:'a'.repeat(64)}),body='"'.repeat(6000);cloud.source(B,Array.from({length:24},(_,i)=>`### 조건 ${i}\n<!-- memory-entry-id:${i.toString(16).padStart(24,'0')} -->\n${body}`).join('\n\n'));const s=createCommonMemoryService(()=>cloud);let g=await s.action({operation:'create',groupId:crypto.randomUUID(),requestId:crypto.randomUUID(),name:'큰 원본',goal:{objective:'인용문 조건 검증'},sourceMemoryIds:[B]});const entries=(await s.inspect(g.state.id)).sourceEntries;for(const e of entries.slice(0,7))g=await s.action({operation:'review',groupId:g.state.id,expectedVersion:g.version,requestId:crypto.randomUUID(),evidence:[e],reason:'이 목표의 인용문 조건',conditions:[]});g=await s.action({operation:'publish',groupId:g.state.id,expectedVersion:g.version,requestId:crypto.randomUUID()});const view=await s.inspect(g.state.id,0);expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(350_000);expect(view.sourceEntryCount).toBe(24);expect(view.nextOffset).toBe(view.sourceEntries.length);expect(view.state.items[0]!.evidence[0]!.excerpt).toBe('');expect((await s.readSource(g.state.id,B,entries[0]!.entryId,entries[0]!.contentHash,cloud.commonMemoryScope)).entry.excerpt).toBe(body);});

test('meta MCP named creation token writes unified cloud knowledge once and keeps membership separate from sources', async()=>{
  const {metaCommonMemoryMcpAction}=await import('../src/metaCommonMemoryMcp');
  const cloud=new CommonCloud(),service=createCommonMemoryService(()=>cloud);
  const args={name:'교통수단게임',expectedRevision:0,requestId:'ops-transport-games-common-20261012-01',assignments:[{portId:'fixture-A',expectedMemoryId:A,mode:'include'},{portId:'fixture-B',expectedMemoryId:B,mode:'include'}]};
  const request=metaCommonMemoryMcpAction('agentstoz_use_save_meta_common_memory',args,'fixture-controller')!.metaMemory;
  const projects:any[]=[{id:'fixture-A',memoryId:A,name:'A',state:'ready',category:''},{id:'fixture-B',memoryId:B,name:'B',state:'ready',category:''}];
  const saved=await service.knowledge(request,projects);
  expect(saved.state.portableKnowledge!.current.members.map(m=>m.memoryId).sort()).toEqual([A,B]);
  expect(saved.state.sourceMemoryIds).toEqual([]);
  expect((await service.knowledge(request,projects)).replayed).toBe(true);
  expect(cloud.tables.portmgr_common_memories).toHaveLength(1);
  await expect(service.knowledge({...request as any,name:'different'},projects)).rejects.toThrow('요청 ID');
  expect(cloud.tables.portmgr_common_memories).toHaveLength(1);
});

test('automatic update suggestions read revision metadata without bodies, writes or source merging',async()=>{
  const cloud=new CommonCloud(),s=createCommonMemoryService(()=>cloud),published=await publish(s,[A,B],'운전게임',gameEntry);
  cloud.queries.length=0;
  const before=JSON.stringify(cloud.tables.portmgr_common_memory_operations);
  expect((await s.updates()).updates[0]!.suggested).toBe(false);
  cloud.source(A,'new A rule');cloud.source(B,'new B rule');
  const changed=await s.updates();expect(changed.updates[0]!.changedCount).toBe(2);expect(changed.updates[0]!.suggested).toBe(true);
  expect(JSON.stringify(cloud.tables.portmgr_common_memory_operations)).toBe(before);
  expect(cloud.queries.some(q=>q.table==='portmgr_project_memory_revisions')).toBe(false);
  await s.action({operation:'archive',groupId:published.state.id,expectedVersion:published.version,requestId:crypto.randomUUID()});
  expect((await s.updates()).updates).toEqual([]);
});

const mirrorTitle = '공유한 검증 절차';
const oldMirror = '배포 직전에 Smoke 검사를 한 번 실행합니다.';
const newMirror = '배포 직전에 Smoke 검사와 복구 경로 검사를 실행합니다.';
const mirrorDocument = (body:string, section='Decisions') =>
  `## ${section}\n\n### ${mirrorTitle}\n<!-- memory-entry-id:${gameEntry} -->\n${body}\n`;

async function acceptedMirror() {
  const cloud = new CommonCloud();
  const service = createCommonMemoryService(() => cloud);
  cloud.source(A, mirrorDocument(oldMirror));
  cloud.source(B, mirrorDocument(oldMirror));
  const group = await service.knowledge({operation:'save',name:'배포 검증',expectedRevision:0,
    requestId:crypto.randomUUID(),assignments:[]},[]);
  const evidence = (await service.sources([A,B])).entries.map(({memoryId,revisionId,entryId,contentHash}) =>
    ({memoryId,revisionId,entryId,contentHash}));
  const proposal = await service.knowledge({operation:'propose-source-entry',memoryId:group.state.id,expectedRevision:1,
    requestId:crypto.randomUUID(),title:mirrorTitle,body:oldMirror,reason:'공유 검증 절차',category:'검증',conditions:[],evidence},[]);
  const entryId = proposal.state.portableKnowledge!.current.entries[0]!.id;
  const accepted = await service.knowledge({operation:'review-entries',memoryId:group.state.id,expectedRevision:2,
    requestId:crypto.randomUUID(),entryIds:[entryId],state:'active'},[]);
  return {cloud,service,groupId:group.state.id,entryId,accepted};
}

test('the scheduled page refreshes a confirmed verbatim rule once, with a stable ID and current evidence', async () => {
  const {cloud,service,groupId,entryId,accepted} = await acceptedMirror();
  const forged='verified-refresh:'+'a'.repeat(64);
  await expect(service.knowledge({operation:'save-entry',memoryId:groupId,
    expectedRevision:accepted.state.portableKnowledge!.current.revision,requestId:forged,
    title:'추가 규칙',body:'자동 저장을 흉내 낸 요청'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_INPUT_INVALID'});
  cloud.source(A, mirrorDocument(newMirror));
  await service.refreshVerifiedPage(0);
  expect((await service.get(groupId)).version).toBe(accepted.version);
  cloud.source(B, mirrorDocument(newMirror));
  await Promise.all([service.refreshVerifiedPage(0),createCommonMemoryService(()=>cloud).refreshVerifiedPage(0)]);
  const refreshed = await service.get(groupId);
  const entry = refreshed.state.portableKnowledge!.current.entries[0]!;
  const {readCommonTopicEvidence} = await import('../src/commonMemoryTopicEvidence');
  expect(refreshed.version).toBe(accepted.version+1);
  expect(entry.id).toBe(entryId);
  expect(readCommonTopicEvidence(entry.body).body).toBe(newMirror);
  expect(readCommonTopicEvidence(entry.body).evidence!.sources.map(s=>s.revisionId))
    .toEqual((await service.sources([A,B],false)).heads.map(h=>h.revisionId));
  expect((await service.knowledgeHistory(groupId)).filter(row=>row.operation==='verified-refresh')).toHaveLength(1);
  await service.refreshVerifiedPage(0);
  expect((await service.get(groupId)).version).toBe(refreshed.version);
});

test('contested, unavailable or concurrently replaced sources cannot change active common knowledge', async () => {
  const {cloud,service,groupId,accepted} = await acceptedMirror();
  cloud.source(A, mirrorDocument(newMirror,'Contested'));
  cloud.source(B, mirrorDocument(newMirror));
  expect(await service.refreshVerifiedKnowledge(groupId)).toEqual({updated:0});
  cloud.source(A, mirrorDocument(newMirror));
  cloud.beforePublish=()=>cloud.source(B, mirrorDocument('저장 직전 변경된 근거'));
  await expect(service.refreshVerifiedKnowledge(groupId)).rejects.toMatchObject({code:'COMMON_MEMORY_SOURCE_CHANGED'});
  cloud.beforePublish=null;
  cloud.aliases.set(B,C);
  await service.refreshVerifiedPage(0);
  expect((await service.get(groupId)).version).toBe(accepted.version);
});

test('a pending replacement is kept in review even if both original bodies later match', async () => {
  const {cloud,service,groupId,entryId,accepted} = await acceptedMirror();
  const evidence=(await service.sources([A,B])).entries.map(({memoryId,revisionId,entryId,contentHash})=>
    ({memoryId,revisionId,entryId,contentHash}));
  const proposed=await service.knowledge({operation:'propose-source-entry',memoryId:groupId,
    expectedRevision:accepted.state.portableKnowledge!.current.revision,requestId:crypto.randomUUID(),
    title:mirrorTitle,body:'교체 후보',reason:'조건을 다시 검토',category:'검증',conditions:[],supersedesEntryId:entryId,evidence},[]);
  cloud.source(A,mirrorDocument(newMirror));
  cloud.source(B,mirrorDocument(newMirror));
  await service.refreshVerifiedPage(0);
  expect((await service.get(groupId)).version).toBe(proposed.version);
});

test('an uncertain automatic refresh keeps its original receipt and does not submit another write',async()=>{
  const {cloud,service,groupId,accepted}=await acceptedMirror();
  cloud.source(A,mirrorDocument(newMirror));
  cloud.source(B,mirrorDocument(newMirror));
  let writes=0;
  const rpc=cloud.rpc.bind(cloud);
  cloud.rpc=(name,params)=>{
    if(name!=='portmgr_refresh_common_memory')return rpc(name,params);
    writes++;
    return {abortSignal:()=>Promise.reject(new Error('connection lost before the write receipt'))};
  };
  await expect(service.refreshVerifiedKnowledge(groupId)).rejects.toThrow('connection lost');
  expect(await service.refreshVerifiedKnowledge(groupId)).toEqual({updated:0,pending:true});
  expect(writes).toBe(1);
  expect((await service.get(groupId)).version).toBe(accepted.version);
});
