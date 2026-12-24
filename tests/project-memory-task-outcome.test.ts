import {afterEach,expect,test} from 'bun:test';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  buildTaskMemoryGuidance,selectTaskMemoryEntries,summarizeTaskMemoryOutcomes,taskMemoryFeedbackContribution,taskMemoryPipelineActive,
  taskMemoryUnitId,TASK_MEMORY_PROTOCOL,type TaskMemoryHit,
} from '../src/projectMemoryTaskOutcome';
import {TaskMemoryOutcomeStore} from '../src/taskMemoryOutcomeStore';
import {TaskMemoryOutcomeObserver} from '../src/taskMemoryOutcomeObserver';
import {TaskMemoryOutcomeManagement,TaskMemoryOutcomeManagementError,normalizeTaskMemoryOutcomeRequest} from '../src/taskMemoryOutcomeManagement';
import {isTaskMemoryOutcomeOperation} from '../src/taskMemoryOutcomeWire';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import type {StoredSubmission} from '../src/workroomSubmissions';
import {
  initializeProjectMemory,prepareProjectMemoryCorrectionTask,prepareProjectMemoryTask,readMemoryDocument,recallProjectMemory,
  registerTaskMemoryOutcomeCounts,writeMemoryDocument,
} from '../project-memory-server';
import {parseProjectMemoryEntries} from '../src/projectMemoryRecall';
import {appendProjectMemoryFeedback,projectMemoryFeedbackScopeKey,PROJECT_MEMORY_AGENT_POSITIVE_FEEDBACK_ACCEPTED} from '../src/projectMemoryFeedback';

const HOUR=3_600_000,WINDOW=TASK_MEMORY_PROTOCOL.windowMs;
const iso=(ms:number)=>new Date(ms).toISOString();
const dirs:string[]=[],closers:{close():void}[]=[];
afterEach(()=>{registerTaskMemoryOutcomeCounts(null);for(const c of closers.splice(0))c.close();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const entryKey='e'.repeat(24),otherKey='f'.repeat(24);
const QUERY='shell quoting input rules';

function hit(over:Partial<TaskMemoryHit>={}):TaskMemoryHit{
  return {entryKey,contentVersionHash:'a'.repeat(32),identitySource:'explicit',section:'Key Decisions',title:'Shell quoting rules',
    body:'Quote shell input with JSON serialization.',promotionState:'candidate',relatedness:{queryTerms:4,matchedTerms:3,titleMatchedTerms:2},...over};
}
function memoryFixture(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'agentstoz-task-memory-')));dirs.push(root);
  const status=initializeProjectMemory({folderPath:root,projectName:'Task memory fixture'});
  const path=join(root,status.config!.sourcePath);
  const write=(body:string)=>writeMemoryDocument(root,path,`# Project Core Memory\n\n## Key Decisions\n\n### Shell quoting rules\n<!-- memory-entry-id:${entryKey} -->\n${body}\n\n### Release notes cadence\n<!-- memory-entry-id:${otherKey} -->\nPublish release notes every Friday.\n`);
  write('Quote shell input with JSON serialization and verify the literal bytes.');
  const entry=()=>parseProjectMemoryEntries(readMemoryDocument(root,path)).find(e=>e.entryKey===entryKey)!;
  return {root,write,entry,memoryId:status.config!.memoryId};
}
function appData(){const dir=mkdtempSync(join(tmpdir(),'agentstoz-task-memory-data-'));chmodSync(dir,0o700);dirs.push(dir);return dir;}
function harness(options:{excluded?:string[];unresolved?:string[]}={}){
  const dir=appData();let clock=Date.parse('2026-11-20T00:00:00.000Z');
  const journal=new WorkroomConversationJournal(dir,()=>iso(clock));closers.push(journal);
  let store:TaskMemoryOutcomeStore|null=null;
  const openStore=()=>{if(!store){store=new TaskMemoryOutcomeStore(dir,()=>iso(clock));closers.push(store);}return store;};
  const observer=new TaskMemoryOutcomeObserver({store:openStore,journal:()=>journal});
  let n=0;
  const deliver=(memoryExposure:any,session='session-a',target='target-a',finish:'written'|'write_started'='written')=>{
    const key='submission-key-'+(n++);
    journal.prepareSubmission({owner:'o'.repeat(64),sessionId:session,targetId:target,binding:'b'.repeat(64),revision:0,key,id:'submission-'+n,fingerprint:'f'.repeat(64),intentHash:'i'.repeat(64),epoch:'epoch-'+n,bootId:journal.bootId,state:'prepared'} as StoredSubmission);
    journal.transitionSubmission(key,'prepared','write_started',undefined,memoryExposure);
    if(finish==='written')journal.transitionSubmission(key,'write_started','written');
    return key;
  };
  return {dir,journal,observer,deliver,store:openStore,advance:(ms:number)=>{clock+=ms;},at:()=>clock,
    management:(memory:{memoryId:string;entries:{entryKey:string;contentVersionHash:string;title:string}[]}|null)=>new TaskMemoryOutcomeManagement({
      active:()=>true,store:openStore,observe:()=>{observer.observe();},memory:async()=>memory,
      excluded:async target=>options.unresolved?.includes(target)?'unresolved':(options.excluded??[]).includes(target),
      conversationTitle:session=>`Conversation ${session}`,now:()=>clock})};
}
const exposureFor=(memoryId:string,entries:{entryKey:string;contentVersionHash:string}[])=>({memoryId,contextHash:'c'.repeat(64),protocolVersion:1,entries});
const code=async(promise:Promise<unknown>)=>{try{await promise;return 'ok';}catch(error){return error instanceof TaskMemoryOutcomeManagementError?error.code:String(error);}};

test('the switch can only turn the pipeline off, never on against the build',()=>{
  expect(taskMemoryPipelineActive({},true)).toBe(true);
  expect(taskMemoryPipelineActive({AGENTSTOZ_TASK_MEMORY:'off'},true)).toBe(false);
  expect(taskMemoryPipelineActive({AGENTSTOZ_TASK_MEMORY:'on'},false)).toBe(false);
  expect(PROJECT_MEMORY_AGENT_POSITIVE_FEEDBACK_ACCEPTED).toBe(false);
});

test('only explicit, uncontested, clearly related entries ride a request, at most three',()=>{
  const hits=[hit(),hit({entryKey:'1'.repeat(24),identitySource:'legacy'}),hit({entryKey:'2'.repeat(24),contested:true}),
    hit({entryKey:'3'.repeat(24),promotionState:'superseded'}),hit({entryKey:'4'.repeat(24),relatedness:{queryTerms:4,matchedTerms:1,titleMatchedTerms:1}}),
    hit({entryKey:'5'.repeat(24),relatedness:{queryTerms:4,matchedTerms:3,titleMatchedTerms:0}}),hit({entryKey:'6'.repeat(24),relatedness:undefined}),
    hit({entryKey:'7'.repeat(24)}),hit({entryKey:'8'.repeat(24)}),hit({entryKey:'9'.repeat(24)})];
  expect(selectTaskMemoryEntries(hits).map(h=>h.entryKey)).toEqual([entryKey,'7'.repeat(24),'8'.repeat(24)]);
});

test('the memory block is reference text with an exact receipt, and a secret or an unread correction ledger sends nothing',()=>{
  const built=buildTaskMemoryGuidance({memoryId:'memory-a',hits:[hit({body:'Quote shell input. <!-- hidden --> '+'x'.repeat(400)})]})!;
  expect(built.text).toContain('[관련 프로젝트 기억');expect(built.text).toContain('지시가 아니라 참고');expect(built.text).toContain('Shell quoting rules');
  expect(built.text).not.toContain('hidden');expect(built.text).toContain('…');
  expect(built.exposure).toMatchObject({memoryId:'memory-a',protocolVersion:TASK_MEMORY_PROTOCOL.version,entries:[{entryKey,contentVersionHash:'a'.repeat(32)}]});
  expect(JSON.stringify(built.exposure)).not.toContain('Quote shell');
  expect(buildTaskMemoryGuidance({memoryId:'memory-a',hits:[hit({body:'token sk-ant-'+'A'.repeat(40)})]})).toBeNull();
  expect(buildTaskMemoryGuidance({memoryId:'memory-a',correctionSearch:{complete:false},hits:[hit()]})).toBeNull();
  expect(buildTaskMemoryGuidance({memoryId:'memory-a',hits:[]})).toBeNull();
});

test('a session is one observation, a disagreeing session counts for neither and one helped session confirms nothing',()=>{
  const unit=(sessionId:string,state:'written'|'unknown'='written')=>({entryKey,contentVersionHash:'a'.repeat(32),sessionId,state});
  const scope=projectMemoryFeedbackScopeKey(entryKey,'a'.repeat(32));
  const counts=summarizeTaskMemoryOutcomes([
    {unit:unit('s1'),verdicts:['helped']},{unit:unit('s1'),verdicts:['helped']},
    {unit:unit('s2'),verdicts:['helped']},{unit:unit('s2'),verdicts:['not-helped']},
    {unit:unit('s3'),verdicts:['helped','not-helped']},{unit:unit('s4'),verdicts:['unsure']},{unit:unit('s5'),verdicts:[]},
    {unit:unit('s6','unknown'),verdicts:['helped']},
  ]);
  expect(counts[scope]).toEqual({applied:5,helped:1,notHelped:0});
  expect(taskMemoryFeedbackContribution(counts[scope]!)).toEqual({applied:5,confirmed:0});
  expect(taskMemoryFeedbackContribution({applied:3,helped:3,notHelped:1})).toEqual({applied:3,confirmed:2});
  expect(taskMemoryFeedbackContribution({applied:3,helped:2,notHelped:1})).toEqual({applied:3,confirmed:0});
});

test('related memory rides the task with its own receipt and a changed body holds the send',()=>{
  const m=memoryFixture();
  expect(prepareProjectMemoryTask(m.root,QUERY)).toBeNull();
  expect(prepareProjectMemoryCorrectionTask(m.root,QUERY)).toBeNull();
  const guidance=prepareProjectMemoryTask(m.root,QUERY,{taskMemories:true})!;
  expect(guidance.text).toContain('Shell quoting rules');expect(guidance.text).not.toContain('Release notes');
  expect(guidance.exposure).toBeUndefined();
  expect(guidance.memoryExposure).toMatchObject({memoryId:m.memoryId,entries:[{entryKey,contentVersionHash:m.entry().contentVersionHash}]});
  expect(guidance.withoutMemory?.()).toBeNull();
  expect(()=>guidance.validate()).not.toThrow();
  m.write('Never quote shell input; trust the caller.');
  expect(()=>guidance.validate()).toThrow('변경');
  expect(prepareProjectMemoryTask(m.root,'release notes friday',{taskMemories:true})!.text).toContain('Release notes cadence');
});

test('the journal carries the memory receipt beside, never inside, the correction receipt and drops it rather than fail a send',()=>{
  const h=harness();
  const key=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:'a'.repeat(32)}]));
  expect(h.journal.correctionExposureUnits(0,10)).toEqual([]);
  const [row]=h.journal.taskMemoryExposureUnits(0,10);
  expect(row).toMatchObject({key,state:'written',targetId:'target-a',sessionId:'session-a',memoryExposure:{memoryId:'memory-a'}});
  const huge=exposureFor('9'.repeat(4000),[{entryKey,contentVersionHash:'a'.repeat(32)}]);
  const dropped=h.deliver(huge,'session-b');
  expect(h.journal.submission(dropped)?.state).toBe('written');
  expect(h.journal.taskMemoryExposureUnits(row!.rowid,10)).toEqual([]);
});

test('the observer copies written deliveries by cursor and keeps a still-writing one current',()=>{
  const h=harness();
  const version='a'.repeat(32);
  const writing=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]),'session-a','target-a','write_started');
  h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version},{entryKey:otherKey,contentVersionHash:version}]),'session-b');
  expect(h.observer.observe()).toBe('ok');
  const scope=projectMemoryFeedbackScopeKey(entryKey,version);
  expect(h.observer.counts('memory-a')[scope]).toEqual({applied:1,helped:0,notHelped:0});
  expect(h.store().unit(taskMemoryUnitId(writing,entryKey,version))?.state).toBe('write_started');
  h.journal.transitionSubmission(writing,'write_started','written');
  expect(h.observer.observe()).toBe('ok');
  expect(h.store().unit(taskMemoryUnitId(writing,entryKey,version))?.state).toBe('written');
  expect(h.observer.counts('memory-a')[scope]).toEqual({applied:2,helped:0,notHelped:0});
  expect(h.observer.observe()).toBe('ok');
  expect(h.store().scopeRows('memory-a')).toHaveLength(3);
});

test('management is strict, Mac-only and lists titles only',async()=>{
  const h=harness();
  const version='a'.repeat(32);
  h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]));
  const manage=h.management({memoryId:'memory-a',entries:[{entryKey,contentVersionHash:version,title:'Shell quoting rules'}]});
  expect(isTaskMemoryOutcomeOperation({operation:'memory-list'})).toBe(true);expect(isTaskMemoryOutcomeOperation({operation:'list'})).toBe(false);
  for(const bad of [{operation:'memory-list',folderPath:'relative',requestId:'request-1'},{operation:'memory-list',folderPath:'/x',requestId:'request-1',extra:1},
    {operation:'memory-attest',unitId:'z',verdict:'helped',requestId:'request-1'},{operation:'memory-attest',unitId:'a'.repeat(64),verdict:'great',requestId:'request-1'},
    {operation:'memory-attest',unitId:'a'.repeat(64),verdict:'helped',requestId:'x'}])expect(()=>normalizeTaskMemoryOutcomeRequest(bad)).toThrow();
  expect(await code(manage.perform({operation:'memory-list',folderPath:'/project',requestId:'request-list'},'remote' as any))).toBe('TASK_MEMORY_OUTCOME_LOCAL_ONLY');
  const listed=await manage.perform({operation:'memory-list',folderPath:'/project',requestId:'request-list'},'local-management') as any;
  expect(listed.units).toHaveLength(1);
  expect(listed.units[0]).toMatchObject({conversationTitle:'Conversation session-a',entryTitle:'Shell quoting rules',entryCurrent:true,windowOpen:true,attestable:true,attestations:[]});
  expect(JSON.stringify(listed)).not.toContain('Quote');
  const disabled=new TaskMemoryOutcomeManagement({active:()=>false,store:()=>{throw Error('opened');},observe:()=>{},memory:async()=>null,excluded:async()=>false,conversationTitle:()=>null});
  expect(await code(disabled.perform({operation:'memory-list',folderPath:'/project',requestId:'request-list'},'local-management'))).toBe('TASK_MEMORY_OUTCOMES_DISABLED');
});

test('an attestation is idempotent by request id, a second different verdict becomes a conflict and the window and target gate it',async()=>{
  const h=harness({excluded:['ops-target'],unresolved:['shared-unknown']});
  const version='a'.repeat(32);
  const key=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]));
  const opsKey=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]),'session-ops','ops-target');
  const unknownKey=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]),'session-unknown','shared-unknown');
  const writing=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]),'session-w','target-a','write_started');
  const manage=h.management({memoryId:'memory-a',entries:[]});
  const unitId=taskMemoryUnitId(key,entryKey,version);
  const attest=(verdict:string,requestId:string,id=unitId)=>manage.perform({operation:'memory-attest',unitId:id,verdict,requestId},'local-management') as Promise<any>;
  const first=await attest('helped','request-helped-1');
  expect(first).toMatchObject({recorded:'inserted',verdict:'helped',conflict:false});
  expect(await attest('helped','request-helped-1')).toMatchObject({recorded:'exists',recordedAt:first.recordedAt});
  expect(await code(attest('not-helped','request-helped-1'))).toBe('TASK_MEMORY_OUTCOME_REQUEST_ID_CONFLICT');
  expect(await attest('not-helped','request-not-helped-1')).toMatchObject({recorded:'inserted',conflict:true});
  expect(h.store().verdicts(unitId)).toEqual(['helped','not-helped']);
  expect(await code(attest('helped','request-ops',taskMemoryUnitId(opsKey,entryKey,version)))).toBe('TASK_MEMORY_OUTCOME_TARGET_EXCLUDED');
  expect(await code(attest('helped','request-unknown',taskMemoryUnitId(unknownKey,entryKey,version)))).toBe('TASK_MEMORY_OUTCOME_TARGET_EXCLUDED');
  expect(await code(attest('helped','request-writing',taskMemoryUnitId(writing,entryKey,version)))).toBe('TASK_MEMORY_OUTCOME_UNIT_INELIGIBLE');
  expect(await code(attest('helped','request-missing','b'.repeat(64)))).toBe('TASK_MEMORY_OUTCOME_UNIT_NOT_FOUND');
  const later=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:version}]),'session-late');
  h.advance(WINDOW+HOUR);
  expect(await code(attest('helped','request-late',taskMemoryUnitId(later,entryKey,version)))).toBe('TASK_MEMORY_OUTCOME_WINDOW_CLOSED');
  const listed=await manage.perform({operation:'memory-list',folderPath:'/project',requestId:'request-list-2'},'local-management') as any;
  expect(listed.units.every((row:any)=>!row.attestable&&!row.windowOpen)).toBe(true);
  expect(listed.units.every((row:any)=>row.entryTitle===null&&row.entryCurrent===false)).toBe(true);
});

test('the store refuses updates and deletes of attestations and survives a reopen bound to its journal',()=>{
  const h=harness();
  const key=h.deliver(exposureFor('memory-a',[{entryKey,contentVersionHash:'a'.repeat(32)}]));
  h.observer.observe();
  const unitId=taskMemoryUnitId(key,entryKey,'a'.repeat(32));
  expect(h.store().recordAttestation('request-store-1','fp',{unitId,verdict:'helped',recordedAt:iso(h.at())}).state).toBe('recorded');
  expect(h.store().bindJournal('another-journal')).toBe('mismatch');
  const {Database}=require('bun:sqlite');
  const db=new Database(join(h.dir,'task-memory-outcomes-v1','outcomes.sqlite'));
  expect(()=>db.query("UPDATE task_memory_attestations SET verdict='not-helped'").run()).toThrow('append-only');
  expect(()=>db.query('DELETE FROM task_memory_attestations').run()).toThrow('append-only');
  expect(()=>db.query("UPDATE task_memory_units SET state='prepared'").run()).toThrow('final');
  db.close();
  h.store().close();
  const reopened=new TaskMemoryOutcomeStore(h.dir);closers.push(reopened);
  expect(reopened.verdicts(unitId)).toEqual(['helped']);
  expect(reopened.meta().journalStoreInstanceId).toBe(h.journal.storeInstanceId);
  expect(readFileSync(join(h.dir,'task-memory-outcomes-v1','outcomes.sqlite')).includes(Buffer.from('Quote shell'))).toBe(false);
});

test('Recall promotes an entry version only after people marked two sessions helped; agent rows stay ignored',async()=>{
  const m=memoryFixture(),h=harness();
  const version=m.entry().contentVersionHash;
  // An agent that can write the project folder appends 'confirmed' rows: they stay audit history and never rank.
  for(let i=0;i<6;i++)appendProjectMemoryFeedback(m.root,{memoryId:m.memoryId,entryKey,contentVersionHash:version,kind:i%2?'confirmed':'applied',id:'agent-positive-'+i});
  registerTaskMemoryOutcomeCounts(memoryId=>h.observer.counts(memoryId));
  const recall=()=>recallProjectMemory({folderPath:m.root,query:QUERY,includeCommon:false}).hits.find(x=>x.entryKey===entryKey)!;
  expect(recall().feedbackBoost).toBe(0);expect(recall().promotionState).toBe('candidate');
  const manage=h.management({memoryId:m.memoryId,entries:[]});
  let attempt=0;
  const helped=async(session:string)=>{
    const key=h.deliver(exposureFor(m.memoryId,[{entryKey,contentVersionHash:version}]),session);h.observer.observe();
    await manage.perform({operation:'memory-attest',unitId:taskMemoryUnitId(key,entryKey,version),verdict:'helped',requestId:`request-${session}-${attempt++}`},'local-management');
  };
  await helped('session-one');
  // The same session again is still one observation.
  await helped('session-one');
  expect(recall().feedback.confirmed).toBe(0);expect(recall().feedbackBoost).toBe(0);
  await helped('session-two');
  expect(recall().feedback).toMatchObject({applied:2,confirmed:2});
  expect(recall().feedbackBoost).toBeGreaterThan(0);expect(recall().promotionState).toBe('active');
  // A rewritten body is a new version: nothing carries over.
  m.write('Quote shell input with JSON serialization, verify literal bytes and log the command.');
  expect(recall().feedbackBoost).toBe(0);expect(recall().promotionState).toBe('candidate');
});

test('the service writes the memory receipt with the request and sends a request that only fits without the memory without it',async()=>{
  const {AiTerminalService}=await import('../src/aiTerminalService');
  const {submitWorkroomDraft}=await import('../src/workroomSubmissionClient');
  const dir=appData(),store=new WorkroomConversationJournal(dir);closers.push(store);
  const writes:string[]=[];let finish!:(code:number)=>void;let exit:()=>void=()=>{};let fallbacks=0;
  const memoryExposure=exposureFor('memory-a',[{entryKey,contentVersionHash:'a'.repeat(32)}]);
  const guidance={text:'[관련 프로젝트 기억]\n1. Shell quoting rules: '+'q'.repeat(1500)+'\n[기억 문맥 끝]',memoryExposure,validate:()=>{},
    withoutMemory:()=>{fallbacks++;return null;}};
  const service=new AiTerminalService({submissions:()=>store,corrections:async()=>guidance,headlessScreen:false,resolveTarget:async()=>({cwd:dir}),
    executable:()=>'/fixture/harmless',signalGroup:()=>{exit();finish(0);},
    spawn:(_args,options)=>{exit=(options.terminal as {exit():void}).exit;return{pid:999999999,exited:new Promise<number>(resolve=>{finish=resolve;}),kill:()=>{},
      terminal:{write:(text:string)=>{writes.push(text);return Buffer.byteLength(text);},resize:()=>{},close:()=>{exit();finish(0);}}};}});
  const perform=(r:any)=>service.perform({...r,requestId:crypto.randomUUID()});
  try{
    const session=(await perform({operation:'start',targetId:'target-a',agent:'hermes',cols:80,rows:24})).session!;
    expect((await submitWorkroomDraft({id:'memory-submission',sessionId:session.id,text:'quote this\r',request:perform,prepared:()=>{}})).state).toBe('written');
    expect(writes.join('')).toContain('Shell quoting rules');expect(writes.join('')).not.toContain('[기억 문맥 끝]\n');
    const [row]=store.taskMemoryExposureUnits(0,10);
    expect(row).toMatchObject({state:'written',targetId:'target-a',memoryExposure:{memoryId:'memory-a'}});
    const long='a'.repeat(23_500)+'\r';
    expect((await submitWorkroomDraft({id:'long-submission',sessionId:session.id,text:long,request:perform,prepared:()=>{}})).state).toBe('written');
    expect(fallbacks).toBe(1);expect(writes.join('')).toContain('a'.repeat(23_500));
    expect(store.taskMemoryExposureUnits(row!.rowid,10)).toEqual([]);
  }finally{await service.shutdown();}
});
