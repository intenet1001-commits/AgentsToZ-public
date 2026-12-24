import {randomUUID} from 'node:crypto';
import {closeSync,read,write} from 'node:fs';
import {dirname,join} from 'node:path';
import {Duplex} from 'node:stream';
import {SIDECAR_BOOT_ID} from './sidecarBoot';

const MAX_REQUEST=16_384;
export const COMPUTER_USE_MAIN_MAX_RESPONSE=524_288;
const MAX_QUEUED=16,MAX_QUEUED_BYTES=131_072,MAX_TIMEOUT=120_000;
const plain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export class ComputerUseLinkError extends Error {
  constructor(readonly code:string,readonly notDispatched:boolean){super('컴퓨터 유즈 도우미 연결: '+code);}
}
export interface ComputerUseMainRequestOptions {
  signal?:AbortSignal;
  /** Waiting admission does not imply dispatch. A waiting timeout leaves the active operation alone. */
  queueTimeoutMs?:number;
  /** Host-only bounded deadline after the single write; never deserialized from a request body. */
  timeoutMs?:number;
}
type PendingRequest={id:string;bytes:Buffer;resolve:(v:Record<string,unknown>)=>void;reject:(e:Error)=>void;
  timeoutMs:number;timer?:ReturnType<typeof setTimeout>;signal?:AbortSignal;abort?:()=>void};
// Decode the bounded, serialized request only on failure. Log fixed labels even if the caller supplies a
// path, a secret or an object as its operation. The late-reply record keeps only the label.
function diagnosticOperation(bytes:Buffer):string{
  switch(JSON.parse(bytes.toString('utf8')).request?.operation){
    case 'community-component-context': return 'community-component-context';
    case 'community-component-sign': return 'community-component-sign';
    case 'community-component-refresh': return 'community-component-refresh';
    case 'community-adapter-authorize': return 'community-adapter-authorize';
    case 'community-receive-status':case 'community-receive-review-status':
    case 'community-receive-review':case 'community-receive-restrict': return 'community-receive';
    case 'community-anchor-status':case 'community-anchor-propose': return 'community-anchor';
    case 'observe':case 'capture':case 'scope-observe':case 'scope-capture':case 'scope-protected-inspect': return 'observation';
    case 'click':case 'press':case 'set-value':case 'scope-click':case 'scope-type-text':case 'scope-key':
    case 'scope-scroll':case 'scope-drag':case 'scope-focus-app':case 'scope-act': return 'input';
    case 'status':case 'scope-status':case 'receipt':case 'scope-receipt': return 'status';
    case 'request-approval':case 'approval-status':case 'scope-request-approval':case 'scope-approval-status':
    case 'scope-request-secret':case 'scope-secret-status':case 'scope-protected-press':case 'scope-protected-status': return 'approval';
    case 'open-grant':case 'revoke':case 'revoke-session':case 'scope-open-grant':case 'scope-revoke':
    case 'scope-revoke-session':case 'scope-disconnect-owner':case 'scope-standing-off':case 'scope-release-application': return 'grant';
    default: return 'unknown';
  }
}
/** One inherited channel, one write in flight, one bounded FIFO shared by every feature. Nothing is resent.
 * A request whose reply misses its deadline is answered `outcome-unknown` and never written again. The channel itself
 * then waits a bounded time for that one late reply, discards it and carries on (2026-11-19): closing at once left
 * every community and phone receiver at NATIVE_MAIN_REQUIRED until the app restarted, because the inherited socket
 * cannot be re-created. Nothing is written while the late reply is outstanding, so the stream never desynchronises;
 * any other frame, or no reply by `lateReplyMs`, closes the channel as before. */
export class ComputerUseMainLink {
  private buffer=Buffer.alloc(0);
  private closed=false;
  private transportEnded=false;
  private pending?:PendingRequest;
  private queue:PendingRequest[]=[];
  private queuedBytes=0;
  private replies=0;
  private phase:'write-pending'|'write-callback'|'reply-partial'='write-pending';
  /** The id of a written request whose deadline passed; its reply must come next, and is discarded. */
  private late?:{id:string;operation:string;timer:ReturnType<typeof setTimeout>};
  /**
   * `log` names why the link closed (2026-11-07). Every close reads as 「Main unverified」 to the community — a verifier
   * error at start, a stale Main or a 10-second timeout alike — so 2353, 2370 and 2374 could not be told apart. The
   * reply count says whether the link ever worked: 0 means it failed at its first use.
   * `name` marks an inherited link (2026-12-06, Tailscale design C2): its lines end with `link=<name> boot=<run id>`,
   * so they can be matched with Main's own `main link=<name> ... ended <reason>` line in the same log file.
   */
  constructor(private readonly stream:Duplex,private readonly timeoutMs=10_000,private readonly verifyMain?:()=>boolean,
    private readonly log:(line:string)=>void=line=>console.warn(line),private readonly lateReplyMs=MAX_TIMEOUT,
    private readonly name?:'primary'|'reserve'|'windows-workroom',
    private readonly limits={request:MAX_REQUEST,queuedBytes:MAX_QUEUED_BYTES}){
    stream.on('data',(chunk:Buffer)=>this.receive(Buffer.from(chunk)));
    stream.on('error',()=>this.fail('transport-lost'));stream.on('end',()=>this.fail('parent-ended'));
    stream.on('close',()=>this.fail('transport-closed'));
  }
  private get tag(){return this.name?` link=${this.name} boot=${SIDECAR_BOOT_ID}`:'';}
  /** Why the link closed (`fail`'s code, `closed` for a dispose), or null while open. Read by `/api/device-health`, which
   *  must not ask Main anything: `verifiedMain` can close a link. */
  get closeCode():string|null{return this.closedWith;}
  private closedWith:string|null=null;
  get available(){return !this.closed;}
  get canUseCommunityReserve(){return this.transportEnded;}
  /** Audit-token-bound installed, signed Main; rechecked for each remote admission. */
  get verifiedMain(){return !!this.verifyMain&&this.currentMain();}
  private currentMain():boolean{
    if(this.closed)return false;
    if(!this.verifyMain)return true; // Injectable test streams carry no installed-Main claim.
    let trusted=false;try{trusted=this.verifyMain()===true;}catch{}
    if(!trusted)this.fail('main-changed');return trusted&&!this.closed;
  }
  request(request:Record<string,unknown>,options:ComputerUseMainRequestOptions={}):Promise<Record<string,unknown>>{
    if(this.closed)return Promise.reject(new ComputerUseLinkError('unavailable',true));
    if(!this.currentMain())return Promise.reject(new ComputerUseLinkError('main-changed',true));
    const timeoutMs=options.timeoutMs??this.timeoutMs,queueTimeoutMs=options.queueTimeoutMs??this.timeoutMs;
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>MAX_TIMEOUT||!Number.isSafeInteger(queueTimeoutMs)||queueTimeoutMs<1||queueTimeoutMs>MAX_TIMEOUT)return Promise.reject(new ComputerUseLinkError('invalid-timeout',true));
    if(options.signal?.aborted)return Promise.reject(new ComputerUseLinkError('cancelled',true));
    const id=randomUUID();let bytes:Buffer;
    try{bytes=Buffer.from(JSON.stringify({version:1,id,request}));}catch{return Promise.reject(new ComputerUseLinkError('invalid-request',true));}
    if(this.closed)return Promise.reject(new ComputerUseLinkError('unavailable',true));
    if(bytes.length>this.limits.request)return Promise.reject(new ComputerUseLinkError('request-too-large',true));
    if(this.queue.length>=MAX_QUEUED||this.queuedBytes+bytes.length>this.limits.queuedBytes)return Promise.reject(new ComputerUseLinkError('busy',true));
    if(options.signal?.aborted)return Promise.reject(new ComputerUseLinkError('cancelled',true));
    return new Promise((resolve,reject)=>{
      // bytes are the immutable enqueue snapshot; later caller edits can neither change purpose nor append authority.
      const entry:PendingRequest={id,bytes,resolve,reject,timeoutMs,signal:options.signal};
      entry.timer=setTimeout(()=>this.removeWaiting(entry,'queue-timeout'),queueTimeoutMs);entry.timer.unref?.();
      entry.abort=()=>{if(this.pending===entry)this.fail('outcome-unknown');else this.removeWaiting(entry,'cancelled');};
      entry.signal?.addEventListener('abort',entry.abort,{once:true});
      this.queue.push(entry);this.queuedBytes+=bytes.length;this.pump();
    });
  }
  private clean(entry:PendingRequest){if(entry.timer)clearTimeout(entry.timer);entry.signal?.removeEventListener('abort',entry.abort!);}
  private removeWaiting(entry:PendingRequest,code:string){
    const index=this.queue.indexOf(entry);if(index<0)return;
    this.queue.splice(index,1);this.queuedBytes-=entry.bytes.length;this.clean(entry);entry.reject(new ComputerUseLinkError(code,true));this.pump();
  }
  private pump(){
    if(this.closed||this.pending||this.late||!this.queue.length)return;
    if(!this.currentMain())return;
    const entry=this.queue.shift()!;this.queuedBytes-=entry.bytes.length;
    clearTimeout(entry.timer);this.pending=entry;this.phase='write-pending';
    entry.timer=setTimeout(()=>this.expire(entry),entry.timeoutMs);entry.timer.unref?.();
    const header=Buffer.alloc(4);header.writeUInt32BE(entry.bytes.length);
    // write(false) means accepted under backpressure. A write error or cancellation is unknown, never a new write.
    const id=entry.id;
    try{this.stream.write(Buffer.concat([header,entry.bytes]),error=>{
      // A reply can arrive before its write callback. Only advance this frame's own diagnostic phase.
      if((this.pending?.id===id||this.late?.id===id)&&this.phase==='write-pending')this.phase='write-callback';
      if(error)this.fail('transport-lost');
    });}
    catch{this.fail('transport-lost');}
  }
  private receive(chunk:Buffer){
    if(this.closed||!this.currentMain())return;
    if(!this.pending&&!this.late||this.buffer.length+chunk.length>COMPUTER_USE_MAIN_MAX_RESPONSE+4){this.fail('invalid-response');return;}
    this.buffer=Buffer.concat([this.buffer,chunk]);
    if(this.buffer.length<4){if(this.buffer.length)this.phase='reply-partial';return;}
    const size=this.buffer.readUInt32BE(0);
    if(size<2||size>COMPUTER_USE_MAIN_MAX_RESPONSE){this.fail('invalid-response');return;}
    if(this.buffer.length<size+4){this.phase='reply-partial';return;}
    if(this.buffer.length!==size+4){this.fail('unexpected-response');return;}
    let value:unknown;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(this.buffer.subarray(4)));}catch{this.fail('invalid-response');return;}
    const expected=this.late?.id??this.pending?.id;
    if(!plain(value)||Object.keys(value).length!==3||value.version!==1||value.id!==expected||!plain(value.response)){
      this.fail('invalid-response');return;
    }
    if(this.late){
      clearTimeout(this.late.timer);this.late=undefined;this.buffer=Buffer.alloc(0);
      try{this.log(`[ComputerUseMainLink] ${new Date().toISOString()} late reply discarded after ${this.replies} replies${this.tag}`);}catch{}
      this.pump();return;
    }
    if(!this.pending){this.fail('invalid-response');return;}
    const pending=this.pending;this.pending=undefined;this.buffer=Buffer.alloc(0);this.clean(pending);
    ++this.replies;pending.resolve(value.response);
    this.pump();
  }
  /** The written request's deadline passed: it is unknown to its caller; the channel waits for its reply alone. */
  private expire(entry:PendingRequest){
    if(this.closed||this.pending!==entry)return;
    this.pending=undefined;this.clean(entry);
    const timer=setTimeout(()=>this.fail('outcome-unknown'),this.lateReplyMs);timer.unref?.();
    const operation=diagnosticOperation(entry.bytes);
    this.late={id:entry.id,operation,timer};
    try{this.log(`[ComputerUseMainLink] ${new Date().toISOString()} late reply awaited after ${this.replies} replies operation=${operation} phase=${this.phase}${this.tag}`);}catch{}
    entry.reject(new ComputerUseLinkError('outcome-unknown',false));
  }
  private fail(code:string){
    if(this.closed)return;
    this.transportEnded=code==='transport-lost'||code==='transport-closed'||code==='parent-ended';
    this.closed=true;this.closedWith=code;this.buffer=Buffer.alloc(0);
    // Idle closes keep their original message. A write callback describes only local transport progress.
    if(code!=='closed')try{
      const operation=this.late?.operation??(this.pending?diagnosticOperation(this.pending.bytes):undefined);
      const detail=operation?` operation=${operation} phase=${this.phase}`:'';
      this.log(`[ComputerUseMainLink] ${new Date().toISOString()} closed ${code} after ${this.replies} replies${detail}${this.tag}`);
    }catch{}
    if(this.late){clearTimeout(this.late.timer);this.late=undefined;}
    const pending=this.pending;this.pending=undefined;
    if(pending){this.clean(pending);pending.reject(new ComputerUseLinkError(code,false));}
    const queued=this.queue;this.queue=[];this.queuedBytes=0;
    for(const entry of queued){this.clean(entry);entry.reject(new ComputerUseLinkError(code==='outcome-unknown'?'unavailable':code,true));}
    this.stream.destroy();
  }
  dispose(){this.fail('closed');}
}

type PrivateSocketAddon={
  prepare:(descriptor:number)=>boolean;verifiedMain:(descriptor:number)=>boolean;stop:(descriptor:number)=>void;
  prepareCommunity?:(descriptor:number)=>boolean;verifiedCommunity?:(descriptor:number)=>boolean;
};
/** fs.read/write support inherited socket descriptors in Bun 1.4.2; net.Socket({fd}) cannot read them.
 * Shared with the Workroom browser's DevTools link (src/workroomNativeDevTools.ts), which needs only `stop`. */
export class InheritedSocketStream extends Duplex {
  private reading=false;
  constructor(private readonly descriptor:number,private readonly native:Pick<PrivateSocketAddon,'stop'>){super();}
  override _read(){
    if(this.reading||this.destroyed)return;this.reading=true;const buffer=Buffer.alloc(64*1024);
    read(this.descriptor,buffer,0,buffer.length,null,(error,size)=>{
      this.reading=false;if(this.destroyed)return;
      if(error){this.destroy(error);return;}
      this.push(size?buffer.subarray(0,size):null);
    });
  }
  override _write(buffer:Buffer,_encoding:BufferEncoding,done:(error?:Error|null)=>void){
    const send=(offset:number)=>{
      if(this.destroyed){done(Error('private-socket-closed'));return;}
      write(this.descriptor,buffer,offset,buffer.length-offset,null,(error,size)=>{
        if(error){done(error);return;}
        if(size<=0){done(Error('private-socket-stalled'));return;}
        if(offset+size<buffer.length)send(offset+size);else done();
      });
    };send(0);
  }
  override _destroy(error:Error|null,done:(error?:Error|null)=>void){
    try{this.native.stop(this.descriptor);}catch{}
    try{closeSync(this.descriptor);}catch{}
    done(error);
  }
}
function inheritedDescriptor(raw:string|undefined): number | undefined {
  if(!raw||!/^\d{1,6}$/.test(raw))return undefined;
  const descriptor=Number(raw);
  return descriptor>=3?descriptor:undefined;
}

function inheritedLinks() {
  const primary=inheritedDescriptor(process.env.PORTMGR_COMPUTER_USE_FD);
  const reserve=inheritedDescriptor(process.env.PORTMGR_COMMUNITY_IDENTITY_FD);
  delete process.env.PORTMGR_COMPUTER_USE_FD;
  delete process.env.PORTMGR_COMMUNITY_IDENTITY_FD;
  let main:ComputerUseMainLink|null=null, community:(()=>ComputerUseMainLink)|null=null;
  if(primary===undefined&&reserve===undefined)return {main,community};
  try{
    if(process.platform!=='darwin'||process.env.PORTMGR_BUNDLED_SIDECAR!=='1'||primary===undefined)return {main,community};
    // Protect both at import, before any child spawn. Descriptor numbers never grant authority.
    const native=require(join(dirname(process.execPath),'agentstoz-api-sidecar-control-link.node')) as PrivateSocketAddon;
    if(native.prepare(primary)!==true)return {main,community};
    main=new ComputerUseMainLink(new InheritedSocketStream(primary,native),10_000,()=>native.verifiedMain(primary),undefined,undefined,'primary');
    if(reserve!==undefined&&reserve!==primary&&native.prepareCommunity?.(reserve)===true&&native.verifiedCommunity){
      const verify=native.verifiedCommunity;
      if(verify(reserve)){
        // A dormant reserve holds its pinned descriptor without consuming an async read slot.
        community=()=>new ComputerUseMainLink(new InheritedSocketStream(reserve,native),10_000,()=>verify(reserve),undefined,undefined,'reserve');
      }
    }
  }catch{
    // Older or damaged bundles can still use the primary if it was prepared.
  }finally{
    if(primary!==undefined&&!main)try{closeSync(primary);}catch{}
    if(reserve!==undefined&&reserve!==primary&&!community)try{closeSync(reserve);}catch{}
  }
  return {main,community};
}

/** Pick a channel only for a new request. A lost write is never retried and a security/protocol refusal stays closed. */
export function recoverableCommunityIdentityLink(primary:ComputerUseMainLink,openReserve:()=>ComputerUseMainLink){
  let reserve:ComputerUseMainLink|undefined;
  const current=()=>{
    if(primary.available)return primary.verifiedMain?primary:null;
    if(!primary.canUseCommunityReserve)return null;
    reserve??=openReserve();
    return reserve.verifiedMain?reserve:null;
  };
  return {
    get verifiedMain(){return current()!==null;},
    /** The reserve for `/api/device-health`, read without opening it or asking Main anything. */
    get reserveState():'dormant'|'ready'|'closed'{return !reserve?'dormant':reserve.available?'ready':'closed';},
    request(value:Record<string,unknown>){
      const link=current();
      if(!link)return Promise.reject(new ComputerUseLinkError('unavailable',true));
      if(link!==primary){
        const operation=value.operation;
        const permitted=operation==='community-component-context'||operation==='community-component-refresh'
          ||operation==='community-anchor-status'||operation==='community-component-sign'&&(value.purpose==='agent'||value.purpose==='teams');
        if(!permitted)return Promise.reject(new ComputerUseLinkError('operation-not-allowed',true));
      }
      return link.request(value);
    },
  };
}

/** A missing channel is unsupported, including development. No file, HTTP token or caller boolean substitutes it. */
const inherited=inheritedLinks();
export const inheritedComputerUseMainLink=inherited.main;
/** Which links this run inherited and prepared, for the sidecar's first log line. A dormant reserve counts. */
export const inheritedMainLinkNames:readonly string[]=[...(inherited.main?['primary']:[]),...(inherited.community?['reserve']:[])];
export const inheritedCommunityIdentityMainLink=inherited.main&&inherited.community
  ?recoverableCommunityIdentityLink(inherited.main,inherited.community):inherited.main;
