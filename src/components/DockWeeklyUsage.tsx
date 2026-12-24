import React,{useCallback,useEffect,useRef,useState} from 'react';
import {RefreshCw} from 'lucide-react';
import {terminalLocalRequest} from '../aiTerminalClient';
import {accountAliases,cliAccountId,HOST_CLI_ACCOUNT_ID,normalizeCliAccountDefaults,normalizeCliAccountSummary,type CliAccountAgent,type CliAccountSummary} from '../cliAccountProtocol';
import {WEEKLY_USAGE_PATH,normalizeWeeklyUsageItems,weeklyUsageState,type WeeklyUsage} from '../weeklyUsage';
import {weeklyLimitResetLabel} from '../workroomWeeklyLimit';
import {usageWindowFromFile,type UsageWindow} from '../usageLimits';
import {normalizeWeeklyStopSettings,type WeeklyStopProvider,type WeeklyStopRule,type WeeklyStopSettings as StopSettings} from '../weeklyWorkStop';
import {WeeklyStopSettings} from './WeeklyStopSettings';
import {codexWeeklyUsageNoDataState,weeklyBucketNames,weeklyBucketReset,weeklyResetNote,weeklyUsageCheckedAgo,weeklyUsageFigure} from '../weeklyUsageDisplay';
import {WEEKLY_USAGE_PUSH_COPY,normalizeWeeklyUsagePushStatus,weeklyUsagePushNote,type WeeklyUsagePushStatus} from '../weeklyUsagePush';
import {WORKROOM_PUSH_CHOICES,WORKROOM_PUSH_CHOICE_LABELS,WORKROOM_PUSH_COPY,normalizeWorkroomPushSettings,workroomPushNote,type WorkroomPushChoice,type WorkroomPushSettings} from '../workroomPush';
const names={claude:'Claude',codex:'Codex',agy:'Antigravity',grok:'Grok Bot'};
const GROK_TITLE='Grok Bot 앱이 마지막으로 읽은 주간 사용량입니다(이 Mac에서 로그인한 Grok Bot 계정). Grok Bot이 사용량을 다시 읽을 때 갱신됩니다.';
const shortReset=(resetsAt:number)=>weeklyLimitResetLabel(resetsAt).replace(/ 초기화$/,'');
export function DockWeeklyUsageFigure({row,provider,itemsLoaded,now=Date.now()}:{row:WeeklyUsage|undefined;provider:WeeklyUsage['provider'];itemsLoaded:boolean;now?:number}){
 const state=row?weeklyUsageState(row,now):'unavailable',known=row&&['ready','stale'].includes(state);
 // A bucket past its reset is counted, never the figure: its window started over (src/weeklyUsageDisplay.ts).
 const figure=known?weeklyUsageFigure(row!.buckets,now):null,remaining=figure?.lowest?.remainingPercent??null,allReset=!!figure&&!figure.lowest&&figure.reset>0;
 const noDataState=row?codexWeeklyUsageNoDataState(row,now):null;
 return <span className={remaining!==null&&remaining<15?'az-weekly__low':''}>{remaining!==null?`${figure!.holding>1?'최소 ':''}${remaining}%`:allReset?'초기화됨':noDataState?'주간 자료 없음':row?.connected&&provider!=='codex'?(state==='waiting'?'활동 대기':'주간 자료 없음'):(itemsLoaded?'확인 안 됨':'확인 중…')}{noDataState&&<small> · {noDataState==='stale'?'이전 확인 · ':''}{weeklyUsageCheckedAgo(row!.checkedAt,now)} 확인</small>}{state==='stale'&&figure&&<small className="az-weekly__age">이전 값 · {weeklyUsageCheckedAgo(row!.checkedAt,now)}{weeklyResetNote(figure)}</small>}</span>;
}

type AccountChoices={items:CliAccountSummary[];mac:string;stale?:boolean};
type AccountReading={accountId:string;row:WeeklyUsage;monthly:UsageWindow|null};
type AgyAccounts={readings:Map<string,WeeklyUsage>|null|undefined;busy:string|null;connect:(id:string,enabled:boolean)=>void};
async function readAgyAccounts(){
 const result=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'agy-accounts'});
 const readings=new Map<string,WeeklyUsage>();
 if(!Array.isArray(result.items))throw Error('계정별 사용량을 확인하지 못했습니다.');
 for(const item of result.items){
  if(!cliAccountId(item?.accountId)||item?.usage?.provider!=='agy'||readings.has(item.accountId))continue;
  const row=normalizeWeeklyUsageItems([item.usage])[0];
  if(row)readings.set(item.accountId,row);
 }
 return readings;
}
/** Bind the result to the requested account and reject unrecognized/invalid values. */
function parseCodexAccountReading(value:unknown,accountId:string):AccountReading|null{
 const r=value as any;
 if(!r||typeof r!=='object'||Array.isArray(r)||r.accountId!==accountId||!['ready','no-weekly'].includes(r.state)
  ||!Array.isArray(r.buckets)||typeof r.checkedAt!=='string'||!Number.isFinite(Date.parse(r.checkedAt)))return null;
 if(r.state==='no-weekly'&&r.buckets.length!==0)return null;
 if(r.state==='ready'&&(r.buckets.length!==1||r.buckets[0]?.label!=='주간'||typeof r.buckets[0]?.remainingPercent!=='number'||!Number.isFinite(r.buckets[0].remainingPercent)||r.buckets[0].remainingPercent<0||r.buckets[0].remainingPercent>100||!(r.buckets[0].resetsAt===null||typeof r.buckets[0].resetsAt==='number'&&Number.isFinite(r.buckets[0].resetsAt)&&r.buckets[0].resetsAt>0)))return null;
 return {accountId,row:{provider:'codex',buckets:r.buckets,checkedAt:r.checkedAt,source:'live',connected:true,canConnect:false},
    monthly:usageWindowFromFile(r.monthly?{remainingPercent:r.monthly.remaining,resetsAt:r.monthly.reset}:null)};
}
type ClaudeReading={accountId:string;state:'ready'|'stale'|'waiting'|'unsupported';reason:string;row:WeeklyUsage|null;reportChecking?:boolean};
function parseClaudeAccountReading(value:unknown,accountId:string):ClaudeReading|null{
 const r=value as any;
 if(!r||typeof r!=='object'||Array.isArray(r)||r.provider!=='claude'||r.accountId!==accountId||!['ready','stale','waiting','unsupported'].includes(r.state)
  ||typeof r.reason!=='string'||r.reason.length>240||!Array.isArray(r.buckets))return null;
 if(r.state==='waiting'||r.state==='unsupported')return r.buckets.length===0&&r.checkedAt===null?{accountId,state:r.state,reason:r.reason,row:null,reportChecking:r.reportChecking===true}:null;
 if(typeof r.checkedAt!=='string'||!Number.isFinite(Date.parse(r.checkedAt))||r.buckets.length!==1)return null;
 const b=r.buckets[0];
 if(!b||b.label!=='주간'||typeof b.remainingPercent!=='number'||!Number.isFinite(b.remainingPercent)||b.remainingPercent<0||b.remainingPercent>100||!(b.resetsAt===null||typeof b.resetsAt==='number'&&Number.isFinite(b.resetsAt)&&b.resetsAt>0))return null;
 return {accountId,state:r.state,reason:r.reason,row:{provider:'claude',buckets:[{label:'주간',remainingPercent:b.remainingPercent,resetsAt:b.resetsAt}],checkedAt:r.checkedAt,source:r.source==='live'?'live':'statusline',connected:true,canConnect:false}};
}
// Read through the usage route, not the account route: the dock also runs in its own window (「아젠투지 호출」), which the
// app lets call only a few routes (src-tauri/src/voice_popout.rs). The account route is not one of them, so there every
// account line read 「계정 정보 확인 안 됨」 for ever (2026-11-24, the person's screenshot).
async function readAccountChoices(agent:CliAccountAgent):Promise<AccountChoices>{
 const r=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'account-choices',agent});
 if(!Array.isArray(r.accounts))throw Error('계정 목록을 확인하지 못했습니다.');
 const items=r.accounts.map(normalizeCliAccountSummary) as CliAccountSummary[],defaults=normalizeCliAccountDefaults(r.defaults,[]);
 if(items.some(i=>i.agent!==agent)||new Set(items.map(i=>i.id)).size!==items.length||!items.some(i=>i.id===HOST_CLI_ACCOUNT_ID))throw Error('계정 목록을 확인하지 못했습니다.');
 const mac=defaults.mac??HOST_CLI_ACCOUNT_ID;
 if(!items.some(i=>i.id===mac))throw Error('기본 계정을 확인하지 못했습니다.');
 const aliases=accountAliases(r.aliases,items);
 return {items:items.filter(item=>!aliases[item.id]),mac:aliases[mac]??mac};
}
// Codex refuses a third concurrent account read (cliAccountManager.readCodexUsage), so every account line waits its turn.
let codexAccountQueue:Promise<unknown>=Promise.resolve();
function queuedCodexRead<T>(task:()=>Promise<T>):Promise<T>{const next=codexAccountQueue.then(task,task);codexAccountQueue=next.catch(()=>{});return next;}
/** Every registered account at once (requested 2026-11-23): no picker that hides the others. */
function AccountUsage({provider,choices,pending,revision,claudeEnabled,agy}:{provider:CliAccountAgent;choices:AccountChoices|null;pending:boolean;revision:number;claudeEnabled:boolean;agy?:AgyAccounts}){
 const hasChoices=!!choices;
 const [claudeBatch,setClaudeBatch]=useState<{revision:number;items:unknown[]}|null>(null);
 const [loading,setLoading]=useState(false),epoch=useRef(0),claudeFlight=useRef<Promise<unknown>|null>(null);
 // Only the visible, mounted dock observes Claude; a pending request never spawns a second one.
 useEffect(()=>{if(provider!=='claude'||!hasChoices||!claudeEnabled)return;
  let stopped=false,waiting=false,timer:ReturnType<typeof setInterval>|undefined;
  const read=(followPending:boolean)=>{
   if(stopped||document.hidden)return;
   const pending=claudeFlight.current;
   if(pending){if(followPending&&!waiting){waiting=true;const resume=()=>{waiting=false;if(!stopped)read(false);};void pending.then(resume,resume);}return;}
   const sequence=++epoch.current;setLoading(true);setClaudeBatch(null);
   const task=terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'managed-accounts'});claudeFlight.current=task;
   void task.then(result=>{if(claudeFlight.current===task)claudeFlight.current=null;if(epoch.current!==sequence||stopped)return;
    setClaudeBatch({revision,items:Array.isArray(result.items)?result.items:[]});setLoading(false);
   },()=>{if(claudeFlight.current===task)claudeFlight.current=null;if(epoch.current===sequence&&!stopped){setClaudeBatch(null);setLoading(false);}});
  };
  const visibility=()=>{if(document.hidden){if(timer!==undefined)clearInterval(timer);timer=undefined;epoch.current++;setClaudeBatch(null);setLoading(false);}
   else {read(true);if(timer===undefined)timer=setInterval(()=>read(false),5000);}};
  document.addEventListener('visibilitychange',visibility);visibility();
  return()=>{stopped=true;epoch.current++;if(timer!==undefined)clearInterval(timer);document.removeEventListener('visibilitychange',visibility);};
 },[provider,hasChoices,revision,claudeEnabled]);
 if(!choices)return <div className="az-weekly__account"><strong>{names[provider]}</strong><small>{pending?'계정 확인 중…':'계정 정보 확인 안 됨'}</small></div>;
 return <div className="az-weekly__account-group" data-provider-accounts={provider}><strong>{names[provider]}</strong>
  {choices.stale&&<small>계정 목록 이전 확인</small>}
  {choices.items.map(item=><AccountLine key={item.id} provider={provider} item={item} macDefault={item.id===choices.mac} stale={!!choices.stale} revision={revision} claudeEnabled={claudeEnabled} claudeLoading={loading} claude={claudeEnabled&&claudeBatch?.revision===revision?parseClaudeAccountReading(claudeBatch.items.find(value=>(value as {accountId?:string}|null)?.accountId===item.id),item.id):null} agy={agy}/>)}
 </div>;
}
function AccountLine({provider,item,macDefault,stale,revision,claudeEnabled,claude,claudeLoading,agy}:{provider:CliAccountAgent;item:CliAccountSummary;macDefault:boolean;stale:boolean;revision:number;claudeEnabled:boolean;claude:ClaudeReading|null;claudeLoading:boolean;agy?:AgyAccounts}){
 const selected=item.id;
 const [reading,setReading]=useState<(AccountReading&{revision:number})|null>(null),[loading,setLoading]=useState(false),[failed,setFailed]=useState(false),epoch=useRef(0);
 useEffect(()=>{const sequence=++epoch.current;if(provider!=='codex'||!selected)return;
  setLoading(true);setFailed(false);
  void queuedCodexRead(()=>epoch.current===sequence?terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'codex-account',accountId:selected}):Promise.reject(Error('stale'))).then(result=>{
   if(epoch.current!==sequence)return;const next=parseCodexAccountReading(result,selected);if(next)setReading({...next,revision});else setFailed(true);
  }).catch(()=>{if(epoch.current===sequence)setFailed(true);}).finally(()=>{if(epoch.current===sequence)setLoading(false);});
  return()=>{epoch.current++;};
 },[provider,selected,revision]);
 const row=reading?.accountId===selected?reading.row:undefined,previousReading=!!row&&reading?.revision!==revision;
  const monthly=reading?.accountId===selected?reading.monthly:null;
  const resetLabel=(value:number|null)=>weeklyLimitResetLabel(value)||'초기화 시각 미제공';
 const selectedName=item.id===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인':item.label;
 return <div className="az-weekly__account" data-provider-account={provider} data-account={item.id}>
  <small className="az-weekly__account-name">{selectedName}{macDefault?(stale?' · 마지막 확인한 Mac 기본':' · Mac 기본'):''}{item.authState==='signed-out'?' · 로그아웃됨':''}</small>
  {provider==='codex'?<div className="az-weekly__account-usage" aria-live="polite">
   <small>주간 잔여 · </small>{loading&&!row?'확인 중…':row?<DockWeeklyUsageFigure row={row} provider="codex" itemsLoaded/>:'확인 안 됨'}
    {row?.buckets[0]&&<small> · {resetLabel(row.buckets[0].resetsAt)}</small>}
    {monthly&&<small> · 30일 잔여 {monthly.reset!==null&&monthly.reset*1000<=Date.now()?'초기화됨':`${monthly.remaining}% · ${resetLabel(monthly.reset)}`}</small>}
    {row&&<small> · CLI 직접 조회 · {weeklyUsageCheckedAgo(row.checkedAt,Date.now())} 확인</small>}
   {row&&(failed?<small> · 조회 실패 · 이전 확인</small>:(loading||previousReading)?<small> · 이전 확인{loading?' · 갱신 중':''}</small>:null)}
  </div>:provider==='claude'?<div className="az-weekly__account-usage" aria-live="polite">
   {!claudeEnabled?'상태줄 연결 변경 중…':claudeLoading||claude?.reportChecking?'계정별 사용량 확인 중…':claude?.row?<>
    <small>{selected===HOST_CLI_ACCOUNT_ID?'이 Mac 원래 로그인으로':'이 계정으로'} 실행한 Claude에서 본 주간 잔여 · </small><DockWeeklyUsageFigure row={claude.row} provider="claude" itemsLoaded/>
    <small> · {resetLabel(claude.row.buckets[0]?.resetsAt??null)} · {claude.row.source==='live'?'CLI /usage 직접 조회':'상태줄 관측'}</small>
     <small> · <time dateTime={claude.row.checkedAt??undefined} title={claude.row.checkedAt?new Date(claude.row.checkedAt).toLocaleString():undefined}>{weeklyUsageCheckedAgo(claude.row.checkedAt,Date.now())}</time> 관측{claude.state==='stale'?' · 이전 관측':''}</small>
   </>:claude?.state==='waiting'?<small>계정 사용량 확인 대기{claude.reason?` · ${claude.reason}`:''}</small>:claude?.state==='unsupported'?<small>계정별 사용량 미지원{claude.reason?` · ${claude.reason}`:''}</small>:<small>계정별 사용량 확인 안 됨</small>}
   <small className="az-weekly__account-identity-note">워크룸·터미널 어디서 쓰든 그 계정 설정으로 실행한 Claude 기준 · 실행 중 로그인을 바꾸면 다를 수 있음</small>
  </div>:<AgyAccountFigure id={selected} accounts={agy}/>}
 </div>;
}

function AgyAccountFigure({id,accounts}:{id:string;accounts?:AgyAccounts}){
 const row=accounts?.readings?.get(id),saving=accounts?.busy===id;
 if(saving)return <small role="status">사용량 연결 확인 중…</small>;
 if(!row)return <small>{accounts?.readings===undefined?'계정별 사용량 확인 중…':'계정별 사용량 확인 안 됨'}</small>;
 return <div className="az-weekly__account-usage" aria-live="polite" title={row.buckets.map(b=>`${b.label}: ${b.remainingPercent}% 남음 · ${weeklyLimitResetLabel(b.resetsAt)||'초기화 시각 미제공'}`).join('\n')||undefined}>
  {row.buckets.length?<><small>이 계정에서 본 주간 잔여 · </small><DockWeeklyUsageFigure row={row} provider="agy" itemsLoaded/></>:
    <small>{row.connected?'이 계정으로 Antigravity를 쓰면 표시됩니다.':row.canConnect?'사용량 연결 후 확인할 수 있습니다.':'계정별 사용량 미지원'}</small>}
  {id!==HOST_CLI_ACCOUNT_ID&&(row.canConnect||row.connected)&&<button type="button" disabled={!!accounts?.busy}
    onClick={()=>accounts?.connect(id,!row.connected)}>{row.connected?'연결 해제':'사용량 연결'}</button>}
 </div>;
}

export function DockWeeklyUsage(){
 const [items,setItems]=useState<WeeklyUsage[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);const flight=useRef(false),alive=useRef(true);
 const [accounts,setAccounts]=useState<Partial<Record<CliAccountAgent,AccountChoices>>>({}),[accountRevision,setAccountRevision]=useState(0),[claudeBlocked,setClaudeBlocked]=useState(false);
 const [agyReadings,setAgyReadings]=useState<Map<string,WeeklyUsage>|null>(),[agyBusy,setAgyBusy]=useState<string|null>(null);
 // Until the first answer the lines say 「계정 확인 중…」; 「계정 정보 확인 안 됨」 is only for a read that failed.
 const [accountsAnswered,setAccountsAnswered]=useState(false);
 const statusEpoch=useRef(0),reloadAfterFlight=useRef(false);
 const [stopSettings,setStopSettings]=useState<StopSettings|null>(null),[interruptions,setInterruptions]=useState<Array<{sessionId:string;agent:string;state:string}>>([]);
 const stopRevision=useRef(0),stopMutating=useRef(false);
 // 「휴대폰 알림」: null while unknown or on a Mac app that does not offer it (then no switch is shown at all).
 const [push,setPush]=useState<WeeklyUsagePushStatus|null>(null),[pushBusy,setPushBusy]=useState(false),pushRevision=useRef(0);
 // 「워크룸 알림」 beside it: the same shape, its own switch (src/workroomPushHost.ts). Hidden where the Mac app does not offer it.
 const [workroomPush,setWorkroomPush]=useState<WorkroomPushSettings|null>(null),[workroomPushBusy,setWorkroomPushBusy]=useState(false),workroomPushRevision=useRef(0);
 const load=useCallback(async()=>{if(flight.current){reloadAfterFlight.current=true;return;}flight.current=true;const statusGeneration=statusEpoch.current,stopGeneration=stopRevision.current;
  // Invalidate displayed Claude observations and in-flight answers before any unrelated network read.
  setAccountRevision(v=>v+1);
  try{const r=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'status'});if(alive.current&&statusEpoch.current===statusGeneration){setItems(normalizeWeeklyUsageItems(r.items));if(stopGeneration===stopRevision.current){if(r.stopSettings)setStopSettings(normalizeWeeklyStopSettings(r.stopSettings));setInterruptions(Array.isArray(r.interruptions)?r.interruptions:[]);}setClaudeBlocked(false);setError('');}}
  catch{if(alive.current)setError('사용량을 확인하지 못했습니다.');}
  // A read that crossed a switch is older than the switch's own answer; a failed read keeps what is shown.
  const revision=pushRevision.current;
  try{const r=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'alerts'});if(alive.current&&revision===pushRevision.current)setPush(normalizeWeeklyUsagePushStatus(r));}
  catch{/* An older Mac app refuses the operation: the switch stays hidden. */}
  const workroomRevision=workroomPushRevision.current;
  try{const r=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'workroom-alerts'});if(alive.current&&workroomRevision===workroomPushRevision.current)setWorkroomPush(normalizeWorkroomPushSettings(r));}
  catch{/* Windows, or an older Mac app: no switch. */}
  const agents:CliAccountAgent[]=['claude','codex','agy'];
  const [results,agy]=await Promise.all([Promise.allSettled(agents.map(readAccountChoices)),readAgyAccounts().catch(()=>null)]);
  if(alive.current&&statusEpoch.current===statusGeneration)setAgyReadings(agy);
  if(alive.current){setAccountsAnswered(true);setAccounts(previous=>{const next={...previous};results.forEach((r,i)=>{const agent=agents[i];if(!agent)return;if(r.status==='fulfilled')next[agent]=r.value;else if(previous[agent])next[agent]={...previous[agent]!,stale:true};});return next;});}flight.current=false;if(reloadAfterFlight.current){reloadAfterFlight.current=false;if(alive.current&&!document.hidden)void load();}
 },[]);
 useEffect(()=>{alive.current=true;const read=()=>{if(!document.hidden)void load();};read();const timer=setInterval(read,60_000);document.addEventListener('visibilitychange',read);return()=>{alive.current=false;clearInterval(timer);document.removeEventListener('visibilitychange',read);};},[load]);
 const switchPush=async(enabled:boolean)=>{if(pushBusy)return;setPushBusy(true);pushRevision.current++;
  try{const r=normalizeWeeklyUsagePushStatus(await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'alerts',enabled}));if(!r)throw Error(WEEKLY_USAGE_PUSH_COPY.failed);if(alive.current){setPush(r);setError('');}}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:WEEKLY_USAGE_PUSH_COPY.failed);}finally{if(alive.current)setPushBusy(false);}
 };
 const switchWorkroomPush=async(enabled:boolean)=>{if(workroomPushBusy)return;setWorkroomPushBusy(true);workroomPushRevision.current++;
  try{const r=normalizeWorkroomPushSettings(await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'workroom-alerts',enabled}));if(!r)throw Error(WORKROOM_PUSH_COPY.failed);if(alive.current){setWorkroomPush(r);setError('');}}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:WORKROOM_PUSH_COPY.failed);}finally{if(alive.current)setWorkroomPushBusy(false);}
 };
 // Which notices (wr-paseo-gap): shown only when the Mac app answers with `kinds`; the last chosen one cannot be unchecked.
 const chooseWorkroomPush=async(choice:WorkroomPushChoice,on:boolean)=>{if(workroomPushBusy||!workroomPush?.kinds)return;
  const kinds=WORKROOM_PUSH_CHOICES.filter(item=>item===choice?on:workroomPush.kinds!.includes(item));if(kinds.length===0)return;
  setWorkroomPushBusy(true);workroomPushRevision.current++;
  try{const r=normalizeWorkroomPushSettings(await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'workroom-alerts',kinds}));if(!r)throw Error(WORKROOM_PUSH_COPY.failed);if(alive.current){setWorkroomPush(r);setError('');}}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:WORKROOM_PUSH_COPY.failed);}finally{if(alive.current)setWorkroomPushBusy(false);}
 };
 const connect=async(row:WeeklyUsage,operation:'connect'|'disconnect')=>{if(busy)return;setBusy(true);
  if(row.provider==='claude'&&operation==='disconnect'){statusEpoch.current++;setClaudeBlocked(true);}
  if(row.provider==='agy'){statusEpoch.current++;setAgyReadings(null);}
  try{await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation,provider:row.provider});}
  catch(e){setError(e instanceof Error?e.message:'사용량을 연결하지 못했습니다.');}
  finally{await load();if(alive.current)setBusy(false);}
 };
 const connectAgy=async(id:string,enabled:boolean)=>{
  if(agyBusy||busy)return;
  setAgyBusy(id);statusEpoch.current++;
  try{await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'agy-account-connection',accountId:id,enabled});setError('');}
  catch(e){setError(e instanceof Error?e.message:'사용량을 연결하지 못했습니다.');}
  finally{setAgyReadings(previous=>previous?new Map([...previous].filter(([accountId])=>accountId!==id)):null);await load();if(alive.current)setAgyBusy(null);}
 };
 const saveStop=async(provider:WeeklyStopProvider,rule:WeeklyStopRule|null,expectedRevision:string)=>{
  if(stopMutating.current)throw Error('설정을 저장 중입니다. 잠시 후 다시 시도하세요.');
  stopMutating.current=true;stopRevision.current++;setBusy(true);
  try{const r=await terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'set-stop',provider,rule,expectedRevision});stopRevision.current++;if(alive.current){setStopSettings(normalizeWeeklyStopSettings(r.stopSettings));setInterruptions(Array.isArray(r.interruptions)?r.interruptions:[]);setError('');}}
  finally{stopMutating.current=false;if(alive.current)setBusy(false);}
 };
 // Grok Bot shows only on a Mac that has it (src/grokBotWeeklyUsage.ts); the other three always have a column.
 const providers=(['claude','codex','agy','grok'] as const).filter(p=>p!=='grok'||items.some(i=>i.provider==='grok'));
 return <section className="az-weekly" aria-label="에이전트별 주간 잔여 사용량" data-testid="dock-weekly-usage">
  <div className="az-weekly__head"><span>주간 잔여 <small title={'Codex는 앱이 직접 읽습니다. Claude는 상태줄 관측 또는 CLI /usage 직접 조회입니다. Antigravity는 상태줄 관측입니다.'+(providers.includes('grok')?' Grok Bot은 그 앱이 마지막으로 읽은 값입니다.':'')}>{providers.includes('grok')?'최근 CLI·앱 기준':'최근 CLI 기준'}</small></span><button type="button" className="az-sessions__icon" aria-label="주간 사용량 새로고침" onClick={()=>void load()} disabled={busy}><RefreshCw size={11}/></button></div>
  <div className="az-weekly__grid" data-columns={providers.length}>{providers.map(provider=>{
   const row=items.find(i=>i.provider===provider),state=row?weeklyUsageState(row):'unavailable',displayState=row&&codexWeeklyUsageNoDataState(row)==='stale'?'stale':state;
   const now=Date.now(),bucketNames=row?weeklyBucketNames(row.buckets,shortReset):[];
   const detail=row?.buckets.map((b,i)=>`${bucketNames[i]}: ${weeklyBucketReset(b,now)?(provider==='grok'?'초기화됨 · Grok Bot이 다시 읽을 때 갱신':'초기화됨 · 다음 CLI 사용 때 갱신'):`${b.remainingPercent}% 남음 · ${weeklyLimitResetLabel(b.resetsAt)||'초기화 시각 미제공'}`}`).join('\n')??'';
   return <div className="az-weekly__item" data-provider={provider} data-state={displayState} key={provider} title={[detail,row?.checkedAt?`확인: ${new Date(row.checkedAt).toLocaleString()}`:'',provider==='grok'?GROK_TITLE:provider==='claude'?'상태줄 관측 또는 CLI /usage 직접 조회. 기존 상태줄 출력은 유지합니다.':provider!=='codex'?'CLI 상태줄에서 사용량만 읽습니다. 기존 상태줄 출력은 유지합니다. 연결 후 다음 CLI 활동부터 갱신됩니다.':'위 값은 최근 CLI 기준이며 계정은 확인되지 않았습니다. 등록한 Codex 계정의 사용량은 아래에 따로 표시하며 실행 계정은 바뀌지 않습니다.'].filter(Boolean).join('\n')}>
    <strong>{names[provider]}</strong>{provider!=='grok'&&row&&<small>최근 CLI · 계정 미확인</small>}
    <DockWeeklyUsageFigure row={row} provider={provider} itemsLoaded={items.length>0} now={now}/>
    {provider!=='grok'&&stopSettings?.rules[provider]&&<small>{state!=='ready'?'사용량 확인 필요 · 새 요청 보류':row&&100-Math.min(...row.buckets.map(b=>b.remainingPercent))>=stopSettings.rules[provider]!.usedPercent?'중단 기준 도달 · 새 요청 차단':`사용 ${stopSettings.rules[provider]!.usedPercent}%부터 중단`}</small>}
    {provider==='grok'&&<small>Grok Bot 앱 기준</small>}
    {(provider==='claude'||provider==='agy')&&row&&(row.connected?<button type="button" disabled={busy} onClick={()=>void connect(row,'disconnect')}>연결 해제</button>:row.canConnect?<button type="button" disabled={busy} onClick={()=>void connect(row,'connect')}>사용량 연결</button>:<small>연결 미지원</small>)}
   </div>;
  })}</div>
  <div className="az-weekly__accounts"><div className="az-weekly__accounts-head">계정별 주간 잔여 <small>등록한 계정을 모두 보여 줍니다 · 실행 계정은 바뀌지 않습니다</small></div>
   {(['claude','codex','agy'] as const).map(provider=><AccountUsage key={provider} provider={provider} choices={accounts[provider]??null} pending={!accountsAnswered} revision={accountRevision} claudeEnabled={!claudeBlocked} agy={provider==='agy'?{readings:agyReadings,busy:agyBusy,connect:(id,enabled)=>void connectAgy(id,enabled)}:undefined}/>)}
  </div>
  {push&&<div className="az-weekly__push" data-testid="dock-weekly-push" data-enabled={push.enabled?'true':'false'}>
   <label title={`${WEEKLY_USAGE_PUSH_COPY.explain}\n${WEEKLY_USAGE_PUSH_COPY.requirement}`}>
    <input type="checkbox" checked={push.enabled} disabled={pushBusy} aria-describedby="az-weekly-push-shared" data-testid="dock-weekly-push-toggle"
     onChange={event=>void switchPush(event.currentTarget.checked)}/>
    <span>{WEEKLY_USAGE_PUSH_COPY.label} <small>{WEEKLY_USAGE_PUSH_COPY.short}</small></span>
   </label>
   {push.enabled&&<small data-testid="dock-weekly-push-note">{weeklyUsagePushNote(push)}</small>}
   <small id="az-weekly-push-shared">{WEEKLY_USAGE_PUSH_COPY.shared}</small>
  </div>}
  {workroomPush&&<div className="az-weekly__push" data-testid="dock-workroom-push" data-enabled={workroomPush.enabled?'true':'false'}>
   <label title={`${WORKROOM_PUSH_COPY.explain}\n${WORKROOM_PUSH_COPY.requirement}`}>
    <input type="checkbox" checked={workroomPush.enabled} disabled={workroomPushBusy} aria-describedby="az-workroom-push-requirement" data-testid="dock-workroom-push-toggle"
     onChange={event=>void switchWorkroomPush(event.currentTarget.checked)}/>
    <span>{WORKROOM_PUSH_COPY.label} <small>{WORKROOM_PUSH_COPY.short}</small></span>
   </label>
   {workroomPush.enabled&&<small data-testid="dock-workroom-push-note">{workroomPushNote(workroomPush)}</small>}
   {workroomPush.enabled&&workroomPush.kinds&&<fieldset className="az-weekly__push-kinds" data-testid="dock-workroom-push-kinds" disabled={workroomPushBusy}>
    <legend>알릴 때</legend>
    {WORKROOM_PUSH_CHOICES.map(choice=>{const on=workroomPush.kinds!.includes(choice),last=on&&workroomPush.kinds!.length===1;
     return <label key={choice} title={last?'하나는 남겨야 합니다. 모두 끄려면 위 스위치를 끄세요.':undefined}>
      <input type="checkbox" checked={on} disabled={last} data-testid={`dock-workroom-push-kind-${choice}`} onChange={event=>void chooseWorkroomPush(choice,event.currentTarget.checked)}/>
      <span>{WORKROOM_PUSH_CHOICE_LABELS[choice]}</span></label>;})}
   </fieldset>}
   <small id="az-workroom-push-requirement">{WORKROOM_PUSH_COPY.requirement}</small>
  </div>}
  {stopSettings&&<WeeklyStopSettings settings={stopSettings} busy={busy} save={saveStop}/>}
  {interruptions.length>0&&<small role="status">워크룸 중단 요청 {interruptions.filter(r=>r.state==='requested').length}건{interruptions.some(r=>r.state==='failed')?' · 전달 실패 있음':''} · 실제 작업 상태는 워크룸에서 확인하세요.</small>}
  {error&&<small role="status" className="az-sessions__error">{error}</small>}
 </section>;
}
