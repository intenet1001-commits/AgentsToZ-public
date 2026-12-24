import {createHash} from 'node:crypto';
import {OPS_SENT_PASSING_NOT_SENT} from './opsSentFinisher';
import {opsSentSettled,type OpsSentFanout} from './opsSentLedgerModel';
import {OPS_FANOUT_HEADER} from './opsRequestFanout';
import {seniorPostWords} from './communitySeniorLease';
import type {HallAutomationRun} from './automationList';
import type {HallReportSchedule} from './hallReportSchedule';

/**
 * 전체방 정기 업무보고 (2026-11-29, 사람 요구: 「매일 아침 6시부터 6시간 간격으로 … 추진한 일, 결정할 일(진행할 방향 포함), 진행할 일」).
 *
 * At 06·12·18·24시 (this Mac's local time) the 선임 Mac asks every OPS — the others through the ordinary read-only fan-out,
 * itself through its own OPS — for the last six hours and next milestones. The fan-out lands in 전체방 as one card with a line per
 * device, so the report is in the room without a new room-message path, and a room message still never wakes an AI.
 *
 * Identity: every ID comes from the slot alone (`hallReportId`). A restart or retry by the same lead device uses the same
 * receiver-side task. Another lead has its own sender identity and ledger. A slot more than `HALL_REPORT_GRACE_MS` old is
 * skipped, not caught up: a report of six hours ago
 * arriving now would only be noise.
 */
export const HALL_REPORT_HOURS=[0,6,12,18] as const;
export const HALL_REPORT_GRACE_MS=90*60_000;
export const HALL_REPORT_RETRY_MS=5*60_000;
export const HALL_REPORT_FILE='hall-report.v1.json';

const pad=(n:number)=>String(n).padStart(2,'0');
const SIX_HOURS_MS=6*60*60_000;
type HallReportSlot={key:string;at:number;from:number;hour:number|null};

/** Configured instants use the timestamp chosen by the community database. Use the old key for default slots. */
export function configuredHallReportSlot(schedule:HallReportSchedule):HallReportSlot|null{
  const at=schedule.lastAt;
  return at===null?null:{key:`utc-${at}`,at,from:at-SIX_HOURS_MS,hour:null};
}
/** The newest report time at or before `now`, in local time: its key (YYYYMMDD-HH) and the six hours it covers. */
export function hallReportSlot(now:Date):HallReportSlot{
  const at=new Date(now.getFullYear(),now.getMonth(),now.getDate(),Math.floor(now.getHours()/6)*6,0,0,0);
  return {key:`${at.getFullYear()}${pad(at.getMonth()+1)}${pad(at.getDate())}-${pad(at.getHours())}`,at:at.getTime(),
    from:new Date(at.getTime()).setHours(at.getHours()-6),hour:at.getHours()};
}
/** The slot to report now, or null: not yet reported (`last`) and not older than the grace. */
export function hallReportDue(now:Date,last:string|null,slot:HallReportSlot|null=hallReportSlot(now)):HallReportSlot|null{
  return slot&&slot.key!==last&&slot.at<=now.getTime()&&now.getTime()-slot.at<=HALL_REPORT_GRACE_MS?slot:null;
}
/** UUID version 8 from sha256 of the slot and a role, accepted by `opsRequestId`. Same slot → same ID on every Mac. */
export function hallReportId(slotKey:string,role:'fanout'|'self'):string{
  const hash=createHash('sha256').update(`agentstoz.hall-report/v1\0${slotKey}\0${role}`).digest();
  hash[6]=(hash[6]!&0x0f)|0x80;hash[8]=(hash[8]!&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}
const clock=(ms:number)=>{const d=new Date(ms);return `${d.getMonth()+1}/${d.getDate()} ${pad(d.getHours())}:00`;};
const LEGACY_LINES=[
  '장기기억과 각 프로젝트의 git 기록에서 확인한 것만 쓰고, 확인하지 못한 것은 확인하지 못했다고 적어 주세요. 아무것도 고치지 말고 읽기만 하세요.',
  '세 부분으로 나눠 각 3줄 이내로 답해 주세요.',
  '1. 추진한 일: 이 시간 동안 끝냈거나 진행한 일.',
  '2. 결정할 일: 사람이 정해야 하는 것과 그때 진행할 방향(추천과 이유 한 줄).',
  '3. 진행할 일: 다음 6시간에 할 일.',
  '한 일이 없으면 「이 시간에는 한 일이 없습니다」라고만 답해 주세요.',
].join('\n');
const REPORT_LINES=[
  '작업 세션, 실행 영수증, 장기기억과 git 기록을 읽기 전용으로 확인하고 근거와 추정을 구분해 주세요.',
  '1. 업무 상태: 정상·지연·확인 필요 중 요약하고, 지난 구간의 완료·진행 결과를 근거와 함께 적어 주세요.',
  '2. 미완료·결정할 일: 남은 작업, 막힌 이유, 필요한 승인이나 결정과 추천 방향을 적어 주세요.',
  '3. 다음 6시간에 진행할 일: 우선순위, 확인할 결과, 담당과 예상 완료 시점을 적어 주세요.',
  '4. 이후 계획·예상 종료: 후속 작업, 최종 완료 예상 시각이나 범위, 그 예상의 전제나 다음 확인 시점을 적어 주세요.',
  '각 항목은 3줄 이내로 써 주세요. 새로 끝난 일이 없어도 미완료와 다음 계획은 확인하고, 근거가 없으면 미확인 또는 미정이라고 적어 주세요.',
].join('\n');

function hallReportOpening(slot:Pick<HallReportSlot,'at'|'from'|'hour'>):string{
  if(slot.hour===null){
    const utc=(time:number)=>new Date(time).toISOString();
    return `전체방 정기 업무보고(지정 시각) — ${utc(slot.from)}부터 ${utc(slot.at)}까지 이 기기에서 한 일을 짧게 보고해 주세요.`;
  }
  const label=slot.hour===0?'24시':`${slot.hour}시`;
  return `전체방 정기 업무보고(${label}) — ${clock(slot.from)}부터 ${clock(slot.at)}까지 이 기기에서 한 일을 짧게 보고해 주세요.`;
}
/** Preserve the original question for the same slot after a restart or an upgrade. */
export function hallReportQuestion(slot:Pick<HallReportSlot,'at'|'from'|'hour'>,original?:string):string{
  const opening=hallReportOpening(slot);
  return original===`${opening}\n${LEGACY_LINES}`?original:`${opening}\n${REPORT_LINES}`;
}
const HALL_FIRST_LINE=/^전체방 정기 업무보고\((?:24|6|12|18)시\) — (\d{1,2})\/(\d{1,2}) (\d{2}):00부터 (\d{1,2})\/(\d{1,2}) (\d{2}):00까지 이 기기에서 한 일을 짧게 보고해 주세요\.$/;
const UTC_HALL_FIRST_LINE=/^전체방 정기 업무보고\(지정 시각\) — (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z)부터 (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z)까지 이 기기에서 한 일을 짧게 보고해 주세요\.$/;
const HALL_BODIES=new Set([LEGACY_LINES,REPORT_LINES]);
/**
 * When the report a received task asks for ends, if its text is exactly a scheduled 전체방 정기 업무보고 — as the fan-out sent it
 * (`OPS_FANOUT_HEADER` + question) or as the lead's own copy (the 선임 header + question). Null for anything else, including a
 * person's message that quotes the first line. The question carries month/day only, so the year is the one that puts the
 * end nearest `near` (the task's own admission time) — a report never arrives months away from its slot.
 */
export function hallReportPeriodEnd(text:string,near:number):number|null{
  const words=seniorPostWords(text);
  const body=text.startsWith(OPS_FANOUT_HEADER)?text.slice(OPS_FANOUT_HEADER.length):words!==text?words:null;
  if(body===null)return null;
  const newline=body.indexOf('\n');if(newline<0||!HALL_BODIES.has(body.slice(newline+1)))return null;
  const opening=body.slice(0,newline);
  const utc=UTC_HALL_FIRST_LINE.exec(opening);
  if(utc){
    const at=Date.parse(utc[2]!),from=Date.parse(utc[1]!);
    return at-from===SIX_HOURS_MS&&hallReportOpening({at,from,hour:null})===opening?at:null;
  }
  const m=HALL_FIRST_LINE.exec(opening);if(!m)return null;
  const month=Number(m[4]),day=Number(m[5]),hour=Number(m[6]);
  if(month<1||month>12||day<1||day>31||hour>23)return null;
  const year=new Date(near).getFullYear();
  const candidates=[year-1,year,year+1].map(y=>new Date(y,month-1,day,hour,0,0,0)).filter(d=>d.getMonth()===month-1&&d.getDate()===day);
  if(!candidates.length)return null;
  return candidates.reduce((best,d)=>Math.abs(d.getTime()-near)<Math.abs(best.getTime()-near)?d:best).getTime();
}

/** Read the dispatched slot and whether the lead's own OPS has yet to admit its copy. */
export function hallReportProgress(raw:string|null):{last:string;selfPending:boolean}|null{
  try{
    const value=JSON.parse(raw??'') as {version?:unknown;last?:unknown;selfPending?:unknown};
    if(value?.version===1&&typeof value.last==='string'&&/^(?:\d{8}-\d{2}|utc-\d{12,15})$/.test(value.last))
      return {last:value.last,selfPending:value.selfPending===true};
  }catch{/* An unreadable marker is treated as absent. */}
  return null;
}
export const hallReportLast=(raw:string|null)=>hallReportProgress(raw)?.last??null;
export const hallReportState=(last:string,selfPending=false)=>JSON.stringify({version:1,last,...(selfPending?{selfPending}: {})})+'\n';

/** This counts remote OPS replies only. The lead Mac's own answer lives separately in 「이 Mac」. */
export function hallAutomationRun(report:OpsSentFanout):HallAutomationRun{
  const replied=report.devices.filter(d=>d.receipt?.state==='completed'&&!!d.receipt.result?.trim()).length;
  return {id:report.fanoutId,at:report.createdAt,updatedAt:report.updatedAt,replied,
    total:report.devices.length+report.skipped.length,settled:opsSentSettled(report)};
}

interface ScheduledHallFollowUp {
  now?:()=>number;
  readReport(fanoutId:string,now:number):Promise<OpsSentFanout|null>;
  readResults(report:OpsSentFanout):void;
  retry(report:{fanoutId:string;question:string;endpointIds:string[]},active:()=>boolean):Promise<unknown>;
}

export function hallReportRetryEndpoints(report:OpsSentFanout):string[]{
  return report.devices.filter(row=>!row.receipt&&row.error?.outcome==='not-sent'&&OPS_SENT_PASSING_NOT_SENT.has(row.error.code))
    .map(row=>row.endpointId);
}

/** Follow the current scheduled report after dispatch. A retry addresses only transient, definitely unsent calls. */
export function createScheduledHallFollower(deps:ScheduledHallFollowUp){
  let currentKey:string|undefined,retryAt=0;
  const clock=deps.now??Date.now;
  return async(slot:ReturnType<typeof hallReportSlot>,active:()=>boolean)=>{
    if(!active())return;
    const fanoutId=hallReportId(slot.key,'fanout'),report=await deps.readReport(fanoutId,clock());
    if(!active()||!report?.asked||report.fanoutId!==fanoutId||report.question!==hallReportQuestion(slot,report.question))return;
    deps.readResults(report);
    const mayRetry=()=>active()&&clock()-slot.at<=HALL_REPORT_GRACE_MS;
    if(!mayRetry())return;
    const now=clock();
    if(currentKey!==slot.key){
      currentKey=slot.key;
      retryAt=Math.max(slot.at,report.updatedAt)+HALL_REPORT_RETRY_MS;
    }
    if(now<retryAt)return;
    const endpointIds=hallReportRetryEndpoints(report);
    if(!endpointIds.length)return;
    retryAt=now+HALL_REPORT_RETRY_MS;
    await deps.retry({fanoutId,question:report.question,endpointIds},mayRetry);
  };
}
