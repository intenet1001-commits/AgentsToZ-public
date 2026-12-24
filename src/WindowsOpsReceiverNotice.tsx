import {useCallback,useEffect,useState} from 'react';
import {readWindowsOpsReceiver} from './agentDialogueControlClient';
import {WINDOWS_OPS_DOT_BADGE_LINE,WINDOWS_OPS_SELF_STEPS_TITLE,windowsOpsReceiveSteps,windowsOpsSelfStepStart,windowsOpsSelfWhy,type WindowsOpsSelfStatus} from './windowsOpsReceiver';

/**
 * 2호 says it itself (2026-12-06): on a Windows install, whether this PC can take OPS work from other devices, and if not, why
 * and the steps from where it stands. Its online dot in other devices' lists is only a heartbeat; this is the badge's answer.
 *
 * Read-only: one read of the sidecar's own state (`windows-ops-receiver`) and a 「다시 확인」 button. It opens nothing — the
 * steps are the person's, in Viewer and on the management device.
 */
export interface WindowsOpsReceiverNoticeModel {
  tone:'ready'|'checking'|'blocked';title:string;why:string|null;
  /** 1-based number of the first step shown, with the steps from there; empty when the steps do not apply. */
  start:number;steps:readonly string[];legend:string;
}
export function windowsOpsReceiverNoticeModel(status:WindowsOpsSelfStatus|null):WindowsOpsReceiverNoticeModel|null{
  if(!status)return null;
  if(status.receive==='ready')return {tone:'ready',title:'이 PC는 다른 기기의 OPS 작업을 받을 수 있습니다',why:null,start:1,steps:[],legend:WINDOWS_OPS_DOT_BADGE_LINE};
  // A mailbox read that could not be made just now (`check-unavailable`) says so; only no read yet says 「처음 읽기 전」.
  if(status.receive==='unknown'&&status.reason)return {tone:'checking',title:'이 PC의 OPS 수신 상태를 지금 확인하지 못했습니다',
    why:windowsOpsSelfWhy(status.reason),start:1,steps:[],legend:WINDOWS_OPS_DOT_BADGE_LINE};
  if(status.receive==='unknown'||!status.reason)return {tone:'checking',title:'이 PC의 OPS 수신 상태를 아직 확인하지 못했습니다',
    why:'커뮤니티 우편함을 처음 읽기 전입니다. 잠시 뒤 「다시 확인」을 눌러 주세요.',start:1,steps:[],legend:WINDOWS_OPS_DOT_BADGE_LINE};
  const start=windowsOpsSelfStepStart(status.reason);
  return {tone:'blocked',title:'이 PC는 아직 다른 기기의 OPS 작업을 받을 수 없습니다',why:windowsOpsSelfWhy(status.reason),
    start:start??1,steps:start===null?[]:windowsOpsReceiveSteps('self').slice(start-1),legend:WINDOWS_OPS_DOT_BADGE_LINE};
}

export function WindowsOpsReceiverNoticeView({model,busy,onRefresh}:{model:WindowsOpsReceiverNoticeModel;busy:boolean;onRefresh:()=>void}){
  return <section className="windows-ops-receiver" data-testid="windows-ops-receiver" data-tone={model.tone} aria-label="이 PC의 OPS 작업 받기">
    <p className="windows-ops-receiver__title" role={model.tone==='blocked'?'alert':'status'}>{model.title}</p>
    {model.why&&<p className="windows-ops-receiver__why" data-testid="windows-ops-receiver-why">{model.why}</p>}
    {model.steps.length>0&&<>
      <p className="windows-ops-receiver__steps-title">{WINDOWS_OPS_SELF_STEPS_TITLE}</p>
      <ol start={model.start} data-testid="windows-ops-receiver-steps">{model.steps.map(step=><li key={step}>{step}</li>)}</ol>
    </>}
    <p className="windows-ops-receiver__legend">{model.legend}</p>
    <button type="button" className="windows-ops-receiver__refresh" data-testid="windows-ops-receiver-refresh" disabled={busy} onClick={onRefresh}>{busy?'확인하는 중…':'다시 확인'}</button>
  </section>;
}

export function WindowsOpsReceiverNotice(){
  const [status,setStatus]=useState<WindowsOpsSelfStatus|null>(null),[busy,setBusy]=useState(true);
  const read=useCallback(async()=>{
    setBusy(true);
    try{
      setStatus(await readWindowsOpsReceiver());
    }catch{
      setStatus(null);
    }finally{
      setBusy(false);
    }
  },[]);
  useEffect(()=>{void read();},[read]);
  const model=windowsOpsReceiverNoticeModel(status)??{
    tone:'checking',
    title:busy?'이 PC의 OPS 수신 상태를 확인하는 중입니다':'이 PC의 OPS 수신 상태를 지금 확인하지 못했습니다',
    why:busy?null:'이 PC의 AgentsToZ에서 상태를 읽지 못했습니다. 잠시 뒤 「다시 확인」을 눌러 주세요.',
    start:1,steps:[],legend:WINDOWS_OPS_DOT_BADGE_LINE,
  };
  return <WindowsOpsReceiverNoticeView model={model} busy={busy} onRefresh={()=>void read()}/>;
}
