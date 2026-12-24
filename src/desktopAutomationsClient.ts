import {invoke,isTauri} from '@tauri-apps/api/core';
import {DESKTOP_AUTOMATIONS_PATH,DESKTOP_AUTOMATION_RUNS_SHOWN,normalizeDesktopAutomationList,normalizeDesktopAutomationRuns,
  type DesktopAutomation,type DesktopAutomationList,type DesktopAutomationRun,type DesktopAutomationSource,type DesktopAutomationsRequest} from './desktopAutomations';
import {clearManualScheduleRun,readManualScheduleRun,requestWorkroomSchedule,saveManualScheduleRun,
  type PendingManualScheduleRun,type WorkroomScheduleRequester} from './workroomScheduleClient';
import type {WorkroomScheduleRun} from './workroomScheduleProtocol';

/**
 * 「자동화 · 이 Mac」 client (src/AutomationsPanel.tsx). The list comes from the local management route; every change goes
 * through the route that already owns it: workroom schedules (`requestWorkroomSchedule`) and the bot `routine-change` action.
 */
export class DesktopAutomationError extends Error {
  constructor(message:string,readonly conflict=false){super(message);this.name='DesktopAutomationError';}
}
/** The revision the person saw moved (another window, the phone or the host itself changed it). */
const CONFLICT=/변경되었습니다|바뀌었습니다/;
export const isAutomationConflict=(error:unknown)=>error instanceof DesktopAutomationError?error.conflict:error instanceof Error&&CONFLICT.test(error.message);

async function postAutomations(body:DesktopAutomationsRequest):Promise<Record<string,unknown>>{
  let response:{status:number;body:Record<string,any>};
  if(isTauri())response=await invoke('agent_runtime_request',{path:DESKTOP_AUTOMATIONS_PATH,method:'POST',body});
  else{
    const r=await fetch(DESKTOP_AUTOMATIONS_PATH,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    response={status:r.status,body:await r.json().catch(()=>({}))};
  }
  if(response.status<200||response.status>=300||response.body?.success!==true)throw new DesktopAutomationError(typeof response.body?.error==='string'&&response.body.error?response.body.error:'자동화 목록을 읽지 못했습니다.');
  return response.body;
}
export type DesktopAutomationsLoader=()=>Promise<DesktopAutomationList>;
export type DesktopAutomationRunsLoader=(kind:DesktopAutomationSource,id:string)=>Promise<DesktopAutomationRun[]>;
export const loadDesktopAutomations:DesktopAutomationsLoader=async()=>{
  const {success:_success,...list}=await postAutomations({operation:'list'});
  return normalizeDesktopAutomationList(list);
};
export const loadDesktopAutomationRuns:DesktopAutomationRunsLoader=async(kind,id)=>
  normalizeDesktopAutomationRuns((await postAutomations({operation:'runs',kind,id,limit:DESKTOP_AUTOMATION_RUNS_SHOWN})).runs);

export type BotRoutineChange='pause'|'resume'|'stop'|'run-now';
export type BotRoutineRequester=(input:{id:string;expectedRevision:number;change:BotRoutineChange;consent?:true})=>Promise<unknown>;
/** The bot chat window's own route (`routine-change`): a moved revision answers 409, so a repeated press changes nothing. */
export const requestBotRoutineChange:BotRoutineRequester=async input=>{
  const response=await fetch(`${isTauri()?'http://127.0.0.1:3001':''}/api/control-profile/bots`,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'routine-change',bot:input}),signal:AbortSignal.timeout(20_000)});
  const result=await response.json().catch(()=>null) as {success?:boolean;error?:string;code?:string;routine?:unknown}|null;
  if(!response.ok||result?.success!==true)throw new DesktopAutomationError(result?.error??'아젠투지봇 루틴을 바꾸지 못했습니다.',
    response.status===409&&result?.code==='AGENTSTOZ_BOT_ROUTINE_CHANGED');
  return result.routine;
};

export interface DesktopAutomationRequesters {
  list:DesktopAutomationsLoader; runs:DesktopAutomationRunsLoader; schedule:WorkroomScheduleRequester; bot:BotRoutineRequester;
}
export const defaultDesktopAutomationRequesters:DesktopAutomationRequesters={
  list:loadDesktopAutomations,runs:loadDesktopAutomationRuns,schedule:requestWorkroomSchedule,bot:requestBotRoutineChange,
};

/** One plain change (no run): pause, resume (with the person's consent), stop or remove. */
export async function changeDesktopAutomation(a:DesktopAutomation,change:'pause'|'resume'|'stop'|'remove',requesters:DesktopAutomationRequesters){
  if(a.kind==='hall')throw new DesktopAutomationError('전체방 정기 업무보고는 선임 자리를 따릅니다.');
  if(a.kind==='bot'){
    if(change==='remove')throw new DesktopAutomationError('아젠투지봇 루틴은 끝내기만 할 수 있습니다.');
    await requesters.bot({id:a.id,expectedRevision:a.revision,change,...(change==='resume'?{consent:true as const}:{})});
    return;
  }
  if(change==='remove'){
    if(!a.sessionId)throw new DesktopAutomationError('이 예약의 세션을 확인하지 못했습니다.');
    await requesters.schedule({operation:'remove',id:a.id,sessionId:a.sessionId,expectedRevision:a.revision,confirmed:true});
    return;
  }
  await requesters.schedule({operation:change,id:a.id,expectedRevision:a.revision,...(change==='resume'?{consent:true as const}:{})});
}

/**
 * 「지금 실행」 of a workroom schedule. The requestId is saved under the session before anything is sent (the same receipt the
 * session's 「예약 관리」 card reads), and an answer without the run keeps it: the panel then only asks `run-status`, never sends
 * a new request. Returns the run when the host answered with it.
 */
export type ManualRunOutcome={state:'recorded';run:WorkroomScheduleRun}|{state:'pending';receipt:PendingManualScheduleRun};
export async function runWorkroomScheduleNow(a:DesktopAutomation,schedule:WorkroomScheduleRequester,requestId:string=crypto.randomUUID()):Promise<ManualRunOutcome>{
  if(a.kind!=='workroom'||!a.sessionId)throw new DesktopAutomationError('워크룸 예약만 이 Mac에서 지금 실행할 수 있습니다.');
  const prior=readManualScheduleRun(a.sessionId);
  if(prior)return {state:'pending',receipt:prior};
  const body:PendingManualScheduleRun={operation:'run-now',id:a.id,expectedRevision:a.revision,requestId};
  saveManualScheduleRun(a.sessionId,body);
  const result=await schedule(body);
  if(result.run?.scheduleId===a.id){clearManualScheduleRun(a.sessionId,body);return {state:'recorded',run:result.run};}
  return {state:'pending',receipt:body};
}
/** The original run's receipt: the run, or null when the host has no record of that requestId (it did not start). */
export async function checkWorkroomRunReceipt(sessionId:string,receipt:PendingManualScheduleRun,schedule:WorkroomScheduleRequester){
  const {run}=await schedule({operation:'run-status',sessionId,id:receipt.id,requestId:receipt.requestId});
  if(run&&run.scheduleId!==receipt.id)throw new DesktopAutomationError('원래 예약의 실행 영수증을 확인하지 못했습니다.');
  if(run)clearManualScheduleRun(sessionId,receipt);
  return run??null;
}
/** The person closes a receipt the host confirmed it never recorded. */
export function dismissWorkroomRunReceipt(sessionId:string,receipt:PendingManualScheduleRun){clearManualScheduleRun(sessionId,receipt);}
export {readManualScheduleRun};
