/**
 * End-to-end simulation of the 대신 전화 pilot (USB path): the real DelegatedPhonePilotHost, the real DelegatedPhone
 * state machine, the real Gemini relay (startDelegatedPhoneGemini) and the real Gemini voice settings host. Only the
 * edges are fake: the Swift phone-audio helper (line status, dial, intro playback, capture, injection), the Gemini Live
 * socket (a scripted model) and the callee (a scripted voice on the far end of a simulated audio loop).
 *
 * No process, microphone, network, provider key or phone number is touched. Every interesting moment is stamped on
 * `timeline` so a test can assert both the order and the timing (dead air after the disclosure, intro → AI handoff).
 */
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DelegatedPhonePilotHost} from '../../src/delegatedPhonePilotHost';
import {PHONE_NOTICE_WINDOWS_MS,startDelegatedPhoneGemini} from '../../src/delegatedPhoneGemini';
import {NativeHelperExit,type NativePhoneAudio,type PhoneAudioFailure,type PhoneNative} from '../../src/delegatedPhoneNative';
import {createGeminiVoiceSettingsHost,probeGeminiLive} from '../../src/geminiVoiceSettingsHost';
import type {GeminiVoiceConnection} from '../../src/geminiLiveProvider';
import type {VoiceProviderInput} from '../../src/voiceRealtimeProvider';
import type {VoiceMediaEvent} from '../../src/voiceSessionProtocol';

/** 24 kHz mono PCM16: bytes per millisecond of AI audio. */
const AI_BYTES_PER_MS = 48;
/** 16 kHz mono PCM16: bytes per millisecond of callee audio. */
const PEER_BYTES_PER_MS = 32;
export const SIM_GOOD_KEY = 'AIza_sim_fixture_key_0000000000000';

export interface CallSimProfile {
  /**
   * How the callee treats the ring: answer, decline after `declineMs`, let it ring, or answer while the line drops the
   * call for `flickerMs` at `declineMs` (an audio-route switch at answer time).
   */
  answer: 'answer' | 'decline' | 'no-answer' | 'flicker';
  /** Dial request → the line shows the call (the person pressed 통화 and it rings). */
  ringMs: number;
  declineMs: number;
  flickerMs: number;
  /** Playback length of the fixed disclosure (`say` + BlackHole). */
  introMs: number;
  /** Gemini Live socket open → setupComplete. */
  connectMs: number;
  /** Pre-dial Gemini Live probe. */
  probeMs: number;
  /** Begin prompt → first AI audio. */
  firstReplyMs: number;
  /** End of the callee's turn (after VAD) → first AI audio of the reply. */
  replyMs: number;
  /** Gemini end-of-speech detection after the callee stops sending audio. */
  vadMs: number;
  /** Playback length of each AI reply. */
  aiUtteranceMs: number;
  /** The callee waits this long after the AI's audio finished playing before answering. */
  peerDelayMs: number;
  peerSpeechMs: number;
  /** What the callee says, one line per AI turn. */
  script: string[];
  /** The callee hangs up once its script is used up, `hangUpMs` after the last AI audio finished playing. */
  hangUpAtEnd: boolean;
  hangUpMs: number;
  /** Stored Gemini key: valid, rejected by Gemini, or never saved. */
  key: 'ok' | 'invalid' | 'missing';
  helper: 'ok' | 'unresponsive';
  /** Personal voice: synthesis latency of one final AI sentence. */
  synthMs: number;
  /** Silence windows of the relay notices (production: 10 s / 7 s). */
  noticeMs: {peer: number; ai: number};
  /** Helper process costs: one `status` / `route-status` / `show` spawn, the `say -v ?` voice lookup, the audio helper start and exit. */
  statusMs: number;
  routeMs: number;
  showMs: number;
  voiceLookupMs: number;
  audioReadyMs: number;
  audioStopMs: number;
  /** Personal voice: opening the synthesis session (reading the voice, fetching a Google access token). */
  cloneOpenMs: number;
  /** Gemini streams one reply over this long (transcript deltas with the audio); 0 sends it in one burst. */
  generateMs: number;
  /** Barge-in: the callee starts its next line this long after the AI's audio started, instead of after it finished. */
  bargeInMs?: number;
  /** Gemini's detection of the callee's speech start while it is talking (→ `interrupted`). */
  bargeVadMs: number;
  /** What the AI says, one line per turn (the last one repeats). */
  aiLines: string[];
}
export const FAST_PROFILE: CallSimProfile = {
  answer:'answer', ringMs:60, declineMs:200, flickerMs:180, introMs:300, connectMs:120, probeMs:40, firstReplyMs:80, replyMs:90, vadMs:60,
  aiUtteranceMs:250, peerDelayMs:80, peerSpeechMs:150,
  script:['네, 토요일 저녁 7시에 두 분 자리 있습니다.','네, 창가 자리도 가능합니다.'],
  hangUpAtEnd:false, hangUpMs:120, key:'ok', helper:'ok', synthMs:150, noticeMs:{...PHONE_NOTICE_WINDOWS_MS},
  statusMs:0, routeMs:0, showMs:0, voiceLookupMs:0, audioReadyMs:20, audioStopMs:10, cloneOpenMs:0, generateMs:0, bargeVadMs:60,
  aiLines:['안녕하세요, 토요일 저녁 7시에 두 명 예약이 가능한지 여쭤봐도 될까요?', '감사합니다. 혹시 창가 자리도 가능할까요?', '확인 감사합니다. 좋은 하루 보내세요.'],
};

export interface SimEvent {t: number; kind: string; detail?: string}

/** A WebSocket stand-in that answers the Gemini Live setup the way the service does for a good or a rejected key. */
function fakeGeminiSocket(profile: CallSimProfile, url: string): WebSocket {
  const key = decodeURIComponent(new URL(url).searchParams.get('key') ?? '');
  const socket = {
    readyState: 0, binaryType: 'arraybuffer',
    onopen: null as null | (() => void), onmessage: null as null | ((event: {data: string}) => void),
    onerror: null as null | (() => void), onclose: null as null | ((event: {code: number; reason: string}) => void),
    send() {
      setTimeout(() => {
        if (key === SIM_GOOD_KEY) socket.onmessage?.({data:JSON.stringify({setupComplete:{}})});
        // What Gemini Live sends for a rejected key: a close frame, code 1007, with the reason text.
        else socket.onclose?.({code:1007,reason:'API key not valid. Please pass a valid API key.'});
      }, profile.probeMs);
    },
    close() { socket.readyState = 3; },
  };
  setTimeout(() => { socket.readyState = 1; socket.onopen?.(); }, 1);
  return socket as unknown as WebSocket;
}

export function createCallSim(overrides: Partial<CallSimProfile> = {}, host: Partial<ConstructorParameters<typeof DelegatedPhonePilotHost>[0]> = {}) {
  const profile: CallSimProfile = {...FAST_PROFILE, ...overrides};
  const origin = performance.now();
  const timeline: SimEvent[] = [];
  const now = () => Math.round(performance.now() - origin);
  const mark = (kind: string, detail?: string) => { timeline.push({t:now(),kind,...(detail === undefined ? {} : {detail})}); };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms);
    timers.add(timer);
    return timer;
  };

  // ── The phone line, as the Swift helper reports it ──
  let lineActive = false, dialed = 0, shows = 0;
  let failAudio: PhoneAudioFailure | undefined;
  let audioOpen = false;
  /** The far end of the audio loop: what the callee is saying right now (Gemini "hears" it via the captured PCM). */
  let air = '';
  let capture: ((pcm: Uint8Array) => void) | undefined;
  let aiPlayEnd = 0, aiTurns = 0, scriptIndex = 0, calleeTimer: ReturnType<typeof setTimeout> | undefined;
  const hangUp = () => {
    if (!lineActive) return;
    lineActive = false;
    mark('callee-hang-up');
    // A hang-up makes the call's audio process disappear; the helper's route watchdog reports it with its stage.
    if (audioOpen) failAudio?.('전화 앱의 통화 오디오가 사라졌습니다.', 'phone-audio');
  };
  /** The callee hears the AI: when its audio has finished playing, it answers with the next line (or hangs up). */
  const calleeListens = (utteranceStart = false) => {
    // Barge-in: the callee talks over the AI once, `bargeInMs` after an utterance started.
    if (profile.bargeInMs !== undefined && !utteranceStart) return;
    if (calleeTimer) clearTimeout(calleeTimer);
    const wait = profile.bargeInMs !== undefined ? profile.bargeInMs : Math.max(0, aiPlayEnd - performance.now()) + profile.peerDelayMs;
    calleeTimer = later(wait, () => {
      if (!lineActive || !capture) return;
      const line = profile.script[scriptIndex++];
      if (line === undefined) { if (profile.hangUpAtEnd) later(Math.max(0, profile.hangUpMs - profile.peerDelayMs), hangUp); return; }
      air = line;
      mark('callee-speech-start', line);
      if (performance.now() < aiPlayEnd) mark('callee-barge-in');
      const chunkMs = 50, chunks = Math.max(1, Math.round(profile.peerSpeechMs / chunkMs));
      for (let i = 0; i < chunks; i++) later(i * chunkMs, () => {
        if (!lineActive) return;
        // Silence-shaped PCM is enough: the scripted model reads `air`, the relay only checks the frame shape.
        capture?.(new Uint8Array(chunkMs * PEER_BYTES_PER_MS));
        if (i === chunks - 1) mark('callee-speech-end');
      });
    });
  };
  /** The virtual microphone: queued AI audio plays back to back; a gap starts a new utterance. */
  const play = (pcm: Uint8Array, detail?: string) => {
    const t = performance.now(), start = t >= aiPlayEnd;
    if (!timeline.some(e => e.kind === 'first-ai-audio')) mark('first-ai-audio', detail);
    if (start) mark('ai-audio-start', detail);
    aiPlayEnd = Math.max(t, aiPlayEnd) + pcm.byteLength / AI_BYTES_PER_MS;
    calleeListens(start);
  };
  const helperCost = (ms: number) => ms > 0 ? new Promise<void>(resolve => later(ms, resolve)) : Promise.resolve();
  const audio = (signal: AbortSignal, failed: PhoneAudioFailure, voice?: string): NativePhoneAudio => {
    mark('audio-helper-start', voice);
    failAudio = failed;
    audioOpen = true;
    let resolveStopped!: (value: boolean) => void;
    const stopped = new Promise<boolean>(resolve => { resolveStopped = resolve; });
    const fake = {
      ready: new Promise<void>(resolve => later(profile.audioReadyMs, () => { mark('audio-ready'); resolve(); })),
      stopped,
      verified: () => audioOpen && lineActive,
      async announce(text: string, abort: AbortSignal) {
        mark('intro-start', text);
        await new Promise<void>(resolve => later(profile.introMs, resolve));
        if (abort.aborted || !audioOpen || !lineActive) { mark('intro-aborted'); return false; }
        mark('intro-played');
        return true;
      },
      capture(callback: (pcm: Uint8Array) => void) { mark('capture-start'); capture = callback; return () => { capture = undefined; }; },
      inject(pcm: Uint8Array) { play(pcm); },
      injectUtterance(pcm: Uint8Array) { play(pcm, 'personal'); },
      clearOutput() { mark('ai-output-cleared'); aiPlayEnd = performance.now(); },
      stop() {
        if (!audioOpen) return;
        audioOpen = false; capture = undefined;
        mark('audio-helper-stop');
        later(profile.audioStopMs, () => { mark('audio-helper-exited'); resolveStopped(true); });
      },
    };
    signal.addEventListener('abort', () => fake.stop(), {once:true});
    return fake as unknown as NativePhoneAudio;
  };
  const native: PhoneNative = {
    async status() {
      await helperCost(profile.statusMs);
      if (profile.helper === 'unresponsive') throw new NativeHelperExit(null, true, {});
      return {usb:true,phone:true,loopback:true,active:lineActive,loopbackOther:[],defaultUsesLoopback:false};
    },
    async routeIssue() { await helperCost(profile.routeMs); return lineActive ? undefined : '전화 앱에 진행 중인 통화가 없습니다.'; },
    async dial(_number, signal) {
      signal.throwIfAborted();
      dialed++;
      mark('dial');
      later(profile.ringMs, () => {
        lineActive = true;
        mark('line-active');
        if (profile.answer === 'decline') later(profile.declineMs, () => { lineActive = false; mark('callee-declined'); });
        else if (profile.answer === 'flicker') later(profile.declineMs, () => {
          lineActive = false; mark('line-flicker');
          later(profile.flickerMs, () => { lineActive = true; mark('callee-answered'); });
        });
        else if (profile.answer === 'answer') mark('callee-answered');
      });
    },
    async show() { await helperCost(profile.showMs); shows++; mark('phone-app-shown'); },
    audio,
  } as PhoneNative;

  // ── Gemini Live, as a scripted model ──
  let sockets = 0, steers: string[] = [];
  const connect = async (input: VoiceProviderInput): Promise<GeminiVoiceConnection> => {
    sockets++;
    mark('gemini-connect-start');
    await new Promise<void>((resolve, reject) => {
      const timer = later(profile.connectMs, resolve);
      input.signal.addEventListener('abort', () => { clearTimeout(timer); reject(Error('cancelled')); }, {once:true});
    });
    mark('gemini-ready');
    const queue: VoiceMediaEvent[] = [];
    let wake: (() => void) | undefined, closed = false, lastAudio = 0, vad: ReturnType<typeof setTimeout> | undefined;
    /** Bumped by an interruption: the rest of a streamed reply is dropped, as Gemini drops it. */
    let replyGeneration = 0, speaking = false, barge: ReturnType<typeof setTimeout> | undefined;
    /**
     * The callee's words Gemini has heard but not finalized. As in connectGeminiLive, the input transcript turns final
     * only at turnComplete — after the model's reply — so the screen sees [peer(final:false), ai(final:false)] while the
     * AI answers. An interrupted reply never completes; the words wait for the next turnComplete (and accumulate).
     */
    let pendingInput = '';
    const completeTurn = (text: string): VoiceMediaEvent[] => {
      const out: VoiceMediaEvent[] = [];
      if (pendingInput) { out.push({kind:'input-transcript',text:pendingInput,final:true}); pendingInput = ''; }
      out.push({kind:'output-transcript',text,final:true});
      return out;
    };
    const push = (...events: VoiceMediaEvent[]) => { if (closed) return; queue.push(...events); wake?.(); wake = undefined; };
    const reply = (text: string, delay: number) => later(delay, () => {
      if (closed) return;
      aiTurns++;
      mark('ai-reply', text);
      const generation = ++replyGeneration;
      speaking = true;
      const bytes = profile.aiUtteranceMs * AI_BYTES_PER_MS;
      const audio = (from: number, to: number) => {
        const out: VoiceMediaEvent[] = [];
        for (let offset = from; offset < to; offset += 2_400) out.push({kind:'audio',data:Buffer.alloc(Math.min(2_400, to - offset)).toString('base64')});
        return out;
      };
      if (profile.generateMs <= 0) {
        push({kind:'output-transcript',text:text.slice(0, 6),final:false}, ...audio(0, bytes), ...completeTurn(text));
        later(profile.aiUtteranceMs, () => { if (generation === replyGeneration) speaking = false; });
        return;
      }
      // Streamed: each sentence's transcript delta arrives with its share of the audio, spread over generateMs.
      const sentences = text.match(/[^.?!]+[.?!]?\s*/g) ?? [text];
      let said = '', offset = 0;
      sentences.forEach((sentence, index) => {
        said += sentence;
        const upto = Math.round(bytes * said.length / text.length) & ~1;
        const partial = said.trim(), from = offset;
        offset = upto;
        later(Math.round(profile.generateMs * index / sentences.length), () => {
          if (closed || generation !== replyGeneration) return;
          push({kind:'output-transcript',text:partial,final:false}, ...audio(from, upto));
          if (index === sentences.length - 1) {
            push(...completeTurn(text));
            later(profile.aiUtteranceMs, () => { if (generation === replyGeneration) speaking = false; });
          }
        });
      });
    });
    const aiLines = profile.aiLines;
    return {
      sdp:'', send() {}, endAudio() {},
      appendAudio() {
        if (closed) return;
        lastAudio = performance.now();
        // The callee talks while the AI is still speaking: Gemini stops its turn and says so.
        if ((speaking || lastAudio < aiPlayEnd) && !barge) barge = later(profile.bargeVadMs, () => {
          if (closed) return;
          replyGeneration++; speaking = false;
          mark('model-interrupted');
          push({kind:'interrupted'});
        });
        if (vad) clearTimeout(vad);
        vad = later(profile.vadMs, () => {
          if (closed || performance.now() - lastAudio < profile.vadMs - 1 || !air) return;
          const heard = air; air = '';
          mark('peer-turn-end', heard);
          barge = undefined;
          pendingInput = pendingInput ? pendingInput + ' ' + heard : heard;
          push({kind:'input-transcript',text:pendingInput,final:false});
          reply(aiLines[Math.min(aiTurns, aiLines.length - 1)]!, profile.replyMs);
        });
      },
      sendRealtimeText(text: string) {
        if (text.startsWith('Begin')) { mark('begin-sent'); reply(aiLines[0]!, profile.firstReplyMs); return; }
        steers.push(text);
        mark('steer-received', text);
      },
      async readMedia() {
        if (!queue.length && !closed) await new Promise<void>(resolve => { wake = resolve; later(180, resolve); });
        return queue.splice(0, 8);
      },
      async close() { if (closed) return; closed = true; mark('gemini-closed'); wake?.(); },
    } as GeminiVoiceConnection;
  };

  // ── Gemini voice settings, the real host with a temp directory and a scripted socket ──
  const dir = mkdtempSync(join(tmpdir(), 'delegated-phone-sim-'));
  const wrapping = Buffer.alloc(32, 9);
  const settings = createGeminiVoiceSettingsHost({appDataDir:dir, supported:true,
    keyProvider:{read:async () => Buffer.from(wrapping), create:async () => Buffer.from(wrapping)},
    probe:(key, model, signal) => { mark('gemini-probe'); return probeGeminiLive(key, model, url => fakeGeminiSocket(profile, url), 8_000, signal); }});
  const keyReady = profile.key === 'missing' ? Promise.resolve() :
    settings.perform({operation:'save', apiKey:profile.key === 'ok' ? SIM_GOOD_KEY : 'AIza_sim_rejected_key_000000000000', model:'gemini-sim-live'}).then(() => {});

  let cloneOpened = 0;
  const pilot = new DelegatedPhonePilotHost({
    native,
    gemini:settings,
    voiceBusy:() => false,
    koreanVoice:async () => { await helperCost(profile.voiceLookupMs); return 'Yuna'; },
    clone:{
      hasVoice:() => true,
      async open() {
        await helperCost(profile.cloneOpenMs);
        cloneOpened++;
        return async (text: string, signal: AbortSignal) => {
          await new Promise<void>(resolve => later(profile.synthMs, resolve));
          signal.throwIfAborted();
          mark('personal-synthesized', text);
          return new Uint8Array(profile.aiUtteranceMs * AI_BYTES_PER_MS);
        };
      },
      async perform() { return {}; },
    },
    relay:options => startDelegatedPhoneGemini({...options, connect, noticeMs:profile.noticeMs,
      notice:text => { mark('notice', text ?? ''); options.notice?.(text); }}),
    ...host,
  });
  return {
    pilot, profile, timeline, mark, keyReady,
    /** Milliseconds on the timeline's clock, for stamping what a screen showed. */
    now,
    counts:() => ({dialed, shows, sockets, steers:steers.length, cloneOpened}),
    hangUp,
    /** First timestamp of an event kind (undefined when it never happened). */
    at:(kind: string) => timeline.find(e => e.kind === kind)?.t,
    dispose() { for (const timer of timers) clearTimeout(timer); timers.clear(); rmSync(dir, {recursive:true, force:true}); },
  };
}
export type CallSim = ReturnType<typeof createCallSim>;
