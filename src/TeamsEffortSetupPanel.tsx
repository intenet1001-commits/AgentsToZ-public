import {useEffect,useRef,useState} from 'react';
import {RemoteTeamsPermissions} from './RemoteTeamsPermissions';
import {DesktopEffortPanel} from './DesktopEffortPanel';
import {ComputerUsePanel} from './ComputerUsePanel';
import {requestRemoteTeamsPermissions,type RemoteTeamsPermissions as TeamsState,type RemoteTeamsPermissionsRequester} from './remoteTeamsPermissionsClient';
import {type ComputerUseManagementRequester,type ComputerUseNativeRequester} from './computerUseClient';

/** The effort step's one line about Teams, worded like the Teams screen: missing and unreadable consent are different answers. */
export function teamsSetupSummary(teams:TeamsState|null,problem:string):string{
  if(problem)return problem;
  if(!teams)return 'Teams 프로젝트 허용 상태 확인 중…';
  if(!teams.configured){
    if(teams.consent==='unknown')return 'Teams 동의 상태를 확인하지 못했습니다 · 잠시 후 다시 확인하세요.';
    if(teams.consent==='missing')return `Teams 사용 등록·동의가 필요합니다${teams.storedAllowed?` · 저장된 허용 ${teams.storedAllowed}개는 그때까지 사용되지 않습니다.`:'.'}`;
    return 'Teams 공통 등록 확인이 필요합니다.';
  }
  const allowed=teams.projects.filter(p=>p.allowed);
  return allowed.length?`Teams 허용 프로젝트 ${allowed.length}개 · ${allowed.slice(0,3).map(p=>p.name).join(', ')}${allowed.length>3?' 외':''}`:'Teams 허용 프로젝트가 없습니다. 원격 작업에 사용할 프로젝트를 선택하세요.';
}

/** One local setup journey. Navigating never enables Teams or Computer Use permissions by itself. */
export function TeamsEffortSetupPanel({initialStep,onClose,returnFocusTo,teamsRequest=requestRemoteTeamsPermissions,effortRequest,computerRequest,native}:{
  initialStep:'teams'|'effort';onClose:()=>void;returnFocusTo?:HTMLElement|null;
  teamsRequest?:RemoteTeamsPermissionsRequester;effortRequest?:ComputerUseManagementRequester;computerRequest?:ComputerUseManagementRequester;native?:ComputerUseNativeRequester;
}){
  const [step,setStep]=useState<'teams'|'effort'|'permissions'>(initialStep),[teams,setTeams]=useState<TeamsState|null>(null),[problem,setProblem]=useState('');
  const alive=useRef(true),reading=useRef(false),teamsReadVersion=useRef(0),root=useRef<HTMLDivElement>(null);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useEffect(()=>{root.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus({preventScroll:true});},[step]);
  useEffect(()=>{
    if(step!=='effort'||teams||reading.current||problem)return;
    reading.current=true;const version=teamsReadVersion.current;
    void teamsRequest({operation:'permissions'}).then(next=>{if(alive.current&&version===teamsReadVersion.current)setTeams(next);},()=>{if(alive.current&&version===teamsReadVersion.current)setProblem('Teams 프로젝트 허용 상태를 확인해 주세요.');}).finally(()=>{reading.current=false;});
  },[step,teams,teamsRequest,problem]);
  const summary=teamsSetupSummary(teams,problem);
  return <div ref={root}>{step==='teams'?<RemoteTeamsPermissions onClose={onClose} returnFocusTo={returnFocusTo} request={teamsRequest} onContinue={next=>{teamsReadVersion.current++;setTeams(next);setProblem('');setStep('effort');}}/>:
    step==='permissions'?<ComputerUsePanel onClose={onClose} returnFocusTo={returnFocusTo} request={computerRequest} native={native} onReturnToEffort={()=>setStep('effort')}/>:
    <DesktopEffortPanel onClose={onClose} returnFocusTo={returnFocusTo} request={effortRequest}
      teamsSummary={summary} onTeams={()=>setStep('teams')} onSetup={()=>setStep('permissions')}/>}</div>;
}
