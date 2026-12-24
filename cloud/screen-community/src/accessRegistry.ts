import {randomUUID,randomBytes,type KeyObject} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {Fault,demand,uuid,integer,hash,publicKey,fingerprint,seal,openSealed,type Member,MAX_MEMBERS} from './protocol';
import {type RegistryStore} from './store';
import {accessPlan,accessPlanBytes,accessChallenge,accessSigned,accessNoticeSigned,readAccessRequest,checkAccessProof,capabilities,verifyAccessEnvelope,exact,autoJoinOwnerBytes,checkAutoJoinOwner,
  ACCESS_IDLE_MS,ACCESS_LEASE_MS,ACCESS_PLAN_MS,accessPurposeAllowed,accessRelayRoleAllowed,mobileRelayPurpose,RELAY_PURPOSES,type AccessPlan,type AccessRequest,type AccessEnvelope,
  type AccessAuthorization,type AccessUseSession,type AccessRelayTicket,type RelayPurpose} from './accessProtocol';

import {CommunityScreenSafety,SAFETY_OPERATIONS,type SafetyNotification} from './screenSafety';
import {CommunityWorkroomPush,WORKROOM_PUSH_OPERATIONS} from './workroomPush';
import {accessManagementDigest,type AccessManagementIntent} from './accessManagement';
import {CommunityOwnerRecovery,OWNER_RECOVERY_OPERATIONS} from './ownerRecovery';
import {ENROLLMENT_MODES,enrollmentSetting,enrollmentSettingKey,spendEnrollmentBudget,type EnrollmentMode,type EnrollmentSetting} from './enrollmentGate';
import {PHONE_INVITE_CAPABILITIES,PHONE_INVITE_MS,checkPhoneInviteProof,phoneInviteAttestationHash,phoneInviteBinding,phoneInviteRedemption} from './phoneInvite';

interface Community {id:string;profileId:string;name:string;revision:number;memberIds:string[]}
interface PendingPlan {id:string;communityId:string;plan:AccessPlan;digest:string;expiresAt:number;enrollmentId:string|null}
interface Policy {plan:AccessPlan;enrollmentId:string;revision:number}
interface Review {admin:string;planId:string;digest:string;revision:number;challenge:string;expiresAt:number;management?:AccessManagementIntent}
interface Session {id:string;communityId:string;enrollmentId:string;publicKey:string;capabilities:AccessPlan['capabilities'];sequence:number;lastHumanAt:number;expiresAt:number;closed:boolean;revision:number}
interface AccessPushSubscription {token:string;environment:'sandbox'|'production';topic:string}
export interface CommunityAccessNotification extends AccessPushSubscription {planId:string;communityId:string;digest:string;recipientId:string;recipientKeyEpoch:number;subscriptionGeneration?:string;expiresAt:number;notice:AccessEnvelope}
interface PhoneInviteOwner {id:string;communityId:string;keyEpoch:number;policyRevision:number|null;enrollmentModeRevision:number}
interface PreapprovedPhoneInvite {owner:PhoneInviteOwner;caps:AccessPlan['capabilities'];firstPhoneAdmin:boolean;expiresAt:number;used:boolean}
interface PhoneInviteReceipt {owner:PhoneInviteOwner;target?:{id:string;revision:number;keyEpoch:number};inviteExpiresAt:number}
interface Receipt {key:string;recoveryKey:string;actor:string|null;hash:string;cipher:string;expiresAt:number;phoneInvite?:PhoneInviteReceipt}
/** Turned on by the deployment for one community profile; a member's join-revoke suspends it until `generation` changes. */
export interface CommunityAutoJoinConfig {profileId:string;generation:string}
/** What the Worker consumed at the backend before `handle`: one ticket for exactly this profile and plan digest. */
export interface CommunityJoinTicket {ticketId:string;profileId:string;digest:string}
interface JoinRecord {id:string;enrollmentId:string;name:string;change:'joined'|'updated';at:number;phoneInviteOwner?:PhoneInviteOwner;phoneInviteTargetRevision?:number}
interface JoinQueued {communityId:string;id:string;enrollmentId:string;expiresAt:number}
/** An admin's one-use invitation to ask to join; the first plan that uses it keeps it until it expires. Stored under the token's hash. */
interface EnrollmentInvite {communityId:string;expiresAt:number;issuedBy:string;digest:string|null;hostKey:string|null}
const ENROLLMENT_INVITES_LIVE=32;
export type PhoneInviteAttestationVerifier=(keyId:unknown,object:unknown,clientDataHash:Buffer,now:number)=>void;
export interface CommunityJoinNotification extends AccessPushSubscription {joinId:string;communityId:string;recipientId:string;recipientKeyEpoch:number;subscriptionGeneration?:string;expiresAt:number}
/** How long a join stays in `join-notices` and can be undone with `join-revoke`. */
export const COMMUNITY_JOIN_NOTICE_MS=7*86400_000;
const JOIN_PUSH_MS=86400_000;

function sameAuthenticationPolicy(prior:Pick<AccessPlan,'version'|'authenticationPolicy'>,next:AccessPlan):boolean {
  return prior.version===next.version&&prior.authenticationPolicy===next.authenticationPolicy;
}
function desktopTrustUpdatePreservesIdentity(prior:AccessPlan,next:AccessPlan):boolean {
  const combined=next.capabilities.some(cap=>cap==='computer-use.agent-settings'||cap==='computer-use.browser');
  const addingControl=prior.controlKey===null&&next.controlKey!==null&&combined;
  return sameAuthenticationPolicy(prior,next)&&prior.kind==='desktop'&&next.kind==='desktop'&&next.capabilities.includes('screen.desktop-trust')
    &&prior.profileId===next.profileId&&prior.deviceId===next.deviceId&&prior.hostKey===next.hostKey&&prior.biometricKey===next.biometricKey&&prior.operationKey===next.operationKey
    &&(prior.controlKey===next.controlKey||addingControl)
    &&(prior.agentDeviceId===next.agentDeviceId||prior.agentDeviceId===null&&addingControl);
}

/** Shares only the existing issuer/member registry. Product memories, jobs and conversations are not moved here. */
export class CommunityAccessRegistry {
  constructor(private readonly store:RegistryStore,private readonly issuer:KeyObject,private readonly issuerPublic:string,
    private readonly stateKey:Buffer,private readonly clock=Date.now,private readonly allowedPushTopics:readonly string[]=[],private readonly safetyPushConfigured=false,
    private readonly autoJoin:CommunityAutoJoinConfig|null=null,private readonly phoneAttestation?:PhoneInviteAttestationVerifier){demand(stateKey.length===32,'ISSUER_NOT_CONFIGURED');demand(autoJoin===null||uuid(autoJoin.profileId)&&/^[A-Za-z0-9._-]{1,64}$/.test(autoJoin.generation),'ISSUER_NOT_CONFIGURED');}
  screenSafety(now=this.clock()):CommunityScreenSafety {
    return new CommunityScreenSafety({store:this.store,issuer:this.issuer,stateKey:this.stateKey,now,topics:this.allowedPushTopics,pushConfigured:this.safetyPushConfigured,
      member:id=>this.member(id),policy:m=>this.policy(m),community:id=>this.community(id),authorization:(m,p,at)=>this.authorization(m,p,at),
      liveSession:(id,m,p)=>this.liveSession(id,m,p),useSession:(session,at)=>this.useSession(session,at)});
  }
  workroomPush(now=this.clock()):CommunityWorkroomPush {
    return new CommunityWorkroomPush({store:this.store,stateKey:this.stateKey,now,
      topics:this.safetyPushConfigured?this.allowedPushTopics:[],member:id=>this.member(id),
      authorization:m=>this.authorization(m,this.policy(m),now),memberIds:id=>this.community(id).memberIds});
  }
  private ownerRecovery(now=this.clock()):CommunityOwnerRecovery {
    return new CommunityOwnerRecovery({store:this.store,issuer:this.issuer,stateKey:this.stateKey,now,
      member:id=>this.member(id),policy:m=>this.policy(m),community:id=>this.community(id),authorization:(m,p,at)=>this.authorization(m,p,at)});
  }
  private pushSubscription(m:Member,now=this.clock()):(AccessPushSubscription&{subscriptionGeneration?:string})|undefined {
    const safety=this.screenSafety(now).subscription(m);
    if(safety)return {token:safety.token,environment:safety.environment,topic:safety.topic,subscriptionGeneration:safety.generation};
    const cipher=this.store.get<string>('push:'+m.enrollmentId);return cipher?openSealed<AccessPushSubscription>(cipher,this.stateKey,m.enrollmentId):undefined;
  }
  /**
   * An `auto-join` not answered yet needs one backend ticket: this returns it after every check that needs no backend, so the
   * Worker consumes a ticket only for a request that can succeed. Null for every other request and for a replay (its
   * receipt answers it). A refusal is returned as the signed error envelope.
   */
  autoJoinTicket(value:unknown):{ticket:CommunityJoinTicket|null}|{status:number;envelope:AccessEnvelope}{
    let r:AccessRequest|undefined;
    try{
      r=readAccessRequest(value,this.clock());if(r.op!=='auto-join')return {ticket:null};const request=r;
      return this.store.transaction(()=>{
        if(this.store.get<Receipt>(`access-receipt:${request.id}`))return {ticket:null};
        const now=this.clock(),{c,ticket}=this.autoJoinCheck(request);
        // Bounds the backend calls a valid key holder can cause; failed proofs above never reach this.
        const key=`access-auto-join-attempt:${c.id}:${Math.floor(now/60_000)}`,count=this.store.get<number>(key)??0;
        demand(count<12,'RATE_LIMITED');this.store.put(key,count+1,now+120_000);
        return {ticket};
      });
    }catch(error){return this.refusal(r,error);}
  }
  /** The signed error answer for a request the Worker refused around `handle` (for example its ticket was already used). */
  /**
   * A refusal before anything executed. 400 like every other v2 refusal: the Viewer (CommunityAccessHTTP) reads only 200 and
   * 400 as a definite answer, and a definite «not admitted» lets it ask for approval instead of holding an unknown outcome.
   */
  refuse(value:unknown,code:string,status=400):{status:number;envelope:AccessEnvelope}{
    let r:AccessRequest|undefined;try{r=readAccessRequest(value,this.clock());}catch{}
    return this.refusal(r,new Fault(code,status));
  }
  private refusal(r:AccessRequest|undefined,error:unknown):{status:number;envelope:AccessEnvelope}{
    const fault=error instanceof Fault?error:new Fault('SERVICE_UNAVAILABLE',503);
    return {status:fault.status,envelope:accessSigned('error',r?.id??null,this.clock(),{code:fault.code},this.issuer)};
  }
  handle(value:unknown,bucket:string,verified?:CommunityJoinTicket):{status:number;envelope:AccessEnvelope}{
    let r:AccessRequest|undefined;
    try{
      r=readAccessRequest(value,this.clock());
      this.store.transaction(()=>{this.store.collect(this.clock());const key=`access-rate:${hash(bucket)}:${Math.floor(this.clock()/60_000)}`,count=(this.store.get<number>(key)??0)+1;
        demand(count<=600,'RATE_LIMITED');this.store.put(key,count,this.clock()+120_000);});
      return {status:200,envelope:this.store.transaction(()=>this.execute(r!,verified))};
    }catch(error){return this.refusal(r,error);}
  }
  /** The outbox is bounded and claimed once. Delivery failure never changes a committed registration result. */
  takeNotifications(limit=4):CommunityAccessNotification[] {
    demand(integer(limit)&&limit<=4);if(limit===0)return [];
    return this.store.transaction(()=>{
      const now=this.clock(),jobs:CommunityAccessNotification[]=[];
      for(const id of (this.store.get<string[]>('access-notification-queue')??[]).slice(-32)){
        const p=this.store.get<PendingPlan>(`access-plan:${id}`);if(!p||p.expiresAt<=now||p.enrollmentId)continue;
        const c=this.community(p.communityId);
        for(const recipientId of c.memberIds){
          if(jobs.length===limit)return jobs;
          const m=this.store.get<Member>(`member:${recipientId}`),claim=`access-notified:${p.id}:${recipientId}`;
          if(!m||m.communityId!==c.id||m.revokedAt!==null||!m.admin||this.store.get(claim))continue;
          const subscription=this.pushSubscription(m,now);if(!subscription)continue;
          if(!this.allowedPushTopics.includes(subscription.topic))continue;
          this.store.put(claim,true,p.expiresAt);
          jobs.push({...subscription,planId:p.id,communityId:c.id,digest:p.digest,recipientId,recipientKeyEpoch:m.keyEpoch,expiresAt:p.expiresAt,
            notice:accessNoticeSigned(p.id,c.id,c.profileId,p.digest,now,p.expiresAt,this.issuer)});
        }
      }
      return jobs;
    });
  }
  hasNotifications():boolean {
    const now=this.clock();
    for(const id of (this.store.get<string[]>('access-notification-queue')??[]).slice(-32)){
      const p=this.store.get<PendingPlan>(`access-plan:${id}`);if(!p||p.expiresAt<=now||p.enrollmentId)continue;
      const c=this.community(p.communityId);
      for(const recipientId of c.memberIds){
        const m=this.store.get<Member>(`member:${recipientId}`);
        if(!m||m.communityId!==c.id||m.revokedAt!==null||!m.admin||this.store.get(`access-notified:${p.id}:${recipientId}`))continue;
        const subscription=this.pushSubscription(m,now);if(subscription&&this.allowedPushTopics.includes(subscription.topic))return true;
      }
    }
    return false;
  }
  notificationCurrent(job:CommunityAccessNotification):boolean {
    const now=this.clock(),p=this.store.get<PendingPlan>(`access-plan:${job.planId}`),m=this.store.get<Member>(`member:${job.recipientId}`);
    if(!p||p.enrollmentId||p.expiresAt<=now||p.communityId!==job.communityId||p.digest!==job.digest||!m||m.communityId!==job.communityId||m.revokedAt!==null||!m.admin||m.keyEpoch!==job.recipientKeyEpoch||!this.allowedPushTopics.includes(job.topic))return false;
    const current=this.pushSubscription(m,now);if(!current||current.subscriptionGeneration!==job.subscriptionGeneration)return false;
    return current.token===job.token&&current.topic===job.topic&&current.environment===job.environment;
  }
  removeDeadPush(job:Pick<CommunityAccessNotification,'recipientId'|'subscriptionGeneration'|'token'|'topic'|'environment'>):void {
    this.store.transaction(()=>{
      if(job.subscriptionGeneration){this.screenSafety().removeDeadPush({...job,subscriptionGeneration:job.subscriptionGeneration});return;}
      const cipher=this.store.get<string>(`push:${job.recipientId}`);if(!cipher)return;
      const current=openSealed<AccessPushSubscription>(cipher,this.stateKey,job.recipientId);
      if(current.token===job.token&&current.topic===job.topic&&current.environment===job.environment)this.store.remove(`push:${job.recipientId}`);
    });
  }
  /** Every auto-join check that needs no backend; `execute` repeats it inside its own transaction. */
  private autoJoinCheck(r:AccessRequest):{plan:AccessPlan;digest:string;c:Community;ticket:CommunityJoinTicket}{
    const a=r.args;demand(r.actor===null&&a.length===3);const plan=accessPlan(a[0]);checkAccessProof(r,plan.hostKey);
    const c=this.community(this.store.get<string>('bootstrap-completed'));demand(c.profileId===plan.profileId,'OTHER_COMMUNITY');
    demand(this.autoJoinState(c)!=='off','AUTO_JOIN_OFF');demand(this.autoJoinState(c)==='on','AUTO_JOIN_SUSPENDED');
    demand(plan.kind==='desktop','AUTO_JOIN_DESKTOP_ONLY');
    const ticketId=a[1];if(!uuid(ticketId))throw new Fault('JOIN_TICKET_INVALID');
    const digest=hash(accessPlanBytes(plan));
    checkAutoJoinOwner(autoJoinOwnerBytes(r.id,r.nonce,plan.profileId,digest,ticketId),a[2],plan.biometricKey);
    return {plan,digest,c,ticket:{ticketId,profileId:plan.profileId,digest}};
  }
  private autoJoinState(c:Community):'off'|'on'|'suspended'{
    if(!this.autoJoin||this.autoJoin.profileId!==c.profileId)return 'off';
    return this.store.get<string>(`access-auto-join-suspended:${c.id}`)===this.autoJoin.generation?'suspended':'on';
  }
  /** A supplied invitation must be live and unused, or already held by this same plan and key; in any mode it is never ignored. */
  private useEnrollmentInvite(c:Community,token:unknown,digest:string,hostKey:string,now:number):void{
    demand(typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token),'ENROLLMENT_INVITE_INVALID');
    const key=`access-invite:${hash(token)}`,invite=this.store.get<EnrollmentInvite>(key);
    demand(invite&&invite.communityId===c.id&&invite.expiresAt>now&&(invite.digest===null||invite.digest===digest&&invite.hostKey===hostKey),'ENROLLMENT_INVITE_INVALID');
    this.store.put(key,{...invite,digest,hostKey} satisfies EnrollmentInvite,invite.expiresAt);
  }
  private phoneInviteOwner(m:Member,c:Community):PhoneInviteOwner {
    demand(m.revokedAt===null&&m.admin&&m.platform==='mac'&&m.communityId===c.id,'PHONE_INVITE_APPROVER_REQUIRED');
    const p=this.store.get<Policy>(`access-policy:${m.enrollmentId}`);
    if(p)demand(this.policy(m).plan.version===1,'BIOMETRIC_POLICY_REQUIRED');
    return {id:m.enrollmentId,communityId:c.id,keyEpoch:m.keyEpoch,policyRevision:p?.revision??null,enrollmentModeRevision:enrollmentSetting(this.store,c.id).revision};
  }
  private checkedPhoneInviteOwner(expected:PhoneInviteOwner):Member {
    const m=this.member(expected.id),current=this.phoneInviteOwner(m,this.community(expected.communityId));
    demand(current.keyEpoch===expected.keyEpoch&&current.policyRevision===expected.policyRevision&&current.enrollmentModeRevision===expected.enrollmentModeRevision,'PHONE_INVITE_CONTEXT_CHANGED');
    return m;
  }
  private phoneAdminAvailable(c:Community):boolean {
    return !c.memberIds.some(id=>{const member=this.store.get<Member>(`member:${id}`);return member?.revokedAt===null&&member.platform==='ios'&&member.admin;});
  }
  private checkPhoneInviteReceipt(record:PhoneInviteReceipt|undefined,now:number):void {
    if(!record)return;
    this.checkedPhoneInviteOwner(record.owner);
    if(!record.target){demand(record.inviteExpiresAt>now,'PHONE_INVITE_EXPIRED');return;}
    const target=this.member(record.target.id),policy=this.policy(target);
    demand(target.communityId===record.owner.communityId&&target.keyEpoch===record.target.keyEpoch&&policy.revision===record.target.revision,'PHONE_INVITE_CONTEXT_CHANGED');
  }
  private redeemPhoneInvite(c:Community,plan:AccessPlan,value:unknown,now:number,r:AccessRequest):{authorization:AccessAuthorization;session:AccessUseSession;receipt:PhoneInviteReceipt} {
    const proof=phoneInviteRedemption(value),key=`access-phone-invite:${proof.inviteHash}`,invite=this.store.get<PreapprovedPhoneInvite>(key);
    demand(invite&&!invite.used&&invite.owner.communityId===c.id&&invite.expiresAt>now,'PHONE_INVITE_INVALID');
    const owner=this.checkedPhoneInviteOwner(invite.owner);
    demand(plan.kind==='mobile'&&plan.version===1&&plan.capabilities.includes('screen.view')&&plan.capabilities.every(cap=>invite.caps.includes(cap)),'PHONE_INVITE_CAPABILITY_DENIED');
    demand(!proof.administrator||invite.firstPhoneAdmin&&this.phoneAdminAvailable(c),'PHONE_INVITE_MANAGEMENT_DENIED');
    this.managementTarget(c,plan,owner);
    demand(!c.memberIds.some(id=>{const member=this.store.get<Member>(`member:${id}`);return member&&(member.deviceId===plan.deviceId||[member.hostKey,member.viewerKey].some(k=>[plan.hostKey,plan.biometricKey,plan.operationKey].includes(k)));}),'PHONE_INVITE_IDENTITY_ALREADY_KNOWN');
    demand(![plan.hostKey,plan.biometricKey,plan.operationKey].includes(proof.sessionPublicKey),'KEYS_MUST_DIFFER');
    const binding=phoneInviteBinding(c.id,proof.inviteHash,proof.administrator,plan,proof.sessionPublicKey),phoneProof=checkPhoneInviteProof(binding,proof.phoneProof,plan);
    demand(this.phoneAttestation,'PHONE_INVITE_UNAVAILABLE');
    this.phoneAttestation(proof.keyId,proof.object,phoneInviteAttestationHash(binding,phoneProof),now);
    const {target,policy}=this.admit(c,plan,undefined,now);
    if(proof.administrator){target.admin=true;this.store.put(`member:${target.enrollmentId}`,target);}
    this.store.put(`access-phone-invite-member:${target.enrollmentId}`,true);
    this.store.put(key,{...invite,used:true},invite.expiresAt);
    this.recordJoin(c,{id:r.id,enrollmentId:target.enrollmentId,name:plan.name,change:'joined',at:now,phoneInviteOwner:invite.owner,phoneInviteTargetRevision:policy.revision});
    const session:Session={id:r.id,communityId:c.id,enrollmentId:target.enrollmentId,publicKey:proof.sessionPublicKey,
      capabilities:plan.capabilities,sequence:0,lastHumanAt:now,expiresAt:now+ACCESS_IDLE_MS,closed:false,revision:policy.revision};
    this.store.put(`access-session:${r.id}`,session,session.expiresAt+ACCESS_PLAN_MS);
    this.store.put(`access-current-session:${target.enrollmentId}`,r.id,session.expiresAt+ACCESS_PLAN_MS);
    return {authorization:this.authorization(target,policy,now),session:this.useSession(session,now),
      receipt:{owner:invite.owner,inviteExpiresAt:invite.expiresAt,target:{id:target.enrollmentId,revision:policy.revision,keyEpoch:target.keyEpoch}}};
  }
  private joinLog(c:Community,now:number):JoinRecord[]{
    return (this.store.get<JoinRecord[]>(`access-join-log:${c.id}`)??[]).filter(x=>x.at>now-COMMUNITY_JOIN_NOTICE_MS);
  }
  private recordJoin(c:Community,record:JoinRecord):void{
    this.store.put(`access-join-log:${c.id}`,[...this.joinLog(c,record.at),record].slice(-64));
    const queue=(this.store.get<JoinQueued[]>('access-join-queue')??[]).filter(q=>q.expiresAt>record.at);
    this.store.put('access-join-queue',[...queue,{communityId:c.id,id:record.id,enrollmentId:record.enrollmentId,expiresAt:record.at+JOIN_PUSH_MS}].slice(-32));
  }
  /** An admin may remove any auto-joined plain member; another member only one that first joined after it. */
  private joinRevocable(target:Member|undefined,actor:Member):target is Member{
    if(!target||target.revokedAt!==null||target.communityId!==actor.communityId||target.enrollmentId===actor.enrollmentId)return false;
    if(!target.admin)return actor.admin||target.joinedAt>actor.joinedAt;
    if(!actor.admin||actor.platform!=='mac'||target.platform!=='ios')return false;
    return this.joinLog(this.community(actor.communityId),this.clock()).some(record=>{
      if(record.enrollmentId!==target.enrollmentId||record.phoneInviteOwner?.id!==actor.enrollmentId)return false;
      try{return this.checkedPhoneInviteOwner(record.phoneInviteOwner).enrollmentId===actor.enrollmentId
        &&this.policy(target).revision===record.phoneInviteTargetRevision;}catch{return false;}
    });
  }
  private joinNotices(c:Community,actor:Member,now:number){
    return {communityId:c.id,autoJoin:this.autoJoinState(c),notices:this.joinLog(c,now).reverse().map(x=>{
      const target=this.store.get<Member>(`member:${x.enrollmentId}`);
      return {joinId:x.id,enrollmentId:x.enrollmentId,name:x.name,change:x.change,at:x.at,removed:!target||target.revokedAt!==null,
        self:x.enrollmentId===actor.enrollmentId,revocable:this.joinRevocable(target,actor)};
    })};
  }
  private joinRecipient(m:Member|undefined,c:Community,q:JoinQueued):m is Member{
    const joined=this.store.get<Member>(`member:${q.enrollmentId}`);
    return !!m&&m.communityId===c.id&&m.revokedAt===null&&m.admin&&m.enrollmentId!==q.enrollmentId&&!!joined&&joined.revokedAt===null;
  }
  /** Admins' phones hear about every automatic join; like enrollment advice, delivery never changes the join. */
  takeJoinNotifications(limit=4):CommunityJoinNotification[]{
    demand(integer(limit)&&limit<=4);if(limit===0)return [];
    return this.store.transaction(()=>{
      const now=this.clock(),jobs:CommunityJoinNotification[]=[];
      for(const q of (this.store.get<JoinQueued[]>('access-join-queue')??[]).filter(q=>q.expiresAt>now)){
        const c=this.store.get<Community>(`community:${q.communityId}`);if(!c)continue;
        for(const recipientId of c.memberIds){
          if(jobs.length===limit)return jobs;
          const m=this.store.get<Member>(`member:${recipientId}`),claim=`access-join-notified:${q.id}:${recipientId}`;
          if(!this.joinRecipient(m,c,q)||this.store.get(claim))continue;
          const subscription=this.pushSubscription(m,now);if(!subscription||!this.allowedPushTopics.includes(subscription.topic))continue;
          this.store.put(claim,true,q.expiresAt);
          jobs.push({...subscription,joinId:q.id,communityId:c.id,recipientId,recipientKeyEpoch:m.keyEpoch,expiresAt:q.expiresAt});
        }
      }
      return jobs;
    });
  }
  hasJoinNotifications():boolean{
    const now=this.clock();
    for(const q of (this.store.get<JoinQueued[]>('access-join-queue')??[]).filter(q=>q.expiresAt>now)){
      const c=this.store.get<Community>(`community:${q.communityId}`);if(!c)continue;
      for(const recipientId of c.memberIds){
        const m=this.store.get<Member>(`member:${recipientId}`);
        if(!this.joinRecipient(m,c,q)||this.store.get(`access-join-notified:${q.id}:${recipientId}`))continue;
        const subscription=this.pushSubscription(m,now);if(subscription&&this.allowedPushTopics.includes(subscription.topic))return true;
      }
    }
    return false;
  }
  joinNotificationCurrent(job:CommunityJoinNotification):boolean{
    const now=this.clock(),q=(this.store.get<JoinQueued[]>('access-join-queue')??[]).find(x=>x.id===job.joinId&&x.communityId===job.communityId&&x.expiresAt>now);
    const c=q&&this.store.get<Community>(`community:${q.communityId}`),m=this.store.get<Member>(`member:${job.recipientId}`);
    if(!q||!c||!this.joinRecipient(m,c,q)||m.keyEpoch!==job.recipientKeyEpoch||!this.allowedPushTopics.includes(job.topic))return false;
    const current=this.pushSubscription(m,now);if(!current||current.subscriptionGeneration!==job.subscriptionGeneration)return false;
    return current.token===job.token&&current.topic===job.topic&&current.environment===job.environment;
  }
  /** Admits a reviewed (or automatically joined) plan as this member's policy. Only a reviewed management intent changes the role. */
  private admit(c:Community,plan:AccessPlan,management:AccessManagementIntent|undefined,now:number):{target:Member;policy:Policy}{
    const members=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`)).filter((x):x is Member=>!!x&&x.revokedAt===null);
    let target=members.find(x=>x.deviceId===plan.deviceId);
    if(target){demand(target.hostKey===plan.hostKey&&target.viewerKey===plan.biometricKey,'IDENTITY_CHANGED');
      demand(target.platform===(plan.kind==='mobile'?'ios':'mac'),'DEVICE_KIND_CHANGED');
      const old=this.store.get<Policy>(`access-policy:${target.enrollmentId}`);
      if(old?.plan.version===2){
        demand(old.plan.operationKey===plan.operationKey&&old.plan.controlKey===plan.controlKey&&old.plan.agentDeviceId===plan.agentDeviceId
          ||desktopTrustUpdatePreservesIdentity(old.plan,plan),'OWNER_KEYS_IMMUTABLE');
      }
      if(old&&plan.capabilities.includes('screen.desktop-trust')){
        // Component ownership is checked by the native audited candidate-binding flow before it signs this
        // reviewed plan. The issuer enforces the explicit combined scope and preserves every existing key.
        demand(desktopTrustUpdatePreservesIdentity(old.plan,plan),'DESKTOP_TRUST_KEYS_IMMUTABLE');
      }
    }
    else{
      demand(members.length<MAX_MEMBERS&&c.memberIds.length<1024,'COMMUNITY_FULL');
      target={enrollmentId:randomUUID(),communityId:c.id,profileId:c.profileId,deviceId:plan.deviceId,name:plan.name,hostKey:plan.hostKey,viewerKey:plan.biometricKey,
        platform:plan.kind==='mobile'?'ios':'mac',grant:'none',admin:false,keyEpoch:1,joinedAt:now,revokedAt:null,route:null};c.memberIds.push(target.enrollmentId);
    }
    demand(members.every(x=>x.enrollmentId===target!.enrollmentId||![x.hostKey,x.viewerKey].some(k=>[plan.hostKey,plan.biometricKey,plan.operationKey,plan.controlKey].includes(k))),'KEY_CONFLICT');
    const existingPolicies=members.filter(x=>x.enrollmentId!==target!.enrollmentId).map(x=>this.store.get<Policy>(`access-policy:${x.enrollmentId}`));
    demand(existingPolicies.every(x=>!x||![x.plan.hostKey,x.plan.biometricKey,x.plan.operationKey,...(x.plan.controlKey?[x.plan.controlKey]:[])].some(k=>[plan.hostKey,plan.biometricKey,plan.operationKey,plan.controlKey].includes(k))),'KEY_CONFLICT');
    demand(plan.agentDeviceId===null||existingPolicies.every(x=>!x||x.plan.agentDeviceId!==plan.agentDeviceId),'AGENT_DEVICE_ID_CONFLICT');
    c.revision++;target.grant=plan.capabilities.includes('screen.receive.control')?'control':plan.capabilities.includes('screen.receive.view')?'view':'none';
    // Only a freshly reviewed management-domain BIO proof can change this role. Normal approval preserves it.
    if(management){target.admin=management.administrator;if(!target.admin){this.store.remove(`push:${target.enrollmentId}`);this.store.remove('safety-subscription:'+target.enrollmentId);}}
    const policy:Policy={plan,enrollmentId:target.enrollmentId,revision:c.revision};
    this.store.put(`member:${target.enrollmentId}`,target);this.store.put(`community:${c.id}`,c);this.store.put(`access-policy:${target.enrollmentId}`,policy);
    return {target,policy};
  }
  private reply(r:AccessRequest,kind:string,payload:unknown,now:number):AccessEnvelope{return accessSigned(kind,r.id,now,payload,this.issuer);}
  private community(id:unknown):Community{demand(uuid(id));const c=this.store.get<Community>(`community:${id}`);demand(c,'COMMUNITY_NOT_FOUND');return c;}
  private member(id:unknown):Member{demand(uuid(id),'NOT_ENROLLED');const m=this.store.get<Member>(`member:${id}`);demand(m&&m.revokedAt===null,'NOT_ENROLLED');return m;}
  private policy(m:Member):Policy{const p=this.store.get<Policy>(`access-policy:${m.enrollmentId}`);demand(p&&p.plan.hostKey===m.hostKey&&p.plan.biometricKey===m.viewerKey,'NOT_AUTHORIZED');return {...p,plan:accessPlan(p.plan)};}
  private preserveAuthenticationPolicy(c:Community,plan:AccessPlan):void {
    const target=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`)).find(m=>m?.deviceId===plan.deviceId);
    if(!target)return;
    const old=this.store.get<Policy>(`access-policy:${target.enrollmentId}`);
    // Legacy members and V1 keys stay BIO-bound; enrollment is never an implicit key-policy migration.
    demand(sameAuthenticationPolicy(old?accessPlan(old.plan):{version:1},plan),'AUTHENTICATION_POLICY_IMMUTABLE');
  }
  private authorization(m:Member,p:Policy,now:number):AccessAuthorization{
    const c=this.community(m.communityId),plan=accessPlan(p.plan);
    return {version:plan.version,...(plan.version===2?{authenticationPolicy:plan.authenticationPolicy}:{}),communityId:c.id,profileId:c.profileId,enrollmentId:m.enrollmentId,deviceId:m.deviceId,deviceKind:plan.kind,
      name:plan.name,hostPublicKey:m.hostKey,publicKey:plan.operationKey,biometricPublicKey:m.viewerKey,controlKey:plan.controlKey,agentDeviceId:plan.agentDeviceId,capabilities:plan.capabilities,revision:p.revision,keyEpoch:m.keyEpoch,issuedAt:now,expiresAt:now+ACCESS_LEASE_MS};
  }
  private managementTarget(c:Community,plan:AccessPlan,actor:Member):Member|undefined {
    demand(plan.deviceId!==actor.deviceId&&![plan.hostKey,plan.biometricKey].some(k=>k===actor.hostKey||k===actor.viewerKey),'SELF_MANAGEMENT_FORBIDDEN');
    const target=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`)).find(m=>m?.deviceId===plan.deviceId&&m.revokedAt===null);
    if(target)demand(target.communityId===c.id&&target.platform==='ios'&&target.hostKey===plan.hostKey&&target.viewerKey===plan.biometricKey&&target.keyEpoch>0,'IDENTITY_CHANGED');
    else demand(!c.memberIds.some(id=>{const old=this.store.get<Member>(`member:${id}`);return old?.deviceId===plan.deviceId&&old.revokedAt!==null;}),'REVOKED_IDENTITY');
    return target;
  }
  private useSession(s:Session,now:number):AccessUseSession{return {version:1,communityId:s.communityId,enrollmentId:s.enrollmentId,sessionId:s.id,
    publicKey:s.publicKey,capabilities:s.capabilities,revision:s.revision,sequence:s.sequence,lastHumanAt:s.lastHumanAt,idleExpiresAt:s.expiresAt,issuedAt:now,expiresAt:Math.min(now+ACCESS_LEASE_MS,s.expiresAt)};}
  private liveSession(id:unknown,m:Member,p:Policy):Session{
    demand(uuid(id),'SESSION_REQUIRED');const s=this.store.get<Session>(`access-session:${id}`),now=this.clock();
    demand(s&&!s.closed&&s.enrollmentId===m.enrollmentId&&s.communityId===m.communityId&&s.expiresAt>now&&s.revision===p.revision
      &&this.store.get(`access-current-session:${m.enrollmentId}`)===id,'SESSION_EXPIRED');
    this.requirePhoneInviteSafety(m,now);return s;
  }
  private requirePhoneInviteSafety(m:Member,now:number):void {
    if(this.store.get(`access-phone-invite-member:${m.enrollmentId}`))
      demand(this.screenSafety(now).subscription(m,true),'PHONE_INVITE_NOTIFICATIONS_REQUIRED');
  }
  private record(r:AccessRequest,key:string,result:AccessEnvelope,phoneInvite?:PhoneInviteReceipt):AccessEnvelope{
    const recoveryKey=r.actor?this.member(r.actor).hostKey:key;
    const ownerMutation=['owner-delegation-set','owner-recovery-request','owner-recovery-publish','owner-recovery-approve','owner-recovery-result'].includes(r.op);
    const expiresAt=this.clock()+(ownerMutation?7*86400_000:ACCESS_PLAN_MS);
    if(ownerMutation){
      // Keep a bounded seven-day mutation fence; read-only polling retains its existing short receipt lifetime.
      // A separate negative reserve lets OFF be reported even after the positive journal is full.
      const negative=r.op==='owner-delegation-set'&&(r.args[1] as {enabled?:unknown})?.enabled===false;
      const index=`owner-mutation-receipts:${String(r.args[0])}:${negative?'negative':'positive'}`;
      const live=(this.store.get<{id:string;expiresAt:number}[]>(index)??[]).filter(v=>v.expiresAt>this.clock());
      demand(live.length<(negative?128:1024),'OWNER_MUTATION_RECEIPTS_FULL');
      this.store.put(index,[...live,{id:r.id,expiresAt}]);
    }
    this.store.put(`access-receipt:${r.id}`,{key,recoveryKey,actor:r.actor,hash:hash(r.bytes),cipher:seal(result,this.stateKey,'access:'+r.id),expiresAt,...(phoneInvite?{phoneInvite}:{})} satisfies Receipt,expiresAt);
    this.store.put(`access-nonce:${fingerprint(key)}:${r.nonce}`,r.id,expiresAt);return result;
  }
  private execute(r:AccessRequest,verified?:CommunityJoinTicket):AccessEnvelope{
    const a=r.args,now=this.clock(),prior=this.store.get<Receipt>(`access-receipt:${r.id}`);
    // A replay can recover only the same signed result. It cannot extend a session or a lease.
    if(prior){demand(prior.hash===hash(r.bytes),'REQUEST_CONFLICT');checkAccessProof(r,prior.key);this.checkPhoneInviteReceipt(prior.phoneInvite,now);return openSealed<AccessEnvelope>(prior.cipher,this.stateKey,'access:'+r.id);}
    let proofKey:string,kind:string,payload:unknown,phoneInviteReceipt:PhoneInviteReceipt|undefined;
    if(r.op==='receipt'){
      demand(a.length===1&&uuid(a[0]));const receipt=this.store.get<Receipt>(`access-receipt:${a[0]}`);
      demand(receipt&&receipt.actor===r.actor&&receipt.expiresAt>now,'RECEIPT_NOT_FOUND');checkAccessProof(r,receipt.recoveryKey);
      this.checkPhoneInviteReceipt(receipt.phoneInvite,now);
      return this.reply(r,'receipt',{originalRequestId:a[0],result:openSealed<AccessEnvelope>(receipt.cipher,this.stateKey,'access:'+a[0])},now);
    }else if(r.op==='recover-registration'){
      demand(r.actor===null&&(a.length===1||a.length===2));const plan=accessPlan(a[0]);proofKey=plan.hostKey;checkAccessProof(r,proofKey);
      let original:AccessRequest|undefined,originalRequestHash:string|null=null;
      if(a.length===2){
        exact(a[1],['payload','signature']);demand(typeof a[1].payload==='string');
        let raw:unknown;try{raw=JSON.parse(Buffer.from(a[1].payload,'base64url').toString('utf8'));}catch{throw new Fault('INVALID_REQUEST');}
        demand(Array.isArray(raw)&&integer(raw[3]));original=readAccessRequest(a[1],raw[3]);
        // The original is the Viewer's own unknown-outcome mutation: a prepare, or an auto-join whose answer was lost.
        demand((original.op==='prepare'&&(original.args.length===1||original.args.length===2)||original.op==='auto-join'&&original.args.length===3)&&original.actor===null
          &&hash(accessPlanBytes(accessPlan(original.args[0])))===hash(accessPlanBytes(plan)),'RECOVERY_BINDING_MISMATCH');
        checkAccessProof(original,proofKey);originalRequestHash=hash(Buffer.from(JSON.stringify([a[1].payload,a[1].signature])));
        const receipt=this.store.get<Receipt>(`access-receipt:${original.id}`);if(receipt){demand(receipt.hash===hash(original.bytes)&&receipt.key===proofKey,'REQUEST_CONFLICT');this.checkPhoneInviteReceipt(receipt.phoneInvite,now);phoneInviteReceipt=receipt.phoneInvite;}
      }
      const c=this.community(this.store.get<string>('bootstrap-completed'));demand(c.profileId===plan.profileId,'OTHER_COMMUNITY');
      this.preserveAuthenticationPolicy(c,plan);
      const digest=hash(accessPlanBytes(plan)),members=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`));
      const target=members.find(m=>m?.deviceId===plan.deviceId&&m.revokedAt===null);
      if(target){
        demand(target.hostKey===plan.hostKey&&target.viewerKey===plan.biometricKey,'IDENTITY_CHANGED');
        const policy=this.store.get<Policy>(`access-policy:${target.enrollmentId}`);
        if(policy){
          if(hash(accessPlanBytes(policy.plan))===digest){kind='authorization';payload=this.authorization(target,this.policy(target),now);return this.record(r,proofKey,this.reply(r,kind,payload,now));}
          // An expired feature/name update must not be confused with the already-approved, different policy.
          // Read only: preserve that policy; permit absence only for the same complete stable key identity.
          demand(policy.plan.kind===plan.kind&&policy.plan.operationKey===plan.operationKey&&policy.plan.controlKey===plan.controlKey&&policy.plan.agentDeviceId===plan.agentDeviceId
            ||desktopTrustUpdatePreservesIdentity(policy.plan,plan),'POLICY_CHANGED');
        }
      }else demand(!members.some(m=>m?.deviceId===plan.deviceId&&m.revokedAt!==null),'REGISTRATION_REVOKED');
      const pending=(this.store.get<string[]>(`access-pending:${c.id}`)??[]).map(id=>this.store.get<PendingPlan>(`access-plan:${id}`))
        .find(p=>p&&p.expiresAt>now&&!p.enrollmentId&&p.plan.deviceId===plan.deviceId);
      if(pending){demand(pending.plan.hostKey===plan.hostKey&&pending.plan.biometricKey===plan.biometricKey&&pending.digest===digest,'RECOVER_EXISTING_REQUEST');kind='prepared';payload={planId:pending.id,communityId:c.id,digest:pending.digest,expiresAt:pending.expiresAt};}
      else{
        // A delayed original prepare remains admissible for 60 seconds. A current absence cannot close that fence.
        if(original)demand(now>original.at+60_000,'REQUEST_STILL_POSSIBLE');
        kind='registration-absent';payload={communityId:c.id,profileId:plan.profileId,deviceId:plan.deviceId,planDigest:digest,
          originalRequestId:original?.id??null,originalRequestHash,originalIssuedAt:original?.at??null};
      }
    }else if(r.op==='prepare'){
      // A second argument is an admin's invitation; existing clients send only the plan.
      demand(r.actor===null&&(a.length===1||a.length===2));const plan=accessPlan(a[0]);proofKey=plan.hostKey;checkAccessProof(r,proofKey);
      const c=this.community(this.store.get<string>('bootstrap-completed'));demand(c.profileId===plan.profileId,'OTHER_COMMUNITY');
      this.preserveAuthenticationPolicy(c,plan);const digest=hash(accessPlanBytes(plan));
      if(a.length===2&&typeof a[1]==='object'&&a[1]!==null){
        const redeemed=this.redeemPhoneInvite(c,plan,a[1],now,r);
        const nonce=this.store.get<string>(`access-nonce:${fingerprint(proofKey)}:${r.nonce}`);demand(nonce===undefined||nonce===r.id,'REPLAYED_NONCE');
        return this.record(r,proofKey,this.reply(r,'phone-invite-redeemed',{
          authorization:this.reply(r,'authorization',redeemed.authorization,now),session:this.reply(r,'session',redeemed.session,now),
        },now),redeemed.receipt);
      }
      if(a.length===2)this.useEnrollmentInvite(c,a[1],digest,plan.hostKey,now);
      else if(enrollmentSetting(this.store,c.id).mode==='invite-only'){
        // Refused before anything is counted, queued or announced. A current member updating its own plan is not a stranger.
        demand(c.memberIds.some(id=>{const m=this.store.get<Member>(`member:${id}`);return !!m&&m.revokedAt===null&&m.deviceId===plan.deviceId&&m.hostKey===plan.hostKey&&m.viewerKey===plan.biometricKey;}),'ENROLLMENT_INVITE_REQUIRED');
      }
      const pending=this.store.get<string[]>(`access-pending:${c.id}`)??[];
      const live=pending.map(id=>this.store.get<PendingPlan>(`access-plan:${id}`)).filter((p):p is PendingPlan=>!!p&&p.expiresAt>now&&!p.enrollmentId);
      const existing=live.find(p=>p.plan.deviceId===plan.deviceId&&p.plan.hostKey===plan.hostKey);
      // Re-sending a plan already queued adds no slot or alert, so it spends only this key's turn, not the community's.
      spendEnrollmentBudget(this.store,'access-prepare',c.id,plan.hostKey,now,{fresh:!existing});
      demand(!live.some(p=>p.plan.deviceId===plan.deviceId&&!sameAuthenticationPolicy(accessPlan(p.plan),plan)),'RECOVER_EXISTING_REQUEST');
      demand(live.length<32,'TOO_MANY_REQUESTS');
      // One key holds at most two open requests, so a few flooding keys cannot fill the community's queue alone.
      demand(existing||live.filter(p=>p.plan.hostKey===plan.hostKey).length<2,'TOO_MANY_REQUESTS');
      demand(!existing||existing.digest===digest,'RECOVER_EXISTING_REQUEST');
      const p=existing??{id:r.id,communityId:c.id,plan,digest,expiresAt:now+ACCESS_PLAN_MS,enrollmentId:null};
      if(!existing){
        this.store.put(`access-plan:${p.id}`,p,p.expiresAt);this.store.put(`access-pending:${c.id}`,[...live.map(p=>p.id),p.id]);
        const queue=(this.store.get<string[]>('access-notification-queue')??[]).filter(id=>{const queued=this.store.get<PendingPlan>(`access-plan:${id}`);return !!queued&&queued.expiresAt>now&&!queued.enrollmentId;});
        this.store.put('access-notification-queue',[...queue.filter(id=>id!==p.id),p.id].slice(-32));
      }
      kind='prepared';payload={planId:p.id,communityId:c.id,digest:p.digest,expiresAt:p.expiresAt};
    }else if(r.op==='auto-join'){
      const {plan,digest,c,ticket}=this.autoJoinCheck(r);proofKey=plan.hostKey;
      demand(verified!==undefined&&verified.ticketId===ticket.ticketId&&verified.profileId===ticket.profileId&&verified.digest===digest,'JOIN_TICKET_INVALID');
      this.preserveAuthenticationPolicy(c,plan);
      const members=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`)).filter((x):x is Member=>!!x);
      // A removed Mac comes back only through the approval path.
      demand(!members.some(x=>x.revokedAt!==null&&(x.deviceId===plan.deviceId||[x.hostKey,x.viewerKey].some(k=>k===plan.hostKey||k===plan.biometricKey))),'REGISTRATION_REVOKED');
      const current=members.find(x=>x.revokedAt===null&&x.deviceId===plan.deviceId),old=current&&this.store.get<Policy>(`access-policy:${current.enrollmentId}`);
      if(current&&old&&hash(accessPlanBytes(old.plan))===digest){
        // The same plan again (a lost answer, retried with a fresh ticket) changes nothing.
        demand(current.hostKey===plan.hostKey&&current.viewerKey===plan.biometricKey,'IDENTITY_CHANGED');
        kind='authorization';payload=this.authorization(current,this.policy(current),now);
      }else{
        const hour=`access-auto-join-hour:${c.id}:${Math.floor(now/3_600_000)}`,joins=this.store.get<number>(hour)??0;
        demand(joins<10,'RATE_LIMITED');this.store.put(hour,joins+1,now+7_200_000);
        // Never the management role: admit() keeps an existing member's role and makes a new one a plain member.
        const {target,policy}=this.admit(c,plan,undefined,now);
        for(const id of this.store.get<string[]>(`access-pending:${c.id}`)??[]){
          // An approval request for the same plan is settled, so its status poll answers with this authorization.
          const p=this.store.get<PendingPlan>(`access-plan:${id}`);
          if(p&&!p.enrollmentId&&p.expiresAt>now&&p.digest===digest){p.enrollmentId=target.enrollmentId;this.store.put(`access-plan:${p.id}`,p,now+ACCESS_PLAN_MS);}
        }
        this.recordJoin(c,{id:r.id,enrollmentId:target.enrollmentId,name:plan.name,change:current?'updated':'joined',at:now});
        kind='authorization';payload=this.authorization(target,policy,now);
      }
    }else if(r.op==='status'){
      demand(r.actor===null&&a.length===1&&uuid(a[0]));const p=this.store.get<PendingPlan>(`access-plan:${a[0]}`);demand(p,'REQUEST_EXPIRED');
      proofKey=p.plan.hostKey;checkAccessProof(r,proofKey);
      if(p.enrollmentId){const m=this.member(p.enrollmentId);kind='authorization';payload=this.authorization(m,this.policy(m),now);}
      else{demand(p.expiresAt>now,'REQUEST_EXPIRED');kind='prepared';payload={planId:p.id,communityId:p.communityId,digest:p.digest,expiresAt:p.expiresAt};}
    }else{
      const m=this.member(r.actor),c=this.community(m.communityId);demand(a[0]===c.id,'OTHER_COMMUNITY');
      if((OWNER_RECOVERY_OPERATIONS as readonly string[]).includes(r.op)){
        const result=this.ownerRecovery(now).execute(r,m,c,this.policy(m));proofKey=result.key;kind=result.kind;payload=result.payload;
      }else if((SAFETY_OPERATIONS as readonly string[]).includes(r.op)){
        const result=this.screenSafety(now).execute(r,m,c,this.policy(m));proofKey=result.key;kind=result.kind;payload=result.payload;
      }else if((WORKROOM_PUSH_OPERATIONS as readonly string[]).includes(r.op)){
        const result=this.workroomPush(now).execute(r,m);proofKey=result.key;kind=result.kind;payload=result.payload;
      }else if(['list','review','approve','review-management','approve-management'].includes(r.op)){
        const managementOperation=r.op==='review-management'||r.op==='approve-management';
        const approving=r.op==='approve'||r.op==='approve-management';
        demand(m.admin,'ADMIN_REQUIRED');
        const actorPolicy=this.store.get<Policy>(`access-policy:${m.enrollmentId}`);
        if(approving&&actorPolicy)demand(accessPlan(actorPolicy.plan).version===1,'BIOMETRIC_POLICY_REQUIRED');
        proofKey=approving?m.viewerKey:m.hostKey;checkAccessProof(r,proofKey);
        if(r.op==='list'){
          demand(a.length===1);kind='pending-list';payload=(this.store.get<string[]>(`access-pending:${c.id}`)??[])
            .map(id=>this.store.get<PendingPlan>(`access-plan:${id}`)).filter((p):p is PendingPlan=>!!p&&p.expiresAt>now&&!p.enrollmentId)
            .map(p=>({planId:p.id,name:p.plan.name,kind:p.plan.kind,expiresAt:p.expiresAt}));
        }else{
          demand(uuid(a[1]));const p=this.store.get<PendingPlan>(`access-plan:${a[1]}`);demand(p&&p.communityId===c.id&&p.expiresAt>now&&!p.enrollmentId,'REQUEST_EXPIRED');
          demand(p.digest===hash(accessPlanBytes(accessPlan(p.plan))),'PLAN_CHANGED');
          this.preserveAuthenticationPolicy(c,p.plan);
          if(!approving){
            demand(a.length===(managementOperation?3:2));const review:Review={admin:m.enrollmentId,planId:p.id,digest:p.digest,revision:c.revision,challenge:accessChallenge(),expiresAt:Math.min(p.expiresAt,now+120_000)};
            if(managementOperation){
              demand(typeof a[2]==='boolean'&&p.plan.kind==='mobile','INVALID_MANAGEMENT');
              const target=this.managementTarget(c,p.plan,m);
              demand(target?.admin!==a[2]&&(a[2]||target?.admin===true),'MANAGEMENT_ROLE_UNCHANGED');
              const intent:Omit<AccessManagementIntent,'digest'>={version:1,communityId:c.id,targetEnrollmentId:target?.enrollmentId??null,targetKeyEpoch:target?.keyEpoch??1,
                previousAdministrator:target?.admin??false,administrator:a[2],issuedAt:now,nonce:r.nonce};
              review.management={...intent,digest:accessManagementDigest(review,p.plan,intent)};
            }
            this.store.put(`access-review:${m.enrollmentId}:${p.id}`,review,review.expiresAt);kind=managementOperation?'management-review':'review';payload={...review,plan:p.plan};
          }else{
            demand(a.length===(managementOperation?6:5)&&a[2]===p.digest&&typeof a[3]==='string'&&integer(a[4]),'INVALID_APPROVAL');
            const review=this.store.get<Review>(`access-review:${m.enrollmentId}:${p.id}`);
            demand(review&&review.challenge===a[3]&&review.digest===p.digest&&review.revision===a[4]&&c.revision===a[4]&&review.expiresAt>now,'STALE_APPROVAL');
            demand(!!review.management===managementOperation,'MANAGEMENT_REVIEW_REQUIRED');
            if(review.management){
              const intent=review.management,target=this.managementTarget(c,p.plan,m);
              demand(p.plan.kind==='mobile'&&intent.communityId===c.id&&intent.targetEnrollmentId===(target?.enrollmentId??null)&&intent.targetKeyEpoch===(target?.keyEpoch??1)
                &&intent.previousAdministrator===(target?.admin??false)&&intent.digest===a[5]&&intent.digest===accessManagementDigest(review,p.plan,intent),'STALE_MANAGEMENT');
              if(!intent.administrator)demand(c.memberIds.some(id=>{const other=this.store.get<Member>(`member:${id}`);return !!other&&other.revokedAt===null&&other.admin&&other.enrollmentId!==target?.enrollmentId;}),'LAST_ADMIN_REQUIRED');
            }
            const {target,policy}=this.admit(c,p.plan,review.management,now);p.enrollmentId=target.enrollmentId;
            this.store.put(`access-plan:${p.id}`,p,now+ACCESS_PLAN_MS);this.store.remove(`access-review:${m.enrollmentId}:${p.id}`);
            kind='authorization';payload=this.authorization(target,policy,now);
          }
        }
      }else if(r.op==='phone-invite-status'){
        demand(a.length===1);checkAccessProof(r,m.hostKey);
        const owner=this.phoneInviteOwner(m,c);
        demand(this.phoneAttestation&&this.safetyPushConfigured,'PHONE_INVITE_UNAVAILABLE');
        // Readiness must describe the present deployment. Do not journal a reusable success.
        return this.reply(r,'phone-invite-ready',{version:1,communityId:c.id,profileId:c.profileId,enrollmentId:owner.id,keyEpoch:owner.keyEpoch},now);
      }else if(r.op==='invite-approve'){
        demand(this.phoneAttestation&&this.safetyPushConfigured,'PHONE_INVITE_UNAVAILABLE');
        const owner=this.phoneInviteOwner(m,c),[,inviteHash,requested,firstPhoneAdmin,expiresAt]=a;
        demand(a.length===5&&typeof inviteHash==='string'&&/^[a-f0-9]{64}$/.test(inviteHash)&&typeof firstPhoneAdmin==='boolean'
          &&integer(expiresAt)&&expiresAt>now&&expiresAt<=r.at+PHONE_INVITE_MS&&expiresAt<=now+PHONE_INVITE_MS,'PHONE_INVITE_INVALID');
        const caps=capabilities(requested,'mobile');
        demand(caps.includes('screen.view')&&caps.every(cap=>(PHONE_INVITE_CAPABILITIES as readonly string[]).includes(cap)),'PHONE_INVITE_CAPABILITY_DENIED');
        demand(!firstPhoneAdmin||this.phoneAdminAvailable(c),'PHONE_INVITE_MANAGEMENT_DENIED');
        proofKey=m.viewerKey;checkAccessProof(r,proofKey);
        const key=`access-phone-invite:${inviteHash}`,liveKey=`access-phone-invites:${c.id}`;
        const live=(this.store.get<{id:string;expiresAt:number}[]>(liveKey)??[]).filter(item=>item.expiresAt>now);
        demand(!this.store.get(key)&&live.length<ENROLLMENT_INVITES_LIVE,'PHONE_INVITE_INVALID');
        this.store.put(key,{owner,caps,firstPhoneAdmin,expiresAt,used:false} satisfies PreapprovedPhoneInvite,expiresAt);
        this.store.put(liveKey,[...live,{id:inviteHash,expiresAt}]);
        phoneInviteReceipt={owner,inviteExpiresAt:expiresAt};
        kind='phone-invite-approved';payload={communityId:c.id,profileId:c.profileId,inviteHash,capabilities:caps,firstPhoneAdmin,expiresAt};
      }else if(r.op==='enrollment-mode'||r.op==='enrollment-invite'){
        // Only the owner's management devices decide who may ask to join. Reading the mode or inviting is the host key's (like
        // `list`); changing the mode is a deliberate act at that device, signed with its biometric key like an approval.
        demand(m.admin,'ADMIN_REQUIRED');let setting:EnrollmentSetting=enrollmentSetting(this.store,c.id);
        if(r.op==='enrollment-invite'){
          demand(a.length===1);proofKey=m.hostKey;checkAccessProof(r,proofKey);
          const index=`access-invites:${c.id}`,live=(this.store.get<{id:string;expiresAt:number}[]>(index)??[]).filter(x=>x.expiresAt>now);
          demand(live.length<ENROLLMENT_INVITES_LIVE,'TOO_MANY_INVITES');
          const token=randomBytes(32).toString('base64url'),id=hash(token),expiresAt=now+ACCESS_PLAN_MS;
          this.store.put(`access-invite:${id}`,{communityId:c.id,expiresAt,issuedBy:m.enrollmentId,digest:null,hostKey:null} satisfies EnrollmentInvite,expiresAt);
          this.store.put(index,[...live,{id,expiresAt}],expiresAt);
          kind='enrollment-invite';payload={communityId:c.id,profileId:c.profileId,invite:token,expiresAt};
        }else{
          demand(a.length===1||a.length===2&&ENROLLMENT_MODES.includes(a[1] as EnrollmentMode),'INVALID_ENROLLMENT_MODE');
          if(a.length===1){proofKey=m.hostKey;checkAccessProof(r,proofKey);}
          else{
            const actorPolicy=this.store.get<Policy>(`access-policy:${m.enrollmentId}`);
            if(actorPolicy)demand(accessPlan(actorPolicy.plan).version===1,'BIOMETRIC_POLICY_REQUIRED');
            proofKey=m.viewerKey;checkAccessProof(r,proofKey);
            if(setting.mode!==a[1]){setting={mode:a[1] as EnrollmentMode,revision:setting.revision+1,changedAt:now};this.store.put(enrollmentSettingKey(c.id),setting);}
          }
          kind='enrollment-mode';payload={communityId:c.id,enrollment:setting.mode,revision:setting.revision,changedAt:setting.changedAt};
        }
      }else if(['component-status','component-directory','component-ticket','component-session'].includes(r.op)){
        const policy=this.policy(m);demand(policy.plan.kind==='desktop'&&policy.plan.controlKey!==null,'COMPONENT_KEY_REQUIRED');
        proofKey=policy.plan.controlKey;checkAccessProof(r,proofKey);
        if(r.op==='component-status'){
          demand(a.length===1);kind='authorization';payload=this.authorization(m,policy,now);
        }else if(r.op==='component-directory'){
          demand(a.length===1&&policy.plan.capabilities.some(c=>c==='agent.communicate'||c==='teams.run'||c==='computer-use.agent-settings'||c==='computer-use.browser'),'CAPABILITY_DENIED');
          kind='directory';payload=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`))
            .filter((other):other is Member=>!!other&&other.revokedAt===null&&!!this.store.get(`access-policy:${other.enrollmentId}`))
            .map(other=>this.authorization(other,this.policy(other),now));
        }else if(r.op==='component-session'){
          demand(a.length===4&&mobileRelayPurpose(a[1])&&uuid(a[2])&&uuid(a[3]));
          const purpose=a[1];demand(accessPurposeAllowed(policy.plan.capabilities,purpose,'host'),'CAPABILITY_DENIED');
          const controller=this.member(a[2]),controllerPolicy=this.policy(controller);
          demand(controller.communityId===m.communityId,'OTHER_COMMUNITY');demand(controllerPolicy.plan.kind==='mobile','MOBILE_SESSION_REQUIRED');
          const session=this.liveSession(a[3],controller,controllerPolicy);
          demand(accessPurposeAllowed(controllerPolicy.plan.capabilities,purpose,'client')&&accessPurposeAllowed(session.capabilities,purpose,'client'),'CAPABILITY_DENIED');
          kind='session';payload=this.useSession(session,now);
        }else{
          demand(a.length===4&&a[1]!=='screen'&&RELAY_PURPOSES.includes(a[1] as RelayPurpose)&&uuid(a[2])&&['host','client'].includes(a[3] as string));
          const purpose=a[1] as RelayPurpose,role=a[3] as 'host'|'client';demand(accessRelayRoleAllowed('desktop',purpose,role),'INVALID_TICKET_ROLE');demand(accessPurposeAllowed(policy.plan.capabilities,purpose,role),'CAPABILITY_DENIED');
          kind='ticket';payload={version:1,ticketId:r.id,communityId:c.id,enrollmentId:m.enrollmentId,deviceId:m.deviceId,deviceKind:'desktop',
            connectionId:a[2],publicKey:proofKey,purpose,role,sessionId:null,revision:policy.revision,issuedAt:now,expiresAt:now+30_000,leaseExpiresAt:now+ACCESS_LEASE_MS} satisfies AccessRelayTicket;
        }
      }else if(['receiver-status','receiver-directory','receiver-ticket','receiver-session'].includes(r.op)){
        const policy=this.policy(m);demand(policy.plan.kind==='desktop'&&policy.plan.capabilities.includes('screen.receive.view'),'CAPABILITY_DENIED');
        proofKey=m.hostKey;checkAccessProof(r,proofKey);
        if(r.op==='receiver-status'){
          demand(a.length===1);kind='authorization';payload=this.authorization(m,policy,now);
        }else if(r.op==='receiver-directory'){
          demand(a.length===1);kind='directory';payload=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`))
            .filter((other):other is Member=>!!other&&other.revokedAt===null&&!!this.store.get(`access-policy:${other.enrollmentId}`))
            .map(other=>this.authorization(other,this.policy(other),now));
        }else if(r.op==='receiver-session'){
          demand(a.length===3&&uuid(a[1])&&uuid(a[2]));const controller=this.member(a[1]),controllerPolicy=this.policy(controller);
          demand(controller.communityId===m.communityId&&controllerPolicy.plan.kind==='mobile','OTHER_COMMUNITY');
          const session=this.liveSession(a[2],controller,controllerPolicy);demand(session.capabilities.includes('screen.view'),'CAPABILITY_DENIED');
          kind='session';payload=this.useSession(session,now);
        }else{
          demand(a.length===2&&uuid(a[1]));
          kind='ticket';payload={version:1,ticketId:r.id,communityId:c.id,enrollmentId:m.enrollmentId,deviceId:m.deviceId,deviceKind:'desktop',
            connectionId:a[1],publicKey:m.hostKey,purpose:'screen',role:'host',sessionId:null,revision:policy.revision,issuedAt:now,expiresAt:now+30_000,leaseExpiresAt:now+ACCESS_LEASE_MS} satisfies AccessRelayTicket;
        }
      }else{
        const policy=this.policy(m);proofKey=policy.plan.operationKey;
        if(r.op==='authorization'){
          demand(a.length===1);checkAccessProof(r,proofKey);kind='authorization';payload=this.authorization(m,policy,now);
        }else if(r.op==='directory'){
          demand(a.length===2);
          if(policy.plan.kind==='mobile'){proofKey=this.liveSession(a[1],m,policy).publicKey;}else demand(a[1]===null,'INVALID_SESSION');
          checkAccessProof(r,proofKey);kind='directory';payload=c.memberIds.map(id=>this.store.get<Member>(`member:${id}`))
            .filter((other):other is Member=>!!other&&other.revokedAt===null&&!!this.store.get(`access-policy:${other.enrollmentId}`))
            .map(other=>this.authorization(other,this.policy(other),now));
        }else if(r.op==='session-open'){
          demand(policy.plan.kind==='mobile'&&a.length===3,'MOBILE_SESSION_REQUIRED');publicKey(a[1]);
          demand(a[1]!==m.hostKey&&a[1]!==m.viewerKey&&a[1]!==policy.plan.operationKey,'KEYS_MUST_DIFFER');
          proofKey=m.viewerKey;checkAccessProof(r,proofKey);const caps=capabilities(a[2],'mobile');demand(caps.every(cap=>policy.plan.capabilities.includes(cap)),'CAPABILITY_DENIED');
          this.requirePhoneInviteSafety(m,now);
          const s:Session={id:r.id,communityId:c.id,enrollmentId:m.enrollmentId,publicKey:a[1] as string,capabilities:caps,sequence:0,lastHumanAt:now,expiresAt:now+ACCESS_IDLE_MS,closed:false,revision:policy.revision};
          this.store.put(`access-session:${s.id}`,s,s.expiresAt+ACCESS_PLAN_MS);this.store.put(`access-current-session:${m.enrollmentId}`,s.id,s.expiresAt+ACCESS_PLAN_MS);
          kind='session';payload=this.useSession(s,now);
        }else if(r.op==='activity'||r.op==='session-close'||r.op==='session-status'){
          demand(policy.plan.kind==='mobile'&&a.length===(r.op==='activity'?4:2));const s=this.liveSession(a[1],m,policy);
          proofKey=s.publicKey;checkAccessProof(r,proofKey);
          if(r.op==='activity'){
            demand(integer(a[2])&&a[2]===s.sequence+1&&['touch','key','action'].includes(a[3] as string),'INVALID_ACTIVITY');
            const observedAt=Math.min(now,r.at);demand(observedAt>=s.lastHumanAt,'INVALID_ACTIVITY');
            s.sequence++;s.lastHumanAt=observedAt;s.expiresAt=observedAt+ACCESS_IDLE_MS;
          }else if(r.op==='session-close'){s.closed=true;}
          this.store.put(`access-session:${s.id}`,s,s.expiresAt+ACCESS_PLAN_MS);
          kind=s.closed?'session-closed':'session';payload=s.closed?{sessionId:s.id}:this.useSession(s,now);
        }else if(r.op==='relay-ticket'){
          demand(a.length===5&&RELAY_PURPOSES.includes(a[1] as RelayPurpose)&&uuid(a[2])&&(a[3]==='host'||a[3]==='client'));
          const purpose=a[1] as RelayPurpose,role=a[3] as 'host'|'client';let expiry=now+ACCESS_LEASE_MS,sessionId:string|null=null,caps=policy.plan.capabilities;
          demand(purpose!=='screen'||role!=='host','RECEIVER_TICKET_REQUIRED');
          demand(policy.plan.kind!=='desktop'||purpose==='screen','COMPONENT_TICKET_REQUIRED');
          demand(accessRelayRoleAllowed(policy.plan.kind,purpose,role),'INVALID_TICKET_ROLE');
          if(policy.plan.kind==='mobile'){const s=this.liveSession(a[4],m,policy);proofKey=s.publicKey;caps=s.capabilities;expiry=Math.min(expiry,s.expiresAt);sessionId=s.id;demand(role==='client','MOBILE_CANNOT_HOST');}
          else demand(a[4]===null,'INVALID_SESSION');
          checkAccessProof(r,proofKey);demand(accessPurposeAllowed(caps,purpose,role),'CAPABILITY_DENIED');
          const ticket:AccessRelayTicket={version:1,ticketId:r.id,communityId:c.id,enrollmentId:m.enrollmentId,deviceId:m.deviceId,deviceKind:policy.plan.kind,
            connectionId:a[2],publicKey:proofKey,purpose,role,sessionId,revision:policy.revision,issuedAt:now,expiresAt:Math.min(now+30_000,expiry),leaseExpiresAt:expiry};
          kind='ticket';payload=ticket;
        }else if(r.op==='join-notices'){
          demand(a.length===1);checkAccessProof(r,proofKey);kind='join-notices';payload=this.joinNotices(c,m,now);
        }else if(r.op==='join-revoke'){
          // The member's own biometric (or owner-presence) key: undoing a join is a deliberate act at that device.
          demand(a.length===2&&uuid(a[1]));proofKey=m.viewerKey;checkAccessProof(r,proofKey);
          demand(this.joinLog(c,now).some(x=>x.enrollmentId===a[1]),'JOIN_NOT_FOUND');
          const target=this.store.get<Member>(`member:${a[1]}`);demand(target&&this.joinRevocable(target,m),'JOIN_NOT_REVOCABLE');
          target.revokedAt=now;c.revision++;this.store.remove(`push:${target.enrollmentId}`);this.store.remove('safety-subscription:'+target.enrollmentId);
          this.store.put(`member:${target.enrollmentId}`,target);this.store.put(`community:${c.id}`,c);
          // A removal says a key holder may not be trusted: no Mac joins by itself again until the deployment changes the generation.
          if(this.autoJoin&&target.platform==='mac')this.store.put(`access-auto-join-suspended:${c.id}`,this.autoJoin.generation);
          kind='join-revoked';payload={communityId:c.id,enrollmentId:target.enrollmentId,revision:c.revision,autoJoin:this.autoJoinState(c)};
        }else throw new Fault('INVALID_OPERATION');
      }
    }
    const nonce=this.store.get<string>(`access-nonce:${fingerprint(proofKey!)}:${r.nonce}`);demand(nonce===undefined||nonce===r.id,'REPLAYED_NONCE');
    return this.record(r,proofKey!,this.reply(r,kind!,payload,now),phoneInviteReceipt);
  }
  /** Only the private DO binding calls this. The public Worker does not expose the admission URL. */
  admitTicket(value:unknown):AccessRelayTicket{
    return this.store.transaction(()=>{
      const fields=verifyAccessEnvelope(value,this.issuerPublic);demand(fields[1]==='ticket');const ticket=fields[4] as AccessRelayTicket;
      exact(ticket,['version','ticketId','communityId','enrollmentId','deviceId','deviceKind','connectionId','publicKey','purpose','role','sessionId','revision','issuedAt','expiresAt','leaseExpiresAt']);
      demand(ticket.version===1&&[ticket.ticketId,ticket.communityId,ticket.enrollmentId,ticket.deviceId,ticket.connectionId].every(uuid)
        &&['desktop','mobile'].includes(ticket.deviceKind)&&RELAY_PURPOSES.includes(ticket.purpose)
        &&['host','client'].includes(ticket.role)&&(ticket.sessionId===null||uuid(ticket.sessionId))
        &&[ticket.revision,ticket.issuedAt,ticket.expiresAt,ticket.leaseExpiresAt].every(integer)&&ticket.revision>0,'INVALID_TICKET');
      publicKey(ticket.publicKey);
      const now=this.clock();demand(fields[2]===ticket.ticketId&&ticket.issuedAt===fields[3]
        &&ticket.issuedAt<=now&&ticket.expiresAt>now&&ticket.expiresAt<=ticket.issuedAt+30_000&&ticket.expiresAt<=ticket.leaseExpiresAt
        &&ticket.leaseExpiresAt>now&&ticket.leaseExpiresAt<=ticket.issuedAt+ACCESS_LEASE_MS,'TICKET_EXPIRED');
      const member=this.member(ticket.enrollmentId),policy=this.policy(member);demand(ticket.communityId===member.communityId&&ticket.deviceId===member.deviceId&&ticket.deviceKind===policy.plan.kind&&ticket.revision===policy.revision,'STALE_AUTHORIZATION');
      demand(accessRelayRoleAllowed(ticket.deviceKind,ticket.purpose,ticket.role),'INVALID_TICKET_ROLE');
      let caps=policy.plan.capabilities;
      if(ticket.deviceKind==='mobile'){const session=this.liveSession(ticket.sessionId,member,policy);demand(ticket.publicKey===session.publicKey&&ticket.leaseExpiresAt<=session.expiresAt&&ticket.role==='client','SESSION_EXPIRED');caps=session.capabilities;}
      else demand(ticket.sessionId===null&&ticket.publicKey===(ticket.purpose==='screen'?(ticket.role==='host'?member.hostKey:policy.plan.operationKey):policy.plan.controlKey),'INVALID_PROOF');
      demand(accessPurposeAllowed(caps,ticket.purpose,ticket.role),'CAPABILITY_DENIED');
      const key=`access-ticket-used:${ticket.ticketId}`;demand(!this.store.get(key),'TICKET_ALREADY_USED');this.store.put(key,true,ticket.leaseExpiresAt);
      return ticket;
    });
  }
}
