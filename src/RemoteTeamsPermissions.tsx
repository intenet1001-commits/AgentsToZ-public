import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {CommunityDeviceRegistration} from './CommunityDeviceRegistration';
import {isWindowsClient} from './clientPlatform';
import {restoreDialogFocus} from './dialogFocus';
import {isDialogDismissKey} from './dialogEscape';
import {requestRemoteTeamsPermissions,RemoteTeamsPermissionsError,type RemoteTeamsPermissions as RemoteTeamsPermissionsState,type RemoteTeamsPermissionsRequester} from './remoteTeamsPermissionsClient';

const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const sameIds=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every(id=>b.includes(id));
/**
 * Local project selection narrows the existing native Teams grant; it never creates that grant or starts work.
 * Choosing is a draft and stays possible without a current consent; only Save needs it, and the Main checks it again.
 */
export function RemoteTeamsPermissions({onClose,returnFocusTo,request=requestRemoteTeamsPermissions,onContinue}:{onClose:()=>void;returnFocusTo?:HTMLElement|null;request?:RemoteTeamsPermissionsRequester;onContinue?:(state:RemoteTeamsPermissionsState)=>void}){
  const [state,setState]=useState<RemoteTeamsPermissionsState|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[notice,setNotice]=useState(''),[reviewRequired,setReviewRequired]=useState(false);
  // What the last answer showed as allowed. A draft equal to it is untouched, so a re-read replaces it instead of keeping
  // an empty pre-consent draft that Save would turn into removing every stored allowance.
  const baseline=useRef<string[]>([]);
  const alive=useRef(true),reading=useRef(false),dialog=useRef<HTMLDivElement>(null),draft=useRef(selected);
  draft.current=selected;
  useLayoutEffect(()=>{alive.current=true;const opener=returnFocusTo??(document.activeElement instanceof HTMLElement?document.activeElement:null);dialog.current?.focus();return()=>{alive.current=false;restoreDialogFocus(opener);};},[returnFocusTo]);
  // A request can disable the focused button and move focus to the document body.
  useEffect(()=>{const dismiss=(event:KeyboardEvent)=>{if(isDialogDismissKey(event)){event.preventDefault();event.stopPropagation();onClose();}};document.addEventListener('keydown',dismiss);return()=>document.removeEventListener('keydown',dismiss);},[onClose]);
  const refresh=useCallback(async(preserve=false)=>{
    if(reading.current)return;reading.current=true;setBusy(true);
    try{
      const next=await request({operation:'permissions'});if(!alive.current)return;
      const available=new Set(next.projects.map(project=>project.projectId)),previous=draft.current,allowedNow=next.projects.filter(project=>project.allowed).map(project=>project.projectId);
      const edited=preserve&&!sameIds(previous,baseline.current);
      baseline.current=allowedNow;
      setState(next);setSelected(edited?previous.filter(id=>available.has(id)):allowedNow);
      setProblem('');setReviewRequired(false);
      setNotice(edited?'최신 목록을 불러왔습니다. 선택한 프로젝트를 다시 확인한 뒤 저장하세요.':preserve?'최신 허용 상태를 불러왔습니다.':'');
    }catch(error){if(alive.current){setProblem(error instanceof Error?error.message:'현재 허용 상태를 읽지 못했습니다.');setReviewRequired(true);}}
    finally{reading.current=false;if(alive.current)setBusy(false);}
  },[request]);
  useEffect(()=>{void refresh();},[refresh]);
  const save=async(continueToEffort=false)=>{
    if(busy||!state||!state.configured||reviewRequired)return;
    setBusy(true);setProblem('');setNotice('');
    try{
      const next=await request({operation:'set-permissions',expectedRevision:state.revision,projectIds:selected});if(!alive.current)return;
      const allowedNow=next.projects.filter(project=>project.allowed).map(project=>project.projectId);
      baseline.current=allowedNow;setState(next);setSelected(allowedNow);setReviewRequired(false);
      setNotice('이 기기에서 원격 Teams 작업을 받을 프로젝트를 저장했습니다.');
      if(continueToEffort)onContinue?.(next);
    }catch(error){if(alive.current){setProblem(error instanceof Error?error.message:'저장 결과를 확인하지 못했습니다.');setReviewRequired(true);if(error instanceof RemoteTeamsPermissionsError&&error.code==='REMOTE_TEAMS_CONSENT_REQUIRED')setState(current=>current?{...current,configured:false,...(current.consent?{consent:'missing' as const}:{})}:current);}}
    finally{if(alive.current)setBusy(false);}
  };
  const allowed=state?.projects.filter(project=>project.allowed).map(project=>project.projectId)??[];
  const changed=!sameIds(selected,allowed);
  const duplicates=new Set((state?.projects??[]).filter((project,index,list)=>list.findIndex(other=>other.name===project.name)!==index).map(project=>project.name));
  const nameOf=(id:string)=>state?.projects.find(project=>project.projectId===id)?.name??id;
  // Save replaces the whole list, so what it would remove is said before it is pressed.
  const removed=allowed.filter(id=>!selected.includes(id)),added=selected.filter(id=>!allowed.includes(id));
  const stored=typeof state?.storedAllowed==='number'?state.storedAllowed:null;
  const consentLine=!state||state.configured?'':state.consent==='unknown'
    ?`Teams 사용 동의 상태를 확인하지 못했습니다(연결·응답 문제). ${stored!==null?`저장된 허용 ${stored}개가 있지만 `:''}지금은 어떤 프로젝트가 허용돼 있는지 표시할 수 없습니다. 잠시 후 「현재 허용 상태 다시 읽기」를 누르세요.`
    :`이 기기의 Teams 사용 등록·동의가 확인되지 않았습니다.${stored!==null?` 저장된 허용 ${stored}개는 동의가 확인될 때까지 사용되지 않고 목록에도 표시되지 않습니다.`:''} 프로젝트는 지금 골라 둘 수 있고, 저장은 동의가 확인된 뒤에 됩니다.`;
  return <div className="fixed inset-0 z-[220] flex items-center justify-center bg-[var(--scrim)] p-3" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="remote-teams-permissions-title" tabIndex={-1} data-testid="remote-teams-permissions" className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)] shadow-2xl" onKeyDown={event=>{
      if(event.key==='Tab'){const nodes=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex="0"]')??[]).filter(node=>node.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(event.shiftKey&&(document.activeElement===first||document.activeElement===dialog.current)){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
    }}>
      <div className="flex items-start justify-between gap-3"><h2 id="remote-teams-permissions-title" className="text-xl font-semibold">Teams 원격 작업 허용 프로젝트</h2><button type="button" className={button+' shrink-0'} onClick={onClose}>닫기</button></div>
      {onContinue&&<p className="mt-3 text-sm font-semibold" aria-label="연결 설정 단계"><span aria-current="step">1. Teams 프로젝트 허용</span> → 2. 에포트 자동 조절</p>}
      <p className="mt-3 text-sm text-[var(--ink-2)]">다른 커뮤니티 기기의 Teams가 이 기기에서 작업할 수 있는 프로젝트를 선택하세요.</p>
      <p className="mt-2 text-sm text-[var(--ink-2)]">원격 Teams가 작업할 프로젝트를 저장한 뒤 에포트 자동 조절 연결을 이어서 준비합니다. 컴퓨터 유즈의 대상과 권한은 다음 화면에서 확인합니다.</p>
      {problem&&<p role="alert" className="mt-3 rounded-xl border border-[var(--danger)] p-3 text-sm">{problem}</p>}
      {notice&&<p role="status" className="mt-3 text-sm">{notice}</p>}
      {state?.configured&&<p className="mt-3 text-sm text-[var(--ink-2)]">이 기기의 Teams 공통 등록을 확인했습니다. 현재 {allowed.length}개 프로젝트를 허용하고 있습니다.</p>}
      {state&&!state.configured&&<p className="mt-3 text-sm" data-testid="remote-teams-consent-required">{consentLine}</p>}
      {state&&!state.configured&&state.consent!=='unknown'&&<section className="mt-3 rounded-xl border border-[var(--line)] p-3" data-testid="remote-teams-registration" aria-label="Teams 사용 등록">
        <h3 className="text-sm font-semibold">Teams 사용 등록</h3>
        <p className="mt-1 text-sm text-[var(--ink-2)]">{isWindowsClient()
          ?'아래 Windows Viewer에서 OPS 등록을 활성화한 뒤, 이 창으로 돌아와 「현재 허용 상태 다시 읽기」를 누르세요.'
          :'AgentsToZ Viewer의 「커뮤니티 기기 등록·승인…」에서 「Teams 작업」 기능을 선택해 등록·승인한 뒤, 이 창으로 돌아와 「현재 허용 상태 다시 읽기」를 누르세요.'}</p>
        <CommunityDeviceRegistration/>
      </section>}
      {state&&<fieldset disabled={busy||reviewRequired} className="mt-4 min-w-0"><legend className="font-semibold">이 기기에 등록된 프로젝트</legend>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p data-testid="remote-teams-selection-count" aria-live="polite" className="text-sm text-[var(--ink-2)]">총 {state.projects.length}개 중 {selected.length}개 선택</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={selected.length===state.projects.length} onClick={()=>setSelected(state.projects.map(project=>project.projectId))}>전체 선택</button>
            <button type="button" className={button} disabled={selected.length===0} onClick={()=>setSelected([])}>전체 해제</button>
          </div>
        </div>
        {state.projects.length===0?<p className="mt-2 text-sm text-[var(--ink-2)]">등록된 프로젝트가 없습니다. 프로젝트를 등록한 뒤 목록을 다시 확인하세요.</p>:<div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-[var(--line)] p-2">
          {state.projects.map(project=><label key={project.projectId} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-2 py-3 text-sm">
            <input type="checkbox" className="mt-1 size-4 shrink-0" checked={selected.includes(project.projectId)} onChange={event=>{const checked=event.target.checked;setSelected(current=>checked?[...current,project.projectId]:current.filter(id=>id!==project.projectId));}}/>
            <span className="min-w-0 break-words">{project.name}{duplicates.has(project.name)&&<span className="mt-1 block break-all text-xs text-[var(--ink-2)]">프로젝트 코드 {project.projectId}</span>}</span>
          </label>)}
        </div>}
      </fieldset>}
      {state&&!state.configured&&changed&&<p className="mt-3 text-sm text-[var(--ink-2)]" data-testid="remote-teams-save-blocked">고른 프로젝트는 이 창에만 임시로 남습니다. Teams 동의가 확인되면 저장할 수 있습니다.</p>}
      {state?.configured&&changed&&!reviewRequired&&<div className="mt-3 rounded-xl border border-[var(--line)] p-3 text-sm" data-testid="remote-teams-save-preview" aria-live="polite">
        <p className="font-semibold">저장하면 허용 목록이 이렇게 바뀝니다.</p>
        {removed.length>0&&<p className="mt-1 break-words">허용 해제 {removed.length}개: {removed.map(nameOf).join(', ')}</p>}
        {added.length>0&&<p className="mt-1 break-words">새로 허용 {added.length}개: {added.map(nameOf).join(', ')}</p>}
      </div>}
      <div className="mt-4 flex flex-wrap gap-2"><button type="button" className={button} disabled={busy} onClick={()=>void refresh(true)}>현재 허용 상태 다시 읽기</button><button type="button" className={button+' bg-[var(--raised)] text-[var(--ink)]'} disabled={busy||!state?.configured||!changed||reviewRequired} onClick={()=>void save()}>{busy?'확인 중…':'선택한 프로젝트 저장'}</button></div>
      {onContinue&&<div className="mt-3"><button type="button" className={button+' w-full bg-[var(--raised)] font-semibold'} disabled={busy||!state?.configured||reviewRequired||selected.length===0} onClick={()=>{if(changed)void save(true);else if(state)onContinue(state);}}>{changed?'저장하고 에포트 연결':'에포트 연결로 계속'}</button><p className="mt-2 text-xs text-[var(--ink-2)]">허용한 프로젝트를 유지한 채 다음 단계로 이동합니다. 프로젝트를 하나 이상 선택하세요.</p></div>}
    </div>
  </div>;
}
