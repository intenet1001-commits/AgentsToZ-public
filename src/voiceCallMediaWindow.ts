/** C0 internal PCM flow control: mono PCM16LE, input16kHz/output24kHz.
 * The adapter must authenticate/decrypt the bound epoch and preserve transport order before calling this layer.
 * This is not a remote route, crypto envelope, call grant or task receipt; send/end only enqueue to that adapter.
 * Credit means contiguous peer consumption, not socket receipt, transcription, playback heard or task completion.
 */
export interface CallMediaBinding {
  callId:string;voiceSessionId:string;hostId:string;deviceId:string;epoch:string;direction:'input'|'output';
}
export interface CallPcmFrame {binding:Readonly<CallMediaBinding>;sequence:number;pcm:Uint8Array}
export interface CallPcmCredit {binding:Readonly<CallMediaBinding>;consumedThrough:number}
export const CALL_PCM_CHUNK_BYTES=4_000;
export const CALL_PCM_MAX_FRAMES=64;
export const CALL_PCM_LAG_MS=1_000;
export const CALL_PCM_MAX_STREAM_MS=15*60_000;
export class CallMediaError extends Error {constructor(readonly code:string){super(code);this.name='CallMediaError';}}
export interface CallMediaClock {
  now():number;
  schedule(callback:()=>void,milliseconds:number):()=>void;
}
export const callMediaClock:CallMediaClock={now:()=>performance.now(),schedule:(callback,ms)=>{const timer=setTimeout(callback,ms);return()=>clearTimeout(timer);}};
const fields=['callId','voiceSessionId','hostId','deviceId','epoch','direction'] as const;
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function callMediaBinding(value:CallMediaBinding):Readonly<CallMediaBinding>{
  if(!exact(value,fields))throw new CallMediaError('CALL_MEDIA_BINDING');
  for(const key of fields.filter(k=>k!=='direction'))if(typeof value[key]!=='string'||!/^[A-Za-z0-9_-]{8,160}$/.test(value[key])||['__proto__','prototype','constructor'].includes(value[key]))throw new CallMediaError('CALL_MEDIA_BINDING');
  if(value.direction!=='input'&&value.direction!=='output')throw new CallMediaError('CALL_MEDIA_BINDING');
  return Object.freeze({...value});
}
const sameBinding=(a:Readonly<CallMediaBinding>,b:CallMediaBinding)=>exact(b,fields)&&fields.every(k=>a[k]===b[k]);
const pcmLimit=(binding:Readonly<CallMediaBinding>)=>binding.direction==='input'?32_000:48_000;
function checkPcm(pcm:Uint8Array){if(!(pcm instanceof Uint8Array)||pcm.byteLength<2||pcm.byteLength>CALL_PCM_CHUNK_BYTES||pcm.byteLength%2)throw new CallMediaError('CALL_MEDIA_PCM');}

/** Capture never waits for a packet RTT. Only consumed-byte credit releases the finite window. */
export class CallPcmSender {
  readonly binding:Readonly<CallMediaBinding>;
  private next=1;private credited=0;private bytes=0;private totalBytes=0;private closed=false;private finishing=false;private reason:string|null=null;private observerFailed=false;private startedAt:number;
  private pending=new Map<number,{bytes:number;at:number}>();private cancelTimer?:()=>void;
  constructor(binding:CallMediaBinding,private deps:{authorize():void;send(frame:CallPcmFrame):void;end(binding:Readonly<CallMediaBinding>,lastSequence:number):void;closed(reason:string):void;clock?:CallMediaClock}){this.binding=callMediaBinding(binding);this.startedAt=this.clock.now();}
  private get clock(){return this.deps.clock??callMediaClock;}
  get status(){return {closed:this.closed,reason:this.reason,observerFailed:this.observerFailed,finishing:this.finishing,pendingBytes:this.bytes,pendingFrames:this.pending.size,totalBytes:this.totalBytes,lastSent:this.next-1,consumedThrough:this.credited};}
  private active(){if(this.closed)throw new CallMediaError('CALL_MEDIA_CLOSED');try{this.deps.authorize();}catch{throw new CallMediaError('CALL_MEDIA_REVOKED');}if(this.clock.now()-this.startedAt>=CALL_PCM_MAX_STREAM_MS)throw new CallMediaError('CALL_MEDIA_LIMIT');const first=this.pending.values().next().value;if(first&&this.clock.now()-first.at>=CALL_PCM_LAG_MS)throw new CallMediaError('CALL_MEDIA_LAG');}
  private timer(){
    this.cancelTimer?.();this.cancelTimer=undefined;const first=this.pending.values().next().value;
    if(!this.closed&&first)this.cancelTimer=this.clock.schedule(()=>{try{this.active();this.timer();}catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_REVOKED');}},Math.max(1,CALL_PCM_LAG_MS-(this.clock.now()-first.at)));
  }
  private finishIfReady(){
    if(!this.finishing||this.pending.size)return;
    this.active();this.deps.end(this.binding,this.next-1);this.close('complete');
  }
  push(pcm:Uint8Array){
    try{
      this.active();if(this.finishing)throw new CallMediaError('CALL_MEDIA_FINISHING');checkPcm(pcm);
      if(this.pending.size>=CALL_PCM_MAX_FRAMES||this.bytes+pcm.byteLength>pcmLimit(this.binding))throw new CallMediaError('CALL_MEDIA_BACKPRESSURE');
      if(!Number.isSafeInteger(this.next)||this.totalBytes+pcm.byteLength>pcmLimit(this.binding)*CALL_PCM_MAX_STREAM_MS/1000)throw new CallMediaError('CALL_MEDIA_LIMIT');
      const sequence=this.next++;this.pending.set(sequence,{bytes:pcm.byteLength,at:this.clock.now()});this.bytes+=pcm.byteLength;this.totalBytes+=pcm.byteLength;this.timer();
      // Native capture buffers can be reused immediately. No audio copy is retained for retransmission.
      this.deps.send({binding:this.binding,sequence,pcm:pcm.slice()});return sequence;
    }catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_TRANSPORT');throw e;}
  }
  credit(value:CallPcmCredit){
    try{
      this.active();if(!exact(value,['binding','consumedThrough'])||!sameBinding(this.binding,value.binding)||!Number.isSafeInteger(value.consumedThrough)||value.consumedThrough<this.credited||value.consumedThrough>=this.next)throw new CallMediaError('CALL_MEDIA_CREDIT');
      for(const [sequence,p] of this.pending){if(sequence>value.consumedThrough)break;this.bytes-=p.bytes;this.pending.delete(sequence);}
      this.credited=value.consumedThrough;this.timer();this.finishIfReady();
    }catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_REVOKED');throw e;}
  }
  endCapture(){try{this.active();this.finishing=true;this.finishIfReady();}catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_TRANSPORT');throw e;}}
  close(reason='stopped'){
    if(this.closed)return;this.closed=true;this.reason=reason;this.cancelTimer?.();this.cancelTimer=undefined;this.pending.clear();this.bytes=0;
    try{this.deps.closed(reason);}catch{this.observerFailed=true;}
  }
}

/** Internal ordered input consumer. Authentication and exclusive epoch ownership belong to the adapter.
 * consume resolves only after provider append. Output needs a separate native prefetch/playback queue;
 * waiting for each buffer to finish before scheduling the next one would introduce audible gaps.
 * It must fence the final media effect synchronously; a resolved promise is never a task receipt.
 */
export class CallPcmReceiver {
  readonly binding:Readonly<CallMediaBinding>;
  private next=1;private consumedThrough=0;private bytes=0;private totalBytes=0;
  private closed=false;private finishing=false;private draining=false;private endingAt:number|null=null;
  private reason:string|null=null;private observerFailed=false;private startedAt:number;
  private queue:Array<{sequence:number;pcm:Uint8Array;at:number}>=[];private cancelTimer?:()=>void;
  constructor(binding:CallMediaBinding,private deps:{authorize():void;consume(frame:CallPcmFrame):void|Promise<void>;credit(credit:CallPcmCredit):void;end():void|Promise<void>;closed(reason:string):void;clock?:CallMediaClock}){
    this.binding=callMediaBinding(binding);if(this.binding.direction!=='input')throw new CallMediaError('CALL_MEDIA_DIRECTION');this.startedAt=this.clock.now();
  }
  private get clock(){return this.deps.clock??callMediaClock;}
  get status(){return {closed:this.closed,reason:this.reason,observerFailed:this.observerFailed,finishing:this.finishing,pendingBytes:this.bytes,pendingFrames:this.queue.length,totalBytes:this.totalBytes,consumedThrough:this.consumedThrough};}
  private active(){
    if(this.closed)throw new CallMediaError('CALL_MEDIA_CLOSED');
    try{this.deps.authorize();}catch{throw new CallMediaError('CALL_MEDIA_REVOKED');}
    if(this.clock.now()-this.startedAt>=CALL_PCM_MAX_STREAM_MS)throw new CallMediaError('CALL_MEDIA_LIMIT');
    const oldest=this.queue[0]?.at??this.endingAt;
    if(oldest!==null&&oldest!==undefined&&this.clock.now()-oldest>=CALL_PCM_LAG_MS)throw new CallMediaError('CALL_MEDIA_LAG');
  }
  private timer(){
    this.cancelTimer?.();this.cancelTimer=undefined;
    const oldest=this.queue[0]?.at??this.endingAt;
    if(!this.closed&&oldest!==null&&oldest!==undefined)this.cancelTimer=this.clock.schedule(()=>{
      try{this.active();this.timer();}catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_REVOKED');}
    },Math.max(1,Math.min(CALL_PCM_LAG_MS-(this.clock.now()-oldest),CALL_PCM_MAX_STREAM_MS-(this.clock.now()-this.startedAt))));
  }
  push(frame:CallPcmFrame){
    try{
      this.active();if(this.finishing)throw new CallMediaError('CALL_MEDIA_FINISHING');
      if(!exact(frame,['binding','sequence','pcm'])||!sameBinding(this.binding,frame.binding)||!Number.isSafeInteger(frame.sequence)||frame.sequence!==this.next)throw new CallMediaError('CALL_MEDIA_SEQUENCE');
      checkPcm(frame.pcm);
      if(this.queue.length>=CALL_PCM_MAX_FRAMES||this.bytes+frame.pcm.byteLength>pcmLimit(this.binding))throw new CallMediaError('CALL_MEDIA_BACKPRESSURE');
      if(this.totalBytes+frame.pcm.byteLength>pcmLimit(this.binding)*CALL_PCM_MAX_STREAM_MS/1000)throw new CallMediaError('CALL_MEDIA_LIMIT');
      this.queue.push({sequence:this.next++,pcm:frame.pcm.slice(),at:this.clock.now()});
      this.bytes+=frame.pcm.byteLength;this.totalBytes+=frame.pcm.byteLength;this.timer();this.kick();
    }catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_TRANSPORT');throw e;}
  }
  end(binding:CallMediaBinding,lastSequence:number){
    try{
      this.active();if(this.finishing||!sameBinding(this.binding,binding)||!Number.isSafeInteger(lastSequence)||lastSequence!==this.next-1)throw new CallMediaError('CALL_MEDIA_SEQUENCE');
      this.finishing=true;this.kick();
    }catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_TRANSPORT');throw e;}
  }
  private kick(){if(!this.draining&&!this.closed){this.draining=true;void this.drain();}}
  private async drain(){
    try{
      while(!this.closed&&this.queue.length){
        const frame=this.queue[0];if(!frame)break;this.active();
        await this.deps.consume({binding:this.binding,sequence:frame.sequence,pcm:frame.pcm});
        if(this.closed)return;this.active();
        this.queue.shift();this.bytes-=frame.pcm.byteLength;this.consumedThrough=frame.sequence;this.timer();
        this.deps.credit({binding:this.binding,consumedThrough:this.consumedThrough});
      }
      if(!this.closed&&this.finishing){
        this.active();this.endingAt=this.clock.now();this.timer();await this.deps.end();
        if(this.closed)return;this.active();this.close('complete');
      }
    }catch(e){this.close(e instanceof CallMediaError?e.code:'CALL_MEDIA_CONSUMPTION');}
    finally{this.draining=false;}
  }
  close(reason='stopped'){
    if(this.closed)return;this.closed=true;this.reason=reason;this.cancelTimer?.();this.cancelTimer=undefined;
    // A pending adapter may retain its one in-flight copy until cancellation completes; never replay it.
    this.queue.length=0;this.bytes=0;this.endingAt=null;
    try{this.deps.closed(reason);}catch{this.observerFailed=true;}
  }
}
