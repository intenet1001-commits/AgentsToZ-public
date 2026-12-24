import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PcmStreamResampler } from './geminiPcmClient';
import type { DelegatedPhoneAudio } from './delegatedPhoneGemini';
import type { KakaoVoiceTalkStatus } from './delegatedPhonePilotProtocol';
import {PhoneDialRefused} from './delegatedPhone';

const LINE_LIMIT = 700_000;
function lines(child: ChildProcessWithoutNullStreams, receive: (value: unknown) => void, fail: () => void) {
  let pending = '';
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    pending += data;
    if (pending.length > LINE_LIMIT) { fail(); return; }
    for (let index = pending.indexOf('\n'); index >= 0; index = pending.indexOf('\n')) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      try { receive(JSON.parse(line)); } catch { fail(); return; }
    }
  });
}
function childProcess(command: string, args: string[]) {
  const child = spawn(command, args, { stdio: ['pipe','pipe','pipe'], env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } });
  child.stderr.resume();
  child.stdin.on('error', () => {});
  return child;
}
const SHORT_COMMAND_TIMEOUT_MS = 12_000;
/** A helper run that did not finish cleanly. `result` is the last JSON object it printed, if it was well-formed. */
export class NativeHelperExit extends Error {
  constructor(readonly code: number | null, readonly timedOut: boolean, readonly result: Record<string, unknown>) {
    super('전화 앱 또는 오디오 장치 응답을 확인하지 못했습니다.');
  }
}
/** Exit 2 without a timeout is the helper's "not supported here" answer (older macOS or unknown command). */
export function nativeHelperFailure(error: unknown): 'unsupported-os' | 'unresponsive' {
  return error instanceof NativeHelperExit && error.code === 2 && !error.timedOut ? 'unsupported-os' : 'unresponsive';
}
async function shortCommand(command: string, args: string[], input?: string, signal?: AbortSignal,
  timeoutMs = SHORT_COMMAND_TIMEOUT_MS): Promise<Record<string, unknown>> {
  if (signal?.aborted) throw Error('작업이 취소됐습니다.');
  const child = childProcess(command, args);
  let result: Record<string, unknown> = {};
  let invalid = false, timedOut = false;
  const abort = () => child.kill('SIGKILL');
  const timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs);
  signal?.addEventListener('abort', abort, { once:true });
  lines(child, value => {
    if (value && typeof value === 'object' && !Array.isArray(value)) result = value as Record<string, unknown>;
  }, () => { invalid = true; abort(); });
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 && !invalid && !timedOut && !signal?.aborted ? resolve() :
      reject(new NativeHelperExit(code, timedOut, invalid ? {} : result)));
  });
  child.stdin.end(input);
  try { await done; return result; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
export interface PhoneNativeStatus {
  usb: boolean; phone: boolean; loopback: boolean; active: boolean;
  /** Other BlackHole devices (for example 16ch) that cannot carry the call. Names only. */
  loopbackOther?: string[];
  /** A default device is an aggregate or multi-output device that includes BlackHole 2ch. */
  defaultUsesLoopback?: boolean;
  /** Kind of the system default output (absent from an older helper). */
  output?: PhoneOutputKind;
}
export type PhoneOutputKind = 'builtin' | 'bluetooth' | 'external' | 'virtual' | 'none';
function loopbackDiagnosis(value: Record<string, unknown>) {
  const other = Array.isArray(value.loopbackOther) ? value.loopbackOther
    .filter((name): name is string => typeof name === 'string' && name.length > 0 && name.length <= 64 && !/[\u0000-\u001f\u007f]/.test(name))
    .slice(0, 8) : [];
  const output = ['builtin','bluetooth','external','virtual','none'].includes(value.output as string) ? value.output as PhoneOutputKind : undefined;
  return { loopbackOther: other, defaultUsesLoopback: value.defaultUsesLoopback === true, ...(output ? {output} : {}) };
}
const routeMessages: Record<string,string> = {
  usb:'iPhone USB 연결을 확인하세요.',
  loopback:'BlackHole 2ch를 확인하세요.',
  'phone-audio':'Mac 전화 앱에서 진행 중인 통화 오디오를 찾지 못했습니다. 상대가 받은 뒤 Mac에서 통화 중인지 확인하세요.',
  'system-device':'Mac의 기본 입력과 출력은 내장 장치 또는 헤드셋으로 두고 전화 앱의 마이크만 BlackHole 2ch로 바꾸세요.',
  'phone-input':'전화 앱의 메뉴 막대에서 비디오 → 마이크 → BlackHole 2ch를 선택한 뒤 다시 시도하세요.',
  'phone-output':'전화 앱의 메뉴 막대에서 비디오 → 출력 → Mac 내장 스피커를 선택한 뒤 다시 시도하세요. AirPods·블루투스·모니터 스피커와 덮개를 닫은 MacBook은 지원하지 않으며, 상대 목소리는 MacBook 스피커로 들립니다.',
  'shared-input':'BlackHole 2ch를 입력으로 사용하는 다른 앱을 종료한 뒤 다시 확인하세요.',
  'aggregate-device':'기본 입력·출력에 BlackHole 2ch가 포함된 묶음(다중 출력·집합) 장치가 선택돼 있습니다. Mac 소리가 통화에 섞이지 않도록 기본 장치를 내장 스피커·마이크로 바꾸세요.',
};
const dialRefusals: Record<string,string> = {
  usb:'iPhone USB 연결을 확인하지 못해 발신하지 않았습니다.',
  loopback:'BlackHole 2ch를 찾지 못해 발신하지 않았습니다.',
  active:'전화 앱에 진행 중인 통화가 있어 발신하지 않았습니다. 그 통화를 먼저 마무리하세요.',
  number:'전화번호 형식을 확인하지 못해 발신하지 않았습니다.',
  input:'발신 요청을 읽지 못해 발신하지 않았습니다.',
};
/** Refusal values the helper prints before exit 2 on `dial`; exported for the grep-driven contract test. */
export const PHONE_DIAL_REFUSALS: Readonly<Record<string,string>> = dialRefusals;
const audioFailures: Record<string,string> = {
  tap:'전화 앱의 상대 음성 캡처를 시작하지 못했습니다. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 아젠투지의 시스템 오디오 녹음을 허용한 뒤 다시 시도하세요.',
  'tap-empty':'Mac 내장 스피커에서 통화 오디오가 들어오지 않았습니다. 전화 앱에서 상대 음성이 들리는지 확인하세요.',
  playback:'BlackHole 2ch에 AI 음성을 보낼 수 없습니다. 전화 앱의 마이크와 BlackHole 연결을 확인하세요.',
  format:'전화 앱 오디오의 형식을 읽지 못했습니다.',
  capacity:'전화 오디오 처리 한도를 초과했습니다.',
  route:'통화 오디오 경로가 바뀌었습니다. 통화 상태와 BlackHole 2ch를 확인하세요.',
  unavailable:'전화 오디오 도우미가 예상하지 못한 요청을 받아 멈췄습니다.',
  output:'AI 음성 출력 장치가 BlackHole 2ch에서 바뀌었습니다. 다른 앱이 오디오 장치를 바꿨는지 확인하세요.',
  'phone-audio':'전화 앱의 통화 오디오가 사라졌습니다. 상대방이 통화를 끊었거나 통화가 끝났을 수 있습니다.',
};
/** Fixed copy for a helper fault stage. Watchdog stages reuse the route copy; unknown stages get no specific copy. */
export function phoneAudioFaultMessage(stage: string | undefined, app = '전화 앱'): string | undefined {
  if (!stage) return undefined;
  const fixed = audioFailures[stage] ?? (routeMessages[stage] ? '통화 중 오디오 경로가 바뀌었습니다. '+routeMessages[stage] : undefined);
  return fixed?.replaceAll('전화 앱', app);
}
export function nativePhone(executable: string, options: {timeoutMs?: number; voice?: string} = {}) {
  const run = (args: string[], input?: string, signal?: AbortSignal) => shortCommand(executable, args, input, signal, options.timeoutMs);
  return {
    async status(): Promise<PhoneNativeStatus> {
      const value = await run(['status']);
      return { usb: value.usb === true, phone: value.phone === true, loopback: value.loopback === true, active: value.active === true,
        ...loopbackDiagnosis(value) };
    },
    async routeIssue(): Promise<string | undefined> {
      const result = await run(['route-status']);
      if (result.issue === 'ready') return undefined;
      return typeof result.issue === 'string' && routeMessages[result.issue]
        || '전화 앱의 오디오 경로를 확인하지 못했습니다.';
    },
    async dial(number: string, signal: AbortSignal) {
      let result: Record<string, unknown>;
      try { result = await run(['dial'], number+'\n', signal); }
      catch (error) {
        // Only an explicit refusal (exit 2, printed before the Phone app is asked) proves nothing was dialed.
        // A timeout, kill, exit 3 or silent exit stays uncertain and is never retried.
        if (error instanceof NativeHelperExit && error.code === 2 && !error.timedOut && typeof error.result.refused === 'string') {
          throw new PhoneDialRefused(dialRefusals[error.result.refused] ?? '전화 앱이 발신 요청을 거절했습니다. 연결 상태를 확인하세요.');
        }
        throw error;
      }
      if (result.opened !== true) throw Error('전화 앱의 발신 요청 전달을 확인하지 못했습니다.');
    },
    async show() { await run(['show']); },
    audio(signal: AbortSignal, failure: PhoneAudioFailure, voice = options.voice) {
      return new NativePhoneAudio(executable, signal, failure, undefined, undefined, voice);
    },
  };
}
/** `stage` is the helper's fault stage when it named one (for example 'phone-audio' after a hang-up). */
export type PhoneAudioFailure = (reason?: string, stage?: string) => void;
export type PhoneNative = ReturnType<typeof nativePhone>;

export function nativeKakaoVoiceTalk(executable: string) {
  return async (open: boolean): Promise<KakaoVoiceTalkStatus> => {
    const value = await shortCommand(executable, [open ? 'kakao-open' : 'kakao-status']);
    if (value.status === 'not-installed' || value.status === 'installed' || value.status === 'running') return value.status;
    throw Error('카카오톡 앱 상태를 확인하지 못했습니다.');
  };
}

/** `false` only when the helper read it and macOS said no. Read without a prompt, before any KakaoTalk click. */
export function nativeKakaoAccessibility(executable: string) {
  return async (): Promise<boolean | undefined> => {
    const value = await shortCommand(executable, ['kakao-status']).catch(() => undefined);
    return typeof value?.accessibility === 'boolean' ? value.accessibility : undefined;
  };
}
export interface PhoneDefaultInput { uid: string; name: string; loopback: boolean }
/** A refusal the helper printed before it changed anything. The message is fixed copy. */
export class DefaultInputRefused extends Error {}
const defaultInputRefusals: Record<string,string> = {
  loopback:'BlackHole이나 BlackHole을 포함한 묶음 장치로는 되돌리지 않습니다.',
  missing:'이전 마이크를 찾지 못했습니다. 장치를 연결한 뒤 다시 시도하거나 시스템 설정 → 사운드 → 입력에서 직접 선택하세요.',
  input:'되돌릴 마이크 정보를 읽지 못했습니다.',
};
/** Refusal values the helper prints before exit 2 on `default-input-set`; exported for the grep-driven contract test. */
export const PHONE_DEFAULT_INPUT_REFUSALS: Readonly<Record<string,string>> = defaultInputRefusals;
const safeText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
/** System default input: read it before a Kakao call, and set it back on an explicit click. Outputs are never touched. */
export function nativeDefaultInput(executable: string, options: {timeoutMs?: number} = {}) {
  return {
    async get(): Promise<PhoneDefaultInput> {
      const value = await shortCommand(executable, ['default-input-get'], undefined, undefined, options.timeoutMs);
      if (!safeText(value.uid, 256) || !safeText(value.name, 64) || typeof value.loopback !== 'boolean') {
        throw Error('기본 입력 장치를 읽지 못했습니다.');
      }
      return {uid:value.uid,name:value.name,loopback:value.loopback};
    },
    async set(uid: string): Promise<{name: string}> {
      if (!safeText(uid, 256)) throw new DefaultInputRefused(defaultInputRefusals.input);
      let value: Record<string, unknown>;
      try { value = await shortCommand(executable, ['default-input-set'], uid+'\n', undefined, options.timeoutMs); }
      catch (error) {
        if (error instanceof NativeHelperExit && error.code === 2 && !error.timedOut && typeof error.result.refused === 'string') {
          throw new DefaultInputRefused(defaultInputRefusals[error.result.refused] ?? defaultInputRefusals.input!);
        }
        throw error;
      }
      if (value.set !== true) throw Error('기본 입력 변경을 확인하지 못했습니다.');
      return {name: safeText(value.name, 64) ? value.name : ''};
    },
  };
}
export type PhoneDefaultInputControl = ReturnType<typeof nativeDefaultInput>;

export function nativeKakaoCall(executable: string, computerUse: string) {
  const show = nativeKakaoVoiceTalk(executable);
  return {
    async prepare(name: string): Promise<string> {
      const result = await shortCommand(computerUse,['voice-talk'],name+'\n');
      if (result.state==='ready'&&typeof result.binding==='string'&&/^\d+:\d+:\d+$/.test(result.binding)) return result.binding;
      const hints:Record<string,string> = {
        accessibility:'시스템 설정에서 아젠투지의 카카오톡 조작에 손쉬운 사용 권한을 허용하세요.',
        'not-found':'카카오톡에서 같은 이름의 친구를 찾지 못했습니다. 표시 이름을 확인하세요.',
        ambiguous:'같은 이름의 카카오톡 친구가 여러 명입니다. 친구 표시 이름을 구분해 주세요.',
      };
      throw Error(hints[String(result.state)]??'카카오톡에 로그인한 뒤 친구와 보이스톡 버튼을 확인하세요.');
    },
    bind(name:string,binding:string) {
      const identity=binding.split(':').slice(0,2);
      const app='카카오톡';
      return {
        async status():Promise<PhoneNativeStatus> {
          const value=await shortCommand(executable,['kakao-audio-status',...identity]);
          return {usb:true,phone:value.phone===true,loopback:value.loopback===true,active:value.active===true,...loopbackDiagnosis(value)};
        },
        async routeIssue() {
          const result=await shortCommand(executable,['kakao-route-status',...identity]);
          if (result.issue==='ready') return undefined;
          if (result.issue==='phone-input') return '시스템 설정 → 사운드 → 입력에서 BlackHole 2ch를 선택하세요.';
          if (result.issue==='phone-output') return '카카오톡 통화의 출력을 Mac 내장 스피커로 선택하세요.';
          if (result.issue==='phone-audio') return '카카오톡에 연결된 통화 오디오를 찾지 못했습니다. 상대가 받았는지 확인하세요.';
          if (result.issue==='shared-input') return 'BlackHole 2ch를 입력으로 사용하는 다른 앱을 종료한 뒤 다시 확인하세요.';
          if (result.issue==='system-device') return 'Mac 시스템 출력은 내장 스피커로 선택하세요.';
          if (result.issue==='aggregate-device') return 'Mac 기본 출력에 BlackHole 2ch가 포함된 묶음(다중 출력) 장치가 선택돼 있습니다. 시스템 설정 → 사운드 → 출력에서 내장 스피커를 선택하세요.';
          return routeMessages[String(result.issue)]??'카카오톡 통화의 오디오 경로를 확인하지 못했습니다.';
        },
        async dial(_number:string,signal:AbortSignal) {
          const result=await shortCommand(computerUse,['voice-talk','--dial','--binding',binding],name+'\n',signal);
          if (['changed','unavailable','accessibility'].includes(String(result.state))) {
            throw new PhoneDialRefused('카카오톡 상대나 창이 바뀌었습니다. 상대를 다시 확인하세요.');
          }
          if (result.state!=='dispatched') throw Error('보이스톡 발신 요청의 결과를 확인하지 못했습니다.');
        },
        async show() { await show(true); },
        audio(signal:AbortSignal,failure:PhoneAudioFailure,voice?:string) { return new NativePhoneAudio(executable,signal,failure,['kakao-audio',...identity],app,voice); },
      } satisfies PhoneNative;
    },
  };
}
/** Strict PCM WAV decoder for both the locally spoken disclosure and the clone preview. */
export function phoneWavPcm(value: Buffer, rate = 24_000): Buffer {
  if (value.length < 44 || value.toString('ascii',0,4) !== 'RIFF' || value.toString('ascii',8,12) !== 'WAVE' ||
      value.readUInt32LE(4) + 8 !== value.length) throw Error('PCM WAV 음성을 확인하세요.');
  let valid = false;
  let pcm: Buffer | undefined;
  for (let offset = 12; offset + 8 <= value.length;) {
    const kind = value.toString('ascii',offset,offset+4), size = value.readUInt32LE(offset+4);
    const from = offset+8, end = from+size;
    if (end > value.length) throw Error('PCM WAV 크기를 확인하세요.');
    if (kind === 'fmt ') {
      valid = size >= 16 && value.readUInt16LE(from) === 1 && value.readUInt16LE(from+2) === 1 &&
        value.readUInt32LE(from+4) === rate && value.readUInt32LE(from+8) === rate*2 &&
        value.readUInt16LE(from+12) === 2 && value.readUInt16LE(from+14) === 16;
    }
    if (kind === 'data') pcm = value.subarray(from,end);
    offset = end + size%2;
  }
  if (!valid || !pcm || pcm.length < 2 || pcm.length%2 || pcm.length > rate*2*10) throw Error('10초 이하의 모노 PCM WAV 음성을 확인하세요.');
  return pcm;
}
export function phonePcmWav(pcm: Buffer, rate = 24_000) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36+pcm.length,4); header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16); header.writeUInt16LE(1,20); header.writeUInt16LE(1,22);
  header.writeUInt32LE(rate,24); header.writeUInt32LE(rate*2,28);
  header.writeUInt16LE(2,32); header.writeUInt16LE(16,34); header.write('data',36);
  header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}

export class NativePhoneAudio implements DelegatedPhoneAudio {
  readonly ready: Promise<void>;
  readonly stopped: Promise<boolean>;
  private child: ChildProcessWithoutNullStreams;
  private readyState = false;
  private closed = false;
  private captureCallback?: (pcm: Uint8Array) => void;
  private resampler?: PcmStreamResampler;
  private inputRate?: number;
  private played?: () => void;
  private readonly voice: string;
  constructor(executable: string, signal: AbortSignal, failed: PhoneAudioFailure,
    args=['audio'], app='전화 앱', voice?: string) {
    this.voice = voice && /^[A-Za-z][A-Za-z0-9 ()._-]{0,40}$/.test(voice) ? voice : 'Yuna';
    if (signal.aborted) throw Error('작업이 취소됐습니다.');
    const child = this.child = childProcess(executable, args);
    this.stopped = new Promise(resolve => {
      child.once('exit', () => resolve(true));
      child.once('error', () => resolve(!child.pid));
    });
    // 'close' fires after stdout is drained, so a fault line written just before exit is read first.
    const drained = new Promise<void>(resolve => {
      child.once('close', () => resolve());
      child.once('error', () => resolve());
    });
    const stop = () => this.stop();
    signal.addEventListener('abort', stop, { once:true });
    this.ready = new Promise((resolve,reject) => {
      const fault = (reason = `${app}의 오디오 경로가 끊겼습니다. 통화 상태와 BlackHole 2ch를 확인하세요.`, stage?: string) => {
        if (this.closed) return;
        this.stop();
        reject(Error(reason));
        failed(reason, stage);
      };
      void drained.then(() => {
        signal.removeEventListener('abort', stop);
        if (!this.closed) fault(undefined, 'exit');
        reject(Error('통화 오디오 연결이 종료됐습니다.'));
      });
      lines(child, raw => {
        if (this.closed || !raw || typeof raw !== 'object') return;
        const message = raw as {event?:string;data?:string;rate?:number;id?:string;stage?:string};
        if (message.event === 'fault') {
          const stage = typeof message.stage === 'string' && /^[a-z-]{1,32}$/.test(message.stage) ? message.stage : undefined;
          fault(phoneAudioFaultMessage(stage, app), stage);
          return;
        }
        if (message.event === 'ready') { this.readyState = true; resolve(); return; }
        if (message.event === 'played' && message.id === 'intro') { this.played?.(); return; }
        if (message.event !== 'input' || !this.captureCallback) return;
        const rate = message.rate;
        if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 16_000 || rate > 96_000 || typeof message.data !== 'string' || message.data.length > 44_000) {
          fault(); return;
        }
        const bytes = Buffer.from(message.data,'base64');
        if (bytes.length === 0 || bytes.length%4 || bytes.length>32_768 || this.inputRate !== undefined && this.inputRate !== rate) {
          fault(); return;
        }
        this.inputRate = rate;
        this.resampler ??= new PcmStreamResampler(rate);
        const floats = new Float32Array(bytes.length/4);
        for (let i=0;i<floats.length;i++) floats[i]=bytes.readFloatLE(i*4);
        const pcm = Buffer.from(this.resampler.processToPcm16Base64(floats),'base64');
        for (let offset=0;offset<pcm.length;offset+=4_000) this.captureCallback?.(pcm.subarray(offset,offset+4_000));
      }, fault);
    });
  }
  verified() { return this.readyState && !this.closed; }
  private send(body: Record<string,string>) {
    const message = JSON.stringify(body)+'\n';
    if (!this.verified() || this.child.stdin.writableLength + message.length > LINE_LIMIT) throw Error('통화 오디오 전송 한도를 초과했습니다.');
    this.child.stdin.write(message);
  }
  async announce(text: string, signal: AbortSignal) {
    const temp = await mkdtemp(join(tmpdir(),'agentstoz-phone-intro-'));
    const file = join(temp,'intro.wav');
    try {
      await shortCommand('/usr/bin/say',['-v',this.voice,'--file-format=WAVE','--data-format=LEI16@24000','-o',file,text],undefined,signal);
      const pcm = phoneWavPcm(await readFile(file));
      if (signal.aborted || !this.verified()) return false;
      return await new Promise<boolean>(resolve => {
        const done = (ok: boolean) => {
          clearTimeout(timer);
          signal.removeEventListener('abort',abort);
          this.played = undefined;
          resolve(ok);
        };
        const abort = () => done(false);
        const timer = setTimeout(abort,12_000);
        signal.addEventListener('abort',abort,{once:true});
        this.played = () => done(true);
        try { this.send({action:'play',id:'intro',data:pcm.toString('base64')}); } catch { done(false); }
      });
    } finally { await rm(temp,{recursive:true,force:true}); }
  }
  capture(callback: (pcm: Uint8Array) => void) {
    this.captureCallback = callback;
    this.send({ action:'capture' });
    return () => { this.captureCallback = undefined; };
  }
  inject(pcm: Uint8Array) { this.send({action:'play',data:Buffer.from(pcm).toString('base64')}); }
  injectUtterance(pcm: Uint8Array) { this.send({action:'play',id:'utterance',data:Buffer.from(pcm).toString('base64')}); }
  clearOutput() { this.send({action:'clear'}); }
  stop() {
    if (this.closed) return;
    this.closed = true;
    this.captureCallback = undefined;
    this.child.stdin.destroy();
    this.child.kill('SIGKILL');
  }
}

/** Pick the `say` voice for the fixed Korean disclosure: Yuna first, then any other ko_KR voice. */
export function pickKoreanSayVoice(listing: string): string | undefined {
  const voices = listing.split('\n').map(line => line.match(/^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/)).filter(Boolean)
    .map(match => ({name: match![1]!.trim(), locale: match![2]!}))
    .filter(voice => voice.locale === 'ko_KR' && /^[A-Za-z][A-Za-z0-9 ()._-]{0,40}$/.test(voice.name));
  return voices.find(voice => voice.name === 'Yuna')?.name ?? voices[0]?.name;
}
/** Reads `say -v ?` once per call; the host caches the promise. Any failure means "no Korean voice found". */
export function koreanSayVoice(say = '/usr/bin/say', timeoutMs = 5_000): Promise<string | undefined> {
  return new Promise(resolve => {
    const child = spawn(say, ['-v', '?'], { stdio: ['ignore','pipe','ignore'], env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' } });
    let text = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (data: string) => { text += data; if (text.length > 262_144) child.kill('SIGKILL'); });
    child.once('error', () => { clearTimeout(timer); resolve(undefined); });
    child.once('close', code => { clearTimeout(timer); resolve(code === 0 && text.length <= 262_144 ? pickKoreanSayVoice(text) : undefined); });
  });
}
