export interface HallReportSchedule {
  revision: string;
  timeZone: string;
  reportMinutes: number[];
  startsAt: number;
  lastAt: number | null;
  nextAt: number;
  previousLeadDispatched?: boolean;
}

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parseTime=(value:unknown)=>typeof value==='string'?Date.parse(value):NaN;

/** Distinguish an unconfigured community from a malformed or missing schedule response. */
export function parseHallReportSchedule(value:unknown):HallReportSchedule|null {
  if(value===null)return null;
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('전체방 업무보고 일정을 확인하지 못했습니다.');
  const row=value as Record<string,unknown>;
  const minutes=row.reportMinutes;
  const startsAt=parseTime(row.startsAt),lastAt=row.lastAt===null?null:parseTime(row.lastAt),nextAt=parseTime(row.nextAt);
  if(typeof row.revision!=='string'||!UUID.test(row.revision)
    ||typeof row.timeZone!=='string'||row.timeZone.length===0||row.timeZone.length>64
    ||!Array.isArray(minutes)||minutes.length<1||minutes.length>24
    ||minutes.some((minute,i)=>!Number.isInteger(minute)||minute<0||minute>1439||(i>0&&minutes[i-1]>=minute))
    ||(row.previousLeadDispatched!==undefined&&typeof row.previousLeadDispatched!=='boolean')
    ||!Number.isSafeInteger(startsAt)||!Number.isSafeInteger(nextAt)||nextAt<=startsAt
    ||(lastAt!==null&&(!Number.isSafeInteger(lastAt)||lastAt<=startsAt||lastAt>=nextAt)))
    throw Error('전체방 업무보고 일정을 확인하지 못했습니다.');
  return {revision:row.revision,timeZone:row.timeZone,reportMinutes:minutes,startsAt,lastAt,nextAt,
    ...(row.previousLeadDispatched===true?{previousLeadDispatched:true}:{})};
}
