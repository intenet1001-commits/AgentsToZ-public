import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {PLATFORM_CLI_LABELS} from './platformCliProtocol';
import {pendingPlatformConnection,platformConnectionResult} from './platformCliOperationClient';
import type {PlatformCliOperationView} from './platformCliOperation';
import type {GoogleWorkspaceReadService} from './googleWorkspaceSetupSteps';
import type {ReactNode} from 'react';
export function PlatformConnectionProgress({requestId,ko,onComplete,projectId,accountId,renderGoogleReadRecovery}:{projectId?:string;accountId?:string;requestId?:string|null;ko:boolean;onComplete?:(view:PlatformCliOperationView)=>void;renderGoogleReadRecovery?:(service:GoogleWorkspaceReadService)=>ReactNode}){
  const [view,setView]=useState<PlatformCliOperationView|null>(null),[error,setError]=useState('');
  const id=requestId===undefined?pendingPlatformConnection():requestId;
  const currentId=useRef(id);
  useLayoutEffect(()=>{currentId.current=id;setView(null);setError('');},[id]);
  const completed=useRef<string|null>(null),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const read=async()=>{if(!id)return;try{const next=await platformConnectionResult(id);if(!mounted.current||currentId.current!==id)return next;setView(next);setError('');if(next.state==='completed'&&completed.current!==id){completed.current=id;onComplete?.(next);}return next;}catch{if(mounted.current&&currentId.current===id)setError(ko?'결과를 아직 읽지 못했습니다. 같은 요청으로 다시 확인하세요.':'Result unavailable. Read this same request again.');}};
  useEffect(()=>{setView(null);if(!id)return;let current=true,timer:ReturnType<typeof setTimeout>;const deadline=Date.now()+600_000;const poll=async()=>{if(!current)return;const next=!document.hidden?await read():null;if(current&&(!next||next.state==='waiting')&&Date.now()<deadline)timer=setTimeout(poll,2000);};void poll();return()=>{current=false;clearTimeout(timer);};},[id]);
  if(!id)return null;
  const provider=view?.provider??view?.account?.provider;
  const service=view?.googleService??(view?.projectDriveCheck?'Drive':null);
  const currentSelection=!!view?.checkedProjectId&&view.checkedProjectId===projectId&&view.checkedAccountId===accountId;
  const projectSuccess=currentSelection
    ? (ko?'이 프로젝트에 연결된 계정으로 '+service+' 읽기를 확인했습니다.':'Verified '+service+' read access with the account connected to this project.')
    : (ko?'확인 요청 당시 선택한 프로젝트와 계정으로 '+service+' 읽기를 확인했습니다.':'Verified '+service+' access for the project and account selected when the check started.');
  const success=service
    ? projectSuccess
    : (ko?`연결 확인: ${view?.account?.identity??'완료'} · 이 요청의 실제 연결 확인이 완료됐습니다.`:`Connection checked: ${view?.account?.identity??'complete'}`);
  return <div className="my-3 rounded-xl border border-[var(--accent-line)] p-3 text-xs leading-5">
    <div role="status">
    {view?.label&&<strong className="block">{provider?PLATFORM_CLI_LABELS[provider]+' · ':''}{view.label}</strong>}
    <p>{view?.state==='completed'?success:view?.state==='failed'||view?.state==='interrupted'?view.message:(ko?'계정 확인 대기 중입니다. macOS 키체인 확인창이 보이면 직접 허용해 주세요. 창을 닫거나 대기가 길어져도 같은 요청 결과부터 확인합니다.':'Waiting for account verification. Approve the macOS Keychain prompt yourself if shown. Read this same result after a long wait or reopening.')}</p>
    {error&&<p>{error}</p>}
    </div>
    <button type="button" className="mt-2 min-h-11 rounded-lg border border-[var(--line)] px-3" onClick={()=>void read()}>{ko?'같은 계정 확인 결과 보기':'Read this account check result'}</button>
    {provider==='google-workspace'&&currentSelection&&view?.state==='failed'&&view.missingGoogleReadService&&renderGoogleReadRecovery?.(view.missingGoogleReadService)}
  </div>;
}
