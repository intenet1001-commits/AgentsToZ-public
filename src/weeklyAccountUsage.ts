import {CLI_ACCOUNT_MAX_PROFILES,cliAccountAgent,cliAccountLabel,type CliAccountAgent} from './cliAccountProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {weeklyUsageUnsupported} from './weeklyUsageRemote';

export const WEEKLY_ACCOUNTS_ACTION='usage.weekly.accounts' as const;
const states=['ready','no-weekly','waiting','checking','unsupported','unavailable'] as const;
export type WeeklyAccountState=typeof states[number];
export interface WeeklyAccountRow {
  provider:CliAccountAgent; label:string; macDefault:boolean; state:WeeklyAccountState;
  remaining:number|null; reset:number|null; at:number|null;
}

export function normalizeWeeklyAccounts(input:unknown):WeeklyAccountRow[]{
  const invalid=()=>{throw Error('계정별 주간 잔여 응답을 확인하지 못했습니다.');};
  if(!Array.isArray(input)||input.length>CLI_ACCOUNT_MAX_PROFILES+3)return invalid();
  return input.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==7||
      !['provider','label','macDefault','state','remaining','reset','at'].every(k=>Object.hasOwn(row,k))||
      !cliAccountAgent(row.provider)||!cliAccountLabel(row.label)||typeof row.macDefault!=='boolean'||!states.includes(row.state))return invalid();
    const checked=row.state==='ready'||row.state==='no-weekly';
    if(checked?!(Number.isSafeInteger(row.at)&&row.at>0&&row.at<=8.64e15):row.at!==null)return invalid();
    if(row.state==='ready'){
      if(!Number.isFinite(row.remaining)||row.remaining<0||row.remaining>100||
        !(row.reset===null||Number.isFinite(row.reset)&&row.reset>0))return invalid();
    }else if(row.remaining!==null||row.reset!==null)return invalid();
    return row;
  });
}

/** Probe once per connected host. Only the explicit old-protocol refusal selects the older summary. */
export async function readWeeklyAccounts(send:(r:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>,targetId:string,host:string,oldHosts:Set<string>){
  if(oldHosts.has(host))return null;
  let answer:MobileWorkspaceResult;
  try{answer=await send({operation:'workspace',targetId,requestId:commonMemoryUuid(),workspace:{action:WEEKLY_ACCOUNTS_ACTION}});}
  catch(error){if(!weeklyUsageUnsupported(error))throw error;oldHosts.add(host);return null;}
  if(answer.action!==WEEKLY_ACCOUNTS_ACTION)throw Error('계정별 주간 잔여 응답을 확인하지 못했습니다.');
  return normalizeWeeklyAccounts(answer.weeklyAccounts);
}

export function weeklyAccountFigure(row:WeeklyAccountRow,now:number){
  if(row.state==='ready'){
    if(row.reset!==null&&row.reset*1000<=now)return '초기화됨';
    return `${row.remaining}%${now-row.at!>15*60_000?' · 이전 값':''}`;
  }
  return {'waiting':row.provider==='agy'?'Antigravity를 쓰면 표시':'Claude를 쓰면 표시','checking':'확인 중','unavailable':'확인 안 됨',
    'unsupported':'계정별 조회 미지원','no-weekly':'주간 자료 없음'}[row.state];
}
