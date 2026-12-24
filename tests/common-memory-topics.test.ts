import {expect,test} from 'bun:test';
import {createCommonMemoryService,clearCommonMemoryServiceCaches} from '../common-memory-server';
import {parseMetaMemoryRequest} from '../src/metaCommonMemoryContract';
import {readCommonTopicEvidence,withCommonTopicEvidence} from '../src/commonMemoryTopicEvidence';
import {parseCommonMemoryRequest,commonMemoryOperationMutates} from '../src/commonMemoryRequest';
import {agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {CommonCloud,A,B,C,gameEntry} from './fixtures/common-memory/cloud';
async function fixture(){const cloud=Object.assign(new CommonCloud(),{commonMemoryScope:'a'.repeat(64)}),service=createCommonMemoryService(()=>cloud),group=await service.action({operation:'create',groupId:crypto.randomUUID(),requestId:crypto.randomUUID(),name:'게임 공통 규칙',goal:{objective:'게임 입력과 검증'},sourceMemoryIds:[A,B]});return {cloud,service,group};}
async function proposal(f:Awaited<ReturnType<typeof fixture>>,revision=0,title='게임 입력 검증',body='게임 입력은 실제 조작과 프레임 조건을 함께 검사한다.',extra:any={}){
 const refs=[];for(const memoryId of [A,B]){const read=await f.service.readCloudSource(memoryId);const entry=read.entries[0]!;refs.push({memoryId,revisionId:entry.revisionId,entryId:entry.entryId,contentHash:entry.contentHash});}
 const request=parseMetaMemoryRequest({operation:'propose-source-entry',memoryId:f.group.state.id,expectedRevision:revision,requestId:crypto.randomUUID(),title,body,reason:'두 원본의 게임 조작·물리 검증을 함께 살펴본 교훈',category:'게임',conditions:['각 게임의 실제 입력 조건을 확인한다.'],evidence:refs,...extra});
 return {request,saved:await f.service.knowledge(request,[])};
}
test('cloud discovery reads real entries across devices without local projects, AI calls, grouping or source writes',async()=>{
 const f=await fixture(),before=JSON.stringify(f.cloud.tables),result=await f.service.topicCandidates();expect(result.method).toBe('source-entry-topic-intersection');expect(result.semanticDecisionRequired).toBe(true);expect(result.checkedMemoryIds).toEqual([A,B,C]);const game=result.candidates.find(c=>c.key==='game')!;expect(game.sourceMemoryIds).toEqual([A,B]);expect(new Set(game.evidence.map(e=>e.memoryId)).size).toBe(2);expect(JSON.stringify(f.cloud.tables)).toBe(before);
 const draft=await f.service.workroomDraft('recommend',undefined,[{portId:'not-on-this-device',name:'Unregistered'}],f.cloud.commonMemoryScope),context=JSON.parse(draft.prompt.split('\n').at(-1)!);expect(context.cloudSources.map((s:any)=>s.memoryId)).toEqual([A,B,C]);expect(context.projects).toBeUndefined();expect(draft.prompt).toContain('read_cloud_common_memory_source');expect(draft.requiresUserSend).toBe(true);
});
test('evidence-backed candidate preserves multiple original revisions and remains inactive until human review',async()=>{
 const f=await fixture(),before=JSON.stringify(f.cloud.tables.portmgr_project_memory_revisions),{saved}=await proposal(f),entry=saved.state.portableKnowledge!.current.entries[0]!,view=readCommonTopicEvidence(entry.body);expect(entry.state).toBe('candidate');expect(view.body).toBe('게임 입력은 실제 조작과 프레임 조건을 함께 검사한다.');expect(view.evidence!.sources.map(s=>s.memoryId)).toEqual([A,B]);expect(view.evidence!.category).toBe('게임');expect(saved.state.portableKnowledge!.current.members).toEqual([]);expect(saved.state.sourceMemoryIds).toEqual([A,B]);expect(JSON.stringify(f.cloud.tables.portmgr_project_memory_revisions)).toBe(before);
 const accepted=await f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:1,requestId:'human-review',entryIds:[entry.id],state:'active'},[]);expect(accepted.state.portableKnowledge!.current.entries[0]!.state).toBe('active');expect(accepted.state.knowledgeSourceHeads!.map(h=>h.memoryId)).toEqual([A,B]);expect((await f.service.updates()).updates[0]!.suggested).toBe(false);
});
test('same content under a new request does not create another candidate; replay remains exact after source changes',async()=>{
 const f=await fixture(),{request,saved}=await proposal(f);await expect(f.service.knowledge({...request,expectedRevision:1,requestId:'another-request'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_DUPLICATE_PROPOSAL'});expect((await f.service.readKnowledge(f.group.state.id)).memory.entries).toHaveLength(1);f.cloud.source(A,'### 게임 규칙\n변경된 게임 원본');const replay=await f.service.knowledge(request,[]);expect(replay.replayed).toBe(true);expect(replay.committedVersion).toBe(saved.version);
});
test('stale cloud source or concurrent common-memory edit blocks approval without partially accepting',async()=>{
 const f=await fixture(),{saved}=await proposal(f),entry=saved.state.portableKnowledge!.current.entries[0]!,before=JSON.stringify(f.cloud.tables.portmgr_common_memories);f.cloud.source(A,'### 게임 규칙\n변경된 게임 원본');await expect(f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:1,requestId:'human-stale',entryIds:[entry.id],state:'active'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_SOURCE_CHANGED'});expect(JSON.stringify(f.cloud.tables.portmgr_common_memories)).toBe(before);
 await expect(f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:0,requestId:'human-cas-stale',entryIds:[entry.id],state:'active'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_VERSION_CHANGED'});
});
test('overlapping replacements cannot retire the same accepted entry twice; a reviewed replacement retains history',async()=>{
 const f=await fixture(),first=await proposal(f),id=first.saved.state.portableKnowledge!.current.entries[0]!.id;await f.service.knowledge({operation:'review-entry',memoryId:f.group.state.id,expectedRevision:1,requestId:'first-accept',entryId:id,state:'active'},[]);
 const second=await proposal(f,2,'게임 입력 개선','개선된 게임 입력 검증',{supersedesEntryId:id}),third=await proposal(f,3,'게임 입력 다른 개선','다른 게임 입력 검증',{supersedesEntryId:id}),ids=[second.saved.state.portableKnowledge!.current.entries.at(-1)!.id,third.saved.state.portableKnowledge!.current.entries.at(-1)!.id];
 await expect(f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:4,requestId:'overlap',entryIds:ids,state:'active'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_VERSION_CHANGED'});const accepted=await f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:4,requestId:'one-replacement',entryIds:[ids[0]],state:'active'},[]);expect(accepted.state.portableKnowledge!.current.entries.find(e=>e.id===id)!.state).toBe('superseded');expect(accepted.state.portableKnowledge!.current.entries.find(e=>e.id===ids[0])!.state).toBe('active');expect(accepted.state.portableKnowledge!.current.entries.find(e=>e.id===ids[1])!.state).toBe('candidate');
});
test('batch validation reads shared original bodies once and a large escaped single entry stays bounded',async()=>{
 const f=await fixture(),one=await proposal(f),two=await proposal(f,1,'게임 입력 두 번째','두 번째 게임 검증 원칙'),ids=[one.saved.state.portableKnowledge!.current.entries[0]!.id,two.saved.state.portableKnowledge!.current.entries[1]!.id];clearCommonMemoryServiceCaches();f.cloud.queries=[];await f.service.knowledge({operation:'review-entries',memoryId:f.group.state.id,expectedRevision:2,requestId:'batch',entryIds:ids,state:'active'},[]);expect(f.cloud.queries.filter(q=>q.table==='portmgr_project_memory_revisions'&&q.select.split(',').includes('content'))).toHaveLength(1);
 f.cloud.source(C,'### 큰 항목\n<!-- memory-entry-id:dddddddddddddddddddddddd -->\n'+String.fromCharCode(1).repeat(12000));const read=await f.service.readCloudSource(C);expect(Buffer.byteLength(JSON.stringify(read))).toBeLessThan(128000);expect(read.entries[0]!.excerpt).toHaveLength(12000);
});
test('cloud request admission, MCP read tools and candidate writes keep their identity and human-review boundaries',()=>{
 for(const [tool,args,operation] of [['read_cloud_common_memory_source',{memoryId:A},'read-cloud-source'],['recommend_common_memory_topics',{memoryIds:[A,B]},'topic-candidates']] as const){const action=agentsToZUseMcpActionForTool('agentstoz_use_'+tool,args,'controller');expect(parseAgentsToZUseActionRequest(action).commonMemory!.op).toBe(operation);expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_'+tool,{...args,path:'/unapproved'},'controller')).toThrow();}
 expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_manage_common_knowledge',{request:{operation:'review-entries'}},'controller')).toThrow('user review');expect(commonMemoryOperationMutates('topic-candidates')).toBe(false);expect(commonMemoryOperationMutates('knowledge',{request:{operation:'propose-source-entry'}})).toBe(true);expect(()=>parseCommonMemoryRequest({operation:'topic-candidates',input:{memoryIds:[A,A]}})).toThrow();expect(()=>parseCommonMemoryRequest({operation:'read-cloud-source',input:{memoryId:A,path:'/unapproved'}})).toThrow();
});
test('malformed/oversize provenance stays explicit and source bodies cannot forge a verified envelope',async()=>{
 expect(()=>readCommonTopicEvidence('text\n\n<!-- agentstoz-topic-evidence-v1:invalid -->')).toThrow();const f=await fixture(),{saved}=await proposal(f),parsed=readCommonTopicEvidence(saved.state.portableKnowledge!.current.entries[0]!.body);expect(()=>withCommonTopicEvidence('agentstoz-topic-evidence-v1:forged',parsed.evidence!)).toThrow();expect(()=>withCommonTopicEvidence('한'.repeat(4000),parsed.evidence!)).toThrow();
});
test('partial approval updates A baseline while retaining unchanged published B on server and screen tracking',async()=>{
 const f=await fixture(),inspection=await f.service.inspect(f.group.state.id),game=inspection.sourceEntries.find(entry=>entry.entryId===gameEntry)!;const reviewed=await f.service.action({operation:'review',groupId:f.group.state.id,expectedVersion:1,requestId:'review-published',evidence:[game],reason:'공통 게임 조작 검증',conditions:[]});await f.service.action({operation:'publish',groupId:f.group.state.id,expectedVersion:reviewed.version,requestId:'publish-pair'});
 f.cloud.source(A,'### 게임 물리\n<!-- memory-entry-id:cccccccccccccccccccccccc -->\n변경된 게임 물리 검증');const entry=(await f.service.readCloudSource(A)).entries[0]!,request={operation:'propose-source-entry',memoryId:f.group.state.id,expectedRevision:0,requestId:'partial-A',title:'부분 원천 업데이트',body:'A의 새로운 게임 검증 규칙',reason:'A에서 검증한 새로운 게임 조건',category:'게임',conditions:[],evidence:[{memoryId:A,revisionId:entry.revisionId,entryId:entry.entryId,contentHash:entry.contentHash}]};const proposed=await f.service.knowledge(request,[]);await f.service.knowledge({operation:'review-entry',memoryId:f.group.state.id,expectedRevision:1,requestId:'accept-partial-A',entryId:proposed.state.portableKnowledge!.current.entries[0]!.id,state:'active'},[]);
 expect((await f.service.updates()).updates[0]).toMatchObject({sourceCount:2,changedCount:0,unavailableCount:0,suggested:false});const view=await f.service.inspect(f.group.state.id,0),{commonMemoryTracking,commonMemoryUpdateAdvice}=await import('../src/commonMemoryFollowup');const tracking=commonMemoryTracking(view.state);expect(tracking.baseline.map(head=>head.memoryId).sort()).toEqual([A,B]);expect(commonMemoryUpdateAdvice({groupId:view.state.id,name:view.state.name,version:view.version,...tracking,heads:view.currentTrackedSourceHeads}).changedCount).toBe(0);
 f.cloud.source(A,'### 게임 물리\n<!-- memory-entry-id:cccccccccccccccccccccccc -->\n게시 전 새 게임 물리 검증');const current=await f.service.get(f.group.state.id),refreshed=await f.service.action({operation:'refresh',groupId:f.group.state.id,expectedVersion:current.version,requestId:'refresh-after-knowledge'});await f.service.action({operation:'publish',groupId:f.group.state.id,expectedVersion:refreshed.version,requestId:'publish-after-knowledge'});expect((await f.service.updates()).updates[0]!.changedCount).toBe(0);
});
test('approved cloud source C outside configured A+B remains tracked in updates, analysis and OPS drafts',async()=>{
 const f=await fixture(),entry=(await f.service.readCloudSource(C)).entries[0]!,saved=await f.service.knowledge({operation:'propose-source-entry',memoryId:f.group.state.id,expectedRevision:0,requestId:'source-C',title:'추가 클라우드 iOS 근거',body:'아이폰 사용자 동의 조건을 함께 검사한다.',reason:'클라우드의 추가 원천에서 확인한 조건',category:'모바일',conditions:[],evidence:[{memoryId:C,revisionId:entry.revisionId,entryId:entry.entryId,contentHash:entry.contentHash}]},[]);await f.service.knowledge({operation:'review-entry',memoryId:f.group.state.id,expectedRevision:1,requestId:'accept-C',entryId:saved.state.portableKnowledge!.current.entries[0]!.id,state:'active'},[]);
 expect((await f.service.get(f.group.state.id)).state.sourceMemoryIds).toEqual([A,B]);expect((await f.service.updates()).updates[0]).toMatchObject({sourceCount:3,changedCount:2});expect((await f.service.inspect(f.group.state.id,0,0,true)).sourceEntries.some(entry=>entry.memoryId===C)).toBe(true);const draft=await f.service.workroomDraft('update',f.group.state.id),context=JSON.parse(draft.prompt.split('\n').at(-1)!);expect(context.group.sourceMemoryIds).toEqual([A,B,C]);f.cloud.source(C,'### iOS 새 조건\n변경된 아이폰 권한 조건');const update=(await f.service.updates()).updates[0]!;expect(update.sourceCount).toBe(3);expect(update.changedCount).toBe(3);
});
test('approval refuses tracking a 33rd source before RPC and never drops earlier approved heads',async()=>{
 const f=await fixture(),entry=(await f.service.readCloudSource(C)).entries[0]!,saved=await f.service.knowledge({operation:'propose-source-entry',memoryId:f.group.state.id,expectedRevision:0,requestId:'bounded-C',title:'추가 iOS 원천',body:'추가 아이폰 권한 조건',reason:'검증한 추가 원천',category:'모바일',conditions:[],evidence:[{memoryId:C,revisionId:entry.revisionId,entryId:entry.entryId,contentHash:entry.contentHash}]},[]);const row=f.cloud.tables.portmgr_common_memories![0]!;row.state.knowledgeSourceHeads=Array.from({length:30},()=>{const memoryId=crypto.randomUUID(),revisionId=f.cloud.source(memoryId,'### 기존 원천\n기존 검토 규칙');const revision=f.cloud.tables.portmgr_project_memory_revisions!.find(revision=>revision.id===revisionId)!;return {memoryId,revisionId,contentHash:revision.content_hash};});const before=JSON.stringify(row.state),receipts=f.cloud.tables.portmgr_common_memory_operations!.length;await expect(f.service.knowledge({operation:'review-entry',memoryId:f.group.state.id,expectedRevision:1,requestId:'reject-33rd',entryId:saved.state.portableKnowledge!.current.entries[0]!.id,state:'active'},[])).rejects.toMatchObject({code:'COMMON_MEMORY_BUDGET_EXCEEDED'});expect(JSON.stringify(row.state)).toBe(before);expect(f.cloud.tables.portmgr_common_memory_operations!.length).toBe(receipts);
});
// A topic made by linking long-term memories ('직접 작성하기') tracks no sources. Its AI draft offers the linked memories
// as this draft's cloudSources (never saved as sources); a topic with neither gets a catalog page and still must not guess.
test('an update draft with no tracked sources reads the linked memories, without writing them as sources',async()=>{
 const cloud=Object.assign(new CommonCloud(),{commonMemoryScope:'a'.repeat(64)}),service=createCommonMemoryService(()=>cloud);
 const verified=new Map((await service.memoryTargets([A,B])).map(t=>[t.memoryId,t.name]));
 const linked=await service.knowledge(parseMetaMemoryRequest({operation:'save',requestId:crypto.randomUUID(),expectedRevision:0,name:'배포 공통',assignments:[{memoryId:A,mode:'include'},{memoryId:B,mode:'include'}]}),[],undefined,verified);
 const before=JSON.stringify(cloud.tables.portmgr_common_memories);
 const draft=await service.workroomDraft('update',linked.state.id,[],cloud.commonMemoryScope),context=JSON.parse(draft.prompt.split('\n').at(-1)!);
 expect(context.cloudSources.map((s:any)=>s.memoryId)).toEqual([A,B]);expect(context.cloudSources.map((s:any)=>s.name)).toEqual(['원본 A','원본 B']);
 expect(context.cloudSources.every((s:any)=>cloud.tables.portmgr_project_memory_heads!.some(h=>h.memory_id===s.memoryId&&h.head_revision_id===s.revisionId))).toBe(true);
 expect(context.group.sourceMemoryIds).toEqual([]);expect(context.group.useProjectMemoryIds).toEqual([A,B]);expect(context.sourceNextAfter).toBeNull();
 expect(draft.prompt).toContain('연결된 장기기억(cloudSources)을 원본으로 읽고');expect(draft.prompt).not.toContain('원본을 정하는 기준이 아닙니다');expect(draft.prompt).not.toContain('추측하지 마세요');
 expect(JSON.stringify(cloud.tables.portmgr_common_memories)).toBe(before);expect((await service.get(linked.state.id)).state.sourceMemoryIds).toEqual([]);
 // An archived linked memory is left out of the draft rather than failing it.
 cloud.tables.portmgr_project_memory_trash!.push({memory_id:B});clearCommonMemoryServiceCaches();
 expect(JSON.parse((await service.workroomDraft('update',linked.state.id,[],cloud.commonMemoryScope)).prompt.split('\n').at(-1)!).cloudSources.map((s:any)=>s.memoryId)).toEqual([A]);
 // With every linked memory archived there is nothing linked to read: it searches a catalog page and still must not guess,
 // instead of being told to read an empty cloudSources list.
 cloud.tables.portmgr_project_memory_trash!.push({memory_id:A});clearCommonMemoryServiceCaches();
 const deadLinks=await service.workroomDraft('update',linked.state.id,[],cloud.commonMemoryScope),deadContext=JSON.parse(deadLinks.prompt.split('\n').at(-1)!);
 expect(deadContext.cloudSources.map((s:any)=>s.memoryId)).toEqual([C]);expect(deadContext.group.useProjectMemoryIds).toEqual([A,B]);
 expect(deadLinks.prompt).not.toContain('연결된 장기기억(cloudSources)을 원본으로 읽고');expect(deadLinks.prompt).toContain('지금 읽을 수 없습니다');
 expect(deadLinks.prompt).toContain('list_common_memory_sources');expect(deadLinks.prompt).toContain('추측하지 마세요');
 cloud.tables.portmgr_project_memory_trash=cloud.tables.portmgr_project_memory_trash!.filter(r=>r.memory_id!==A);clearCommonMemoryServiceCaches();
 const empty=await service.knowledge(parseMetaMemoryRequest({operation:'save',requestId:crypto.randomUUID(),expectedRevision:0,name:'빈 주제',assignments:[]}),[]);
 const searched=await service.workroomDraft('update',empty.state.id,[],cloud.commonMemoryScope),searchContext=JSON.parse(searched.prompt.split('\n').at(-1)!);
 expect(searchContext.cloudSources.map((s:any)=>s.memoryId)).toEqual([A,C]);expect(searched.prompt).toContain('list_common_memory_sources');expect(searched.prompt).toContain('추측하지 마세요');
 // A topic that tracks sources keeps the deliberate split: the linked list is not the source criterion, and no catalog is attached.
 const f=await fixture(),tracked=await f.service.workroomDraft('update',f.group.state.id,[],f.cloud.commonMemoryScope);
 expect(JSON.parse(tracked.prompt.split('\n').at(-1)!).cloudSources).toEqual([]);expect(tracked.prompt).toContain('원본을 정하는 기준이 아닙니다');expect(tracked.prompt).toContain('추측하지 마세요');
});

test('an oversized unrelated entry cannot block exact source verification or approval', async () => {
  const f = await fixture(), groupId = f.group.state.id;
  const entryId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  const revisionId = f.cloud.source(A, [
    '### Oversized unrelated entry', '<!-- memory-entry-id:aaaaaaaaaaaaaaaaaaaaaaaa -->', 'x'.repeat(12_001),
    '', '### Verified project rule', `<!-- memory-entry-id:${entryId} -->`, 'Use a real event to verify the result.',
  ].join('\n'));
  const {parseProjectMemoryEntries} = await import('../src/projectMemoryRecall');
  const revision = f.cloud.tables.portmgr_project_memory_revisions!.find(row => row.id===revisionId)!;
  const parsed = parseProjectMemoryEntries(revision.content).find(entry=>entry.entryId===entryId)!;
  const {entry} = await f.service.readSource(groupId,A,entryId,parsed.contentVersionHash);
  const proposal = await f.service.knowledge({
    operation:'propose-source-entry',memoryId:groupId,requestId:crypto.randomUUID(),expectedRevision:0,
    title:'Verify the real event',body:'Use verified events for shared results.',reason:'Two projects use the same workflow.',
    category:'',conditions:[],evidence:[{memoryId:A,entryId,revisionId,contentHash:entry.contentHash}],
  },[]);
  const candidate = proposal.state.portableKnowledge!.current.entries[0]!;
  expect(candidate.state).toBe('candidate');
  const accepted = await f.service.knowledge({
    operation:'review-entry',memoryId:groupId,requestId:crypto.randomUUID(),expectedRevision:1,entryId:candidate.id,state:'active',
  },[]);
  expect(accepted.state.portableKnowledge!.current.entries[0]?.state).toBe('active');
  const oversized=parseProjectMemoryEntries(revision.content)[0]!;
  await expect(f.service.readSource(groupId,A,oversized.entryId,oversized.contentVersionHash)).rejects.toMatchObject({
    code:'COMMON_MEMORY_BUDGET_EXCEEDED',
  });
});
