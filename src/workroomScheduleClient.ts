import {invoke,isTauri} from '@tauri-apps/api/core';
import {WORKROOM_SCHEDULE_PATH,parseWorkroomScheduleRequest,type WorkroomScheduleRequest,type WorkroomSchedule,type WorkroomScheduleRun} from './workroomScheduleProtocol';
import type {ScheduleSnapshot} from './workroomScheduleHost';
export interface WorkroomScheduleResult {success:true;enabled?:boolean;snapshot?:ScheduleSnapshot|null;problem?:string;schedules?:WorkroomSchedule[];runs?:WorkroomScheduleRun[];run?:WorkroomScheduleRun|null}
export type WorkroomScheduleRequester=(body:WorkroomScheduleRequest)=>Promise<WorkroomScheduleResult>;

export type PendingManualScheduleRun=Extract<WorkroomScheduleRequest,{operation:'run-now'}>;
export const manualScheduleRunKey=(sessionId:string)=>`agentstoz.manual-workroom-run.v1.${sessionId}`;
const inMemoryManualRuns=new Map<string,PendingManualScheduleRun>();
export function readManualScheduleRun(sessionId:string):PendingManualScheduleRun|null{
  const key=manualScheduleRunKey(sessionId),pending=inMemoryManualRuns.get(key);
  if(pending)return pending;
  try{
    const saved=localStorage.getItem(key);
    if(saved){const request=parseWorkroomScheduleRequest(JSON.parse(saved));if(request.operation==='run-now')return request;}
  }catch{/* A local recovery record is optional when storage is unavailable. */}
  return null;
}
export function saveManualScheduleRun(sessionId:string,request:PendingManualScheduleRun){
  const key=manualScheduleRunKey(sessionId);
  try{localStorage.setItem(key,JSON.stringify(request));inMemoryManualRuns.delete(key);}
  catch{inMemoryManualRuns.set(key,request);}
}
export function clearManualScheduleRun(sessionId:string,request:PendingManualScheduleRun){
  const pending=readManualScheduleRun(sessionId);
  if(pending?.requestId!==request.requestId||pending.id!==request.id)return;
  const key=manualScheduleRunKey(sessionId);
  inMemoryManualRuns.delete(key);
  try{localStorage.removeItem(key);}catch{/* The current view has already read the receipt. */}
}

export const requestWorkroomSchedule:WorkroomScheduleRequester=async body=>{
  let response:{status:number;body:Record<string,any>};
  if(isTauri())response=await invoke('agent_runtime_request',{path:WORKROOM_SCHEDULE_PATH,method:'POST',body});
  else{const r=await fetch(WORKROOM_SCHEDULE_PATH,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});response={status:r.status,body:await r.json()};}
  if(response.status<200||response.status>=300||response.body.success!==true)throw Error(response.body.error||'워크룸 예약을 확인하지 못했습니다.');
  return response.body as WorkroomScheduleResult;
};
