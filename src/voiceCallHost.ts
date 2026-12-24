import {BeeperError,beeperId} from './beeperProtocol';
import {BeeperStore} from './beeperStore';
import {initialVoiceCall,normalizeVoiceCallInvitation,reduceVoiceCall,type VoiceCallInvitation,type VoiceCallEvent} from './voiceCallProtocol';
export interface VoiceCallAuthority {
  hostId:string;deviceId:string;
  /** Separate native call.receive opt-in and project grant, checked synchronously at every mutation. */
  validate(invitation:VoiceCallInvitation):void;
}
/** Control ledger only. No constructor/receive/accept operation connects a provider or captures audio. */
export class VoiceCallHost {
  constructor(private store:BeeperStore,private verifyInvitation:(invitation:VoiceCallInvitation)=>void,private now:()=>number=Date.now){}
  private authorize(invitation:VoiceCallInvitation,authority:VoiceCallAuthority){
    if(invitation.hostId!==authority.hostId||invitation.deviceId!==authority.deviceId)throw new BeeperError('CALL_WRONG_DEVICE');
    authority.validate(invitation);
  }
  private pendingQuestion(invitation:VoiceCallInvitation){
    if(invitation.purpose.kind!=='answer-request')return;
    const p=invitation.purpose,q=this.store.get(p.attentionRequestId);
    if(!q||q.state!=='pending'||q.revision!==p.expectedRevision||q.expiresAt<=this.now())throw new BeeperError('CALL_QUESTION_STALE');
  }
  receive(value:unknown,authority:VoiceCallAuthority){
    const invitation=normalizeVoiceCallInvitation(value);this.verifyInvitation(invitation);this.authorize(invitation,authority);
    if(invitation.createdAt>this.now()||invitation.expiresAt<=this.now())throw new BeeperError('CALL_EXPIRED');
    return this.store.createCall(initialVoiceCall(invitation),()=>{this.authorize(invitation,authority);this.pendingQuestion(invitation);});
  }
  receipt(id:string,authority:VoiceCallAuthority){const call=this.store.call(beeperId(id));if(!call)throw new BeeperError('CALL_NOT_FOUND');this.authorize(call.invitation,authority);return call;}
  /** Internal C0 media fence. A packet/credit cannot prepare voice or answer the pending question. */
  mediaGuard(id:string,voiceSessionId:string,authority:VoiceCallAuthority):()=>void {
    beeperId(voiceSessionId);
    const check=()=>{
      const call=this.receipt(id,authority);
      if(call.state!=='active'||call.voiceSessionId!==voiceSessionId||reduceVoiceCall(call,{kind:'tick'},this.now()).state!=='active')throw new BeeperError('CALL_MEDIA_INACTIVE');
      this.pendingQuestion(call.invitation);
    };
    check();return check;
  }
  transition(id:string,revision:number,event:VoiceCallEvent,authority:VoiceCallAuthority){
    const old=this.receipt(id,authority);
    return this.store.updateCall(old.invitation.callId,revision,call=>{
      this.authorize(call.invitation,authority);
      if(event.kind==='accept'||event.kind==='prepare'||event.kind==='connect'||event.kind==='audio-active')this.pendingQuestion(call.invitation);
      return reduceVoiceCall(call,event,this.now());
    });
  }
}
