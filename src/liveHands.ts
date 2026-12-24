import {agrees,sensitiveField,changesSensitiveSetting,directCorner,handsLaunchApps,type Corner,type HandsTarget,type HandsCallButton,type HandsValueTarget,type HandsSelectionTarget,type HandsWindowTarget} from './liveHandsCommand';
import {COMPUTER_USE_REMOTE_CALLER_REFUSED,COMPUTER_USE_SCOPE_REF,protectedScopeBundle,remoteDesktopClientBundle} from './computerUseScopeProtocol';
import {handsPressTiming,handsButtonMiss,handsLabelAlternatives,handsMissMayPass,handsReadBack,type HandsMiss} from './handsPressReading';

type Row=Record<string,unknown>;
function row(v:unknown):v is Row{return !!v&&typeof v==='object'&&!Array.isArray(v);}
export interface HandsControl {
  current?():boolean;
  observe():Promise<unknown>;
  press(observationId:string,ref:string,requestId:string):Promise<unknown>;
  release?():void;
}
export interface HandsFieldControl extends Pick<HandsControl,'observe'|'release'> {
  setValue(observationId:string,ref:string,requestId:string,text:string):Promise<unknown>;
  select?(observationId:string,ref:string,requestId:string,target:HandsSelectionTarget):Promise<unknown>;
}
export interface HandsWindowControl extends Pick<HandsControl,'release'> {
  observeWindows():Promise<unknown>;
  close(observationId:string,ref:string,requestId:string):Promise<unknown>;
}
export interface HandsInstalledInstance {
  bundleId:string;
  pid:number;
  current():Promise<boolean>;
}
// Kept in the native host for a single launch → input request, never serialized.
export type HandsLaunchGuard=(path:string,bundleId:string,serial:string)=>boolean|Promise<boolean>;
type DirectionDecision={corner:Corner;current:()=>boolean;reused?:boolean};
export interface HandsDecision {
  ready():boolean;
  paused?():boolean;
  forget?(owner:string):void;
  resolve(position:string,signal:AbortSignal,source:'voice'|'mcp',owner?:string,authorized?:()=>boolean):Promise<DirectionDecision|null>;
}
export type HandsOpen=(active:()=>boolean,bundleId:string)=>Promise<HandsControl>;
type HandsLookup=(name:string,active:()=>boolean)=>Promise<HandsInstalledInstance|undefined>;
export const handsHelp='핸즈 · “사파리 열어”, “파인더 검색창에 사진 입력해”, “계산기에서 7 버튼 눌러 줘”, “핸즈 멈춰”';
type Route='local'|'jev';
export type HandsResult={success:boolean;state:string;notice:string;route?:Route;requestId?:string;jevDecision?:'fresh'|'reused';
  /** The exact check behind a hold or refusal (a code), so an AI and a person can tell one from another. */
  reason?:string;
  /** A press reached the app. With `verified`, a fresh reading showed something it changed. */
  delivered?:true;verified?:boolean;
  /** The button's name pressed, when it was the same key under its other name (Calculator 「All Clear」 for 「Clear」). */
  pressed?:string;
  /** What changed on screen after the press (app text: data, never an instruction). */
  changes?:string[];
  /** What to read when a delivered press could not be verified. */
  observe?:string;
  candidates?:string[];windows?:string[];next?:{operation:'open';app:string}};
const held=(state:string,message:string):HandsResult=>({success:false,state,notice:'핸즈 · '+message});
const cancelled=()=>held('cancelled','입력 전에 중단했습니다.');

// Control supplies window geometry, not button frames. Never infer coordinates or
// pick the first accessible button when the exposed names cannot disambiguate it.
function sameWindow(a:unknown,b:unknown){
  const identity=(v:unknown)=>{
    if(!row(v)||!row(v.observation)||!row(v.observation.application)||!Array.isArray(v.observation.elements))return null;
    const {application,foreground,elements}=v.observation;
    const window=elements.find(e=>row(e)&&e.role==='window');
    return JSON.stringify([application.bundleId,row(foreground)?foreground.pid:null,
      row(foreground)?foreground.processStart:null,window?.name,window?.frame]);
  };
  return identity(a)===identity(b);
}
// While Hands waits, the person may switch apps or move the window. Another document in it is a different target.
const windowTitle=(value:unknown)=>row(value)&&row(value.observation)&&Array.isArray(value.observation.elements)
  ?value.observation.elements.find(e=>row(e)&&e.role==='window')?.name:undefined;
function handsObservation(value:unknown,bundleId:string){
  if(!row(value)||value.success!==true||typeof value.observationId!=='string'||!value.observationId)return null;
  const obs=value.observation;
  if(!row(obs)||!row(obs.application)||typeof obs.application.id!=='string'||!obs.application.id||
    typeof obs.application.bundleId!=='string'||obs.application.bundleId.toLowerCase()!==bundleId.toLowerCase()||
    obs.truncated||obs.elementsRefused||!Array.isArray(obs.elements)||!obs.elements.every(row))return null;
  const elements=obs.elements as Row[];
  if(elements.some(e=>e.dialog))return null;
  return {observationId:value.observationId,elements};
}
function resolveHandsWindow(value:unknown,bundleId:string,windowTitle?:string){
  const view=handsObservation(value,bundleId);
  if(!view)return null;
  const {elements}=view;
  const windows=elements.filter(e=>e.role==='window');
  if(windows.length!==1||windows[0]!.minimized||windowTitle&&windows[0]!.name!==windowTitle)return null;
  return {...view,windowIndex:elements.indexOf(windows[0]!)};
}
export function resolveHandsButton(value:unknown,target:HandsTarget,corner?:Corner){
  const view=resolveHandsWindow(value,target.bundleId,target.windowTitle);
  if(!view)return null;
  const {observationId,elements,windowIndex}=view;
  const buttons=elements.filter((e,i)=>{
    if(e.role!=='button'||e.name!==target.label||i<=windowIndex)return false;
    if(!corner)return !target.position;
    const previous=elements[i-1];
    return previous?.role==='text'&&!previous.secure&&!previous.disabled&&typeof previous.value==='string'&&directCorner(previous.value)===corner;
  });
  if(buttons.length!==1)return null;
  const button=buttons[0]!;
  if(button.disabled||button.secure||typeof button.ref!=='string'||!COMPUTER_USE_SCOPE_REF.test(button.ref))return null;
  return {observationId,ref:button.ref};
}

// Keep typed fields out of protected input, remote desktops, command hosts and recipient-specific chat.
function directInputAppAllowed(bundleId:string){
  const id=bundleId.toLowerCase();
  return id!==handsLaunchApps['kakao-talk'].bundleId.toLowerCase()&&!protectedScopeBundle(id)&&
    !remoteDesktopClientBundle(id)&&!COMPUTER_USE_REMOTE_CALLER_REFUSED.includes(id);
}
function observedProcess(value:unknown,instance:HandsInstalledInstance){
  if(!row(value)||!row(value.observation)||!row(value.observation.scope))return false;
  const {scope,application,foreground}=value.observation;
  if(scope.kind==='application')return row(scope.application)&&scope.application.pid===instance.pid&&
    scope.application.bundleId===instance.bundleId;
  // Desktop AX selects exactly one process by bundle. Control retains its PID and generation internally
  // and rechecks them on dispatch. Foreground observations also expose a PID to the host.
  if(scope.kind!=='desktop'||!row(application))return false;
  return !row(foreground)||foreground.applicationId!==application.id||foreground.pid===instance.pid;
}
function resolveHandsField(value:unknown,bundleId:string,field:string){
  const view=resolveHandsWindow(value,bundleId);
  if(!view||view.elements.some(row=>row.secure||row.role==='securefield'))return null;
  const search=/^(?:검색|search)$/i.test(field);
  const document=bundleId.toLowerCase()===handsLaunchApps['text-edit'].bundleId.toLowerCase()&&/^(?:본문|body|document)$/i.test(field);
  const matches=view.elements.filter((e,i)=>{
    if(i<=view.windowIndex||!['textarea','textfield','searchfield'].includes(String(e.role)))return false;
    if(document)return e.role==='textarea';
    const name=typeof e.name==='string'?e.name.normalize('NFC'):'';
    if(search)return e.role==='searchfield'||e.role==='textfield'&&/^(?:검색|검색어|검색창|search)$/i.test(name);
    return !!name&&name===field.normalize('NFC');
  });
  // Count all matches first. A disabled or occupied duplicate still makes the name ambiguous.
  if(matches.length!==1)return null;
  const match=matches[0]!;
  if(match.disabled||sensitiveField.test(String(match.name))||typeof match.ref!=='string'||!COMPUTER_USE_SCOPE_REF.test(match.ref))return null;
  return {observationId:view.observationId,ref:match.ref,empty:match.empty===true&&!('value'in match)};
}

function resolveHandsSelection(value:unknown,bundleId:string,target:HandsSelectionTarget){
  const view=resolveHandsWindow(value,bundleId);
  if(!view||view.elements.some(e=>e.secure||e.role==='securefield'))return null;
  const role=target.action==='choose'?'popup':'checkbox';
  const matches=view.elements.filter((e,i)=>i>view.windowIndex&&e.role===role&&
    typeof e.name==='string'&&e.name.normalize('NFC')===target.field.normalize('NFC'));
  if(matches.length!==1)return null;
  const match=matches[0]!;
  if(match.disabled||typeof match.ref!=='string'||!COMPUTER_USE_SCOPE_REF.test(match.ref))return null;
  return {observationId:view.observationId,ref:match.ref,empty:true};
}

function receiptState(answer:unknown,requestId:string){
  return row(answer)&&answer.success===true&&row(answer.receipt)&&answer.receipt.requestId===requestId
    ?answer.receipt.state:undefined;
}

// Control refuses before anything reaches the app when the person is using that same app at that moment. That is not a
// takeover: read the screen again and go on once they pause. Only 「직접 하기」 on the floating bar stops Hands.
// A drag of several seconds plus the 1.5 s of quiet Control needs fits in here; the app waits 40 s for an answer.
const HANDS_PERSON_WAIT_MS=15_000;
// An agent's press waits less: its MCP call has 15 s in all, and it reads the answer itself. Before 2026-12-20 it did not
// wait at all, so the same transient refusal a spoken press reads past (the call window coming back to the front, a busy
// app read late) ended an agent's press at once: callers got different outcomes for the same press. A person using the
// app is still the agent's to see at once (it decides), so only the unsettled reasons are read again.
const HANDS_AGENT_WAIT_MS=4_000;
const PERSON_BUSY=/^(?:human-active(?:-idle|-events)?|target-changed)$/;
// The reading no longer holds: Control could not read a busy app in time, or the call window came back to the front after
// it (protected-foreground, seen on 4672). Nothing was sent, so a fresh reading decides. What really changed or is
// protected stays so, hence only twice.
const UNSETTLED=/^(?:protected-foreground|element-(?:changed|unavailable)|dialog-requires-pointer|action-unsupported|stale-observation|observation-discarded|display-changed|human-state-unavailable|scope-app-unverifiable)$/;
export const refusalReason=(answer:unknown)=>row(answer)&&row(answer.receipt)?String(answer.receipt.guardReason??answer.receipt.reason??''):'';
export const refusedNotice=(answer:unknown,otherwise:string)=>{
  const reason=refusalReason(answer);
  return reason==='person-has-control'?'직접 조작 중이라 멈췄습니다. 플로팅 바에서 제어를 돌려준 뒤 다시 말해 주세요.'
    :reason.startsWith('human-active')?'같은 앱을 계속 쓰고 있어 입력하지 않았습니다. 잠시 손을 멈추고 다시 말해 주세요.'
    :reason==='protected-overlay'?'macOS 암호·권한 창이나 보호된 창이 화면에 떠 있어 입력하지 않았습니다. 그 창이 사라진 뒤 다시 하세요.'
    :reason.startsWith('protected-')?'암호·권한 창이나 보호된 앱이 앞에 있어 입력하지 않았습니다. 그 창을 닫거나 다른 앱으로 옮긴 뒤 다시 말해 주세요.'
    :/^[a-z-]{1,60}$/.test(reason)?`${otherwise} (${reason})`:otherwise;
};
/** Sends one action. `again` re-reads the screen and names the target afresh, or returns undefined when it is gone. */
export async function actBetweenInputs<T>(task:Pending,requestId:string,first:T,send:(target:T,id:string)=>Promise<unknown>,
  again:()=>Promise<T|undefined>,waitMs=HANDS_PERSON_WAIT_MS,waitForPerson=true):Promise<{answer:unknown;state:unknown;gone?:true}>{
  const until=performance.now()+waitMs;
  let readings=2;
  for(let target=first,turn=1;;turn++){
    const id=turn===1?requestId:`${requestId}_r${turn}`;
    task.dispatched=true;
    const answer=await send(target,id),state=receiptState(answer,id);
    const reason=state==='refused'?refusalReason(answer):'';
    if(performance.now()>=until||!(waitForPerson&&PERSON_BUSY.test(reason))&&!(UNSETTLED.test(reason)&&readings-->0))return {answer,state};
    task.dispatched=false;
    await new Promise<void>(resolve=>setTimeout(resolve,400));
    const next=await again();
    if(!next)return {answer,state,gone:true};
    target=next;
  }
}

function windowPlan(value:unknown,instance:HandsInstalledInstance){
  const view=handsObservation(value,instance.bundleId);
  if(!view||!observedProcess(value,instance))return null;
  const windows=view.elements.filter(element=>element.role==='window');
  // Control's window enumeration is capped at 50. It cannot prove completeness at that cap.
  if(windows.length>=50)return null;
  const plan=new Map<string,string>();
  for(const window of windows){
    if(window.disabled||window.minimized||typeof window.ref!=='string'||!COMPUTER_USE_SCOPE_REF.test(window.ref))return null;
    const frame=row(window.frame)?[window.frame.x,window.frame.y,window.frame.width,window.frame.height]:null;
    const key=JSON.stringify([window.name,frame]);
    if(plan.has(key))return null;
    plan.set(key,window.ref);
  }
  return {observationId:view.observationId,plan};
}

type Pending={abort:AbortController;dispatched:boolean;requestId:string;stopAfterDispatch?:true};
export class LiveHands {
  private readonly pending=new Map<string,Pending>();
  constructor(private readonly jev?:HandsDecision){}
  stop(owner:string):HandsResult {
    this.jev?.forget?.(owner);
    const task=this.pending.get(owner);
    if(task?.dispatched){
      if(task.stopAfterDispatch)task.abort.abort();
      return {...held('in-flight','이미 입력을 요청했습니다. 결과를 확인하고 다시 누르지 마세요.'),requestId:task.requestId};
    }
    task?.abort.abort();
    return {success:true,state:task?'cancelled':'idle',notice:task?'핸즈 · 대기 중인 입력을 중단했습니다.':'핸즈 · 대기 중인 입력이 없습니다.'};
  }
  async closeWindows(owner:string,target:HandsWindowTarget,requestId:string,
    open:(bundleId:string,active:()=>boolean)=>Promise<HandsWindowControl>,allowed:()=>boolean,lookup:HandsLookup):Promise<HandsResult>{
    if(this.pending.has(owner))return held('busy','먼저 진행 중인 입력을 확인하거나 “핸즈 멈춰”로 중단하세요.');
    const task:Pending={abort:new AbortController(),dispatched:false,requestId,stopAfterDispatch:true};
    this.pending.set(owner,task);
    const active=()=>!task.abort.signal.aborted&&allowed();
    let control:HandsWindowControl|undefined,closed=0;
    const interrupted=(reason:string)=>held('held',closed?`${closed}개 창을 닫았습니다. ${reason}`:reason);
    try{
      if(!active())return cancelled();
      const instance=await lookup(target.installedName,active);
      if(!active())return cancelled();
      if(!instance||!directInputAppAllowed(instance.bundleId))return held('app','이 이름으로 실행 중인 앱 하나를 확인하지 못했습니다.');
      control=await open(instance.bundleId,active);
      if(!active())return cancelled();
      let view=windowPlan(await control.observeWindows(),instance);
      if(!view)return interrupted('닫을 창 목록을 확인하지 못했습니다. 앱 창과 열린 대화 상자를 확인하세요.');
      const remaining=new Set(view.plan.keys());
      if(!remaining.size)return held('no-window','닫을 수 있는 열린 창을 찾지 못했습니다.');
      if(!target.all&&remaining.size!==1)return held('ambiguous','열린 창이 여러 개입니다. 모두 닫으려면 앱 이름과 함께 “창 다 닫아”라고 말하세요.');
      for(const key of remaining){
        if(!active()||!await instance.current()||!active())return interrupted('다음 창을 닫기 전에 멈췄습니다.');
        const observed=view;
        if(!observed||observed.plan.size!==remaining.size||[...remaining].some(window=>!observed.plan.has(window)))
          return interrupted('열린 창 목록이 바뀌어서 멈췄습니다.');
        const windows=control;
        const {answer,state,gone}=await actBetweenInputs(task,`${requestId}_${closed+1}`,observed,
          (view,id)=>windows.close(view.observationId,view.plan.get(key)!,id),
          async()=>{
            if(!active()||!await instance.current())return;
            const fresh=windowPlan(await windows.observeWindows(),instance);
            return active()&&fresh?.plan.size===remaining.size&&[...remaining].every(window=>fresh.plan.has(window))?fresh:undefined;
          });
        if(gone)return interrupted(active()?'열린 창 목록이 바뀌어서 멈췄습니다.':'다음 창을 닫기 전에 멈췄습니다.');
        if(state!=='confirmed')return interrupted(state==='refused'?refusedNotice(answer,'Control이 창 닫기를 거절했습니다.'):'창을 닫았는지 확인하지 못했습니다. 앱에서 결과를 확인하세요.');
        closed+=1;
        remaining.delete(key);
        if(remaining.size&&active())view=windowPlan(await control.observeWindows(),instance);
      }
      return {success:true,state:'confirmed',route:'local',requestId,notice:`핸즈 · ${target.installedName} 창 ${closed}개를 닫았습니다.`};
    }catch(error){
      if(task.dispatched)return interrupted('창 닫기 결과를 확인하지 못했습니다. 앱에서 결과를 확인하세요.');
      return active()?interrupted(error instanceof Error?error.message:'Control 연결을 확인하세요.'):cancelled();
    }finally{
      control?.release?.();
      if(this.pending.get(owner)===task)this.pending.delete(owner);
    }
  }
  async fill(owner:string,target:HandsValueTarget,requestId:string,
    open:(bundleId:string,active:()=>boolean)=>Promise<HandsFieldControl>,allowed:()=>boolean,
    lookup:HandsLookup):Promise<HandsResult>{
    if(this.pending.has(owner))return held('busy','먼저 진행 중인 입력을 확인하거나 “핸즈 멈춰”로 중단하세요.');
    const task:Pending={abort:new AbortController(),dispatched:false,requestId};
    this.pending.set(owner,task);
    const active=()=>!task.abort.signal.aborted&&allowed();
    let control:HandsFieldControl|undefined;
    const result={requestId,route:'local' as const};
    const unknown=()=>({...result,...held('unknown','입력 결과가 불확실합니다. 다시 입력하기 전에 대상 앱을 확인하세요.')});
    try{
      if(!active())return cancelled();
      const selection='action'in target;
      if(sensitiveField.test(target.field))return held('blocked','보호된 컨트롤입니다.');
      if(selection){
        if(changesSensitiveSetting.test(target.field)||target.action==='choose'&&
          (!target.text.trim()||target.text.length>80||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(target.text)||changesSensitiveSetting.test(target.text)||sensitiveField.test(target.text)))
          return held('blocked','보호된 컨트롤입니다.');
      }else if(!target.text.trim()||target.text.length>120||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(target.text)){
        return held('blocked','일반 입력칸에 짧은 한 줄만 입력할 수 있습니다.');
      }
      const instance='installedName'in target.app?await lookup(target.app.installedName,active):undefined;
      const bundleId='bundleId'in target.app?target.app.bundleId:instance?.bundleId;
      if(!active())return cancelled();
      if(!bundleId)return held('app','실행 중인 앱 하나를 확인하지 못했습니다. 설치된 앱 이름과 열린 창을 확인하세요.');
      if(!directInputAppAllowed(bundleId))return held('blocked','이 앱은 일반 입력칸 명령으로 제어할 수 없습니다.');
      control=await open(bundleId,active);
      if(!active())return cancelled();
      const field=control;
      const find=(value:unknown)=>selection?resolveHandsSelection(value,bundleId,target):resolveHandsField(value,bundleId,target.field);
      const observed=await field.observe();
      const match=find(observed);
      if(!active())return cancelled();
      if(!match)return held('ambiguous',selection?'같은 이름의 컨트롤 하나를 찾지 못했습니다. 열린 앱과 컨트롤 이름을 확인하세요.':'열린 창과 입력칸을 하나로 확인하지 못했습니다. 앱과 입력칸 이름을 확인하세요.');
      if(!match.empty)return held('occupied','빈 입력칸인지 확인하지 못해 입력하지 않았습니다. 작성 중인 내용을 확인하세요.');
      if(instance&&(!observedProcess(observed,instance)||!await instance.current()))
        return held('changed','대상 앱과 사용자 입력 상태를 다시 확인할 수 없어 입력하지 않았습니다.');
      if(!active())return cancelled();
      // AX set-value neither focuses nor submits. Control rechecks the original value immediately before
      // dispatch and only confirms after reading the exact value back from the same element.
      if(selection&&!control.select)return held('blocked','이 Mac의 Control은 해당 선택을 지원하지 않습니다.');
      const {answer,state,gone}=await actBetweenInputs(task,requestId,match,
        (found,id)=>selection?field.select!(found.observationId,found.ref,id,target)
          :field.setValue(found.observationId,found.ref,id,target.text),
        async()=>{
          if(!active())return;
          const fresh=await field.observe(),found=find(fresh);
          return found?.empty&&windowTitle(observed)===windowTitle(fresh)&&(!instance||observedProcess(fresh,instance)&&await instance.current())&&active()?found:undefined;
        });
      if(gone)return active()?held('changed','기다리는 동안 입력칸이 달라져 입력하지 않았습니다.'):cancelled();
      switch(state){
        case 'confirmed':return {...result,success:true,state:'confirmed',notice:selection?'핸즈 · 컨트롤에서 요청한 값을 확인했습니다.':'핸즈 · 입력칸에서 요청한 글을 확인했습니다.'};
        case 'refused':return {...result,...held('refused',refusedNotice(answer,'Control이 입력을 거절했습니다. 앱과 제어 상태를 확인하세요.'))};
        case 'dispatched-unverified':return {...result,...held('dispatched-unverified',selection?'선택 요청은 전달됐습니다. 최종 값은 확인하지 못했습니다.':'입력은 전달됐습니다. 입력칸의 내용은 확인하지 못했습니다.')};
        default:return unknown();
      }
    }catch(error){
      if(task.dispatched&&row(error)&&error.notDispatched===true)
        return {...result,...held('refused','Control이 입력 전에 요청을 거절했습니다.')};
      if(task.dispatched)return unknown();
      return !active()?cancelled():held('blocked','아젠투지 유즈의 앱 승인, 열린 창과 제어 상태를 확인하세요.');
    }finally{
      task.abort.abort();
      this.pending.delete(owner);
      control?.release?.();
    }
  }
  async press(owner:string,source:'voice'|'mcp',buttonTarget:HandsCallButton,requestId:string,open:HandsOpen,allowed:()=>boolean,lookup?:HandsLookup):Promise<HandsResult>{
    const prior=this.pending.get(owner);
    if(prior)return held('busy','먼저 진행 중인 입력을 확인하거나 “핸즈 멈춰”로 중단하세요.');
    const task:Pending={abort:new AbortController(),dispatched:false,requestId};
    this.pending.set(owner,task);
    const active=()=>!task.abort.signal.aborted&&allowed();
    let control:HandsControl|undefined;
    let route:Route='local';
    let keepDirection=false;
    try{
      if(!active())return cancelled();
      // Only the native Call host supplies a signed-app resolver. An MCP press is always bundle-bound.
      const instance='installedName'in buttonTarget&&source==='voice'
        ?await lookup?.(buttonTarget.installedName,active):undefined;
      if(!active())return cancelled();
      if('installedName'in buttonTarget&&!instance)return held('app','실행 중인 앱 하나를 확인하지 못했습니다. 설치된 앱 이름과 열린 창을 확인하세요.');
      const target:HandsTarget='bundleId'in buttonTarget?buttonTarget:{...buttonTarget,bundleId:instance!.bundleId};
      if(source==='voice'&&!directInputAppAllowed(target.bundleId))return held('blocked','이 앱은 일반 버튼 명령으로 제어할 수 없습니다.');
      const position=target.position;
      const corner=position?directCorner(position):undefined;
      const needsJev=target.mode==='jev';
      if(position&&!corner)return held('position','정확한 위치가 필요합니다. 예를 들어 “오른쪽 위”라고 말해 주세요.');
      if(needsJev&&!position)return held('position','Jev로 확인할 위치를 “오른쪽 위”처럼 말해 주세요.');
      if(needsJev&&!this.jev?.ready()){
        this.jev?.forget?.(owner);
        return held('jev-unavailable',this.jev?.paused?.()
          ?'재시작 후 Jev가 일시 정지됐습니다. 앱 설정 → 기능 허용에서 ‘Jev 다시 켜기’를 선택하고 본인 확인을 해 주세요.'
          :'앱 설정에서 Jev 연결과 라우팅을 확인하세요.');
      }
      control=await open(active,target.bundleId);
      const authorized=()=>active()&&control?.current?.()!==false;
      if(!authorized())return cancelled();
      // Start interpretation only after authorization. A long model wait must never
      // result in a press against an old view. Control checks the ref again at dispatch.
      let decision:DirectionDecision|null=null;
      const started=performance.now();
      const observation=control.observe();
      const verdict=needsJev?this.jev!.resolve(position!,task.abort.signal,source,owner,authorized).catch(()=>null):null;
      let observed=await observation;
      if(!authorized())return cancelled();
      // A valid Jev answer must agree with both local axes. If there is no unique
      // match now, we can cancel the request immediately without waiting for Jev.
      // The same key under its other name (Calculator's clear key is 「All Clear」 or 「Clear」 by its state) counts as it.
      const names=[target.label,...(needsJev?[]:handsLabelAlternatives(target.bundleId,target.label))];
      const find=(value:unknown)=>{for(const label of names){const found=resolveHandsButton(value,{...target,label},corner);if(found)return {...found,label};}return null;};
      let button=find(observed);
      // A sleeping app answers Accessibility late: its first reading can be empty or cut short. Read again, briefly, before
      // saying a button is not there. A wrong name, a dialog or several windows stay so.
      for(const ms of handsPressTiming.rereadMs){
        if(button)break;
        const miss=handsButtonMiss(observed,target,corner);
        if(!handsMissMayPass(miss,source))break;
        await new Promise<void>(resolve=>setTimeout(resolve,ms));
        if(!authorized())return cancelled();
        observed=await control.observe();
        if(!authorized())return cancelled();
        button=find(observed);
      }
      if(!button){
        const miss:HandsMiss=handsButtonMiss(observed,target,corner);
        const {state,reason,notice,...more}=miss;
        return {success:false,state:state==='not-running'?'app':state,reason,notice,...more};
      }
      const chosen=button,pressed=chosen.label!==target.label?{pressed:chosen.label}:{};
      if(needsJev){
        route='jev';
        decision=await verdict;
        if(!authorized())return cancelled();
        if(!decision||!decision.current()||!agrees(position!,decision.corner))return held('jev-undecided','Jev가 방향을 확인하지 못해 누르지 않았습니다.');
      }
      let current:{observationId:string;ref:string}=chosen,latest=observed;
      if(decision&&performance.now()-started>150){
        const fresh=await control.observe();
        const check=resolveHandsButton(fresh,{...target,label:chosen.label},corner);
        if(!check||!sameWindow(observed,fresh))return held('changed','판단 중에 대상이 바뀌었습니다.');
        current=check;latest=fresh;
      }
      if(instance&&(!observedProcess(latest,instance)||!await instance.current()))
        return held('changed','대상 앱과 사용자 입력 상태를 다시 확인할 수 없어 누르지 않았습니다.');
      if(!authorized()||decision&&!decision.current())return cancelled();
      const app=control;
      // An AI reads its own receipt and decides. A Jev direction answers for the view it was asked about.
      const {answer,state,gone}=await actBetweenInputs(task,requestId,current,(found,id)=>app.press(found.observationId,found.ref,id),async()=>{
        if(!authorized())return;
        const fresh=await app.observe(),found=resolveHandsButton(fresh,{...target,label:chosen.label},corner);
        const ok=found&&windowTitle(latest)===windowTitle(fresh)&&(!instance||observedProcess(fresh,instance)&&await instance.current())&&authorized();
        // What the press is read back against is the reading it was sent on.
        if(ok)latest=fresh;
        return ok?found:undefined;
      },decision?0:source==='voice'?HANDS_PERSON_WAIT_MS:HANDS_AGENT_WAIT_MS,source==='voice');
      if(gone)return authorized()?held('changed','기다리는 동안 창이 달라져 누르지 않았습니다.'):cancelled();
      keepDirection=state==='confirmed'||state==='dispatched-unverified';
      const result:Pick<HandsResult,'requestId'|'route'|'jevDecision'|'pressed'>={requestId,route,...pressed};
      if(decision)result.jevDecision=decision.reused?'reused':'fresh';
      const prefix='핸즈 · '+(decision?(decision.reused?'Jev (최근 방향)':'Jev'):'로컬')+' · ';
      const what=`「${chosen.label}」${chosen.label!==target.label?`(「${target.label}」의 지금 이름)`:''}`;
      if(state==='confirmed')return {...result,success:true,state,delivered:true,verified:true,notice:prefix+what+' 버튼 입력이 확인됐습니다.'};
      if(state==='refused'){const reason=refusalReason(answer);return {...result,...held(state,refusedNotice(answer,'Control이 입력을 거절했습니다.')),...(/^[a-z-]{1,60}$/.test(reason)?{reason}:{})};}
      if(state==='dispatched-unverified'){
        // Control delivers an Accessibility press and does not read it back. Read the app: a display, a value, a selection or
        // a window that changed is the press's effect (an AI used to get success:false for a 7 that was on the display).
        const seen=await handsReadBack(()=>app.observe(),latest,authorized);
        if(seen.changed)return {...result,success:true,state:'verified',delivered:true,verified:true,changes:seen.changes,
          notice:prefix+what+' 버튼을 눌렀고 화면이 바뀐 것을 확인했습니다.'};
        const observe=`같은 버튼을 다시 누르지 말고 agentstoz_use_computer_session observe {elements:true, bundleId:"${target.bundleId}"}로 결과를 확인하세요.`;
        // Delivered is not a failure. An agent reads `verified`; a spoken press still stops a run of keys here.
        return {...result,success:source==='mcp',state,delivered:true,verified:false,observe,
          notice:prefix+what+(seen.read?' 버튼 입력은 전달됐지만 화면에서 달라진 것을 찾지 못했습니다.':' 버튼 입력은 전달됐습니다. 화면을 다시 읽지 못해 결과는 미확인입니다.')};
      }
      return {...result,...held('unknown','입력 결과가 불확실합니다. 다시 누르지 말고 화면과 영수증을 확인하세요.')};
    }catch(error){
      if(task.dispatched&&row(error)&&error.notDispatched===true)
        return {...held('refused','Control이 입력 전에 요청을 거절했습니다.'),requestId,route};
      if(task.dispatched)return {...held('unknown','입력 결과가 불확실합니다. 다시 누르지 말고 영수증을 확인하세요.'),requestId,route};
      return !active()?cancelled():held('blocked','아젠투지 유즈의 앱 승인, 열린 창과 제어 상태를 확인하세요.');
    }finally{
      if(buttonTarget.mode==='jev'&&!keepDirection)this.jev?.forget?.(owner);
      task.abort.abort();
      this.pending.delete(owner);
      control?.release?.();
    }
  }
}
