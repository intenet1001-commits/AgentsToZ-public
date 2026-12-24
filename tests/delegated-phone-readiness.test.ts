import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {phoneLiveLine,phoneTranscriptCaptions} from '../src/delegatedPhoneLive';
import {PHONE_AUDIO_PERMISSION,PHONE_GEMINI_KEY_FIX,PHONE_OUTPUT_BUILTIN,PHONE_OUTPUT_FIX,phoneReadinessChecklist} from '../src/delegatedPhoneReadiness';
import {PHONE_PILOT_ATTEMPT_LOST,PHONE_PILOT_ATTEMPT_MISSING,phonePilotLostState,phonePilotPollMs,phonePilotPolls,type PhonePilotState,type PhonePilotStatus} from '../src/delegatedPhonePilotProtocol';
import {PHONE_CALL_NOT_VISIBLE} from '../src/delegatedPhone';
import {createCallSim} from './fixtures/delegated-phone-sim';

const ready: PhonePilotStatus = {supported:true,usb:true,phone:true,loopback:true,gemini:true,cloneReady:false,busy:false,
  helper:'ok',loopbackOther:[],defaultUsesLoopback:false,koreanVoice:true,output:'builtin'};
const byId = (status: PhonePilotStatus, gemini?: {ok:boolean;message?:string}) =>
  Object.fromEntries(phoneReadinessChecklist(status, gemini).map(item => [item.id, item]));

test('first-time readiness: every item is named, read items are ok, the unreadable ones are said up front', () => {
  const items = byId(ready);
  for (const id of ['helper','phone-app','iphone','blackhole','default-devices','output','korean-voice','gemini-key']) expect(items[id]?.state).toBe('ok');
  // Not readable before the call: said in advance with the named fix, never shown as passed.
  expect(items['audio-permission']).toEqual({id:'audio-permission',label:'시스템 오디오 녹음 권한',state:'later',fix:PHONE_AUDIO_PERMISSION});
  expect(items['call-route']?.state).toBe('later');
  expect(items['gemini-live']?.state).toBe('later');
});

test('audio route: AirPods, an external output and an older helper each get their own named warning', () => {
  // ✓ claims only what was read: the system default output is a built-in device (the headphone jack reads the same).
  expect(byId(ready).output).toEqual({id:'output',label:PHONE_OUTPUT_BUILTIN,state:'ok'});
  expect(PHONE_OUTPUT_BUILTIN).not.toContain('스피커');
  // Not a 「고칠 것」: the dial does not require it (the Phone app picks its own output), so it is said as a warning.
  expect(byId({...ready,output:'bluetooth'}).output).toEqual({id:'output',label:'소리 출력 = Mac 내장 스피커',state:'later',fix:'지금 시스템 기본 출력이 블루투스 장치(AirPods 등)입니다. '+PHONE_OUTPUT_FIX});
  expect(byId({...ready,output:'external'}).output?.fix).toStartWith('지금 시스템 기본 출력이 외부 장치(모니터·USB·AirPlay)입니다.');
  expect(byId({...ready,output:'none'}).output?.state).toBe('later');
  // A virtual device (BlackHole 2ch as the default output) or a bundle is named as that, not as a monitor/USB/AirPlay output.
  expect(byId({...ready,output:'virtual'}).output?.fix).toStartWith('지금 시스템 기본 출력이 가상 장치나 묶음 장치(BlackHole·다중 출력 등)입니다.');
  expect(byId({...ready,output:'virtual'}).output?.fix).not.toContain('모니터·USB·AirPlay');
  expect(readFileSync(new URL('../native/delegated-phone/main.swift', import.meta.url), 'utf8')).toContain('case kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate: return "virtual"');
  for (const output of ['bluetooth','external','virtual','none'] as const) expect(byId({...ready,output}).output?.state).not.toBe('fix');
  // An older helper does not report the output: not claimed either way.
  const {output:_, ...older} = ready;
  expect(byId(older).output?.state).toBe('later');
});

test('provider key: missing key, a failed and a passed Live check are distinct items', () => {
  const missing = byId({...ready,gemini:false});
  expect(missing['gemini-key']).toEqual({id:'gemini-key',label:'Gemini API 키',state:'fix',fix:PHONE_GEMINI_KEY_FIX});
  expect(missing['gemini-live']).toBeUndefined();
  expect(byId(ready,{ok:true})['gemini-live']?.state).toBe('ok');
  const bad = byId(ready,{ok:false,message:'Gemini API 키가 유효하지 않거나 접근 권한이 없습니다.'})['gemini-live'];
  expect(bad?.state).toBe('fix');
  expect(bad?.fix).toContain('유효하지 않거나');
});

test('hardware items: 16ch only, an aggregate default, no USB, and a silent helper', () => {
  const items = byId({...ready,loopback:false,loopbackOther:['BlackHole 16ch'],defaultUsesLoopback:true,usb:false});
  expect(items.blackhole?.fix).toContain('이 Mac에는 BlackHole 16ch만 있어');
  expect(items.blackhole?.fix).toContain('brew install --cask blackhole-2ch');
  expect(items['default-devices']?.state).toBe('fix');
  expect(items.iphone?.state).toBe('fix');
  const silent = byId({...ready,supported:false,helper:'unresponsive'});
  expect(silent.helper?.state).toBe('fix');
  // A silent helper says nothing about macOS.
  expect(silent['phone-app']).toBeUndefined();
  expect(byId({...ready,supported:false,helper:'unsupported-os'})['phone-app']?.fix).toContain('macOS 26');
});

test('live call view: who is speaking, what the AI is saying, and a transcript without the line the strip shows', () => {
  expect(phoneLiveLine('starting-ai', [])).toEqual({who:'ai',label:'AI 소개를 들려주는 중'});
  expect(phoneLiveLine('ai', [{speaker:'ai',text:'안녕하세요',final:false}])).toEqual({who:'ai',label:'아젠투지가 말하는 중',text:'안녕하세요'});
  expect(phoneLiveLine('ai', [{speaker:'ai',text:'안녕하세요.',final:true},{speaker:'peer',text:'네 자리',final:false}]))
    .toEqual({who:'peer',label:'상대방이 말하는 중',text:'네 자리'});
  expect(phoneLiveLine('ai', [{speaker:'peer',text:'네.',final:true}])?.label).toBe('아젠투지가 답을 준비하는 중');
  expect(phoneLiveLine('ai', [{speaker:'ai',text:'안녕하세요.',final:true}])?.label).toBe('상대방 차례 · 듣는 중');
  expect(phoneLiveLine('human', [{speaker:'ai',text:'x',final:false}])).toBeUndefined();
  const shown = [{speaker:'ai',text:'a',final:true},{speaker:'peer',text:'b',final:false}] as const;
  expect(phoneTranscriptCaptions(shown, phoneLiveLine('ai', shown))).toEqual([{speaker:'ai',text:'a',final:true}]);
  // Outside the AI phase there is no strip: every line, final or not, stays in the transcript.
  expect(phoneTranscriptCaptions(shown, phoneLiveLine('human', shown))).toEqual([...shown]);
});

test('live call view, real Gemini order: the callee line stays visible while the AI answers (input finalizes at turnComplete)', () => {
  // Gemini Live pushes the callee's transcript as final only in completeTurn, after the model's reply.
  const captions = [
    {speaker:'ai',text:'안녕하세요, 예약 문의드립니다.',final:true},
    {speaker:'peer',text:'네 토요일 자리',final:false},
    {speaker:'ai',text:'감사합니다. 7시에',final:false},
  ] as const;
  const live = phoneLiveLine('ai', captions)!;
  expect(live).toEqual({who:'ai',label:'아젠투지가 말하는 중',text:'감사합니다. 7시에'});
  const lines = phoneTranscriptCaptions(captions, live);
  // Strip + transcript together show every line: the callee's in-progress words are not hidden for the AI's reply.
  expect(lines).toEqual([captions[0], captions[1]]);
  expect(lines.some(line => line.speaker === 'peer' && line.text === '네 토요일 자리')).toBe(true);
  // An AI line with the same words as the strip but already final is not mistaken for the strip's line.
  const done = [...captions.slice(0, 2), {speaker:'ai',text:'감사합니다. 7시에',final:true}] as const;
  expect(phoneTranscriptCaptions(done, phoneLiveLine('ai', done))).toEqual([...done]);
});

test('dock poll: operator-waited steps are read fast, captions within a quarter second, the ring slowly', () => {
  for (const phase of ['dial-requested','starting-ai','taking-over','ending']) expect(phonePilotPollMs(phase)).toBe(150);
  expect(phonePilotPollMs('ai')).toBe(250);
  expect(phonePilotPollMs('awaiting-connection')).toBe(450);
  // The host heartbeat (15 s) is never at risk.
  expect(Math.max(...['','review','human','unknown'].map(phonePilotPollMs))).toBeLessThan(15_000);
  const dock = readFileSync(new URL('../src/components/DockDelegatedPhonePilot.tsx', import.meta.url), 'utf8');
  expect(dock).toContain('phonePilotPollMs(');
  expect(dock).not.toContain('setTimeout(poll,450)');
});

test('「Gemini 키 확인」 runs the Live probe on request, names a bad key, and never runs during a call', async () => {
  const good = createCallSim();
  await good.keyReady;
  expect(await good.pilot.perform({action:'gemini.check'})).toEqual({ok:true});
  await expect(good.pilot.perform({action:'gemini.check',extra:1})).rejects.toThrow();
  await good.pilot.perform({action:'start',id:crypto.randomUUID(),voice:'default',name:'시뮬레이션 식당',number:'02-0000-0000',purpose:'예약 문의'});
  await expect(good.pilot.perform({action:'gemini.check'})).rejects.toThrow('진행 중인 통화가 끝난 뒤에 확인하세요.');
  await good.pilot.shutdown();
  good.dispose();
  const bad = createCallSim({key:'invalid'});
  await bad.keyReady;
  const result = await bad.pilot.perform({action:'gemini.check'}) as {ok:boolean;message?:string};
  expect(result.ok).toBe(false);
  expect(result.message).toContain('Gemini API 키가 유효하지 않거나');
  expect(bad.counts().dialed).toBe(0);
  bad.dispose();
  const missing = createCallSim({key:'missing'});
  await missing.keyReady;
  expect(await missing.pilot.perform({action:'gemini.check'})).toEqual({ok:false,message:'Gemini API 키가 저장돼 있지 않습니다.'});
  missing.dispose();
});

test('the Live probe closes its socket at once when its signal aborts (no session left open until the deadline)', async () => {
  const {probeGeminiLive} = await import('../src/geminiVoiceSettingsHost');
  let closed = 0;
  // A socket that never opens: without the signal the probe would wait for its 8 s deadline.
  const socket = () => ({binaryType:'', close() { closed++; }, send() {}} as unknown as WebSocket);
  const controller = new AbortController();
  const pending = probeGeminiLive('key', 'model', socket, 8_000, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow('Live 연결 검사를 취소했습니다.');
  expect(closed).toBe(1);
  const already = new AbortController();
  already.abort();
  let opened = 0;
  await expect(probeGeminiLive('key', 'model', () => { opened++; return socket(); }, 8_000, already.signal)).rejects.toThrow('취소');
  expect(opened).toBe(0);
});

test('the dock keeps reading the call while a person holds it, so a call that left the Mac is shown (call-smooth)', async () => {
  // Before: polling stopped at human / handoff-unconfirmed, so the host's `unknown` never reached the screen.
  for (const phase of ['dial-requested','awaiting-connection','starting-ai','ai','taking-over','human','handoff-unconfirmed','ending']) expect(phonePilotPolls(phase)).toBe(true);
  for (const phase of ['ended','failed','unknown']) expect(phonePilotPolls(phase)).toBe(false);
  const dock = readFileSync(new URL('../src/components/DockDelegatedPhonePilot.tsx', import.meta.url), 'utf8');
  expect(dock).toContain('phonePilotPolls(');
  expect(dock).not.toContain("'human','handoff-unconfirmed']);");
  // The host side the screen now reads: a held call that disappears is closed as `unknown`, named.
  const sim = createCallSim({}, {endedPollMs:20});
  await sim.keyReady;
  const id = crypto.randomUUID();
  try {
    await sim.pilot.perform({action:'start',id,voice:'default',name:'시뮬레이션 식당',number:'02-0000-0000',purpose:'예약 문의'});
    const read = async () => await sim.pilot.perform({action:'state',id}) as PhonePilotState;
    for (let i = 0; i < 200 && !(await read()).needsRoute; i++) await Bun.sleep(10);
    for (let i = 0; i < 200 && sim.at('callee-answered') === undefined; i++) await Bun.sleep(10);
    await sim.pilot.perform({action:'connected',id});
    for (let i = 0; i < 300 && (await read()).phase !== 'ai'; i++) await Bun.sleep(10);
    await sim.pilot.perform({action:'takeover',id});
    for (let i = 0; i < 300 && !(await read()).handoffReady; i++) await Bun.sleep(10);
    await sim.pilot.perform({action:'human',id});
    for (let i = 0; i < 300 && (await read()).phase !== 'human'; i++) await Bun.sleep(10);
    expect((await read()).phase).toBe('human');
    sim.hangUp();
    for (let i = 0; i < 300 && (await read()).phase === 'human'; i++) await Bun.sleep(10);
    expect(await read()).toMatchObject({phase:'unknown',notice:PHONE_CALL_NOT_VISIBLE});
  } finally { sim.dispose(); }
});

test('a call the host no longer holds (app restarted) closes on screen with no host action left (call-smooth)', async () => {
  const held: PhonePilotState = {id:crypto.randomUUID(),phase:'ai',captions:[{speaker:'peer',text:'네',final:true}],notice:'아젠투지가 대신 통화 중입니다.',
    steering:'',voice:'default',needsRoute:true,handoffReady:true,endingOnPhone:true,restoreInput:'MacBook 마이크',channel:'kakao',
    plan:{name:'시뮬레이션 식당',number:'',purpose:'예약 문의'}};
  const lost = phonePilotLostState(held);
  expect(lost).toMatchObject({phase:'unknown',notice:PHONE_PILOT_ATTEMPT_LOST,needsRoute:false,handoffReady:false,endingOnPhone:false,captions:held.captions,plan:held.plan});
  expect('restoreInput' in lost).toBe(false);
  expect(PHONE_PILOT_ATTEMPT_LOST).toContain('자동으로 다시 걸지 않습니다');
  // The screen recognizes the host's own copy for an unknown id.
  const sim = createCallSim();
  try { await expect(sim.pilot.perform({action:'state',id:crypto.randomUUID()})).rejects.toThrow(PHONE_PILOT_ATTEMPT_MISSING); }
  finally { sim.dispose(); }
  const dock = readFileSync(new URL('../src/components/DockDelegatedPhonePilot.tsx', import.meta.url), 'utf8');
  expect(dock).toContain('PHONE_PILOT_ATTEMPT_MISSING');
});
