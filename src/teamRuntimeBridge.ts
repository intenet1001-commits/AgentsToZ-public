import {teamQuestionGeneration} from './teamQuestionService';
import type {TeamQuestionBinding,TeamQuestionNotice} from './teamQuestionProtocol';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {teamExternalAutoEffort} from './teamEffortCatalog';
import type {TeamExternalRuntime as CoreRuntime,TeamExecutionRef,TeamDelivery,TeamExternalStarted,TeamExternalObserved,TeamExternalSurface} from './teamLaunchPlan';
import type {TeamExternalJournal,TeamExternalReceipt,TeamExternalRuntime,TeamExternalScope} from './teamExternalRuntime';

const RUNTIME='agentstoz-team-external-v1';
type CoreRef=Extract<TeamExecutionRef,{kind:'external'}>;
export interface TeamRuntimeBinding {targetId:string;cwd:string;agent:AiTerminalAgent;surface:TeamExternalSurface;generation:number;active:boolean}
export interface TeamRuntimeBridgeOptions {
  journal:TeamExternalJournal;runtime:TeamExternalRuntime;hostInstanceId:string;
  binding(teamId:string,memberId:string):TeamRuntimeBinding|null;
  inspectAfterHostRestart?(ref:import('./teamExternalRuntime').TeamExternalRef,input:{cursor?:string;limit?:number}):Promise<import('./teamOrcaRecoveryRead').TeamOrcaRecoveryResult>;
  readAfterHostRestart?(ref:import('./teamExternalRuntime').TeamExternalRef,input:{cursor?:string;limit?:number}):Promise<{text:string;cursor?:string}|null>;
  /** 「에포트 자동」 for an unpinned member: the level this Mac's mode plans from its task (externalLaunchEffortLevel), or null.
   *  teamExternalAutoEffort decides whether that start may carry it. */
  autoEffortLevel?(agent:AiTerminalAgent,requestText:string):import('./workroomEffortPolicy').WorkroomEffortLevel|null;
  /** Codex with no chosen model: the levels this Mac's Codex config is proven to offer in that folder (codexEffortModel), or
   *  null. Asked only for such a member's start; a terminal surface takes no model choice, so this is its only way to a level. */
  codexConfiguredLevels?(cwd:string):readonly import('./workroomEffortPolicy').WorkroomEffortLevel[]|null;
}
const delivery=(receipt:TeamExternalReceipt):TeamDelivery=>receipt.instruction.status==='written'?'verified'
  :receipt.instruction.status==='unknown'||receipt.instruction.status==='sending'?'unknown':'not-sent';
type LiveState=Exclude<TeamExternalStarted['state'],'failed'>;
const coreState=(receipt:TeamExternalReceipt):LiveState=>
  ['working','awaiting-connection','awaiting-manual-join','awaiting-ack'].includes(receipt.state)?receipt.state as LiveState:'unknown';
const SURFACE_NAME:Partial<Record<TeamExternalSurface,string>>={herdr:'Herdr','herdr-app':'Herdr 앱','paseo-app':'Paseo 앱'};
/** The member's status line for a launch that did not go through: the launcher's own words, else the reason it was not tried. */
const launchNote=(receipt:TeamExternalReceipt,opened:boolean):string|undefined=>{
  const name=SURFACE_NAME[receipt.executionRef.surface]??'선택한 실행 위치';
  if(receipt.note)return receipt.note;
  if(receipt.state==='failed')return `이 Mac에서 ${name}을(를) 찾지 못해 아무것도 열지 않았습니다. 설치한 뒤 팀을 다시 만드세요.`;
  if(receipt.reason==='EXTERNAL_OUTCOME_UNKNOWN')return `${name}을(를) 여는 중 오류가 나서 열렸는지 확인하지 못했습니다. 그 화면을 확인하세요. 다시 열지 않습니다.`;
  if(!opened&&receipt.state==='awaiting-manual-join')return receipt.reason==='EXTERNAL_MANUAL_SETTINGS_REQUIRED'
    ?'요청한 설정을 이 실행 위치에 자동으로 적용할 수 없어 아무것도 열지 않았습니다. 팀원 작업 폴더에서 직접 시작하세요.'
    :'이 실행 위치를 자동으로 열 수 없어 아무것도 열지 않았습니다. 팀원 작업 폴더에서 직접 시작하세요.';
  return undefined;
};
const projection=(receipt:TeamExternalReceipt):CoreRef=>({kind:'external',surface:receipt.executionRef.surface,runtime:RUNTIME,
  // This is a durable journal key. Native handles and host/private identity never leave the runtime journal.
  handle:receipt.executionRef.executionId,owned:receipt.executionRef.native?.owned===true,
  evidence:{send:receipt.capabilities.submit,read:receipt.capabilities.read}});

/** The same core adapter is used by local team UI actions and every MCP team tool. It never guesses native handles. */
export function createTeamRuntimeBridge(options:TeamRuntimeBridgeOptions):CoreRuntime&{
  isCurrent(scope:TeamExternalScope):boolean;
  read(ref:CoreRef,input:{cursor?:string;limit?:number}):Promise<{text:string;cursor?:string;agentVerified:boolean|null;outcome:'read'|'unavailable'|'unconfirmed';reason:string|null;question?:TeamQuestionNotice}>;
  reveal(ref:CoreRef,operationId:string):Promise<{outcome:'requested'|'refused'|'unconfirmed'}>;
  keys(ref:CoreRef,keys:readonly string[],operationId:string):Promise<{outcome:'sent'|'not-sent'|'unknown'|'refused';reason:string|null}>;
} {
  let questionSequence=0;
  const nextQuestionSequence=()=>{if(questionSequence>=Number.MAX_SAFE_INTEGER)throw Error('질문 관찰 순서 한도에 도달했습니다.');return ++questionSequence;};
  function bindingMatches(scope:TeamExternalScope):boolean {
    const b=options.binding(scope.teamId,scope.memberId);
    return !!b&&b.active&&scope.targetId===b.targetId&&scope.cwd===b.cwd
      &&scope.agent===b.agent&&scope.surface===b.surface&&scope.generation===b.generation;
  }
  function isCurrent(scope:TeamExternalScope):boolean {return scope.hostInstanceId===options.hostInstanceId&&bindingMatches(scope);}
  const questionBinding=(ref:import('./teamExternalRuntime').TeamExternalRef):TeamQuestionBinding=>({teamId:ref.teamId,memberId:ref.memberId,executionId:ref.executionId,generation:teamQuestionGeneration([ref.hostInstanceId,ref.generation,ref.targetId,ref.agent,ref.surface,ref.native])});
  /** The launch operation settled `not-sent`: the runtime never called a launcher, or the launcher was sure it opened nothing. */
  async function neverOpened(executionId:string):Promise<boolean> {
    const record=await options.journal.read(executionId).catch(()=>null);
    return !!record&&record.operations.length>0&&record.operations.every(item=>item.kind==='launch'&&item.status==='settled'&&item.outcome==='not-sent');
  }
  async function receipt(ref:CoreRef):Promise<TeamExternalReceipt> {
    if(ref.runtime!==RUNTIME)throw Error('팀 실행 연결을 확인하지 못했습니다.');
    const record=await options.journal.read(ref.handle);
    if(!record||record.receipt.executionRef.surface!==ref.surface||projection(record.receipt).owned!==ref.owned)throw Error('팀 실행 기록이 일치하지 않습니다.');
    return record.receipt;
  }
  return {
    isCurrent,
    async start(input) {
      const b=options.binding(input.teamId,input.memberId);
      if(!b||!b.active||!input.targetId||b.targetId!==input.targetId||b.cwd!==input.cwd||b.agent!==input.agent||b.surface!==input.plan.surface)throw Error('팀원 실행 대상이 바뀌어 시작하지 않았습니다.');
      const effort='pinned' in input.effort?input.effort.pinned as import('./workroomEffortPolicy').WorkroomEffortLevel
        :teamExternalAutoEffort({agent:b.agent,surface:b.surface,...(input.model?{model:input.model}:{}),level:options.autoEffortLevel?.(b.agent,input.effort.requestText)??null,
          ...(b.agent==='codex'&&!input.model?{codexConfigured:(()=>{try{return options.codexConfiguredLevels?.(b.cwd)??null;}catch{return null;}})()}:{})});
      const result=await options.runtime.launch({executionId:`${input.teamId}:${input.memberId}`,hostInstanceId:options.hostInstanceId,
        teamId:input.teamId,memberId:input.memberId,targetId:b.targetId,cwd:b.cwd,generation:b.generation,agent:b.agent,surface:b.surface,
        operationId:input.requestId,title:input.memberName,prompt:input.prompt,
        requested:{...(input.model?{model:input.model}:{}),...(input.provider?{provider:input.provider}:{}),...(input.accountId?{accountId:input.accountId}:{}),
          ...(input.bypassPermissions!==undefined?{bypassPermissions:input.bypassPermissions}:{}),...(effort?{effort}:{}),
          ...(input.plan.options?{launchOptions:input.plan.options}:{})}});
      const scope=result.executionRef;
      if(scope.executionId!==`${input.teamId}:${input.memberId}`||scope.teamId!==input.teamId||scope.memberId!==input.memberId
        ||scope.targetId!==b.targetId||scope.cwd!==b.cwd||scope.agent!==b.agent||scope.surface!==b.surface||scope.generation!==b.generation||scope.hostInstanceId!==options.hostInstanceId)throw Error('팀원 실행 영수증의 대상이 일치하지 않습니다. 작업 폴더를 보존했습니다.');
      const note=launchNote(result,!await neverOpened(scope.executionId));
      return {ref:projection(result),state:result.state==='failed'?'failed':coreState(result),delivery:delivery(result),...(note?{note}:{})};
    },
    async observe(ref):Promise<TeamExternalObserved> {
      const sequence=nextQuestionSequence();
      const saved=await receipt(ref),result=await options.runtime.probe(saved.executionRef);
      const state=result.state==='closed'?'exited':result.state==='exited'?'exited':coreState(result);
      let question:TeamExternalObserved['question']={binding:questionBinding(saved.executionRef),sequence,available:false,observation:null};
      if(saved.executionRef.surface==='orca-worktree'&&result.agentVerified===true&&result.capabilities.read&&isCurrent(saved.executionRef)&&typeof options.runtime.read==='function'){
        const read=await options.runtime.read(saved.executionRef,{limit:8000});
        if(read.outcome==='read'&&read.receipt.agentVerified===true&&isCurrent(saved.executionRef)&&read.question!==undefined)question={binding:questionBinding(saved.executionRef),sequence,available:true,observation:read.question};
      }
      return {state,delivery:delivery(result),...(question?{question}:{})};
    },
    async send(ref,text,requestId) {
      const saved=await receipt(ref),result=await options.runtime.submit(saved.executionRef,{operationId:requestId,text});
      // A refused new instruction may return the earlier receipt. That earlier success is never this request's success.
      if(result.instruction.operationId===requestId)return {delivery:delivery(result)};
      const journal=await options.journal.read(ref.handle).catch(()=>null),operation=journal?.operations.find(item=>item.kind==='submit'&&item.id===requestId);
      const refused=operation?.status==='settled'&&operation.outcome==='not-sent';
      const note=refused&&operation.reason==='EXTERNAL_PROMPT_AWAITS_ANSWER'?'팀원이 승인·선택 화면에서 기다려 지시를 보내지 않았습니다. 화면을 확인하세요.'
        :refused&&operation.reason==='EXTERNAL_SCREEN_UNAVAILABLE'?'팀원의 화면을 확인하지 못해 지시를 보내지 않았습니다.'
        :'이 지시는 새로 보내지 않았습니다. 이전 전달 기록과 현재 실행 상태를 확인하세요.';
      return {delivery:'not-sent',note};
    },
    async neverOpened(ref) {await receipt(ref);return neverOpened(ref.handle);},
    async close(ref) {
      const saved=await receipt(ref),result=await options.runtime.closeOwned(saved.executionRef,`close:${ref.handle}`);
      return {closed:result.state==='closed'&&!result.retainWorktree?'closed':'unknown'};
    },
    async read(ref,input) {
      const sequence=nextQuestionSequence();
      const saved=await receipt(ref),result=await options.runtime.read(saved.executionRef,input);
      // EXTERNAL_HOST_RESTART_READ_ONLY: an execution an earlier run of this host started is read once its binding still holds and
      // no write of it is unresolved — checked before and after the separately verified read. It is evidence only
      // (agentVerified:false): send, reveal and close stay refused, because the runtime and isCurrent require this host.
      if(result.receipt.reason==='EXTERNAL_GENERATION_STALE'&&saved.executionRef.hostInstanceId!==options.hostInstanceId&&saved.capabilities.read&&(options.inspectAfterHostRestart||options.readAfterHostRestart)
        &&bindingMatches(saved.executionRef)){
        const before=await options.journal.read(ref.handle);
        if(before&&before.receipt.instruction.status!=='unknown'&&before.receipt.instruction.status!=='sending'
          &&!['EXTERNAL_CLOSE_UNKNOWN','EXTERNAL_OUTCOME_UNKNOWN'].includes(before.receipt.reason??'')
          &&!before.operations.some(op=>op.status==='reserved')){
          const recovered=options.inspectAfterHostRestart?await options.inspectAfterHostRestart(saved.executionRef,input):await options.readAfterHostRestart!(saved.executionRef,input);
          const after=await options.journal.read(ref.handle);
          if(recovered&&after&&after.revision===before.revision&&bindingMatches(saved.executionRef)){
            if('outcome' in recovered&&recovered.outcome==='unconfirmed')return {text:'',agentVerified:false,outcome:'unconfirmed' as const,reason:recovered.reason};
            if('text' in recovered)return {text:recovered.text,...(recovered.cursor!==undefined?{cursor:recovered.cursor}:{}),agentVerified:false,outcome:'read' as const,reason:'EXTERNAL_HOST_RESTART_READ_ONLY'};
          }
        }
      }
      return {text:result.text,...(result.cursor!==undefined?{cursor:result.cursor}:{}),agentVerified:result.receipt.agentVerified,outcome:result.outcome,reason:result.receipt.reason,...(result.outcome==='read'&&result.receipt.agentVerified===true&&isCurrent(saved.executionRef)&&result.question!==undefined?{question:{binding:questionBinding(saved.executionRef),sequence,available:true,observation:result.question}}:{question:{binding:questionBinding(saved.executionRef),sequence,available:false,observation:null}})};
    },
    async reveal(ref,operationId) {
      const saved=await receipt(ref);
      if(!saved.capabilities.reveal||!isCurrent(saved.executionRef))return {outcome:'refused'};
      const result=await options.runtime.reveal(saved.executionRef,operationId),record=await options.journal.read(ref.handle);
      const operation=record?.operations.find(item=>item.id===operationId&&item.kind==='reveal');
      return {outcome:!operation?'refused':operation.status==='settled'&&operation.outcome==='performed'&&isCurrent(result.executionRef)?'requested':'unconfirmed'};
    },
    // The journal operation is the answer, so the same requestId replays it and never types again. No operation = refused
    // before typing (the runtime's own gate: a managed, agent-verified orca-worktree binding of this host's generation).
    async keys(ref,keys,operationId) {
      const saved=await receipt(ref);
      const result=await options.runtime.keys(saved.executionRef,operationId,keys),record=await options.journal.read(ref.handle);
      const operation=record?.operations.find(item=>item.id===operationId&&item.kind==='keys');
      return {outcome:!operation?'refused':operation.status!=='settled'?'unknown':operation.outcome==='performed'?'sent':operation.outcome==='not-sent'?'not-sent':'unknown',reason:result.reason};
    },
  };
}
