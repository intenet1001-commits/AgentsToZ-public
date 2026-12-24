import {createHash,randomUUID} from 'node:crypto';
import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PaseoAgent,PaseoAgentRespondToPermissionOptions,PaseoAgentTimelineEvent,PaseoAgentTimelineRefetchOptions,PaseoClient,PaseoWorkspaceAgentCreateOptions} from '@getpaseo/client';
import {AGENTSTOZ_USE_MCP_TOOLS,agentsToZUseMcpActionForTool,agentsToZUseMcpTimeoutMs} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {livePaseoQuestion} from '../src/livePaseoQuestion';
import type {PaseoLiveSession} from '../src/livePaseoDesktop';
import {createPaseoRemoteLauncher,readPaseoVoiceRoute} from '../src/paseoRemoteLauncher';
import {PASEO_LAUNCH_SCOPE,parsePaseoLaunchRequest} from '../src/paseoLaunchProtocol';
import {PASEO_LAUNCH_OWNER} from '../src/paseoQuestionChoice';
import {submissionKey,submissionOwnerDigest} from '../src/workroomSubmissions';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';

const target='project-registered',cwd='/srv/registered-project';
const route={serverId:'srv_remote_paseo',registrationId:'reg_approved',workspaceId:'wks_confirmed'};
const launchRequest={operation:'launch' as const,...route,requestId:'request-original',provider:'claude',
  model:'claude-sonnet',effort:'auto',instruction:'Review the architecture for a race condition'};
const receiptRequest={operation:'receipt' as const,...route,requestId:launchRequest.requestId};
const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0))close();});

type FixtureHistoryEntry={item:{type:string;text:string;clientMessageId?:string};turnId?:string;seqStart:number;seqEnd:number};
function fixture(catalog=[{id:launchRequest.model,provider:'claude',label:'Claude Sonnet',isDefault:true,
  thinkingOptions:[{id:'medium',label:'Medium'},{id:'high',label:'High'}]}]){
  const folder=realpathSync(mkdtempSync(join(tmpdir(),'atz-paseo-launch-')));
  cleanup.push(()=>rmSync(folder,{recursive:true,force:true}));
  writeFileSync(join(folder,'server-id'),'srv_local_paseo');
  writeFileSync(join(folder,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  const state={binding:'project-account-a',workspaceDir:cwd,launches:[] as PaseoWorkspaceAgentCreateOptions[],
    opens:[] as string[],disconnect:false,lostReply:false,changedDuringCatalog:false,changedAccountDuringCatalog:false,
    finish:{status:'idle',lastMessage:null as string|null},history:[] as FixtureHistoryEntry[],
    historyAgent:null as string|null,historyOlder:false,changedDuringHistory:false,
    olderHistory:null as FixtureHistoryEntry[]|null,pagingEpoch:null as string|null,pagingTailSeq:null as number|null,
    historyReads:[] as PaseoAgentTimelineRefetchOptions[],
    answers:[] as PaseoAgentRespondToPermissionOptions[],loseAnswer:false,beforeAnswer:undefined as (()=>Promise<void>)|undefined};
  const saved=new Map<string,{id:string;workspaceId:string;cwd:string;metadata:unknown;model:string;thinkingOptionId:string;
    provider?:string;options?:PaseoAgent['options'];activeTurn?:PaseoAgent['activeTurn'];pendingPermissions?:PaseoAgent['pendingPermissions']}>();
  const observers=new Set<(event:PaseoAgentTimelineEvent)=>void>();
  const host={...route,label:'Device 3',status:'online',enabled:true,
    metadata:{'agentstoz.workspaces':JSON.stringify({[route.workspaceId]:target})}};
  const directory={self:{serverId:'srv_local_paseo'},hosts:[host]};
  const handle=(id:string)=>({id,address:{agentId:id,serverId:route.serverId},current:()=>saved.get(id)??null,
    refresh:async()=>state.disconnect?Promise.reject(Error('transport closed')):{agent:saved.get(id)??null},
    respondToPermission:async(answer:PaseoAgentRespondToPermissionOptions)=>{
      state.answers.push(answer);
      await state.beforeAnswer?.();
      const row=saved.get(id)!;
      row.pendingPermissions=[];
      if(state.loseAnswer)throw Error('response socket closed');
      for(const receive of observers)receive({agentId:id,event:{type:'permission_resolved',provider:row.provider,
        requestId:answer.requestId,resolution:answer.response}} as PaseoAgentTimelineEvent);
    },
    waitForFinish:async()=>state.finish,timeline:{subscribe:(receive:(event:PaseoAgentTimelineEvent)=>void)=>{
      observers.add(receive);
      return Object.assign(()=>observers.delete(receive),{ready:Promise.resolve()});
    },refetch:async(options:PaseoAgentTimelineRefetchOptions)=>{
      if(state.changedDuringHistory)state.workspaceDir=cwd+'-changed';
      state.historyReads.push(options);
      const before=options.direction==='before';
      const entries=before?state.olderHistory??[]:state.history;
      const epoch=before?state.pagingEpoch??'epoch-one':'epoch-one';
      const startSeq=entries[0]?.seqStart,endSeq=entries.at(-1)?.seqEnd;
      const maxSeq=state.history.at(-1)?.seqEnd??0;
      return {agentId:state.historyAgent??id,entries,hasOlder:!before&&state.historyOlder,hasNewer:before,
        epoch,window:{maxSeq:options.limit===1?state.pagingTailSeq??maxSeq:maxSeq},
        startCursor:startSeq===undefined?null:{epoch,seq:startSeq},endCursor:endSeq===undefined?null:{epoch,seq:endSeq}};
    }}});
  const root={
    connect:async()=>{if(state.disconnect)throw Error('transport closed');},close:async()=>{},
    hosts:{list:async()=>directory,client:async(serverId:string)=>{
      state.opens.push(serverId);
      return {dispose:async()=>{},agents:{ref:handle},workspaces:{ref:(id:string)=>({
        refresh:async()=>({id,workspaceDirectory:state.workspaceDir,background:false,archivingAt:null}),
        agents:{create:async(options:PaseoWorkspaceAgentCreateOptions)=>{
          state.launches.push(options);
          const agentId=options.agentId!;
          const slash=options.config.provider.indexOf('/');
          saved.set(agentId,{id:agentId,workspaceId:id,cwd:state.workspaceDir,metadata:options.metadata,model:options.config.provider.slice(slash+1),
            provider:options.config.provider.slice(0,slash),options:options.config.options,thinkingOptionId:options.config.thinkingOptionId!});
          if(state.lostReply)throw Error('provider reply was lost');
          return handle(agentId);
        }},
      })},providers:{listModels:async(provider:string)=>{if(state.changedDuringCatalog)state.workspaceDir=cwd+'-different';
        if(state.changedAccountDuringCatalog)state.binding='project-account-b';
        return {provider,models:catalog};}},
      };
    }},
  } as unknown as PaseoClient;
  let journal=new WorkroomConversationJournal(folder);
  cleanup.unshift(()=>journal.close());
  const perform=createPaseoRemoteLauncher({home:folder,createClient:()=>root,journal:()=>journal});
  return {folder,state,directory,saved,journal:()=>journal,question:(session:PaseoLiveSession,input:{observe:true}|{questionRef:string;selections:number[]},allowed=()=>true)=>
    livePaseoQuestion({home:folder,createClient:()=>root,journal:()=>journal},session,target,input,allowed),restart(){journal.close();journal=new WorkroomConversationJournal(folder);},
    call:(request:unknown,project=target,voiceScope?:string)=>perform(project,parsePaseoLaunchRequest(request),async()=>state.binding,voiceScope)};
}

function linkedSession(agentId:string,provider:string):PaseoLiveSession{
  return {sessionId:route.serverId+':'+agentId,cwd,sourceAgent:'paseo',
    threadTitle:'Paseo · Existing conversation',clientLabel:'Paseo',surfaceKind:'desktop-app',surfaceLabel:'Paseo',surfaceDetail:'Device 3',
    modelId:null,modelName:null,windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,ageMs:0,state:'idle',
    paseo:{serverId:route.serverId,agentId,provider,status:'needs-answer',
      linked:{registrationId:route.registrationId,workspaceId:route.workspaceId,targetId:target,configuration:null}}};
}

test('a Live answer and a launch answer share the same durable write on the same active question',async()=>{
  const f=fixture();
  await f.call(launchRequest);
  const agentId=f.state.launches[0]!.agentId!,agent=f.saved.get(agentId)!;
  agent.activeTurn={turnId:'initial',startedAt:null};
  agent.pendingPermissions=[{id:'original-question',provider:'claude',kind:'question',name:'AskUserQuestion',
    input:{questions:[{header:'Format',question:'Which layout?',options:[{label:'List'},{label:'Table'}]}]}}];
  f.state.finish.status='permission';
  f.state.history=[{turnId:'initial',seqStart:1,seqEnd:1,item:{type:'user_message',clientMessageId:agentId,text:launchRequest.instruction}}];
  const session=linkedSession(agentId,'claude');
  const [launchQuestion,liveQuestion]=await Promise.all([f.call({...receiptRequest,operation:'result'}),f.question(session,{observe:true})]);
  if(!liveQuestion||!('questionRef' in liveQuestion))throw Error('Expected a current question');
  expect(launchQuestion).toMatchObject(liveQuestion);
  const answer={questionRef:liveQuestion.questionRef,selections:[2]};
  const request={...receiptRequest,operation:'answer',...answer};
  let entered!:()=>void,release!:()=>void;
  const sending=new Promise<void>(resolve=>{entered=resolve;});
  const held=new Promise<void>(resolve=>{release=resolve;});
  f.state.beforeAnswer=()=>{entered();return held;};
  const original=f.call(request);
  try{
    await Promise.race([sending,original.then(()=>{throw Error('The first response did not start a write');})]);
    expect(await f.question(session,answer)).toMatchObject({state:'answer-unconfirmed'});
    await expect(f.question(session,{...answer,selections:[1]})).rejects.toMatchObject({code:'PASEO_QUESTION_CONFLICT'});
    expect(f.state.answers).toHaveLength(1);
  }finally{release();}
  expect(await original).toMatchObject({state:'answered'});
  f.restart();
  expect(await f.question(session,answer)).toEqual({state:'answered',completed:true});
  expect(await f.call(request)).toMatchObject({state:'answered'});
  expect(f.state.answers).toHaveLength(1);
});

test('an uncertain answer from the previous launch receipt blocks a duplicate Live answer',async()=>{
  const f=fixture();
  await f.call(launchRequest);
  const agentId=f.state.launches[0]!.agentId!,agent=f.saved.get(agentId)!;
  const choices=[{header:'Format',question:'Which layout?',options:['List','Table']}];
  const question={id:'legacy-question',provider:'claude',kind:'question' as const,name:'AskUserQuestion',
    input:{questions:[{...choices[0],options:choices[0]!.options.map(label=>({label}))}]}};
  agent.activeTurn={turnId:'initial',startedAt:null};
  agent.pendingPermissions=[question];
  const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const launchFingerprint=f.state.launches[0]?.metadata?.['agentstoz.launch'];
  expect(launchFingerprint).toBeTruthy();
  const legacyRef=digest([launchFingerprint,'initial',question.id,question.provider,choices]);
  const legacyId=digest([launchRequest.requestId,legacyRef]);
  const owner='paseo-launch:local-profile',scope='paseo-remote-question-v1';
  const key=submissionKey({owner,scope,sessionId:agentId},legacyId);
  const journal=f.journal();
  const legacyBinding=digest([target,f.state.binding,'srv_local_paseo',route.serverId,route.registrationId,route.workspaceId,cwd]);
  journal.prepareSubmission({key,id:legacyId,owner:submissionOwnerDigest(owner),scope,sessionId:agentId,targetId:target,
    binding:legacyBinding,revision:0,fingerprint:legacyRef,intentHash:digest([2]),epoch:randomUUID(),bootId:journal.bootId,state:'prepared'});
  journal.transitionSubmission(key,'prepared','write_started');
  journal.transitionSubmission(key,'write_started','unknown');
  const launchAnswer={...receiptRequest,operation:'answer',questionRef:legacyRef,selections:[2]};
  expect(await f.call(launchAnswer)).toMatchObject({state:'answer-unconfirmed'});
  const session=linkedSession(agentId,'claude');
  const observed=await f.question(session,{observe:true});
  if(!observed||!('questionRef' in observed))throw Error('Expected a current question');
  expect(await f.question(session,{questionRef:observed.questionRef,selections:[2]})).toMatchObject({state:'answer-unconfirmed'});
  expect(f.state.answers).toHaveLength(0);
});

test('Live answers a question in an already open linked Paseo conversation without a launch receipt',async()=>{
  const f=fixture(),agentId='7010bf72-4fd2-4be9-ade3-1082bd823ca9';
  const agent={id:agentId,workspaceId:route.workspaceId,cwd,metadata:{},model:'claude-sonnet',thinkingOptionId:'medium',provider:'claude',
    activeTurn:{turnId:'an-existing-turn'},pendingPermissions:[{id:'original-question',provider:'claude',kind:'question',name:'AskUserQuestion',
      input:{questions:[{header:'Format',question:'Which layout?',options:[{label:'List'},{label:'Table'}]}]}}]} as unknown as NonNullable<ReturnType<typeof f.saved.get>>;
  f.saved.set(agentId,agent);
  const session=linkedSession(agentId,'claude');
  const result=await f.question(session,{observe:true});
  expect(result).toMatchObject({questions:[{question:'Which layout?',options:['List','Table']}]});
  if(!result||!('questionRef' in result))throw Error('Expected a current question');
  const answer={questionRef:result.questionRef,selections:[2]};

  f.state.workspaceDir=cwd+'-changed';
  expect(await f.question(session,answer)).toBeNull();
  f.state.workspaceDir=cwd;
  expect(await f.question(session,answer,()=>false)).toBeNull();
  expect(f.state.answers).toHaveLength(0);

  expect(await f.question(session,answer)).toEqual({state:'answered',completed:true});
  f.restart();
  expect(await f.question(session,answer)).toEqual({state:'answered',completed:true});
  expect(f.state.answers).toEqual([{requestId:'original-question',response:{behavior:'allow',updatedInput:{answers:{Format:'Table'}}}}]);
  expect(f.state.launches).toHaveLength(0);
});

describe('registered remote Paseo launches',()=>{
  test('only an explicit Codex Plan request sets plan_mode and the exact agent reports it on its receipt',async()=>{
    const f=fixture([{id:'gpt-6.2-sol',provider:'codex',label:'Codex',isDefault:true,thinkingOptions:[]}]);
    expect(()=>parsePaseoLaunchRequest({...launchRequest,planMode:true})).toThrow();
    const request={...launchRequest,provider:'codex',model:'gpt-6.2-sol'};
    expect(await f.call({...request,planMode:true})).toMatchObject({state:'created',planMode:true});
    expect(await f.call(receiptRequest)).toMatchObject({state:'created',planMode:true});
    expect(f.state.launches[0]?.config.options).toEqual({plan_mode:true});
    await expect(f.call(request)).rejects.toMatchObject({code:'PASEO_REQUEST_CONFLICT'});
    expect(await f.call({...request,requestId:'request-default'})).not.toHaveProperty('planMode');
    expect(f.state.launches[1]?.config.options).toBeUndefined();
  });
  test('the installed MCP tool forwards the exact project and rejects paths or provider overrides',()=>{
    const tool=AGENTSTOZ_USE_MCP_TOOLS.find(item=>item.name==='agentstoz_use_paseo_launch');
    expect(tool?.inputSchema).toMatchObject({required:['portId','request'],additionalProperties:false});
    const body=agentsToZUseMcpActionForTool(tool!.name,{portId:target,request:launchRequest},'registered-controller');
    expect(parseAgentsToZUseActionRequest(body)).toMatchObject({action:'paseo-launch',portId:target,paseoLaunch:launchRequest});
    expect(agentsToZUseMcpTimeoutMs(body)).toBeGreaterThan(90_000);
    expect(()=>agentsToZUseMcpActionForTool(tool!.name,{portId:target,request:{...launchRequest,cwd}},'registered-controller')).toThrow();
    expect(()=>parseAgentsToZUseActionRequest({...body,paseoLaunch:{...launchRequest,options:{bypass:true}}})).toThrow();
  });

  test('discovers only linked routes, reads their catalog, and launches one Claude agent with the chosen model and automatic effort',async()=>{
    const f=fixture();
    expect(await f.call({operation:'list'})).toEqual({routes:[{...route,name:'Device 3'}]});
    expect(await f.call({operation:'list'},'another-project')).toEqual({routes:[]});
    expect(f.state.opens).toEqual([]);
    expect(await f.call({operation:'models',...route,provider:'claude'})).toMatchObject({models:[{id:launchRequest.model}]});
    const resulting=await Promise.all([f.call(launchRequest),f.call(launchRequest)]);
    expect(resulting.every(result=>'state'in result&&result.state==='created')).toBe(true);
    expect(resulting[0]).toEqual(resulting[1]);
    expect(f.state.launches).toHaveLength(1);
    expect(f.state.launches[0]).toMatchObject({config:{provider:'claude/claude-sonnet',thinkingOptionId:'high'},
      prompt:launchRequest.instruction});
    expect(JSON.stringify(resulting)).not.toContain(cwd);
    await expect(f.call({...launchRequest,instruction:'A different request'})).rejects.toMatchObject({code:'PASEO_REQUEST_CONFLICT'});
    expect(f.state.launches).toHaveLength(1);
  });

  test('an automatic model launch uses a supported sibling of the remote default and preserves the original receipt',async()=>{
    const sonnet={id:'claude-sonnet-4-6',provider:'claude',label:'Sonnet 4.6',isDefault:true,thinkingOptions:[{id:'high',label:'High'}]};
    const opus={...sonnet,id:'claude-opus-4-6',label:'Opus 4.6',isDefault:false};
    const foreign={...opus,provider:'codex'};
    const f=fixture([foreign,opus,sonnet]);
    expect(await f.call({...launchRequest,model:'auto',effort:undefined})).toMatchObject({state:'created',model:opus.id,effort:'high'});
    expect(f.state.launches[0]?.config).toMatchObject({provider:'claude/'+opus.id,thinkingOptionId:'high'});
    expect(await f.call(receiptRequest)).toMatchObject({state:'created',model:opus.id});
    expect(f.state.launches).toHaveLength(1);
    const ambiguous=fixture([opus,{...sonnet,isDefault:false}]);
    await expect(ambiguous.call({...launchRequest,model:'auto'})).rejects.toMatchObject({code:'PASEO_MODEL_UNAVAILABLE'});
    expect(ambiguous.state.launches).toHaveLength(0);
  });

  test('remote automatic effort keeps the routine tier when the high-effort topic is explicitly excluded',async()=>{
    const thinkingOptions=[{id:'low',label:'Low'},{id:'high',label:'High'}];
    const f=fixture([
      {id:'claude-sonnet-4-6',provider:'claude',label:'Sonnet 4.6',isDefault:true,thinkingOptions},
      {id:'claude-opus-4-6',provider:'claude',label:'Opus 4.6',isDefault:false,thinkingOptions},
    ]);
    const request={...launchRequest,model:'auto',instruction:'동시성 문제는 아니고 오타만 고쳐줘'};
    expect(await f.call(request)).toMatchObject({state:'created',model:'claude-sonnet-4-6',effort:'low'});
    expect(f.state.launches.map(item=>item.config)).toEqual([{provider:'claude/claude-sonnet-4-6',thinkingOptionId:'low'}]);
  });

  test('a lost response is recovered on the same remote agent after a host restart without another dispatch',async()=>{
    const f=fixture();
    f.state.lostReply=true;
    expect(await f.call(launchRequest)).toMatchObject({state:'unconfirmed',requestId:launchRequest.requestId});
    f.restart();
    f.state.disconnect=true;
    expect(await f.call(receiptRequest)).toMatchObject({state:'unconfirmed'});
    f.state.disconnect=false;
    const result=await f.call(receiptRequest);
    expect(result).toMatchObject({state:'created',agentId:f.state.launches[0]?.agentId});
    expect(await f.call(launchRequest)).toEqual(result);
    expect(f.state.launches).toHaveLength(1);
    const agent=f.saved.get(f.state.launches[0]!.agentId!)!;
    agent.workspaceId='wks_other';
    expect(await f.call(receiptRequest)).toEqual({state:'unconfirmed',requestId:launchRequest.requestId});
  });

  test('only the original voice scope can recover a dispatched route after a sidecar restart',async()=>{
    const f=fixture(),scope='a'.repeat(64),otherScope='b'.repeat(64);
    f.state.lostReply=true;
    expect(await f.call(launchRequest,target,scope)).toMatchObject({state:'unconfirmed'});
    f.restart();
    expect(readPaseoVoiceRoute(f.journal(),launchRequest.requestId,otherScope)).toBeNull();
    expect(readPaseoVoiceRoute(f.journal(),'missing-request',scope)).toBeNull();
    expect(readPaseoVoiceRoute(f.journal(),launchRequest.requestId,scope)).toEqual({targetId:target,route});
    await expect(f.call(receiptRequest,target,otherScope)).rejects.toMatchObject({code:'PASEO_TARGET_CHANGED'});
    expect(await f.call(receiptRequest,target,scope)).toMatchObject({state:'created',agentId:f.state.launches[0]?.agentId});
    const withoutVoice={...launchRequest,requestId:'direct-mcp-request'};
    f.state.lostReply=false;
    expect(await f.call(withoutVoice)).toMatchObject({state:'created'});
    expect(readPaseoVoiceRoute(f.journal(),withoutVoice.requestId,scope)).toBeNull();
    expect(f.state.launches).toHaveLength(2);
  });

  test('reads only the original launch turn and does not turn idle or an unrelated message into completion',async()=>{
    const f=fixture(),request={...receiptRequest,operation:'result'};
    expect(await f.call(request)).toMatchObject({state:'not-found'});
    await f.call(launchRequest);
    const id=f.state.launches[0]!.agentId!;
    const input={turnId:'initial',seqStart:1,seqEnd:1,item:{type:'user_message',clientMessageId:id,text:launchRequest.instruction}};
    const reply={turnId:'initial',seqStart:2,seqEnd:2,item:{type:'assistant_message',text:'실제 완료 응답'}};
    f.state.history=[input];
    expect(await f.call(request)).toMatchObject({state:'created',resultState:'unconfirmed',completed:false});
    f.state.finish.status='permission';
    expect(await f.call(request)).toMatchObject({resultState:'needs-attention',completed:false});
    f.state.finish.status='timeout';
    expect(await f.call(request)).toMatchObject({resultState:'running',completed:false});
    f.state.finish.status='error';
    expect(await f.call(request)).toMatchObject({resultState:'failed',completed:false});
    f.state.finish={status:'idle',lastMessage:reply.item.text};
    f.state.history=[input,{...reply,turnId:'later'}];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.history=[{...input,item:{...input.item,text:'다른 지시'}},reply];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.history=[input,reply,{...input,turnId:'later',seqStart:3,seqEnd:3}];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.history=[input,reply];
    f.state.historyOlder=true;
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.historyOlder=false;
    f.state.historyAgent='different-agent';
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.historyAgent=null;
    f.restart();
    expect(await f.call(request)).toMatchObject({state:'created',requestId:launchRequest.requestId,agentId:id,
      resultState:'completed',completed:true,output:'실제 완료 응답'});
    f.state.changedDuringHistory=true;
    await expect(f.call(request)).rejects.toMatchObject({code:'PASEO_TARGET_CHANGED'});
    expect(f.state.launches).toHaveLength(1);
  });

  test('recovers a verified launch reply when a cold Paseo daemon rebuilds the timeline without turn IDs',async()=>{
    const f=fixture(),request={...receiptRequest,operation:'result'};
    await f.call(launchRequest);
    const id=f.state.launches[0]!.agentId!;
    const original='Verified first response';
    const prompt={seqStart:1,seqEnd:1,item:{type:'user_message',text:launchRequest.instruction}};
    const reply={seqStart:2,seqEnd:2,item:{type:'assistant_message',text:original}};
    const followup={seqStart:3,seqEnd:3,item:{type:'user_message',text:'Another turn'}};
    const later={seqStart:4,seqEnd:4,item:{type:'assistant_message',text:'Later reply'}};
    f.state.history=[prompt,reply];
    f.state.finish={status:'idle',lastMessage:original};
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.history=[{...prompt,turnId:'initial',item:{...prompt.item,clientMessageId:id}},{...reply,turnId:'initial'}];
    expect(await f.call(request)).toMatchObject({resultState:'completed',output:original});

    f.restart();
    f.state.history=[prompt,reply,followup,later];
    f.state.finish={status:'idle',lastMessage:null};
    expect(await f.call(request)).toMatchObject({agentId:id,resultState:'completed',output:original});
    f.state.history=[prompt,followup,{...later,item:{...later.item,text:original}}];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.history=[prompt,{...reply,turnId:'different-turn'},followup,later];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    expect(f.state.launches).toHaveLength(1);
  });

  test('recovers a verified original result after a follow-up and restart without saving its text',async()=>{
    const f=fixture(),request={...receiptRequest,operation:'result'};
    await f.call(launchRequest);
    const id=f.state.launches[0]!.agentId!;
    const original='Original private response';
    const followup='Later response';
    const input={turnId:'initial',seqStart:1,seqEnd:1,item:{type:'user_message',clientMessageId:id,text:launchRequest.instruction}};
    const reply={turnId:'initial',seqStart:2,seqEnd:2,item:{type:'assistant_message',text:original}};
    f.state.history=[input,reply];
    f.state.finish={status:'idle',lastMessage:original};
    expect(await f.call(request)).toMatchObject({resultState:'completed',output:original});
    const key=submissionKey({owner:PASEO_LAUNCH_OWNER,scope:PASEO_LAUNCH_SCOPE,sessionId:''},launchRequest.requestId);
    const stored=f.journal().submission(key);
    expect(stored?.paseoResult).toEqual({turnId:'initial',replyHash:createHash('sha256').update(JSON.stringify(original)).digest('hex')});
    expect(JSON.stringify(stored)).not.toContain(original);
    f.restart();
    const next={turnId:'later',seqStart:3,seqEnd:3,item:{type:'user_message',text:'Follow up'}};
    const nextReply={turnId:'later',seqStart:4,seqEnd:4,item:{type:'assistant_message',text:followup}};
    f.state.history=[input,reply,next,nextReply];
    f.state.finish={status:'idle',lastMessage:followup};
    expect(await f.call(request)).toMatchObject({agentId:id,resultState:'completed',output:original});
    f.state.history=[input,{...reply,item:{...reply.item,text:'Changed response'}},next,nextReply];
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    expect(f.state.launches).toHaveLength(1);
  });

  test('reads a long remote turn across pages and rejects an epoch change or a newer tail',async()=>{
    const f=fixture(),request={...receiptRequest,operation:'result'};
    await f.call(launchRequest);
    const id=f.state.launches[0]!.agentId!;
    const input={turnId:'initial',seqStart:1,seqEnd:1,item:{type:'user_message',clientMessageId:id,text:launchRequest.instruction}};
    const reply={turnId:'initial',seqStart:66,seqEnd:66,item:{type:'assistant_message',text:'완료 응답'}};
    f.state.historyOlder=true;
    f.state.olderHistory=[input];
    f.state.history=[...Array.from({length:63},(_,index)=>({turnId:'initial',seqStart:index+2,seqEnd:index+2,item:{type:'tool_call',text:''}})),reply];
    f.state.finish={status:'idle',lastMessage:reply.item.text};
    expect(await f.call(request)).toMatchObject({completed:true,output:reply.item.text});
    expect(f.state.historyReads).toEqual([
      {projection:'projected',direction:'tail',limit:64},
      {projection:'projected',direction:'before',limit:64,cursor:{epoch:'epoch-one',seq:2}},
      {projection:'projected',direction:'tail',limit:1},
    ]);
    f.state.pagingEpoch='replaced';
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.pagingEpoch=null;
    f.state.pagingTailSeq=67;
    expect(await f.call(request)).toMatchObject({resultState:'unconfirmed',completed:false});
    f.state.pagingTailSeq=null;
    const agent=f.saved.get(id)!;
    agent.provider='claude';agent.activeTurn={turnId:'initial',startedAt:null};
    agent.pendingPermissions=[{id:'permission-long',provider:'claude',kind:'question',name:'AskUserQuestion',
      input:{questions:[{header:'Format',question:'Which format?',options:[{label:'Table'},{label:'List'}]}]}}];
    f.state.finish.status='permission';
    const question=await f.call(request);
    expect(question).toMatchObject({resultState:'needs-attention',questions:[{question:'Which format?',options:['Table','List']}]});
    const answer={...request,operation:'answer',questionRef:'questionRef' in question?question.questionRef:null,selections:[2]};
    expect(await f.call(answer)).toMatchObject({state:'answered'});
    expect(f.state.answers).toHaveLength(1);
  });

  test.each([['claude',false],['claude',true],['codex',false]] as const)('answers a native %s question on the original Paseo turn once, including after restart (lost=%s)',async(provider,lost)=>{
    const f=fixture();
    await f.call(launchRequest);
    const id=f.state.launches[0]!.agentId!,agent=f.saved.get(id)!;
    agent.provider=provider;agent.activeTurn={turnId:'initial',startedAt:null};
    const question={id:'permission-abc',provider,kind:'question' as const,name:provider==='claude'?'AskUserQuestion':'request_user_input',
      input:{questions:[{header:'Format',question:'Which format?',options:[{label:'Table'},{label:'List'}]}]}};
    agent.pendingPermissions=[question];
    f.state.finish.status='permission';
    f.state.history=[{turnId:'initial',seqStart:1,seqEnd:1,item:{type:'user_message',clientMessageId:id,text:launchRequest.instruction}}];
    const result=await f.call({...receiptRequest,operation:'result'});
    expect(result).toMatchObject({resultState:'needs-attention',questions:[{question:'Which format?',options:['Table','List']}]});
    const request={...receiptRequest,operation:'answer',questionRef:'questionRef' in result?result.questionRef:null,selections:[2]};
    agent.pendingPermissions=[{...question,kind:'tool'}];
    await expect(f.call(request)).rejects.toMatchObject({code:'PASEO_QUESTION_CHANGED'});
    expect(f.state.answers).toEqual([]);
    agent.pendingPermissions=[question];
    await expect(f.call({...request,selections:[3]})).rejects.toMatchObject({code:'PASEO_QUESTION_CHANGED'});
    f.state.loseAnswer=lost;
    expect(await f.call(request)).toMatchObject({state:lost?'answer-unconfirmed':'answered',completed:false});
    f.restart();
    expect(await f.call(request)).toMatchObject({state:lost?'answer-unconfirmed':'answered',completed:false});
    await expect(f.call({...request,selections:[1]})).rejects.toMatchObject({code:'PASEO_QUESTION_CONFLICT'});
    expect(f.state.answers).toEqual([{requestId:'permission-abc',response:{behavior:'allow',updatedInput:{answers:{Format:'List'}}}}]);
  });

  test('an ambiguous route, permission change or workspace relocation prevents any launch',async()=>{
    const f=fixture();
    f.directory.hosts.push({...f.directory.hosts[0]!,registrationId:'reg_other'});
    await expect(f.call(launchRequest)).rejects.toMatchObject({code:'PASEO_TARGET_CHANGED'});
    expect(f.state.opens).toEqual([]);
    f.directory.hosts.pop();
    f.state.changedDuringCatalog=true;
    await expect(f.call(launchRequest)).rejects.toMatchObject({code:'PASEO_TARGET_CHANGED'});
    f.state.changedDuringCatalog=false;
    f.state.changedAccountDuringCatalog=true;
    await expect(f.call(launchRequest)).rejects.toMatchObject({code:'PASEO_TARGET_CHANGED'});
    expect(f.state.launches).toEqual([]);
  });
});

// 2026-12-13: a request may name Paseo's provider by the label Paseo shows (「Claude」); the daemon answers with its id.
test('a launch or catalog request takes Paseo\'s provider label as its id, and never another provider',()=>{
  for(const [given,id] of [['Claude','claude'],['CLAUDE','claude'],['Codex','codex'],['Oh My Pi','omp'],['OpenCode','opencode'],['claude','claude']] as const){
    expect((parsePaseoLaunchRequest({...launchRequest,provider:given}) as {provider:string}).provider).toBe(id);
    expect((parsePaseoLaunchRequest({operation:'models',...route,provider:given}) as {provider:string}).provider).toBe(id);
  }
  // A vendor's name is not one of Paseo's providers, and a name that is not an id stays invalid.
  expect((parsePaseoLaunchRequest({...launchRequest,provider:'Anthropic'}) as {provider:string}).provider).toBe('anthropic');
  for(const bad of ['Claude Code!','',' ',7])expect(()=>parsePaseoLaunchRequest({...launchRequest,provider:bad})).toThrow();
  expect((parsePaseoLaunchRequest({...launchRequest,provider:'Codex',planMode:true}) as {planMode?:true}).planMode).toBe(true);
});
