import {expect,test} from 'bun:test';
import {PHONE_AI_INTRO,type PhoneCaption} from '../src/delegatedPhone';
import {PHONE_CUT_OFF,PHONE_NOTICE_AI_SILENT,PHONE_NOTICE_PEER_SILENT,phoneSentenceEnd,phoneUtterances,startDelegatedPhoneGemini,type DelegatedPhoneAudio} from '../src/delegatedPhoneGemini';
import type {GeminiVoiceConnection} from '../src/geminiLiveProvider';
import type {VoiceProviderInput} from '../src/voiceRealtimeProvider';
import type {VoiceMediaEvent} from '../src/voiceSessionProtocol';
function fixture(){
  const events:string[]=[],captions:PhoneCaption[]=[],abort=new AbortController();
  let capture:((pcm:Uint8Array)=>void)|undefined,deliver:((value:VoiceMediaEvent[])=>void)|undefined;
  let verified=true,providerInput:VoiceProviderInput|undefined;
  const audio:DelegatedPhoneAudio={
    verified:()=>verified,
    async announce(text){expect(text).toBe(PHONE_AI_INTRO);events.push('intro');return true;},
    capture(fn){capture=fn;events.push('capture');return()=>events.push('detach');},
    inject(pcm){events.push('inject:'+Buffer.from(pcm).toString('hex'));},
    clearOutput(){events.push('clear');},
    stop(){events.push('stop-audio');},
  };
  const connection:GeminiVoiceConnection={
    sdp:'',send:()=>{},endAudio:()=>{},
    appendAudio:data=>events.push('append:'+Buffer.from(data,'base64').toString('hex')),
    sendRealtimeText:text=>events.push('note:'+text),
    readMedia:()=>new Promise(resolve=>{deliver=resolve;}),
    async close(){events.push('close');deliver?.([]);},
  };
  const options={model:'fixture',key:'never-used',purpose:'토요일 자리 문의',signal:abort.signal,audio,caption:(x:PhoneCaption)=>captions.push(x),failed:()=>events.push('failed'),
    connect:async (input:VoiceProviderInput)=>{providerInput=input;events.push('connect');return connection;}};
  return {audio,connection,options,events,captions,abort,revoke:()=>{verified=false;},provider:()=>providerInput,
    input:(pcm:Uint8Array)=>capture?.(pcm),output:(batch:VoiceMediaEvent[])=>deliver?.(batch)};
}
test('verified peer PCM goes only to Gemini; model PCM goes only to the virtual mic',async()=>{
  const f=fixture(),relay=startDelegatedPhoneGemini(f.options);await relay.ready;
  expect(f.events).toEqual(['intro','connect','capture']);expect(f.provider()?.tools).toEqual([]);
  f.input(Uint8Array.of(0x11,0x22));relay.steer('창가 자리도 확인');
  f.output([{kind:'input-transcript',text:'두 자리 가능합니다.',final:false},{kind:'input-transcript',text:'두 자리 가능합니다.',final:true},{kind:'audio',data:'M0Q='},{kind:'interrupted'}]);await Promise.resolve();
  expect(f.events).toEqual(['intro','connect','capture','append:1122','note:Private operator instruction: "창가 자리도 확인"','inject:3344','clear']);
  expect(f.captions).toEqual([{speaker:'ai',text:PHONE_AI_INTRO,final:true},{speaker:'peer',text:'두 자리 가능합니다.',final:false},{speaker:'peer',text:'두 자리 가능합니다.',final:true}]);
  relay.stop();expect(f.events.slice(-3)).toEqual(['detach','stop-audio','close']);
});
test('no verified route means no provider; a failed disclosure closes the early connection with zero sends',async()=>{
  const route=fixture();route.revoke();
  const blocked=startDelegatedPhoneGemini(route.options);await expect(blocked.ready).rejects.toThrow();
  expect(route.events).toEqual(['stop-audio']);
  expect(route.provider()).toBeUndefined();

  const disclosure=fixture();disclosure.audio.announce=async()=>false;
  const relay=startDelegatedPhoneGemini(disclosure.options);await expect(relay.ready).rejects.toThrow();
  await Bun.sleep(1);
  expect(disclosure.events).toContain('close');
  expect(disclosure.events.filter(e=>e==='failed')).toHaveLength(1);
  expect(disclosure.events.some(e=>/^(append|note|inject|capture)/.test(e))).toBe(false);
});

test('Gemini opens while the intro plays, but nothing is captured, injected or sent before the intro receipt',async()=>{
  const f=fixture();
  let finish!:(ok:boolean)=>void;
  f.audio.announce=()=>{f.events.push('intro-start');return new Promise<boolean>(resolve=>{finish=resolve;});};
  const relay=startDelegatedPhoneGemini({...f.options,begin:true});
  await Bun.sleep(1);
  expect(f.events).toEqual(['intro-start','connect']);
  f.input(Uint8Array.of(1,2));
  expect(f.events.some(e=>/^(append|note|inject|capture)/.test(e))).toBe(false);
  expect(f.captions).toEqual([]);
  finish(true);
  await relay.ready;
  expect(f.events).toEqual(['intro-start','connect','capture','note:Begin by politely asking about the approved purpose in Korean.']);
  expect(f.captions[0]).toEqual({speaker:'ai',text:PHONE_AI_INTRO,final:true});
  relay.stop();
});

test('a Gemini connect failure during the intro reports one named failure and never captures',async()=>{
  const f=fixture();
  const reasons:(string|undefined)[]=[];
  let finish!:(ok:boolean)=>void;
  f.audio.announce=(_text,signal)=>new Promise<boolean>(resolve=>{finish=resolve;signal.addEventListener('abort',()=>resolve(false),{once:true});});
  const relay=startDelegatedPhoneGemini({...f.options,failed:reason=>reasons.push(reason),connect:async()=>{throw Error('raw provider detail');}});
  await expect(relay.ready).rejects.toThrow();
  void finish;
  expect(reasons).toEqual(['Gemini Live를 통화에 연결하지 못했습니다.']);
  expect(f.events).not.toContain('capture');
  expect(f.events).toContain('stop-audio');
});

test('the instructions require Korean replies',async()=>{
  const f=fixture(),relay=startDelegatedPhoneGemini(f.options);await relay.ready;
  expect(f.provider()?.instructions).toContain('Always reply in Korean (존댓말); if unclear, ask once to repeat.');
  relay.stop();
});

test('silence notices fire once, clear on the next event and never end the call',async()=>{
  const f=fixture(),notices:(string|undefined)[]=[];
  const relay=startDelegatedPhoneGemini({...f.options,notice:text=>notices.push(text),noticeMs:{peer:20,ai:15}});
  await relay.ready;
  f.output([{kind:'output-transcript',text:'토요일 자리 있습니까?',final:true}]);
  await Bun.sleep(5);
  f.output([{kind:'output-transcript',text:'네?',final:false}]);
  await Bun.sleep(40);
  expect(notices).toEqual([PHONE_NOTICE_PEER_SILENT]);
  f.output([{kind:'input-transcript',text:'네, 있습니다.',final:true}]);
  await Bun.sleep(1);
  expect(notices).toEqual([PHONE_NOTICE_PEER_SILENT,undefined]);
  await Bun.sleep(30);
  expect(notices).toEqual([PHONE_NOTICE_PEER_SILENT,undefined,PHONE_NOTICE_AI_SILENT]);
  f.output([{kind:'audio',data:'M0Q='}]);
  await Bun.sleep(1);
  expect(notices).toEqual([PHONE_NOTICE_PEER_SILENT,undefined,PHONE_NOTICE_AI_SILENT,undefined]);
  expect(f.events).not.toContain('failed');
  expect(f.events).not.toContain('close');
  relay.stop();
  await Bun.sleep(40);
  expect(notices).toHaveLength(4);
});
test('abort while a media read is pending stops both directions before late callbacks',async()=>{
  const f=fixture(),relay=startDelegatedPhoneGemini(f.options);await relay.ready;
  f.output([{kind:'audio',data:'M0Q='},{kind:'output-transcript',text:'late',final:true}]);f.abort.abort();relay.stop();
  f.input(Uint8Array.of(0x11,0x22));await Promise.resolve();
  expect(f.events).toEqual(['intro','connect','capture','detach','stop-audio','close']);
  expect(f.captions).toHaveLength(1);
});
test('revoked routes stop a pending output frame and report failure without reconnecting',async()=>{
  const f=fixture(),relay=startDelegatedPhoneGemini(f.options);await relay.ready;f.revoke();
  f.output([{kind:'audio',data:'M0Q='}]);await Promise.resolve();
  expect(f.events).toEqual(['intro','connect','capture','detach','stop-audio','close','failed']);
});

test('personal voice uses only synthesized final replies, and cancels stale work on operator instruction',async()=>{
  const f=fixture(),sent:string[]=[];
  const pending:Array<{text:string;signal:AbortSignal;finish(pcm:Uint8Array):void}>=[];
  f.audio.injectUtterance=pcm=>sent.push(Buffer.from(pcm).toString('hex'));
  const relay=startDelegatedPhoneGemini({...f.options,synthesize:(text,signal)=>new Promise(resolve=>pending.push({text,signal,finish:resolve}))});
  await relay.ready;
  f.output([{kind:'audio',data:'M0Q='},{kind:'output-transcript',text:'한 자리 있습니까?',final:true}]);
  await Promise.resolve();
  expect(pending[0]?.text).toBe('한 자리 있습니까?');
  relay.steer('두 자리입니다');
  expect(pending[0]?.signal.aborted).toBe(true);
  pending[0]?.finish(Uint8Array.of(1,2));
  await Promise.resolve();
  expect(sent).toEqual([]);
  f.output([{kind:'output-transcript',text:'두 자리 있습니까?',final:true}]);
  await Promise.resolve();
  pending[1]?.finish(Uint8Array.of(3,4));
  await Bun.sleep(1);
  expect(sent).toEqual(['0304']);
  expect(f.events.some(e=>e.startsWith('inject:'))).toBe(false);
  relay.stop();
});

test('personal voice: a sentence end is a terminator after a letter, or one followed by whitespace',()=>{
  expect(phoneSentenceEnd('안녕하세요.',0)).toBe(6);
  expect(phoneSentenceEnd('안녕하세요. 토요일',0)).toBe(7);
  expect(phoneSentenceEnd('안녕하세요. 토요일에 가능할까요?',7)).toBe('안녕하세요. 토요일에 가능할까요?'.length);
  // "3." may still become "3.5": not a sentence end until whitespace follows.
  expect(phoneSentenceEnd('가격은 3.',0)).toBe(0);
  expect(phoneSentenceEnd('가격은 3. 네',0)).toBe(7);
  expect(phoneSentenceEnd('아직 문장 중',0)).toBe(0);
  const long='가'.repeat(150)+' '+'나'.repeat(150);
  expect(phoneUtterances(long)).toEqual(['가'.repeat(150),'나'.repeat(150)]);
  expect(phoneUtterances('  짧은 문장.  ')).toEqual(['짧은 문장.']);
});
test('personal voice speaks each completed sentence as it streams, in order, and an interruption drops the rest',async()=>{
  const f=fixture(),sent:string[]=[];
  const pending:Array<{text:string;signal:AbortSignal;finish(pcm:Uint8Array):void}>=[];
  f.audio.injectUtterance=pcm=>sent.push(Buffer.from(pcm).toString('hex'));
  const relay=startDelegatedPhoneGemini({...f.options,synthesize:(text,signal)=>new Promise(resolve=>pending.push({text,signal,finish:resolve}))});
  await relay.ready;
  f.output([{kind:'output-transcript',text:'안녕하세요.',final:false}]);
  await Bun.sleep(1);
  // The first sentence is synthesized before the turn ends.
  expect(pending.map(p=>p.text)).toEqual(['안녕하세요.']);
  f.output([{kind:'output-transcript',text:'안녕하세요. 토요일에',final:false}]);
  await Bun.sleep(1);
  f.output([{kind:'output-transcript',text:'안녕하세요. 토요일에 두 자리 있나요?',final:true}]);
  await Bun.sleep(1);
  expect(pending.map(p=>p.text)).toEqual(['안녕하세요.','토요일에 두 자리 있나요?']);
  // The second finishes first; it still plays after the first.
  pending[1]!.finish(Uint8Array.of(2,2));
  await Bun.sleep(1);
  expect(sent).toEqual([]);
  pending[0]!.finish(Uint8Array.of(1,1));
  await Bun.sleep(1);
  expect(sent).toEqual(['0101','0202']);
  // Next turn: the callee interrupts while its sentences are still being synthesized.
  f.output([{kind:'output-transcript',text:'네. 창가',final:false}]);
  await Bun.sleep(1);
  expect(pending[2]?.text).toBe('네.');
  f.output([{kind:'interrupted'}]);
  await Bun.sleep(1);
  expect(pending[2]!.signal.aborted).toBe(true);
  pending[2]!.finish(Uint8Array.of(3,3));
  await Bun.sleep(1);
  expect(sent).toEqual(['0101','0202']);
  expect(f.events).not.toContain('failed');
  relay.stop();
});
test('a line the callee talked over is closed as cut off, not left 「필사 중」',async()=>{
  const f=fixture(),relay=startDelegatedPhoneGemini(f.options);await relay.ready;
  f.output([{kind:'output-transcript',text:'토요일 저녁',final:false},{kind:'audio',data:'M0Q='},{kind:'interrupted'}]);
  await Bun.sleep(1);
  expect(f.captions.slice(1)).toEqual([{speaker:'ai',text:'토요일 저녁',final:false},{speaker:'ai',text:'토요일 저녁'+PHONE_CUT_OFF,final:true}]);
  // An interruption with nothing said adds no caption; a finished line is not marked.
  f.output([{kind:'output-transcript',text:'네.',final:true},{kind:'interrupted'}]);
  await Bun.sleep(1);
  expect(f.captions.at(-1)).toEqual({speaker:'ai',text:'네.',final:true});
  relay.stop();
});

test('an operator instruction in the middle of a turn does not make the AI say its earlier sentences again',async()=>{
  const f=fixture(),spoken:string[]=[];
  f.audio.injectUtterance=()=>{};
  const relay=startDelegatedPhoneGemini({...f.options,synthesize:async text=>{spoken.push(text);return Uint8Array.of(1,2);}});
  await relay.ready;
  f.output([{kind:'output-transcript',text:'첫 문장입니다. 둘째 문장입니다. 셋째',final:false}]);
  await Bun.sleep(1);
  expect(spoken.join('')).toBe('첫 문장입니다. 둘째 문장입니다.');
  relay.steer('창가 자리도 확인');
  // The provider continues the same turn: its transcript is cumulative.
  f.output([{kind:'output-transcript',text:'첫 문장입니다. 둘째 문장입니다. 셋째 문장입니다.',final:false}]);
  await Bun.sleep(1);
  expect(spoken.map(piece=>piece.trim())).toEqual(['첫 문장입니다. 둘째 문장입니다.','셋째 문장입니다.']);
  // An interruption starts the transcript over: the next turn is spoken from its start.
  f.output([{kind:'interrupted'}]);await Bun.sleep(1);
  f.output([{kind:'output-transcript',text:'네, 창가 자리도 있습니다.',final:false}]);
  await Bun.sleep(1);
  expect(spoken[spoken.length-1]).toBe('네, 창가 자리도 있습니다.');
  relay.stop();
});
