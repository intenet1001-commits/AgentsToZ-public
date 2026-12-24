import {pickWeeklyLimit} from './workroomWeeklyLimit';
import {normalizeWorkroomPushChoices, normalizeWorkroomPushQuiet, type WorkroomPushChoice, type WorkroomPushQuiet} from './workroomPush';
import {DEVICE_BANNER_EVENTS, type DeviceBannerEvent} from './deviceNotifyBanner';
import {normalizeDeviceNotifySettings, type DeviceNotifySettings} from './deviceNotify';
import {normalizeWeeklyStopRule, weeklyStopRevision, type WeeklyStopRule} from './weeklyWorkStop';
export const WEEKLY_USAGE_PATH='/api/agent-runtime/weekly-usage';
/** `grok`: Grok Bot's own reading (src/grokBotWeeklyUsage.ts) — on this Mac's dock only; the phone keeps claude/codex/agy. */
export type WeeklyProvider='claude'|'codex'|'agy'|'grok';
export interface WeeklyBucket {label:string;remainingPercent:number;resetsAt:number|null}
export interface WeeklyUsage {provider:WeeklyProvider;buckets:WeeklyBucket[];checkedAt:string|null;source:'live'|'statusline'|'app'|'unavailable';connected:boolean;canConnect:boolean}
/** `alerts`: this Mac's 「휴대폰 알림」 switch (src/weeklyUsagePushHost.ts) — read it, or turn it on or off. */
export type WeeklyUsageRequest={operation:'status'}|{operation:'connect'|'disconnect';provider:'claude'|'agy'}|{operation:'alerts';enabled?:boolean}
  /** `workroom-alerts`: this Mac's 「워크룸 알림」 switch (src/workroomPushHost.ts), off by default; local only. */
  |{operation:'workroom-alerts';enabled?:boolean}
  /** `kinds`: which Workroom notices this Mac sends (src/workroomPush.ts `WorkroomPushChoice`). */
  |{operation:'workroom-alerts';kinds:WorkroomPushChoice[]}
  /** `quiet`: this Mac's push quiet hours (minutes of its day), or null for none (r8-wr-notify). */
  |{operation:'workroom-alerts';quiet:WorkroomPushQuiet|null}
  /** `device-banner`: whether this Mac can show its own banner, or show one fixed-wording notice (src/deviceNotifyBannerHost.ts). Local only. */
  |{operation:'device-banner';event?:DeviceBannerEvent;label?:string;exact?:boolean}
  /** `device-notify`: the Mac page hands this device's choice in effect to the app's host (src/deviceNotifyMacHost.ts). Local only. */
  |{operation:'device-notify';settings:DeviceNotifySettings}
  /** `device-notices`: the app's long-poll for the host's questions to show (src-tauri/src/mac_notify.rs). Local only. */
  |{operation:'device-notices';boot?:string;after?:number;waitMs?:number}
  |{operation:'set-stop';provider:Exclude<WeeklyProvider,'grok'>;rule:WeeklyStopRule|null;expectedRevision:string};
export function normalizeWeeklyUsageRequest(v:unknown):WeeklyUsageRequest {
  if(!v||typeof v!=='object'||Array.isArray(v))throw Error('사용량 요청 형식이 올바르지 않습니다.');
  const r=v as Record<string,unknown>;
  if(r.operation==='status'&&Object.keys(r).length===1)return {operation:'status'};
  if(r.operation==='set-stop'&&['claude','codex','agy'].includes(r.provider as string)
    &&Object.keys(r).length===4&&Object.hasOwn(r,'rule')&&weeklyStopRevision(r.expectedRevision))
    return {operation:'set-stop',provider:r.provider as Exclude<WeeklyProvider,'grok'>,rule:normalizeWeeklyStopRule(r.rule),expectedRevision:r.expectedRevision};
  if(['connect','disconnect'].includes(r.operation as string)&&['claude','agy'].includes(r.provider as string)&&Object.keys(r).length===2)return r as WeeklyUsageRequest;
  if(r.operation==='alerts'&&Object.keys(r).length===1)return {operation:'alerts'};
  if(r.operation==='alerts'&&typeof r.enabled==='boolean'&&Object.keys(r).length===2)return {operation:'alerts',enabled:r.enabled};
  if(r.operation==='workroom-alerts'&&Object.keys(r).length===1)return {operation:'workroom-alerts'};
  if(r.operation==='workroom-alerts'&&typeof r.enabled==='boolean'&&Object.keys(r).length===2)return {operation:'workroom-alerts',enabled:r.enabled};
  // Which notices (wr-paseo-gap): a non-empty set of known kinds. An older sidecar refuses the key, and the dock then hides the choice.
  if(r.operation==='workroom-alerts'&&Object.keys(r).length===2&&Object.hasOwn(r,'kinds')){const kinds=normalizeWorkroomPushChoices(r.kinds);if(kinds)return {operation:'workroom-alerts',kinds};}
  if(r.operation==='workroom-alerts'&&Object.keys(r).length===2&&Object.hasOwn(r,'quiet')){
    if(r.quiet===null)return {operation:'workroom-alerts',quiet:null};
    const quiet=normalizeWorkroomPushQuiet(r.quiet);if(quiet)return {operation:'workroom-alerts',quiet};
  }
  if(r.operation==='device-banner'&&Object.keys(r).every(key=>['operation','event','label','exact'].includes(key))){
    if(Object.keys(r).length===1)return {operation:'device-banner'};
    if(DEVICE_BANNER_EVENTS.includes(r.event as DeviceBannerEvent)&&(r.label===undefined||typeof r.label==='string'&&r.label.length<=200)&&(r.exact===undefined||typeof r.exact==='boolean'))
      return {operation:'device-banner',event:r.event as DeviceBannerEvent,...(typeof r.label==='string'?{label:r.label}:{}),...(typeof r.exact==='boolean'?{exact:r.exact}:{})};
  }
  // The whole stored shape, nothing else: a damaged choice is refused, never read as on.
  if(r.operation==='device-notify'&&Object.keys(r).length===2&&Object.hasOwn(r,'settings')){const settings=normalizeDeviceNotifySettings(r.settings);if(settings)return {operation:'device-notify',settings};}
  if(r.operation==='device-notices'&&Object.keys(r).every(key=>['operation','boot','after','waitMs'].includes(key))){
    const {boot,after,waitMs}=r;
    if((boot===undefined||typeof boot==='string'&&/^[0-9a-f-]{1,64}$/.test(boot))&&(after===undefined||Number.isSafeInteger(after)&&(after as number)>=0)
      &&(waitMs===undefined||Number.isSafeInteger(waitMs)&&(waitMs as number)>=0&&(waitMs as number)<=25_000))
      return {operation:'device-notices',...(boot!==undefined?{boot:boot as string}:{}),...(after!==undefined?{after:after as number}:{}),...(waitMs!==undefined?{waitMs:waitMs as number}:{})};
  }
  throw Error('지원하는 사용량 연결 동작만 요청할 수 있습니다.');
}
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const reset=(v:unknown):number|null=>finite(v)&&v>0?v:typeof v==='string'&&Number.isFinite(Date.parse(v))?Date.parse(v)/1000:null;
/** Only explicit weekly fields; context %, five-hour quotas and absolute amounts are never a weekly %. */
export function weeklyBuckets(provider:WeeklyProvider,input:any):WeeklyBucket[]{
  if(provider==='codex') {const w=pickWeeklyLimit(input);return w?[{label:'주간',remainingPercent:w.remainingPercent,resetsAt:w.resetsAt}]:[];}
  if(provider==='claude') {const w=input?.seven_day;return finite(w?.used_percentage)&&w.used_percentage>=0&&w.used_percentage<=100?[{label:'주간',remainingPercent:Math.round((100-w.used_percentage)*10)/10,resetsAt:reset(w.resets_at)}]:[];}
  if(!input||typeof input!=='object'||Array.isArray(input))return [];
  return Object.entries(input).filter(([key,w]:[string,any])=>/(?:^|[-_])weekly(?:$|[-_])/i.test(key)&&w&&w.disabled!==true&&finite(w.remaining_fraction)&&w.remaining_fraction>=0&&w.remaining_fraction<=1).slice(0,8).map(([key,w]:[string,any])=>({label:/gemini/i.test(key)?'Gemini':/claude|gpt/i.test(key)?'Claude/GPT':'추가 한도',remainingPercent:Math.round(w.remaining_fraction*1000)/10,resetsAt:reset(w.reset_time)}));
}
export function weeklyUsageState(row:WeeklyUsage,now=Date.now()):'ready'|'stale'|'waiting'|'unavailable'{
  const at=Date.parse(row.checkedAt??'');
  if(!row.buckets.length||!Number.isFinite(at)||at>now+60_000)return row.connected&&!Number.isFinite(at)?'waiting':'unavailable';
  if(row.buckets.some(b=>b.resetsAt!==null&&b.resetsAt*1000<=now)||now-at>15*60_000)return 'stale';
  return 'ready';
}
export function normalizeWeeklyUsageItems(value:unknown):WeeklyUsage[]{
 if(!Array.isArray(value))return [];
 return (['claude','codex','agy','grok'] as const).flatMap(provider=>{
  const row=value.find(v=>v&&v.provider===provider);if(!row)return [];
  const buckets=Array.isArray(row.buckets)?row.buckets.slice(0,8).filter((b:any)=>b&&['주간','Gemini','Claude/GPT','추가 한도'].includes(b.label)&&finite(b.remainingPercent)&&b.remainingPercent>=0&&b.remainingPercent<=100&&(b.resetsAt===null||finite(b.resetsAt)&&b.resetsAt>0)).map((b:any)=>({label:b.label,remainingPercent:b.remainingPercent,resetsAt:b.resetsAt})):[];
  return [{provider,buckets,checkedAt:typeof row.checkedAt==='string'&&row.checkedAt.length<80&&Number.isFinite(Date.parse(row.checkedAt))?row.checkedAt:null,source:['live','statusline','app'].includes(row.source)?row.source:'unavailable',connected:row.connected===true,canConnect:(provider==='claude'||provider==='agy')&&row.canConnect===true}];
 });
}
