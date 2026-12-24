import {afterAll,expect,test} from 'bun:test';
import {chmodSync,copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PhoneDialRefused} from '../src/delegatedPhone';
import {DefaultInputRefused,NativeHelperExit,NativePhoneAudio,PHONE_DEFAULT_INPUT_REFUSALS,PHONE_DIAL_REFUSALS,nativeDefaultInput,nativeKakaoAccessibility,koreanSayVoice,nativeHelperFailure,nativePhone,phoneAudioFaultMessage,pickKoreanSayVoice} from '../src/delegatedPhoneNative';

// Contract tests for the child-process wrapper around the Swift phone helper. The helper is a POSIX sh
// fake (the wrapper spawns with PATH=/usr/bin:/bin, so a `#!/usr/bin/env bun` fixture would not start).
// Reuse the same executable inode across runs, including under macOS's first-execution checks.
// The shell receives the symlink path as $0, so each run keeps its scenario and call log in an isolated directory.
const root=mkdtempSync(join(tmpdir(),'agentstoz-fake-phone-'));
const executable=join(root,'helper');
const source=join(import.meta.dir,'fixtures/fake-phone-helper.sh');
if(process.platform==='darwin')symlinkSync(source,executable);
else{
  copyFileSync(source,executable);
  chmodSync(executable,0o755);
}
afterAll(()=>rmSync(root,{recursive:true,force:true}));
function helper(scenario:string){
  for(const name of ['calls','dialed'])rmSync(join(root,name),{force:true});
  writeFileSync(join(root,'scenario'),scenario);
  const read=(name:string)=>existsSync(join(root,name))?readFileSync(join(root,name),'utf8'):'';
  return {executable,calls:()=>read('calls').trim().split('\n').filter(Boolean),dialed:()=>read('dialed').trim()};
}
const generic='전화 앱 또는 오디오 장치 응답을 확인하지 못했습니다.';
const swift=readFileSync(join(import.meta.dir,'../native/delegated-phone/main.swift'),'utf8');

test('status reads explicit fields only, including the loopback diagnosis', async () => {
  const f=helper('ok');
  expect(await nativePhone(f.executable).status()).toEqual({usb:true,phone:true,loopback:false,active:false,
    loopbackOther:['BlackHole 16ch'],defaultUsesLoopback:true});
  const g=helper('bad-names');
  expect(await nativePhone(g.executable).status()).toMatchObject({loopback:true,loopbackOther:['ok'],defaultUsesLoopback:false});
});

test('status reports the default output kind for the readiness check, and drops an unknown value', async () => {
  expect((await nativePhone(helper('bluetooth').executable).status()).output).toBe('bluetooth');
  expect(await nativePhone(helper('odd-output').executable).status()).not.toHaveProperty('output');
  // The helper reads the transport type only; it never changes a device.
  const body=swift.slice(swift.indexOf('func defaultOutputKind()'),swift.indexOf('func defaultUsesLoopback('));
  expect(body).toContain('kAudioDeviceTransportTypeBluetooth');
  expect(body).not.toContain('AudioObjectSetPropertyData');
});

test('a slow helper is killed at the injected timeout and is reported as unresponsive', async () => {
  const f=helper('slow');
  const started=performance.now();
  const error=await nativePhone(f.executable,{timeoutMs:150}).status().catch(e=>e);
  expect(performance.now()-started).toBeLessThan(3_000);
  expect(error).toBeInstanceOf(NativeHelperExit);
  expect((error as NativeHelperExit).timedOut).toBe(true);
  expect((error as Error).message).toBe(generic);
  expect(nativeHelperFailure(error)).toBe('unresponsive');
});

test('exit 2 from status means an unsupported Mac, a crash means unresponsive', async () => {
  expect(nativeHelperFailure(await nativePhone(helper('unsupported').executable).status().catch(e=>e))).toBe('unsupported-os');
  expect(nativeHelperFailure(await nativePhone(helper('crash').executable).status().catch(e=>e))).toBe('unresponsive');
  expect(nativeHelperFailure(Error('other'))).toBe('unresponsive');
});

test('garbage JSON and an over-limit line reject instead of returning partial data', async () => {
  for (const scenario of ['garbage','oversized']) {
    const error=await nativePhone(helper(scenario).executable).status().catch(e=>e);
    expect(error).toBeInstanceOf(NativeHelperExit);
    expect((error as NativeHelperExit).result).toEqual({});
  }
});

test('route-status maps known issues to fixed copy and unknown ones to the generic line', async () => {
  expect(await nativePhone(helper('ready').executable).routeIssue()).toBeUndefined();
  expect(await nativePhone(helper('phone-input').executable).routeIssue()).toContain('BlackHole 2ch를 선택');
  expect(await nativePhone(helper('aggregate-device').executable).routeIssue()).toContain('묶음');
  expect(await nativePhone(helper('phone-output').executable).routeIssue()).toContain('AirPods');
  expect(await nativePhone(helper('<script>').executable).routeIssue()).toBe('전화 앱의 오디오 경로를 확인하지 못했습니다.');
});

test('a dial sends the number once on stdin and requires the opened receipt', async () => {
  const f=helper('opened');
  await nativePhone(f.executable).dial('020000000',new AbortController().signal);
  expect(f.dialed()).toBe('020000000');
  expect(f.calls()).toEqual(['dial opened']);
});

test('an explicit refusal before the Phone app opens becomes a named PhoneDialRefused', async () => {
  for (const [reason,copy] of Object.entries(PHONE_DIAL_REFUSALS)) {
    const error=await nativePhone(helper('refused-'+reason).executable).dial('020000000',new AbortController().signal).catch(e=>e);
    expect(error).toBeInstanceOf(PhoneDialRefused);
    expect((error as Error).message).toBe(copy);
  }
  const unknown=await nativePhone(helper('refused-other').executable).dial('020000000',new AbortController().signal).catch(e=>e);
  expect(unknown).toBeInstanceOf(PhoneDialRefused);
});

test('a dial timeout, a silent exit 2 and exit 3 stay uncertain (never a refusal)', async () => {
  for (const scenario of ['slow','silent-exit2','exit3']) {
    const error=await nativePhone(helper(scenario).executable,{timeoutMs:200}).dial('020000000',new AbortController().signal).catch(e=>e);
    expect(error).not.toBeInstanceOf(PhoneDialRefused);
    expect(error).toBeInstanceOf(NativeHelperExit);
  }
});

test('an aborted dial never spawns the helper', async () => {
  const f=helper('opened');
  const abort=new AbortController();abort.abort();
  await expect(nativePhone(f.executable).dial('020000000',abort.signal)).rejects.toThrow('취소');
  expect(f.calls()).toEqual([]);
});

test('audio reports ready, delivers resampled peer PCM, then a named fault stage before exit', async () => {
  const f=helper('fault-phone-audio');
  const failures:Array<[string|undefined,string|undefined]>=[];
  const audio=new NativePhoneAudio(f.executable,new AbortController().signal,(reason,stage)=>failures.push([reason,stage]));
  await audio.ready;
  expect(audio.verified()).toBe(true);
  const received:number[]=[];
  audio.capture(pcm=>received.push(pcm.byteLength));
  expect(await audio.stopped).toBe(true);
  for(let i=0;i<50&&!failures.length;i++)await Bun.sleep(10);
  expect(received.length).toBeGreaterThan(0);
  expect(failures).toEqual([[phoneAudioFaultMessage('phone-audio'),'phone-audio']]);
  expect(audio.verified()).toBe(false);
});

test('a bare exit after ready is a generic fault with stage "exit"', async () => {
  const f=helper('bare-exit');
  const failures:Array<[string|undefined,string|undefined]>=[];
  const audio=new NativePhoneAudio(f.executable,new AbortController().signal,(reason,stage)=>failures.push([reason,stage]));
  await audio.ready;
  audio.capture(()=>{});
  for(let i=0;i<100&&!failures.length;i++)await Bun.sleep(10);
  expect(failures).toHaveLength(1);
  expect(failures[0]?.[1]).toBe('exit');
  expect(failures[0]?.[0]).toContain('오디오 경로가 끊겼습니다');
});

test('a fault before ready rejects ready with the stage copy and the Kakao app name', async () => {
  const f=helper('start-fault-tap');
  const failures:string[]=[];
  const audio=new NativePhoneAudio(f.executable,new AbortController().signal,(_r,stage)=>failures.push(String(stage)),['audio'],'카카오톡');
  await expect(audio.ready).rejects.toThrow(phoneAudioFaultMessage('tap','카카오톡')!);
  expect(failures).toEqual(['tap']);
  expect(phoneAudioFaultMessage('tap','카카오톡')).not.toContain('전화 앱');
});

test('an out-of-range input rate faults the stream instead of resampling it', async () => {
  const f=helper('bad-input');
  const failures:string[]=[];
  const audio=new NativePhoneAudio(f.executable,new AbortController().signal,(_r,stage)=>failures.push(String(stage)));
  await audio.ready;
  audio.capture(()=>{throw Error('must not deliver');});
  for(let i=0;i<100&&!failures.length;i++)await Bun.sleep(10);
  expect(failures).toEqual(['undefined']);
  await audio.stopped;
});

test('every Swift fault stage and dial refusal has specific, non-empty copy (grep-driven)', () => {
  const errors=swift.match(/enum PhoneAudioError[^{]*\{([^}]*)\}/)?.[1]??'';
  const stages=[...errors.matchAll(/case ([^\n]+)/g)].flatMap(([,line])=>line!.split(',').map(part=>{
    const raw=part.match(/"([^"]+)"/)?.[1];
    return raw??part.trim();
  }));
  expect(stages.sort()).toEqual(['capacity','format','playback','route','tap','tap-empty','unavailable']);
  const routeBody=swift.slice(swift.indexOf('func routeIssue('),swift.indexOf('\n}\n',swift.indexOf('func routeIssue(')));
  const routeStages=[...routeBody.matchAll(/return "([a-z-]+)"/g)].map(m=>m[1]!);
  const watchdogBody=swift.slice(swift.indexOf('let stage = issue ??'),swift.indexOf('_exit(4)'));
  const watchdog=[...watchdogBody.matchAll(/\? "([a-z-]+)" :/g)].map(m=>m[1]!);
  expect(routeStages).toContain('phone-audio');
  expect(watchdog).toEqual(expect.arrayContaining(['phone-output','output','capacity']));
  for (const stage of new Set([...stages,...routeStages,...watchdog])) {
    const copy=phoneAudioFaultMessage(stage);
    expect(copy,stage).toBeTruthy();
    expect(copy!.length,stage).toBeGreaterThan(10);
  }
  // The default-input commands have their own refusal set; every other refusal belongs to `dial`.
  const inputStart=swift.indexOf('func defaultInputCommand('), inputEnd=swift.indexOf('\n}\n',inputStart);
  expect(inputStart).toBeGreaterThan(0);
  const inputBody=swift.slice(inputStart,inputEnd), outside=swift.slice(0,inputStart)+swift.slice(inputEnd);
  const refusals=[...outside.matchAll(/"refused": "([a-z-]+)"/g)].map(m=>m[1]!);
  expect(new Set(refusals)).toEqual(new Set(Object.keys(PHONE_DIAL_REFUSALS)));
  const inputRefusals=[...inputBody.matchAll(/"refused": "([a-z-]+)"/g)].map(m=>m[1]!);
  expect(new Set(inputRefusals)).toEqual(new Set(Object.keys(PHONE_DEFAULT_INPUT_REFUSALS)));
  // The restore never touches an output device.
  expect(inputBody).not.toContain('DefaultOutputDevice');
  expect(inputBody).not.toContain('DefaultSystemOutputDevice');
  expect(swift).not.toContain('loopback-check');
});

test('the Korean disclosure voice prefers Yuna and falls back to another ko_KR voice', async () => {
  const listing=[
    'Albert              en_US    # Hello! My name is Albert.',
    'Eddy (Korean (South Korea)) ko_KR    # 안녕하세요. 제 이름은 Eddy입니다.',
    'Yuna                ko_KR    # 안녕하세요. 제 이름은 유나입니다.',
  ].join('\n');
  expect(pickKoreanSayVoice(listing)).toBe('Yuna');
  expect(pickKoreanSayVoice(listing.split('\n').slice(0,2).join('\n'))).toBe('Eddy (Korean (South Korea))');
  expect(pickKoreanSayVoice('Albert              en_US    # Hello!')).toBeUndefined();
  expect(pickKoreanSayVoice('$(rm -rf /)          ko_KR    # 안녕')).toBeUndefined();
  expect(await koreanSayVoice('/nonexistent/say')).toBeUndefined();
});

test('default input: get reads explicit fields; set sends the UID on stdin and names refusals; exit 3 stays an error', async () => {
  const f=helper('mic');
  expect(await nativeDefaultInput(f.executable).get()).toEqual({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크',loopback:false});
  expect(f.calls()).toEqual(['default-input-get mic']);
  helper('bad');
  await expect(nativeDefaultInput(f.executable).get()).rejects.toThrow('기본 입력 장치를 읽지 못했습니다');
  const g=helper('ok');
  expect(await nativeDefaultInput(g.executable).set('BuiltInMicrophoneDevice')).toEqual({name:'MacBook Pro 마이크'});
  expect(g.dialed()).toBe('BuiltInMicrophoneDevice');
  expect(g.calls()).toEqual(['default-input-set ok']);
  for (const [scenario,copy] of [['refused-loopback','BlackHole'],['refused-missing','찾지 못했습니다'],['refused-input','읽지 못했습니다']] as const) {
    helper(scenario);
    const failure=await nativeDefaultInput(g.executable).set('X').catch(error=>error);
    expect(failure).toBeInstanceOf(DefaultInputRefused);
    expect(failure.message).toContain(copy);
  }
  helper('exit3');
  const uncertain=await nativeDefaultInput(g.executable).set('X').catch(error=>error);
  expect(uncertain).not.toBeInstanceOf(DefaultInputRefused);
  expect(uncertain).toBeInstanceOf(NativeHelperExit);
  const h=helper('ok');
  await expect(nativeDefaultInput(h.executable).set('bad\nuid')).rejects.toBeInstanceOf(DefaultInputRefused);
  expect(h.calls()).toEqual([]);
});

test('Kakao accessibility is read from kakao-status and is undefined when absent or unreadable', async () => {
  const f=helper('ax-false');
  expect(await nativeKakaoAccessibility(f.executable)()).toBe(false);
  helper('ax-missing');
  expect(await nativeKakaoAccessibility(f.executable)()).toBeUndefined();
  expect(await nativeKakaoAccessibility('/nonexistent/helper')()).toBeUndefined();
});

test('the recorded microphone file round-trips, is private, and ignores anything malformed', async () => {
  const {delegatedPhoneInputRecord}=await import('../src/delegatedPhoneInputRecord');
  const {statSync}=await import('node:fs');
  const file=join(root,'records','delegated-phone-input.json');
  const record=delegatedPhoneInputRecord(file);
  expect(await record.read()).toBeUndefined();
  await record.write({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
  expect(await delegatedPhoneInputRecord(file).read()).toEqual({uid:'BuiltInMicrophoneDevice',name:'MacBook Pro 마이크'});
  expect(statSync(file).mode&0o777).toBe(0o600);
  for (const text of ['not json','{"version":2,"uid":"a","name":"b"}','{"version":1,"uid":"a\\nb","name":"b"}','{"version":1,"uid":"","name":"b"}']) {
    writeFileSync(file,text);
    expect(await record.read()).toBeUndefined();
  }
  await record.write(undefined);
  expect(existsSync(file)).toBe(false);
});
