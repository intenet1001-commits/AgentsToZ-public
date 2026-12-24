import {createHash,randomUUID} from 'node:crypto';
import {BEEPER_MAX_TTL_MS,BeeperError,beeperId,normalizeBeeperReply,type BeeperAnswer,type BeeperState} from './beeperProtocol';
import {BeeperStore,sameBeeperBinding,type BeeperBinding,type BeeperRecord} from './beeperStore';
export const beeperDigest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameBinding=sameBeeperBinding;
export interface BeeperAuthority {owner:string;validate(targetId:string):void}
export interface BeeperAdapter {
  snapshot(binding:BeeperBinding):Promise<BeeperBinding|null>;
  validateAnswer?(binding:BeeperBinding,answer:BeeperAnswer):Promise<void>;
  /** Must call fence inside the original session's serialized, last input effect gate. No input elsewhere. */
  dispatch(binding:BeeperBinding,answer:BeeperAnswer,responseId:string,fence:(current:BeeperBinding)=>void):Promise<'input-sent'>;
}
/** Only host code that proves it made no input may use this error. An arbitrary rejection is unknown. */
export class BeeperNotWritten extends BeeperError {}
export class BeeperHost {
  constructor(readonly store:BeeperStore,private adapter:BeeperAdapter,private now:()=>number=Date.now){}
  publish(occurrenceId:string,binding:BeeperBinding,ttlMs=15*60_000):BeeperRecord {
    beeperId(occurrenceId);for(const id of [binding.targetId,binding.sessionId,binding.generation])beeperId(id);
    if(!Number.isSafeInteger(binding.inputRevision)||binding.inputRevision<0||!/^[a-f0-9]{64}$/.test(binding.questionHash)||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>BEEPER_MAX_TTL_MS)throw new BeeperError('BEEPER_INVALID');
    const existing=this.store.occurrence(occurrenceId);
    if(existing){if(!sameBinding(existing.binding,binding))throw new BeeperError('BEEPER_OCCURRENCE_CONFLICT');return existing;}
    const now=this.now();return this.store.create({id:randomUUID(),occurrenceId,binding:{...binding},revision:1,state:'pending',createdAt:now,expiresAt:now+ttlMs,responseId:null,responseOwner:null,responseDigest:null});
  }
  private authorized(id:string,authority:BeeperAuthority){const r=this.store.get(beeperId(id));if(!r)throw new BeeperError('BEEPER_NOT_FOUND');beeperId(authority.owner);authority.validate(r.binding.targetId);return r;}
  receipt(id:string,authority:BeeperAuthority){return this.authorized(id,authority);}
  /** Reading/receiving creates no claim, microphone, model connection or task. */
  async inspect(id:string,authority:BeeperAuthority){
    const r=this.authorized(id,authority);if(r.state!=='pending')return r;
    if(r.expiresAt<=this.now())return this.store.transition(id,'pending','expired');
    const current=await this.adapter.snapshot(r.binding);authority.validate(r.binding.targetId);
    return current&&sameBinding(current,r.binding)?this.store.get(id)!:this.store.transition(id,'pending','superseded');
  }
  async reply(value:unknown,authority:BeeperAuthority):Promise<BeeperRecord>{
    const request=normalizeBeeperReply(value),r=this.authorized(request.attentionRequestId,authority);
    const digest=beeperDigest([request.attentionRequestId,request.expectedRevision,request.answer]);
    const previous=this.store.reply(request.responseId);
    if(previous){
      if(previous.owner!==authority.owner||previous.question_id!==r.id||previous.digest!==digest)throw new BeeperError('BEEPER_RESPONSE_CONFLICT');return this.store.get(r.id)!;
    }
    const current=await this.adapter.snapshot(r.binding);authority.validate(r.binding.targetId);
    if(!current||!sameBinding(current,r.binding)){this.store.transition(r.id,'pending','superseded');throw new BeeperError('BEEPER_STALE');}
    await this.adapter.validateAnswer?.(r.binding,request.answer);authority.validate(r.binding.targetId);
    const claim=this.store.claim(r.id,request.expectedRevision,request.responseId,authority.owner,digest,this.now());
    if(claim.duplicate||claim.record.state!=='dispatching')return claim.record;
    let fenced=false;
    try{
      await this.adapter.dispatch(r.binding,request.answer,request.responseId,current=>{
        authority.validate(r.binding.targetId);
        const latest=this.store.get(r.id);
        if(fenced||!latest||latest.state!=='dispatching'||latest.responseId!==request.responseId||latest.expiresAt<=this.now()||!sameBinding(current,r.binding))throw new BeeperNotWritten('BEEPER_STALE');
        fenced=true;
      });
      // An adapter claiming success without the last write fence is not evidence of input.
      if(!fenced)throw new Error('BEEPER_ADAPTER_UNFENCED');
      return this.store.transition(r.id,'dispatching','input-sent');
    }catch(e){
      const state:BeeperState=e instanceof BeeperNotWritten&&!fenced?'superseded':'unknown';
      return this.store.transition(r.id,'dispatching',state);
    }
  }
}
