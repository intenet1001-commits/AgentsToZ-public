import {expect,test} from 'bun:test';
import {CallPcmSender,CallPcmReceiver,type CallMediaBinding,type CallMediaClock,type CallPcmFrame} from '../src/voiceCallMediaWindow';
class Clock implements CallMediaClock {
  time=0;private id=0;private queue=new Map<number,{at:number;run:()=>void}>();
  now=()=>this.time;
  schedule=(run:()=>void,ms:number)=>{const id=++this.id;this.queue.set(id,{at:this.time+ms,run});return()=>{this.queue.delete(id);};};
  get timers(){return this.queue.size;}
  advance(ms:number){const target=this.time+ms;let turns=0;for(;;){const next=[...this.queue].sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];if(!next||next[1].at>target)break;if(++turns>20_000)throw Error('unbounded timer');this.time=next[1].at;this.queue.delete(next[0]);next[1].run();}this.time=target;}
}
const binding:CallMediaBinding={callId:'call_0001',voiceSessionId:'voice_0001',hostId:'host_0001',deviceId:'device_01',epoch:'epoch_0001',direction:'input'};
function fixture(direction:'input'|'output'='input'){
 const clock=new Clock(),frames:CallPcmFrame[]=[],closed:string[]=[],ends:number[]=[];let allowed=true;
 const sender=new CallPcmSender({...binding,direction},{clock,authorize:()=>{if(!allowed)throw Error('revoked');},send:frame=>frames.push(frame),end:(_b,last)=>ends.push(last),closed:reason=>closed.push(reason)});
 return {clock,frames,closed,ends,sender,revoke:()=>{allowed=false;}};
}
for(const rtt of [50,125,250,500])test(`continuous 40ms capture preserves all samples at ${rtt}ms RTT without packet-by-packet waiting`,()=>{
 const clock=new Clock(),received:Uint8Array[]=[],expected:Uint8Array[]=[],ends:number[]=[],closed:string[]=[];let maxPending=0;
 let sender:CallPcmSender;
 sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:frame=>{clock.schedule(()=>{expect(frame.sequence).toBe(received.length+1);received.push(frame.pcm);sender.credit({binding:frame.binding,consumedThrough:frame.sequence});},rtt);},end:(_b,last)=>ends.push(last),closed:reason=>closed.push(reason)});
 for(let i=0;i<100;i++){
  const pcm=new Uint8Array(1280).fill(i+1);expected.push(pcm.slice());sender.push(pcm);pcm.fill(0);
  maxPending=Math.max(maxPending,sender.status.pendingBytes);clock.advance(40);
 }
 sender.endCapture();clock.advance(rtt);
 expect(Buffer.concat(received)).toEqual(Buffer.concat(expected));expect(received).toHaveLength(100);expect(ends).toEqual([100]);expect(closed).toEqual(['complete']);expect(maxPending).toBeLessThanOrEqual(32_000);expect(clock.timers).toBe(0);
});
test('a 900ms transient plus 50ms RTT preserves capture order within the one-second budget',()=>{
 const clock=new Clock(),received:number[]=[],closed:string[]=[];let sender:CallPcmSender;
 sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:frame=>{clock.schedule(()=>{received.push(frame.sequence);sender.credit({binding:frame.binding,consumedThrough:frame.sequence});},Math.max(50,950-clock.now()));},end:()=>{},closed:reason=>closed.push(reason)});
 for(let i=0;i<50;i++){sender.push(new Uint8Array(1280));clock.advance(40);}
 sender.endCapture();clock.advance(50);expect(received).toEqual(Array.from({length:50},(_,i)=>i+1));expect(closed).toEqual(['complete']);expect(clock.timers).toBe(0);
});
test('one second without consumed credit stops once, clears memory and never retransmits',()=>{
 const f=fixture();f.sender.push(new Uint8Array(4000));f.clock.advance(900);
 f.sender.credit({binding,consumedThrough:0});f.clock.advance(100);
 expect(f.closed).toEqual(['CALL_MEDIA_LAG']);expect(f.sender.status).toMatchObject({closed:true,pendingBytes:0,pendingFrames:0});expect(f.clock.timers).toBe(0);
 expect(()=>f.sender.push(new Uint8Array(640))).toThrow('CALL_MEDIA_CLOSED');expect(f.frames).toHaveLength(1);expect(f.ends).toEqual([]);
});
test('500ms RTT plus a 900ms stall exceeds the budget and late credit cannot revive the epoch',()=>{
 const clock=new Clock(),closed:string[]=[],ends:number[]=[];let sender:CallPcmSender,frames=0;
 sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:frame=>{frames++;clock.schedule(()=>{expect(()=>sender.credit({binding:frame.binding,consumedThrough:frame.sequence})).toThrow('CALL_MEDIA_CLOSED');},1400-clock.now());},end:(_b,last)=>ends.push(last),closed:r=>closed.push(r)});
 for(let i=0;i<25;i++){sender.push(new Uint8Array(1280));clock.advance(40);}
 expect(closed).toEqual(['CALL_MEDIA_LAG']);clock.advance(500);expect(frames).toBe(25);expect(ends).toEqual([]);expect(sender.status.pendingBytes).toBe(0);expect(clock.timers).toBe(0);
});
test('input and output have distinct finite byte budgets; fragmented frames have a separate metadata cap',()=>{
 for(const [direction,count] of [['input',8],['output',12]] as const){const f=fixture(direction);for(let i=0;i<count;i++)f.sender.push(new Uint8Array(4000));expect(()=>f.sender.push(new Uint8Array(2))).toThrow('CALL_MEDIA_BACKPRESSURE');expect(f.frames).toHaveLength(count);expect(f.clock.timers).toBe(0);}
 const f=fixture();for(let i=0;i<64;i++)f.sender.push(new Uint8Array(2));expect(()=>f.sender.push(new Uint8Array(2))).toThrow('CALL_MEDIA_BACKPRESSURE');expect(f.frames).toHaveLength(64);expect(f.clock.timers).toBe(0);
});
test('duplicate cumulative credit cannot mint capacity or postpone the oldest frame deadline',()=>{
 const f=fixture();f.sender.push(new Uint8Array(4000));f.sender.credit({binding,consumedThrough:1});f.sender.push(new Uint8Array(4000));
 f.clock.advance(900);f.sender.credit({binding,consumedThrough:1});expect(f.sender.status.pendingBytes).toBe(4000);
 f.clock.advance(100);expect(f.closed).toEqual(['CALL_MEDIA_LAG']);expect(f.frames).toHaveLength(2);
});
test('foreign host, device, session, epoch, direction and unissued sequence never release credit',()=>{
 for(const [key,value] of Object.entries({callId:'call_0002',voiceSessionId:'voice_0002',hostId:'host_0002',deviceId:'device_02',epoch:'epoch_0002',direction:'output'})){
  const f=fixture();f.sender.push(new Uint8Array(640));expect(()=>f.sender.credit({binding:{...binding,[key]:value},consumedThrough:1} as any)).toThrow('CALL_MEDIA_CREDIT');expect(f.ends).toEqual([]);expect(f.clock.timers).toBe(0);
 }
 for(const consumedThrough of [-1,2,1.5,Infinity]){const f=fixture();f.sender.push(new Uint8Array(640));expect(()=>f.sender.credit({binding,consumedThrough})).toThrow('CALL_MEDIA_CREDIT');}
 const f=fixture();f.sender.push(new Uint8Array(640));expect(()=>f.sender.credit(Object.assign(Object.create({binding,consumedThrough:1}),{extra1:1,extra2:2}))).toThrow('CALL_MEDIA_CREDIT');
});
test('grant revocation prevents a new frame and fails pending consumption without ending a task',()=>{
 const f=fixture();f.sender.push(new Uint8Array(640));f.revoke();expect(()=>f.sender.credit({binding,consumedThrough:1})).toThrow('CALL_MEDIA_REVOKED');expect(f.ends).toEqual([]);expect(f.frames).toHaveLength(1);expect(f.closed).toEqual(['CALL_MEDIA_REVOKED']);
 const g=fixture();g.revoke();expect(()=>g.sender.push(new Uint8Array(640))).toThrow('CALL_MEDIA_REVOKED');expect(g.frames).toEqual([]);
});
test('capture ending drains consumed input before one end marker; that marker is not a task receipt',()=>{
 const f=fixture();f.sender.push(new Uint8Array(640));f.sender.endCapture();expect(f.ends).toEqual([]);expect(f.sender.status.finishing).toBe(true);
 f.sender.credit({binding,consumedThrough:1});expect(f.ends).toEqual([1]);expect(f.closed).toEqual(['complete']);expect(f.clock.timers).toBe(0);
});
test('an ambiguous transport exception closes the epoch instead of replaying PCM',()=>{
 const clock=new Clock(),frames:CallPcmFrame[]=[],closed:string[]=[];
 const sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:frame=>{frames.push(frame);throw Error('socket may have written');},end:()=>{throw Error('must not end');},closed:r=>closed.push(r)});
 expect(()=>sender.push(new Uint8Array(640))).toThrow('socket may have written');expect(()=>sender.push(new Uint8Array(640))).toThrow('CALL_MEDIA_CLOSED');expect(frames).toHaveLength(1);expect(closed).toEqual(['CALL_MEDIA_TRANSPORT']);expect(clock.timers).toBe(0);
});
test('unlimited fast credit still cannot exceed the finite fifteen-minute PCM allowance',()=>{
 const clock=new Clock(),closed:string[]=[];let sender:CallPcmSender;let frames=0;
 sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:frame=>{frames++;sender.credit({binding,consumedThrough:frame.sequence});},end:()=>{},closed:r=>closed.push(r)});
 for(let i=0;i<7200;i++)sender.push(new Uint8Array(4000));
 expect(sender.status.totalBytes).toBe(28_800_000);expect(()=>sender.push(new Uint8Array(2))).toThrow('CALL_MEDIA_LIMIT');expect(frames).toBe(7200);expect(closed).toEqual(['CALL_MEDIA_LIMIT']);expect(clock.timers).toBe(0);
 const f=fixture();f.clock.advance(900_000);expect(()=>f.sender.push(new Uint8Array(640))).toThrow('CALL_MEDIA_LIMIT');expect(f.frames).toEqual([]);
});
test('a broken close observer cannot retain PCM or leave a live deadline timer',()=>{
 const clock=new Clock();const sender=new CallPcmSender(binding,{clock,authorize:()=>{},send:()=>{},end:()=>{},closed:()=>{throw Error('observer failed');}});
 sender.push(new Uint8Array(640));clock.advance(1000);expect(sender.status).toMatchObject({closed:true,observerFailed:true,pendingBytes:0,pendingFrames:0});expect(clock.timers).toBe(0);
});

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function receiverFixture(){
 const clock=new Clock(),consumed:CallPcmFrame[]=[],credits:number[]=[],closed:string[]=[],ends:number[]=[];
 let allowed=true,resolve!:()=>void;const blocked=new Promise<void>(r=>{resolve=r;});
 const receiver=new CallPcmReceiver(binding,{clock,authorize:()=>{if(!allowed)throw Error('revoked');},consume:frame=>{consumed.push(frame);return blocked;},credit:c=>credits.push(c.consumedThrough),end:()=>{ends.push(1);},closed:r=>closed.push(r)});
 const push=(sequence:number,pcm=new Uint8Array(640))=>receiver.push({binding,sequence,pcm});
 return {clock,consumed,credits,closed,ends,receiver,push,resolve:()=>resolve(),revoke:()=>{allowed=false;}};
}
test('ordered receiver holds credit until each actual consumption and drains before ending once',async()=>{
 const f=receiverFixture(),original=new Uint8Array(640).fill(42);
 f.push(1,original);f.push(2,new Uint8Array(640).fill(43));f.push(3,new Uint8Array(640).fill(44));original.fill(0);
 f.receiver.end(binding,3);expect(f.consumed.map(x=>x.sequence)).toEqual([1]);expect(f.credits).toEqual([]);expect(f.ends).toEqual([]);
 expect(f.receiver.status.pendingBytes).toBe(1920);f.resolve();await flush();
 expect(f.consumed.map(x=>x.sequence)).toEqual([1,2,3]);expect(f.consumed.map(x=>x.pcm[0])).toEqual([42,43,44]);
 expect(f.credits).toEqual([1,2,3]);expect(f.ends).toEqual([1]);expect(f.closed).toEqual(['complete']);expect(f.clock.timers).toBe(0);
});
test('receiver refuses a missing, replayed or foreign frame before its media effect',()=>{
 for(const sequence of [0,2,1.5,Infinity]){const f=receiverFixture();expect(()=>f.push(sequence)).toThrow('CALL_MEDIA_SEQUENCE');expect(f.consumed).toEqual([]);expect(f.credits).toEqual([]);}
 const replay=receiverFixture();replay.push(1);expect(()=>replay.push(1)).toThrow('CALL_MEDIA_SEQUENCE');expect(replay.consumed).toHaveLength(1);expect(replay.clock.timers).toBe(0);
 for(const [key,value] of Object.entries({callId:'call_0002',voiceSessionId:'voice_0002',hostId:'host_0002',deviceId:'device_02',epoch:'epoch_0002',direction:'output'})){
  const f=receiverFixture();expect(()=>f.receiver.push({binding:{...binding,[key]:value},sequence:1,pcm:new Uint8Array(640)} as any)).toThrow('CALL_MEDIA_SEQUENCE');expect(f.consumed).toEqual([]);expect(f.closed).toEqual(['CALL_MEDIA_SEQUENCE']);
 }
});
test('input receiver includes its in-flight frame in byte and metadata budgets',()=>{
 const bytes=receiverFixture();for(let i=1;i<=8;i++)bytes.push(i,new Uint8Array(4000));expect(()=>bytes.push(9,new Uint8Array(2))).toThrow('CALL_MEDIA_BACKPRESSURE');expect(bytes.consumed).toHaveLength(1);expect(bytes.receiver.status.pendingBytes).toBe(0);expect(bytes.clock.timers).toBe(0);
 const f=receiverFixture();for(let i=1;i<=64;i++)f.push(i,new Uint8Array(2));expect(()=>f.push(65,new Uint8Array(2))).toThrow('CALL_MEDIA_BACKPRESSURE');expect(f.consumed).toHaveLength(1);
});
test('input receiver cannot accidentally serialize native speaker playback',()=>{
 expect(()=>new CallPcmReceiver({...binding,direction:'output'},{authorize:()=>{},consume:()=>{},credit:()=>{},end:()=>{},closed:()=>{}})).toThrow('CALL_MEDIA_DIRECTION');
});
test('a stalled receiver closes at its deadline and a late append result creates no credit or end',async()=>{
 const f=receiverFixture();f.push(1);f.push(2);f.receiver.end(binding,2);f.clock.advance(1000);
 expect(f.closed).toEqual(['CALL_MEDIA_LAG']);expect(f.receiver.status.pendingFrames).toBe(0);expect(f.clock.timers).toBe(0);
 f.resolve();await flush();expect(f.consumed).toHaveLength(1);expect(f.credits).toEqual([]);expect(f.ends).toEqual([]);
 expect(()=>f.push(3)).toThrow('CALL_MEDIA_CLOSED');
});
test('revocation during an append prevents the next append, consumed credit and end',async()=>{
 const f=receiverFixture();f.push(1);f.push(2);f.receiver.end(binding,2);f.revoke();f.resolve();await flush();
 expect(f.consumed).toHaveLength(1);expect(f.credits).toEqual([]);expect(f.ends).toEqual([]);expect(f.closed).toEqual(['CALL_MEDIA_REVOKED']);expect(f.clock.timers).toBe(0);
});
test('ambiguous asynchronous provider failure never replays the first or queued audio',async()=>{
 const clock=new Clock(),closed:string[]=[],credits:number[]=[];let writes=0,reject!:()=>void;
 const pending=new Promise<void>((_resolve,r)=>{reject=()=>r(Error('private provider message'));});
 const receiver=new CallPcmReceiver(binding,{clock,authorize:()=>{},consume:()=>{writes++;return pending;},credit:c=>credits.push(c.consumedThrough),end:()=>{throw Error('must not end');},closed:r=>closed.push(r)});
 receiver.push({binding,sequence:1,pcm:new Uint8Array(640)});receiver.push({binding,sequence:2,pcm:new Uint8Array(640)});reject();await flush();
 expect(writes).toBe(1);expect(credits).toEqual([]);expect(closed).toEqual(['CALL_MEDIA_CONSUMPTION']);expect(clock.timers).toBe(0);
});
test('end is bound to the final received sequence and may not bypass queued media',()=>{
 for(const [endBinding,last] of [[{...binding,epoch:'epoch_0002'},1],[binding,0],[binding,2],[binding,1.5]] as const){const f=receiverFixture();f.push(1);expect(()=>f.receiver.end(endBinding,last)).toThrow('CALL_MEDIA_SEQUENCE');expect(f.ends).toEqual([]);}
 const f=receiverFixture();f.push(1);f.receiver.end(binding,1);expect(()=>f.push(2)).toThrow('CALL_MEDIA_FINISHING');expect(f.ends).toEqual([]);
});
test('empty-stream end remains bounded even when the provider end operation never resolves',async()=>{
 const clock=new Clock(),closed:string[]=[];let ends=0,resolve!:()=>void;
 const receiver=new CallPcmReceiver(binding,{clock,authorize:()=>{},consume:()=>{throw Error('must not consume');},credit:()=>{throw Error('must not credit');},end:()=>{ends++;return new Promise<void>(r=>{resolve=r;});},closed:r=>closed.push(r)});
 receiver.end(binding,0);expect(ends).toBe(1);clock.advance(1000);resolve();await flush();
 expect(closed).toEqual(['CALL_MEDIA_LAG']);expect(ends).toBe(1);expect(clock.timers).toBe(0);
});
test('receiver never starts PCM outside its finite stream lifetime',async()=>{
 const f=receiverFixture();f.clock.advance(900_000);expect(()=>f.push(1)).toThrow('CALL_MEDIA_LIMIT');expect(f.consumed).toEqual([]);
 const clock=new Clock(),closed:string[]=[];let writes=0;
 const receiver=new CallPcmReceiver(binding,{clock,authorize:()=>{},consume:()=>{writes++;},credit:()=>{},end:()=>{},closed:r=>closed.push(r)});
 for(let sequence=1;sequence<=7200;sequence++){receiver.push({binding,sequence,pcm:new Uint8Array(4000)});await Promise.resolve();}
 expect(receiver.status.totalBytes).toBe(28_800_000);expect(()=>receiver.push({binding,sequence:7201,pcm:new Uint8Array(2)})).toThrow('CALL_MEDIA_LIMIT');expect(writes).toBe(7200);expect(closed).toEqual(['CALL_MEDIA_LIMIT']);expect(clock.timers).toBe(0);
});
test('receiver callback failure closes once without allowing another queued append',async()=>{
 const clock=new Clock();let writes=0;
 const receiver=new CallPcmReceiver(binding,{clock,authorize:()=>{},consume:()=>{writes++;},credit:()=>{throw Error('credit not delivered');},end:()=>{},closed:()=>{throw Error('observer not available');}});
 receiver.push({binding,sequence:1,pcm:new Uint8Array(640)});receiver.push({binding,sequence:2,pcm:new Uint8Array(640)});await flush();
 expect(writes).toBe(1);expect(receiver.status).toMatchObject({closed:true,reason:'CALL_MEDIA_CONSUMPTION',observerFailed:true,pendingBytes:0});expect(clock.timers).toBe(0);
});
