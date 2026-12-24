import {parseWorkroomScheduleRequest, scheduleId, type WorkroomScheduleRequest} from './workroomScheduleProtocol';

export const MOBILE_WORKROOM_SCHEDULE_ACTION = 'automation.workroom' as const;
export const MOBILE_WORKROOM_SCHEDULE_NOT_FOUND = '이 기기에서 만든 워크룸 예약을 찾을 수 없습니다.';
export const MOBILE_WORKROOM_SCHEDULE_PAGE = 6;
export const MOBILE_WORKROOM_ARCHIVE_LIMIT = 6;
const scheduleStates = ['active','paused','stopped','expired','finished','needs-human'] as const;
const runStates = ['dispatching','submitted','completed','unknown','failed','reviewed'] as const;
const invalid = () => { throw Error('워크룸 예약 요청 또는 응답 형식이 올바르지 않습니다.'); };
const record = (value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const exact = (value:Record<string,unknown>,keys:readonly string[]) => Object.keys(value).every(key=>keys.includes(key));
const count = (value:unknown,maximum:number,minimum=0):value is number => Number.isSafeInteger(value)&&(value as number)>=minimum&&(value as number)<=maximum;
const string = (value:unknown,maximum:number):value is string => typeof value==='string'&&value.length<=maximum&&!/[\x00-\x08\x0b-\x1f\x7f]/.test(value);
const time = (value:unknown):value is number => count(value,8.64e15);

type ScheduleCreate=Omit<Extract<WorkroomScheduleRequest,{operation:'create'}>,'mode'|'autoRestore'>;
type ScheduleEdit=Extract<WorkroomScheduleRequest,{operation:'edit'}>;
type ScheduleRemove=Extract<WorkroomScheduleRequest,{operation:'remove'}>;
export type MobileWorkroomScheduleRequest =
  | {operation:'list';sessionId:string;offset?:number}
  | {operation:'detail';sessionId:string;id:string}
  | ScheduleCreate | ScheduleEdit | ScheduleRemove;

export interface MobileScheduleItem {
  id:string; title:string; state:typeof scheduleStates[number]; revision:number;
  nextAt:number; expiresAt:number; intervalMs:number; maxRuns:number; runCount:number;
}
export interface MobileScheduleRun {
  state:typeof runStates[number]; at:number; reason:string;
}
export type MobileWorkroomScheduleResult =
  | {operation:'list';eligible:boolean;items:MobileScheduleItem[];nextOffset:number|null;archivedRuns?:MobileScheduleRun[]}
  | {operation:'detail';item:MobileScheduleItem;prompt:string;runs:MobileScheduleRun[]}
  | {operation:'create'|'edit';item:MobileScheduleItem}
  | {operation:'remove';id:string};

/** The browser validates shape only. The host's scheduler validates timing against its clock and original intent. */
export function normalizeMobileScheduleRequest(value:unknown):MobileWorkroomScheduleRequest{
  if(!record(value)||!scheduleId(value.sessionId))return invalid();
  const {operation,sessionId}=value;
  if(operation==='list'){
    if(!exact(value,['operation','sessionId','offset'])||value.offset!==undefined&&!count(value.offset,32))return invalid();
    return {operation,sessionId,...(value.offset===undefined?{}:{offset:value.offset})};
  }
  if(operation==='detail'){
    if(!exact(value,['operation','sessionId','id'])||!scheduleId(value.id))return invalid();
    return {operation,sessionId,id:value.id};
  }
  if(operation==='remove'){
    if(!exact(value,['operation','sessionId','id','expectedRevision','confirmed']))return invalid();
    const parsed=parseWorkroomScheduleRequest(value);
    if(parsed.operation!=='remove')return invalid();
    return parsed;
  }
  if(operation!=='create'&&operation!=='edit')return invalid();
  const keys=['operation','sessionId','id','title','prompt','nextAt','intervalMs','expiresAt','maxRuns','consent'];
  if(operation==='edit')keys.push('expectedRevision');
  if(!exact(value,keys)||!time(value.nextAt))return invalid();
  const parsed=parseWorkroomScheduleRequest(operation==='create'?{...value,mode:'continue'}:value,value.nextAt);
  if(parsed.operation==='edit')return parsed;
  if(parsed.operation!=='create')return invalid();
  const {mode:_,autoRestore:__,...request}=parsed;
  return request;
}

function normalizeItem(value:unknown):MobileScheduleItem{
  if(!record(value)||!exact(value,['id','title','state','revision','nextAt','expiresAt','intervalMs','maxRuns','runCount'])
    ||!scheduleId(value.id)||!string(value.title,100)||!value.title.trim()||!scheduleStates.some(state=>state===value.state)
    ||!count(value.revision,Number.MAX_SAFE_INTEGER,1)||!time(value.nextAt)||!time(value.expiresAt)
    ||!count(value.intervalMs,7*86_400_000)||!count(value.maxRuns,100,1)||!count(value.runCount,100))return invalid();
  return value as unknown as MobileScheduleItem;
}

function normalizeRuns(value:unknown,limit:number):MobileScheduleRun[]{
  if(!Array.isArray(value)||value.length>limit)return invalid();
  return value.map(run=>{
    if(!record(run)||!exact(run,['state','at','reason'])||!runStates.some(state=>state===run.state)||!time(run.at)||!string(run.reason,120))return invalid();
    return run as unknown as MobileScheduleRun;
  });
}

export function normalizeMobileScheduleResult(value:unknown):MobileWorkroomScheduleResult{
  if(!record(value))return invalid();
  const {operation}=value;
  if(operation==='list'){
    if(!exact(value,['operation','eligible','items','nextOffset','archivedRuns'])||typeof value.eligible!=='boolean'||!Array.isArray(value.items)
      ||value.items.length>MOBILE_WORKROOM_SCHEDULE_PAGE||!(value.nextOffset===null||count(value.nextOffset,32,1)))return invalid();
    return {operation,eligible:value.eligible,items:value.items.map(normalizeItem),nextOffset:value.nextOffset,
      ...(value.archivedRuns===undefined?{}:{archivedRuns:normalizeRuns(value.archivedRuns,MOBILE_WORKROOM_ARCHIVE_LIMIT)})};
  }
  if(operation==='detail'){
    if(!exact(value,['operation','item','prompt','runs'])||!string(value.prompt,4000))return invalid();
    return {operation,item:normalizeItem(value.item),prompt:value.prompt,runs:normalizeRuns(value.runs,3)};
  }
  if(operation==='create'||operation==='edit'){
    if(!exact(value,['operation','item']))return invalid();
    return {operation,item:normalizeItem(value.item)};
  }
  if(operation==='remove'){
    if(!exact(value,['operation','id'])||!scheduleId(value.id))return invalid();
    return {operation,id:value.id};
  }
  return invalid();
}
