import {afterEach,expect,test} from 'bun:test';
import {appendFileSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {AiTerminalService} from '../src/aiTerminalService';
import {createAgyWorkroomContext} from '../src/agyWorkroomContext';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {claudeInputChangesConversation,normalizeContextCommandRequest,runContextSessionCommand} from '../src/contextSessionCommand';
import {acknowledgeContextCommand,contextCommandAttempts} from '../src/contextSessionCommandClient';
import {WORKROOM_CONTEXT_SAVE_REFUSALS,type WorkroomSavedPurpose} from '../src/workroomSavedReceipt';
import {externalCodexCompactionBindings,prepareSavedCompaction,uniqueSavedCompactionBindings,type AutomaticCompactionBinding,type ExternalCodexCompactionBinding} from '../src/automaticSavedCompaction';
import type {WorkroomTurnSignals} from '../src/aiTerminalActivityTranscript';
import {automaticCompactionOutcomeView} from '../src/contextCommandOutcome';
import type {ClaudeCompaction} from '../src/contextCommandEvidence';
import type {MemorySaveSource} from '../src/memorySaveContract';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
async function fixture(agent:'claude'|'codex'|'hermes'|'agy'='claude',turnSignals?:WorkroomTurnSignals,pid=90000999){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'context-command-'))),journal=new WorkroomConversationJournal(root),writes:string[]=[];
  let capability:string|undefined,statusCommand:string|undefined;
  let now=1000,frame:(s:string)=>void=()=>{},saved=true,synced=true,afterSync=()=>{},end=()=>{},saveStartedAt:number|null=null;
  const purposes:(WorkroomSavedPurpose|undefined)[]=[];
  const service=new AiTerminalService({submissions:()=>journal,resolveTarget:async()=>({cwd:root}),executable:()=>'/fixture/'+agent,activityClock:()=>now,activitySampler:false,turnSignals,
    ...(agent==='agy'?{env:{...process.env,HOME:root},agentInstructionsAllowed:()=>false,observeAgyContext:async()=>({memoryId:'fixture-memory',active:()=>true})}:{}),
    verifySavedBeforeClose:async(_s,_id,_owner,purpose)=>{purposes.push(purpose);if(!saved)throw Error('save missing');return {startedAt:saveStartedAt??now};},verifyContextSync:async()=>{afterSync();if(!synced)throw Error('sync missing');},signalGroup:()=>end(),
    spawn:(args,options:any)=>{capability=options.env.AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY??options.env.AGENTSTOZ_AGY_OBSERVATION_CAPABILITY;
      if(agent==='agy')statusCommand=JSON.parse(args[args.indexOf('--settings')+1]??'{}').statusLine?.command;
      let exit!:(n:number)=>void;const exited=new Promise<number>(resolve=>{exit=resolve;});end=()=>{options.terminal.exit?.();exit(0);};frame=s=>options.terminal.data(null,new TextEncoder().encode(s));queueMicrotask(()=>frame('\x1b[2J\x1b[H'+(agent==='codex'?'› ':'❯ ')));return {pid,exited,kill:()=>exit(0),terminal:{write:(data:string)=>{writes.push(data);return Buffer.byteLength(data);},resize(){},close:()=>exit(0)}};}});
  cleanup.push(async()=>{await service.shutdown();journal.close();rmSync(root,{recursive:true,force:true});});
  const s=(await service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'fixture-project-001',agent,cols:80,rows:24})).session!;
  await Bun.sleep(10);now=10000;await service.sampleActivity();await service.sampleActivity();
  const request={operation:'context.execute' as const,sessionId:s.id,providerSessionId:s.id,command:'compact' as 'compact'|'clear',requestId:crypto.randomUUID(),saveRequestId:crypto.randomUUID(),inputRevision:0};
  return {root,service,writes,s,request,frame,purposes,capability,statusCommand,setNow:(value:number)=>{now=value;},missingSave:()=>{saved=false;},missingSync:()=>{synced=false;},changeWhileSync:()=>{afterSync=()=>{saved=false;};},
    /** The save this command relies on started before the conversation's latest turn. */ savedBeforeActivity:()=>{saveStartedAt=1;}};
}
test('native /compact is fixed, exactly bound, saved and synced, with an idempotent receipt',async()=>{
  const f=await fixture();expect(f.service.contextCommandBindings()[0]?.providerSessionId).toBe(f.s.id);
  expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});expect(f.writes).toEqual(['/compact','\r']);
  expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});expect(f.writes).toHaveLength(2);
  expect(await f.service.performContextCommand({operation:'context.receipt',sessionId:f.s.id,requestId:f.request.requestId})).toEqual({state:'written',sessionOpen:true});
});

test.skipIf(process.platform!=='darwin')('Antigravity requires high pressure in the exact saved Workroom and drops revoked observations',async()=>{
  const hook=Bun.spawn(['/bin/sleep','10']);
  cleanup.push(async()=>{hook.kill();await hook.exited;});
  const f=await fixture('agy',undefined,process.pid);
  const source:MemorySaveSource={agent:'agy',instanceId:'fixture',memoryId:'fixture-memory',policyEpoch:1,
    sessionId:'native-agy-session',turnId:'native-agy-turn',sourceDigest:'a'.repeat(64),startByte:0,endByte:200,completedAt:10_000,coverageKind:'complete-turn'};
  const native=join(f.root,'.gemini','antigravity-cli','brain',source.sessionId,'.system_generated','logs');
  const advertised=join(f.root,'.gemini','antigravity','brain',source.sessionId,'.system_generated','logs');
  mkdirSync(native,{recursive:true});writeFileSync(join(native,'transcript.jsonl'),'{}\n');
  const digest=createHash('sha256').update(native).digest('hex');
  const stop={id:f.s.id,processId:hook.pid,capturedAt:10_000};
  expect(await f.service.proveAgyWorkroomStop(stop,'wrong-capability',f.root)).toBeUndefined();
  const verified=await f.service.proveAgyWorkroomStop(stop,f.capability??null,f.root);
  expect(verified?.active()).toBe(true);
  verified!.bind(source,digest);
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  const observe=(usedPercent:number,extra:Record<string,unknown>={})=>{
    const status={product:'antigravity',agent_state:'idle',version:'1.5.18',conversation_id:source.sessionId,
      transcript_path:join(advertised,'transcript.jsonl'),model:{id:'fixture-model',effort:'low'},
      context_window:{context_window_size:1_000_000,current_usage:{input_tokens:850_000},used_percentage:usedPercent},...extra};
    expect(Bun.spawnSync(['/bin/sh','-c',f.statusCommand!],{env:{...process.env,HOME:f.root},stdin:Buffer.from(JSON.stringify(status))}).exitCode).toBe(0);
    f.setNow(Date.now());
  };
  observe(79.9);
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  // A real-time sample is used after a fresh Stop from the same session.
  const rebound=await f.service.proveAgyWorkroomStop({...stop,capturedAt:Date.now()},f.capability??null,f.root);
  rebound!.bind(source,digest);
  observe(85,{conversation_id:'other-native-agy'});
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  observe(85,{pending_input_count:1});
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  mkdirSync(advertised,{recursive:true});writeFileSync(join(advertised,'transcript.jsonl'),'{}\n');
  observe(85);
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  rmSync(join(advertised,'transcript.jsonl'));
  observe(85);
  const binding=f.service.turnCompactionBindings(f.s.targetId)[0]!;
  expect(binding).toMatchObject({providerSessionId:source.sessionId,sourceDigest:source.sourceDigest});
  let compactRecord:ClaudeCompaction|null=null;
  const proof={binding,startedAt:Date.now(),requestId:'postsave_agy_fixture',stillCurrent:()=>true,readResult:()=>compactRecord};
  expect(await f.service.compactAfterAutomaticSave({...proof,stillCurrent:()=>false})).toBe('rejected');
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('written');
  expect(f.writes).toEqual(['/compact','\r']);
  const outcome=()=>f.service.workroomAutomaticCompactionOutcome(f.s.id,f.s.targetId,null);
  expect(outcome()?.state).toBe('waiting');
  compactRecord={at:new Date().toISOString(),trigger:null,preTokens:null,postTokens:null};
  expect(outcome()).toMatchObject({state:'completed'});
  expect(automaticCompactionOutcomeView(outcome()!).text).toContain('감소 확인 안 됨');
  await f.service.perform({operation:'input',sessionId:f.s.id,requestId:crypto.randomUUID(),data:'follow up\r'});
  const followUp=await f.service.proveAgyWorkroomStop({...stop,capturedAt:Date.now()},f.capability??null,f.root);
  followUp!.bind({...source,turnId:'second-native-turn'},digest);
  observe(85); // A re-render of the old usage does not count.
  expect(outcome()).not.toHaveProperty('nextTurnUsage');
  const window={context_window_size:1_000_000,current_usage:{input_tokens:304_200},used_percentage:30.42};
  observe(30.42,{model:{id:'another-model',effort:'low'},context_window:window});
  expect(outcome()).not.toHaveProperty('nextTurnUsage');
  observe(30.42,{context_window:{...window,context_window_size:800_000}});
  expect(outcome()).not.toHaveProperty('nextTurnUsage');
  observe(30.42,{context_window:window});
  expect(outcome()).toMatchObject({nextTurnUsage:{beforePercent:85,afterPercent:30.42}});
  expect(automaticCompactionOutcomeView(outcome()!).text).toContain('85.00% → 30.42% (다음 응답 기준)');
  await f.service.perform({operation:'input',sessionId:f.s.id,requestId:crypto.randomUUID(),data:'third turn\r'});
  const third=await f.service.proveAgyWorkroomStop({...stop,capturedAt:Date.now()},f.capability??null,f.root);
  third!.bind({...source,turnId:'third-native-turn'},digest);
  observe(40,{context_window:{...window,current_usage:{input_tokens:400_000},used_percentage:40}});
  expect(outcome()).toMatchObject({nextTurnUsage:{beforePercent:85,afterPercent:30.42}});
  f.service.revokeAgyContexts(new Set(['fixture-memory']));
  expect(f.service.turnCompactionBindings(f.s.targetId)).toEqual([]);
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('rejected');
});

test.skipIf(process.platform!=='darwin')('Antigravity pressure observation preserves trust arguments and respects the account status line',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'agy-context-settings-')));
  try{
    const config=join(home,'.gemini','antigravity-cli');
    mkdirSync(config,{recursive:true});
    const trusted=['/qa/workspace'],args=['--settings',JSON.stringify({trustedWorkspaces:trusted})];
    const observer=createAgyWorkroomContext(args,{HOME:home});
    try{
      expect(observer).not.toBeNull();
      expect(JSON.parse(observer!.args[1]!)).toMatchObject({trustedWorkspaces:trusted,statusLine:{stack_with_default:true}});
      expect(observer!.read()).toBeNull();
      expect(args).toEqual(['--settings',JSON.stringify({trustedWorkspaces:trusted})]);
    }finally{observer?.close();}
    writeFileSync(join(config,'settings.json'),JSON.stringify({statusLine:{enabled:false}}));
    expect(createAgyWorkroomContext(args,{HOME:home})).toBeNull();
  }finally{rmSync(home,{recursive:true,force:true});}
});

test.skipIf(process.platform!=='darwin')('Hermes can compress only the exact saved conversation in its original idle Workroom',async()=>{
  const worker=Bun.spawn(['/bin/sleep','10'],{detached:true});
  cleanup.push(async()=>{worker.kill();await worker.exited;});
  const f=await fixture('hermes',undefined,process.pid);
  const reading={id:f.s.id,processGroup:worker.pid,capturedAt:10_000,promptTokens:52_000,contextLength:64_000};
  const bind=(value=reading,capability=f.capability??null)=>f.service.bindHermesCompaction(value,capability,f.s.targetId,f.root);
  expect(await bind(reading,'wrong-workroom-capability')).toBeUndefined();
  expect(await bind({...reading,processGroup:42})).toBeUndefined();
  expect(await bind({...reading,promptTokens:50_000})).toBeUndefined();
  const source:MemorySaveSource={agent:'hermes',instanceId:'fixture',memoryId:'fixture-memory',policyEpoch:1,
    sessionId:'native-hermes-session',turnId:'native-hermes-turn',sourceDigest:'a'.repeat(64),startByte:0,endByte:200,completedAt:10_000,coverageKind:'complete-turn'};
  (await bind())!(source);
  const [binding]=f.service.turnCompactionBindings(f.s.targetId);
  expect(binding).toMatchObject({providerSessionId:source.sessionId,sourceDigest:source.sourceDigest});
  let record:ClaudeCompaction|null=null;
  const proof={binding:binding!,startedAt:10_000,requestId:'postsave_hermes_fixture',stillCurrent:()=>true,readResult:()=>record};
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('written');
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('rejected');
  expect(f.writes).toEqual(['/compress','\r']);
  expect(f.service.workroomAutomaticCompactionOutcome(f.s.id,'different-project',null)).toBeUndefined();
  expect(f.service.workroomAutomaticCompactionOutcome(f.s.id,f.s.targetId,null)?.state).toBe('waiting');
  record={at:new Date(10_000).toISOString(),trigger:'manual',preTokens:null,postTokens:null};
  expect(f.service.workroomAutomaticCompactionOutcome(f.s.id,f.s.targetId,null)?.state).toBe('completed');
  await f.service.perform({operation:'input',sessionId:f.s.id,requestId:crypto.randomUUID(),data:'follow up\r'});
  expect(f.service.workroomAutomaticCompactionOutcome(f.s.id,f.s.targetId,null)).toBeUndefined();
});
test('automatic save can send only fixed /compact once to the unchanged bound Workroom',async()=>{
  const f=await fixture(),binding=f.service.automaticCompactionBindings()[0]!;
  let record:ClaudeCompaction|null=null;
  const proof={binding,startedAt:10000,requestId:'postsave_fixture_1',stillCurrent:()=>true,readResult:()=>record};
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('written');
  await f.service.compactAfterAutomaticSave(proof);
  expect(f.writes).toEqual(['/compact','\r']);
  expect(f.service.contextCommandBindings()[0]?.providerSessionId).toBe(binding.providerSessionId);
  expect(f.service.automaticCompactionOutcome(binding.sessionId,'different-conversation')).toBeUndefined();
  expect(f.service.automaticCompactionOutcome(binding.sessionId,binding.providerSessionId)?.state).toBe('waiting');
  record={at:new Date(10001).toISOString(),trigger:'manual',preTokens:84_000,postTokens:28_000};
  expect(f.service.workroomAutomaticCompactionOutcome(binding.sessionId,binding.targetId,null)).toBeUndefined();
  const measured=f.service.workroomAutomaticCompactionOutcome(binding.sessionId,binding.targetId,binding.providerSessionId);
  expect(measured?.state).toBe('completed');
  expect(automaticCompactionOutcomeView(measured!).text).toContain('84K → 28K');
  await f.service.perform({operation:'input',sessionId:binding.sessionId,requestId:crypto.randomUUID(),data:'follow up\r'});
  expect(f.service.automaticCompactionOutcome(binding.sessionId,binding.providerSessionId)).toEqual(measured);
  const g=await fixture(),stale={...proof,binding:g.service.automaticCompactionBindings()[0]!,startedAt:1};
  await expect(g.service.compactAfterAutomaticSave(stale)).rejects.toThrow();
  expect(g.writes).toEqual([]);
});

test('a later command cannot supply an automatic compaction result for an earlier request',async()=>{
  const f=await fixture(),binding=f.service.automaticCompactionBindings()[0]!;
  let record:ClaudeCompaction|null=null;
  const proof={binding,startedAt:10000,requestId:'postsave_fixture_later',stillCurrent:()=>true,readResult:()=>record};
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('written');
  await f.service.perform({operation:'input',sessionId:binding.sessionId,requestId:crypto.randomUUID(),data:'/compact\r'});
  record={at:new Date(10001).toISOString(),trigger:'manual',preTokens:80_000,postTokens:20_000};
  expect(f.service.automaticCompactionOutcome(binding.sessionId,binding.providerSessionId)?.state).toBe('unconfirmed');
});
test('a team save keeps each uniquely bound conversation eligible when a different conversation has two owners',()=>{
  const base={sessionId:'workroom-a',targetId:'project',providerSessionId:'claude-conversation',inputRevision:7};
  const ambiguous={...base,agent:'claude' as const};
  const orca={agent:'claude' as const,surface:'orca' as const,targetId:base.targetId,providerSessionId:base.providerSessionId,
    paneKey:'fixture-pane',worktreeId:'fixture-orca'};
  const second={...ambiguous,sessionId:'workroom-b',providerSessionId:'second-claude-conversation'};
  const hermes={...base,agent:'hermes' as const,sessionId:'workroom-hermes',providerSessionId:'hermes-conversation',
    sourceDigest:'a'.repeat(64),turnId:'hermes-turn',capturedAt:1000};
  const source=(agent:'claude'|'hermes',sessionId:string,coverageKind:MemorySaveSource['coverageKind']='complete-turn')=>{
    const binding={agent,sessionId,instanceId:'fixture',cwd:'/fixture',memoryId:'fixture-memory',policyEpoch:1};
    return {binding,path:'/fixture/session',transcriptRoot:'/fixture',source:{...binding,turnId:'turn',coverageKind,
      sourceDigest:'a'.repeat(64),completedAt:1000,startByte:0,endByte:10}};
  };
  const sources=[source('claude',base.providerSessionId),source('claude',second.providerSessionId),source('hermes',hermes.providerSessionId)];
  expect(uniqueSavedCompactionBindings([ambiguous,second,hermes],sources,'project')).toEqual([ambiguous,second,hermes]);
  expect(uniqueSavedCompactionBindings([ambiguous,orca,second,hermes],sources,'project')).toEqual([second,hermes]);
  expect(uniqueSavedCompactionBindings([hermes],[source('hermes',hermes.providerSessionId,'fragment')],'project')).toEqual([]);
  expect(uniqueSavedCompactionBindings([hermes],sources,'different-project')).toEqual([]);
});
test('post-save compaction requires fresh high pressure and the entire latest saved turn at the exact transcript end',async()=>{
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'saved-compaction-')));
  cleanup.push(async()=>rmSync(cwd,{recursive:true,force:true}));
  const path=join(cwd,'transcript.jsonl'),saved='original turn\n',now=Date.now();
  writeFileSync(path,saved);
  const binding={agent:'claude' as const,sessionId:'workroom-fixture',providerSessionId:'conversation-fixture',targetId:'target-fixture',inputRevision:7};
  const sourceBinding={agent:'claude' as const,instanceId:'fixture',sessionId:binding.providerSessionId,memoryId:'memory-fixture',policyEpoch:1,cwd};
  const source={...sourceBinding,turnId:'turn',startByte:0,endByte:Buffer.byteLength(saved),sourceDigest:'a'.repeat(64),
    completedAt:now-100,coverageKind:'complete-turn' as const};
  const snapshot={cwd,capturedAt:new Date(now).toISOString(),launchContext:{agentstozWorkroomSessionId:binding.sessionId},contextWindow:{used_percentage:89}};
  const input={sources:[{source,binding:sourceBinding,path,transcriptRoot:cwd}],bindings:[binding],targetId:binding.targetId,cwd,
    enabled:()=>true,snapshot:()=>snapshot,now:()=>now};
  expect(prepareSavedCompaction({...input,enabled:()=>false})).toBeNull();
  expect(prepareSavedCompaction({...input,now:()=>now+301_000})).toBeNull();
  snapshot.contextWindow.used_percentage=79;
  expect(prepareSavedCompaction(input)).toBeNull();
  snapshot.contextWindow.used_percentage=80;
  const proof=prepareSavedCompaction(input);
  expect(proof?.stillCurrent()).toBe(true);
  appendFileSync(path,'new unsaved turn\n');
  const boundary=(sessionId:string,trigger:string,at:number)=>JSON.stringify({type:'system',subtype:'compact_boundary',
    sessionId,timestamp:new Date(at).toISOString(),compactMetadata:{trigger,preTokens:80000,postTokens:20000}});
  appendFileSync(path,boundary(binding.providerSessionId,'manual',now-50)+'\n'+boundary(binding.providerSessionId,'auto',now)+'\n'
    +boundary('other-conversation','manual',now)+'\n'+boundary(binding.providerSessionId,'manual',now));
  expect(proof?.readResult(now)).toBeNull();
  appendFileSync(path,'\n');
  expect(proof?.readResult(now)).toMatchObject({trigger:'manual',preTokens:80000,postTokens:20000});
  expect(proof?.stillCurrent()).toBe(false);
  expect(prepareSavedCompaction(input)).toBeNull();
});
test('a Codex saved rollout needs exact Workroom ownership, current high usage and a matching compaction turn end',async()=>{
  const thread=crypto.randomUUID(),candidate=crypto.randomUUID(),now=10000;
  let pending:Awaited<ReturnType<WorkroomTurnSignals['poll']>>|undefined;
  let locked=true;
  const f=await fixture('codex',{forget(){},confirmCodexRollout:async()=>locked,
    poll:async()=>{const value=pending;pending=undefined;return value??{completions:[],bytes:0};}});
  const cwd=realpathSync(f.root),path=join(cwd,'rollout-'+thread+'.jsonl');
  const line=(type:string,payload:object,at=now)=>JSON.stringify({timestamp:new Date(at).toISOString(),type,payload})+'\n';
  const token=(used:number)=>line('event_msg',{type:'token_count',info:{last_token_usage:{total_tokens:used},model_context_window:1000}});
  const head=line('session_meta',{id:thread,cwd,timestamp:new Date(now).toISOString(),source:'cli'});
  const saveTurn=async(usageRows:string)=>{
    const turn=crypto.randomUUID();
    await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:f.s.id,data:'completed request\r'});
    writeFileSync(path,head+usageRows+line('event_msg',{type:'task_complete',turn_id:turn}));
    const {dev,ino,size,mtimeMs,ctimeMs}=lstatSync(path);
    const key=`codex:${turn}`;
    pending={bytes:0,completions:[{key,completedAt:now}],codexRollout:{path,key,dev,ino,size,mtimeMs,ctimeMs}};
    await f.service.sampleActivity();
    return turn;
  };
  const sourceBinding={agent:'codex' as const,instanceId:'fixture',sessionId:thread,memoryId:'memory-fixture',policyEpoch:1,cwd};
  const sources=(turnId:string,startByte=Buffer.byteLength(head))=>[
    {source:{...sourceBinding,turnId,startByte,endByte:lstatSync(path).size,sourceDigest:'b'.repeat(64),
      completedAt:now,coverageKind:'complete-turn' as const},binding:sourceBinding,path,transcriptRoot:cwd},
  ];
  const prepare=<B extends AutomaticCompactionBinding|ExternalCodexCompactionBinding>(bindings:readonly B[],turnId:string,startByte?:number)=>prepareSavedCompaction({
    sources:sources(turnId,startByte),
    bindings,targetId:f.s.targetId,cwd,enabled:()=>true,snapshot:()=>null,now:()=>now});
  const firstTurn=await saveTurn(token(799)),firstBinding=f.service.automaticCompactionBindings()[0]!;
  expect(prepare([firstBinding],firstTurn)).toBeNull();
  const external=(turn:string,owned:ReadonlySet<string>=new Set())=>externalCodexCompactionBindings(sources(turn),f.s.targetId,cwd,owned);
  expect(prepare(external(firstTurn),firstTurn)).toBeNull();
  const compacted=line('compacted',{replacement_history:[]});
  for(const usageRows of [
    token(950)+compacted,
    token(950)+compacted+token(799),
    token(950)+line('event_msg',{type:'token_count',info:null}),
  ]){
    const compactedTurn=await saveTurn(usageRows);
    expect(prepare(f.service.automaticCompactionBindings(),compactedTurn)).toBeNull();
  }
  const turn=await saveTurn(token(950)+compacted+token(800));
  const lastUsageOffset=Buffer.byteLength(head+token(950)+compacted);
  expect(f.service.contextCommandBindings()).toEqual([]);
  const binding=f.service.automaticCompactionBindings()[0]!;
  expect(binding).toMatchObject({agent:'codex',providerSessionId:thread});
  if(binding.agent!=='codex')throw Error('Codex binding expected');
  expect(prepare([firstBinding],firstTurn)).toBeNull();
  expect(prepare([binding],firstTurn)).toBeNull();
  expect(prepare([binding],turn,lastUsageOffset+Buffer.byteLength(token(800)))).toBeNull();
  expect(prepare([{...binding,rollout:{...binding.rollout,path:join(cwd,'other.jsonl')}}],turn)).toBeNull();
  const proof=prepare([binding],turn);
  expect(proof?.stillCurrent()).toBe(true);
  expect(external(turn,new Set([thread]))).toEqual([]);
  const externalProof=prepare(external(turn),turn);
  expect(externalProof?.stillCurrent()).toBe(true);
  expect(externalProof?.requestId).not.toBe(proof?.requestId);
  const writes=f.writes.length;
  locked=false;
  await expect(f.service.compactAfterAutomaticSave({...proof!,requestId:'auto_compact_'+crypto.randomUUID()}))
    .rejects.toThrow('압축을 건너뛰었습니다');
  expect(f.writes).toHaveLength(writes);
  locked=true;
  expect(await f.service.compactAfterAutomaticSave(proof!)).toBe('written');
  expect(f.writes.slice(-2)).toEqual(['/compact','\r']);
  appendFileSync(path,line('compacted',{replacement_history:'x'.repeat(600_000)})
    +line('event_msg',{type:'item_completed',thread_id:'other-thread',turn_id:candidate,item:{type:'ContextCompaction'}})
    +line('event_msg',{type:'task_complete',turn_id:candidate})
    +line('event_msg',{type:'item_completed',thread_id:thread,turn_id:candidate,item:{type:'ContextCompaction'}}));
  expect(proof?.readResult(now)).toBeNull();
  appendFileSync(path,line('event_msg',{type:'task_complete',turn_id:crypto.randomUUID()}));
  expect(proof?.readResult(now)).toBeNull();
  appendFileSync(path,line('event_msg',{type:'task_complete',turn_id:candidate}));
  expect(proof?.readResult(now)).toMatchObject({at:new Date(now).toISOString(),trigger:null});
  expect(externalProof?.readResult(now)).toMatchObject({at:new Date(now).toISOString(),trigger:null});
  expect(externalProof?.stillCurrent()).toBe(false);
});
for(const failure of ['save','sync','changed-save','draft','binding','revision','activity-after-save'] as const)test(`native command refuses ${failure} without a PTY write`,async()=>{
  const f=await fixture();
  if(failure==='save')f.missingSave();if(failure==='sync')f.missingSync();if(failure==='changed-save')f.changeWhileSync();if(failure==='activity-after-save')f.savedBeforeActivity();
  if(failure==='draft'){f.frame('\x1b[2J\x1b[H❯ unfinished');await Bun.sleep(5);}
  if(failure==='binding')f.request.providerSessionId=crypto.randomUUID();if(failure==='revision')f.request.inputRevision=10;
  const outcome=await f.service.performContextCommand(f.request).catch(()=>({state:'refused'}));
  expect(outcome.state).not.toBe('written');
  expect(f.writes).toEqual([]);
});
test('the context command checks only this conversation; closing still checks the whole project',async()=>{
  const f=await fixture();
  expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});
  expect(f.purposes).toEqual(['context','context']);
  // This conversation's own turn after the save started still refuses, in the context command's words.
  const g=await fixture();g.savedBeforeActivity();
  await expect(g.service.performContextCommand(g.request)).rejects.toThrow(WORKROOM_CONTEXT_SAVE_REFUSALS.changed);
  expect(g.writes).toEqual([]);
  await f.service.perform({operation:'close',requestId:crypto.randomUUID(),sessionId:f.s.id,memoryPolicy:'saved',saveRequestId:crypto.randomUUID()} as any);
  expect(f.purposes.at(-1)).toBe('close');
});
test('/clear starts a new conversation and invalidates the old context binding; replay does not clear twice',async()=>{
  const f=await fixture();f.request.command='clear';expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});
  expect(f.writes).toEqual(['/clear','\r']);expect(f.service.contextCommandBindings()).toEqual([]);
  expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});expect(f.writes).toHaveLength(2);
});
test('manually switching conversations also retires the old launch binding',async()=>{
  const f=await fixture();await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:f.s.id,data:'/clear\r'});
  expect(f.service.contextCommandBindings()).toEqual([]);
  expect(claudeInputChangesConversation('\r',{rows:['❯ /resume'],cursorRow:0})).toBe(true);
  expect(claudeInputChangesConversation('/compact\r')).toBe(false);
  expect(claudeInputChangesConversation('explain /clear\r')).toBe(false);
});
test('a closed Workroom refuses a new command, keeps an earlier answer, and reports that it is closed',async()=>{
  const f=await fixture();
  expect(await f.service.performContextCommand(f.request)).toEqual({state:'written'});
  expect(await f.service.performContextCommand({operation:'context.receipt',sessionId:f.s.id,requestId:f.request.requestId})).toEqual({state:'written',sessionOpen:true});
  await f.service.perform({operation:'close',requestId:crypto.randomUUID(),sessionId:f.s.id,memoryPolicy:'skip'} as any);
  await Bun.sleep(20);
  const receipt=await f.service.performContextCommand({operation:'context.receipt',sessionId:f.s.id,requestId:crypto.randomUUID()});
  expect(receipt).toMatchObject({state:'not-found',sessionOpen:false});
  const late=await f.service.performContextCommand({...f.request,requestId:crypto.randomUUID()});
  expect(late.state).toBe('rejected');expect(f.writes).toHaveLength(2);
});
test('a person releases an unconfirmed Workroom command only after that Workroom is closed',async()=>{
  const f=await fixture(),storage=new Map<string,string>(),realFetch=globalThis.fetch,realStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,writable:true,value:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>void storage.set(k,String(v)),removeItem:(k:string)=>void storage.delete(k)}});
  globalThis.fetch=(async(_path:string,init:RequestInit)=>Response.json(await f.service.performContextCommand(JSON.parse(String(init.body))))) as unknown as typeof fetch;
  cleanup.push(async()=>{globalThis.fetch=realFetch;if(realStorage)Object.defineProperty(globalThis,'localStorage',realStorage);else delete (globalThis as {localStorage?:unknown}).localStorage;});
  // A lost reply left this request's outcome unknown on the dock.
  const attempt={requestId:crypto.randomUUID(),sessionId:f.s.id,providerSessionId:f.s.id,command:'compact' as const};
  storage.set('agentstoz:context-command:pending:v1',JSON.stringify([attempt]));
  await expect(acknowledgeContextCommand(attempt)).rejects.toThrow('아직 열려 있어');
  expect(contextCommandAttempts()).toHaveLength(1);
  await f.service.perform({operation:'close',requestId:crypto.randomUUID(),sessionId:f.s.id,memoryPolicy:'skip'} as any);
  expect(await acknowledgeContextCommand(attempt)).toBe('closed');
  expect(contextCommandAttempts()).toHaveLength(0);
  expect(f.writes).toHaveLength(0);
});
test('wire requests cannot select arbitrary text, paths or commands',()=>{
  expect(()=>normalizeContextCommandRequest({operation:'context.execute',command:'clear; rm -rf'})).toThrow();
  expect(()=>normalizeContextCommandRequest({operation:'context.status',cwd:'/private'})).toThrow();
});
for(const fail of ['save','sync','execute'] as const)test(`combined action stops at ${fail} and never replays`,async()=>{
  const calls:string[]=[];
  await expect(runContextSessionCommand({binding:{providerSessionId:'provider-1',sessionId:'workroom-1',targetId:'project-1',inputRevision:0},command:'clear',requestId:'request-1'}, {
    save:async()=>{calls.push('save');return {state:fail==='save'?'unconfirmed':'saved',localSaved:fail!=='save'};},status:async()=>{throw Error('unexpected poll');},
    sync:async()=>{calls.push('sync');return {ok:fail!=='sync'};},execute:async()=>{calls.push('execute');return {state:'unknown'};},progress:()=>{},
  })).rejects.toThrow();
  expect(calls).toEqual(fail==='save'?['save']:fail==='sync'?['save','sync']:['save','sync','execute']);
});
