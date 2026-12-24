import {DelegatedPhone,PhoneDialRefused,validatePhoneDraft,type PhoneDriver,type PhonePlan,type PhoneRelay} from './delegatedPhone';
import {startDelegatedPhoneGemini} from './delegatedPhoneGemini';
import {DefaultInputRefused,nativeHelperFailure,type NativePhoneAudio,type PhoneDefaultInputControl,type PhoneNative,type nativeKakaoCall,type nativeKakaoVoiceTalk} from './delegatedPhoneNative';
import type {DelegatedPhoneInputRecord,SavedPhoneInput} from './delegatedPhoneInputRecord';
import type {createDelegatedPhoneKat} from './delegatedPhoneKat';
import {PHONE_PILOT_ATTEMPT_MISSING,PHONE_PILOT_INTRO,validPhoneCloudProjectId,type PhonePilotState,type PhonePilotStatus,type PhoneVoice} from './delegatedPhonePilotProtocol';

interface PilotVoice {
  open(signal: AbortSignal): Promise<(text: string, signal: AbortSignal) => Promise<Uint8Array>>;
  hasVoice(): boolean;
  perform(input: Record<string, unknown>): Promise<unknown>;
}
interface PilotDependencies {
  native?: PhoneNative;
  gemini: {status(): {configured: boolean;model: string}; runtimeKey(): Promise<string>;
    /** Pre-dial Live check that writes nothing. Rejects only with fixed application copy. `signal` closes it early. */
    probe?(timeoutMs: number, signal?: AbortSignal): Promise<void>};
  clone?: PilotVoice;
  kat?: ReturnType<typeof createDelegatedPhoneKat>;
  kakao?: ReturnType<typeof nativeKakaoVoiceTalk>;
  kakaoCall?: ReturnType<typeof nativeKakaoCall>;
  workspaceProjectId?(): Promise<string|undefined>;
  /** System default input, read before a Kakao call and set back on an explicit click. */
  defaultInput?: Pick<PhoneDefaultInputControl,'get'|'set'>;
  /** Where the recorded microphone survives a restart. */
  inputRecord?: Pick<DelegatedPhoneInputRecord,'read'|'write'>;
  /** macOS Accessibility for driving KakaoTalk, read without a prompt; undefined when unreadable. */
  kakaoAccessibility?(): Promise<boolean|undefined>;
  voiceBusy(): boolean;
  relay?: typeof startDelegatedPhoneGemini;
  /** Korean `say` voice for the fixed disclosure; undefined when none is installed. */
  koreanVoice?(): Promise<string | undefined>;
  watchdogMs?: number;
  /** Pause between the two status reads that decide whether a lost call audio stream was a hang-up. */
  endedProbeMs?: number;
  /** Interval of the hang-up poll while the person holds or is taking over the call. */
  endedPollMs?: number;
  /** Interval of the line poll while waiting for the operator to confirm the connection (declined / no answer). */
  connectionPollMs?: number;
  operationTimeoutMs?: number;
  probeTimeoutMs?: number;
  /** Upper bound an operator action (takeover, end) waits for its next prompt before answering. */
  settleMs?: number;
}
type OperatorAction = 'connected' | 'human' | 'ended';
interface Attempt {
  id: string;
  channel?: 'kakao';
  native: PhoneNative;
  targetToken?: string;
  voice: PhoneVoice;
  call: DelegatedPhone;
  gate?: {action: OperatorAction; finish(value: boolean): void};
  audio?: NativePhoneAudio;
  /** Set once the audio helper has exited; a microphone restore waits for it. */
  audioStopped?: boolean;
  key?: string;
  model?: string;
  synthesis?: Awaited<ReturnType<PilotVoice['open']>>;
  sayVoice?: string;
  watchdog?: ReturnType<typeof setTimeout>;
  ended: Set<(kind?: 'not-visible') => void>;
  endedPoll?: ReturnType<typeof setTimeout>;
  /** Bumped by every watchHangUp call so a poll still awaiting status() cannot reschedule a stale chain. */
  pollGeneration: number;
  /** Waiters of `settle` that also wake when an operator gate opens (a gate is not a call-state update). */
  gateWaiters: Set<() => void>;
}

export class PhonePilotError extends Error {}
const invalid = () => new PhonePilotError('대신 전화 요청을 확인하세요.');
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const terminal = new Set(['ended','failed','unknown']);
const noHeartbeat = new Set([...terminal,'human','handoff-unconfirmed']);
const humanHeld = new Set(['taking-over','human','handoff-unconfirmed']);
/** Fault stages that a hang-up produces: the call audio disappeared, the route broke, or the helper exited. */
const hangUpStages = new Set(['phone-audio','route','exit']);
const sleep = (ms: number) => new Promise<void>(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

export class DelegatedPhonePilotHost {
  private attempt?: Attempt;
  private issued = new Set<string>();
  private stopped = false;
  private cloneBusy = false;
  private kakaoReview?: {name:string;purpose:string;token:string;binding:string;expires:number};
  private kakaoSearching = false;
  /** kakao.start passed its guard and is recording the input; nothing else may start or restore until it creates the attempt. */
  private kakaoStarting = false;
  private restoringInput = false;
  private savedInput?: SavedPhoneInput;
  constructor(private readonly deps: PilotDependencies) {}

  get busy() {
    const a = this.attempt;
    return this.cloneBusy || this.kakaoSearching || this.kakaoStarting || this.restoringInput || !!a && !terminal.has(a.call.snapshot().phase);
  }
  private status = async (): Promise<PhonePilotStatus> => {
    let helper: PhonePilotStatus['helper'] = this.deps.native ? 'ok' : undefined;
    // Four independent helper reads (each a process spawn): read them together so the panel opens after the slowest.
    const [devices, voice, kakaoAccessibility, inputRestore] = await Promise.all([
      this.deps.native?.status().catch(error => { helper = nativeHelperFailure(error); return undefined; }),
      this.deps.koreanVoice ? this.deps.koreanVoice().catch(() => undefined) : Promise.resolve(null),
      this.deps.kakaoAccessibility ? this.deps.kakaoAccessibility().catch(() => undefined) : Promise.resolve(undefined),
      this.pendingRestore(),
    ]);
    const koreanVoice = voice === null ? undefined : !!voice;
    return { supported:!!devices,usb:!!devices?.usb,phone:!!devices?.phone,loopback:!!devices?.loopback,
      gemini:this.deps.gemini.status().configured,cloneReady:this.deps.clone?.hasVoice() ?? false,busy:this.busy,
      ...(helper ? {helper} : {}), loopbackOther:devices?.loopbackOther ?? [], defaultUsesLoopback:!!devices?.defaultUsesLoopback,
      ...(devices?.output ? {output:devices.output} : {}),
      ...(koreanVoice === undefined ? {} : {koreanVoice}),
      ...(kakaoAccessibility === undefined ? {} : {kakaoAccessibility}),
      ...(inputRestore ? {inputRestore} : {}),
      ...(this.busy ? {busyReason:this.busyReason()} : {}),
      current:this.attempt&&!['failed','ended'].includes(this.attempt.call.snapshot().phase)?this.snapshot(this.attempt):undefined };
  };
  /** The file is the source of truth (it outlives this process); the field only feeds the synchronous snapshot. */
  private async loadSavedInput() {
    if (this.deps.inputRecord) this.savedInput = await this.deps.inputRecord.read().catch(() => this.savedInput);
    return this.savedInput;
  }
  private async writeSavedInput(value?: SavedPhoneInput) {
    this.savedInput = value;
    await this.deps.inputRecord?.write(value).catch(() => {});
  }
  /** Record the default input before a Kakao call. A BlackHole default keeps the earlier record. Never blocks the call. */
  private async rememberInput() {
    if (!this.deps.defaultInput || !this.deps.inputRecord) return;
    try {
      const current = await this.deps.defaultInput.get();
      const saved = await this.loadSavedInput();
      if (current.loopback || saved?.uid === current.uid && saved.name === current.name) return;
      await this.writeSavedInput({uid:current.uid,name:current.name});
    } catch { /* recording is a convenience; the call does not depend on it */ }
  }
  /** A restore never runs while call audio may still be flowing into BlackHole. */
  private restoreAllowed(): boolean {
    if (this.kakaoSearching || this.kakaoStarting || this.cloneBusy || this.restoringInput) return false;
    const a = this.attempt;
    if (!a) return true;
    if (a.audio && !a.audioStopped) return false;
    const phase = a.call.snapshot().phase;
    if (terminal.has(phase)) return true;
    return a.channel === 'kakao' && (a.gate?.action === 'human' || a.gate?.action === 'ended' || phase === 'human' || phase === 'handoff-unconfirmed');
  }
  /** Panel-open banner: a recorded microphone while the default input is still BlackHole and no call is running. */
  private async pendingRestore(): Promise<string | undefined> {
    if (this.busy || !this.deps.defaultInput || !await this.loadSavedInput()) return undefined;
    const current = await this.deps.defaultInput.get().catch(() => undefined);
    if (!current || this.busy) return undefined;
    if (current.loopback) return this.savedInput?.name;
    // The person already chose a normal microphone; the record has done its job.
    await this.writeSavedInput(undefined);
    return undefined;
  }
  private busyReason(): string {
    if (this.cloneBusy) return '내 목소리 작업이 진행 중입니다.';
    if (this.kakaoSearching) return '카카오톡 상대를 찾는 중입니다.';
    if (this.kakaoStarting) return '카카오 보이스톡을 시작하는 중입니다.';
    if (this.restoringInput) return '이전 마이크로 되돌리는 중입니다.';
    return '이전 통화 요청이 아직 끝나지 않았습니다. 그 통화를 먼저 마무리하세요.';
  }
  /** Fixed-copy readiness checks that must pass before anything is dialed or searched. */
  private async preflight(probe = true, signal?: AbortSignal): Promise<{voice?: string}> {
    // The voice lookup and the Live probe are independent reads; run them together (the probe dominates). The
    // voice is still reported first, so the named refusal does not depend on which read finished first.
    const [voice, live] = await Promise.all([
      this.deps.koreanVoice ? this.deps.koreanVoice().catch(() => undefined) : Promise.resolve(undefined),
      probe && this.deps.gemini.probe ? this.deps.gemini.probe(this.deps.probeTimeoutMs ?? 8_000, signal).then(() => undefined, (error: unknown) => error ?? Error()) : Promise.resolve(undefined),
    ]);
    if (this.deps.koreanVoice && !voice) throw new PhonePilotError('Mac에 한국어 음성(Yuna)이 없어 AI 소개를 들려줄 수 없습니다. 시스템 설정 → 손쉬운 사용 → 읽기 및 말하기에서 한국어 음성을 추가하세요.');
    if (live !== undefined) {
      const detail = live instanceof Error && /^(Gemini|Live |먼저 Gemini )/.test(live.message) ? ' '+live.message : '';
      throw new PhonePilotError('Gemini Live 연결 검사에 실패해 발신하지 않았습니다.'+detail);
    }
    return {voice};
  }
  /** Two inactive status reads, apart, are needed before a lost audio stream counts as a hang-up. */
  private async callGone(native: PhoneNative): Promise<boolean> {
    for (let read = 0; read < 2; read++) {
      if (read) await sleep(this.deps.endedProbeMs ?? 500);
      const value = await native.status().catch(() => undefined);
      if (!value || value.active) return false;
    }
    return true;
  }
  private fireEnded(a: Attempt, kind?: 'not-visible') { for (const listener of [...a.ended]) listener(kind); }
  /**
   * While waiting for the operator to confirm the connection: once the line has shown the call, three status reads in a
   * row without it close the attempt as `unknown` (not visible), never as a definitive end — the line also drops the
   * call for a moment while the audio route switches at answer time, and a call picked up on the iPhone handset leaves
   * the Mac. The person confirms the end in the Phone app before the next dial opens. Before the line ever shows the
   * call (the person has not pressed 통화 yet) nothing is concluded.
   */
  private watchUnanswered(a: Attempt, generation: number) {
    let seen = false, inactive = 0;
    const poll = async () => {
      const value = await a.native.status().catch(() => undefined);
      if (generation !== a.pollGeneration || a.call.snapshot().phase !== 'awaiting-connection') return;
      if (value?.active) { seen = true; inactive = 0; }
      else if (value && seen) inactive++;
      if (inactive >= 3 && a.gate?.action === 'connected') { this.fireEnded(a, 'not-visible'); return; }
      a.endedPoll = setTimeout(() => void poll(), this.deps.connectionPollMs ?? 1_000);
      a.endedPoll.unref?.();
    };
    a.endedPoll = setTimeout(() => void poll(), this.deps.connectionPollMs ?? 1_000);
    a.endedPoll.unref?.();
  }
  private watchHangUp(a: Attempt) {
    clearTimeout(a.endedPoll);
    a.endedPoll = undefined;
    const generation = ++a.pollGeneration;
    if (a.call.snapshot().phase === 'awaiting-connection') { this.watchUnanswered(a, generation); return; }
    if (!humanHeld.has(a.call.snapshot().phase)) return;
    let inactive = 0;
    const poll = async () => {
      const value = await a.native.status().catch(() => undefined);
      if (generation !== a.pollGeneration || !humanHeld.has(a.call.snapshot().phase)) return;
      inactive = value && !value.active ? inactive + 1 : 0;
      // The Mac no longer shows the call, but a person holding it may have moved it to the iPhone handset.
      if (inactive >= 2) { this.fireEnded(a, 'not-visible'); return; }
      a.endedPoll = setTimeout(() => void poll(), this.deps.endedPollMs ?? 2_000);
      a.endedPoll.unref?.();
    };
    a.endedPoll = setTimeout(() => void poll(), this.deps.endedPollMs ?? 2_000);
    a.endedPoll.unref?.();
  }
  private wait(a: Attempt, action: OperatorAction, signal: AbortSignal) {
    return new Promise<boolean>((resolve, reject) => {
      if (signal.aborted) { reject(Error('operator wait cancelled')); return; }
      const abort = () => { clear(); reject(Error('operator wait cancelled')); };
      const clear = () => { signal.removeEventListener('abort', abort); if (a.gate?.finish === finish) a.gate = undefined; };
      const finish = (value: boolean) => { clear(); resolve(value); };
      a.gate = {action,finish};
      signal.addEventListener('abort', abort, {once:true});
      for (const wake of [...a.gateWaiters]) wake();
    });
  }
  /**
   * Hold an operator action's answer briefly until its next step is known (the handoff or hang-up prompt), so the
   * screen shows it in the same response instead of one poll later. Bounded: the dock does not poll while an action is
   * in flight (`action.current`), so for up to this bound its captions and state stay as they were; a slow step is
   * picked up by the first poll after the answer. The heartbeat is safe: `refresh(a)` runs before and after, and the
   * bound is at most a quarter of the watchdog.
   */
  private settle(a: Attempt, done: () => boolean,
    // Well inside the screen heartbeat: a held answer must never let the host watchdog lapse.
    ms = Math.min(this.deps.settleMs ?? 1_200, (this.deps.watchdogMs ?? 15_000) / 4)) {
    if (done()) return Promise.resolve();
    return new Promise<void>(resolve => {
      const check = () => { if (done()) finish(); };
      const timer = setTimeout(() => finish(), ms);
      timer.unref?.();
      const off = a.call.subscribe(check);
      a.gateWaiters.add(check);
      const finish = () => { clearTimeout(timer); off(); a.gateWaiters.delete(check); resolve(); };
    });
  }
  private snapshot(a: Attempt): PhonePilotState {
    return {...a.call.snapshot(),id:a.id,channel:a.channel,voice:a.voice,needsRoute:a.gate?.action==='connected',
      handoffReady:a.gate?.action==='human',endingOnPhone:a.gate?.action==='ended',
      ...(a.channel==='kakao'&&this.savedInput&&this.restoreAllowed()?{restoreInput:this.savedInput.name}:{})};
  }
  private refresh(a: Attempt) {
    clearTimeout(a.watchdog);
    const phase = a.call.snapshot().phase;
    if (phase === 'awaiting-connection' || noHeartbeat.has(phase)) return;
    a.watchdog = setTimeout(() => {
      // During the AI phase a silent screen must stop the AI and hand the call over, not just let go of it.
      const current = a.call.snapshot().phase;
      if (current === 'ai' || current === 'starting-ai') void a.call.takeover(true,'아젠투지 화면 응답이 끊겨 AI를 멈췄습니다.');
      else a.call.detach();
    }, this.deps.watchdogMs ?? 15_000);
    a.watchdog.unref?.();
  }
  private async startNative(a: Attempt, native: PhoneNative, plan: PhonePlan, signal: AbortSignal) {
    // Every pre-dial read is independent and nothing here dials, so they run together: the dial waits for the slowest
    // (the Live probe, or the personal voice's token), not for their sum. Results are judged in the old order, so the
    // named refusal is the same whichever read finished first. A refusal cancels the personal voice session.
    const opening = new AbortController();
    const cancelOpening = () => opening.abort();
    signal.addEventListener('abort', cancelOpening, {once:true});
    const settle = <T,>(work: () => Promise<T>) => {
      const result = (async () => work())().then(value => ({value}), (error: unknown) => ({error}));
      return result as Promise<{value: T; error?: undefined} | {error: unknown; value?: undefined}>;
    };
    const take = <T,>(result: {value: T; error?: undefined} | {error: unknown; value?: undefined}): T => {
      if ('error' in result && result.error !== undefined) throw result.error;
      return result.value as T;
    };
    try {
      const statusRead = settle(() => native.status());
      const iphoneRead = a.channel === 'kakao' ? this.deps.native?.status().catch(() => undefined) : undefined;
      // Kakao already probed Gemini right before the friend search (at most a minute ago).
      // A refusal aborts `opening`, which also closes the Live probe's socket (no session left open until its deadline).
      const ready = settle(() => this.preflight(a.channel !== 'kakao', opening.signal));
      const keyRead = settle(() => this.deps.gemini.runtimeKey());
      const voiceOpen = a.voice === 'personal' ? settle(() => this.deps.clone!.open(opening.signal)) : undefined;
      const status = take(await statusRead);
      if (!status.phone || !status.usb || !status.loopback) throw new PhoneDialRefused(a.channel==='kakao'?
        '카카오톡 로그인과 BlackHole 2ch 연결을 확인하세요.':'iPhone USB 연결과 BlackHole 2ch를 확인하세요.');
      const iphoneActive = (await iphoneRead)?.active;
      if (status.active || iphoneActive || this.deps.voiceBusy()) throw new PhoneDialRefused('이미 열려 있는 통화 또는 음성 대화를 먼저 마무리하세요.');
      a.sayVoice = take(await ready).voice;
      const key = take(await keyRead);
      const model = this.deps.gemini.status().model;
      const synthesis = voiceOpen ? take(await voiceOpen) : undefined;
      signal.throwIfAborted();
      a.key = key;
      a.model = model;
      a.synthesis = synthesis;
    } catch (error) {
      opening.abort();
      if (error instanceof PhoneDialRefused) throw error;
      if (error instanceof PhonePilotError) throw new PhoneDialRefused(error.message);
      throw new PhoneDialRefused('발신 준비를 완료하지 못했습니다. Gemini 또는 내 목소리 설정을 확인하세요.');
    } finally { signal.removeEventListener('abort', cancelOpening); }
    signal.throwIfAborted();
    await native.dial(plan.number,signal);
  }
  private relay(a: Attempt, native: PhoneNative, purpose: string, signal: AbortSignal,
    events: Parameters<PhoneDriver['relay']>[3]): PhoneRelay {
    // A hang-up shows up as a lost call audio stream. Check the line twice before calling it a takeover,
    // so a hang-up ends the attempt instead of bringing the Phone app forward for a handoff.
    let probing: Promise<boolean> | undefined, firstReason: string | undefined;
    const failed = (reason?: string, stage?: string) => {
      if (!probing && !(stage && hangUpStages.has(stage))) { events.failed(reason); return; }
      firstReason ??= reason;
      probing ??= this.callGone(native).then(gone => {
        if (gone) this.fireEnded(a); else events.failed(firstReason);
        return gone;
      });
    };
    const audio = a.audio = native.audio(signal, failed, a.sayVoice);
    void audio.stopped.then(() => { a.audioStopped = true; });
    const key = a.key!, model = a.model!;
    a.key = undefined;
    let relay: PhoneRelay | undefined;
    return {
      ready: audio.ready.then(() => {
        signal.throwIfAborted();
        relay = (this.deps.relay ?? startDelegatedPhoneGemini)({audio,key,model,purpose,signal,
          intro:PHONE_PILOT_INTRO,begin:true,synthesize:a.synthesis,caption:events.caption,notice:events.notice,failed});
        // A hang-up during the intro also fails the relay; let the line probe decide before confirm() takes over.
        return relay.ready.catch(async error => { if (probing) await probing; throw error; });
      }, async error => { if (probing) await probing; throw error; }),
      steer(text) { if (!relay) throw Error('relay not ready'); relay.steer(text); },
      stop() { try { relay?.stop(); } finally { audio.stop(); } },
    };
  }
  private create(id: string, plan: PhonePlan, voice: PhoneVoice, native: PhoneNative, targetToken?:string) {
    const attempt = {} as Attempt;
    const driver: PhoneDriver = {
      dial: async (approved,signal) => {
        await this.startNative(attempt,native,approved,signal);
        return {
          connected: op => this.wait(attempt,'connected',op),
          onEnded: listener => { attempt.ended.add(listener); return () => { attempt.ended.delete(listener); }; },
          callActive: async op => { const value = await native.status(); op.throwIfAborted(); return value.active; },
          giveToHuman: async op => {
            if (attempt.audio && !await attempt.audio.stopped) return false;
            op.throwIfAborted();
            await native.show();
            return this.wait(attempt,'human',op);
          },
          end: async op => {
            if (attempt.audio && !await attempt.audio.stopped) return false;
            op.throwIfAborted();
            await native.show();
            return this.wait(attempt,'ended',op);
          },
        };
      },
      relay: (_line,purpose,signal,events) => this.relay(attempt,native,purpose,signal,events),
    };
    const call = new DelegatedPhone(driver,undefined,this.deps.operationTimeoutMs ?? 90_000,{
      timeoutMs:5 * 60_000,
      channel:targetToken?'kakao':undefined,
      ...(targetToken?{}:{dialNotice:'발신 전 준비 확인 중 · Gemini Live 연결 검사…'}),
      notice:targetToken?'카카오톡에 보이스톡을 요청했습니다. 카카오톡이 확인 창을 표시하면 통화를 확인하세요. 상대가 받으면 연결과 동의를 확인하세요.':
        'Mac 오른쪽 위의 ‘통화’를 눌러 발신하세요. 상대가 받으면 이 화면에서 연결과 동의를 확인하세요.',
    });
    Object.assign(attempt,{id,voice,call,native,targetToken,channel:targetToken?'kakao':undefined,ended:new Set(),pollGeneration:0,gateWaiters:new Set()});
    this.attempt = attempt;
    this.issued.add(id);
    let previousPhase = call.snapshot().phase;
    call.subscribe(() => {
      const {phase} = attempt.call.snapshot();
      if (phase === previousPhase) return;
      previousPhase = phase;
      if (phase === 'awaiting-connection' || noHeartbeat.has(phase)) clearTimeout(attempt.watchdog);
      else if (phase === 'starting-ai') this.refresh(attempt);
      this.watchHangUp(attempt);
      if (terminal.has(phase)) {
        attempt.key = undefined;
        attempt.synthesis = undefined;
      }
    });
    void attempt.call.confirm(plan);
    this.refresh(attempt);
    return this.snapshot(attempt);
  }
  async perform(raw: unknown): Promise<unknown> {
    if (this.stopped || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
    const input = raw as Record<string, unknown>;
    if (input.action === 'status' && Object.keys(input).length === 1) return this.status();
    if (input.action === 'window-close' && Object.keys(input).length === 1) {
      const active = this.attempt;
      active?.call.detach();
      return {closed:!active?.audio || await active.audio.stopped};
    }
    if (typeof input.action === 'string' && input.action.startsWith('kat.')) {
      if (!this.deps.kat) throw new PhonePilotError('이 Mac에서 KAT Cloud 설정을 사용할 수 없습니다.');
      if (['kat.dial-form','kat.dial','kat.call-status','kat.call-receipt','kat.clear-unknown'].includes(input.action)) {
        if (input.action==='kat.dial'&&(this.busy||this.deps.voiceBusy()||this.attempt?.call.snapshot().phase==='unknown')) {
          throw new PhonePilotError('진행 중인 통화 또는 음성 대화를 먼저 확인하세요.');
        }
        return this.deps.kat.outbound(input);
      }
      return this.deps.kat.perform(input);
    }
    if (input.action === 'gemini.check') {
      // 「Gemini 키 확인」: the same Live probe as the pre-dial check, on request, writing nothing. Never during a call.
      if (Object.keys(input).length !== 1) throw invalid();
      if (this.busy) throw new PhonePilotError('진행 중인 통화가 끝난 뒤에 확인하세요.');
      // Never a second Live session next to the dock's voice conversation.
      if (this.deps.voiceBusy()) throw new PhonePilotError('진행 중인 음성 대화가 끝난 뒤에 확인하세요.');
      if (!this.deps.gemini.status().configured) return {ok:false,message:'Gemini API 키가 저장돼 있지 않습니다.'};
      if (!this.deps.gemini.probe) throw new PhonePilotError('이 Mac에서는 Gemini Live 연결을 미리 확인할 수 없습니다.');
      try { await this.deps.gemini.probe(this.deps.probeTimeoutMs ?? 8_000); return {ok:true}; }
      catch (error) {
        const detail = error instanceof Error && /^(Gemini|Live |먼저 Gemini )/.test(error.message) ? error.message : undefined;
        return {ok:false,...(detail ? {message:detail} : {})};
      }
    }
    if (input.action === 'kakao.status' || input.action === 'kakao.open') {
      if (Object.keys(input).length !== 1) throw invalid();
      if (!this.deps.kakao) throw new PhonePilotError('이 Mac에서 카카오톡 앱을 확인할 수 없습니다.');
      const open = input.action === 'kakao.open';
      try { return {status:await this.deps.kakao(open)}; }
      catch { throw new PhonePilotError(open ? '카카오톡을 열지 못했습니다. Mac에서 앱을 직접 열어 보세요.' : '카카오톡 앱 상태를 확인하지 못했습니다.'); }
    }
    if (input.action==='kakao.prepare') {
      if (Object.keys(input).length!==3||typeof input.name!=='string'||typeof input.purpose!=='string'||
        !input.name.trim()||input.name.length>80||!input.purpose.trim()||input.purpose.length>400||
        /[\u0000-\u001f\u007f]/.test(input.name)) throw invalid();
      const adapter=this.deps.kakaoCall;
      if (!adapter) throw new PhonePilotError('이 Mac에서는 카카오 보이스톡을 준비할 수 없습니다.');
      if (this.busy||this.deps.voiceBusy()) throw new PhonePilotError('진행 중인 통화 또는 음성 대화를 먼저 마무리하세요.');
      if (!this.deps.gemini.status().configured) throw new PhonePilotError('아젠투지 호출 설정에서 Gemini Live를 연결하세요.');
      this.kakaoReview=undefined;
      this.kakaoSearching=true;
      try {
        // Readiness first: the friend search clicks in KakaoTalk, so it must not run when the call could not work.
        const devices=await this.deps.native?.status().catch(()=>undefined);
        if (devices&&!devices.loopback) throw new PhonePilotError(devices.loopbackOther?.length?
          `BlackHole 2ch가 필요합니다. 이 Mac에는 ${devices.loopbackOther.join(', ')}만 있습니다.`:'Mac에 BlackHole 2ch가 필요합니다.');
        await this.preflight();
        // Accessibility is shown as a readiness note, not refused here: it is read from the phone helper, while the
        // search runs in agentstoz-kmsg, which may hold its own grant. kmsg still names a missing grant without clicking.
        // Before the person switches the system input to BlackHole for this call.
        await this.rememberInput();
        const name=input.name.trim();
        const binding=await adapter.prepare(name);
        if (this.stopped) throw invalid();
        const token=crypto.randomUUID();
        this.kakaoReview={name,purpose:input.purpose.trim(),token,binding,expires:Date.now()+60_000};
        return {name,token};
      } catch(error) { throw new PhonePilotError(error instanceof Error?error.message:'카카오톡 상대를 확인하지 못했습니다.'); }
      finally { this.kakaoSearching=false; }
    }
    if (input.action==='kakao.restore-input') {
      if (Object.keys(input).length!==1) throw invalid();
      const control=this.deps.defaultInput, saved=await this.loadSavedInput();
      if (!control||!saved) throw new PhonePilotError('되돌릴 이전 마이크 기록이 없습니다. 시스템 설정 → 사운드 → 입력에서 직접 선택하세요.');
      if (!this.restoreAllowed()) throw new PhonePilotError('통화 음성이 멈춘 뒤에 마이크를 되돌릴 수 있습니다.');
      // Kakao uses the system input. A dial must wait for the in-flight restore to finish changing it.
      this.restoringInput=true;
      try {
        const result=await control.set(saved.uid);
        if (this.savedInput?.uid===saved.uid) await this.writeSavedInput(undefined);
        return {restored:result.name||saved.name};
      } catch (error) {
        throw new PhonePilotError(error instanceof DefaultInputRefused?error.message:
          '기본 입력을 되돌리지 못했습니다. 시스템 설정 → 사운드 → 입력에서 직접 선택하세요.');
      } finally { this.restoringInput=false; }
    }
    const native = this.deps.native;
    if (!native) throw new PhonePilotError('이 Mac에서는 대신 전화에 필요한 전화 앱 연결을 사용할 수 없습니다.');
    if (input.action === 'clone.workspace-project' && Object.keys(input).length === 1) {
      try {
        const projectId = await this.deps.workspaceProjectId?.();
        return {projectId:projectId&&validPhoneCloudProjectId(projectId)?projectId:null};
      } catch { throw new PhonePilotError('계정 설정에서 Google Workspace 프로젝트 정보를 읽지 못했습니다.'); }
    }
    if (typeof input.action === 'string' && input.action.startsWith('clone.')) {
      if (!this.deps.clone || this.busy || this.deps.voiceBusy()) throw new PhonePilotError('진행 중인 음성 작업을 먼저 마무리하세요.');
      this.cloneBusy = true;
      try { return await this.deps.clone.perform(input); } finally { this.cloneBusy = false; }
    }
    const id = input.id;
    if (typeof id !== 'string' || !idPattern.test(id)) throw invalid();
    if (input.action==='kakao.start') {
      if (Object.keys(input).length!==3||typeof input.token!=='string') throw invalid();
      if (this.attempt?.id===id&&this.attempt.targetToken===input.token) return this.snapshot(this.attempt);
      const review=this.kakaoReview;
      if (!review||review.token!==input.token||review.expires<Date.now()||!this.deps.kakaoCall) {
        throw new PhonePilotError('카카오톡 상대 확인이 만료되었습니다. 다시 찾으세요.');
      }
      if (this.issued.has(id)||this.issued.size>=128||this.busy||this.deps.voiceBusy()||this.attempt?.call.snapshot().phase==='unknown') {
        throw new PhonePilotError('진행 중이거나 이전에 요청한 통화를 먼저 확인하세요.');
      }
      this.kakaoReview=undefined;
      // The input read spawns a helper. Hold busy across it so a USB start, a Kakao search or a clone job cannot
      // slip in and be orphaned by this create(); and a shutdown during the read must not still place a call.
      this.kakaoStarting=true;
      try { await this.rememberInput(); } finally { this.kakaoStarting=false; }
      if (this.stopped) throw invalid();
      const driver=this.deps.kakaoCall.bind(review.name,review.binding);
      return this.create(id,{name:review.name,purpose:review.purpose,number:''},'default',driver,review.token);
    }
    if (input.action === 'start') {
      if (Object.keys(input).length !== 6 || typeof input.name !== 'string' || typeof input.number !== 'string' ||
        typeof input.purpose !== 'string' || (input.voice !== 'default' && input.voice !== 'personal')) throw invalid();
      const plan = validatePhoneDraft({name:input.name,number:input.number,purpose:input.purpose});
      if (!plan) throw invalid();
      if (this.attempt?.id === id) {
        const old = this.attempt.call.snapshot().plan;
        if (old?.name !== plan.name || old.number !== plan.number || old.purpose !== plan.purpose || this.attempt.voice !== input.voice) throw invalid();
        return this.snapshot(this.attempt);
      }
      if (this.issued.has(id) || this.issued.size >= 128 || this.busy || this.deps.voiceBusy()) {
        throw new PhonePilotError('진행 중이거나 이전에 요청한 통화입니다. 전화 앱에서 확인하세요.');
      }
      if (this.attempt?.call.snapshot().phase === 'unknown') {
        throw new PhonePilotError('이전 통화가 끝났는지 전화 앱에서 확인하세요.');
      }
      if (input.voice === 'personal' && !this.deps.clone?.hasVoice()) throw new PhonePilotError('등록된 내 목소리를 확인하세요.');
      return this.create(id,plan,input.voice,native);
    }

    const a = this.attempt;
    if (!a || a.id !== id) throw new PhonePilotError(PHONE_PILOT_ATTEMPT_MISSING);
    if (input.action !== 'steer' && Object.keys(input).length !== 2) throw invalid();
    if (input.action === 'steer' && (Object.keys(input).length !== 3 || typeof input.text !== 'string')) throw invalid();
    switch (input.action) {
      case 'state': this.refresh(a); break;
      case 'steer':
        if (!a.call.steer(input.text as string)) throw new PhonePilotError('AI가 통화 중일 때 지시를 보낼 수 있습니다.');
        break;
      case 'connected':
        if (a.gate?.action !== 'connected') throw invalid();
        const gate = a.gate;
        const issue = await a.native.routeIssue().catch(()=>'통화의 오디오 경로를 확인하지 못했습니다.');
        if (a.gate !== gate) throw invalid();
        if (issue) throw new PhonePilotError(issue);
        gate.finish(true);
        break;
      case 'human':
      case 'ended':
        if (a.gate?.action === input.action) a.gate.finish(true);
        else if (input.action === 'ended' && terminal.has(a.call.snapshot().phase)) {
          const result = this.snapshot(a);
          if (a.call.snapshot().phase === 'unknown') this.attempt = undefined;
          return result;
        } else throw invalid();
        break;
      case 'takeover':
        void a.call.takeover(); this.refresh(a);
        await this.settle(a, () => a.gate?.action === 'human' || a.call.snapshot().phase !== 'taking-over'); this.refresh(a);
        break;
      case 'no-answer':
        if (a.gate?.action !== 'connected') throw invalid();
        void a.call.end('no-answer'); this.refresh(a);
        // The same bound as `end`: ending on the phone is settled once the operator's 「ended」 step is asked for. Waiting
        // for the phase alone always ran the full settle time (the phase leaves 「ending」 only after that step is done).
        await this.settle(a, () => a.gate?.action === 'ended' || a.call.snapshot().phase !== 'ending'); this.refresh(a);
        break;
      case 'end':
        void a.call.end(); this.refresh(a);
        await this.settle(a, () => a.gate?.action === 'ended' || a.call.snapshot().phase !== 'ending'); this.refresh(a);
        break;
      case 'show': await a.native.show(); break;
      default: throw invalid();
    }
    return this.snapshot(a);
  }
  async shutdown() {
    this.stopped = true;
    this.attempt?.call.detach();
    await this.attempt?.audio?.stopped;
  }
}
