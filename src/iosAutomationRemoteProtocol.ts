/**
 * iPhone UI automation on another of the owner's Macs (2026-12-17). An AI on Mac A sees and drives an iPhone that is
 * USB-connected to Mac B through Mac B's own kept-alive WebDriverAgent (src/iosAutomationHost.ts), over the same
 * authenticated community control channel as OPS requests and tester shards (`{kind:'ios-automation-remote', …}`).
 *
 * This module is the wire contract both sides read: the closed request shape, its limits, the reply shape and the fixed
 * refusal codes. It is pure (no Node built-ins) because the MCP server, the control parser and both sidecars load it.
 *
 * What a sender can ask for is bounded on purpose: status, start/stop of the receiver's own WDA, and seven WDA actions
 * (screenshot, tap, swipe, type, home, source, launch) with numbers, a short text or a bundle id. No URL, path, command,
 * WDA route or argument travels. The receiver chooses its own WDA address from its own host and never exposes it.
 * Nothing here can press 「Enable UI Automation」 or enter a passcode: those states are reported (`awaiting-passcode`)
 * for a person at the phone.
 */
export const IOS_REMOTE_KIND='ios-automation-remote' as const;
export const IOS_REMOTE_VERSION=1 as const;
export const IOS_REMOTE_OPS=['status','start','stop','act','receipt'] as const;
export type IosRemoteOp=typeof IOS_REMOTE_OPS[number];
export const IOS_REMOTE_ACTIONS=['screenshot','tap','swipe','type','home','source','launch'] as const;
export type IosRemoteActionType=typeof IOS_REMOTE_ACTIONS[number];
/** Actions that change nothing on the phone. Every other action (and start/stop) is a state change. */
export const IOS_REMOTE_READ_ACTIONS:readonly IosRemoteActionType[]=['screenshot','source'];

export const IOS_REMOTE_LIMITS={
  /** The sender's wait for one community row; the control channel's own default is 20 s. */
  callTimeoutMs:20_000,
  /** The receiver answers within this after taking the row; longer work answers `running` and finishes in its ledger. */
  receiverAnswerMs:14_000,
  /** A state-changing request older than this on the receiver's clock is never started (a queued tap must not land late). */
  staleAfterMs:15_000,futureSkewMs:5_000,
  /** Per sending device, per minute. Over it: refused, nothing run, nothing recorded (resend the same requestId later). */
  actionsPerMinute:60,screenshotsPerMinute:20,lifecyclePerMinute:6,
  /** status and receipt, per sending device per minute (each costs a membership check and a WDA or ledger read). */
  readsPerMinute:30,
  /** Work waiting in the receiver's single lane (WDA serves one request at a time). */
  laneDepth:4,
  /** PNG bytes before base64; the community reply is capped at 250,000 bytes of JSON. */
  screenshotMaxBytes:150_000,
  /** Accessibility source (XML): at most this many UTF-8 bytes as JSON text, so the whole reply stays well under the
   *  community's 250,000-byte cap; longer is cut on a character boundary and marked truncated. */
  sourceMaxJsonBytes:100_000,
  textMaxChars:200,
  coordinateMax:4000,
  swipeMinMs:50,swipeMaxMs:3000,
  /** A remote session counts as driving the phone while its last action is this recent (the receiver's indicator). */
  activeWindowMs:120_000,
  /** Ledger rows (the receiver's, and the sender's sentAt record) live exactly this long: evicted by age only, so a
   *  receipt or resend within the hour always finds them. When the hour already holds `ledgerMax` rows, new work is
   *  refused rather than forgetting an older one (the per-minute caps keep an hour under it). */
  ledgerRetentionMs:3_600_000,ledgerMax:4096,
  /** The sender's device list and the receiver's positive membership check are reused this long. */
  deviceCacheMs:5_000,membershipCacheMs:10_000,
} as const;

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UDID=/^[0-9A-Fa-f-]{8,64}$/;
const BUILD=/^[0-9a-f]{16}$/;
/** Reverse-DNS bundle ids only, so nothing else can reach a WDA argument. */
const BUNDLE=/^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*){1,15}$/;

/** The sender's refusal codes and the receiver's, each with one fixed sentence. */
export const IOS_REMOTE_ERRORS={
  IOS_REMOTE_INVALID:'iPhone 원격 자동화 요청 형식을 확인하세요.',
  IOS_REMOTE_TARGET:'그 Mac이 지금 커뮤니티에 없습니다. agentstoz_use_list_ops_devices로 기기를 다시 고르세요.',
  IOS_REMOTE_UNSUPPORTED:'그 Mac의 AgentsToZ는 다른 Mac에서 iPhone을 조작하는 기능을 지원하지 않습니다. 그 Mac의 앱을 업데이트하세요.',
  IOS_REMOTE_OFF:'그 Mac에서 「다른 Mac의 AI가 이 iPhone 조작」이 꺼져 있습니다. 그 Mac 앞의 사람이 iPhone UI 자동화 창에서 켜야 합니다.',
  IOS_REMOTE_PERMISSION:'현재 커뮤니티에 참여한 같은 사람의 기기만 iPhone을 조작할 수 있습니다.',
  IOS_REMOTE_RATE_LIMITED:'요청이 너무 잦습니다. 잠시 뒤 같은 requestId로 다시 보내세요(실행하지 않았습니다).',
  IOS_REMOTE_BUSY:'그 Mac이 앞의 iPhone 동작을 처리 중입니다. 잠시 뒤 같은 requestId로 다시 보내세요(실행하지 않았습니다).',
  IOS_REMOTE_STALE:'요청이 너무 늦게 도착해 실행하지 않았습니다. 화면을 다시 보고 새 requestId로 보내세요.',
  IOS_REMOTE_CLOCK:'두 Mac의 시계 차이가 커서 실행하지 않았습니다.',
  IOS_REMOTE_NOT_READY:'그 Mac의 iPhone에서 WDA가 실행 중이 아닙니다. status의 phase를 보고 start하거나, 사람이 iPhone에서 승인하도록 알리세요.',
  IOS_REMOTE_REUSED:'같은 requestId에 다른 요청을 보낼 수 없습니다. 새 동작은 새 requestId로 보내세요.',
  IOS_REMOTE_NOT_FOUND:'그 Mac에 이 requestId의 기록이 없습니다.',
  IOS_REMOTE_WDA_ERROR:'WDA가 동작을 거절했습니다.',
  IOS_REMOTE_SCREENSHOT_TOO_LARGE:'iPhone 화면을 보낼 수 있는 크기로 줄이지 못했습니다.',
  IOS_REMOTE_FAILED:'그 Mac이 iPhone 동작을 처리하지 못했습니다.',
  IOS_REMOTE_LEDGER:'그 Mac의 요청 기록을 읽거나 쓰지 못해 실행하지 않았습니다. 그 Mac 앞의 사람이 확인해야 합니다.',
  IOS_REMOTE_STOPPED:'그 Mac의 사람이 「멈추기」를 눌러 대기 중이던 요청을 실행하지 않았습니다.',
} as const;
export type IosRemoteErrorCode=keyof typeof IOS_REMOTE_ERRORS;
export class IosRemoteError extends Error{
  constructor(readonly code:IosRemoteErrorCode|string,message?:string){super(message??(IOS_REMOTE_ERRORS as Record<string,string>)[code]??code);this.name='IosRemoteError';}
}
/**
 * What a receiver of this build says when it cannot receive at all (Windows, a source server): never the community
 * executor's unknown-kind sentence, which means «that Mac is older than this feature».
 */
export const IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE='이 Mac은 다른 Mac의 iPhone 자동화 요청을 받지 않습니다.';

export type IosRemoteAction=
  |{type:'screenshot'}
  |{type:'source'}
  |{type:'home'}
  |{type:'tap';x:number;y:number}
  |{type:'swipe';x:number;y:number;toX:number;toY:number;durationMs:number}
  |{type:'type';text:string}
  |{type:'launch';bundleId:string};
export interface IosRemoteRequest{
  kind:typeof IOS_REMOTE_KIND;v:typeof IOS_REMOTE_VERSION;op:IosRemoteOp;
  /** UUID. Required for every op but status: a repeat answers the recorded outcome and never runs twice. */
  requestId?:string;
  /** The sender's clock when it sent a state-changing request (the receiver refuses a late one). */
  sentAt?:number;
  udid?:string;buildId?:string;
  action?:IosRemoteAction;
}

const finite=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
const coordinate=(value:unknown)=>{
  if(!finite(value,0,IOS_REMOTE_LIMITS.coordinateMax))throw new IosRemoteError('IOS_REMOTE_INVALID','좌표는 0~4000 사이의 숫자(iPhone 화면 포인트)여야 합니다.');
  return Math.round((value as number)*10)/10;
};
/** Only printable text without control characters (a newline would be a Return key press). */
function text(value:unknown):string{
  if(typeof value!=='string'||!value.length||[...value].length>IOS_REMOTE_LIMITS.textMaxChars||/[\u0000-\u001f\u007f]/.test(value))
    throw new IosRemoteError('IOS_REMOTE_INVALID',`입력할 글자는 1~${IOS_REMOTE_LIMITS.textMaxChars}자, 줄바꿈·제어 문자 없이 보내세요.`);
  return value;
}
export function iosRemoteRequestId(value:unknown):string{
  if(typeof value!=='string'||!UUID.test(value))throw new IosRemoteError('IOS_REMOTE_INVALID','requestId는 UUID여야 합니다.');
  return value.toLowerCase();
}
const exact=(row:Record<string,unknown>,keys:readonly string[])=>{
  if(Object.keys(row).some(key=>!keys.includes(key)))throw new IosRemoteError('IOS_REMOTE_INVALID');
};

export function parseIosRemoteAction(value:unknown):IosRemoteAction{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new IosRemoteError('IOS_REMOTE_INVALID');
  const row=value as Record<string,unknown>,type=row.type;
  switch(type){
    case 'screenshot':case 'source':case 'home':exact(row,['type']);return {type};
    case 'tap':exact(row,['type','x','y']);return {type,x:coordinate(row.x),y:coordinate(row.y)};
    case 'swipe':{
      exact(row,['type','x','y','toX','toY','durationMs']);
      const durationMs=row.durationMs===undefined?400:row.durationMs;
      if(!Number.isInteger(durationMs)||!finite(durationMs,IOS_REMOTE_LIMITS.swipeMinMs,IOS_REMOTE_LIMITS.swipeMaxMs))
        throw new IosRemoteError('IOS_REMOTE_INVALID',`밀기 시간은 ${IOS_REMOTE_LIMITS.swipeMinMs}~${IOS_REMOTE_LIMITS.swipeMaxMs}ms입니다.`);
      return {type,x:coordinate(row.x),y:coordinate(row.y),toX:coordinate(row.toX),toY:coordinate(row.toY),durationMs:durationMs as number};
    }
    case 'type':exact(row,['type','text']);return {type,text:text(row.text)};
    case 'launch':
      exact(row,['type','bundleId']);
      if(typeof row.bundleId!=='string'||row.bundleId.length>155||!BUNDLE.test(row.bundleId))throw new IosRemoteError('IOS_REMOTE_INVALID','앱 bundle id를 확인하세요(예: com.apple.Preferences).');
      return {type,bundleId:row.bundleId};
    default:throw new IosRemoteError('IOS_REMOTE_INVALID');
  }
}

/** The receiver's parser: an unknown field is refused, so a later field can never be silently ignored by an old Mac. */
export function parseIosRemoteRequest(value:unknown):IosRemoteRequest{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new IosRemoteError('IOS_REMOTE_INVALID');
  const row=value as Record<string,unknown>;
  if(row.kind!==IOS_REMOTE_KIND||row.v!==IOS_REMOTE_VERSION||!(IOS_REMOTE_OPS as readonly unknown[]).includes(row.op))throw new IosRemoteError('IOS_REMOTE_INVALID');
  const op=row.op as IosRemoteOp;
  const allowed:Record<IosRemoteOp,string[]>={status:['udid'],start:['requestId','sentAt','udid','buildId'],stop:['requestId','sentAt'],
    act:['requestId','sentAt','action'],receipt:['requestId']};
  exact(row,['kind','v','op',...allowed[op]]);
  const out:IosRemoteRequest={kind:IOS_REMOTE_KIND,v:IOS_REMOTE_VERSION,op};
  if(op!=='status')out.requestId=iosRemoteRequestId(row.requestId);
  if(op==='start'||op==='stop'||op==='act'){
    if(!Number.isSafeInteger(row.sentAt))throw new IosRemoteError('IOS_REMOTE_INVALID');
    out.sentAt=row.sentAt as number;
  }
  if(row.udid!==undefined){if(typeof row.udid!=='string'||!UDID.test(row.udid))throw new IosRemoteError('IOS_REMOTE_INVALID','iPhone UDID를 확인하세요.');out.udid=row.udid;}
  if(row.buildId!==undefined){if(typeof row.buildId!=='string'||!BUILD.test(row.buildId))throw new IosRemoteError('IOS_REMOTE_INVALID','WDA 빌드 ID를 확인하세요.');out.buildId=row.buildId;}
  if(op==='act')out.action=parseIosRemoteAction(row.action);
  return out;
}
export const isIosRemoteStateChange=(request:Pick<IosRemoteRequest,'op'|'action'>)=>
  request.op==='start'||request.op==='stop'||request.op==='act'&&!!request.action&&!IOS_REMOTE_READ_ACTIONS.includes(request.action.type);

/** The receiver's clock decides; a late or future request is never started. */
export function iosRemoteSentAtCheck(sentAt:number,now:number):'ok'|'stale'|'clock'{
  if(!Number.isSafeInteger(sentAt)||!Number.isFinite(now))return 'clock';
  if(sentAt-now>IOS_REMOTE_LIMITS.futureSkewMs)return 'clock';
  if(now-sentAt>IOS_REMOTE_LIMITS.staleAfterMs)return 'stale';
  return 'ok';
}

// ── Reply ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * - `done`: it ran and this is its result (an action WDA refused is `failed`, also a known outcome).
 * - `refused`: nothing ran; `code` says why. Resend only after fixing that, with the same requestId.
 * - `running`: admitted and still running on the receiver; read `receipt` with the same requestId.
 * - `unknown`: it may have run. Read `receipt` with the same requestId; never resend under a new one.
 * - `not-found`: a receipt for a requestId the receiver has no record of (from this sender).
 */
export type IosRemoteOutcome='done'|'failed'|'refused'|'running'|'unknown'|'not-found';
export const IOS_REMOTE_OUTCOMES:readonly IosRemoteOutcome[]=['done','failed','refused','running','unknown','not-found'];
/** The receiver's automation status without anything local: no WDA address, tunnel address or build path. */
export interface IosRemoteAutomationView{
  devices:{udid:string;name:string;model:string;osVersion:string;connected:boolean}[];
  selectedUdid:string|null;
  builds:{id:string;usable:boolean;reason:string|null;expiresAt:string|null}[];
  selectedBuildId:string|null;
  phase:string;phaseLabel:string;
  /** WDA is up and answering on that Mac: actions can run. */
  ready:boolean;
  external:boolean;failure:string|null;nextStep:string;canStart:boolean;canStop:boolean;
}
export interface IosRemoteScreenshot{mimeType:'image/png';width:number;height:number;
  /** The phone's screen in points; tap/swipe take points. When pointsPerPixel is 1 a pixel of the image is a point. */
  pointWidth:number;pointHeight:number;pointsPerPixel:number;data:string}
export interface IosRemoteReply{
  v:typeof IOS_REMOTE_VERSION;
  outcome:IosRemoteOutcome;
  requestId?:string;
  code?:string;message?:string;
  /** The receiver's switch. Off: nothing but this flag is answered. */
  enabled?:boolean;
  automation?:IosRemoteAutomationView;
  /** What the person at the phone must do now (Enable UI Automation, passcode, unlock). Never done by the AI. */
  personAction?:string;
  /** A receipt's original op/action, so the caller knows which call it settles. */
  settles?:{op:IosRemoteOp;action?:IosRemoteActionType};
  screenshot?:IosRemoteScreenshot;
  source?:{format:'xml';text:string;truncated:boolean};
}

const clip=(value:unknown,limit:number)=>typeof value==='string'?value.slice(0,limit):undefined;
const bool=(value:unknown)=>value===true;
/** The sender's parser of a receiver's answer: bounded and typed; anything unreadable is an unknown outcome. */
export function normalizeIosRemoteReply(value:unknown,expectedRequestId?:string):IosRemoteReply{
  const v=value as Record<string,any>|null;
  if(!v||typeof v!=='object'||v.v!==IOS_REMOTE_VERSION||!IOS_REMOTE_OUTCOMES.includes(v.outcome))
    throw new IosRemoteError('IOS_REMOTE_FAILED','그 Mac의 iPhone 자동화 응답을 읽지 못했습니다. 같은 requestId로 receipt를 확인하세요.');
  if(expectedRequestId&&v.requestId!==expectedRequestId)
    throw new IosRemoteError('IOS_REMOTE_FAILED','응답의 requestId가 다릅니다. 같은 requestId로 receipt를 확인하세요.');
  const out:IosRemoteReply={v:IOS_REMOTE_VERSION,outcome:v.outcome};
  if(typeof v.requestId==='string'&&UUID.test(v.requestId))out.requestId=v.requestId;
  const code=clip(v.code,64);if(code&&/^[A-Z][A-Z0-9_]*$/.test(code))out.code=code;
  const message=clip(v.message,400);if(message)out.message=message;
  if(typeof v.enabled==='boolean')out.enabled=v.enabled;
  const person=clip(v.personAction,400);if(person)out.personAction=person;
  if(v.settles&&(IOS_REMOTE_OPS as readonly unknown[]).includes(v.settles.op))
    out.settles={op:v.settles.op,...((IOS_REMOTE_ACTIONS as readonly unknown[]).includes(v.settles.action)?{action:v.settles.action}:{})};
  const a=v.automation;
  if(a&&typeof a==='object'){
    out.automation={
      devices:Array.isArray(a.devices)?a.devices.slice(0,16).map((d:any)=>({udid:clip(d?.udid,64)??'',name:clip(d?.name,80)??'',model:clip(d?.model,80)??'',
        osVersion:clip(d?.osVersion,32)??'',connected:bool(d?.connected)})):[],
      selectedUdid:clip(a.selectedUdid,64)??null,
      builds:Array.isArray(a.builds)?a.builds.slice(0,16).map((b:any)=>({id:clip(b?.id,16)??'',usable:bool(b?.usable),reason:clip(b?.reason,160)??null,expiresAt:clip(b?.expiresAt,40)??null})):[],
      selectedBuildId:clip(a.selectedBuildId,16)??null,
      phase:clip(a.phase,32)??'unknown',phaseLabel:clip(a.phaseLabel,80)??'',ready:bool(a.ready),external:bool(a.external),
      failure:clip(a.failure,240)??null,nextStep:clip(a.nextStep,300)??'',canStart:bool(a.canStart),canStop:bool(a.canStop),
    };
  }
  const s=v.screenshot;
  if(s&&typeof s==='object'&&s.mimeType==='image/png'&&typeof s.data==='string'&&s.data.length<=Math.ceil(IOS_REMOTE_LIMITS.screenshotMaxBytes/3)*4
    &&/^[A-Za-z0-9+/]*={0,2}$/.test(s.data)){
    const n=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<100_000?x:0;
    out.screenshot={mimeType:'image/png',width:n(s.width),height:n(s.height),pointWidth:n(s.pointWidth),pointHeight:n(s.pointHeight),
      pointsPerPixel:n(s.pointsPerPixel)||1,data:s.data};
  }
  if(v.source&&typeof v.source==='object'&&typeof v.source.text==='string')
  {const capped=capIosRemoteSource(v.source.text);out.source={format:'xml',text:capped.text,truncated:bool(v.source.truncated)||capped.truncated};}
  return out;
}

/** Cut accessibility source so its JSON text is at most `sourceMaxJsonBytes` UTF-8 bytes, on a character boundary. */
export function capIosRemoteSource(text:string):{text:string;truncated:boolean}{
  const max=IOS_REMOTE_LIMITS.sourceMaxJsonBytes,size=(t:string)=>Buffer.byteLength(JSON.stringify(t),'utf8');
  if(size(text)<=max)return {text,truncated:false};
  let lo=0,hi=Math.min(text.length,max);
  while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(size(text.slice(0,mid))<=max)lo=mid;else hi=mid-1;}
  let cut=lo;
  // Never leave half of a surrogate pair.
  if(cut>0&&/[\uD800-\uDBFF]/.test(text[cut-1]!))cut--;
  return {text:text.slice(0,cut),truncated:true};
}

// ── The MCP tool's remote arguments (agentstoz_use_ios_automation with deviceEndpointId) ─────────────────────────────
export const IOS_REMOTE_MCP_OPERATIONS=['status','start','stop','receipt',...IOS_REMOTE_ACTIONS] as const;
export type IosRemoteMcpOperation=typeof IOS_REMOTE_MCP_OPERATIONS[number];
/** Operations the tool offers only with deviceEndpointId (locally an AI drives WDA through Appium with wdaUrl). */
export const IOS_REMOTE_ONLY_OPERATIONS:readonly string[]=['receipt',...IOS_REMOTE_ACTIONS];
export interface IosRemoteMcpRequest{deviceEndpointId:string;operation:IosRemoteMcpOperation;requestId?:string;udid?:string;buildId?:string;
  x?:number;y?:number;toX?:number;toY?:number;durationMs?:number;text?:string;bundleId?:string}
const MCP_FIELDS:Record<IosRemoteMcpOperation,string[]>={status:['udid'],start:['requestId','udid','buildId'],stop:['requestId'],receipt:['requestId'],
  screenshot:['requestId'],source:['requestId'],home:['requestId'],tap:['requestId','x','y'],swipe:['requestId','x','y','toX','toY','durationMs'],
  type:['requestId','text'],launch:['requestId','bundleId']};
/** Shared by the MCP server and the host's control parser: the same closed shape on both sides. */
export function parseIosRemoteMcpRequest(value:unknown):IosRemoteMcpRequest{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new IosRemoteError('IOS_REMOTE_INVALID');
  const row=value as Record<string,unknown>,operation=row.operation as IosRemoteMcpOperation;
  if(!(IOS_REMOTE_MCP_OPERATIONS as readonly unknown[]).includes(operation))throw new IosRemoteError('IOS_REMOTE_INVALID');
  if(typeof row.deviceEndpointId!=='string'||!UUID.test(row.deviceEndpointId))throw new IosRemoteError('IOS_REMOTE_INVALID','deviceEndpointId는 agentstoz_use_list_ops_devices가 돌려준 endpointId여야 합니다.');
  const fields=['operation','deviceEndpointId',...MCP_FIELDS[operation]];
  if(Object.keys(row).some(key=>!fields.includes(key)))throw new IosRemoteError('IOS_REMOTE_INVALID',`${operation}에는 ${MCP_FIELDS[operation].join(', ')||'다른 값'}만 씁니다.`);
  // Built and checked by the receiver's own parser, so the MCP side refuses exactly what the receiver would.
  toIosRemoteWire({...row,deviceEndpointId:row.deviceEndpointId.toLowerCase()} as unknown as IosRemoteMcpRequest,0);
  return {...row,deviceEndpointId:row.deviceEndpointId.toLowerCase(),...(typeof row.requestId==='string'?{requestId:row.requestId.toLowerCase()}:{})} as unknown as IosRemoteMcpRequest;
}
/** The community row for one MCP call. */
export function toIosRemoteWire(input:IosRemoteMcpRequest,sentAt:number):IosRemoteRequest{
  const op:IosRemoteOp=(IOS_REMOTE_ACTIONS as readonly string[]).includes(input.operation)?'act':input.operation as IosRemoteOp;
  const row:Record<string,unknown>={kind:IOS_REMOTE_KIND,v:IOS_REMOTE_VERSION,op};
  if(op!=='status')row.requestId=input.requestId;
  if(op==='start'||op==='stop'||op==='act')row.sentAt=sentAt;
  if(input.udid!==undefined)row.udid=input.udid;
  if(input.buildId!==undefined)row.buildId=input.buildId;
  if(op==='act'){
    const {deviceEndpointId,operation,requestId,udid,buildId,...rest}=input;
    row.action={type:operation,...rest};
  }
  return parseIosRemoteRequest(row);
}
