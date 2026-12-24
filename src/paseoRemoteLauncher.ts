import {createHash,randomUUID} from 'node:crypto';
import {isAbsolute,win32} from 'node:path';
import {createPaseoClient,type PaseoAgentHandle,type PaseoApi} from '@getpaseo/client';
import {PASEO_OPTION_ID,paseoLoopbackEndpoint,readPaseoLocalServerId} from './livePaseoDesktop';
import {hasLinkedPaseoRoute,linkedPaseoRoutes} from './livePaseoRemote';
import {PASEO_LAUNCH_SCOPE as SCOPE,PASEO_LAUNCH_TIMEOUT_MS,PaseoLaunchError,parsePaseoLaunchRequest,type PaseoLaunchRequest,type PaseoLaunchRoute} from './paseoLaunchProtocol';
import type {WorkroomConversationJournal} from './workroomConversationJournal';
import {classifyWorkroomEffort} from './workroomEffortPolicy';
import {submissionKey,submissionOwnerDigest,type StoredSubmission} from './workroomSubmissions';
import {preferredPaseoSiblingId} from '../templates/paseo-plugin/agentstoz-composer/shared/automaticConfiguration';
import {PASEO_LAUNCH_MARKER,PASEO_LAUNCH_OWNER as OWNER,paseoQuestionBinding,paseoQuestionChoice,paseoQuestionReceipt} from './paseoQuestionChoice';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const launchKey=(id:string)=>submissionKey({owner:OWNER,scope:SCOPE,sessionId:''},id);
const voiceScopePattern=/^[a-f0-9]{64}$/;

export function readPaseoVoiceRoute(journal:WorkroomConversationJournal,id:string,scopeDigest:string):{targetId:string;route:PaseoLaunchRoute}|null{
  if(!voiceScopePattern.test(scopeDigest))return null;
  const row=journal.submission(launchKey(id)),voice=row?.paseoVoiceRoute;
  if(!row||row.id!==id||row.scope!==SCOPE||row.state==='prepared'||row.state==='rejected'
    ||!voice||voice.scopeDigest!==scopeDigest)return null;
  try{
    const input=parsePaseoLaunchRequest({...voice.route,operation:'receipt',requestId:id});
    if(input.operation!=='receipt')return null;
    const {serverId,registrationId,workspaceId}=input;
    return {targetId:row.targetId,route:{serverId,registrationId,workspaceId}};
  }catch{return null;}
}

const option=(value:unknown):value is string=>typeof value==='string'&&PASEO_OPTION_ID.test(value);
const label=(value:string)=>value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,100);

/** Page back from one stable tail so a long tool sequence cannot hide the original prompt. */
async function readLaunchHistory(handle:PaseoAgentHandle,active:()=>boolean){
  const options={projection:'projected',limit:64} as const;
  let page=await handle.timeline.refetch({...options,direction:'tail'});
  const usable=(value:typeof page)=>active()&&value.agentId===handle.id&&!value.error&&!value.gap&&!value.staleCursor;
  if(!usable(page)||page.hasNewer)return null;
  const entries=[...page.entries];
  if(!page.hasOlder)return entries;
  const {epoch,window}=page;
  const head=window?.maxSeq;
  if(!Number.isSafeInteger(head))return null;
  for(let pages=1;page.hasOlder&&pages<4;pages++){
    const cursor=page.startCursor;
    if(!cursor||cursor.epoch!==epoch)return null;
    page=await handle.timeline.refetch({...options,direction:'before',cursor});
    if(!usable(page)||page.epoch!==epoch||page.window?.maxSeq!==head||page.reset||!page.hasNewer||!page.entries.length
      ||!page.startCursor||page.startCursor.epoch!==epoch||page.startCursor.seq>=cursor.seq
      ||page.endCursor?.epoch!==epoch||page.endCursor.seq!==cursor.seq-1
      ||page.entries.some(entry=>entry.seqStart>=cursor.seq))return null;
    entries.unshift(...page.entries);
  }
  if(page.hasOlder)return null;
  const latest=await handle.timeline.refetch({...options,direction:'tail',limit:1});
  return usable(latest)&&!latest.hasNewer&&latest.epoch===epoch&&latest.window?.maxSeq===head?entries:null;
}

function accepted(handle:PaseoAgentHandle,row:StoredSubmission,serverId:string,workspaceId:string,cwd:string){
  const agent=handle.current();
  if(handle.address.serverId!==serverId||handle.id!==row.sessionId||!agent
    ||agent.id!==row.sessionId||agent.workspaceId!==workspaceId||agent.cwd!==cwd
    ||agent.metadata?.[PASEO_LAUNCH_MARKER]!==row.fingerprint)return null;
  const effort=agent.thinkingOptionId??agent.effectiveThinkingOptionId;
  return {requestId:row.id,state:'created' as const,serverId,workspaceId,agentId:agent.id,
    openUrl:`paseo://h/${serverId}/agent/${agent.id}`,requiresAction:!!agent.pendingPermissions?.length,
    ...(agent.provider==='codex'&&agent.options?.plan_mode===true?{planMode:true as const}:{}),
    ...(option(agent.model)?{model:agent.model}:{}),...(option(effort)?{effort}:{})};
}

/** The installed MCP profile supplies a fresh local project binding. The daemon
 * supplies the remote host, checkout and agent identity. Only receipt metadata
 * and instruction digests enter the existing per-device Workroom journal. */
export function createPaseoRemoteLauncher(deps:{
  home:string;
  journal:()=>WorkroomConversationJournal;
  createClient?:typeof createPaseoClient;
}){
  return async (targetId:string,request:PaseoLaunchRequest,readProjectBinding:()=>Promise<string|null>,voiceScope?:string)=>{
    const unavailable=()=>new PaseoLaunchError('이 기기의 Paseo 데몬과 등록된 원격 호스트 연결을 확인하세요.','PASEO_UNAVAILABLE',503);
    const changed=()=>new PaseoLaunchError('등록 프로젝트 또는 원격 Paseo 작업공간 연결이 바뀌었습니다.','PASEO_TARGET_CHANGED',409);
    const url=paseoLoopbackEndpoint(deps.home),localServerId=readPaseoLocalServerId(deps.home);
    if(!url||!localServerId)throw unavailable();
    const projectBinding=await readProjectBinding();
    if(!projectBinding)throw changed();
    const isExecution=request.operation==='launch'||request.operation==='receipt'||request.operation==='result'||request.operation==='answer';
    const store=isExecution?deps.journal():null;
    const key=isExecution?launchKey(request.requestId):'';
    const checkVoiceScope=(row:StoredSubmission)=>{
      if(voiceScope!==undefined&&row.paseoVoiceRoute?.scopeDigest!==voiceScope)throw changed();
    };
    if(voiceScope!==undefined&&!voiceScopePattern.test(voiceScope))throw changed();
    const recorded=store?.submission(key);
    if(recorded){
      if(recorded.targetId!==targetId)throw changed();
      checkVoiceScope(recorded);
    }
    let mayHaveStarted=recorded?.state==='write_started'||recorded?.state==='unknown'||recorded?.state==='written';

    const root=(deps.createClient??createPaseoClient)({url,connectTimeoutMs:4_000,reconnect:{enabled:false}});
    let peer:PaseoApi|undefined,timer:ReturnType<typeof setTimeout>|undefined,closed=false;
    const checkProject=async()=>{
      if(closed||await readProjectBinding()!==projectBinding||closed)throw changed();
    };
    const run=async()=>{
      await root.connect();
      const directory=await root.hosts.list();
      await checkProject();
      if(directory.self.serverId!==localServerId)throw changed();
      if(request.operation==='list')return {routes:linkedPaseoRoutes(directory,localServerId,targetId).slice(0,64)};
      if(!hasLinkedPaseoRoute(directory,localServerId,targetId,request))throw changed();
      const remote=await root.hosts.client(request.serverId);
      if(closed){void remote.dispose().catch(()=>{});throw unavailable();}
      peer=remote;
      const workspace=remote.workspaces.ref(request.workspaceId);
      const readDirectory=async()=>{
        const view=await workspace.refresh();
        const cwd=view?.workspaceDirectory;
        if(view?.id!==request.workspaceId||view.background||view.archivingAt
          ||typeof cwd!=='string'||!isAbsolute(cwd)&&!win32.isAbsolute(cwd))throw changed();
        return cwd;
      };
      const cwd=await readDirectory();
      const checkRoute=async()=>{
        const [current,directory]=await Promise.all([readDirectory(),root.hosts.list()]);
        if(current!==cwd||!hasLinkedPaseoRoute(directory,localServerId,targetId,request))throw changed();
        await checkProject();
      };
      const binding=hash([targetId,projectBinding,localServerId,request.serverId,request.registrationId,request.workspaceId,cwd]);

      if(request.operation==='models'){
        const result=await remote.providers.listModels(request.provider,{cwd});
        await checkRoute();
        if(result.error||result.provider!==request.provider)throw unavailable();
        return {models:(result.models??[]).filter(model=>model.provider===request.provider&&model.isSelectable!==false&&option(model.id))
          .slice(0,128).map(model=>({id:model.id,label:label(model.label),...(model.isDefault===true?{isDefault:true}:{}),thinkingOptions:(model.thinkingOptions??[])
            .filter(choice=>option(choice.id)).slice(0,24).map(choice=>({id:choice.id,label:label(choice.label)}))}))};
      }

      if(!store)throw unavailable();
      const existing=store.submission(key);
      if(existing){
        if(existing.binding!==binding||existing.targetId!==targetId)throw changed();
        checkVoiceScope(existing);
      }
      mayHaveStarted||=existing?.state==='write_started'||existing?.state==='unknown'||existing?.state==='written';
      const uncertain={requestId:request.requestId,state:'unconfirmed' as const};
      const readReceipt=async(row:StoredSubmission)=>{
        if(row.state==='prepared'||row.state==='rejected')return {requestId:row.id,state:'not-dispatched' as const};
        const handle=remote.agents.ref(row.sessionId);
        await handle.refresh();
        await checkRoute();
        const receipt=accepted(handle,row,request.serverId,request.workspaceId,cwd);
        if(!receipt)return uncertain;
        if(request.operation!=='result'&&request.operation!=='answer')return receipt;
        const answering=request.operation==='answer'?request:null;
        const questionBinding=paseoQuestionBinding({targetId,localServerId,serverId:request.serverId,cwd,
          registrationId:request.registrationId,workspaceId:request.workspaceId});
        const responseReceipt=answering?paseoQuestionReceipt({store,sessionId:row.sessionId,targetId,binding:questionBinding,
          questionRef:answering.questionRef,selections:answering.selections,legacyLaunch:{requestId:row.id,binding}}):null;
        const answerReceipt=(confirmed:boolean)=>({requestId:row.id,serverId:receipt.serverId,workspaceId:receipt.workspaceId,agentId:receipt.agentId,
          state:confirmed?'answered' as const:'answer-unconfirmed' as const,completed:false});
        const earlier=responseReceipt?.previous();
        if(earlier!==undefined)return answerReceipt(earlier);
        // The SDK reports the active turn. Bind its response to our original prompt before
        // returning output, including if another person has already opened this agent.
        const proof=request.operation==='result'?row.paseoResult:undefined;
        const turn=await handle.waitForFinish(1200);
        const history=await readLaunchHistory(handle,()=>!closed);
        if(turn.status==='permission')await handle.refresh();
        await checkRoute();
        const currentReceipt=accepted(handle,row,request.serverId,request.workspaceId,cwd);
        if(!currentReceipt)return uncertain;
        const unconfirmed={...currentReceipt,resultState:'unconfirmed' as const,completed:false};
        if(!history)return unconfirmed;
        const prompts=history.filter(entry=>entry.item.type==='user_message');
        const prompt=prompts[0];
        if(prompt?.item.type!=='user_message'||hash(prompt.item.text)!==row.intentHash
          ||prompts.slice(1).some(entry=>entry.item.type==='user_message'&&entry.item.clientMessageId===row.sessionId))
          return unconfirmed;
        // A cold Paseo daemon can reconstruct provider history without its turn or client IDs.
        // Restore only a previously verified reply within the original prompt's history range.
        if(proof&&prompt.turnId==null&&prompt.item.clientMessageId===undefined){
          const firstTurn=history.filter(entry=>entry.seqStart>prompt.seqEnd
            &&entry.seqEnd<(prompts[1]?.seqStart??Infinity));
          if(firstTurn.some(entry=>entry.turnId!=null))return unconfirmed;
          const matches=firstTurn.flatMap(entry=>{
            if(entry.item.type!=='assistant_message')return [];
            const reply=entry.item.text.trim();
            return reply&&hash(reply)===proof.replyHash?[reply]:[];
          });
          return matches.length===1
            ?{...currentReceipt,resultState:'completed' as const,completed:true,output:matches[0]!.slice(-4000)}
            :unconfirmed;
        }
        if(!prompt.turnId||prompt.item.clientMessageId!==row.sessionId)return unconfirmed;
        const turnId=prompt.turnId;
        const later=prompts.length>1||history.some(entry=>entry.seqStart>prompt.seqEnd&&entry.turnId&&entry.turnId!==turnId);
        const assistant=history.findLast(entry=>entry.seqStart>prompt.seqEnd&&entry.turnId===turnId
          &&entry.item.type==='assistant_message'&&entry.item.text.trim());
        const originalReply=assistant?.item.type==='assistant_message'?assistant.item.text.trim():null;
        if(later)return proof?.turnId===turnId&&originalReply&&hash(originalReply)===proof.replyHash
          ?{...currentReceipt,resultState:'completed' as const,completed:true,output:originalReply.slice(-4000)}
          :unconfirmed;
        const agent=handle.current();
        const question=turn.status==='permission'&&agent?paseoQuestionChoice(agent,turnId,request.serverId):null;
        if(responseReceipt){
          if(!question||!agent)throw new PaseoLaunchError('원래 Paseo 질문과 현재 선택지를 다시 확인하세요.','PASEO_QUESTION_CHANGED',409);
          return answerReceipt(await responseReceipt.answer(handle,agent,question,async()=>{
            await handle.refresh();
            await checkRoute();
            const latest=handle.current();
            return !!latest&&!!accepted(handle,row,request.serverId,request.workspaceId,cwd)
              &&paseoQuestionChoice(latest,turnId,request.serverId)?.questionRef===question.questionRef;
          },async()=>{await checkRoute();return true;},()=>!closed));
        }
        if(turn.status==='permission')return {...currentReceipt,resultState:'needs-attention' as const,completed:false,
          ...(question?{questionRef:question.questionRef,questions:question.questions}:{})};
        if(turn.status==='timeout')return {...currentReceipt,resultState:'running' as const,completed:false};
        if(turn.status==='error')return {...currentReceipt,resultState:'failed' as const,completed:false};
        const reply=turn.lastMessage?.trim();
        if(turn.status!=='idle'||!reply||originalReply!==reply)return unconfirmed;
        // Keep a digest of an observed final result so a resumed client can still
        // identify it after a later turn, without retaining response text locally.
        if(!store.recordPaseoLaunchResult(key,row.fingerprint,{turnId,replyHash:hash(reply)}))return unconfirmed;
        return {...currentReceipt,resultState:'completed' as const,completed:true,output:reply.slice(-4000)};
      };
      if(request.operation==='receipt'||request.operation==='result'||request.operation==='answer'){
        return existing?readReceipt(existing):{requestId:request.requestId,state:'not-found' as const};
      }
      const fingerprint=hash([binding,request.provider,request.model,request.effort??null,request.instruction,...(request.planMode?['plan-mode']:[])]);
      if(existing){
        if(existing.fingerprint!==fingerprint)throw new PaseoLaunchError('같은 요청 ID의 지시나 모델 선택이 바뀌었습니다.','PASEO_REQUEST_CONFLICT',409);
        return readReceipt(existing);
      }

      const result=await remote.providers.listModels(request.provider,{cwd});
      const models=(result.models??[]).filter(model=>model.provider===request.provider&&model.isSelectable!==false&&option(model.id));
      const unavailableModel=()=>new PaseoLaunchError('원격 Paseo에서 선택 가능한 모델을 다시 확인하세요.','PASEO_MODEL_UNAVAILABLE',409);
      if(result.error||result.provider!==request.provider)throw unavailableModel();
      const autoModel=request.model==='auto';
      const candidates=autoModel&&models.length>1?models.filter(model=>model.isDefault===true)
        :models.filter(model=>autoModel||model.id===request.model);
      if(candidates.length!==1)throw unavailableModel();
      const baseline=candidates[0]!;
      if(models.filter(model=>model.id===baseline.id).length!==1)throw unavailableModel();
      const tier=classifyWorkroomEffort(request.instruction)?.tier;
      const autoEffort=request.effort==='auto'||autoModel&&request.effort===undefined;
      const desired=autoEffort?tier:request.effort;
      const siblingId=autoModel&&tier?preferredPaseoSiblingId(request.provider,baseline.id,tier):undefined;
      const siblings=models.filter(model=>model.id===siblingId);
      const sibling=siblings.length===1?siblings[0]:undefined;
      const selected=sibling&&(!desired||sibling.thinkingOptions?.filter(choice=>choice.id===desired).length===1)?sibling:baseline;
      const supported=desired&&selected.thinkingOptions?.filter(choice=>choice.id===desired).length===1;
      if(desired&&!supported&&!autoEffort)
        throw new PaseoLaunchError('이 모델에서 선택할 수 있는 에포트를 다시 확인하세요.','PASEO_EFFORT_UNAVAILABLE',409);
      await checkRoute();
      const epoch=randomUUID();
      const row=store.prepareSubmission({key,id:request.requestId,owner:submissionOwnerDigest(OWNER),scope:SCOPE,
        sessionId:randomUUID(),targetId,binding,revision:0,fingerprint,intentHash:hash(request.instruction),
        epoch,bootId:store.bootId,state:'prepared',
        ...(voiceScope?{paseoVoiceRoute:{scopeDigest:voiceScope,route:{serverId:request.serverId,
          registrationId:request.registrationId,workspaceId:request.workspaceId}}}:{})});
      checkVoiceScope(row);
      if(row.epoch!==epoch)return readReceipt(row);
      store.transitionSubmission(key,'prepared','write_started');
      mayHaveStarted=true;
      try{
        const handle=await workspace.agents.create({agentId:row.sessionId,idempotencyKey:key,clientMessageId:row.sessionId,
          config:{provider:`${request.provider}/${selected.id}`,...(supported?{thinkingOptionId:desired}:{}),...(request.planMode?{options:{plan_mode:true}}:{})},
          prompt:request.instruction,metadata:{[PASEO_LAUNCH_MARKER]:fingerprint}});
        await checkRoute();
        const receipt=accepted(handle,row,request.serverId,request.workspaceId,cwd);
        if(receipt){
          store.transitionSubmission(key,'write_started','written');
          return receipt;
        }
      }catch{/* The remote daemon may already have started. Keep the same request and never create again. */}
      try{store.transitionSubmission(key,'write_started','unknown');}catch{/* The write_started record also fences a retry. */}
      return uncertain;
    };
    try{
      return await Promise.race([run(),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(unavailable()),PASEO_LAUNCH_TIMEOUT_MS[request.operation]);
      })]);
    }catch(error){
      if(isExecution&&mayHaveStarted&&(!(error instanceof PaseoLaunchError)||error.code==='PASEO_UNAVAILABLE'))
        return {requestId:request.requestId,state:'unconfirmed' as const};
      throw error instanceof PaseoLaunchError?error:unavailable();
    }finally{
      closed=true;clearTimeout(timer);
      if(peer)void peer.dispose().catch(()=>{});
      void root.close().catch(()=>{});
    }
  };
}
