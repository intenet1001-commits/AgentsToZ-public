import {createHash,randomBytes} from 'node:crypto';
import {mkdir,lstat,writeFile,link,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {livePushBindingMessage,type LiveReportPushRequest,type LiveReportPushStatus} from './liveReportPushProtocol';
import type {WorkroomThreadStore} from './workroomThreadStore';

const CHALLENGE_MS=2*60_000;
const REPORT_AGE_MS=6*60*60_000;
const hash=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex');
interface Challenge {owner:string;mac:string;expires:number}
interface PushDeps {
 store:Pick<WorkroomThreadStore,'livePushBinding'|'setLivePushBinding'|'hasPendingLivePush'|'pendingLivePush'|'markLivePushQueued'>;
 fingerprint():Promise<string|null>;
 grants():readonly {owner:string;targets:readonly string[];expiresAt:string}[];
 root:string;
 now?():number;
}

/** Only the phone's Screen registration key can nominate it for a Workroom pairing's notifications. */
export class LiveReportPushHost {
 private challenges=new Map<string,Challenge>();
 private draining=false;
 private now:()=>number;
 constructor(private deps:PushDeps){this.now=deps.now??Date.now;}

 async request(owner:string,input:LiveReportPushRequest,active:()=>boolean):Promise<LiveReportPushStatus>{
  const denied=()=>Error('이 모바일 연결의 푸시 권한이 변경되었습니다.');
  if(!active()||!owner.startsWith('device:'))throw denied();
  if(input.operation==='disable'){
   for(const [nonce,binding] of this.challenges)if(binding.owner===owner)this.challenges.delete(nonce);
   this.deps.store.setLivePushBinding(owner,null,active);
   return {state:'disabled'};
  }
  const mac=await this.deps.fingerprint();
  if(!active())throw denied();
  const expires=Date.parse(this.deps.grants().find(g=>g.owner===owner)?.expiresAt??'');
  if(!mac||!/^[a-f0-9]{64}$/.test(mac)||!Number.isFinite(expires)||expires<=this.now())return {state:'unavailable'};
  if(input.operation==='status'){
   const binding=this.deps.store.livePushBinding(owner);
   return binding?.mac===mac&&binding.expires>this.now()?{state:'enabled',mac}:{state:'disabled'};
  }
  if(input.operation==='prepare'){
   for(const [nonce,binding] of this.challenges)if(binding.owner===owner||binding.expires<=this.now())this.challenges.delete(nonce);
   if(this.challenges.size>=64)return {state:'unavailable'};
   const nonce=randomBytes(32).toString('hex');
   this.challenges.set(nonce,{owner,mac,expires:this.now()+CHALLENGE_MS});
   return {state:'challenge',mac,nonce};
  }
  if(input.operation!=='enable')throw denied();
  const challenge=this.challenges.get(input.nonce);
  if(!challenge||challenge.owner!==owner||challenge.mac!==mac||challenge.expires<=this.now())throw Error('이 모바일에서 알림 연결을 다시 시작하세요.');
  const keyBytes=Uint8Array.from(Buffer.from(input.deviceKey,'hex'));
  const key=await crypto.subtle.importKey('raw',keyBytes,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Uint8Array.from(Buffer.from(input.signature,'hex')),new TextEncoder().encode(livePushBindingMessage(mac,input.nonce))))throw Error('휴대폰의 알림 연결 서명을 확인하지 못했습니다.');
  if(this.challenges.get(input.nonce)!==challenge||challenge.expires<=this.now()||!active())throw denied();
  this.challenges.delete(input.nonce);
  this.deps.store.setLivePushBinding(owner,{mac,device:hash(keyBytes),expires,enabledAt:new Date(this.now()).toISOString()},active);
  return {state:'enabled',mac};
 }

 /** The database is the backlog. The Screen app sees only an opaque report ID and an exact registered recipient. */
 async tick(){
  if(this.draining)return;
  this.draining=true;
  try{
   const now=this.now(),since=new Date(now-REPORT_AGE_MS).toISOString();
   if(!this.deps.store.hasPendingLivePush(now,since))return;
   const mac=await this.deps.fingerprint();if(!mac)return;
   const scopes=Object.fromEntries(this.deps.grants().map(g=>[hash(g.owner),g.targets.map(hash)]));
   const rows=this.deps.store.pendingLivePush(mac,since,now,scopes);
   for(const row of rows){
    const id=hash(JSON.stringify([mac,row.device,row.id])).slice(0,32);
    const path=join(this.deps.root,`${id}.json`);
    const temp=join(this.deps.root,`.${id}.${randomBytes(8).toString('hex')}`);
    try{
     await mkdir(this.deps.root,{recursive:true,mode:0o700});
     const directory=await lstat(this.deps.root);
     if(!directory.isDirectory()||directory.uid!==process.getuid?.()||(directory.mode&0o077)!==0)throw Error('라이브 보고 알림 폴더의 권한을 확인하세요.');
     await writeFile(temp,JSON.stringify({mac,device:row.device,report:row.id,at:Date.parse(row.at),nonce:id}),{flag:'wx',mode:0o600});
     if(!this.deps.grants().some(g=>hash(g.owner)===row.owner&&g.targets.some(id=>hash(id)===row.target))||!this.deps.store.pendingLivePush(mac,since,this.now(),{[row.owner]:[row.target]}).some(r=>r.id===row.id&&r.device===row.device))continue;
     await link(temp,path).catch(error=>{if(error?.code!=='EEXIST')throw error;});
     this.deps.store.markLivePushQueued(row.id);
    }finally{await unlink(temp).catch(()=>{});}
   }
  }finally{this.draining=false;}
 }
}
