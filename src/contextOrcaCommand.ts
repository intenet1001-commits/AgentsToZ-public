import {createHash,randomUUID} from 'node:crypto';
import type {ContextOrcaCommandRequest} from './contextSessionCommand';
import type {OrcaSavedCompactionBinding,SavedCompactionProof} from './automaticSavedCompaction';
import type {AutomaticCompactionOutcome} from './contextCommandEvidence';
import {inspectOrcaSessionBinding,orcaPaneLeafId,type OrcaSessionBinding} from './orcaSessionLookup';
import type {OrcaClaudeCurrentSession} from './orcaClaudeCurrentSession';
import {orcaClaudeQuestionRef,orcaClaudeQuestionScreen,readOrcaClaudeQuestion} from './orcaClaudeQuestion';
import type {WorkroomConversationJournal} from './workroomConversationJournal';
import {submissionKey,submissionOwnerDigest,type StoredSubmission} from './workroomSubmissions';

/**
 * Native /compact and /clear for a Claude Code running in an Orca terminal (user decision 2026-10-29: 「Orca Claude에도
 * 보낸다」). There is no Workroom session to hold: the server finds the terminal again from the row's captured identity
 * (context snapshot `orcaPaneKey`·`orcaWorktreeId` → Claude's current process session → exactly ONE live runtime
 * handle) and never takes a handle, path or text from the caller.
 *
 * Before the write: memory saved and synced (checked twice: before the terminal is resolved and again after Orca's
 * own idle signal), then a rendered screen whose Claude composer is empty with no turn running. The screen read is the
 * last look before the write — only one `terminal show` and the local journal sit between them, never a memory or network
 * check, because Orca's prompt delivery types into whatever the composer holds. The send carries the request ID as
 * Orca's `--retry-request` identity and its receipt must name the same runtime, handle and process incarnation.
 *
 * Every request the host answers leaves a durable receipt in the Workroom submission journal, refusals included, so a
 * lost reply always resolves. An outcome that is not proven is `unknown`: that session is fenced and nothing is ever
 * sent again for it until a person acknowledges that one receipt (acknowledge). Acknowledging a request the host never
 * recorded leaves a tombstone under its key, so a late arrival of that request is refused, never sent. Nothing here
 * releases a fence by itself.
 */
export const CONTEXT_ORCA_RECEIPT_OWNER='local-context-orca';
const ORCA_QUESTION_RECEIPT_OWNER='local-orca-question';
const PROMPT_DELIVERY='terminal.prompt-delivery.v1';
/** Not a project: keeps these receipts out of a project's correction-task summary. */
const RECEIPT_TARGET='orca-context';

export type ContextOrcaOutcome={state:'written'}|{state:'rejected';error:string}|{state:'unknown';error:string};
type Journal=Pick<WorkroomConversationJournal,'bootId'|'submission'|'prepareSubmission'|'transitionSubmission'|'unsettledSubmissions'|'acknowledgeSubmission'>;
export interface ContextOrcaHost {
  /** The row's own capture (context/<providerSessionId>.json), or null. */
  snapshot(providerSessionId:string):Record<string,unknown>|null;
  /** Orca's persisted workspace session (src/orcaProfileState.ts). */
  sessionState():{kind:'ok';state:unknown}|{kind:'unavailable'};
  currentClaudeSession(binding:OrcaSessionBinding,cwd:string):OrcaClaudeCurrentSession|null;
  questionTranscript?(providerSessionId:string):string|null;
  cli():string|null;
  /** One CLI call with `--json` appended. Resolves the parsed JSON document; rejects when the call or its output is unreadable. */
  run(cli:string,args:string[],timeoutMs:number):Promise<unknown>;
  /** Throws (with the reason) unless this session's project memory is saved and backed up. */
  verifyMemory(snapshot:Record<string,unknown>):Promise<void>;
  journal():Journal;
  /** Serializes every Orca CLI use in this process (api-server withOrcaLock). */
  lock<T>(work:()=>Promise<T>):Promise<T>;
  submitObserveSeconds?:number;
}

const object=(value:unknown):Record<string,unknown>|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const text=(value:unknown):string|null=>typeof value==='string'&&value.trim()?value:null;
class Refused extends Error {}
const refuse=(message:string):never=>{throw new Refused(message);};
function envelope(raw:unknown){
  const root=object(raw);
  if(!root||root.ok!==true)return null;
  return {body:object(root.result)??{},runtimeId:text(object(root._meta)?.runtimeId)};
}

/** Claude's composer is the prompt line between the two rules at the bottom of its screen. A draft, an approval list
 *  (`❯ 1. Yes`) or a running turn (「esc to interrupt」) is not an empty composer. */
export function claudeOrcaComposerEmpty(rows:readonly string[]):boolean {
  const lines=rows.map(row=>row.replace(/ /g,' '));
  if(lines.some(line=>/esc to interrupt/i.test(line)))return false;
  const rule=/^\s*[─━]{5,}\s*$/;
  for(let i=lines.length-2;i>=1;i--){
    if(!/^\s*[❯>]/.test(lines[i]!))continue;
    return /^\s*[❯>]\s*$/.test(lines[i]!)&&rule.test(lines[i-1]!)&&rule.test(lines[i+1]!);
  }
  return false;
}

interface Live {cli:string;handle:string;runtimeId:string;incarnationId:string}
async function verifiedTerminal(host:Pick<ContextOrcaHost,'cli'|'run'>,binding:OrcaSessionBinding):Promise<Live> {
  const cli=host.cli();if(!cli)return refuse('Orca CLI를 찾지 못했습니다. 명령을 보내지 않았습니다.');
  const status=envelope(await host.run(cli,['status'],5_000).catch(()=>null)),runtime=object(status?.body.runtime);
  const runtimeId=text(runtime?.runtimeId);
  if(!status||object(status.body.app)?.running!==true||runtime?.reachable!==true||!runtimeId||status.runtimeId!==runtimeId)return refuse('Orca 실행 상태를 확인하지 못했습니다. 명령을 보내지 않았습니다.');
  if(!Array.isArray(runtime.capabilities)||!runtime.capabilities.includes(PROMPT_DELIVERY))return refuse('이 Orca는 전송 영수증을 지원하지 않습니다. Orca를 업데이트한 뒤 다시 실행하세요. 명령을 보내지 않았습니다.');
  const listed=envelope(await host.run(cli,['terminal','list','--limit','1000'],8_000).catch(()=>null));
  const leaf=orcaPaneLeafId(binding);
  const rows=listed?.runtimeId===runtimeId&&listed.body.truncated!==true&&Array.isArray(listed.body.terminals)?listed.body.terminals:[];
  // Orca gives an unattached terminal synthetic list IDs. Its recorded pane,
  // runtime process and Claude's own local process still have to agree.
  const found=rows.map(object).filter(row=>row&&row.worktreeId===binding.worktreeId&&row.connected===true
    &&(row.orphaned===true?row.recordedPaneKey===binding.paneKey:row.tabId===binding.tabId&&row.leafId===leaf));
  const handle=found.length===1?text(found[0]?.handle):null;
  if(!handle)return refuse('Orca에서 이 대화의 터미널을 하나로 확인하지 못했습니다. 명령을 보내지 않았습니다.');
  const shown=envelope(await host.run(cli,['terminal','show','--terminal',handle],8_000).catch(()=>null)),terminal=object(shown?.body.terminal);
  const incarnationId=text(terminal?.incarnationId);
  if(!shown||shown.runtimeId!==runtimeId||!terminal||terminal.handle!==handle||terminal.tabId!==binding.tabId||terminal.worktreeId!==binding.worktreeId
    ||!leaf||terminal.leafId!==leaf||!incarnationId||terminal.orphaned===true
    &&(terminal.recordedPaneKey!==binding.paneKey||found[0]?.incarnationId!==incarnationId))
    return refuse('Orca 터미널을 다시 검증하지 못했습니다. 명령을 보내지 않았습니다.');
  if(terminal.agentIdentity!=='claude'||terminal.connected!==true||terminal.writable!==true||terminal.executionHostId!=='local')return refuse('이 Orca 터미널이 이 Mac의 Claude Code로 확인되지 않았습니다. 명령을 보내지 않았습니다.');
  return {cli,handle,runtimeId,incarnationId};
}

const BUSY='Claude가 작업 중이거나 입력칸·승인 화면이 사용 중입니다. 입력 대기 상태에서 다시 실행하세요. 명령을 보내지 않았습니다.';
async function waitIdle(host:ContextOrcaHost,live:Live){
  const waited=envelope(await host.run(live.cli,['terminal','wait','--terminal',live.handle,'--for','tui-idle','--timeout-ms','1500'],8_000).catch(()=>null)),wait=object(waited?.body.wait);
  if(!waited||waited.runtimeId!==live.runtimeId||wait?.handle!==live.handle||wait.condition!=='tui-idle'||wait.satisfied!==true)return refuse(BUSY);
}
async function assertComposerEmpty(host:ContextOrcaHost,live:Live){
  const read=envelope(await host.run(live.cli,['terminal','read','--terminal',live.handle,'--screen','--limit','80'],8_000).catch(()=>null)),terminal=object(read?.body.terminal);
  if(!read||read.runtimeId!==live.runtimeId||terminal?.handle!==live.handle||terminal.source!=='screen'||!Array.isArray(terminal.tail)||!terminal.tail.every(row=>typeof row==='string'))
    return refuse('Orca 화면을 확인하지 못했습니다. 명령을 보내지 않았습니다.');
  if(typeof terminal.draft==='string'&&terminal.draft.trim()||!claudeOrcaComposerEmpty(terminal.tail as string[]))return refuse(BUSY);
}

/** Right before the write, as teamExternalHost.submit does: still the same runtime, handle and process incarnation. */
async function assertUnchanged(host:ContextOrcaHost,live:Live){
  const shown=envelope(await host.run(live.cli,['terminal','show','--terminal',live.handle],8_000).catch(()=>null)),terminal=object(shown?.body.terminal);
  if(!shown||shown.runtimeId!==live.runtimeId||terminal?.handle!==live.handle||terminal.incarnationId!==live.incarnationId||terminal.connected!==true||terminal.writable!==true)
    return refuse('Orca 터미널이 그사이 바뀌었습니다. 명령을 보내지 않았습니다.');
}

function bindingOf(host:Pick<ContextOrcaHost,'snapshot'|'sessionState'|'currentClaudeSession'>,providerSessionId:string){
  const snapshot=host.snapshot(providerSessionId),context=object(snapshot?.launchContext);
  const paneKey=text(context?.orcaPaneKey),worktreeId=text(context?.orcaWorktreeId),cwd=text(snapshot?.cwd);
  const [tabId,leaf,...extra]=(paneKey??'').split(':');
  if(!snapshot||!paneKey||!worktreeId||!cwd||!tabId||!leaf||extra.length)return refuse('이 대화의 Orca 터미널 정보가 없습니다. 명령을 보내지 않았습니다.');
  const persisted=host.sessionState();
  const saved=persisted.kind==='ok'?inspectOrcaSessionBinding(persisted.state,providerSessionId,paneKey):null;
  if(saved?.kind==='ambiguous'||saved?.kind==='one'&&(saved.value.worktreeId!==worktreeId||saved.value.tabId!==tabId))
    return refuse('Orca의 저장된 세션과 이 대화가 일치하지 않습니다. 명령을 보내지 않았습니다.');
  const binding={paneKey,tabId,worktreeId},active=host.currentClaudeSession(binding,cwd);
  if(active?.sessionId!==providerSessionId)return refuse('Claude Code의 현재 대화가 바뀌었거나 확인되지 않습니다. 명령을 보내지 않았습니다.');
  return {snapshot,binding,cwd,active};
}

function sessionStillCurrent(host:Pick<ContextOrcaHost,'currentClaudeSession'>,binding:OrcaSessionBinding,cwd:string,
  previous:OrcaClaudeCurrentSession,idleRequired=false):boolean{
  const active=host.currentClaudeSession(binding,cwd);
  return active?.sessionId===previous.sessionId&&active.pid===previous.pid&&active.processStart===previous.processStart
    &&(!idleRequired||active.idle);
}

/** 「에이전트 화면」 on the phone: the rendered screen rows of this conversation's own Orca terminal, found the same way as
 *  the commands above (capture → Claude's current process session → exactly one live handle), read-only. Null whenever any step is
 *  not proven — a guess could show another terminal's text. */
export function readContextOrcaScreen(host:Pick<ContextOrcaHost,'snapshot'|'sessionState'|'currentClaudeSession'|'cli'|'run'|'lock'>,providerSessionId:string,allowed:()=>boolean=()=>true):Promise<string[]|null>{
  return host.lock(async()=>{
    try{
      const {binding,cwd,active}=bindingOf(host,providerSessionId);
      const live=await verifiedTerminal(host,binding);
      if(!allowed())return null;
      const read=envelope(await host.run(live.cli,['terminal','read','--terminal',live.handle,'--screen','--limit','80'],8_000).catch(()=>null)),terminal=object(read?.body.terminal);
      if(!read||read.runtimeId!==live.runtimeId||terminal?.handle!==live.handle||terminal.source!=='screen'
        ||!Array.isArray(terminal.tail)||!terminal.tail.every(row=>typeof row==='string'))return null;
      if(!allowed()||!sessionStillCurrent(host,binding,cwd,active))return null;
      return terminal.tail as string[];
    }catch{return null;}
  });
}

export function interruptContextOrcaTurn(host:ContextOrcaHost,providerSessionId:string,allowed:()=>boolean):Promise<ContextOrcaOutcome['state']>{
  return host.lock(async()=>{
    try {
      if(!allowed())return 'rejected';
      const {binding,cwd,active}=bindingOf(host,providerSessionId);
      if(active.idle)return 'rejected';
      const live=await verifiedTerminal(host,binding);
      const read=envelope(await host.run(live.cli,['terminal','read','--terminal',live.handle,'--screen','--limit','80'],8_000));
      const terminal=object(read?.body.terminal);
      if(read?.runtimeId!==live.runtimeId||terminal?.handle!==live.handle||terminal.source!=='screen'
        ||!Array.isArray(terminal.tail)||!terminal.tail.some(row=>typeof row==='string'&&/^\s*(?:[─│·⏵›❯]\s*)?esc to interrupt\s*$/i.test(row)))return 'rejected';
      await assertUnchanged(host,live);
      if(!allowed()||!sessionStillCurrent(host,binding,cwd,active)||host.currentClaudeSession(binding,cwd)?.idle!==false)return 'rejected';
      try {
        const result=envelope(await host.run(live.cli,['terminal','send','--terminal',live.handle,'--text','\x1b'],4_000));
        const send=object(result?.body.send);
        if(result?.runtimeId!==live.runtimeId||send?.handle!==live.handle||send.bytesWritten!==1)return 'unknown';
        return send.accepted===true?'written':'unknown';
      } catch {return 'unknown';}
    } catch {return 'rejected';}
  });
}

type RequestIdentity={providerSessionId:string;requestId:string};
const keyFor=(request:RequestIdentity,owner=CONTEXT_ORCA_RECEIPT_OWNER)=>submissionKey({owner,sessionId:request.providerSessionId},'context_'+request.requestId);
/** Never equal to an execute fingerprint: a request a person released before the host ever recorded it. */
const tombstoneOf=(request:RequestIdentity)=>JSON.stringify(['orca-context-acknowledged',request.providerSessionId]);
const liveBinding=(live:Live)=>JSON.stringify([live.runtimeId,live.handle,live.incarnationId]);
function receiptOf(journal:Journal,request:RequestIdentity,fingerprint:string,binding:string,state:'prepared'|'rejected',acknowledgedAt?:string,owner=CONTEXT_ORCA_RECEIPT_OWNER):StoredSubmission {
  return {key:keyFor(request,owner),id:'context_'+request.requestId,owner:submissionOwnerDigest(owner),sessionId:request.providerSessionId,targetId:RECEIPT_TARGET,
    binding,revision:0,fingerprint,intentHash:fingerprint,epoch:randomUUID(),bootId:journal.bootId,state,...(acknowledgedAt?{acknowledgedAt}:{})};
}
// Outside the lock a prepared row is never in flight: it was never written. write_started without an outcome is unknown.
const reported=(record:StoredSubmission)=>record.state==='write_started'?'unknown':record.state==='prepared'?'rejected':record.state;

export interface OrcaLiveQuestion {
  ref:string;
  screenProof:string;
  question:string;
  options:string[];
}

/** The reference comes from Claude's tool call while screenProof fixes the
 * actual numbered selection shown to the person. */
export function readContextOrcaQuestion(host:ContextOrcaHost,sessionId:string,rows:readonly string[]):OrcaLiveQuestion|null{
  const path=host.questionTranscript?.(sessionId),cwd=text(host.snapshot(sessionId)?.cwd);
  if(!path||!cwd)return null;
  const item=readOrcaClaudeQuestion(path,sessionId,cwd);
  const screenProof=item&&orcaClaudeQuestionScreen(item,rows,sessionId);
  return item&&screenProof?{ref:orcaClaudeQuestionRef(item,sessionId),screenProof,question:item.question,options:item.options}:null;
}

export async function observeContextOrcaQuestion(host:ContextOrcaHost,sessionId:string,allowed:()=>boolean):Promise<OrcaLiveQuestion|null>{
  const path=host.questionTranscript?.(sessionId),cwd=text(host.snapshot(sessionId)?.cwd);
  if(!path||!cwd||!allowed())return null;
  const before=readOrcaClaudeQuestion(path,sessionId,cwd);
  if(!before||before.answer!==null)return null;
  const screen=await readContextOrcaScreen(host,sessionId,allowed);
  if(!screen||!allowed())return null;
  const after=readContextOrcaQuestion(host,sessionId,screen);
  return after?.ref===orcaClaudeQuestionRef(before,sessionId)?after:null;
}

export function answerContextOrcaQuestion(host:ContextOrcaHost,sessionId:string,question:OrcaLiveQuestion,option:number,allowed:()=>boolean){
  return host.lock(async():Promise<ContextOrcaOutcome>=>{
    const rejected=(error:string):ContextOrcaOutcome=>({state:'rejected',error});
    const unknown:ContextOrcaOutcome={state:'unknown',error:'Claude Code의 답 기록을 확인하지 못했습니다. 같은 답을 다시 보내지 않습니다.'};
    const selected=question.options[option-1];
    if(!allowed()||!Number.isInteger(option)||!selected||!/^[a-f0-9]{64}$/.test(question.ref))return rejected('질문이나 선택 권한이 바뀌었습니다.');
    const request={providerSessionId:sessionId,requestId:'question_'+question.ref};
    const journal=host.journal(),key=keyFor(request,ORCA_QUESTION_RECEIPT_OWNER),fingerprint=JSON.stringify(['orca-question',question.ref,option]);
    const previous=journal.submission(key);
    if(previous?.fingerprint!==undefined&&previous.fingerprint!==fingerprint)return rejected('이미 다른 답을 처리한 질문입니다.');
    if(previous?.state==='written')return {state:'written'};
    let writeStarted=false;
    const settle=(to:'written'|'unknown')=>{
      try{journal.transitionSubmission(key,'write_started',to);return true;}catch{return false;}
    };
    try{
      const {binding,cwd,active}=bindingOf(host,sessionId);
      const path=host.questionTranscript?.(sessionId);
      if(!path)return rejected('현재 질문의 Claude Code 기록을 찾지 못했습니다.');
      const current=()=>readOrcaClaudeQuestion(path,sessionId,cwd);
      const matches=()=>{const item=current();return !!item&&orcaClaudeQuestionRef(item,sessionId)===question.ref&&item.answer===selected;};
      if(previous){
        if(!matches())return unknown;
        try{journal.transitionSubmission(key,previous.state,'written');}catch{/* The original Claude result still proves the answer. */}
        return {state:'written'};
      }
      if(journal.unsettledSubmissions(submissionOwnerDigest(CONTEXT_ORCA_RECEIPT_OWNER),sessionId,1).length)return unknown;
      const live=await verifiedTerminal(host,binding);
      const screen=envelope(await host.run(live.cli,['terminal','read','--terminal',live.handle,'--screen','--limit','80'],8_000)),terminal=object(screen?.body.terminal);
      const item=current();
      if(!screen||screen.runtimeId!==live.runtimeId||terminal?.handle!==live.handle||terminal.source!=='screen'
        ||!Array.isArray(terminal.tail)||!terminal.tail.every(row=>typeof row==='string')||!item
        ||orcaClaudeQuestionRef(item,sessionId)!==question.ref
        ||orcaClaudeQuestionScreen(item,terminal.tail,sessionId)!==question.screenProof)
        return rejected('현재 선택지가 바뀌었습니다. 원래 질문을 다시 읽으세요.');
      await assertUnchanged(host,live);
      if(!allowed()||!sessionStillCurrent(host,binding,cwd,active))return rejected('Claude Code의 현재 대화가 바뀌었습니다.');
      const latest=current();
      if(!latest||latest.answer!==null||latest.options[option-1]!==selected||orcaClaudeQuestionRef(latest,sessionId)!==question.ref)
        return rejected('이미 닫혔거나 바뀐 질문입니다.');
      journal.prepareSubmission(receiptOf(journal,request,fingerprint,liveBinding(live),'prepared',undefined,ORCA_QUESTION_RECEIPT_OWNER));
      journal.transitionSubmission(key,'prepared','write_started');
      writeStarted=true;
      // Raw single-digit input is never replayed. Orca's own retry request
      // accepts only a text-plus-Enter prompt, which can choose a different row.
      await host.run(live.cli,['terminal','send','--terminal',live.handle,'--text',String(option)],8_000);
      for(let probe=0;probe<12;probe++){
        if(matches())return settle('written')?{state:'written'}:unknown;
        await Bun.sleep(150);
      }
    }catch(error){
      if(!writeStarted)return rejected(error instanceof Refused?error.message:'Orca의 현재 질문을 확인하지 못했습니다.');
    }
    settle('unknown');
    return unknown;
  });
}

async function execute(host:ContextOrcaHost,request:RequestIdentity,delivery:{
  text:string;fingerprint:string;verifyMemory:boolean;allowed:()=>boolean;
  beforeSend?:()=>void;
}):Promise<ContextOrcaOutcome> {
  const journal=host.journal(),key=keyFor(request),owner=submissionOwnerDigest(CONTEXT_ORCA_RECEIPT_OWNER);
  const {fingerprint,allowed}=delivery;
  if(!allowed())return {state:'rejected',error:'이 프로젝트의 입력 권한이 변경되었습니다.'};
  const previous=journal.submission(key);
  if(previous){
    // The same request again is answered from its receipt; it is never written twice.
    if(previous.fingerprint===tombstoneOf(request))return {state:'rejected',error:'이 요청은 「미확정 해제」로 이미 정리됐습니다. 명령을 보내지 않았습니다.'};
    if(previous.fingerprint!==fingerprint)return {state:'rejected',error:'같은 요청 ID의 내용이 다릅니다. 명령을 보내지 않았습니다.'};
    const state=reported(previous);
    return state==='written'?{state}:state==='rejected'?{state,error:'이 요청은 보내기 전에 중단됐습니다.'}:{state:'unknown',error:'이 요청의 전송 결과가 미확정입니다. 자동으로 다시 보내지 않습니다.'};
  }
  // A refusal is a durable `rejected` receipt too: a reply lost on the way back (sidecar restart, the proxy's read timeout
  // while this waited for the Orca lock) then resolves to "not sent" instead of a fence no button can release.
  const refused=(error:string,binding='[]'):ContextOrcaOutcome=>{
    try{journal.prepareSubmission(receiptOf(journal,request,fingerprint,binding,'rejected'));}catch{/* still not sent; a lost reply stays fenced until acknowledged */}
    return {state:'rejected',error};
  };
  if(journal.unsettledSubmissions(owner,request.providerSessionId,1).length)
    return refused('이 대화에 결과가 미확정인 컨텍스트 명령이 있습니다. 직접 확인한 뒤 「미확정 해제」를 눌러야 다시 보낼 수 있습니다.');
  let live:Live|undefined;
  try{
    const {snapshot,binding,cwd,active}=bindingOf(host,request.providerSessionId);
    if(delivery.verifyMemory)await host.verifyMemory(snapshot);
    live=await verifiedTerminal(host,binding);
    await waitIdle(host,live);
    // The idle wait can take seconds; memory written meanwhile must be saved and synced again. This slow check runs
    // before the screen read, so nothing but one `show` separates the empty composer from the write.
    if(delivery.verifyMemory)await host.verifyMemory(snapshot);
    await assertComposerEmpty(host,live);
    await assertUnchanged(host,live);
    if(!sessionStillCurrent(host,binding,cwd,active,true))return refused('Claude Code의 현재 대화 또는 입력 상태가 바뀌었습니다. 명령을 보내지 않았습니다.',liveBinding(live));
  }catch(error){return refused(error instanceof Error?error.message:String(error),live&&liveBinding(live));}
  if(!allowed())return refused('이 프로젝트의 입력 권한이 변경되었습니다.',liveBinding(live));
  const record=receiptOf(journal,request,fingerprint,liveBinding(live),'prepared');
  try{journal.prepareSubmission(record);journal.transitionSubmission(key,'prepared','write_started');}
  catch(error){
    try{journal.transitionSubmission(key,'prepared','rejected');}catch{/* never prepared, or still fenced until restart */}
    return {state:'rejected',error:`전송 기록을 남기지 못해 명령을 보내지 않았습니다. (${error instanceof Error?error.message:String(error)})`};
  }
  const unknown=(error:string):ContextOrcaOutcome=>{try{journal.transitionSubmission(key,'write_started','unknown');}catch{/* stays write_started: still fenced */}return {state:'unknown',error};};
  const settle=(to:'written'|'rejected')=>{try{journal.transitionSubmission(key,'write_started',to);return true;}catch{return false;}};
  const retryId=delivery.verifyMemory?request.requestId:followupRetryUuid(request);
  try{delivery.beforeSend?.();}catch(error){
    const reason=error instanceof Error?error.message:'원래 대화 기록을 확인하지 못했습니다.';
    return settle('rejected')?{state:'rejected',error:reason}:unknown('전송 기록을 정리하지 못했습니다. 자동으로 다시 보내지 않습니다.');
  }
  let raw:unknown;
  try{
    raw=await host.run(live.cli,['terminal','send','--terminal',live.handle,'--text',delivery.text,'--enter',
      '--wait-submit',String(Math.max(1,Math.min(10,host.submitObserveSeconds??2))),'--retry-request',retryId],30_000);
  }catch{return unknown('Orca 전송 결과를 확인하지 못했습니다. 같은 명령을 다시 보내지 말고 Orca 화면을 확인하세요.');}
  const sent=envelope(raw),send=object(sent?.body.send),prompt=object(send?.prompt);
  if(!sent||sent.runtimeId!==live.runtimeId||send?.handle!==live.handle||prompt?.processIncarnation!==live.incarnationId
    ||!delivery.verifyMemory&&prompt?.requestId!==retryId)
    return unknown('Orca가 같은 터미널·프로세스로 받았는지 확인하지 못했습니다. 같은 명령을 다시 보내지 말고 Orca 화면을 확인하세요.');
  if(send.accepted===false)return settle('rejected')?{state:'rejected',error:'Orca가 입력을 받지 않았습니다. 명령은 전송되지 않았습니다.'}:unknown('전송 기록을 정리하지 못했습니다. 자동으로 다시 보내지 않습니다.');
  if(send.accepted!==true)return unknown('Orca 전송 결과가 미확정입니다. 같은 명령을 다시 보내지 말고 Orca 화면을 확인하세요.');
  return settle('written')?{state:'written'}:unknown('전송 기록을 저장하지 못했습니다. 자동으로 다시 보내지 않습니다.');
}

/** The V2 caller invokes this only after the exact local save has committed. */
export class OrcaSavedCompactions {
  private attempts=new Map<string,{outcome:AutomaticCompactionOutcome;read:SavedCompactionProof<OrcaSavedCompactionBinding>['readResult']}>();
  constructor(private host:ContextOrcaHost,private now:()=>number=Date.now){}

  async compact(proof:SavedCompactionProof<OrcaSavedCompactionBinding>):Promise<ContextOrcaOutcome['state']>{
    const {binding,requestId}=proof;
    let sentAt:number|undefined;
    const request={providerSessionId:binding.providerSessionId,requestId};
    const result=await this.host.lock(()=>execute(this.host,request,{
      text:'/compact',verifyMemory:false,allowed:proof.stillCurrent,beforeSend:()=>{sentAt=this.now();},
      fingerprint:JSON.stringify(['orca-post-save-compact',binding.providerSessionId,binding.worktreeId,binding.paneKey]),
    }));
    if(sentAt!==undefined&&result.state!=='rejected'){
      this.attempts.delete(binding.providerSessionId);
      this.attempts.set(binding.providerSessionId,{outcome:{state:'waiting',sentAt},read:proof.readResult});
      while(this.attempts.size>16)this.attempts.delete(this.attempts.keys().next().value!);
    }
    return result.state;
  }

  outcome(providerSessionId:string):AutomaticCompactionOutcome|undefined{
    const attempt=this.attempts.get(providerSessionId);
    if(!attempt)return;
    const {sentAt}=attempt.outcome,elapsed=this.now()-sentAt;
    if(elapsed>10*60_000){this.attempts.delete(providerSessionId);return;}
    if(attempt.outcome.state!=='waiting')return attempt.outcome;
    const record=attempt.read(sentAt);
    if(record)attempt.outcome={state:'completed',sentAt,record};
    else if(elapsed>=5*60_000)attempt.outcome={state:'unconfirmed',sentAt};
    return attempt.outcome;
  }
}

/** Keep the original voice request in the local journal and derive Orca's required UUID from that identity. */
function followupRetryUuid(request:RequestIdentity):string{
  const hex=createHash('sha256').update(JSON.stringify(['agentstoz-orca-followup',request.providerSessionId,request.requestId])).digest('hex');
  const variant=((Number.parseInt(hex[16]!,16)&3)|8).toString(16);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-${variant}${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

/** Ordinary user-confirmed text only, through the same guarded composer and durable Orca receipt. */
export function performContextOrcaFollowup(host:ContextOrcaHost,request:RequestIdentity,text:string,allowed:()=>boolean,beforeSend?:()=>void):Promise<ContextOrcaOutcome>{
  if(!text.trim()||Buffer.byteLength(text)>4000||text.trimStart().startsWith('/')||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)){
    return Promise.resolve({state:'rejected',error:'대화에 보낼 일반 지시를 입력하세요. Claude 슬래시 명령은 원래 화면에서 실행하세요.'});
  }
  return host.lock(()=>execute(host,request,{text,allowed,beforeSend,verifyMemory:false,
    fingerprint:JSON.stringify(['orca-followup',request.providerSessionId,createHash('sha256').update(text).digest('hex')])}));
}

/** context.orca.execute · receipt · acknowledge, all under the one Orca lock so an acknowledgement never races a send. */
export function performContextOrcaCommand(host:ContextOrcaHost,request:ContextOrcaCommandRequest){
  return host.lock(async()=>{
    if(request.operation==='context.orca.execute')return execute(host,request,{text:`/${request.command}`,verifyMemory:true,allowed:()=>true,
      fingerprint:JSON.stringify(['orca-context',request.command,request.providerSessionId])});
    const journal=host.journal(),key=keyFor(request),record=journal.submission(key);
    if(!record){
      if(request.operation==='context.orca.receipt')return {state:'not-found' as const};
      // A person released a request this host never recorded (its reply was lost before it arrived, or it never will).
      // The tombstone keeps its key: if it arrives after all, it is refused and never sent.
      journal.prepareSubmission(receiptOf(journal,request,tombstoneOf(request),'[]','rejected',new Date().toISOString()));
      return {state:'not-found' as const,acknowledged:true};
    }
    if(request.operation==='context.orca.receipt')return {state:reported(record),acknowledged:!!record.acknowledgedAt};
    // A settled outcome has no fence to release; it is reported so the dock can drop its own pending mark.
    const state=reported(record);
    if(state==='written'||state==='rejected')return {state,acknowledged:!!record.acknowledgedAt};
    const acknowledged=journal.acknowledgeSubmission(key);
    return {state:reported(acknowledged),acknowledged:true};
  });
}

