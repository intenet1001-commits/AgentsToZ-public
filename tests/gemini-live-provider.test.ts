import {expect,test} from 'bun:test';
import {connectGeminiLive} from '../src/geminiLiveProvider';

class SocketFixture {
  readyState=1;onopen:null|(()=>void)=null;onmessage:null|((event:{data:string})=>void|Promise<void>)=null;onerror:null|(()=>void)=null;onclose:null|((event:{code?:number;reason?:string})=>void)=null;
  sent:any[]=[];closed=0;send(value:string){this.sent.push(JSON.parse(value));}close(){this.closed++;this.readyState=3;}
  emit(value:unknown){return this.onmessage?.({data:JSON.stringify(value)});}
  emitBinary(value:unknown){this.onmessage?.({data:new TextEncoder().encode(JSON.stringify(value)).buffer} as any);}
  emitClose(code:number,reason:string){this.readyState=3;this.onclose?.({code,reason});}
}
const input=(events:Record<string,any>[],abort=new AbortController())=>({key:'secret',model:'gemini-live-fixture',voice:'',sdp:'',mode:'conversation' as const,instructions:'trusted host rules',context:'{"project":"fixture"}',tools:[{name:'read_workroom',description:'read',parameters:{type:'object'}}],signal:abort.signal,onEvent:(event:Record<string,any>)=>events.push(event),onDisconnect:()=>{}});

test('Gemini Live keeps context in host setup, streams bounded PCM and translates transcripts',async()=>{
  const socket=new SocketFixture(),events:Record<string,any>[]=[];let url='';
  const pending=connectGeminiLive(input(events),value=>{url=value;return socket as unknown as WebSocket;});
  socket.onopen!();expect(url).toContain('?key=secret');expect(socket.sent[0].setup.systemInstruction.parts[0].text).toBe('trusted host rules');expect(socket.sent[0].setup.tools[0].functionDeclarations[0].name).toBe('read_workroom');
  socket.emit({setupComplete:{}});const connection=await pending;expect(socket.sent[1].clientContent.turnComplete).toBe(false);expect(socket.sent[1].clientContent.turns[0].parts[0].text).toContain('fixture');
  connection.appendAudio('AQI=');expect(socket.sent.at(-1)).toEqual({realtimeInput:{audio:{data:'AQI=',mimeType:'audio/pcm;rate=16000'}}});
  socket.emit({serverContent:{inputTranscription:{text:'안녕 OpenAI'},outputTranscription:{text:'안녕하세요'},modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AQIDBA=='}}]},turnComplete:true}});
  const media=await connection.readMedia();expect(media).toContainEqual({kind:'input-transcript',text:'안녕 OpenAI',final:true});expect(media).toContainEqual({kind:'output-transcript',text:'안녕하세요',final:true});expect(media).toContainEqual({kind:'audio',data:'AQIDBA=='});
  // Who listened is announced when the turn starts (host record routing), with the same ids as the finals.
  expect(events.map(event=>event.type)).toEqual(['conversation.item.added','conversation.item.added','conversation.item.input_audio_transcription.completed','response.output_audio_transcript.done']);
  expect(events.slice(0,2).map(event=>event.item.id).sort()).toEqual([events[2]!.item_id,events[3]!.item_id].sort());
  await connection.close();expect(socket.closed).toBe(1);
});

test('an input acknowledgement can drain media without waiting for output or stealing its pending wakeup',async()=>{
  const socket=new SocketFixture(),pending=connectGeminiLive(input([]),()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending;
  try{
    let pollingDone=false;
    const polling=connection.readMedia().then(media=>{pollingDone=true;return media;});
    await expect(connection.readMedia(false)).resolves.toEqual([]);
    expect(pollingDone).toBe(false);
    socket.emit({serverContent:{outputTranscription:{text:'reply'},turnComplete:true}});
    expect(await polling).toContainEqual({kind:'output-transcript',text:'reply',final:true});
  }finally{await connection.close();}
});

test('external call steering is realtime text on the live connection, separate from its PCM stream',async()=>{
  const socket=new SocketFixture(),pending=connectGeminiLive({...input([]),tools:[]},()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending;
  connection.appendAudio('AQI=');
  connection.sendRealtimeText('Private operator instruction: "창가 자리도 확인"');
  expect(socket.sent.slice(-2)).toEqual([
    {realtimeInput:{audio:{data:'AQI=',mimeType:'audio/pcm;rate=16000'}}},
    {realtimeInput:{text:'Private operator instruction: "창가 자리도 확인"'}},
  ]);
  await connection.close();
  expect(()=>connection.sendRealtimeText('late instruction')).toThrow();
  expect(socket.sent.at(-1)).toEqual({realtimeInput:{text:'Private operator instruction: "창가 자리도 확인"'}});
});

test('Gemini tool calls use only declared names and return host execution receipts',async()=>{
  const socket=new SocketFixture(),events:Record<string,any>[]=[];const pending=connectGeminiLive(input(events),()=>socket as unknown as WebSocket);socket.onopen!();socket.emitBinary({setupComplete:{}});const connection=await pending;
  socket.emit({toolCall:{functionCalls:[{id:'call_ok',name:'read_workroom',args:{limit:2}},{id:'call_bad',name:'shell',args:{}}]}});
  expect(events).toHaveLength(1);expect(events[0]).toMatchObject({call_id:'call_ok',name:'read_workroom'});
  connection.send({type:'conversation.item.create',item:{type:'function_call_output',call_id:'call_ok',output:'{"ok":true}'}});
  expect(socket.sent.at(-1)).toEqual({toolResponse:{functionResponses:[{id:'call_ok',name:'read_workroom',response:{result:{ok:true}}}]}});await connection.close();
});

test('Gemini Live: a silent note is context only (no spoken reply); a normal message still completes the turn',async()=>{
  const socket=new SocketFixture(),events:Record<string,any>[]=[];
  const pending=connectGeminiLive(input(events),()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending;
  connection.send({type:'conversation.item.create',silent:true,item:{type:'message',role:'user',content:[{type:'input_text',text:'[화면 전환 · 명령 아님]'}]}});
  expect(socket.sent.at(-1).clientContent.turnComplete).toBe(false);
  connection.send({type:'conversation.item.create',item:{type:'message',role:'user',content:[{type:'input_text',text:'상태 알려줘'}]}});
  expect(socket.sent.at(-1).clientContent.turnComplete).toBe(true);
  // A turn's first parts claim it once; the next turn claims its own ids.
  socket.emit({serverContent:{inputTranscription:{text:'하나'}}});socket.emit({serverContent:{inputTranscription:{text:' 둘'}}});
  socket.emit({serverContent:{turnComplete:true}});socket.emit({serverContent:{outputTranscription:{text:'셋'}}});
  expect(events.filter(event=>event.type==='conversation.item.added').map(event=>event.item.id)).toEqual(['gemini_0_in','gemini_1_out']);
  await connection.close();
});

test('an invalid Gemini key rejected before setup stays a setup failure and never leaks the provider reason',async()=>{
  const socket=new SocketFixture(),disconnects:(string|undefined)[]=[],events:Record<string,any>[]=[];
  const pending=connectGeminiLive({...input(events),key:'private-api-key',onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  const failure=pending.then(()=>{throw Error('unexpected ready connection');},error=>error as Error);
  socket.onopen!();
  socket.emitClose(1007,'API key not valid. Please pass a valid API key. private-api-key https://example.test/?key=private-api-key');
  const error=await failure;
  expect(error.message).toContain('API 키');expect(error.message).toContain('다시 등록');expect(error.message).toContain('1007');
  expect(error.message).not.toContain('private-api-key');expect(error.message).not.toContain('https://');
  expect(disconnects).toEqual([]);expect(events).toEqual([]);expect(socket.sent).toHaveLength(1);expect(socket.closed).toBe(1);
});

test('an error event does not hide the following invalid-key close reason',async()=>{
  const socket=new SocketFixture(),disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input([]),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  const failure=pending.then(()=>null,error=>error as Error);
  socket.onopen!();socket.onerror!();socket.emitClose(1007,'API key not valid. Please pass a valid API key.');
  const error=await failure;
  expect(error?.message).toContain('API 키');expect(error?.message).toContain('1007');expect(disconnects).toEqual([]);
});

test('a connector failure never exposes its credential-bearing URL',async()=>{
  let disconnects=0;
  const error=await connectGeminiLive({...input([]),onDisconnect:()=>{disconnects++;}},url=>{throw Error('transport failed: '+url);}).then(()=>null,error=>error as Error);
  expect(error?.message).toContain('네트워크');expect(error?.message).not.toContain('secret');expect(error?.message).not.toContain('?key=');expect(disconnects).toBe(0);
});

test('a defensive provider error envelope rejects setup once with a safe usage category',async()=>{
  const socket=new SocketFixture(),disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input([]),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  const failure=pending.then(()=>{throw Error('unexpected ready connection');},error=>error as Error);
  socket.onopen!();const lateClose=socket.onclose!;
  await socket.emit({error:{code:429,status:'RESOURCE_EXHAUSTED',message:'quota secret https://example.test/?key=secret'}});
  lateClose({code:1008,reason:'another reason secret'});
  const error=await failure;
  expect(error.message).toContain('사용량');expect(error.message).not.toContain('secret');expect(error.message).not.toContain('https://');
  expect(disconnects).toEqual([]);expect(socket.closed).toBe(1);
});

test('a setup completed then closed in the same turn never publishes a dead connection',async()=>{
  const socket=new SocketFixture(),disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input([]),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  const failure=pending.then(()=>null,error=>error as Error);
  socket.onopen!();socket.emit({setupComplete:{}});socket.emitClose(1008,'model is not found');
  const error=await failure;
  expect(error).toBeInstanceOf(Error);expect(error!.message).toContain('모델');expect(disconnects).toEqual([]);
});

test('a runtime close reports a bounded category once without forwarding provider text',async()=>{
  const socket=new SocketFixture(),disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input([]),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending,lateClose=socket.onclose!;
  socket.emitClose(1008,'models/private-name not found secret https://example.test/?key=secret');
  lateClose({code:1008,reason:'duplicate'});
  expect(disconnects).toHaveLength(1);expect(disconnects[0]).toContain('모델');expect(disconnects[0]).toContain('1008');
  expect(disconnects[0]).not.toContain('secret');expect(disconnects[0]).not.toContain('private-name');expect(disconnects[0]).not.toContain('https://');
  await connection.close();expect(socket.closed).toBe(1);
});

test('a runtime error envelope stops once and does not execute content bundled with the error',async()=>{
  const socket=new SocketFixture(),events:Record<string,any>[]=[],disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input(events),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending,lateClose=socket.onclose!;
  await socket.emit({error:{status:'RESOURCE_EXHAUSTED',message:'quota secret'},toolCall:{functionCalls:[{id:'unsafe',name:'read_workroom',args:{}}]}});
  lateClose({code:1008,reason:'duplicate'});
  expect(disconnects).toHaveLength(1);expect(disconnects[0]).toContain('사용량');expect(events).toEqual([]);
  await connection.close();expect(socket.closed).toBe(1);
});

test('overflow and retained late message handlers cannot push media or disconnect after termination',async()=>{
  const socket=new SocketFixture(),events:Record<string,any>[]=[],disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input(events),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  socket.onopen!();socket.emit({setupComplete:{}});const connection=await pending,lateMessage=socket.onmessage!;
  const packet={serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:Buffer.alloc(150_000).toString('base64')}}]}}};
  await socket.emit(packet);await socket.emit(packet);await socket.emit(packet);
  const before=events.length;
  await lateMessage({data:JSON.stringify({serverContent:{inputTranscription:{text:'must not arrive'},turnComplete:true}})});
  expect(disconnects).toHaveLength(1);expect(events).toHaveLength(before);expect(socket.closed).toBe(1);
  await connection.close();expect(socket.closed).toBe(1);
});

test('an aborted setup ignores late readiness and never becomes a runtime disconnect',async()=>{
  const socket=new SocketFixture(),abort=new AbortController(),disconnects:(string|undefined)[]=[];
  const pending=connectGeminiLive({...input([],abort),onDisconnect:(reason?:string)=>disconnects.push(reason)},()=>socket as unknown as WebSocket);
  const failure=pending.then(()=>null,error=>error as Error);
  socket.onopen!();const lateMessage=socket.onmessage!;abort.abort();
  await lateMessage({data:JSON.stringify({setupComplete:{}})});
  expect(await failure).toBeInstanceOf(Error);expect(socket.sent).toHaveLength(1);expect(disconnects).toEqual([]);expect(socket.closed).toBe(1);
});
