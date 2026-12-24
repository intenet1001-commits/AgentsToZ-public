/**
 * 「진행 알림」 (휴대폰 진행 단계·알림, 2026-12-17): the phone asks the connected Mac to tell it — by the existing Workroom
 * push path — when a request it sent reaches 사람 필요 or 끝남 (src/requestLadder.ts `stepRequestLadderAlerts`).
 *
 * Consent is per phone and OFF by default (`REQUEST_ALERTS_CONSENT_KEY`). Only while it is on does the phone register a
 * watch, and only for a request it has just sent. Turning it off tells the connected Mac to drop this phone's watches.
 *
 * A new workspace action, not advertised in the capability list (the extended list is full, like `room.post`). It adds no
 * key to an existing DTO: an older Mac refuses the action and the phone says the Mac needs an update. No protocol bump.
 * Browser-safe; no imports with side effects.
 */
export const REQUEST_ALERTS_ACTION='request.alerts' as const;

export type RequestAlertsWatch={kind:'room';id:string}|{kind:'bot';botId:string;conversationId:string};
export interface RequestAlertsRequest {device:string;watch?:RequestAlertsWatch;off?:true}
export type RequestAlertsScreen='missing'|'off'|'starting'|'waiting'|'on';
export interface RequestAlertsResult {watching:number;screen:RequestAlertsScreen;devices:number}

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE=/^[A-Za-z0-9_-]{1,160}$/;
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exactKeys=(v:Record<string,unknown>,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
const fail=():never=>{throw new Error('진행 알림 요청 형식이 올바르지 않습니다.');};

/** The Mac's strict read of the phone's request (also what the phone checks before sending): exactly one of watch / off. */
export function normalizeRequestAlertsRequest(value:unknown):RequestAlertsRequest{
  if(!plain(value)||!exactKeys(value,['device','watch','off'])||typeof value.device!=='string'||!UUID.test(value.device))return fail();
  const device=value.device.toLowerCase();
  if(value.off!==undefined){
    if(value.off!==true||value.watch!==undefined)return fail();
    return {device,off:true};
  }
  const w=value.watch;
  if(!plain(w))return fail();
  if(w.kind==='room'){
    if(!exactKeys(w,['kind','id'])||typeof w.id!=='string'||!UUID.test(w.id))return fail();
    return {device,watch:{kind:'room',id:w.id.toLowerCase()}};
  }
  if(w.kind==='bot'){
    if(!exactKeys(w,['kind','botId','conversationId'])||typeof w.botId!=='string'||!SAFE.test(w.botId)
      ||typeof w.conversationId!=='string'||!SAFE.test(w.conversationId))return fail();
    return {device,watch:{kind:'bot',botId:w.botId,conversationId:w.conversationId}};
  }
  return fail();
}

const SCREENS:readonly RequestAlertsScreen[]=['missing','off','starting','waiting','on'];
/** The phone's strict read of the Mac's answer. */
export function normalizeRequestAlertsResult(value:unknown):RequestAlertsResult{
  if(!plain(value)||Object.keys(value).length!==3||!exactKeys(value,['watching','screen','devices'])
    ||!Number.isSafeInteger(value.watching)||(value.watching as number)<0||(value.watching as number)>1000
    ||!SCREENS.includes(value.screen as RequestAlertsScreen)
    ||!Number.isSafeInteger(value.devices)||(value.devices as number)<0||(value.devices as number)>10_000)
    throw new Error('진행 알림 응답 형식이 올바르지 않습니다.');
  return {watching:value.watching as number,screen:value.screen as RequestAlertsScreen,devices:value.devices as number};
}

/** The consent words shown beside the switch. The person reads what turns on, where it arrives, and the limits. */
export const REQUEST_ALERTS_COPY={
  label:'진행 알림 · 이 휴대폰',
  consent:'켜면 이 휴대폰에서 맡긴 요청이 「사람 필요」나 「끝남」에 닿을 때 연결한 Mac이 알림을 보냅니다. 켠 뒤에 보낸 요청만 알립니다. 기본은 꺼짐입니다.',
  limits:'알림은 그 Mac에서 AgentsToZ Screen의 화면 제어가 켜져 있고, 이 iPhone 앱에서 그 Mac 행의 「알림 받기」를 켰을 때만 옵니다. 같은 Mac에 「알림 받기」를 켠 다른 iPhone에도 같은 알림이 갈 수 있습니다.',
  olderMac:'연결한 Mac을 업데이트하면 진행 알림을 받을 수 있습니다.',
  failed:'Mac에 진행 알림을 등록하지 못했습니다. 이 요청의 단계는 이 화면에서 확인하세요.',
} as const;
/** One line about the connected Mac's push readiness after a registration answered. */
export function requestAlertsScreenLine(result:RequestAlertsResult):string{
  switch(result.screen){
    case 'missing':return '연결한 Mac에서 AgentsToZ Screen이 실행 중이 아니어서 지금은 알림이 나가지 않습니다.';
    case 'off':return '연결한 Mac의 화면 제어가 꺼져 있어 지금은 알림이 나가지 않습니다.';
    case 'starting':case 'waiting':return '연결한 Mac의 화면 제어가 준비 중입니다. 준비되면 알림이 나갑니다.';
    case 'on':return result.devices>0?`연결한 Mac이 알림을 보낼 수 있습니다 · 등록 기기 ${result.devices}대`:'연결한 Mac에 알림을 받을 iPhone이 등록되지 않았습니다.';
  }
}

/** Per phone: `{version:1, enabled}` in this browser's storage. Missing or damaged reads as OFF. */
export const REQUEST_ALERTS_CONSENT_KEY='agentstoz.request-alerts.v1';
export const REQUEST_ALERTS_DEVICE_KEY='agentstoz.request-alerts.device.v1';
type Store=Pick<Storage,'getItem'|'setItem'>;
export function readRequestAlertsConsent(storage:Store):boolean{
  try{const value=JSON.parse(storage.getItem(REQUEST_ALERTS_CONSENT_KEY)??'null');return plain(value)&&value.version===1&&value.enabled===true&&Object.keys(value).length===2;}
  catch{return false;}
}
export function writeRequestAlertsConsent(storage:Store,enabled:boolean):void{
  storage.setItem(REQUEST_ALERTS_CONSENT_KEY,JSON.stringify({version:1,enabled}));
}
/** A random name for this phone's watches on a Mac, so 「끄기」 drops only this phone's. Made once. */
export function requestAlertsDevice(storage:Store,make:()=>string):string{
  const known=storage.getItem(REQUEST_ALERTS_DEVICE_KEY);
  if(known&&UUID.test(known))return known.toLowerCase();
  const fresh=make().toLowerCase();
  storage.setItem(REQUEST_ALERTS_DEVICE_KEY,fresh);
  return fresh;
}
