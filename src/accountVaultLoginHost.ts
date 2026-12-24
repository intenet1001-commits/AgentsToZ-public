/** Credential-free Workroom login requests. The native app, not this ledger, owns approval and secrets. */
import {randomBytes} from 'node:crypto';
import {AGENT_SIGN_IN_ORIGINS,loginUrlFromOutput,mailVaultSlot} from './accountVault';
import {cliAccountAgent,cliAccountId,cliAccountLabel,type CliAccountAgent} from './cliAccountProtocol';

const ID=/^[A-Za-z0-9_-]{8,160}$/, TOKEN=/^[a-f0-9]{64}$/;
const TTL=600_000, RETAIN=600_000, MAX=128, MAX_ACTIVE=4;
export type LoginState='pending'|'approving'|'approved'|'cancelled'|'expired'|'failed'|'unknown';
export type UseState='pending'|'working'|'filled'|'link-opened'|'not-found'|'human-turn'|'unknown';
export type UseKind='credential-fill'|'mail-code';
export type LoginRequest={requestId:string;sessionId:string;targetId:string;agent:CliAccountAgent;accountId:string;accountLabel:string;origin:string;mailAddress?:string;expiresAt:number;state:LoginState;flow:'waiting'|'starting'|'ready'|'opened'|'complete'|'human-turn';grantId?:string};
export type UseRequest={requestId:string;loginRequestId:string;sessionId:string;targetId:string;grantId:string;agent:CliAccountAgent;accountId:string;mailAddress?:string;operation:UseKind;expiresAt:number;state:UseState};
type InternalLogin=LoginRequest&{used:Set<UseKind>;loginUrl?:string};

export class AccountVaultLoginHost {
 private readonly logins=new Map<string,InternalLogin>();
 private readonly uses=new Map<string,UseRequest>();
 constructor(private readonly clock=Date.now,private readonly random=()=>randomBytes(32).toString('hex')){}
 private sweep(){const now=this.clock();for(const [id,r] of this.logins){
   if(now>=r.expiresAt){delete r.loginUrl;if(r.state==='pending')r.state='expired';else if(r.state==='approving')r.state='unknown';else if(r.state==='approved')r.state='expired';}
   if(now>=r.expiresAt+RETAIN)this.logins.delete(id);
  }
  for(const [id,r] of this.uses){if(now>=r.expiresAt&&(r.state==='pending'||r.state==='working'))r.state='unknown';if(now>=r.expiresAt+RETAIN)this.uses.delete(id);}
 }
 private token(){const id=this.random();if(!TOKEN.test(id)||this.logins.has(id)||this.uses.has(id))throw Error('요청 ID를 만들지 못했습니다.');return id;}
 private copy(r:InternalLogin):LoginRequest{const {used:_,loginUrl:__,...v}=r;return {...v};}
 create(sessionId:string,targetId:string,input:{agent:unknown;accountId:unknown;accountLabel:unknown;mailAddress?:unknown}):LoginRequest{
  this.sweep();if(!ID.test(sessionId)||!ID.test(targetId)||!cliAccountAgent(input.agent)||!cliAccountId(input.accountId)||!cliAccountLabel(input.accountLabel))throw Error('계정 정보를 확인하세요.');
  let mailAddress:string|undefined;if(input.mailAddress!==undefined){if(typeof input.mailAddress!=='string')throw Error('메일 계정을 확인하세요.');const slot=mailVaultSlot(input.mailAddress);if(!slot||slot.slice(5)!==input.mailAddress)throw Error('메일 계정을 확인하세요.');mailAddress=slot.slice(5);}
  const active=(v:InternalLogin)=>v.state==='pending'||v.state==='approving'||v.state==='approved'&&v.flow!=='complete';
  if(this.logins.size+this.uses.size>=MAX||[...this.logins.values()].filter(active).length>=MAX_ACTIVE)throw Error('계정 요청이 너무 많습니다.');
  if([...this.logins.values()].some(v=>v.sessionId===sessionId&&active(v)))throw Error('이 워크룸의 로그인 요청이 진행 중입니다.');
  const requestId=this.token();const r:InternalLogin={requestId,sessionId,targetId,agent:input.agent,accountId:input.accountId,accountLabel:input.accountLabel,origin:AGENT_SIGN_IN_ORIGINS[input.agent],...(mailAddress?{mailAddress}:{}),expiresAt:this.clock()+TTL,state:'pending',flow:'waiting',used:new Set()};
  this.logins.set(requestId,r);return this.copy(r);
 }
 get(requestId:string,sessionId:string,targetId:string):LoginRequest|null{this.sweep();const r=this.logins.get(requestId);return r&&r.sessionId===sessionId&&r.targetId===targetId?this.copy(r):null;}
 pending(sessionId:string,targetId:string):LoginRequest|null{this.sweep();const r=[...this.logins.values()].find(v=>v.sessionId===sessionId&&v.targetId===targetId&&v.state==='pending');return r?this.copy(r):null;}
 current(sessionId:string,targetId:string):LoginRequest|null{this.sweep();const matches=[...this.logins.values()].filter(v=>v.sessionId===sessionId&&v.targetId===targetId&&v.state==='approved');const r=matches.find(v=>v.flow!=='complete')??matches.at(-1);return r?this.copy(r):null;}
 claim(requestId:string,sessionId:string,targetId:string):LoginRequest|null{const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='pending')return null;const item=this.logins.get(requestId)!;item.state='approving';return this.copy(item);}
 /** The approval window never opened (another keychain window still open): nothing was approved, so the request waits for the person again. A lost or late result stays unknown. */
 release(requestId:string,sessionId:string,targetId:string):boolean{const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='approving')return false;this.logins.get(requestId)!.state='pending';return true;}
 cancel(requestId:string,sessionId:string,targetId:string):boolean{const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='pending')return false;this.logins.get(requestId)!.state='cancelled';return true;}
 finish(requestId:string,sessionId:string,targetId:string,result:'approved'|'cancelled'|'failed'|'unknown',grantId?:string):LoginRequest|null{
  const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='approving')return null;
  if(result==='approved'?typeof grantId!=='string'||!TOKEN.test(grantId):grantId!==undefined)return null;
  if(grantId&&[...this.logins.values()].some(v=>v.grantId===grantId))return null;
  const item=this.logins.get(requestId)!;item.state=result;if(grantId)item.grantId=grantId;return this.copy(item);
 }
 start(requestId:string,sessionId:string,targetId:string):LoginRequest|null{const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='approved'||r.flow!=='waiting')return null;const item=this.logins.get(requestId)!;item.flow='starting';const timer=setTimeout(()=>this.failStart(requestId),30_000);timer.unref?.();return this.copy(item);}
 setLoginUrl(requestId:string,url:string):boolean{
  this.sweep();const r=this.logins.get(requestId);if(!r||r.state!=='approved'||r.flow!=='starting'||url.length>8192||loginUrlFromOutput(r.agent,url)!==url)return false;
  r.loginUrl=url;r.flow='ready';const timer=setTimeout(()=>{if(this.logins.get(requestId)===r)delete r.loginUrl;this.sweep();},Math.max(0,r.expiresAt-this.clock()));timer.unref?.();return true;
 }
 failStart(requestId:string){const r=this.logins.get(requestId);if(r&&r.state==='approved'&&r.flow==='starting')r.flow='human-turn';}
 finishLogin(requestId:string,success:boolean){this.sweep();const r=this.logins.get(requestId);if(!r||r.state!=='approved')return;delete r.loginUrl;r.flow=success?'complete':'human-turn';}
 takeLoginUrl(requestId:string,sessionId:string,targetId:string):{flow:LoginRequest['flow'];url?:string;agent:CliAccountAgent}|null{
  const r=this.get(requestId,sessionId,targetId);if(!r||r.state!=='approved')return null;const item=this.logins.get(requestId)!;
  if(item.flow!=='ready'||!item.loginUrl)return {flow:item.flow,agent:item.agent};
  const url=item.loginUrl;delete item.loginUrl;item.flow='opened';return {flow:'ready',url,agent:item.agent};
 }
 requestUse(grantId:string,sessionId:string,targetId:string,operation:UseKind):UseRequest{
  this.sweep();if(!TOKEN.test(grantId)||!['credential-fill','mail-code'].includes(operation))throw Error('승인을 확인하세요.');
  const login=[...this.logins.values()].find(v=>v.grantId===grantId&&v.sessionId===sessionId&&v.targetId===targetId);
  if(!login||login.state!=='approved'||!['opened','human-turn'].includes(login.flow)||login.used.has(operation)||operation==='mail-code'&&!login.mailAddress)throw Error('사용 가능한 승인과 로그인 화면을 확인하세요.');
  if(this.logins.size+this.uses.size>=MAX||[...this.uses.values()].filter(v=>v.state==='pending'||v.state==='working').length>=MAX_ACTIVE||[...this.uses.values()].some(v=>v.sessionId===sessionId&&['pending','working'].includes(v.state)))throw Error('진행 중인 입력을 확인하세요.');
  const requestId=this.token();login.used.add(operation);
  const use:UseRequest={requestId,loginRequestId:login.requestId,sessionId,targetId,grantId,agent:login.agent,accountId:login.accountId,...(login.mailAddress?{mailAddress:login.mailAddress}:{}),operation,expiresAt:login.expiresAt,state:'pending'};
  this.uses.set(requestId,use);return {...use};
 }
 getUse(requestId:string,sessionId:string,targetId:string):UseRequest|null{this.sweep();const r=this.uses.get(requestId);return r&&r.sessionId===sessionId&&r.targetId===targetId?{...r}:null;}
 pendingUse(sessionId:string,targetId:string):UseRequest|null{this.sweep();const r=[...this.uses.values()].find(v=>v.sessionId===sessionId&&v.targetId===targetId&&v.state==='pending');return r?{...r}:null;}
 claimUse(requestId:string,sessionId:string,targetId:string):UseRequest|null{const r=this.getUse(requestId,sessionId,targetId);if(!r||r.state!=='pending')return null;const item=this.uses.get(requestId)!;item.state='working';return {...item};}
 finishUse(requestId:string,sessionId:string,targetId:string,result:'filled'|'link-opened'|'not-found'|'human-turn'|'unknown'):UseRequest|null{const r=this.getUse(requestId,sessionId,targetId);if(!r||r.state!=='working'||!['filled','link-opened','not-found','human-turn','unknown'].includes(result)||result==='link-opened'&&r.operation!=='mail-code')return null;const item=this.uses.get(requestId)!;item.state=result;return {...item};}
}
