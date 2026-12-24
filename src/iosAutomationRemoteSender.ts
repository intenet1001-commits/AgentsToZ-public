import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {COMMUNITY_CONTROL_FEATURE_OFF_ERROR,COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from './communityControlFailureText';
import {COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE,COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE} from './opsRequestProtocol';
import {IOS_REMOTE_ERRORS,IOS_REMOTE_LIMITS,IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE,IOS_REMOTE_VERSION,IosRemoteError,isIosRemoteStateChange,
  normalizeIosRemoteReply,toIosRemoteWire,type IosRemoteMcpRequest,type IosRemoteReply} from './iosAutomationRemoteProtocol';

/**
 * The asking side of remote iPhone automation. One MCP call is one community row to the chosen Mac; nothing is
 * retried or re-sent here. Every answer says whether the row reached that Mac:
 * - `delivery:'not-sent'`: refused on this Mac (input, device not in the community). Fix it; the same requestId is safe.
 * - `delivery:'answered'`: the receiver answered; `outcome` is its verdict (done, failed, refused, running, not-found).
 * - `delivery:'unknown'`: no answer came back. `outcome:'unknown'`: it may have run. Use operation receipt with the same
 *   requestId; never send the action again under a new one.
 */
export interface IosRemoteDevice{endpointId:string;deviceId:string;displayName:string;platform?:string|null}
export interface IosRemoteSenderDependencies{
  devices():Promise<{inside:boolean;devices:IosRemoteDevice[]}>;
  call(endpointId:string,request:Record<string,unknown>,timeoutMs:number,expectedTargetDeviceId?:string):Promise<Record<string,unknown>>;
  /** When each requestId was first sent. A resend keeps that time, so a late resend fails the receiver's freshness check. */
  sent:IosRemoteSentLedger;
  now?:()=>number;
}
export interface IosRemoteSentLedger{
  /** The first send's sentAt for this requestId, or a new one recorded now. Throws when the record cannot be read or written. */
  sentAt(requestId:string,now:number):number;
}

/**
 * The sender's record of first-send times (0600, atomic replace). Rows leave by age only (one hour); a full hour or an
 * unreadable file refuses the send instead of forgetting a time, so a resend is never stamped fresh.
 */
export function createIosRemoteSentLedger(file:string):IosRemoteSentLedger{
  let rows:Map<string,number>|null=null;
  const load=()=>{
    if(rows)return rows;
    const next=new Map<string,number>();
    try{
      const v=JSON.parse(readFileSync(file,'utf8'));
      if(v?.version!==1||!Array.isArray(v.rows))throw new IosRemoteError('IOS_REMOTE_LEDGER','이 Mac의 보낸 요청 기록을 읽지 못해 보내지 않았습니다.');
      for(const row of v.rows){
        if(!Array.isArray(row)||typeof row[0]!=='string'||!Number.isSafeInteger(row[1]))throw new IosRemoteError('IOS_REMOTE_LEDGER','이 Mac의 보낸 요청 기록을 읽지 못해 보내지 않았습니다.');
        next.set(row[0],row[1]);
      }
    }catch(error){
      if(error instanceof IosRemoteError)throw error;
      if((error as {code?:string})?.code!=='ENOENT')throw new IosRemoteError('IOS_REMOTE_LEDGER','이 Mac의 보낸 요청 기록을 읽지 못해 보내지 않았습니다.');
    }
    rows=next;return rows;
  };
  return {
    sentAt(requestId,now){
      const map=load();
      for(const [id,at] of map)if(now-at>=IOS_REMOTE_LIMITS.ledgerRetentionMs)map.delete(id);
      const known=map.get(requestId);if(known!==undefined)return known;
      if(map.size>=IOS_REMOTE_LIMITS.ledgerMax)throw new IosRemoteError('IOS_REMOTE_BUSY','이 Mac이 최근 한 시간에 보낸 요청 기록이 가득 찼습니다. 잠시 뒤 다시 보내세요.');
      map.set(requestId,now);
      try{
        mkdirSync(dirname(file),{recursive:true,mode:0o700});
        const temp=`${file}.${process.pid}.tmp`;
        writeFileSync(temp,JSON.stringify({version:1,rows:[...map]}),{mode:0o600});renameSync(temp,file);
      }catch{map.delete(requestId);throw new IosRemoteError('IOS_REMOTE_LEDGER','이 Mac의 보낸 요청 기록을 쓰지 못해 보내지 않았습니다.');}
      return now;
    },
  };
}
export type IosRemoteDelivery='not-sent'|'answered'|'unknown';
export type IosRemoteSenderResult=IosRemoteReply&{delivery:IosRemoteDelivery;device:{endpointId:string;displayName:string}|null};

const NOT_SENT_CODES=new Set(['AGENT_DIALOGUE_CONTROL_TARGET_INVALID','AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY','AGENT_DIALOGUE_CONTROL_SOURCE_CHANGED']);

export function createIosRemoteSender(deps:IosRemoteSenderDependencies){
  const now=()=>(deps.now??Date.now)();
  // The device list, reused briefly so a burst of actions does not ask the community each time.
  let cached:{at:number;value:Promise<{inside:boolean;devices:IosRemoteDevice[]}>}|null=null;
  const devices=()=>{
    if(cached&&now()-cached.at<IOS_REMOTE_LIMITS.deviceCacheMs)return cached.value;
    const value=deps.devices();cached={at:now(),value};
    value.catch(()=>{if(cached?.value===value)cached=null;});
    return value;
  };
  return {
    async request(input:IosRemoteMcpRequest):Promise<IosRemoteSenderResult>{
      const draft=toIosRemoteWire(input,now());
      const early=(code:string,message:string):IosRemoteSenderResult=>
        ({v:IOS_REMOTE_VERSION,outcome:'refused',delivery:'not-sent',...(draft.requestId?{requestId:draft.requestId}:{}),code,message,device:null});
      let listed:{inside:boolean;devices:IosRemoteDevice[]};
      try{listed=await devices();}catch{return early('IOS_REMOTE_TARGET',IOS_REMOTE_ERRORS.IOS_REMOTE_TARGET);}
      const target=listed.inside?listed.devices.find(d=>d.endpointId.toLowerCase()===input.deviceEndpointId):undefined;
      if(!target)return early('IOS_REMOTE_TARGET',IOS_REMOTE_ERRORS.IOS_REMOTE_TARGET);
      if(target.platform&&target.platform!=='darwin')return early('IOS_REMOTE_UNSUPPORTED','그 기기는 Mac이 아닙니다. iPhone UI 자동화는 USB로 iPhone이 연결된 Mac에서만 합니다.');
      // A state change keeps the time of its first send: a resend after the freshness window is refused there, not run late.
      let wire=draft;
      if(typeof draft.sentAt==='number'&&draft.requestId){
        try{wire={...draft,sentAt:deps.sent.sentAt(draft.requestId,draft.sentAt)};}
        catch(error){return early(error instanceof IosRemoteError?error.code:'IOS_REMOTE_LEDGER',error instanceof Error?error.message:IOS_REMOTE_ERRORS.IOS_REMOTE_LEDGER);}
      }
      const stateChange=isIosRemoteStateChange(wire);
      const local=(code:string,message:string,device:IosRemoteSenderResult['device']=null):IosRemoteSenderResult=>
        ({v:IOS_REMOTE_VERSION,outcome:'refused',delivery:'not-sent',...(wire.requestId?{requestId:wire.requestId}:{}),code,message,device});
      const device={endpointId:target.endpointId,displayName:target.displayName};
      const unknown=(why:string):IosRemoteSenderResult=>({v:IOS_REMOTE_VERSION,outcome:'unknown',delivery:'unknown',...(wire.requestId?{requestId:wire.requestId}:{}),
        code:'IOS_REMOTE_OUTCOME_UNKNOWN',message:`${why} ${wire.requestId
          ?stateChange?'iPhone에 닿았는지 알 수 없습니다. operation receipt와 같은 requestId로 확인하세요. 새 requestId로 다시 보내지 마세요.'
            :'읽기 요청이라 iPhone은 바뀌지 않았습니다. 필요하면 새 requestId로 다시 읽으세요.'
          :'status는 다시 읽어도 됩니다.'}`,device});
      let reply:Record<string,unknown>;
      try{reply=await deps.call(target.endpointId,wire as unknown as Record<string,unknown>,IOS_REMOTE_LIMITS.callTimeoutMs,target.deviceId);}
      catch(error){
        const e=error as {code?:unknown;delivery?:unknown;message?:unknown};
        if(e?.delivery==='not-sent'||typeof e?.code==='string'&&NOT_SENT_CODES.has(e.code))
          return local(typeof e.code==='string'?e.code:'IOS_REMOTE_TARGET',typeof e.message==='string'&&e.message?e.message:IOS_REMOTE_ERRORS.IOS_REMOTE_TARGET,device);
        return unknown(typeof e?.message==='string'&&e.message?e.message.slice(0,200):'그 Mac의 답을 받지 못했습니다.');
      }
      if(reply.ok!==true){
        const error=typeof reply.error==='string'?reply.error:'';
        // Answered refusals by fixed sentence: nothing ran there.
        const answered=(code:string,message:string):IosRemoteSenderResult=>({v:IOS_REMOTE_VERSION,outcome:'refused',delivery:'answered',...(wire.requestId?{requestId:wire.requestId}:{}),code,message,device});
        if(error===COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR||error===IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE)return answered('IOS_REMOTE_UNSUPPORTED',IOS_REMOTE_ERRORS.IOS_REMOTE_UNSUPPORTED);
        if(error===COMMUNITY_CONTROL_FEATURE_OFF_ERROR)return answered('IOS_REMOTE_OFF',IOS_REMOTE_ERRORS.IOS_REMOTE_OFF);
        if(error===COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE||error===COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE)return unknown(error);
        // Any other sentence does not prove the request was never admitted.
        return unknown(error.slice(0,200)||IOS_REMOTE_ERRORS.IOS_REMOTE_FAILED);
      }
      try{
        const parsed=normalizeIosRemoteReply((reply.body as Record<string,unknown>|undefined)?.iosRemote,wire.requestId);
        return {...parsed,delivery:'answered',device};
      }catch(error){return unknown(error instanceof IosRemoteError?error.message:IOS_REMOTE_ERRORS.IOS_REMOTE_FAILED);}
    },
  };
}

/**
 * The MCP result: a screenshot travels once, as image content; the text and structured copies carry only its size.
 * Accessibility source stays text.
 */
export function iosRemoteMcpResult(result:Record<string,any>){
  const remote=result?.remote,shot=remote?.screenshot;
  if(!shot||typeof shot.data!=='string')return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result,isError:false};
  const {data,...meta}=shot,visible={...result,remote:{...remote,screenshot:meta}};
  return {content:[{type:'text',text:JSON.stringify(visible)},{type:'image',data,mimeType:meta.mimeType}],structuredContent:visible,isError:false};
}
