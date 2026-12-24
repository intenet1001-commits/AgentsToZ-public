import {randomUUID,verify} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {checkAccessProof,exact,type AccessAuthorization,type AccessRequest} from './accessProtocol';
import {b64,demand,Fault,fingerprint,hash,integer,openSealed,publicKey,seal,uuid,type Member} from './protocol';
import {type RegistryStore} from './store';
import {decodeWorkroomActivity,WORKROOM_MAX_AGE_MS,workroomActivityPayload,workroomCollapseID} from '../../../supabase/functions/screen-push/protocol';

export const WORKROOM_PUSH_OPERATIONS=['workroom-push-subscribe','workroom-push-status','workroom-push-targets','workroom-push-publish'] as const;
const SUBSCRIPTION_MS=30*86400_000;
const CLOCK_SKEW_MS=60_000;
const MAX_TARGETS=16;
const HOUR_MS=3600_000;
const QUEUE_KEY='workroom-push-queue';
const MAX_QUEUED_EVENTS=128;

interface PushAddress {token:string;environment:'sandbox'|'production';topic:string}
interface Subscription extends PushAddress {
  generation:string;hostRevision:number;phoneRevision:number;phoneKeyEpoch:number;enabledAt:number;expiresAt:number;
}
interface QueuedEvent {
  communityId:string;hostId:string;hostRevision:number;expiresAt:number;collapseId:string;payload:string;
  pending:{phoneId:string;generation:string}[];
}
export interface CommunityWorkroomNotification extends PushAddress {
  communityId:string;hostId:string;hostRevision:number;phoneId:string;generation:string;
  expiresAt:number;collapseId:string;payload:string;
}
interface WorkroomPushContext {
  store:RegistryStore;stateKey:Buffer;now:number;topics:readonly string[];
  member(id:unknown):Member;
  authorization(member:Member):AccessAuthorization;
  memberIds(communityId:string):readonly string[];
}

function subscriptionKey(hostId:string,phoneId:string):string {return `workroom-push-subscription:${hostId}:${phoneId}`;}

/** Per-Mac consent and advisory delivery. This store grants no Screen, Workroom or remote-stop access. */
export class CommunityWorkroomPush {
  constructor(private readonly c:WorkroomPushContext){}

  private host(member:Member):AccessAuthorization {
    const authorization=this.c.authorization(member);
    demand(authorization.deviceKind==='desktop'&&authorization.capabilities.includes('screen.receive.view'),'WORKROOM_PUSH_RECEIVER_REQUIRED');
    return authorization;
  }

  private phone(member:Member):AccessAuthorization {
    const authorization=this.c.authorization(member);
    demand(authorization.deviceKind==='mobile'&&authorization.capabilities.includes('screen.view'),'WORKROOM_PUSH_PHONE_REQUIRED');
    return authorization;
  }

  private subscription(host:AccessAuthorization,phoneId:string):Subscription|undefined {
    try {
      const m=this.c.member(phoneId),phone=this.phone(m);
      if(phone.communityId!==host.communityId)return;
      const key=subscriptionKey(host.enrollmentId,phoneId),cipher=this.c.store.get<string>(key);
      if(!cipher)return;
      const s=openSealed<Subscription>(cipher,this.c.stateKey,key);
      if(s.expiresAt>this.c.now&&s.hostRevision===host.revision&&s.phoneRevision===phone.revision
        &&s.phoneKeyEpoch===phone.keyEpoch&&this.c.topics.includes(s.topic))return s;
    }catch{/* A removed or ineligible member cannot receive a notice. */}
  }

  private targets(host:AccessAuthorization):{phoneId:string;recipientId:string;subscription:Subscription}[]{
    return this.c.memberIds(host.communityId).flatMap(phoneId=>{
      const subscription=this.subscription(host,phoneId);
      return subscription?[{phoneId,recipientId:fingerprint(this.c.member(phoneId).viewerKey),subscription}]:[];
    });
  }

  execute(r:AccessRequest,member:Member):{key:string;kind:string;payload:unknown} {
    const [,first,second,third]=r.args,{store,now,stateKey}=this.c;
    if(r.op==='workroom-push-subscribe'||r.op==='workroom-push-status'){
      const reading=r.op==='workroom-push-status';
      demand(uuid(first)&&(reading?r.args.length===2:r.args.length===4));
      const phone=this.phone(member),target=this.c.member(first);
      demand(target.communityId===phone.communityId,'OTHER_COMMUNITY');
      const host=this.host(target),key=subscriptionKey(first,phone.enrollmentId),sequenceKey=key+':sequence:'+phone.keyEpoch;
      const previous=store.get<number>(sequenceKey)??0;
      if(reading){
        checkAccessProof(r,phone.publicKey);
        return {key:phone.publicKey,kind:'workroom-push-subscription',payload:this.receipt(first,previous,this.subscription(host,phone.enrollmentId))};
      }
      checkAccessProof(r,member.viewerKey);
      // The last sequence survives unsubscribe and rejects delayed registrations for this same key.
      demand(integer(third)&&third>previous,'WORKROOM_PUSH_SUBSCRIPTION_STALE');
      let active:Subscription|null=null;
      if(second!==null){
        exact(second,['token','environment','topic']);
        const {token,environment,topic}=second;
        demand(typeof token==='string'&&/^(?:[0-9a-f]{2}){32,100}$/.test(token)
          &&(environment==='sandbox'||environment==='production')&&typeof topic==='string'&&this.c.topics.includes(topic),'WORKROOM_PUSH_NOT_CONFIGURED');
        demand(this.subscription(host,phone.enrollmentId)||this.targets(host).length<MAX_TARGETS,'WORKROOM_PUSH_TARGET_LIMIT');
        active={token,environment,topic,generation:randomUUID(),hostRevision:host.revision,phoneRevision:phone.revision,
          phoneKeyEpoch:phone.keyEpoch,enabledAt:now,expiresAt:now+SUBSCRIPTION_MS};
        store.put(key,seal(active,stateKey,key),active.expiresAt);
      }else store.remove(key);
      store.put(sequenceKey,third,now+SUBSCRIPTION_MS+CLOCK_SKEW_MS);
      return {key:member.viewerKey,kind:'workroom-push-subscription',payload:this.receipt(first,third,active??undefined)};
    }

    const host=this.host(member),key=member.hostKey;
    checkAccessProof(r,key);
    demand(this.c.topics.length,'WORKROOM_PUSH_NOT_CONFIGURED');
    if(r.op==='workroom-push-targets'){
      demand(r.args.length===1);
      return {key,kind:'workroom-push-targets',payload:{hostId:host.enrollmentId,
        recipientIds:this.targets(host).map(target=>target.recipientId)}};
    }
    demand(r.op==='workroom-push-publish'&&r.args.length===3);
    const message=b64(first,1536),signature=b64(second,86);
    const macKey=b64(key,87);
    demand(signature.length===64&&verify('sha256',message,{key:publicKey(key).export({format:'pem',type:'spki'}),dsaEncoding:'ieee-p1363'},signature),'INVALID_WORKROOM_EVENT_PROOF');
    let event:ReturnType<typeof decodeWorkroomActivity>;
    try{event=decodeWorkroomActivity(message);}catch{throw new Fault('INVALID_WORKROOM_EVENT');}
    demand(macKey.equals(event.macKey)&&event.macName===member.name,'INVALID_WORKROOM_EVENT_HOST');
    const expiresAt=event.observedAt+WORKROOM_MAX_AGE_MS;
    demand(Math.abs(event.issuedAt-now)<=CLOCK_SKEW_MS&&event.observedAt>0&&event.observedAt<=event.issuedAt+CLOCK_SKEW_MS
      &&expiresAt>now&&event.issuedAt-event.observedAt<=WORKROOM_MAX_AGE_MS,'WORKROOM_EVENT_EXPIRED');
    const recipients=new Set(event.recipients.map(id=>Buffer.from(id).toString('hex')));
    demand(recipients.size>0,'INVALID_WORKROOM_EVENT');
    const pending=this.targets(host).filter(target=>recipients.has(target.recipientId)&&target.subscription.enabledAt<=event.issuedAt)
      .map(({phoneId,subscription})=>({phoneId,generation:subscription.generation}));
    const dedupe=`workroom-push-event-seen:${host.enrollmentId}:${hash(Buffer.from(event.nonce))}`;
    demand(!store.get(dedupe),'WORKROOM_EVENT_REPLAY');
    const rateKey='workroom-push-rate:'+host.enrollmentId;
    const recent=(store.get<number[]>(rateKey)??[]).filter(at=>at>now-HOUR_MS);
    demand(recent.length<30,'WORKROOM_PUSH_RATE_LIMITED');
    store.put(rateKey,[...recent,now],now+HOUR_MS);
    store.put(dedupe,true,expiresAt);
    if(pending.length){
      const eventKey='workroom-push-event:'+r.id,ids=this.liveEventKeys();
      demand(ids.length<MAX_QUEUED_EVENTS,'WORKROOM_PUSH_QUEUE_FULL');
      const queued:QueuedEvent={communityId:host.communityId,hostId:host.enrollmentId,hostRevision:host.revision,expiresAt,
        collapseId:workroomCollapseID(event),payload:workroomActivityPayload(event,message,signature),pending};
      store.put(eventKey,seal(queued,stateKey,eventKey),expiresAt);
      store.put(QUEUE_KEY,[...ids,eventKey]);
    }
    return {key,kind:'workroom-push-queued',payload:{requested:recipients.size,queued:pending.length}};
  }

  private receipt(hostId:string,sequence:number,subscription:Subscription|undefined) {
    return {hostId,sequence,generation:subscription?.generation??null,
      enabledAt:subscription?.enabledAt??null,expiresAt:subscription?.expiresAt??null};
  }

  private liveEventKeys():string[] {
    return (this.c.store.get<string[]>(QUEUE_KEY)??[]).filter(key=>!!this.c.store.get(key));
  }

  private currentHost(communityId:string,hostId:string,revision:number):AccessAuthorization|undefined {
    try{
      const host=this.host(this.c.member(hostId));
      if(host.communityId===communityId&&host.revision===revision)return host;
    }catch{/* A removed or changed sender cannot deliver pending work. */}
  }

  hasNotifications():boolean {return this.liveEventKeys().length>0;}

  takeNotifications(limit:number):CommunityWorkroomNotification[]{
    const {store,stateKey,now}=this.c;
    return store.transaction(()=>{
      const keys=this.liveEventKeys(),jobs:CommunityWorkroomNotification[]=[];
      for(const key of keys){
        if(jobs.length>=limit)break;
        const cipher=store.get<string>(key);
        if(!cipher)continue;
        const event=openSealed<QueuedEvent>(cipher,stateKey,key);
        const host=event.expiresAt>now&&this.currentHost(event.communityId,event.hostId,event.hostRevision);
        if(host){
          const {pending,...delivery}=event;
          while(pending.length&&jobs.length<limit){
            const target=pending.shift()!;
            const s=this.subscription(host,target.phoneId);
            if(s?.generation===target.generation)jobs.push({...delivery,...target,token:s.token,topic:s.topic,environment:s.environment});
          }
          if(pending.length){store.put(key,seal(event,stateKey,key),event.expiresAt);continue;}
        }
        store.remove(key);
      }
      const live=keys.filter(key=>!!store.get(key));
      if(live.length)store.put(QUEUE_KEY,live);
      else store.remove(QUEUE_KEY);
      return jobs;
    });
  }

  notificationCurrent(job:CommunityWorkroomNotification):boolean {
    const host=this.currentHost(job.communityId,job.hostId,job.hostRevision);
    const s=host&&this.subscription(host,job.phoneId);
    return !!s&&s.generation===job.generation&&job.expiresAt>this.c.now;
  }

  removeDeadPush(job:CommunityWorkroomNotification):void {
    if(this.notificationCurrent(job))this.c.store.remove(subscriptionKey(job.hostId,job.phoneId));
  }
}
