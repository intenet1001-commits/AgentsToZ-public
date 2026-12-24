import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import type {IosAutomationStatus} from './iosAutomationHost';
import {IOS_REMOTE_ERRORS,IOS_REMOTE_LIMITS,IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE,IOS_REMOTE_VERSION,IosRemoteError,capIosRemoteSource,iosRemoteSentAtCheck,
  isIosRemoteStateChange,parseIosRemoteRequest,type IosRemoteAction,type IosRemoteAutomationView,type IosRemoteErrorCode,type IosRemoteReply,
  type IosRemoteRequest} from './iosAutomationRemoteProtocol';

/**
 * The receiving side of remote iPhone automation (src/iosAutomationRemoteProtocol.ts): another of the owner's community
 * Macs asks this Mac to report, start or stop its kept-alive WDA, or to run one bounded WDA action against it.
 *
 * Gates, in order: the installed app's sidecar on macOS (`enabled`), an authenticated sender that is a current member of
 * this profile's community (`peerActive`, the transport's record — never the request body), the person's own switch
 * on this Mac (default off, changed only from this Mac's app through the management route, and sealed with a key kept in
 * the keychain so a process that rewrites the file turns it off rather than on), and that person's approval of that one
 * sending Mac (a Mac they have not allowed is refused and listed in the dialog to allow). Then the request's own
 * rules: a requestId ledger (a repeat answers the recorded outcome and never runs twice; an interrupted run becomes
 * `unknown`, never re-run), a freshness check for anything that changes the phone, per-device rate limits and one lane.
 *
 * Only WDA routes this file names are ever called, only on the WDA address this Mac's own host reports, and nothing here
 * presses 「Enable UI Automation」 or enters a passcode — those stay with the person at the phone.
 */
export interface IosRemoteOrigin{deviceId:string;endpointId:string;name:string}
export interface IosRemoteWdaAnswer{status:number;body:any}
export interface IosRemoteWdaEffects{
  /** One HTTP request to WDA. Throws on a network failure or timeout (the caller cannot know whether it ran). */
  request(baseUrl:string,method:'GET'|'POST'|'DELETE',path:string,body:unknown,timeoutMs:number):Promise<IosRemoteWdaAnswer>;
  /** A PNG scaled to this width (aspect kept), as PNG. */
  shrinkPng(png:Uint8Array,width:number):Promise<Uint8Array>;
}
export interface IosRemoteAutomationPort{
  status(input?:{udid?:string;buildId?:string}):Promise<IosAutomationStatus>;
  start(input?:{udid?:string;buildId?:string}):Promise<IosAutomationStatus>;
  stop():Promise<IosAutomationStatus>;
}
export interface IosRemoteSessionEvent{type:'started'|'ended';deviceName:string;actions:number;reason?:'owner-stop'}
export interface IosRemoteHostDependencies{
  /** Ledger file (0600, atomic replace). */
  ledgerFile:string;
  /** The person's switch (0600). Missing, unreadable or not sealed with `switchKey` is off. */
  settingsFile:string;
  /** The switch's seal (HMAC key) in the keychain. `read` is null when absent; `create` only when the person turns it on. */
  switchKey:{read():Promise<Buffer|null>;create():Promise<Buffer>};
  /** Only the installed app's sidecar on macOS receives (a source server shares the same app data). */
  enabled():boolean;
  peerActive(origin:IosRemoteOrigin):Promise<boolean>;
  automation:IosRemoteAutomationPort;
  wda:IosRemoteWdaEffects;
  onSession?(event:IosRemoteSessionEvent):void;
  now?:()=>number;
  setTimer?:(fn:()=>void,ms:number)=>unknown;
  clearTimer?:(handle:unknown)=>void;
}
interface LedgerRow{key:string;sender:string;requestId:string;digest:string;op:IosRemoteRequest['op'];action?:IosRemoteAction['type'];
  state:'running'|'settled';reply:IosRemoteReply;createdAt:number;updatedAt:number}
interface Ledger{version:1;rows:LedgerRow[]}
export interface IosRemoteAllowedDevice{deviceId:string;name:string}
export interface IosRemoteSettings{
  enabled:boolean;changedAt:number|null;allowed:IosRemoteAllowedDevice[];
  /** ok: sealed and verified (or no file yet); tampered: the seal does not match (treated as off); unavailable: the key could not be read. */
  integrity:'ok'|'tampered'|'unavailable';
}
export interface IosRemoteIndicator{
  enabled:boolean;
  integrity:IosRemoteSettings['integrity'];
  /** The sending Macs this person allowed, and Macs that asked recently without being allowed (for the dialog to allow). */
  allowed:IosRemoteAllowedDevice[];
  askers:(IosRemoteAllowedDevice&{at:number})[];
  /** A remote AI acted on this Mac's iPhone within the active window. */
  active:boolean;
  session:{deviceName:string;startedAt:number;lastActionAt:number;actions:number;lastAction:string}|null;
}
const WDA_CALL_MS=8_000;
const SWITCH_LABEL='ios-remote-switch-v2';
const ALLOWED_MAX=16,ASKERS_MAX=8;
const NOT_ALLOWED='그 Mac의 사람이 이 Mac을 아직 허용하지 않았습니다. 그 Mac의 iPhone UI 자동화 창에서 이 Mac을 허용해야 합니다.';
function sealMessage(enabled:boolean,changedAt:number,allowed:IosRemoteAllowedDevice[]){
  return JSON.stringify([SWITCH_LABEL,enabled,changedAt,allowed.map(d=>[d.deviceId,d.name])]);
}
const SCREENSHOT_CALL_MS=10_000;
const INTERRUPTED='이 Mac의 AgentsToZ가 실행 중에 다시 시작되어 결과를 알 수 없습니다. 자동으로 다시 실행하지 않습니다.';
const PERSON_APPROVE='그 Mac에 연결된 iPhone 앞의 사람이 잠금을 풀고, 「Enable UI Automation」이 보이면 누르고, 암호를 요청하면 iPhone에서 입력해야 합니다. AI가 대신할 수 없습니다 — 사람에게 알린 뒤 status로 running을 확인하세요.';

/** Width and height from a PNG's IHDR, or null when it is not a PNG. */
export function pngSize(png:Uint8Array):{width:number;height:number}|null{
  if(png.length<24||png[0]!==0x89||png[1]!==0x50||png[2]!==0x4e||png[3]!==0x47)return null;
  const view=new DataView(png.buffer,png.byteOffset,png.byteLength);
  return {width:view.getUint32(16),height:view.getUint32(20)};
}

/** The receiver's status without local addresses or paths. */
export function iosRemoteView(s:IosAutomationStatus):IosRemoteAutomationView{
  return {devices:s.devices.map(d=>({udid:d.udid,name:d.name,model:d.model,osVersion:d.osVersion,connected:d.connected})),selectedUdid:s.selectedUdid,
    builds:s.builds.map(b=>({id:b.id,usable:b.usable,reason:b.reason,expiresAt:b.expiresAt})),selectedBuildId:s.selectedBuildId,
    phase:s.phase,phaseLabel:s.phaseLabel,ready:s.phase==='running'&&!!s.wdaUrl,external:s.external,failure:s.failure,nextStep:s.nextStep,
    canStart:s.canStart,canStop:s.canStop};
}
/** The human-only step the phone waits for, said to the caller instead of being attempted. */
export function iosRemotePersonAction(s:Pick<IosAutomationStatus,'phase'|'reachable'|'wdaUrl'>):string|undefined{
  if(s.phase==='starting'||s.phase==='awaiting-passcode')return PERSON_APPROVE;
  if(s.phase==='passcode-timeout')return 'UI 자동화 승인 시간이 지났습니다. 그 Mac의 iPhone 앞의 사람이 잠금을 푼 뒤 start를 다시 하고, iPhone에서 승인해야 합니다.';
  if(s.phase==='running'&&!s.wdaUrl)return '그 Mac의 iPhone에서 WDA가 응답하지 않습니다. 사람이 iPhone 잠금을 풀고 USB 연결을 확인해야 합니다.';
  return undefined;
}

export class IosRemoteHost{
  private loaded:Ledger|null=null;
  private lane:Promise<unknown>=Promise.resolve();
  private depth=0;
  private recent=new Map<string,{at:number;kind:'action'|'screenshot'|'lifecycle'|'read'}[]>();
  private sessions=new Map<string,string>();
  private current:{deviceId:string;deviceName:string;startedAt:number;lastActionAt:number;actions:number;lastAction:string}|null=null;
  /** Bumped by every 「멈추기」 or switch-off: queued work admitted before it is refused, not run. */
  private epoch=0;
  private key_:Buffer|null=null;
  private ledgerBroken=false;
  private members=new Map<string,number>();
  private askers=new Map<string,IosRemoteAllowedDevice&{at:number}>();
  constructor(private deps:IosRemoteHostDependencies){}
  private now(){return (this.deps.now??Date.now)();}

  // ── The person's switch (this Mac's app only) ─────────────────────────────────────────────────────────────────────
  private async sealKey(create:boolean):Promise<Buffer|null>{
    if(this.key_)return this.key_;
    let key:Buffer|null=null;
    try{key=await this.deps.switchKey.read();if(!key&&create)key=await this.deps.switchKey.create();}catch{key=null;}
    if(key&&key.length>=16)this.key_=key;
    return this.key_;
  }
  private seal(key:Buffer,enabled:boolean,changedAt:number,allowed:IosRemoteAllowedDevice[]){
    return createHmac('sha256',key).update(sealMessage(enabled,changedAt,allowed),'utf8').digest('hex');
  }
  /** The switch as the person left it. Anything this Mac's app did not seal reads as off. */
  async settings():Promise<IosRemoteSettings>{
    const off=(integrity:IosRemoteSettings['integrity']):IosRemoteSettings=>({enabled:false,changedAt:null,allowed:[],integrity});
    let raw:string;
    try{raw=readFileSync(this.deps.settingsFile,'utf8');}
    catch(error){return off((error as {code?:string})?.code==='ENOENT'?'ok':'unavailable');}
    let v:any;try{v=JSON.parse(raw);}catch{return off('tampered');}
    const allowed=Array.isArray(v?.allowed)&&v.allowed.length<=ALLOWED_MAX&&v.allowed.every((d:any)=>typeof d?.deviceId==='string'&&d.deviceId.length<=80&&typeof d?.name==='string'&&d.name.length<=80)
      ?(v.allowed as IosRemoteAllowedDevice[]).map(d=>({deviceId:d.deviceId,name:d.name})):null;
    if(v?.version!==2||typeof v.enabled!=='boolean'||!Number.isSafeInteger(v.changedAt)||!allowed||typeof v.mac!=='string'||!/^[0-9a-f]{64}$/.test(v.mac))return off('tampered');
    // A switch that is off needs no key to read: never touch the keychain for the default.
    if(!v.enabled)return {enabled:false,changedAt:v.changedAt,allowed,integrity:'ok'};
    const key=await this.sealKey(false);
    if(!key)return off('unavailable');
    const expected=Buffer.from(this.seal(key,true,v.changedAt,allowed),'hex'),got=Buffer.from(v.mac,'hex');
    if(expected.length!==got.length||!timingSafeEqual(expected,got))return off('tampered');
    return {enabled:true,changedAt:v.changedAt,allowed,integrity:'ok'};
  }
  private async writeSettings(enabled:boolean,allowed:IosRemoteAllowedDevice[]):Promise<void>{
    const changedAt=this.now(),key=await this.sealKey(enabled);
    if(enabled&&!key)throw new IosRemoteError('IOS_REMOTE_LEDGER','키체인에서 이 스위치의 열쇠를 읽거나 만들지 못해 켜지 않았습니다.');
    // Off is written even without a key (an unsealed file reads as off anyway).
    this.writeFile(this.deps.settingsFile,{version:2,enabled,changedAt,allowed,mac:key?this.seal(key,enabled,changedAt,allowed):'0'.repeat(64)});
  }
  /** Called only by this Mac's management route (the person's click in the app). Turning on needs the keychain key. */
  async setEnabled(enabled:boolean):Promise<IosRemoteIndicator>{
    const current=await this.settings();
    if(!enabled){this.epoch++;this.endSession('owner-stop');}
    await this.writeSettings(enabled,current.integrity==='ok'?current.allowed:[]);
    return this.indicator();
  }
  /** The person allows (or removes) one sending Mac. Sealed like the switch. */
  async allow(device:IosRemoteAllowedDevice,allowed:boolean):Promise<IosRemoteIndicator>{
    const current=await this.settings();
    const list=(current.integrity==='ok'?current.allowed:[]).filter(d=>d.deviceId!==device.deviceId);
    if(allowed){
      if(list.length>=ALLOWED_MAX)throw new IosRemoteError('IOS_REMOTE_INVALID','허용할 수 있는 Mac은 16대까지입니다.');
      list.push({deviceId:device.deviceId,name:device.name.slice(0,80)});this.askers.delete(device.deviceId);
    }else{
      this.epoch++;if(this.current?.deviceId===device.deviceId)this.endSession('owner-stop');
    }
    await this.writeSettings(current.enabled,list);
    return this.indicator();
  }
  /** 「멈추기」: the switch goes off, queued work is refused and the remote session ends. The phone's WDA keeps running. */
  ownerStop():Promise<IosRemoteIndicator>{return this.setEnabled(false);}
  async indicator():Promise<IosRemoteIndicator>{
    const {enabled,allowed,integrity}=await this.settings(),s=this.current;
    const active=enabled&&!!s&&this.now()-s.lastActionAt<IOS_REMOTE_LIMITS.activeWindowMs;
    return {enabled,integrity,allowed,askers:[...this.askers.values()].sort((a,b)=>b.at-a.at),active,
      session:s?{deviceName:s.deviceName,startedAt:s.startedAt,lastActionAt:s.lastActionAt,actions:s.actions,lastAction:s.lastAction}:null};
  }
  private noteAsker(origin:IosRemoteOrigin){
    this.askers.delete(origin.deviceId);
    if(this.askers.size>=ASKERS_MAX)this.askers.delete(this.askers.keys().next().value!);
    this.askers.set(origin.deviceId,{deviceId:origin.deviceId,name:(origin.name||'다른 Mac').slice(0,80),at:this.now()});
  }
  private async member(origin:IosRemoteOrigin):Promise<boolean>{
    const key=`${origin.endpointId}|${origin.deviceId}`,until=this.members.get(key);
    if(until!==undefined&&until>this.now())return true;
    let ok=false;try{ok=await this.deps.peerActive(origin);}catch{ok=false;}
    if(ok){if(this.members.size>=64)this.members.clear();this.members.set(key,this.now()+IOS_REMOTE_LIMITS.membershipCacheMs);}else this.members.delete(key);
    return ok;
  }
  private endSession(reason:'owner-stop'){
    const s=this.current;this.current=null;this.sessions.clear();
    if(s)try{this.deps.onSession?.({type:'ended',deviceName:s.deviceName,actions:s.actions,reason});}catch{}
  }
  private noteAction(origin:IosRemoteOrigin,label:string){
    const now=this.now(),s=this.current;
    if(!s||s.deviceId!==origin.deviceId||now-s.lastActionAt>=IOS_REMOTE_LIMITS.activeWindowMs){
      this.current={deviceId:origin.deviceId,deviceName:origin.name||'다른 Mac',startedAt:now,lastActionAt:now,actions:1,lastAction:label};
      try{this.deps.onSession?.({type:'started',deviceName:this.current.deviceName,actions:0});}catch{}
      return;
    }
    s.lastActionAt=now;s.actions++;s.lastAction=label;
  }

  // ── Ledger ───────────────────────────────────────────────────────────────────────────────────────────────────────
  private get ledger():Ledger{
    if(this.loaded)return this.loaded;
    let rows:LedgerRow[]=[];
    // Missing is empty. Anything else that cannot be read is broken: refuse new work and never overwrite it.
    try{
      const v=JSON.parse(readFileSync(this.deps.ledgerFile,'utf8'));
      if(v?.version===1&&Array.isArray(v.rows)&&v.rows.every((r:any)=>r&&typeof r.key==='string'&&typeof r.state==='string'&&r.reply&&typeof r.updatedAt==='number'))rows=v.rows;
      else this.ledgerBroken=true;
    }catch(error){if((error as {code?:string})?.code!=='ENOENT')this.ledgerBroken=true;}
    this.loaded={version:1,rows};
    if(this.ledgerBroken)return this.loaded;
    // A sidecar that stopped mid-action cannot know what WDA did; say so instead of running it again.
    let changed=false;
    for(const row of rows)if(row.state==='running'){
      row.state='settled';row.updatedAt=this.now();
      row.reply={v:IOS_REMOTE_VERSION,outcome:'unknown',requestId:row.requestId,code:'IOS_REMOTE_INTERRUPTED',message:INTERRUPTED};changed=true;
    }
    if(changed)this.save();
    return this.loaded;
  }
  private writeFile(path:string,value:unknown){
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    const temp=`${path}.${process.pid}.tmp`;writeFileSync(temp,JSON.stringify(value),{mode:0o600});renameSync(temp,path);
  }
  /** Evicts by age only — a row is never forgotten inside the hour a receipt or resend may ask for it. */
  private prune(){
    const now=this.now();
    this.ledger.rows=this.ledger.rows.filter(r=>r.state==='running'||now-r.updatedAt<IOS_REMOTE_LIMITS.ledgerRetentionMs);
  }
  private save(){
    if(this.ledgerBroken)throw new IosRemoteError('IOS_REMOTE_LEDGER');
    this.prune();
    this.writeFile(this.deps.ledgerFile,this.ledger);
  }
  private key(sender:string,requestId:string){return createHash('sha256').update(JSON.stringify([sender,requestId])).digest('hex');}
  private digest(request:IosRemoteRequest){return createHash('sha256').update(JSON.stringify([request.op,request.udid??null,request.buildId??null,request.action??null])).digest('hex');}
  /** What a receipt or a repeat answers: the recorded reply, without its screenshot or source (ask again for those). */
  private recorded(row:LedgerRow,repeat:boolean):IosRemoteReply{
    if(row.state==='running')return {v:IOS_REMOTE_VERSION,outcome:'running',requestId:row.requestId,settles:{op:row.op,...(row.action?{action:row.action}:{})},
      message:'그 Mac에서 아직 처리 중입니다. 같은 requestId로 receipt를 다시 확인하세요.'};
    const {screenshot,source,...rest}=row.reply;
    return {...rest,settles:{op:row.op,...(row.action?{action:row.action}:{})},...(repeat||screenshot||source?{message:[rest.message,
      screenshot||source?'화면·소스 내용은 다시 보내지 않습니다. 필요하면 새 requestId로 screenshot·source를 요청하세요.':null].filter(Boolean).join(' ')}:{})};
  }

  private refused(code:IosRemoteErrorCode,request?:Pick<IosRemoteRequest,'requestId'>,message?:string,extra:Partial<IosRemoteReply>={}):IosRemoteReply{
    return {v:IOS_REMOTE_VERSION,outcome:'refused',...(request?.requestId?{requestId:request.requestId}:{}),code,message:message??IOS_REMOTE_ERRORS[code],...extra};
  }
  private limited(sender:string,kind:'action'|'screenshot'|'lifecycle'|'read'):boolean{
    const now=this.now(),rows=(this.recent.get(sender)??[]).filter(r=>now-r.at<60_000);
    if(kind==='read'){
      const reads=rows.filter(r=>r.kind==='read').length;
      if(reads>=IOS_REMOTE_LIMITS.readsPerMinute){this.recent.set(sender,rows);return true;}
      rows.push({at:now,kind});this.recent.set(sender,rows);return false;
    }
    const work=rows.filter(r=>r.kind!=='read');
    const cap=kind==='screenshot'?IOS_REMOTE_LIMITS.screenshotsPerMinute:kind==='lifecycle'?IOS_REMOTE_LIMITS.lifecyclePerMinute:IOS_REMOTE_LIMITS.actionsPerMinute;
    const used=kind==='action'?work.length:work.filter(r=>r.kind===kind).length;
    if(used>=cap||(kind!=='action'&&work.length>=IOS_REMOTE_LIMITS.actionsPerMinute)){this.recent.set(sender,rows);return true;}
    rows.push({at:now,kind});this.recent.set(sender,rows);return false;
  }

  /** Another community Mac's row. The authenticated sender is the transport's record, never the body. */
  async receive(value:unknown,origin:IosRemoteOrigin):Promise<IosRemoteReply>{
    if(!this.deps.enabled())throw new Error(IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE);
    if(!origin?.deviceId||!origin.endpointId)return this.refused('IOS_REMOTE_PERMISSION');
    let request:IosRemoteRequest;
    try{request=parseIosRemoteRequest(value);}
    catch(error){return this.refused('IOS_REMOTE_INVALID',undefined,error instanceof IosRemoteError?error.message:undefined);}
    if(!await this.member(origin))return this.refused('IOS_REMOTE_PERMISSION',request);
    const sender=origin.deviceId.toLowerCase();
    if((request.op==='status'||request.op==='receipt')&&this.limited(sender,'read'))return this.refused('IOS_REMOTE_RATE_LIMITED',request);
    const settings=await this.settings(),enabled=settings.enabled;
    // The same person's approval of this sending Mac (deviceReachPolicy row I: screen control is the owner's to allow).
    const allowed=settings.allowed.some(d=>d.deviceId.toLowerCase()===sender);
    if(enabled&&!allowed){this.noteAsker(origin);return this.refused('IOS_REMOTE_PERMISSION',request,NOT_ALLOWED);}
    if(request.op==='status'){
      if(!enabled)return {v:IOS_REMOTE_VERSION,outcome:'done',enabled:false,code:'IOS_REMOTE_OFF',message:IOS_REMOTE_ERRORS.IOS_REMOTE_OFF};
      const status=await this.deps.automation.status(request.udid?{udid:request.udid}:{});
      const person=iosRemotePersonAction(status);
      return {v:IOS_REMOTE_VERSION,outcome:'done',enabled:true,automation:iosRemoteView(status),...(person?{personAction:person}:{})};
    }
    const requestId=request.requestId!;
    const ledger=this.ledger;
    if(this.ledgerBroken)return this.refused('IOS_REMOTE_LEDGER',request);
    const key=this.key(sender,requestId),prior=ledger.rows.find(r=>r.key===key);
    if(request.op==='receipt')return prior?this.recorded(prior,false):{v:IOS_REMOTE_VERSION,outcome:'not-found',requestId,code:'IOS_REMOTE_NOT_FOUND',message:IOS_REMOTE_ERRORS.IOS_REMOTE_NOT_FOUND};
    if(prior){
      if(prior.digest!==this.digest(request))return this.refused('IOS_REMOTE_REUSED',request);
      return this.recorded(prior,true);
    }
    // Everything below refuses without recording, so the same requestId may be sent again once the reason is gone.
    if(!enabled)return this.refused('IOS_REMOTE_OFF',request,undefined,{enabled:false});
    const fresh=iosRemoteSentAtCheck(request.sentAt!,this.now());
    if(fresh!=='ok')return this.refused(fresh==='stale'?'IOS_REMOTE_STALE':'IOS_REMOTE_CLOCK',request);
    const kind=request.op==='act'?(request.action!.type==='screenshot'?'screenshot':'action'):'lifecycle';
    if(this.depth>=IOS_REMOTE_LIMITS.laneDepth)return this.refused('IOS_REMOTE_BUSY',request);
    this.prune();
    if(ledger.rows.length>=IOS_REMOTE_LIMITS.ledgerMax)
      return this.refused('IOS_REMOTE_BUSY',request,'그 Mac의 최근 한 시간 요청 기록이 가득 차 새 요청을 받지 않았습니다(실행하지 않았습니다). 잠시 뒤 같은 requestId로 다시 보내세요.');
    if(this.limited(sender,kind))return this.refused('IOS_REMOTE_RATE_LIMITED',request);

    const now=this.now();
    const row:LedgerRow={key,sender,requestId,digest:this.digest(request),op:request.op,...(request.action?{action:request.action.type}:{}),state:'running',
      reply:{v:IOS_REMOTE_VERSION,outcome:'running',requestId},createdAt:now,updatedAt:now};
    ledger.rows.push(row);
    try{this.save();}catch{ledger.rows.pop();return this.refused('IOS_REMOTE_LEDGER',request);}
    this.noteAction(origin,request.op==='act'?request.action!.type:request.op);
    this.depth++;
    const epoch=this.epoch;
    const work=this.lane.then(()=>this.admitQueued(request,sender,epoch)).catch(error=>this.failure(request,error));
    this.lane=work.catch(()=>undefined);
    const settled=work.then(reply=>{
      // Kept whole for this answer; the ledger keeps it without the image or source.
      const {screenshot,source,...kept}=reply;
      row.state='settled';row.reply=kept;row.updatedAt=this.now();this.depth--;
      try{this.save();}catch{/* the answer still goes back; a lost row only means a later receipt says not-found */}
      return reply;
    });
    // Longer work (a WDA start reads devices and builds) answers `running` and finishes in the ledger.
    let timer:unknown;
    const late=new Promise<IosRemoteReply>(resolve=>{timer=(this.deps.setTimer??setTimeout)(()=>resolve(this.recorded(row,false)),IOS_REMOTE_LIMITS.receiverAnswerMs);});
    try{return await Promise.race([settled,late]);}
    finally{(this.deps.clearTimer??((h:unknown)=>clearTimeout(h as ReturnType<typeof setTimeout>)))(timer);}
  }

  /**
   * Checked again when queued work reaches the front of the lane, before anything touches the phone: the switch, this
   * sender's approval, no 「멈추기」 since admission, and freshness. A refusal here is recorded (it never ran).
   */
  private async admitQueued(request:IosRemoteRequest,sender:string,epoch:number):Promise<IosRemoteReply>{
    const settings=await this.settings();
    if(epoch!==this.epoch)return this.refused('IOS_REMOTE_STOPPED',request);
    if(!settings.enabled)return this.refused('IOS_REMOTE_OFF',request,undefined,{enabled:false});
    if(!settings.allowed.some(d=>d.deviceId.toLowerCase()===sender))return this.refused('IOS_REMOTE_PERMISSION',request,NOT_ALLOWED);
    const fresh=iosRemoteSentAtCheck(request.sentAt!,this.now());
    if(fresh!=='ok')return this.refused(fresh==='stale'?'IOS_REMOTE_STALE':'IOS_REMOTE_CLOCK',request);
    return this.execute(request);
  }

  private failure(request:IosRemoteRequest,error:unknown):IosRemoteReply{
    // A request that may have reached WDA (or the runner) and did not answer: unknown, never retried.
    const message=error instanceof Error?error.message.slice(0,200):'';
    // Thrown before WDA took the action (a read, a session that would not open, an image too large): known, not done.
    if(error instanceof IosRemoteError)return {v:IOS_REMOTE_VERSION,outcome:'failed',requestId:request.requestId,code:error.code,message:error.message};
    if(isIosRemoteStateChange(request))
      return {v:IOS_REMOTE_VERSION,outcome:'unknown',requestId:request.requestId,code:'IOS_REMOTE_FAILED',
        message:`${IOS_REMOTE_ERRORS.IOS_REMOTE_FAILED} 동작이 iPhone에 닿았는지 알 수 없습니다. 화면을 다시 보고 판단하세요.${message?` (${message})`:''}`};
    return {v:IOS_REMOTE_VERSION,outcome:'failed',requestId:request.requestId,code:'IOS_REMOTE_FAILED',message:`${IOS_REMOTE_ERRORS.IOS_REMOTE_FAILED}${message?` (${message})`:''}`};
  }

  private async execute(request:IosRemoteRequest):Promise<IosRemoteReply>{
    const base={v:IOS_REMOTE_VERSION,requestId:request.requestId} as const;
    if(request.op==='start'||request.op==='stop'){
      let status:IosAutomationStatus;
      try{status=request.op==='start'?await this.deps.automation.start({...(request.udid?{udid:request.udid}:{}),...(request.buildId?{buildId:request.buildId}:{})}):await this.deps.automation.stop();}
      catch(error){
        // The host's own refusals (no phone, no usable build, already running, locked) happen before anything is spawned.
        const code=(error as {code?:unknown})?.code;
        if(typeof code==='string'&&/^IOS_AUTOMATION_[A-Z_]+$/.test(code))
          return {...base,outcome:'refused',code,message:error instanceof Error?error.message.slice(0,300):''};
        throw error;
      }
      const person=iosRemotePersonAction(status);
      return {...base,outcome:'done',automation:iosRemoteView(status),...(person?{personAction:person}:{})};
    }
    const status=await this.deps.automation.status();
    if(status.phase!=='running'||!status.wdaUrl){
      const person=iosRemotePersonAction(status);
      return {...this.refused('IOS_REMOTE_NOT_READY',request),automation:iosRemoteView(status),...(person?{personAction:person}:{})};
    }
    return this.act(status.wdaUrl,request.action!,request);
  }

  // ── WDA ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  private wdaError(answer:IosRemoteWdaAnswer):string|null{
    const value=answer.body?.value;
    if(answer.status>=400||value&&typeof value==='object'&&typeof value.error==='string')
      return String(value?.message??value?.error??`HTTP ${answer.status}`).replace(/\s+/g,' ').slice(0,200);
    return null;
  }
  private invalidSession(answer:IosRemoteWdaAnswer){return answer.body?.value?.error==='invalid session id';}
  private async session(url:string):Promise<string>{
    const known=this.sessions.get(url);if(known)return known;
    const answer=await this.deps.wda.request(url,'POST','/session',{capabilities:{alwaysMatch:{},firstMatch:[{}]}},WDA_CALL_MS);
    const id=answer.body?.sessionId??answer.body?.value?.sessionId;
    if(this.wdaError(answer)||typeof id!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(id))
      throw new IosRemoteError('IOS_REMOTE_WDA_ERROR',`${IOS_REMOTE_ERRORS.IOS_REMOTE_WDA_ERROR} (세션을 열지 못했습니다)`);
    this.sessions.set(url,id);return id;
  }
  /** A call inside a WDA session. «invalid session id» means it did not run, so one new session and one retry are safe. */
  private async inSession(url:string,method:'GET'|'POST',path:(sid:string)=>string,body:unknown,timeoutMs=WDA_CALL_MS):Promise<IosRemoteWdaAnswer>{
    let sid=await this.session(url);
    let answer=await this.deps.wda.request(url,method,path(sid),body,timeoutMs);
    if(this.invalidSession(answer)){this.sessions.delete(url);sid=await this.session(url);answer=await this.deps.wda.request(url,method,path(sid),body,timeoutMs);}
    return answer;
  }
  private async act(url:string,action:IosRemoteAction,request:IosRemoteRequest):Promise<IosRemoteReply>{
    const base={v:IOS_REMOTE_VERSION,requestId:request.requestId} as const;
    const result=(answer:IosRemoteWdaAnswer):IosRemoteReply=>{
      const error=this.wdaError(answer);
      return error?{...base,outcome:'failed',code:'IOS_REMOTE_WDA_ERROR',message:`${IOS_REMOTE_ERRORS.IOS_REMOTE_WDA_ERROR} ${error}`}:{...base,outcome:'done'};
    };
    const pointer=(steps:unknown[])=>({actions:[{type:'pointer',id:'finger1',parameters:{pointerType:'touch'},actions:steps}]});
    switch(action.type){
      case 'screenshot':return {...base,outcome:'done',screenshot:await this.screenshot(url)};
      case 'source':{
        const answer=await this.deps.wda.request(url,'GET','/source?format=xml',undefined,SCREENSHOT_CALL_MS);
        const error=this.wdaError(answer);if(error||typeof answer.body?.value!=='string')return {...base,outcome:'failed',code:'IOS_REMOTE_WDA_ERROR',message:`${IOS_REMOTE_ERRORS.IOS_REMOTE_WDA_ERROR} ${error??''}`.trim()};
        const capped=capIosRemoteSource(answer.body.value as string);
        return {...base,outcome:'done',source:{format:'xml',...capped}};
      }
      case 'home':return result(await this.deps.wda.request(url,'POST','/wda/homescreen',{},WDA_CALL_MS));
      case 'tap':return result(await this.inSession(url,'POST',sid=>`/session/${sid}/actions`,pointer([
        {type:'pointerMove',duration:0,x:action.x,y:action.y},{type:'pointerDown',button:0},{type:'pause',duration:60},{type:'pointerUp',button:0}])));
      case 'swipe':return result(await this.inSession(url,'POST',sid=>`/session/${sid}/actions`,pointer([
        {type:'pointerMove',duration:0,x:action.x,y:action.y},{type:'pointerDown',button:0},{type:'pause',duration:80},
        {type:'pointerMove',duration:action.durationMs,x:action.toX,y:action.toY},{type:'pointerUp',button:0}]),WDA_CALL_MS+action.durationMs));
      case 'type':return result(await this.inSession(url,'POST',sid=>`/session/${sid}/wda/keys`,{value:[action.text]}));
      case 'launch':return result(await this.inSession(url,'POST',sid=>`/session/${sid}/wda/apps/launch`,{bundleId:action.bundleId}));
    }
  }
  /** The phone's screen scaled so one image pixel is one point when it fits (tap coordinates read straight off it). */
  private async screenshot(url:string){
    const shot=await this.deps.wda.request(url,'GET','/screenshot',undefined,SCREENSHOT_CALL_MS);
    if(this.wdaError(shot)||typeof shot.body?.value!=='string')throw new IosRemoteError('IOS_REMOTE_WDA_ERROR',`${IOS_REMOTE_ERRORS.IOS_REMOTE_WDA_ERROR} (화면을 읽지 못했습니다)`);
    const png=new Uint8Array(Buffer.from(shot.body.value,'base64'));
    const dims=pngSize(png);if(!dims)throw new IosRemoteError('IOS_REMOTE_WDA_ERROR',`${IOS_REMOTE_ERRORS.IOS_REMOTE_WDA_ERROR} (PNG가 아닙니다)`);
    const size=await this.inSession(url,'GET',sid=>`/session/${sid}/window/size`,undefined);
    const w=Number(size.body?.value?.width),h=Number(size.body?.value?.height);
    // Without the point size, assume the common 3x screen rather than guess coordinates silently: say so in the ratio.
    const pointWidth=!this.wdaError(size)&&Number.isFinite(w)&&w>0?w:Math.round(dims.width/3);
    const pointHeight=!this.wdaError(size)&&Number.isFinite(h)&&h>0?h:Math.round(dims.height/3);
    for(const width of [...new Set([Math.round(pointWidth),Math.round(pointWidth/2)])]){
      if(width<64)continue;
      const out=dims.width<=width?png:await this.deps.wda.shrinkPng(png,width);
      const outDims=pngSize(out);
      if(outDims&&out.length<=IOS_REMOTE_LIMITS.screenshotMaxBytes)
        return {mimeType:'image/png' as const,width:outDims.width,height:outDims.height,pointWidth,pointHeight,
          pointsPerPixel:Math.round(pointWidth/outDims.width*1000)/1000,data:Buffer.from(out).toString('base64')};
    }
    throw new IosRemoteError('IOS_REMOTE_SCREENSHOT_TOO_LARGE');
  }
}
