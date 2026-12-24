import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {isGenericAgentCliId} from './genericAgentCli';
import {workroomSessionLabels} from './workroomSessionLabel';
import {workroomProjectRoot,workroomProjectTargets,type WorkroomProjectReference} from './workroomProjects';
import {requestWorkroomHistory,renameWorkroomConversation,WORKROOM_TITLE_CHANGED,pendingWorkroomResumes,subscribePendingWorkroomResumes,workroomResumeStorage,savePendingWorkroomResume,clearPendingWorkroomResume,type PendingWorkroomResume} from './workroomConversationClient';
import {WORKROOM_HISTORY_VERSION,WORKROOM_RESUME_UNSETTLED_REASON,type WorkroomConversation,type WorkroomHistoryResult,type WorkroomRestartAvailability} from './workroomConversationProtocol';
import {matchWorkroomRequest,workroomRequestPreviews} from './workroomRequestPreview';
import {normalizeSearchText} from './searchText';
import {WorkroomTurnTimeline,useWorkroomTurns} from './WorkroomTurnTimeline';
import {requestWorkroomTurnJump} from './workroomTurnJump';
import {RemoteWorkroomHistoryTurns} from './RemoteWorkroomHistoryTurns';
import {readLocalWorkroomTurns} from './WorkroomPastConversationView';
import {RESTART_AVAILABILITY_PHRASE,RESTART_SETTLE_DONE,RESTART_SETTLE_WARNING,WORKROOM_RESTART_CONFIRM_GUARD_MS} from './workroomRestartText';

/** What this Mac already knows cannot be opened (w14 review): said in one phrase instead of an 「이어 열기」 that only fails. */
const NOT_OPENABLE:ReadonlySet<WorkroomRestartAvailability>=new Set(['unsupported','unsaved','ambiguous','legacy','project-changed','account-changed','unprepared','open-elsewhere','in-flight']);

type ResumeReview=NonNullable<WorkroomHistoryResult['review']>;
export type WorkroomResumeOutcome=
 |{kind:'opened';session:AiTerminalSummary;message:string}
 |{kind:'review';review:ResumeReview}
 |{kind:'done';message:string}
 |{kind:'unknown';message:string};
/**
 * The same resume path as the 「이어 열기」 button, for the ⌘K finder (2026-12-01): review, then — only when the review says
 * it can open — one execute whose receipt is kept before it is sent. An unknown result is never sent again: the receipt
 * stays for 「재개 결과 확인」 in 저장된 대화.
 */
export async function resumeWorkroomConversation(store:string,record:WorkroomConversation,storage:Storage=workroomResumeStorage(),replaces?:PendingWorkroomResume):Promise<WorkroomResumeOutcome>{
  const checked=await reviewWorkroomConversation(store,record);
  if(!checked.available)return {kind:'review',review:checked};
  return executeWorkroomConversationResume(store,record,checked,storage,replaces);
}

/** The review half (#4, 2026-12-06): asks this Mac whether the conversation can open. Starts nothing. */
export async function reviewWorkroomConversation(store:string,record:WorkroomConversation):Promise<ResumeReview>{
  const response=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.review',storeInstanceId:store,conversationId:record.id,expectedRevision:record.revision});
  if(!response.review||response.storeInstanceId!==store)throw new Error('대화 재개 검토를 확인하지 못했습니다.');
  return response.review;
}

/**
 * The execute half (#4): only after an available, unexpired review — and only from the person's click. Its receipt is kept
 * before the request is sent; an unknown result keeps it and is never sent again.
 */
export async function executeWorkroomConversationResume(store:string,record:WorkroomConversation,checked:ResumeReview,storage:Storage=workroomResumeStorage(),replaces?:PendingWorkroomResume):Promise<WorkroomResumeOutcome>{
  if(!checked.available)return {kind:'review',review:checked};
  if(checked.expiresAt<=Date.now())throw new Error('재개 검토가 만료됐습니다. 다시 검토하세요.');
  const receipt={storeInstanceId:store,conversationId:record.id,requestId:crypto.randomUUID()};
  savePendingWorkroomResume(storage,receipt,replaces);
  let value:WorkroomHistoryResult;
  try{value=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.execute',...receipt,expectedRevision:checked.revision,reviewId:checked.id,cols:100,rows:30});}
  catch{return {kind:'unknown',message:'재개 응답을 받지 못했습니다. 저장된 대화의 「재개 결과 확인」으로 같은 요청의 결과를 조회하세요. 요청은 다시 보내지 않습니다.'};}
  if(value.storeInstanceId!==store||!value.resume)return {kind:'unknown',message:'재개 결과를 확인하지 못했습니다. 요청은 다시 보내지 않습니다.'};
  const state=value.resume.state;
  if(state==='completed'){
    clearPendingWorkroomResume(storage,receipt);
    return value.resume.session?{kind:'opened',session:value.resume.session,message:'같은 대화를 이어 열었습니다.'}:{kind:'done',message:'이 요청은 이미 실행됐습니다. 저장된 대화 목록을 다시 확인하세요.'};
  }
  if(state==='rejected'){clearPendingWorkroomResume(storage,receipt);return {kind:'done',message:'CLI를 실행하기 전에 재개가 중단됐습니다. 다시 시도할 수 있습니다.'};}
  return {kind:'unknown',message:'재개 결과를 확인해야 합니다. 요청은 다시 보내지 않습니다. 저장된 대화에서 결과를 조회하세요.'};
}

/**
 * This Mac's saved conversations, page by page, for the 「시간순」 view (#4, 2026-12-06). The first page is shared with
 * the 저장된 대화 panel through a 15-second memory cache (the panel publishes its unscoped first page; this reads it
 * first), so switching views does not read the same page twice. A page is read when the view first shows and on each
 * 「더 보기」 — never on a timer. A failed read stays an error (never an empty list); the pages already read are kept.
 */
export const WORKROOM_CONVERSATION_PAGE_CACHE_MS=15_000;
type FirstPage={at:number;result:WorkroomHistoryResult};
let firstPageCache:FirstPage|null=null;
/** The panel's and the view's unscoped first page (archived:false, all projects). Memory only. */
export function publishWorkroomConversationFirstPage(result:WorkroomHistoryResult,now:number=Date.now()){if(result.records)firstPageCache={at:now,result};}
export function cachedWorkroomConversationFirstPage(now:number=Date.now()):WorkroomHistoryResult|null{
  return firstPageCache&&now-firstPageCache.at<=WORKROOM_CONVERSATION_PAGE_CACHE_MS?firstPageCache.result:null;
}
export function resetWorkroomConversationPagesForTests(){firstPageCache=null;}

export interface WorkroomConversationPages {
  records:WorkroomConversation[];
  store:string;
  availability:Record<string,WorkroomRestartAvailability>;
  loaded:boolean;
  loading:boolean;
  error:string;
  hasMore:boolean;
  more:()=>Promise<void>;
  reload:()=>Promise<void>;
}
export function useWorkroomConversationPages(visible:boolean,ask:(request:Parameters<typeof requestWorkroomHistory>[0],signal?:AbortSignal)=>Promise<WorkroomHistoryResult>=requestWorkroomHistory):WorkroomConversationPages{
  const [state,setState]=useState<{records:WorkroomConversation[];store:string;availability:Record<string,WorkroomRestartAvailability>;next:string|null;loaded:boolean;error:string}>({records:[],store:'',availability:{},next:null,loaded:false,error:''});
  const [loading,setLoading]=useState(false);
  const flight=useRef<AbortController|null>(null),detailRefused=useRef(false),stateRef=useRef(state);stateRef.current=state;
  const read=useCallback(async(before?:string)=>{
    flight.current?.abort();
    const controller=new AbortController(),{signal}=controller;flight.current=controller;setLoading(true);
    const page=(detail:boolean)=>ask({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'list',archived:false,...(before?{before}:{}),...(detail?{detail:true as const}:{})},signal);
    try{
      let result:WorkroomHistoryResult;
      if(!before&&cachedWorkroomConversationFirstPage())result=cachedWorkroomConversationFirstPage()!;
      else if(detailRefused.current)result=await page(false);
      else try{result=await page(true);}catch{signal.throwIfAborted();result=await page(false);if(!signal.aborted)detailRefused.current=true;}
      if(!result.records)throw new Error('저장된 대화를 확인하지 못했습니다.');
      if(signal.aborted)return;
      if(!before)publishWorkroomConversationFirstPage(result);
      const prior=stateRef.current,sameStore=!!before&&prior.store===result.storeInstanceId;
      const records=sameStore?[...prior.records,...result.records.filter(record=>!prior.records.some(item=>item.id===record.id))]:result.records;
      setState({records,store:result.storeInstanceId,availability:{...(sameStore?prior.availability:{}),...(result.availability??{})},next:result.nextBefore??null,loaded:true,error:''});
    }catch(error){if(!signal.aborted)setState(prior=>({...prior,error:error instanceof Error?error.message:String(error)}));}
    finally{if(flight.current===controller){flight.current=null;setLoading(false);}}
  },[ask]);
  useEffect(()=>{
    if(!visible)return;
    if(!stateRef.current.loaded)void read();
    const changed=()=>{firstPageCache=null;void read();};
    window.addEventListener(WORKROOM_TITLE_CHANGED,changed);
    // A read cut short here never reaches its own `finally` reset (the flight is no longer its own), so this clears the
    // loading it set — or 「더 보기」 and 「다시 시도」 stay disabled once the view shows again (review B-2).
    return()=>{window.removeEventListener(WORKROOM_TITLE_CHANGED,changed);if(flight.current){flight.current.abort();flight.current=null;setLoading(false);}};
  },[visible,read]);
  const more=useCallback(async()=>{const next=stateRef.current.next;if(next&&!flight.current)await read(next);},[read]);
  const reload=useCallback(async()=>{firstPageCache=null;await read();},[read]);
  return {records:state.records,store:state.store,availability:state.availability,loaded:state.loaded,loading,error:state.error,hasMore:!!state.next,more,reload};
}

/** A saved conversation's turns (mission 6): this Mac's record of its latest session. A row jumps only when that session's
 *  terminal output is still on this Mac (running or ended-but-kept): it opens the session and the panel finds the request. */
export function SavedConversationTurns({conversationId,sessionId,live,onOpen}:{conversationId:string;sessionId:string;live:AiTerminalSummary|undefined;onOpen:(session:AiTerminalSummary)=>void|Promise<void>}){
  // M5-5 (D3): a conversation whose output is gone from this Mac shows every segment with its answers from the Mac's record
  // (the local `turns` operation, the same view as the rail's 지난 대화). While its output is still here, the rows keep
  // jumping to it. A sidecar that cannot read the record (an older one answers 400) leaves this page's own log as before.
  const [older,setOlder]=useState(false);
  const read=useCallback(async(before:string|undefined)=>{
    try{return await readLocalWorkroomTurns(conversationId,before);}
    catch(error){if(!before)setOlder(true);throw error;}
  },[conversationId]);
  if(!live&&!older)return <div className="workroom-history-saved-turns" data-testid="history-turns-saved"><RemoteWorkroomHistoryTurns bare online read={read} readKey={`saved:${conversationId}`}/></div>;
  return <SavedConversationTimeline sessionId={sessionId} live={live} onOpen={onOpen}/>;
}
function SavedConversationTimeline({sessionId,live,onOpen}:{sessionId:string;live:AiTerminalSummary|undefined;onOpen:(session:AiTerminalSummary)=>void|Promise<void>}){
  const turns=useWorkroomTurns(sessionId);
  const [status,setStatus]=useState('');
  return <WorkroomTurnTimeline variant="inline" testId="history-turns" heading="이 대화의 턴" sessionId={sessionId} turns={turns} status={status}
    jumpUnavailable={live?undefined:'이 대화의 터미널 출력이 이 Mac에 남아 있지 않아 위치로 이동할 수 없습니다. 이어 열면 새 화면에서 시작합니다.'}
    onJump={live?turn=>{if(!requestWorkroomTurnJump(sessionId,turn)){setStatus(`턴 ${turn.index}은 요청 문구가 기록되지 않아 화면에서 위치를 찾을 수 없습니다.`);return;}setStatus('');void onOpen(live);}:undefined}/>;
}

interface Props {
  visible:boolean;
  query:string;
  targetId?:string;
  projects:WorkroomProjectReference[];
  sessions:AiTerminalSummary[];
  onOpen:(session:AiTerminalSummary,title?:string)=>void|Promise<void>;
  /** The collapsed 「저장된 대화 N개」 line: this page's count, whether more pages exist, receipts awaiting a check. */
  onSummary?:(summary:{count:number;more:boolean;pending:number;loaded:boolean})=>void;
}
/** Local-only metadata. Listing never starts a CLI; a user's resume click reviews before executing. */
export function WorkroomConversationPanel(props:Props){
  const [selectedProject,setSelectedProject]=useState('');
  const projects=useMemo(()=>new Map(props.projects.map(project=>[project.targetId,project])),[props.projects]);
  const scope=workroomProjectRoot(projects,props.targetId??selectedProject)??props.targetId;
  const scopeKey=useMemo(()=>{
    if(!scope)return '';
    const targets=workroomProjectTargets(projects,scope);
    return (targets.length?targets:[scope]).sort().join('\0');
  },[projects,scope]);
  const scopeTargets=useMemo(()=>new Set(scopeKey?scopeKey.split('\0'):[]),[scopeKey]);
  const options=useMemo(()=>{
    const roots=[...projects.values()].filter(project=>workroomProjectRoot(projects,project.targetId)===project.targetId);
    const counts=new Map<string,number>();
    for(const project of roots)counts.set(project.label,(counts.get(project.label)??0)+1);
    return roots.map(project=>({id:project.targetId,label:project.label+((counts.get(project.label)??0)>1?' · '+project.targetId:'')}));
  },[projects]);
  return <>{!props.targetId&&props.projects.length>1&&options.length>0&&<label className="session-directory-project-filter">프로젝트별 세션
    <select aria-label="프로젝트별 세션" value={scope??''} onChange={event=>setSelectedProject(event.target.value)}>
      <option value="">모든 프로젝트</option>{options.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
    </select></label>}
    <WorkroomConversationPage key={JSON.stringify([scope,scopeKey])} {...props} targetId={scope} scopeTargets={scopeTargets}/>
  </>;
}

function WorkroomConversationPage(props:Props & {scopeTargets:ReadonlySet<string>}){
  const [records,setRecords]=useState<WorkroomConversation[]>([]),[store,setStore]=useState('');
  const [archived,setArchived]=useState(false),[before,setBefore]=useState<string|undefined>(),[cursors,setCursors]=useState<(string|undefined)[]>([]),[next,setNext]=useState<string|null>(null);
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loaded,setLoaded]=useState(false);
  const [editing,setEditing]=useState(''),[title,setTitle]=useState(''),[turnsShown,setTurnsShown]=useState('');
  const [review,setReview]=useState<{record:WorkroomConversation;value:NonNullable<WorkroomHistoryResult['review']>}|null>(null);
  const [receipts,setReceipts]=useState<PendingWorkroomResume[]>([]),[unrecorded,setUnrecorded]=useState('');
  const [settleArmed,setSettleArmed]=useState(0);
  const [availability,setAvailability]=useState<Record<string,WorkroomRestartAvailability>>({});
  const mounted=useRef(false),action=useRef(false),loading=useRef<AbortController|null>(null),detailRefused=useRef(false);
  const propsRef=useRef(props);propsRef.current=props;
  useEffect(()=>{
    mounted.current=true;
    const refresh=()=>{
      try{setReceipts(pendingWorkroomResumes(workroomResumeStorage()));}
      catch(e){setNotice(e instanceof Error?e.message:String(e));}
    };
    refresh();
    const unsubscribe=subscribePendingWorkroomResumes(refresh);
    return()=>{mounted.current=false;unsubscribe();};
  },[]);
  const reload=useCallback(async(replace=false)=>{
    if(!props.visible||loading.current&&!replace)return;
    loading.current?.abort();
    const controller=new AbortController(),{signal}=controller;
    loading.current=controller;
    const ask=(detail:boolean)=>requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'list',archived,
      ...(props.targetId?{targetId:props.targetId}:{}),...(props.scopeTargets.size>1?{includeWorktrees:true as const}:{}),
      ...(before?{before}:{}),...(detail?{detail:true as const}:{})},signal);
    try{
      // `detail` (w14): rows say why they cannot be opened. An older sidecar refuses the flag: asked once, then plainly.
      let result:WorkroomHistoryResult;
      if(detailRefused.current)result=await ask(false);
      else try{result=await ask(true);}catch{signal.throwIfAborted();result=await ask(false);if(!signal.aborted)detailRefused.current=true;}
      if(!result.records||props.targetId&&result.records.some(record=>!props.scopeTargets.has(record.targetId)))throw new Error('현재 프로젝트의 대화 기록을 확인하지 못했습니다.');
      // #4: the 「시간순」 view reads this unscoped first page instead of asking again (memory, 15 s).
      if(!archived&&!props.targetId&&!before&&!signal.aborted)publishWorkroomConversationFirstPage(result);
      if(mounted.current&&!signal.aborted){setRecords(result.records);setAvailability(result.availability??{});setStore(result.storeInstanceId);setNext(result.nextBefore??null);setLoaded(true);setError('');}
    }catch(e){if(mounted.current&&!signal.aborted)setError(e instanceof Error?e.message:String(e));}
    finally{if(loading.current===controller)loading.current=null;}
  },[archived,before,props.targetId,props.scopeTargets,props.visible]);
  const reloadCurrent=useRef(reload);reloadCurrent.current=reload;
  useEffect(()=>{
    if(!props.visible)return;
    void reload();
    const timer=setInterval(()=>void reload(),15000);
    return()=>{clearInterval(timer);loading.current?.abort();loading.current=null;};
  },[props.visible,reload]);
  useEffect(()=>{
    if(!props.visible)return;
    const changed=()=>{if(!action.current)void reload(true);};
    window.addEventListener(WORKROOM_TITLE_CHANGED,changed);
    return()=>window.removeEventListener(WORKROOM_TITLE_CHANGED,changed);
  },[props.visible,reload]);
  const run=async(id:string,job:()=>Promise<void>)=>{
    if(action.current)return;action.current=true;setBusy(id);setNotice('');
    try{await job();}catch(e){if(mounted.current)setNotice(e instanceof Error?e.message:String(e));}
    finally{action.current=false;if(mounted.current){setBusy('');void reloadCurrent.current(true);}}
  };
  const drop=(receipt:PendingWorkroomResume)=>clearPendingWorkroomResume(workroomResumeStorage(),receipt);
  const result=async(receipt:PendingWorkroomResume,value:WorkroomHistoryResult)=>{
    if(value.storeInstanceId!==receipt.storeInstanceId||!value.resume)throw new Error('원래 기기의 재개 결과를 확인하지 못했습니다. 요청을 다시 보내지 않았습니다.');
    if(!mounted.current)return;
    const state=value.resume.state;
    if(state==='completed'){
      drop(receipt);setUnrecorded('');setReview(null);
      if(value.resume.session){setNotice('같은 대화를 이어 열었습니다.');await propsRef.current.onOpen(value.resume.session,records.find(r=>r.id===receipt.conversationId)?.title);}
      else setNotice('이 요청은 이미 실행됐습니다. 현재 터미널이 종료되어 저장된 대화 목록을 다시 확인합니다.');
    }else if(state==='rejected'){drop(receipt);setReview(null);setNotice('CLI를 실행하기 전에 재개가 중단됐습니다. 목록에서 다시 검토할 수 있습니다.');}
    else if(state==='not-recorded'){setUnrecorded(receipt.requestId);setNotice('이 요청의 실행 영수증이 없습니다. 다시 검토하면 이전 검토를 무효화하고 현재 상태를 확인합니다.');}
    else setNotice('재개 결과를 확인해야 합니다. 요청을 다시 보내지 않았습니다. 현재 터미널을 확인한 뒤 결과를 다시 조회하세요.');
  };
  const check=(receipt:PendingWorkroomResume)=>run(receipt.conversationId,async()=>result(receipt,await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.status',storeInstanceId:receipt.storeInstanceId,requestId:receipt.requestId})));
  const inspect=(record:WorkroomConversation,replaces?:PendingWorkroomResume)=>run(record.id,async()=>{
    const response=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.review',storeInstanceId:store,conversationId:record.id,expectedRevision:record.revision});
    if(!response.review||response.storeInstanceId!==store)throw new Error('대화 재개 검토를 확인하지 못했습니다.');
    if(mounted.current){setUnrecorded('');if(response.review.available)await execute(record,response.review,replaces);else setReview({record,value:response.review});}
  });
  const execute=async(record:WorkroomConversation,checked:NonNullable<WorkroomHistoryResult['review']>,replaces?:PendingWorkroomResume)=>{
      if(!checked.available||checked.expiresAt<=Date.now())throw new Error('재개 검토가 만료됐습니다. 다시 검토하세요.');
      const receipt={storeInstanceId:store,conversationId:record.id,requestId:crypto.randomUUID()};
      // Retain the receipt before sending. On any transport/parse failure, only status is offered.
      savePendingWorkroomResume(workroomResumeStorage(),receipt,replaces);if(mounted.current)setReview(null);
      // The review's revision: a review may have bound a Codex thread it derived, which moves the row by one (w14).
      try{await result(receipt,await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.execute',...receipt,expectedRevision:checked.revision,reviewId:checked.id,cols:100,rows:30}));}
      catch{if(mounted.current)setNotice('재개 응답을 받지 못했습니다. 결과 확인 버튼으로 같은 요청의 영수증을 조회하세요. 요청은 자동 재전송하지 않습니다.');}
  };
  // An earlier resume's outcome is unknown (the app restarted while it ran): a person checks the session list and says
  // the conversation is not open, which clears the hold. The warning says what pressing it wrongly would do (w14, R4).
  const settle=(record:WorkroomConversation,revision:number)=>run(record.id,async()=>{
    if(Date.now()-settleArmed<WORKROOM_RESTART_CONFIRM_GUARD_MS)return;
    const response=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.settle',storeInstanceId:store,conversationId:record.id,expectedRevision:revision,requestId:crypto.randomUUID()});
    if(!response.record||response.storeInstanceId!==store)throw new Error('확인 결과를 받지 못했습니다. 목록을 다시 확인하세요.');
    for(const receipt of receipts.filter(r=>r.conversationId===record.id&&r.storeInstanceId===store))drop(receipt);
    if(mounted.current){setReview(null);setSettleArmed(0);setNotice(RESTART_SETTLE_DONE);}
  });
  const mutation=(record:WorkroomConversation,operation:'rename'|'archive'|'unarchive')=>run(record.id,async()=>{
    if(operation==='rename')await renameWorkroomConversation(store,record,title,crypto.randomUUID());
    else{
      const response=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation,storeInstanceId:store,conversationId:record.id,expectedRevision:record.revision,requestId:crypto.randomUUID()});
      if(!response.record||response.storeInstanceId!==store)throw new Error('대화 변경 결과를 확인하지 못했습니다. 목록을 다시 확인하세요.');
    }
    if(mounted.current){setEditing('');setReview(null);setNotice(operation==='rename'?'대화 제목을 저장했습니다.':operation==='archive'?'대화를 보관했습니다. 실행 중인 터미널은 계속됩니다.':'대화를 목록으로 복원했습니다.');}
  });
  const visibleReceipts=props.targetId?receipts.filter(receipt=>receipt.storeInstanceId===store&&records.some(record=>record.id===receipt.conversationId)):receipts;
  const onSummary=props.onSummary;
  useEffect(()=>{if(!archived)onSummary?.({count:records.length,more:!!next||cursors.length>0,pending:visibleReceipts.length,loaded});},[onSummary,archived,records.length,next,cursors.length,visibleReceipts.length,loaded]);
  const terms=normalizeSearchText(props.query).trim().split(/\s+/).filter(Boolean);
  const matches=(text:string)=>{
    if(!terms.length)return true;
    const normalized=normalizeSearchText(text);
    return terms.every(term=>normalized.includes(term));
  };
  const previews=workroomRequestPreviews();
  const projectsByTarget=new Map(props.projects.map(project=>[project.targetId,project]));
  const shown=records.flatMap(record=>{
    const project=projectsByTarget.get(record.targetId),projectLabel=project?.label??'등록 해제된 프로젝트';
    const metadata=[record.title,record.agent,record.accountLabel,projectLabel].join(' ');
    const found=matchWorkroomRequest(metadata,previews.get(record.sessionId),matches,'last');
    return found?[{record,project,projectLabel,...found}]:[];
  });
  const pending=visibleReceipts.filter(r=>r.storeInstanceId===store);
  const terminalOnly=props.targetId&&!archived?props.sessions.filter(item=>props.scopeTargets.has(item.targetId)
    &&(isGenericAgentCliId(item.agent)||(!loaded&&!!error))):[];
  const terminalLabels=workroomSessionLabels(terminalOnly,id=>props.projects.find(project=>project.targetId===id)?.label);
  const terminals=terminalOnly.filter(item=>matches(terminalLabels.get(item.id)??''));
  return <section className="workroom-history" data-testid="workroom-history" aria-label="저장된 대화">
    <header><h4>저장된 대화</h4><label><input type="checkbox" aria-label="보관한 대화 보기" checked={archived} disabled={!!busy} onChange={e=>{setRecords([]);setLoaded(false);setError('');setArchived(e.target.checked);setBefore(undefined);setNext(null);setCursors([]);setReview(null);}}/>보관함</label><button type="button" className="session-directory-button" onClick={()=>void reload()}>기록 새로고침</button></header>
    <p className="session-directory-footnote">이 기기의 대화 제목과 연결 기록을 보존합니다. 앱을 다시 열어도 AI는 자동 실행되지 않습니다.</p>
    {error&&<p className="session-directory-notice" role="status">저장된 대화 확인: {error}{!props.targetId&&' 현재 터미널 목록은 아래에서 사용할 수 있습니다.'}</p>}
    {props.visible&&!loaded&&!error&&<p role="status">저장된 대화를 불러오는 중…</p>}
    {notice&&<p className="session-directory-notice" role="status" data-testid="history-notice">{notice}</p>}
    {visibleReceipts.length>0&&<div className="workroom-history-pending" aria-label="재개 결과 확인"><strong>결과 확인이 필요한 재개 요청 {visibleReceipts.length}개</strong>{visibleReceipts.map(receipt=><div key={receipt.requestId}>{store&&receipt.storeInstanceId!==store&&<p>이전 저장소의 요청입니다. 현재 저장소의 빈 결과로 실행 여부를 판단하지 않습니다.</p>}<button type="button" className="session-directory-button" disabled={!!busy} onClick={()=>void check(receipt)}>재개 결과 확인</button>{receipt.storeInstanceId===store&&unrecorded===receipt.requestId&&records.find(r=>r.id===receipt.conversationId)&&<button type="button" className="session-directory-button" disabled={!!busy} onClick={()=>void inspect(records.find(r=>r.id===receipt.conversationId)!,receipt)}>다시 검토</button>}</div>)}</div>}
    {terminals.length>0&&<section aria-label="프로젝트 터미널"><h4>프로젝트 터미널</h4><ul>{terminals.map(item=><li key={item.id}>
      <strong>{terminalLabels.get(item.id)}</strong><button type="button" className="session-directory-button" onClick={()=>void props.onOpen(item)}>{item.state==='running'?'대화 열기':'종료 출력 보기'}</button>
    </li>)}</ul></section>}
    {loaded&&!shown.length&&<p>{props.query?'검색에 맞는 대화가 없습니다.':archived?'보관한 대화가 없습니다.':'저장된 대화가 없습니다.'}</p>}
    <ul>{shown.map(({record,project,projectLabel,requestPreview})=>{
      const live=props.sessions.find(s=>s.id===record.sessionId&&s.targetId===record.targetId&&s.agent===record.agent);
      const waiting=pending.some(r=>r.conversationId===record.id),known=availability[record.id],blocked=record.state!=='running'&&!!known&&NOT_OPENABLE.has(known);
      const resumable=record.state!=='running'&&!blocked;
      return <li key={record.id} data-testid="history-row" data-conversation-id={record.id} data-availability={known}>
        <div className="workroom-history-main"><strong>{record.title||`${projectLabel} · ${record.agent}`}</strong>{requestPreview&&<p className="workroom-history-preview" data-testid="history-preview" title={requestPreview}>{requestPreview}</p>}<small>{projectLabel} · {record.accountLabel} · {new Date(record.createdAt).toLocaleString('ko-KR')} · {record.state==='running'?'실행 중':record.state==='detached'?'앱 재시작으로 끊김':'종료'}{blocked?` · ${RESTART_AVAILABILITY_PHRASE[known!]}`:''}</small></div>
        {editing===record.id?<form onSubmit={e=>{e.preventDefault();void mutation(record,'rename');}}><input aria-label="대화 제목" maxLength={192} value={title} onChange={e=>setTitle(e.target.value)} autoFocus/><button type="submit" className="session-directory-button" disabled={!!busy}>제목 저장</button><button type="button" className="session-directory-button" onClick={()=>setEditing('')}>취소</button></form>:<div className="workroom-history-actions">
          {resumable&&<button type="button" className="session-directory-button session-directory-button--primary" data-testid="history-resume" disabled={!!busy||waiting||!project} onClick={()=>void inspect(record)}>이어 열기</button>}
          {live&&<button type="button" className={`session-directory-button${resumable?'':' session-directory-button--primary'}`} disabled={!!busy} onClick={()=>void props.onOpen(live,record.title)}>{live.state==='running'?'대화 열기':'종료 출력 보기'}</button>}
          {resumable&&!project&&<span className="workroom-history-hint">프로젝트 등록이 해제되어 열 수 없습니다.</span>}
          {waiting&&<span className="workroom-history-hint">이전 재개 결과를 먼저 확인하세요.</span>}
          <span className="workroom-history-secondary">
            <button type="button" className="session-directory-button session-directory-button--ghost" data-testid="history-turns-toggle" aria-expanded={turnsShown===record.id} onClick={()=>setTurnsShown(shown=>shown===record.id?'':record.id)}>{turnsShown===record.id?'턴 접기':'턴 보기'}</button>
            <button type="button" className="session-directory-button session-directory-button--ghost" disabled={!!busy||waiting} onClick={()=>{setEditing(record.id);setTitle(record.title);}}>제목 변경</button>
            <button type="button" className="session-directory-button session-directory-button--ghost" disabled={!!busy||waiting} onClick={()=>void mutation(record,archived?'unarchive':'archive')}>{archived?'목록으로 복원':'보관'}</button>
          </span>
        </div>}
        {turnsShown===record.id&&<SavedConversationTurns conversationId={record.id} sessionId={record.sessionId} live={live} onOpen={session=>props.onOpen(session,record.title)}/>}
      </li>;
    })}</ul>
    {review&&<div className="workroom-history-review" role="region" aria-label="대화 연결 확인" data-testid="history-review"><strong>{review.record.title||'저장된 대화'} · 연결 확인</strong><p>{review.value.reason}</p>
      {review.value.reason===WORKROOM_RESUME_UNSETTLED_REASON&&(settleArmed
        ?<><p>{RESTART_SETTLE_WARNING}</p><button type="button" className="session-directory-button" data-testid="history-settle-yes" disabled={!!busy} onClick={()=>void settle(review.record,review.value.revision)}>세션 목록에서 열려 있지 않은 것을 확인했음</button><button type="button" className="session-directory-button" disabled={!!busy} onClick={()=>setSettleArmed(0)}>취소</button></>
        :<button type="button" className="session-directory-button" data-testid="history-settle" disabled={!!busy} onClick={()=>setSettleArmed(Date.now())}>확인했음</button>)}
      <button type="button" className="session-directory-button" disabled={!!busy} onClick={()=>{setReview(null);setSettleArmed(0);}}>닫기</button></div>}
    {(cursors.length>0||next)&&<nav aria-label="저장된 대화 페이지"><button type="button" className="session-directory-button" disabled={!cursors.length||!!busy||!loaded&&!error} onClick={()=>{setRecords([]);setLoaded(false);setError('');setBefore(cursors.at(-1));setCursors(cursors.slice(0,-1));setReview(null);}}>이전 기록 페이지</button><span>{cursors.length+1}페이지</span><button type="button" className="session-directory-button" disabled={!next||!!busy||!loaded} onClick={()=>{setRecords([]);setLoaded(false);setError('');setCursors([...cursors,before]);setBefore(next!);setReview(null);}}>다음 기록 페이지</button></nav>}
  </section>;
}
