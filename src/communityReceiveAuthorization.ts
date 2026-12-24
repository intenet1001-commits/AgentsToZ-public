type MainLink={readonly verifiedMain:boolean;request(value:Record<string,unknown>):Promise<Record<string,unknown>>};
/**
 * `rebindable` (receive protocol 2, 2026-11-14): this Mac registered again, so Control's stored policy names the old
 * registration and allows nothing. Only the person's approval in Control turns receiving on for the new registration; every
 * block carries over. An older Control answers protocol 1, which has no such field: it reads as false.
 */
export interface CommunityReceiveSnapshot {configured:boolean;authorized:boolean;rebindable:boolean;communityId:string|null;profileId:string|null;deviceId:string|null;issuerRevision:number|null;expiresAt:number;policy:{revision:number;allowRemote:boolean;blockedDevices:string[];blockedConnections:{deviceId:string;instance:string;until:number}[]}}
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const object=(v:unknown,keys:string[]):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const V1_KEYS=['success','halted','receiveProtocolVersion','configured','authorized','communityId','profileId','deviceId','issuerRevision','expiresAt','policy','restorationRequiresAuthentication'];
const V2_KEYS=[...V1_KEYS,'rebindable'];
/** How long an older Control's refusal of the version field keeps this broker on protocol 1 before asking for 2 again. */
export const RECEIVE_PROTOCOL_1_RETRY_MS=60_000;
/** One audited Main broker. No JS setting can grant or restore reception; the Native policy owns revisions. */
export class CommunityReceiveAuthorization {
  private latest:CommunityReceiveSnapshot|null=null;
  private revision=0;
  private pending?:{id:string;state:string};
  private pendingBase?:Pick<CommunityReceiveSnapshot,'communityId'|'profileId'|'deviceId'|'issuerRevision'>&{revision:number};
  private protocol1Until=-Infinity;
  constructor(private readonly link:MainLink,private readonly now=Date.now,private readonly refreshAuthority?:()=>Promise<void>){}
  current(){const v=this.latest;return this.link.verifiedMain&&v&&v.expiresAt>this.now()?v:null;}
  /**
   * Control is updated apart from the main app. A newer Control answers protocol 2 only when asked; an older one refuses the
   * field before running anything (`invalid-request`, not dispatched), so the same read is asked again in its exact shape.
   */
  private async status(legacyRestricted:boolean){
    if(this.now()>=this.protocol1Until){
      const r=await this.link.request({operation:'community-receive-status',legacyRestricted,receiveProtocolVersion:2});
      if(!(r.success===false&&r.code==='invalid-request'&&r.notDispatched===true))return r;
      this.protocol1Until=this.now()+RECEIVE_PROTOCOL_1_RETRY_MS;
    }
    return this.link.request({operation:'community-receive-status',legacyRestricted});
  }
  async refresh(legacyRestricted:boolean):Promise<CommunityReceiveSnapshot>{
    try{
      if(!this.link.verifiedMain)throw Error('verified Main required');
      const pending=this.pending;
      if(pending?.state==='pending'){
        const r=await this.link.request({operation:'community-receive-review-status',reviewId:pending.id});
        if(this.pending===pending&&pending.state==='pending'&&r.success===true&&r.reviewId===pending.id
          &&['pending','approved','denied','expired','unknown'].includes(String(r.state)))pending.state=String(r.state);
      }
      let r=await this.status(legacyRestricted);
      // A renewed lease can fix an expired one; it cannot undo a new registration, so a rebindable answer is final.
      if(r.success===true&&r.configured===true&&r.authorized===false&&r.rebindable!==true&&this.refreshAuthority){await this.refreshAuthority();r=await this.status(legacyRestricted);}
      const p=r.policy,clock=this.now(),version=r.receiveProtocolVersion;
      if(!this.link.verifiedMain||!(version===1&&object(r,V1_KEYS)||version===2&&object(r,V2_KEYS)&&typeof r.rebindable==='boolean')
        ||r.success!==true||r.halted!==false||typeof r.configured!=='boolean'||typeof r.authorized!=='boolean'||r.restorationRequiresAuthentication!==true
        ||!Number.isSafeInteger(r.expiresAt)||(r.expiresAt as number)<=clock||(r.expiresAt as number)>clock+5000
        ||!object(p,['revision','allowRemote','blockedDevices','blockedConnections'])||!Number.isSafeInteger(p.revision)||p.revision<this.revision||typeof p.allowRemote!=='boolean'
        ||!Array.isArray(p.blockedDevices)||p.blockedDevices.length>64||!p.blockedDevices.every(uuid)||new Set(p.blockedDevices).size!==p.blockedDevices.length
        ||!Array.isArray(p.blockedConnections)||p.blockedConnections.length>256||!p.blockedConnections.every((b:unknown)=>object(b,['deviceId','instance','until'])&&uuid(b.deviceId)&&/^[0-9a-f]{32}$/.test(b.instance)&&Number.isSafeInteger(b.until)&&b.until>0)
        ||(r.authorized===true||r.rebindable===true)&&(!r.configured||!uuid(r.communityId)||!uuid(r.profileId)||!uuid(r.deviceId)||!Number.isSafeInteger(r.issuerRevision)||(r.issuerRevision as number)<1)
        // A rebind needs a stored policy for another registration: never both current and rebindable.
        ||r.rebindable===true&&(r.authorized!==false||p.revision<1))throw Error('원격 수신의 Native 권한을 확인하지 못했습니다.');
      this.revision=p.revision;this.latest={...structuredClone(r),rebindable:r.rebindable===true} as unknown as CommunityReceiveSnapshot;return this.latest;
    }catch(error){this.latest=null;throw error;}
  }
  reviewState(){return this.pending?{...this.pending}:null;}
  reviewBase(id:string){return this.pending?.id===id&&this.pendingBase?{...this.pendingBase}:null;}
  async restrict(change:Readonly<Record<string,unknown>>){
    this.latest=null;if(!this.link.verifiedMain)throw Error('verified Main required');
    const r=await this.link.request({operation:'community-receive-restrict',change});
    if(r.success!==true||r.halted!==false||r.restricted!==true||!Number.isSafeInteger(r.revision))throw Error('Native 차단 저장을 확인하지 못했습니다. 원격 입력을 중단했습니다.');
    this.revision=Math.max(this.revision,r.revision as number);return this.refresh(true);
  }
  /**
   * The person's restore. After a new registration (`rebindable`) the same review is a new consent: Control asks the owner
   * once and enables the new registration with every block kept. It never turns on by itself.
   */
  async review(change:Readonly<Record<string,unknown>>,legacyRestricted:boolean){
    const status=await this.refresh(legacyRestricted);
    if(!status.authorized&&!status.rebindable)throw Error('공통 등록과 기존 전체 Mac 상시 허용을 먼저 확인하세요.');
    if(this.pending?.state==='pending')throw Error('권한관리 인증을 이미 검토 중입니다. 다시 승인 요청하지 않습니다.');
    const id=crypto.randomUUID(),pending={id,state:'unknown'};this.pending=pending;
    this.pendingBase={communityId:status.communityId,profileId:status.profileId,deviceId:status.deviceId,issuerRevision:status.issuerRevision,revision:status.policy.revision};
    const r=await this.link.request({operation:'community-receive-review',requestId:id,expectedRevision:status.policy.revision,change});
    if(r.success!==true||r.halted!==false||r.reviewId!==id||!['pending','approved','denied','expired','unknown'].includes(String(r.state)))throw Error('권한관리 검토 결과가 미확정입니다. 자동 재요청하지 않습니다.');
    pending.state=String(r.state);return {...pending};
  }
}
