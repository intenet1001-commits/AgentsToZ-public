import {closeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import type {Duplex} from 'node:stream';
import {InheritedSocketStream} from './computerUseMainLink';
import {nativeHandoffResetExpression,type BrowserCdp,type CdpSendOptions} from './workroomCdpTransport';
import {WorkroomBrowserError} from './workroomBrowserErrorCodes';
import {AGENT_TAB_NAME} from './workroomBrowserProtocol';

/** The embedded browser (native/workroom-browser) has no remote debugging port. Its DevTools traffic reaches this sidecar
 * only over one private socket the Tauri main process created and this process inherited: possession of that descriptor
 * is the authority. Wire version 1: 4-byte big-endian length + one UTF-8 JSON object, at most 4 MiB, exact keys.
 * Anything malformed closes the whole link. Each channel is a real CDP child session of one Workroom's own view. */
export const NATIVE_DEVTOOLS_MAX_FRAME=4*1024*1024;
// MAX_TARGETS is native's tab limit per Workroom (lib.rs TABS_PER_WORKROOM, devtools_bridge MAX_TARGETS).
const MAX_ID=2**31-1,MAX_REQUESTS=16,MAX_QUEUED_BYTES=256*1024,MAX_TARGETS=16,MAX_BACKLOG=256,MAX_LATE=64,MAX_TIMEOUT=120_000;
/** Detach frames bypass the write budget (a channel must always be releasable) but not this hard bound: a peer that
 * stops reading for this long has lost the link. */
const HARD_QUEUED_BYTES=4*MAX_QUEUED_BYTES;
const WIRE_ID=/^[A-Za-z0-9._:-]{1,160}$/,SAFE_ID=/^[A-Za-z0-9_-]{8,160}$/,METHOD=/^[A-Za-z]+\.[A-Za-z]+$/;
/** A native tab name (lib.rs `safe_tab`): `main`, the panel's `t…`, or an AI tab `ai<n>`. */
const TAB_NAME=/^[a-z0-9]{1,16}$/;
export const NATIVE_REFUSALS=['invalid-request','engine-unavailable','view-not-found','view-closed','native-attach-refused','channel-limit','timeout','credential-protected','not-held','tab-limit','not-agent-tab','open-refused'] as const;

export const NATIVE_CLOSE_REASONS=['detached','target-closed','agent-detached','replaced','link-closed','limit','credential-protected'] as const;
export type NativeRefusal=typeof NATIVE_REFUSALS[number];
export type NativeCloseReason=typeof NATIVE_CLOSE_REASONS[number];
/** `tab` (「탭 빌려주기」 T1): the view's native tab name, sent by a current engine; an older one sends four keys. */
export type NativeTarget={targetId:string;type:'page';url:string;title:string;tab?:string};
/** One CDP command for a channel. `sessionId` is the channel's own session or a descendant CDP announced under it. */
export type NativeCdpCommand={id:number;method:string;params?:Record<string,unknown>;sessionId:string};
/** `size` is the frame's payload size in bytes. */
export type NativeChannelListener={message:(msg:Record<string,unknown>,size:number)=>void;closed:(reason:NativeCloseReason)=>void};
export class NativeDevToolsError extends Error {
 constructor(readonly code:string){super(`Native browser link: ${code}`);this.name='NativeDevToolsError';}
}
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const wireInt=(v:unknown):v is number=>Number.isInteger(v)&&(v as number)>=1&&(v as number)<=MAX_ID;
const wireId=(v:unknown):v is string=>typeof v==='string'&&WIRE_ID.test(v);
const exact=(v:Record<string,unknown>,keys:readonly string[])=>{const own=Object.keys(v);return own.length===keys.length&&keys.every(k=>Object.hasOwn(v,k));};
const DECODER=new TextDecoder('utf-8',{fatal:true});
type Request={kind:'attach'|'list'|'open'|'close';resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>};
type Channel={listener?:NativeChannelListener;backlog:[Record<string,unknown>,number][];ended?:NativeCloseReason};
export class NativeDevToolsLink {
 private chunks:Buffer[]=[];private total=0;private closed=false;private queued=0;private lastReq=0;
 private readonly requests=new Map<number,Request>();
 /** Timed-out attaches: a late `attached` for one of them is detached, never handed out. */
 private readonly late=new Set<number>();
 private readonly channels=new Map<number,Channel>();
 private readonly closers=new Set<()=>void>();
 constructor(private readonly stream:Duplex){
  stream.on('data',(chunk:Buffer)=>this.receive(Buffer.from(chunk)));
  stream.on('error',()=>this.close());stream.on('end',()=>this.close());stream.on('close',()=>this.close());
 }
 get available(){return !this.closed;}
 /** Opens a channel to the view of `workroom` whose discovered target is `target`: a CDP session native attached to it.
  * `anchor` (a lease's own link, 「탭 빌려주기」): native attaches only a view of that lent tab's lease (`not-held`). */
 attach(workroom:string,target:string,timeoutMs=5000,anchor?:string):Promise<{channel:number;sessionId:string}>{
  if(!wireId(target)||anchor!==undefined&&!wireId(anchor))return Promise.reject(new NativeDevToolsError('invalid-request'));
  return this.request('attach',workroom,timeoutMs,{target,...(anchor!==undefined?{anchor}:{})});
 }
 /** That Workroom's live page views with a known target (at most 16, its whole tab limit). Native also probes the target
  * of a view still without one, so a hidden tab nobody shows is found. */
 list(workroom:string,timeoutMs=5000):Promise<NativeTarget[]>{return this.request('list',workroom,timeoutMs,{});}
 /** Opens a hidden AI background tab of `workroom` at about:blank (F11). Without `anchor` native refuses unless the AI
  * holds every tab of that Workroom (`not-held`); with one (the lent tab's target, sent as `target`) only that tab must be
  * lent and open (`view-closed` once it closed). Resolves to the new tab's native name; its target comes through `list`. */
 openTab(workroom:string,timeoutMs=5000,anchor?:string):Promise<{tab:string}>{
  if(anchor!==undefined&&!wireId(anchor))return Promise.reject(new NativeDevToolsError('invalid-request'));
  return this.request('open',workroom,timeoutMs,anchor!==undefined?{target:anchor}:{});
 }
 /** Closes one AI background tab by its target; native refuses a tab the person opened (`not-agent-tab`), and with an
  * `anchor` one of another lease (`not-held`). */
 closeTab(workroom:string,target:string,timeoutMs=5000,anchor?:string):Promise<{tab:string}>{
  if(!wireId(target)||anchor!==undefined&&!wireId(anchor))return Promise.reject(new NativeDevToolsError('invalid-request'));
  return this.request('close',workroom,timeoutMs,{target,...(anchor!==undefined?{anchor}:{})});
 }
 private request(kind:Request['kind'],workroom:string,timeoutMs:number,extra:Record<string,string>):Promise<any>{
  if(this.closed)return Promise.reject(new NativeDevToolsError('unavailable'));
  if(typeof workroom!=='string'||!WIRE_ID.test(workroom)||!SAFE_ID.test(workroom)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_TIMEOUT)return Promise.reject(new NativeDevToolsError('invalid-request'));
  if(this.requests.size>=MAX_REQUESTS)return Promise.reject(new NativeDevToolsError('busy'));
  let req=this.lastReq;do{req=req>=MAX_ID?1:req+1;}while(this.requests.has(req)||this.late.has(req));
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{
    if(!this.requests.delete(req))return;
    if(kind==='attach'){this.late.add(req);if(this.late.size>MAX_LATE)this.late.delete(this.late.values().next().value!);}
    reject(new NativeDevToolsError('timeout'));
   },timeoutMs);timer.unref?.();
   // Registered before the write, so even an immediate answer finds its request.
   this.requests.set(req,{kind,resolve,reject,timer});
   try{this.write({v:1,t:kind,req,workroom,...extra},true);}catch(e){clearTimeout(timer);this.requests.delete(req);reject(e);return;}
   this.lastReq=req;
  });
 }
 /** Forwards one CDP command. Throws (nothing written) when it is invalid, the channel is gone or the link is busy. */
 send(channel:number,msg:NativeCdpCommand){
  if(this.closed)throw new NativeDevToolsError('unavailable');
  if(!plain(msg)||Object.keys(msg).some(k=>!['id','method','params','sessionId'].includes(k))||!wireInt(msg.id)||typeof msg.method!=='string'||msg.method.length>128||!METHOD.test(msg.method)
   ||msg.params!==undefined&&!plain(msg.params)||!wireId(msg.sessionId))throw new NativeDevToolsError('invalid-request');
  if(!this.channels.has(channel)||this.channels.get(channel)!.ended)throw new NativeDevToolsError('channel-closed');
  this.write({v:1,t:'send',ch:channel,msg:{id:msg.id,method:msg.method,...(msg.params!==undefined?{params:msg.params}:{}),sessionId:msg.sessionId}},true);
 }
 /** Ends a channel this side opened. Idempotent; nothing more is delivered for it. */
 detach(channel:number){if(this.channels.delete(channel))this.release(channel);}
 private release(channel:number){if(this.closed)return;try{this.write({v:1,t:'detach',ch:channel},false);}catch{/* The link closed itself. */}}
 /** Delivers the channel's messages and its end. Anything that arrived before is delivered first, in order. */
 listen(channel:number,listener:NativeChannelListener):()=>void{
  const c=this.channels.get(channel);
  if(!c||c.listener){queueMicrotask(()=>listener.closed(this.closed?'link-closed':'detached'));return()=>{};}
  c.listener=listener;
  for(const [msg,size] of c.backlog.splice(0)){if(this.channels.get(channel)!==c)break;this.call(()=>listener.message(msg,size));}
  if(c.ended&&this.channels.get(channel)===c){this.channels.delete(channel);const reason=c.ended;this.call(()=>listener.closed(reason));}
  return()=>{if(this.channels.get(channel)?.listener===listener)c.listener=undefined;};
 }
 onClose(fn:()=>void):()=>void{if(this.closed){fn();return()=>{};}this.closers.add(fn);return()=>{this.closers.delete(fn);};}
 private call(fn:()=>void){try{fn();}catch{/* A listener's failure never breaks the link's framing. */}}
 private write(value:Record<string,unknown>,budget:boolean){
  if(this.closed)throw new NativeDevToolsError('unavailable');
  let body:Buffer;try{body=Buffer.from(JSON.stringify(value),'utf8');}catch{throw new NativeDevToolsError('invalid-request');}
  if(body.length<2||body.length>NATIVE_DEVTOOLS_MAX_FRAME)throw new NativeDevToolsError('request-too-large');
  const size=body.length+4;
  if(budget&&this.queued+size>MAX_QUEUED_BYTES)throw new NativeDevToolsError('busy');
  if(this.queued+size>HARD_QUEUED_BYTES){this.close();throw new NativeDevToolsError('unavailable');}
  const header=Buffer.alloc(4);header.writeUInt32BE(body.length);this.queued+=size;
  // A write error means the peer may have read part of a frame: the link is over, nothing is resent.
  try{this.stream.write(Buffer.concat([header,body]),error=>{this.queued-=size;if(error)this.close();});}
  catch{this.close();throw new NativeDevToolsError('unavailable');}
 }
 private receive(chunk:Buffer){
  if(this.closed)return;
  this.chunks.push(chunk);this.total+=chunk.length;
  while(!this.closed&&this.total>=4){
   if(this.chunks[0]!.length<4)this.chunks=[Buffer.concat(this.chunks,this.total)];
   const size=this.chunks[0]!.readUInt32BE(0);
   if(size<2||size>NATIVE_DEVTOOLS_MAX_FRAME){this.close();return;}
   if(this.total<size+4)return;
   const all=this.chunks.length===1?this.chunks[0]!:Buffer.concat(this.chunks,this.total);
   const body=all.subarray(4,size+4),rest=all.subarray(size+4);this.chunks=rest.length?[rest]:[];this.total=rest.length;
   let value:unknown;try{value=JSON.parse(DECODER.decode(body));}catch{this.close();return;}
   if(!this.frame(value,size))this.close();
  }
 }
 /** false = protocol violation. */
 private frame(v:unknown,size:number):boolean{
  if(!plain(v)||v.v!==1||typeof v.t!=='string')return false;
  if(v.t==='attached'){
   if(!exact(v,['v','t','req','ch','sessionId'])||!wireInt(v.req)||!wireInt(v.ch)||!wireId(v.sessionId))return false;
   if(this.channels.has(v.ch))return false;
   const r=this.requests.get(v.req);
   if(!r){
    // A channel nobody waits for is released at once. A late answer is expected; one never asked for is a violation.
    const late=this.late.delete(v.req);this.release(v.ch);return late;
   }
   if(r.kind!=='attach')return false;
   this.finish(v.req,r);this.channels.set(v.ch,{backlog:[]});r.resolve({channel:v.ch,sessionId:v.sessionId});return true;
  }
  if(v.t==='refused'){
   if(!exact(v,['v','t','req','code'])||!wireInt(v.req)||!(NATIVE_REFUSALS as readonly unknown[]).includes(v.code))return false;
   const r=this.requests.get(v.req);if(!r){this.late.delete(v.req);return true;}
   this.finish(v.req,r);r.reject(new NativeDevToolsError(v.code as string));return true;
  }
  if(v.t==='tab'){
   if(!exact(v,['v','t','req','tab'])||!wireInt(v.req)||typeof v.tab!=='string'||!AGENT_TAB_NAME.test(v.tab))return false;
   const r=this.requests.get(v.req);if(!r)return true;
   if(r.kind!=='open'&&r.kind!=='close')return false;
   this.finish(v.req,r);r.resolve({tab:v.tab});return true;
  }
  if(v.t==='targets'){
   if(!exact(v,['v','t','req','targets'])||!wireInt(v.req)||!Array.isArray(v.targets)||v.targets.length>MAX_TARGETS)return false;
   const targets:NativeTarget[]=[];
   for(const t of v.targets){
    if(!plain(t)||!(exact(t,['targetId','type','url','title'])||exact(t,['targetId','type','url','title','tab'])&&typeof t.tab==='string'&&TAB_NAME.test(t.tab))
     ||!wireId(t.targetId)||t.type!=='page'||typeof t.url!=='string'||typeof t.title!=='string')return false;
    targets.push({targetId:t.targetId,type:'page',url:t.url,title:t.title,...(typeof t.tab==='string'?{tab:t.tab}:{})});
   }
   const r=this.requests.get(v.req);if(!r)return true;
   if(r.kind!=='list')return false;
   this.finish(v.req,r);r.resolve(targets);return true;
  }
  if(v.t==='msg'){
   if(!exact(v,['v','t','ch','msg'])||!wireInt(v.ch)||!plain(v.msg))return false;
   // A channel this side already detached may still be answered while native processes that detach.
   const c=this.channels.get(v.ch);if(!c||c.ended)return true;
   if(c.listener){const l=c.listener;this.call(()=>l.message(v.msg as Record<string,unknown>,size));}
   else if(c.backlog.push([v.msg,size])>MAX_BACKLOG){c.backlog=[];c.ended='limit';this.release(v.ch);}
   return true;
  }
  if(v.t==='closed'){
   if(!exact(v,['v','t','ch','reason'])||!wireInt(v.ch)||!(NATIVE_CLOSE_REASONS as readonly unknown[]).includes(v.reason))return false;
   const c=this.channels.get(v.ch);if(!c||c.ended)return true;
   const reason=v.reason as NativeCloseReason;
   if(c.listener){this.channels.delete(v.ch);const l=c.listener;this.call(()=>l.closed(reason));}else c.ended=reason;
   return true;
  }
  return false;
 }
 private finish(req:number,r:Request){clearTimeout(r.timer);this.requests.delete(req);}
 /** Ends the link: every request is rejected, every channel ends as link-closed and native drops them all. */
 close(){
  if(this.closed)return;this.closed=true;this.chunks=[];this.total=0;
  const requests=[...this.requests.values()];this.requests.clear();this.late.clear();
  for(const r of requests){clearTimeout(r.timer);r.reject(new NativeDevToolsError('link-closed'));}
  const channels=[...this.channels.values()];this.channels.clear();
  for(const c of channels){const l=c.listener;if(l)this.call(()=>l.closed('link-closed'));}
  const closers=[...this.closers];this.closers.clear();for(const fn of closers)this.call(fn);
  this.stream.destroy();
 }
}

const LOST='Chrome connection lost; mutation outcome may be unknown.',REFUSED='Chrome refused the bounded operation.';
const MAY_EXIST='The new tab did not answer in time; it may exist. Check the tab strip before opening another.';
const MAX_PENDING=16,MAX_MESSAGE=2_000_000,MAX_SESSIONS=64,CREATE_POLLS=40,CREATE_POLL_MS=125;
type Pending={resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>;channel:number};
type ChannelState={root:string;targetId:string;sessions:Set<string>;off:()=>void;announced:boolean};
const targetInfo=(t:NativeTarget)=>({targetId:t.targetId,type:'page',title:t.title,url:t.url});
/** Which of `listed` is the AI tab native named `tab`: by name on a current engine. An older engine (four keys) has no
 * names: only without a lease anchor is a before/after diff still sound (nothing else can add a tab while the AI holds the
 * whole Workroom); with one the person's own "+" may add a tab meanwhile, so it is unknown. */
export function nativeCreatedTarget(before:ReadonlySet<string>,listed:readonly NativeTarget[],tab:string,anchored:boolean):{found:string}|{wait:true}|{unknown:true}{
 const fresh=listed.filter(t=>!before.has(t.targetId));
 if(listed.some(t=>t.tab!==undefined)){const named=fresh.filter(t=>t.tab===tab);return named.length===1?{found:named[0]!.targetId}:named.length>1?{unknown:true}:{wait:true};}
 if(anchored)return fresh.length?{unknown:true}:{wait:true};
 return fresh.length===1?{found:fresh[0]!.targetId}:fresh.length>1?{unknown:true}:{wait:true};
}
/** `BrowserCdp` for ONE Workroom's embedded views, with the semantics of WorkroomCdpTransport. It emulates exactly the
 * browser-level calls WorkroomBrowserHost makes on owned browsers; nothing else reaches the browser level. Each attached
 * page is a native channel; its session and the descendants CDP announced under it route on that channel. */
export class NativeDevToolsTransport implements BrowserCdp {
 private next=0;private closed=false;
 private readonly pending=new Map<number,Pending>();
 /** Browser-level calls in flight (list/attach). They count toward the same bound and end with the transport. */
 private readonly roots=new Set<(e:Error)=>void>();
 private readonly channels=new Map<number,ChannelState>();
 private readonly owner=new Map<string,number>();private readonly parents=new Map<string,string>();
 private readonly events=new Set<(m:string,p:any,s?:string)=>void>();private readonly closers=new Set<()=>void>();
 private readonly offLink:()=>void;private readonly timeoutMs:number;
 /** 「탭 빌려주기」: the lent tab's target when this transport is a lease's own (stage 1); its attaches, opens and closes
  * name it, so native keeps them inside that lease. Undefined: the frame model, frames unchanged. */
 private readonly anchor?:string;
 constructor(private readonly link:NativeDevToolsLink,private readonly workroom:string,{timeoutMs=8000,anchor}:{timeoutMs?:number;anchor?:string}={}){
  this.timeoutMs=timeoutMs;if(anchor!==undefined)this.anchor=anchor;this.offLink=link.onClose(()=>this.close());
 }
 send(method:string,params:Record<string,unknown>={},sessionId?:string,options:CdpSendOptions={}):Promise<any>{
  if(this.closed)return Promise.reject(new Error('Chrome disconnected.'));
  if(this.pending.size+this.roots.size>=MAX_PENDING)return Promise.reject(new Error('Browser queue full.'));
  const reset=options.handoffReset;
  if(reset&&(sessionId===undefined||method!=='Runtime.evaluate'||!Number.isSafeInteger(reset.epoch)||reset.epoch<=0||
   typeof params?.contextId!=='number'||!Number.isSafeInteger(params.contextId)||params.contextId<=0||
   params.returnByValue!==true||!exact(params,['expression','contextId','returnByValue'])||
   params.expression!==nativeHandoffResetExpression(reset.epoch)))return Promise.reject(new Error(REFUSED));
  if(sessionId===undefined)return this.root(method,params??{},options);
  const channel=this.owner.get(sessionId);if(channel===undefined)return Promise.reject(new Error(REFUSED));
  do{this.next=this.next>=MAX_ID?1:this.next+1;}while(this.pending.has(this.next));
  const id=this.next,abandonable=options.read??reset;
  return new Promise((resolve,reject)=>{
   try{this.link.send(channel,{id,method,params:params??{},sessionId});}
   catch(e){reject(new Error(e instanceof NativeDevToolsError&&e.code==='busy'?'Browser queue full.':REFUSED));return;}
   // Mutations with unknown outcomes still close the connection. A dropped handoff reply leaves the lease ungranted.
   const timer=setTimeout(()=>{if(!abandonable){this.close();return;}const p=this.pending.get(id);if(p){this.pending.delete(id);p.reject(new Error('The page did not answer in time.'));}},abandonable?Math.min(Math.max(abandonable.timeoutMs,100),8000):this.timeoutMs);
   this.pending.set(id,{resolve,reject,timer,channel});
  });
 }
 private root(method:string,params:Record<string,unknown>,options:CdpSendOptions):Promise<any>{
  const wait=options.read?Math.min(Math.max(options.read.timeoutMs,100),8000):5000;
  if(method==='Target.getTargets')return this.track(this.list(wait).then(targets=>({targetInfos:targets.map(targetInfo)})));
  if(method==='Target.getTargetInfo'){
   const id=params.targetId;if(typeof id!=='string')return Promise.reject(new Error(REFUSED));
   return this.track(this.list(wait).then(targets=>{const t=targets.find(t=>t.targetId===id);if(!t)throw new Error(REFUSED);return {targetInfo:targetInfo(t)};}));
  }
  if(method==='Target.attachToTarget'){
   const id=params.targetId;if(typeof id!=='string'||params.flatten!==true||Object.keys(params).some(k=>k!=='targetId'&&k!=='flatten'))return Promise.reject(new Error(REFUSED));
   return this.track(this.attach(id));
  }
  if(method==='Target.detachFromTarget'){
   const sid=params.sessionId,channel=typeof sid==='string'?this.owner.get(sid):undefined,c=channel===undefined?undefined:this.channels.get(channel);
   if(!c||typeof sid!=='string')return Promise.reject(new Error(REFUSED));
   if(sid!==c.root)return this.send('Target.detachFromTarget',{sessionId:sid},this.parents.get(sid)!,options);
   this.drop(channel!,c);this.link.detach(channel!);
   // As CDP does, the session's end is announced at the browser level.
   this.emit('Target.detachedFromTarget',{sessionId:c.root,targetId:c.targetId});
   return Promise.resolve({});
  }
  // An embedded view is shown by its trusted frame in the app, never brought forward over CDP.
  if(method==='Target.activateTarget')return Promise.resolve({});
  // An AI background tab (F11): native opens a hidden, locked view of this Workroom only, never a window or another
  // Workroom's page. The CDP shape the host uses is kept, but only `about:blank` + `background:true`; the host navigates it.
  // `anchor` (not CDP): the lent tab the host's lease names; it must be this transport's own when it has one.
  if(method==='Target.createTarget'){
   const anchor=params.anchor;
   if(params.url!=='about:blank'||params.background!==true||Object.keys(params).some(k=>k!=='url'&&k!=='background'&&k!=='anchor')
    ||anchor!==undefined&&(!wireId(anchor)||this.anchor!==undefined&&anchor!==this.anchor))return Promise.reject(new Error(REFUSED));
   return this.track(this.createTarget(wait,(anchor as string|undefined)??this.anchor));
  }
  if(method==='Target.closeTarget'){
   const id=params.targetId;if(typeof id!=='string'||Object.keys(params).some(k=>k!=='targetId'))return Promise.reject(new Error(REFUSED));
   return this.track(this.link.closeTab(this.workroom,id,wait,this.anchor).then(()=>({success:true}),e=>{throw this.refusal(e);}));
  }
  return Promise.reject(new Error(REFUSED));
 }
 private list(wait:number){return this.link.list(this.workroom,wait).catch(e=>{throw this.refusal(e);});}
 /** The new tab's target is the listed view whose native tab name is the one the open answered (T2): with a lent tab
  * the person's own "+" keeps working, so a list diff could pick the person's new tab. An older engine lists no names;
  * then the target this Workroom's list did not have before is used only without an anchor (see `nativeCreatedTarget`).
  * Native discovers a hidden view's target only when asked (`list` probes it), so this asks a few times. Without it in
  * time the outcome is unknown: the tab may exist, and the person sees it in the tab strip. */
 private async createTarget(wait:number,anchor?:string){
  const before=new Set((await this.list(wait)).map(t=>t.targetId));
  // Only a refusal native answered before creating anything is a refusal. A local timeout of the open itself, or any failure
  // once the open succeeded (a list that fails or times out), leaves a tab that may exist: unknown, never "rejected".
  let tab:string;
  try{({tab}=await this.link.openTab(this.workroom,wait,anchor));}
  catch(e){if(e instanceof NativeDevToolsError&&e.code==='timeout')throw new Error(MAY_EXIST);throw this.refusal(e);}
  for(let i=0;i<CREATE_POLLS;i++){
   let listed;
   try{listed=await this.link.list(this.workroom,wait);}catch{throw new Error(MAY_EXIST);}
   const created=nativeCreatedTarget(before,listed,tab,anchor!==undefined);
   if('found' in created)return {targetId:created.found};
   if('unknown' in created)break;
   await new Promise(r=>setTimeout(r,CREATE_POLL_MS));
  }
  throw new Error(MAY_EXIST);
 }
 private refusal(e:unknown){
  if(e instanceof NativeDevToolsError&&(e.code==='unavailable'||e.code==='link-closed'))return new Error(LOST);
  return new WorkroomBrowserError('target-lost',`Native browser refused the page${e instanceof NativeDevToolsError?` (${e.code})`:''}.`);
 }
 private async attach(targetId:string){
  let opened:{channel:number;sessionId:string};
  try{opened=await this.link.attach(this.workroom,targetId,5000,this.anchor);}catch(e){throw this.refusal(e);}
  const {channel,sessionId}=opened;
  // Closed while native attached it (the caller was already told), or a session id already in use: never keep it.
  if(this.closed||this.owner.has(sessionId)){this.link.detach(channel);throw new Error(LOST);}
  const c:ChannelState={root:sessionId,targetId,sessions:new Set([sessionId]),off:()=>{},announced:false};
  this.channels.set(channel,c);this.owner.set(sessionId,channel);
  c.off=this.link.listen(channel,{message:(m,size)=>this.message(channel,m,size),closed:reason=>this.ended(channel,reason)});
  return {sessionId};
 }
 private track<T>(work:Promise<T>):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
   const entry=(e:Error)=>reject(e);this.roots.add(entry);
   work.then(v=>{if(this.roots.delete(entry))resolve(v);},e=>{if(this.roots.delete(entry))reject(e);});
  });
 }
 private message(channel:number,msg:Record<string,unknown>,size:number){
  if(this.closed)return;
  if(size>MAX_MESSAGE){this.close();return;}
  const c=this.channels.get(channel);if(!c)return;
  if(typeof msg.id==='number'){
   const p=this.pending.get(msg.id);if(!p||p.channel!==channel)return;
   clearTimeout(p.timer);this.pending.delete(msg.id);msg.error?p.reject(new Error(REFUSED)):p.resolve(msg.result??{});return;
  }
  if(typeof msg.method!=='string')return;
  const params=plain(msg.params)?msg.params:{},sid=typeof msg.sessionId==='string'?msg.sessionId:undefined;
  if(sid===undefined){
   // The only browser-level event a channel carries: its own session's end.
   if(msg.method==='Target.detachedFromTarget'&&params.sessionId===c.root&&!c.announced){c.announced=true;this.emit(msg.method,params);}
   return;
  }
  if(!c.sessions.has(sid))return;
  const child=params.sessionId;
  if(msg.method==='Target.attachedToTarget'&&wireId(child)&&!this.owner.has(child)&&c.sessions.size<MAX_SESSIONS){c.sessions.add(child);this.owner.set(child,channel);this.parents.set(child,sid);}
  if(msg.method==='Target.detachedFromTarget'&&typeof child==='string'&&child!==c.root&&c.sessions.has(child))this.forget(c,child);
  this.emit(msg.method,params,sid);
 }
 private forget(c:ChannelState,session:string){
  c.sessions.delete(session);this.owner.delete(session);this.parents.delete(session);
  for(const [child,parent] of [...this.parents])if(parent===session&&c.sessions.has(child))this.forget(c,child);
 }
 /** Native ended a channel: its commands are unknown, and the page leaves as CDP would announce it. */
 private ended(channel:number,reason:NativeCloseReason){
  const c=this.channels.get(channel);if(!c||this.closed)return;
  this.drop(channel,c);
  if(reason==='link-closed')return; // The link's own close ends this whole transport.
  if(!c.announced)this.emit('Target.detachedFromTarget',{sessionId:c.root,targetId:c.targetId});
  if(reason==='target-closed')this.emit('Target.targetDestroyed',{targetId:c.targetId});
 }
 private drop(channel:number,c:ChannelState){
  this.channels.delete(channel);c.off();
  for(const s of c.sessions){this.owner.delete(s);this.parents.delete(s);}
  for(const [id,p] of [...this.pending])if(p.channel===channel){clearTimeout(p.timer);this.pending.delete(id);p.reject(new Error(LOST));}
 }
 private emit(method:string,params:any,sessionId?:string){for(const fn of [...this.events]){try{fn(method,params,sessionId);}catch{/* One listener never stops another. */}}}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}
 onClose(fn:()=>void){if(this.closed)fn();else this.closers.add(fn);}
 /** Rejects everything as unknown and detaches this transport's own channels; the shared link stays open. */
 close(){
  if(this.closed)return;this.closed=true;this.offLink?.();
  for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error(LOST));}this.pending.clear();
  const roots=[...this.roots];this.roots.clear();for(const reject of roots)reject(new Error(LOST));
  for(const [channel,c] of this.channels){c.off();this.link.detach(channel);}
  this.channels.clear();this.owner.clear();this.parents.clear();
  for(const fn of this.closers)fn();this.closers.clear();this.events.clear();
 }
}

type DevToolsSocketAddon={protect:(descriptor:number)=>boolean;stop:(descriptor:number)=>void};
function inheritedLink():NativeDevToolsLink|null{
 const raw=process.env.PORTMGR_WORKROOM_BROWSER_FD;delete process.env.PORTMGR_WORKROOM_BROWSER_FD;
 if(!raw||!/^\d{1,6}$/.test(raw))return null;
 const descriptor=Number(raw);if(descriptor<3)return null;
 if(process.platform!=='darwin'||process.env.PORTMGR_BUNDLED_SIDECAR!=='1'){try{closeSync(descriptor);}catch{}return null;}
 try{
  // Same Node-API addon as the computer-use link; protect() only marks this descriptor close-on-exec, synchronously,
  // before any provider or shell module can spawn. No path, port or token stands in for the inherited endpoint.
  const native=require(join(dirname(process.execPath),'agentstoz-api-sidecar-control-link.node')) as DevToolsSocketAddon;
  if(native.protect(descriptor)!==true)throw Error('unsafe-private-socket');
  return new NativeDevToolsLink(new InheritedSocketStream(descriptor,native));
 }catch{try{closeSync(descriptor);}catch{}return null;}
}
/** A missing link means no embedded-browser DevTools at all, including development: nothing substitutes for it. */
export const inheritedWorkroomBrowserLink=inheritedLink();
