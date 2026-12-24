import {resolveWorkroomViewerFingerprint} from './workroomViewerClient';
import {useEffect, useRef, useState} from 'react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import {phoneDateTime} from './phoneTime';
import {workroomEffortUnsupported} from './workroomEffortView';
import {MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSIONS_PERMISSION,MOBILE_EXTERNAL_SESSIONS_UPDATE_REQUIRED,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION,MOBILE_EXTERNAL_SESSION_FOCUS_TEXT,MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,type MobileExternalSessionFocus,type MobileExternalSessionUnavailable} from './mobileExternalSessions';
import type {TerminalSendOptions} from './remoteControlRelayController';

type ObservedRow = {agent:'claude'|'codex'; surface:string; presence:'live'|'recent'; ageSeconds:number; ref?:string|null; unavailable?:MobileExternalSessionUnavailable|null};
type Observations = {rows:ObservedRow[]; captureInstalled:boolean; codexCaptureAvailable:boolean};
const SURFACES:Record<string,string>={
  'orca-floating':'Orca','orca-worktree':'Orca','cmux':'cmux','iterm':'iTerm',
  'terminal':'터미널','vscode':'VS Code','desktop-app':'데스크톱 앱','claude-bg-agent':'백그라운드','unknown':'실행 위치 미확인',
};
const UNAVAILABLE:Record<MobileExternalSessionUnavailable,string>={
  'not-exact':'Mac이 이 세션의 정확한 창을 확인할 수 없어 바로 열 수 없습니다.',
  'no-window':'전용 창이 없는 세션입니다.',
  'unsupported':'이 실행 위치는 창 열기를 지원하지 않습니다.',
};
/** One press per row. `requestId` is kept until the Mac answers, so 「결과 다시 확인」 asks for the same receipt and the
 *  Mac never switches windows twice for one press. */
type Opening = {ref:string; requestId:string; phase:'sending'|'uncertain'|'done'; text:string; focused:boolean};

const olderMac=(cause:unknown)=>{
  const message=cause instanceof Error?cause.message:'';
  return workroomEffortUnsupported(cause)||message===MOBILE_EXTERNAL_SESSIONS_UPDATE_REQUIRED||message===MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED||message==='연결한 Mac 앱을 업데이트하세요.';
};

/** A person selects one granted project before asking for its bounded, content-free observations. Where the Mac can
 *  prove a session's own window it offers 「이 창 열기」: the Mac re-checks the session, its project and that window,
 *  brings it forward, and only then is the Viewer or its Mac picker opened. */
export function RemoteExternalAgentFeed({hostName,projects,online,ready,transport,onOpenScreen,onOpenViewer}:{
  hostName:string;projects:readonly {controlId:string;name:string}[];online:boolean;ready:boolean;
  transport:(request:MobileWorkspaceRequest,options?:TerminalSendOptions)=>Promise<MobileWorkspaceResult>;onOpenScreen?:()=>void;onOpenViewer?:(fingerprint:string)=>void;
}) {
  const [selected,setSelected]=useState('');
  const [result,setResult]=useState<{target:string;data:Observations;at:number;openable:boolean}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [opening,setOpening]=useState<Opening|null>(null);
  const request=useRef(0);
  const focusInFlight=useRef<Opening|null>(null);
  useEffect(()=>()=>{request.current++;},[]);
  const live=useRef(false);live.current=online&&ready;
  const selectedProject=projects.find(p=>p.controlId===selected);
  const read=async()=>{
    if(!online||!ready||!selectedProject||busy||focusInFlight.current)return;
    const target=selectedProject.controlId,seq=++request.current;
    setBusy(true);setError('');setResult(null);setOpening(null);
    const ask=(action:typeof MOBILE_EXTERNAL_SESSIONS_ACTION|typeof MOBILE_EXTERNAL_SESSION_TARGETS_ACTION)=>transport({operation:'workspace',requestId:commonMemoryUuid(),targetId:target,workspace:{action}},{pressed:true});
    try {
      let response:MobileWorkspaceResult,openable=true;
      try {response=await ask(MOBILE_EXTERNAL_SESSION_TARGETS_ACTION);}
      catch (cause) {
        // An older Mac knows only the list: show it without 「이 창 열기」.
        if(!olderMac(cause)&&!(cause instanceof Error&&cause.message===MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION))throw cause;
        openable=false;response=await ask(MOBILE_EXTERNAL_SESSIONS_ACTION);
        if(seq===request.current&&cause instanceof Error&&cause.message===MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION)setError(cause.message);
      }
      const data=openable?response.externalTargets:response.externalSessions;
      if(response.action!==(openable?MOBILE_EXTERNAL_SESSION_TARGETS_ACTION:MOBILE_EXTERNAL_SESSIONS_ACTION)||!data||!Array.isArray(data.rows))throw Error();
      if(seq===request.current)setResult({target,data,at:Date.now(),openable});
    } catch (cause) {
      const message=cause instanceof Error?cause.message:'';
      if(seq===request.current)setError(olderMac(cause)?'이 기능을 사용하려면 Mac의 AgentsToZ를 업데이트해 주세요.':message===MOBILE_EXTERNAL_SESSIONS_PERMISSION?message:'목록을 확인하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    } finally {if(seq===request.current)setBusy(false);}
  };
  const open=async(ref:string,retry?:Opening)=>{
    if(!online||!ready||!selectedProject||busy||focusInFlight.current)return;
    const target=selectedProject.controlId,seq=request.current;
    const press:Opening={ref,requestId:retry?.ref===ref?retry.requestId:commonMemoryUuid(),phase:'sending',text:'Mac이 세션과 창을 다시 확인하고 있습니다…',focused:false};
    focusInFlight.current=press;
    setOpening(press);
    try {
      let outcome:MobileExternalSessionFocus|null=null,failure='';
      try {
        const response=await transport({operation:'workspace',requestId:press.requestId,targetId:target,workspace:{action:MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,sessionRef:ref}},{pressed:true});
        if(response.action!==MOBILE_EXTERNAL_SESSION_FOCUS_ACTION||!response.externalFocus)throw Error();
        outcome=response.externalFocus;
      } catch (cause) {
        const message=cause instanceof Error?cause.message:'';
        failure=olderMac(cause)?'이 기능을 사용하려면 Mac의 AgentsToZ를 업데이트해 주세요.':[MOBILE_EXTERNAL_SESSIONS_PERMISSION,MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION].includes(message)?message:'';
      }
      if(seq!==request.current)return;
      if(outcome?.status==='focused'){
        const fingerprint=onOpenViewer&&live.current
          ? await resolveWorkroomViewerFingerprint(transport,{targetId:target,focusRequestId:press.requestId,requestId:commonMemoryUuid()})
          : null;
        if(seq!==request.current)return;
        const canOpen=live.current&&!!fingerprint&&!!onOpenViewer;
        const viewer=canOpen?' Mac 화면 연결을 여는 중입니다.':onOpenScreen?` 이어서 Mac 화면에서 ${hostName||'이 Mac'}을(를) 선택하세요.`:' Mac 화면 보기로 확인하세요.';
        setOpening({...press,phase:'done',focused:true,text:`Mac에서 이 세션의 창을 앞으로 가져왔습니다.${viewer}`});
        if(canOpen&&fingerprint)onOpenViewer?.(fingerprint);
        else if(live.current)onOpenScreen?.();
      } else if(outcome?.status==='refused'){
        setOpening({...press,phase:'done',text:MOBILE_EXTERNAL_SESSION_FOCUS_TEXT[outcome.code]});
      } else if(failure){
        setOpening({...press,phase:'done',text:failure});
      } else {
        // Unknown outcome: the Mac may have switched. Ask for the same receipt only on a new press.
        setOpening({...press,phase:'uncertain',text:'Mac의 응답을 받지 못했습니다. 창이 이미 열렸을 수 있습니다.'});
      }
    } finally {
      if(focusInFlight.current===press)focusInFlight.current=null;
    }
  };
  const current=ready&&selectedProject&&result?.target===selectedProject.controlId?result.data:null;
  const sending=opening?.phase==='sending';
  return <div className="workspace-external-feed" data-testid="remote-external-agent-feed">
    <h3>최근 AI 관측 <small>· {hostName||'연결한 Mac'}</small></h3>
    <p>워크룸 외 앱을 포함한 최근 기록입니다. 출처를 확인할 수 없는 항목은 워크룸과 중복될 수 있으며, 실제 작업 중인지와 모든 앱의 포함 여부는 확인할 수 없습니다.</p>
    {!ready&&online&&<p role="status">전체 프로젝트 목록을 확인하고 있습니다.</p>}
    <label htmlFor="remote-external-project">프로젝트</label>
    <select id="remote-external-project" disabled={!ready} value={selectedProject?selected:''} onChange={event=>{request.current++;focusInFlight.current=null;setSelected(event.target.value);setResult(null);setError('');setBusy(false);setOpening(null);}}>
      <option value="">프로젝트 선택</option>{projects.map(p=><option key={p.controlId} value={p.controlId}>{p.name}</option>)}
    </select>
    <button type="button" className="workspace-external-feed__read" disabled={!online||!ready||!selectedProject||busy||sending} onClick={()=>void read()}>{busy?'확인 중…':'최근 세션 확인'}</button>
    {error&&<p role="status">{error}</p>}
    {current&&<>
      <p>{result&&phoneDateTime(result.at)} 확인{!online?' · 연결이 끊어져 이전 결과를 표시합니다.':''}</p>
      {!current.rows.length&&<p role="status">감지된 최근 세션이 없습니다. 모든 앱을 감지하는 것은 아닙니다.</p>}
      {current.rows.map((row,index)=>{
        const mine=row.ref&&opening?.ref===row.ref?opening:null;
        return <div className="workspace-external-feed__row" key={`${row.agent}:${row.surface}:${index}`} data-testid={`remote-external-row-${index}`}>
          <span><strong>{row.agent==='claude'?'Claude':'Codex'} · {SURFACES[row.surface]??'실행 위치 미확인'}</strong><small>조회 당시 {Math.max(0,Math.floor(row.ageSeconds/60))}분 전 관측 · 상태 미확인</small>
            {result?.openable&&!row.ref&&row.unavailable&&<small>{UNAVAILABLE[row.unavailable]}</small>}
            {mine&&<small role="status" data-testid={`remote-external-open-status-${index}`}>{mine.text}</small>}</span>
          {row.ref&&online&&<button type="button" data-testid={`remote-external-open-${index}`} disabled={busy||sending} onClick={()=>void open(row.ref!,mine?.phase==='uncertain'?mine:undefined)}>
            {mine?.phase==='sending'?'확인 중…':mine?.phase==='uncertain'?'결과 다시 확인':'이 창 열기'}</button>}
          {onOpenScreen&&!row.ref&&<button type="button" onClick={onOpenScreen}>Mac 화면 보기</button>}
        </div>;
      })}
      {!current.captureInstalled&&<p>Claude 세션은 Mac의 사용량 연결이 필요할 수 있습니다.</p>}
      {!current.codexCaptureAvailable&&<p>Codex 세션 관측을 확인하지 못했습니다.</p>}
    </>}
    <small>현재 Claude와 Codex의 일부 세션만 감지합니다. 「이 창 열기」는 Mac이 세션의 정확한 창을 다시 확인한 경우에만 그 창을 앞으로 가져옵니다. Mac 화면 보기에서는 기기를 직접 선택합니다.</small>
  </div>;
}
