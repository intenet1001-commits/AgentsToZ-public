import {EFFORT_MODE_CHANGED,type DesktopEffortMode} from './workroomEffortMode';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {restoreDialogFocus} from './dialogFocus';
import {isDialogDismissKey} from './dialogEscape';
import {requestComputerUse,type ComputerUseManagementRequester} from './computerUseClient';
import {EFFORT_APPS} from './computerUseEffortProtocol';
import {effortGrantHolderLabel, EFFORT_ATTENTION_LABELS,type EffortAttentionCode,type EffortAttentionEntry} from './computerUseEffortAttention';
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const PHASES:Record<string,string>={planning:'계획',implementation:'구현',verification:'검증',handoff:'인계'};
const TIERS:Record<string,string>={low:'낮음',medium:'보통',high:'높음'};
const STATES:Record<string,string>={'screen-observed':'화면에서 확인함',unknown:'결과 확인 필요',held:'바꾸지 않음',observing:'화면 확인 중',changing:'바꾸는 중'};
type Policy={connectionId:string;enabled:boolean;bundleId:string;conversation:string;stopReason?:string;last?:{phase:string;requested:string;state:string;expired?:boolean}};
/** `restartRequired`: the Main link closed (an app update) and only reopening the app makes it again (2026-12-12). `blocked`:
 *  the first thing that keeps it from acting; `helper`: whether the helper pool could take a job. Missing on an older host. */
type Readiness={platform:'supported'|'unsupported';control:'available'|'unavailable';access:'on'|'off';grantedConnections:number;
  restartRequired?:boolean;blocked?:EffortAttentionCode;helper?:'ready'|'unavailable'};
type Helper={agent:'claude'|'codex';state:'running'|'starting'|'stopped';error?:string};
type HelperJob={execution?:'paseo-native';verification?:'native-readback';helper:'claude'|'codex';bundleId:string;conversation?:string;phase:string;requested:string;state:string;reason?:string;launchDefault?:string};
/** Why the scope fence stopped a conversation, as its guidance says (src/computerUseEffort.ts `stoppedTargets`). Missing: an
 *  older host — said without a cause. */
type ScopeCause='changed'|'unread'|'restored';
type StoppedTarget={bundleId:string;conversation:string;reason:string;cause?:ScopeCause;at?:number;stopId?:string;alsoFenced?:boolean};
export type DesktopEffortState={mode?:DesktopEffortMode;automatic?:{enabled:boolean;revision:number};setting?:{source:string;stops?:string};readiness?:Readiness;policies?:Policy[];
  stoppedTargets?:StoppedTarget[];helpers?:Helper[]|null;helperJobs?:HelperJob[];attention?:EffortAttentionEntry[]};
const HELPER_STATES:Record<string,string>={running:'대기 중',starting:'시작 중',stopped:'꺼짐(작업이 오면 시작)'};
const JOB_STATES:Record<string,string>={done:'화면에서 확인함',held:'바꾸지 않음',unknown:'결과 확인 필요',queued:'대기',sending:'도우미에게 보내는 중',sent:'도우미에게 보냄',
  claimed:'도우미가 처리 중',superseded:'새 단계로 바뀜',expired:'시간 초과',cancelled:'취소됨'};
const JOB_REASONS:Record<string,string>={'target-not-front':'앱이 맨 앞에 없음','target-unconfirmed':'대화를 확인하지 못함','manual-change':'사람이 직접 바꿈','helper-unavailable':'도우미를 열지 못함',
  'awaiting-access':'컴퓨터 유즈 승인 대기','access-not-granted':'컴퓨터 유즈 승인 없음','unsupported-picker':'선택창을 알아보지 못함','input-in-use':'입력칸에 글이 있음','preserved-current':'더 높은 값 유지',
  'scope-changed':'설정이 바뀌었거나 확인하지 못해 멈춤','scope-unconfirmed':'기본값 저장 여부를 확인하지 못함','scope-effort-only':'에포트만 범위',
  'write-outcome-unknown':'원래 앱 명령 결과 확인 필요','paseo-config-changed':'Paseo 설정이 바뀌어 멈춤','prior-receipt-recovered':'이전 요청의 결과만 확인함',
  'terminal-chat':'Orca 터미널형 채팅이라 누르지 않음','saved-as-default':'기본값으로 저장된다는 안내가 보여 멈춤','option-unavailable':'요청한 선택지를 찾지 못함'};
/** A scope stop's label, in the words its guidance used (review E-11, F5): a read that failed is not called a change, and a
 *  stop read back after a restart names no cause. */
const SCOPE_STOP_LABELS:Record<ScopeCause,string>={changed:'설정이 예상과 다르게 바뀌어 멈춤',unread:'설정을 다시 확인하지 못해 멈춤',
  restored:'앱을 다시 시작하기 전에 멈춤(이유는 남기지 않음)'};
const scopeCause=(state:DesktopEffortState,bundleId:string,conversation:string|undefined)=>conversation===undefined?undefined
  :state.stoppedTargets?.find(t=>t.reason==='scope-changed'&&t.bundleId===bundleId&&t.conversation===conversation)?.cause;
/** 에포트 도우미 (src/computerUseEffortHelperPool.ts): the two Workrooms that change the effort for the AI inside an app. */
export function desktopEffortHelperLine(state:DesktopEffortState|null):{helpers?:string;job?:string}{
  if(!state?.automatic?.enabled||state.readiness?.platform==='unsupported')return {};
  const name=(agent:string)=>agent==='codex'?'Codex CLI':'Claude CLI';
  const helpers=state.helpers?.length?'앱 안의 AI 대신 바꾸는 도우미 워크룸: '+state.helpers.map(h=>`${name(h.agent)} ${HELPER_STATES[h.state]??h.state}`).join(' · '):undefined;
  const j=state.helperJobs?.at(-1);if(!j)return {helpers};
  if(j.execution==='paseo-native')return {helpers,job:`최근 Paseo 작업 · ${TIERS[j.requested]??j.requested} · ${j.verification==='native-readback'?'앱 명령으로 확인함':j.state==='sending'?'앱 기록 확인 중':JOB_STATES[j.state]??j.state}${j.reason&&JOB_REASONS[j.reason]?' ('+JOB_REASONS[j.reason]+')':''}`};
  const cause=j.reason==='scope-changed'?scopeCause(state,j.bundleId,j.conversation):undefined;
  const reason=cause?SCOPE_STOP_LABELS[cause]:j.reason&&JOB_REASONS[j.reason];
  return {helpers,job:`최근 도우미 작업: ${EFFORT_APPS.find(a=>a.bundleId===j.bundleId)?.label??'앱'} · ${PHASES[j.phase]??j.phase} · ${TIERS[j.requested]??j.requested} · ${name(j.helper)} · ${JOB_STATES[j.state]??j.state}${reason?` (${reason})`:''}${j.launchDefault?` · ${j.launchDefault}`:''}`};
}

/**
 * 「최근 멈춤·보류」 (2026-12-12, effort coverage audit slice 1): the attention ledger's latest rows, newest first — the app, the
 * conversation, what happened and when, and how often. Shown whether the switch is on or off: a refusal while it was off is
 * still why a conversation did not change. Never a request's text (the ledger keeps none).
 */
export function desktopEffortAttentionLines(state:DesktopEffortState|null,time:(at:number)=>string=at=>new Date(at).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'}),limit=6):string[]{
  return [...(state?.attention??[])].reverse().slice(0,limit).map(row=>{
    const app=row.bundleId?EFFORT_APPS.find(a=>a.bundleId===row.bundleId)?.label??'앱':row.source==='community'?'다른 기기의 워크룸':'앱';
    const label=EFFORT_ATTENTION_LABELS[row.code]??row.code;
    // A row AgentsToZ started from the person's own request has no work phase (review 2026-12-13 #7): 「요청」, not 「구현」.
    const step=row.source==='host'?['요청']:row.phase?[PHASES[row.phase]??row.phase]:[];
    return [time(row.at),app,...(row.conversation?[`「${row.conversation}」`]:[]),...step,label+(row.count>1?` ×${row.count}`:''),...(row.guard?[`${row.guard.reason} (${row.guard.attempts}회)`]:[]),...(row.holder?[effortGrantHolderLabel(row.holder)]:[])].join(' · ');
  });
}

/**
 * 「앱 에포트 자동 조절」 (2026-11-06, named so since review 2026-12-13 #7 — it was also 「컴퓨터 유즈로 에포트 자동 조절」): one line, one switch, one next step. It replaced a form that asked for an
 * AI connection, a target app, a conversation and a consent box per connection; the AI now names the app and the
 * conversation itself, and the backend still checks them on screen. Pure so the wording is tested without a browser.
 *
 * 2026-11-14: on by default. Being on is not the same as working, so the line names the first missing precondition the
 * backend reports (`readiness`: no Computer Use on this device, Control not linked, Computer Use off) and an unreadable
 * settings file is said, not shown as a plain 「꺼짐」. A conversation a person changed by hand stays stopped after its AI
 * connection ends (`stoppedTargets`, kept across an app restart), and an input whose phase expired unchecked counts as
 * stopped. A stop record that cannot be read stops every conversation and is said (`setting.stops`).
 */
export function desktopEffortSummary(state:DesktopEffortState|null):{line:string;next:string;last?:string}{
  if(!state?.automatic)return {line:'확인 중…',next:''};
  const ready=state.readiness;
  if(ready?.platform==='unsupported')return {line:`${state.automatic.enabled?'켜짐':'꺼짐'} · 이 기기에서는 아직 지원하지 않음`,
    next:'앱 대화의 에포트를 화면으로 맞추는 컴퓨터 유즈가 아직 macOS에만 있습니다. 이 기기에서는 워크룸(작업 세션)을 시작할 때 에포트 자동이 적용됩니다(요청마다의 조절은 이 기기에서 아직 확인 전).'};
  if(!state.automatic.enabled)return state.setting?.source==='unreadable'
    ?{line:'꺼짐 · 설정 파일을 읽지 못함',next:'설정 파일을 읽지 못해 꺼 두었습니다. 켜면 새로 저장합니다.'}
    :{line:'꺼짐',next:'켜면(기본값) Codex·Claude·Hermes·Antigravity·Orca·Paseo 앱 대화의 AI가 작업 단계를 알려 줄 때, 그리고 이 Mac이 Codex·Claude·Orca·Paseo 대화에서 방금 끝난 요청을 직접 읽었을 때(글은 저장하지 않음) 다음 요청의 에포트를 컴퓨터 유즈로 화면에서 확인하고 맞춥니다.'};
  // The Main link closed (an app update, most often): checking Control does not help, only reopening the app does (C21 —
  // nothing relinks by itself). Said before the plain 「Control이 연결되지 않아」, which is for a Mac that never had it.
  if(ready?.restartRequired)return {line:'켜짐 · 멈춤 — 앱 다시 열기 필요',next:'앱이 업데이트되는 등으로 본 앱과 Control의 연결이 닫혀, 다시 열 때까지 앱 에포트 자동 조절이 멈춰 있습니다. AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 여세요. 저절로 다시 연결되지는 않습니다.'};
  if(ready?.control==='unavailable')return {line:'켜짐 · 컴퓨터 유즈 준비 안 됨',next:'AgentsToZ Control이 연결되지 않아 아직 동작하지 않습니다. 「컴퓨터 유즈 허용 보기」에서 Control을 확인하세요.'};
  if(ready?.access==='off')return {line:'켜짐 · 컴퓨터 유즈가 꺼져 있음',next:'컴퓨터 유즈가 꺼져 있어 아직 동작하지 않습니다. 「컴퓨터 유즈 허용 보기」에서 켜면 바로 동작합니다. 이 스위치가 컴퓨터 유즈를 켜지는 않습니다.'};
  if(state.setting?.stops==='unreadable')return {line:'켜짐 · 멈춘 대화 기록을 읽지 못함',next:'사람이 직접 바꾼 대화 기록 파일을 읽지 못해 모든 대화의 자동 조절을 멈췄습니다. 끄고 다시 켜면 기록을 새로 시작합니다.'};
  const policies=state.policies??[],recent=[...policies].reverse().find(p=>p.last);
  const last=recent?.last&&`최근: ${EFFORT_APPS.find(a=>a.bundleId===recent.bundleId)?.label??'앱'} · ${PHASES[recent.last.phase]??recent.last.phase} · ${TIERS[recent.last.requested]??recent.last.requested} · ${STATES[recent.last.state]??recent.last.state}`;
  const key=(b:string,c:string)=>JSON.stringify([b,c]);
  const stoppedFor=(reason:string)=>new Set([...(state.stoppedTargets??[]).filter(t=>t.reason===reason).map(t=>key(t.bundleId,t.conversation)),
    ...policies.filter(p=>p.stopReason===reason).map(p=>key(p.bundleId,p.conversation))]);
  const manualTargets=stoppedFor('manual-change'),fencedTargets=stoppedFor('scope-changed');
  for(const target of manualTargets)fencedTargets.delete(target);
  const manual=manualTargets.size+fencedTargets.size,unknown=policies.filter(p=>p.stopReason!=='manual-change'&&p.stopReason!=='scope-changed'&&(p.stopReason==='unknown'||p.last?.state==='unknown'||p.last?.state==='changing'&&p.last.expired)).length;
  // 범위 울타리 (src/effortScopeFence.ts): a setting nobody asked for changed, or could not be read after a click. Kept in
  // its own file (review E-4). Only older hosts without per-conversation controls need the global reset advice.
  if(state.stoppedTargets?.some(t=>t.stopId)){
    const next='앱과 대화 이름을 확인하고 다시 맡길 대화만 재개하세요. 다음 작업에서 설정과 권한을 다시 확인합니다.'
      +(unknown?' 결과를 모르는 입력은 원래 영수증을 확인하세요.':'')
      +(state.setting?.stops==='unsaved'?' 멈춘 기록을 저장하지 못해 앱을 다시 시작하면 풀릴 수 있습니다.':'');
    return {line:`켜짐 · 대화 ${manual}개${unknown?` · AI 연결 ${unknown}개`:''}가 멈춤`,last,next};
  }
  const causes=new Set([...fencedTargets].map(target=>(state.stoppedTargets??[]).find(t=>t.reason==='scope-changed'&&key(t.bundleId,t.conversation)===target)?.cause));
  const fencedWhy=causes.size!==1?'설정 파일이나 Orca 설정이 예상과 다르게 바뀌었거나 클릭 뒤 다시 읽지 못해'
    :causes.has('changed')?'설정 파일이나 Orca 설정이 예상과 다르게 바뀐 것이 보여'
    :causes.has('unread')?'클릭 뒤 설정 파일이나 Orca 설정을 다시 읽지 못해(바뀌었는지는 모릅니다)'
    :causes.has('restored')?'앱을 다시 시작하기 전에 멈춘 대화라(이유는 남기지 않음)'
    :'설정 파일이나 Orca 설정이 예상과 다르게 바뀌었거나 클릭 뒤 다시 읽지 못해';
  const fencedNext=`${fencedWhy} 그 대화는 어느 AI도 바꾸지 않습니다. 다시 맡기려면 끄고 다시 켜세요. 그 뒤에는 다음 단계가 누르기 전에 설정을 새로 읽습니다. `
    +(state.setting?.stops==='unsaved'?'이 기록을 저장하지 못해 앱을 다시 시작하면 풀릴 수 있습니다.':'이 기록은 앱을 다시 시작해도 남습니다.');
  if(manual||unknown)return {line:`켜짐 · ${manual?`대화 ${manual}개`:''}${manual&&unknown?' · ':''}${unknown?`AI 연결 ${unknown}개`:''}가 멈춤`,last,
    // The fenced sentence ends with whether the records last a restart; said once when both kinds stopped.
    next:manualTargets.size?`사람이 직접 바꾼 것이 보여 그 대화는 어느 AI도 바꾸지 않습니다. 다시 맡기려면 끄고 다시 켜세요.${fencedTargets.size?' '+fencedNext:state.setting?.stops==='unsaved'?' 이 기록을 저장하지 못해 앱을 다시 시작하면 풀릴 수 있습니다.':''}`
      :fencedTargets.size?fencedNext:'마지막 변경 결과를 모릅니다. AI가 같은 단계의 영수증(receipt)을 읽어 결과가 보이면 다음 단계에서 다시 시작합니다. 그래도 멈춰 있으면 그 앱 화면을 확인한 뒤 끄고 다시 켜세요.'};
  return {line:policies.length?`켜짐 · AI 연결 ${policies.length}개가 사용 중`:'켜짐 · 아직 요청한 AI 없음',last,
    next:ready&&ready.grantedConnections===0&&!policies.length
      ?'AI가 작업 단계를 알려 줄 때, 그리고 이 Mac이 Codex·Claude·Orca·Paseo 대화에서 방금 끝난 요청을 읽었을 때 다음 요청부터 동작합니다(글은 저장하지 않음). 그 앱의 컴퓨터 유즈 허용(또는 앱 상시 허용)이 필요합니다. 앱 안의 AI는 자기 앱을 바꾸지 않고, 도우미 워크룸(다른 회사 CLI)이 대신 바꿉니다.'
      :'그 대화를 화면에서 확인한 뒤에만 바꾸고, 사람이 직접 바꾼 것이 보이면 멈춥니다. 이 Mac이 직접 읽은 요청은 다음 요청부터 적용됩니다. 그 앱의 컴퓨터 유즈 허용도 필요합니다.'};
}

export function DesktopEffortPanel({onClose,returnFocusTo,request=requestComputerUse,onSetup,onTeams,teamsSummary}:{onClose:()=>void;returnFocusTo?:HTMLElement|null;request?:ComputerUseManagementRequester;onSetup?:()=>void;onTeams?:()=>void;teamsSummary?:string}){
  const dialog=useRef<HTMLDivElement>(null),alive=useRef(false),pending=useRef(false),generation=useRef(0);
  const [state,setState]=useState<DesktopEffortState|null>(null),[problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  const refresh=useCallback(async()=>{if(pending.current)return;pending.current=true;const epoch=generation.current;try{const r=await request({operation:'effort-status'});if(alive.current&&epoch===generation.current){setState(r as DesktopEffortState);setProblem('');}}catch(e){if(alive.current&&epoch===generation.current)setProblem(e instanceof Error?e.message:'현재 상태를 확인하지 못했습니다.');}finally{if(epoch===generation.current)pending.current=false;}},[request]);
  useEffect(()=>{alive.current=true;generation.current++;dialog.current?.focus();void refresh();const timer=setInterval(()=>void refresh(),5000);window.addEventListener(EFFORT_MODE_CHANGED,refresh);return()=>{clearInterval(timer);window.removeEventListener(EFFORT_MODE_CHANGED,refresh);alive.current=false;generation.current++;pending.current=false;restoreDialogFocus(returnFocusTo??null);};},[refresh,returnFocusTo]);
  useLayoutEffect(()=>{if(document.hasFocus()&&dialog.current&&!dialog.current.contains(document.activeElement))dialog.current.focus({preventScroll:true});},[state,busy]);
  const on=state?.automatic?.enabled===true,stalled=Boolean(state?.readiness?.restartRequired||state?.readiness?.blocked),summary=desktopEffortSummary(state),helper=desktopEffortHelperLine(state),recent=desktopEffortAttentionLines(state);
  const [changeProblem,setChangeProblem]=useState(''),[notice,setNotice]=useState('');
  const stops=[...(state?.stoppedTargets??[])].sort((a,b)=>(b.at??0)-(a.at??0));
  const change=async(target?:StoppedTarget)=>{
    if(busy||!state?.automatic||target&&!target.stopId)return;
    // An old status read may finish after this click. Ignore it, then read back the current list.
    const epoch=++generation.current,expectedRevision=state.automatic.revision;
    pending.current=true;setBusy(true);setChangeProblem('');setNotice('');
    try{
      if(target?.stopId){
        const result=await request({operation:'effort-resume',stopId:target.stopId,expectedRevision});
        if(typeof result.resumed!=='boolean')throw Error('재개 결과를 확인하지 못했습니다. 멈춘 대화 목록을 확인하세요.');
        if(alive.current&&epoch===generation.current)setNotice(result.resumed
          ?'선택한 대화의 중지를 해제했습니다. 다음 작업부터 자동 조절을 다시 시도합니다.'
          :'직접 변경에 따른 중지를 해제했습니다. 같은 대화의 설정 확인이 남아 있습니다.');
      }else{
        await request({operation:'effort-switch',enabled:!on,expectedRevision});
        window.dispatchEvent(new Event(EFFORT_MODE_CHANGED));
      }
    }catch(e){if(alive.current&&epoch===generation.current)setChangeProblem(e instanceof Error?e.message:'바꾸지 못했습니다. 현재 상태를 다시 읽습니다.');}
    finally{if(epoch===generation.current){pending.current=false;if(alive.current){setBusy(false);void refresh();}}}
  };
  return <div className="fixed inset-0 z-[220] flex items-center justify-center bg-[var(--scrim)] p-3" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="desktop-effort-title" data-testid="desktop-effort-panel" tabIndex={-1} className="max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)]" onKeyDown={e=>{
      if(isDialogDismissKey(e.nativeEvent)){e.preventDefault();e.stopPropagation();onClose();}
      if(e.key==='Tab'){const nodes=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled])')??[]).filter(n=>n.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&(document.activeElement===first||document.activeElement===dialog.current)){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
    }}>
      <header className="flex items-start justify-between gap-3"><h2 id="desktop-effort-title" className="text-xl font-semibold">앱 에포트 자동 조절</h2><button type="button" className={button+' shrink-0'} onClick={onClose}>닫기</button></header>
      {onTeams&&<section className="mt-3 rounded-xl border border-[var(--line)] p-3 text-sm" aria-label="Teams와 에포트 연결"><p className="font-semibold">1. Teams 프로젝트 허용 → <span aria-current="step">2. 에포트 자동 조절</span></p><p role="status" className="mt-1 text-[var(--ink-2)]">{teamsSummary}</p><button type="button" className={button+' mt-2'} onClick={onTeams}>Teams 프로젝트 확인·변경</button></section>}
      <section className="mt-4 rounded-xl border border-[var(--line)] p-4" aria-label="앱 에포트 자동 조절 스위치">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0"><p className="font-semibold">앱 에포트 자동 조절</p><p role="status" data-testid="desktop-effort-line" className={'mt-1 text-sm '+(on&&!stalled&&!stops.length?'text-[var(--ok)]':'text-[var(--ink-2)]')}>{summary.line}</p></div>
          <button type="button" role="switch" aria-checked={on} aria-label="앱 에포트 자동 조절" data-testid="desktop-effort-switch" className={button+' shrink-0 font-semibold'} disabled={busy||!state?.automatic} onClick={()=>void change()}>{on?'끄기':'켜기'}</button>
        </div>
        {summary.next&&<p data-testid="desktop-effort-next" className="mt-3 text-sm text-[var(--ink-2)]">{summary.next}</p>}
        {changeProblem&&<p role="alert" className="mt-2 text-sm">{changeProblem}</p>}
        {notice&&<p role="status" className="mt-2 text-sm">{notice}</p>}
        {on&&stops.length>0&&<section className="mt-3 border-t border-[var(--line)] pt-3" aria-label="멈춘 대화">
          <h3 className="text-sm font-semibold">멈춘 대화</h3>
          <ul className="mt-1 max-h-72 divide-y divide-[var(--line)] overflow-y-auto">
            {stops.map(t=>{
              const app=EFFORT_APPS.find(a=>a.bundleId===t.bundleId)?.label??t.bundleId;
              const reason=t.reason==='manual-change'?'모델이나 에포트를 직접 변경함':t.cause?SCOPE_STOP_LABELS[t.cause]:'설정 확인 필요';
              const action=t.alsoFenced?'직접 변경 중지 해제':'이 대화 재개';
              return <li key={t.stopId??JSON.stringify([t.bundleId,t.conversation])} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                  <p className="text-sm font-medium">{app} · <bdi>{t.conversation}</bdi></p>
                  <p className="mt-1 text-xs text-[var(--ink-2)]">{reason}{t.alsoFenced?' · 설정 확인도 필요':''}</p>
                  {typeof t.at==='number'&&<p className="mt-0.5 text-xs text-[var(--ink-2)]">{new Date(t.at).toLocaleString('ko-KR',{dateStyle:'short',timeStyle:'short'})}</p>}
                </div>
                {t.stopId&&<button type="button" className={button+' shrink-0'} aria-label={`${app} · ${t.conversation} · ${action}`}
                  disabled={busy||state?.setting?.stops==='unreadable'||state?.readiness?.platform==='unsupported'}
                  onClick={()=>void change(t)}>{action}</button>}
              </li>;
            })}
          </ul>
        </section>}
        {summary.last&&<p data-testid="desktop-effort-last" className="mt-2 text-xs text-[var(--ink-2)]">{summary.last}</p>}
        {helper.helpers&&<p data-testid="desktop-effort-helpers" className="mt-2 text-xs text-[var(--ink-2)]">{helper.helpers}</p>}
        {helper.job&&<p data-testid="desktop-effort-helper-job" className="mt-1 text-xs text-[var(--ink-2)]">{helper.job}</p>}
        {recent.length>0&&<div data-testid="desktop-effort-attention" className="mt-3 border-t border-[var(--line)] pt-2">
          <p className="text-xs font-semibold">최근 멈춤·보류</p>
          <ul className="mt-1 space-y-0.5 text-xs text-[var(--ink-2)]">{recent.map((line,index)=><li key={index}>{line}</li>)}</ul>
        </div>}
        {/* Reopening is the person's own action; Computer Use settings do not help while the link is closed. */}
        {on&&onSetup&&state?.readiness?.platform!=='unsupported'&&!state?.readiness?.restartRequired&&<button type="button" className={button+' mt-3'} onClick={onSetup}>컴퓨터 유즈 허용 보기</button>}
      </section>
      {problem&&<p role="alert" className="mt-3 text-sm">{problem}</p>}
    </div>
  </div>;
}
