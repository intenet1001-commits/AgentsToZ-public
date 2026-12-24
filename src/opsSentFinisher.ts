import {opsSentPhase,ROOM_POLL_SLOW_MS,roomPollDue,type OpsSentLedgerPage,type OpsSentRequest} from './opsSentLedgerModel';

/**
 * Sent OPS requests finish by themselves (2026-11-08, docs/plans/agentstoz-room-always-on-2026-11-08). Before this a request
 * whose other Mac was off, or whose answer was lost, stayed in the 「아젠투지 대화」 window until a person pressed 「같은 요청
 * 확인」 or 「같은 요청 다시 보내기」. The sidecar now does exactly those two actions on its own — the same dispatch, the
 * same request ID, never a new one:
 * - `not-sent` for a passing reason (the other Mac was not reachable): send it again, same ID and text.
 * - `sending`, `unknown`, `pending`: read its status, same ID. A request whose outcome is unknown is never sent again here.
 * - `not-found`: the receiver said it holds no task for this ID, read after the failed attempt and past every window in
 *   which that attempt could still have been taken. Then it is sent again, same ID. The receiving OPS keeps one task per
 *   (sender, requestId) and returns that task's receipt for the same text, so even a late copy never runs twice.
 * Only rows written by a build that promised this (`followUp`) are touched, and only for a day: a request someone sent
 * last week is not suddenly delivered because its Mac came back.
 */
export const OPS_SENT_FOLLOW_UP_WINDOW_MS=24*60*60_000;
/** A `sending` row this young may still be in its first call from the window, the phone or an AI. */
export const OPS_SENT_SENDING_GRACE_MS=60_000;
/**
 * A 「없음」 read counts toward a resend only this long after the failed attempt: past the relay's 30-second admission
 * window (src/authenticatedCommunityTransport.ts `control-inbox`) and the database mailbox's ten minutes.
 */
export const OPS_SENT_NOT_FOUND_MARGIN_MS=11*60_000;
/** Refusals before anything left this Mac that pass by themselves: the other Mac or the relay was not reachable just then. */
export const OPS_SENT_PASSING_NOT_SENT:ReadonlySet<string>=new Set(['AGENT_DIALOGUE_CONTROL_UNREACHED','COMMUNITY_PEER_OFFLINE',
  'COMMUNITY_HANDSHAKE_TIMEOUT','COMMUNITY_CONNECTION_ENDED','COMMUNITY_CONTROL_BUSY','COMMUNITY_RELAY_UNREACHABLE',
  'COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE']);

export type OpsSentFollowUpAction='submit'|'status';
/** What may be done for this row now, by its phase alone. */
export function opsSentFollowUp(row:OpsSentRequest,now:number):OpsSentFollowUpAction|null{
  if(row.followUp!==true||!row.text||now-row.createdAt>OPS_SENT_FOLLOW_UP_WINDOW_MS)return null;
  switch(opsSentPhase(row)){
    case 'not-sent':return row.failure&&OPS_SENT_PASSING_NOT_SENT.has(row.failure.code)?'submit':null;
    // No recorded failure: the attempt that read 「없음」 may itself still be in flight. Keep reading, never send.
    case 'not-found':return row.failure&&row.check&&row.check.at-row.failure.at>=OPS_SENT_NOT_FOUND_MARGIN_MS?'submit':'status';
    case 'sending':return now-row.updatedAt>=OPS_SENT_SENDING_GRACE_MS?'status':null;
    case 'unknown':case 'pending':return 'status';
    default:return null;
  }
}

export interface OpsSentFinisherDependencies {
  list():Promise<OpsSentLedgerPage>;
  /** One row per device (src/communityDeviceRows.ts); `deviceId` finds a device whose endpoint changed since the send. */
  devices():Promise<{inside:boolean;devices:readonly {endpointId:string;deviceId?:string}[]}>;
  /** The one OPS dispatch every surface uses; it writes the ledger before sending and records what came back. */
  dispatch(request:Record<string,unknown>):Promise<unknown>;
  /** Trusted read of one admitted request, already filtered by the caller's pairing. */
  readPending?(request:OpsSentRequest,active:()=>boolean):Promise<unknown>;
  now?():number;
  log?(line:string):void;
  /** The seat number of the device a row went to (「3호」), for its log lines (2026-12-06, F2); never a name or ID. */
  seatOf?(deviceId:string):string|null;
}
export interface OpsSentFinisherLimits {perTick:number;firstDelayMs:number;maxDelayMs:number}
export const OPS_SENT_FINISHER_LIMITS:OpsSentFinisherLimits={perTick:4,firstDelayMs:15_000,maxDelayMs:5*60_000};

/**
 * Where a row is followed now. The receiver keeps one task per (its OPS scope, the sender's device, request ID) and its
 * scope does not include its endpoint, so a device that came back under a new endpoint is read there, under the same ID
 * (2026-11-08; before, its rows were skipped until a person pressed a button). Only a 「없음」 resend stays at the
 * endpoint that answered 「없음」: on a new one it is read first, and the window keeps the person's same-ID resend.
 */
export function opsSentFollowUpTarget(row:OpsSentRequest,action:OpsSentFollowUpAction,devices:readonly {endpointId:string;deviceId?:string}[]):
  {endpointId:string;action:OpsSentFollowUpAction;skip:null}|{skip:'device not listed'|'endpoint changed → status only';endpointId:string|null;action:OpsSentFollowUpAction|null}{
  const current=devices.find(d=>d.deviceId===row.deviceId)??devices.find(d=>!d.deviceId&&d.endpointId===row.endpointId);
  if(!current)return {skip:'device not listed',endpointId:null,action:null};
  if(current.endpointId!==row.endpointId&&action==='submit'&&opsSentPhase(row)==='not-found')
    return {skip:'endpoint changed → status only',endpointId:current.endpointId,action:'status'};
  return {endpointId:current.endpointId,action,skip:null};
}

/** One tick at a time; per row a backoff that restarts when the row's phase changes. Nothing is stored: a restart begins again. */
export class OpsSentFinisher {
  private busy=false;
  private next=new Map<string,{phase:string;attempts:number;at:number;lastStatusAt?:number}>();
  private inFlight=new Set<string>();
  private started:number[]=[];
  /** The last skip reason logged per row: a row a device's absence holds back is said once, not every 15 s. */
  private skipped=new Map<string,string>();
  private limits:OpsSentFinisherLimits;
  constructor(private readonly deps:OpsSentFinisherDependencies,limits:Partial<OpsSentFinisherLimits>={}){this.limits={...OPS_SENT_FINISHER_LIMITS,...limits};}
  /** ` seat=3호` when the row's device has a seat: 434f0cf7 was resent 207 times on 12-03 and the log could not say to which Mac. */
  private seat(row:OpsSentRequest):string{
    let seat:string|null=null;try{seat=this.deps.seatOf?.(row.deviceId)??null;}catch{seat=null;}
    return seat&&/^[1-9][0-9]?호$/.test(seat)?` seat=${seat}`:'';
  }
  private begin(requestId:string,now:number){
    if(this.inFlight.has(requestId))return false;
    this.started=this.started.filter(at=>at<=now&&now-at<this.limits.firstDelayMs);
    if(this.started.length>=this.limits.perTick||this.inFlight.size>=this.limits.perTick)return false;
    this.inFlight.add(requestId);
    this.started.push(now);
    return true;
  }
  /** A visible phone room may check one admitted request sooner than the unattended backoff. */
  async observePending(rows:readonly OpsSentRequest[],active:()=>boolean):Promise<boolean>{
    if(!this.deps.readPending||!active())return false;
    const now=(this.deps.now??Date.now)();
    const row=rows.find(request=>opsSentPhase(request)==='pending'&&opsSentFollowUp(request,now)==='status'
      &&!this.inFlight.has(request.requestId)&&roomPollDue(request.createdAt,now,this.next.get(request.requestId)?.lastStatusAt,
        request.check?.outcome==='not-sent'?request.check.at:null));
    if(!row||!this.begin(row.requestId,now))return false;
    const prior=this.next.get(row.requestId);
    this.next.set(row.requestId,{phase:'pending',attempts:prior?.phase==='pending'?prior.attempts:0,
      at:Math.max(prior?.at??0,now+this.limits.firstDelayMs),lastStatusAt:now});
    try{await this.deps.readPending(row,active);return active();}
    catch{return false;}
    finally{this.inFlight.delete(row.requestId);}
  }
  async tick():Promise<{acted:number}>{
    if(this.busy)return {acted:0};this.busy=true;
    try{
      const now=(this.deps.now??Date.now)();
      const rows=(await this.deps.list()).requests.filter(row=>opsSentFollowUp(row,now)!==null).sort((a,b)=>a.createdAt-b.createdAt);
      const ids=new Set(rows.map(row=>row.requestId));
      for(const [id,prior] of this.next)if(!ids.has(id)&&!this.inFlight.has(id)&&now-(prior.lastStatusAt??0)>=ROOM_POLL_SLOW_MS)this.next.delete(id);
      for(const id of this.skipped.keys())if(!ids.has(id))this.skipped.delete(id);
      if(!rows.length)return {acted:0};
      const devices=await this.deps.devices();if(!devices.inside)return {acted:0};
      let acted=0;
      for(const row of rows){
        if(acted>=this.limits.perTick)break;
        const target=opsSentFollowUpTarget(row,opsSentFollowUp(row,now)!,devices.devices);
        if(target.skip&&this.skipped.get(row.requestId)!==target.skip){
          this.skipped.set(row.requestId,target.skip);this.deps.log?.(`[OpsFollowUp] skip ${row.requestId.slice(0,8)}: ${target.skip}${this.seat(row)}`);
        }else if(!target.skip)this.skipped.delete(row.requestId);
        // A device that left the community is not followed; the window still offers the same-ID buttons.
        if(target.endpointId===null||target.action===null)continue;
        const {endpointId,action}=target;
        const phase=opsSentPhase(row),prior=this.next.get(row.requestId);
        if(prior&&prior.phase===phase&&prior.at>now)continue;
        if(!this.begin(row.requestId,now))continue;
        const attempts=prior&&prior.phase===phase?prior.attempts+1:1;
        this.next.set(row.requestId,{phase,attempts,at:now+Math.min(this.limits.maxDelayMs,this.limits.firstDelayMs*2**(attempts-1)),
          lastStatusAt:action==='status'?now:prior?.lastStatusAt});
        acted++;
        let outcome='ok';
        try{await this.deps.dispatch(action==='submit'?{operation:'submit',endpointId,requestId:row.requestId,text:row.text}
          :{operation:'status',endpointId,requestId:row.requestId});}
        catch(error){const code=(error as {code?:unknown})?.code;outcome=typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(code)?code:'FAILED';}
        finally{this.inFlight.delete(row.requestId);}
        // IDs are cut and no text is logged: enough to follow one request across two Macs' logs. A long task's quiet
        // status reads are said once per phase.
        if(action==='submit'||attempts===1||outcome!=='ok')this.deps.log?.(`[OpsFollowUp] ${action} ${row.requestId.slice(0,8)} after ${phase} (attempt ${attempts}): ${outcome}${this.seat(row)}`);
      }
      return {acted};
    }finally{this.busy=false;}
  }
}
