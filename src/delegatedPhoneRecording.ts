import {PcmStreamResampler} from './geminiPcmClient';

const rate = 16_000;
const maxSamples = rate*10;
function encodeWav(samples:Float32Array,size:number) {
  const bytes=new Uint8Array(44+size*2), view=new DataView(bytes.buffer);
  const ascii=(offset:number,text:string)=>{for(let i=0;i<text.length;i++)bytes[offset+i]=text.charCodeAt(i);};
  ascii(0,'RIFF');view.setUint32(4,bytes.length-8,true);ascii(8,'WAVEfmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  ascii(36,'data');view.setUint32(40,size*2,true);
  for(let i=0;i<size;i++) {
    const sample=Math.min(1,Math.max(-1,samples[i]!));
    view.setInt16(44+2*i,Math.round(sample*(sample<0?32768:32767)),true);
  }
  let binary='';
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}

/** Called from an explicit click. The caller owns cancellation and the separate Stop action. */
export async function recordPhoneVoice(stop:AbortSignal,cancel:AbortSignal):Promise<string> {
  const context=new AudioContext();
  let stream:MediaStream|undefined, source:MediaStreamAudioSourceNode|undefined;
  let processor:ScriptProcessorNode|undefined, output:GainNode|undefined;
  try {
    await context.resume();
    cancel.throwIfAborted();
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,autoGainControl:false},video:false});
    cancel.throwIfAborted();
    const resampler=new PcmStreamResampler(context.sampleRate,rate);
    const samples=new Float32Array(maxSamples);
    let size=0;
    source=context.createMediaStreamSource(stream);
    processor=context.createScriptProcessor(2048,1,1);
    output=context.createGain();output.gain.value=0;
    await new Promise<void>((resolve,reject)=>{
      const finish=(aborted:boolean)=>{
        clearTimeout(timer);stop.removeEventListener('abort',done);cancel.removeEventListener('abort',abort);
        if(processor)processor.onaudioprocess=null;
        if(aborted)reject(Error('녹음이 취소됐습니다.'));else resolve();
      };
      const done=()=>finish(false),abort=()=>finish(true);
      const timer=setTimeout(done,10_000);
      stop.addEventListener('abort',done,{once:true});cancel.addEventListener('abort',abort,{once:true});
      if(stop.aborted){done();return;}
      processor!.onaudioprocess=event=>{
        const chunk=resampler.process(event.inputBuffer.getChannelData(0)).subarray(0,maxSamples-size);
        samples.set(chunk,size);size+=chunk.length;if(size>=maxSamples)done();
      };
      source!.connect(processor!);processor!.connect(output!);output!.connect(context.destination);
    });
    if(size<rate)throw Error('녹음을 1초 이상 진행하세요.');
    return encodeWav(samples,size);
  } finally {
    stream?.getTracks().forEach(track=>track.stop());source?.disconnect();processor?.disconnect();output?.disconnect();
    await context.close().catch(()=>{});
  }
}
