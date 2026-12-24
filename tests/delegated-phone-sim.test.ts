/**
 * Whole-flow simulation of 대신 전화 (USB path) with a fake helper, a fake audio loop and a scripted Gemini Live.
 * Real code under test: DelegatedPhonePilotHost, DelegatedPhone, startDelegatedPhoneGemini, the Gemini voice
 * settings host and its Live probe. Timing assertions bound what the app adds on top of the simulated latencies.
 */
import {afterEach,expect,test} from 'bun:test';
import {PHONE_NOT_VISIBLE_BEFORE_CONSENT,PHONE_NO_ANSWER} from '../src/delegatedPhone';
import {PHONE_NOTICE_PEER_SILENT} from '../src/delegatedPhoneGemini';
import {PHONE_PILOT_INTRO,type PhonePilotStatus} from '../src/delegatedPhonePilotProtocol';
import {phoneLiveLine,phoneTranscriptCaptions} from '../src/delegatedPhoneLive';
import {createCallSim,type CallSim} from './fixtures/delegated-phone-sim';
import {simScreen} from './fixtures/delegated-phone-sim-screen';

/** Scheduling slack per measured step (timers, promise hops, the 25 ms screen poll). */
const SLACK = 90;
const open: Array<{sim: CallSim; screen?: ReturnType<typeof simScreen>}> = [];
afterEach(() => { for (const item of open.splice(0)) { item.screen?.stop(); item.sim.dispose(); } });
async function setup(profile: Parameters<typeof createCallSim>[0] = {}, host: Parameters<typeof createCallSim>[1] = {}) {
  const sim = createCallSim(profile, {endedProbeMs:120, endedPollMs:150, connectionPollMs:100, ...host});
  await sim.keyReady;
  const screen = simScreen(sim);
  open.push({sim, screen});
  return {sim, screen};
}
const kinds = (sim: CallSim) => sim.timeline.map(e => e.kind);

test('full pilot: dial → intro disclosure → Gemini → steer → takeover → hang-up, in order and on time', async () => {
  const {sim, screen} = await setup();
  const begun = await screen.start();
  expect(begun.notice).toBe('발신 전 준비 확인 중 · Gemini Live 연결 검사…');
  await screen.until(s => s.needsRoute, 8_000, 'needsRoute');
  // The operator confirms only after the callee answered and agreed.
  await screen.event('callee-answered');
  const connectClick = sim.timeline.at(-1)!.t;
  await screen.perform('connected');
  const ai = await screen.until(s => s.phase === 'ai', 8_000, 'ai');
  expect(ai.notice).toBe('아젠투지가 대신 통화 중입니다.');
  expect(ai.captions[0]).toEqual({speaker:'ai',text:PHONE_PILOT_INTRO,final:true});
  // Disclosure first: the probe ran before the dial, the socket opened during the intro, nothing reached Gemini before it.
  const order = kinds(sim);
  expect(order.indexOf('gemini-probe')).toBeLessThan(order.indexOf('dial'));
  expect(sim.at('gemini-connect-start')!).toBeLessThan(sim.at('intro-played')!);
  expect(sim.at('capture-start')!).toBeGreaterThanOrEqual(sim.at('intro-played')!);
  expect(sim.at('begin-sent')!).toBeGreaterThanOrEqual(sim.at('intro-played')!);
  // Intro → AI handoff: the phase flips as soon as the intro receipt and the Live socket are both in.
  expect(sim.at('phase:ai')! - sim.at('intro-played')!).toBeLessThan(SLACK);
  // Dead air after the disclosure = the model's first-reply latency (the socket was already open).
  await screen.event('first-ai-audio');
  const deadAir = sim.at('first-ai-audio')! - sim.at('intro-played')!;
  expect(deadAir).toBeLessThan(sim.profile.firstReplyMs + SLACK);
  expect(sim.at('intro-start')! - connectClick).toBeLessThan(sim.profile.connectMs + SLACK);

  // The callee answers; Gemini replies; captions show both sides.
  await screen.until(s => s.captions.some(c => c.speaker === 'peer' && c.final), 8_000, 'peer caption');
  await screen.until(s => s.captions.filter(c => c.speaker === 'ai' && c.final).length >= 3, 8_000, 'second AI turn');
  const turn = sim.timeline.find(e => e.kind === 'peer-turn-end')!.t;
  const reply = sim.timeline.find(e => e.kind === 'ai-reply' && e.t >= turn)!.t;
  expect(reply - turn).toBeLessThan(sim.profile.replyMs + SLACK);

  const steered = await screen.perform('steer', {text:'창가 자리도 물어봐'});
  expect(steered.steering).toBe('창가 자리도 물어봐');
  expect(sim.counts().steers).toBe(1);

  const takeoverClick = performance.now();
  await screen.perform('takeover');
  await screen.until(s => s.handoffReady, 8_000, 'handoffReady');
  expect(sim.counts().shows).toBe(1);
  expect(sim.timeline.some(e => e.kind === 'audio-helper-stop')).toBe(true);
  expect(sim.at('gemini-closed')).toBeDefined();
  const takeoverMs = performance.now() - takeoverClick;
  expect(takeoverMs).toBeLessThan(500);
  await screen.perform('human');
  await screen.until(s => s.phase === 'human');
  // The person holds the call; then the callee hangs up. Losing sight of the call is not claimed as a hang-up.
  sim.hangUp();
  const lost = await screen.until(s => s.phase === 'unknown', 8_000, 'not visible');
  expect(lost.notice).toContain('전화 앱에서 통화가 보이지 않습니다');
  expect(sim.counts().dialed).toBe(1);
});

test('real Gemini order: the callee line stays on screen while the AI answers, and turns final at turnComplete', async () => {
  // Streamed reply (two sentences over 600 ms): the callee's transcript finalizes only with the reply, as in connectGeminiLive.
  // The callee waits out the gap between streamed sentences, so nothing is interrupted (an interrupted reply never
  // completes and its callee words wait — and accumulate — for the next turnComplete, as Gemini does).
  const {sim, screen} = await setup({generateMs:600, replyMs:60, peerDelayMs:500, script:['네, 토요일 저녁 7시에 두 분 자리 있습니다.']});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  await screen.perform('connected');
  const peerLine = sim.profile.script[0]!;
  const answering = await screen.until(s => {
    const peer = s.captions.findIndex(c => c.speaker === 'peer' && c.text === peerLine);
    return peer >= 0 && !s.captions[peer]!.final && s.captions.slice(peer + 1).some(c => c.speaker === 'ai' && !c.final);
  }, 8_000, 'AI answering before the callee line is final');
  const live = phoneLiveLine(answering.phase, answering.captions);
  expect(live?.who).toBe('ai');
  // The strip shows the AI; the callee's in-progress words stay in the transcript instead of vanishing.
  expect(phoneTranscriptCaptions(answering.captions, live).some(c => c.speaker === 'peer' && c.text === peerLine && !c.final)).toBe(true);
  const done = await screen.until(s => s.captions.some(c => c.speaker === 'peer' && c.text === peerLine && c.final), 8_000, 'peer final');
  // In place: one callee line, now final, before the AI's reply.
  expect(done.captions.filter(c => c.speaker === 'peer' && c.text === peerLine)).toHaveLength(1);
  expect(sim.at('peer-turn-end')!).toBeLessThan(sim.timeline.find(e => e.kind === 'ai-reply' && e.t >= sim.at('peer-turn-end')!)!.t);
}, 30_000);

test('callee hangs up during the AI phase: ended with the named reason, no handover, Phone app not raised', async () => {
  const {sim, screen} = await setup({script:['네, 자리 있습니다.'], hangUpAtEnd:true});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  await screen.perform('connected');
  const ended = await screen.until(s => s.phase === 'ended', 8_000, 'ended');
  expect(ended.notice).toBe('상대방이 통화를 종료했습니다.');
  expect(ended.outcome).toBe('상대방 마지막 확인 발언: 네, 자리 있습니다.');
  expect(kinds(sim)).not.toContain('phase:taking-over');
  expect(kinds(sim)).not.toContain('flag:handoffReady');
  expect(sim.counts().shows).toBe(0);
  // Detection = two status reads, `endedProbeMs` apart.
  expect(sim.at('phase:ended')! - sim.at('callee-hang-up')!).toBeLessThan(120 + SLACK * 2);
});

test('declined before consent: once the line showed the call and then three times showed none, the attempt is `unknown`, not a definitive end', async () => {
  const {sim, screen} = await setup({answer:'decline'});
  await screen.start();
  await screen.until(s => s.needsRoute);
  const lost = await screen.until(s => s.phase === 'unknown', 8_000, 'unknown');
  expect(lost.notice).toBe(PHONE_NOT_VISIBLE_BEFORE_CONSENT);
  expect(lost.outcome).toBe('확정된 상대방 발언이 없습니다.');
  expect(kinds(sim)).not.toContain('phase:failed');
  expect(kinds(sim)).not.toContain('intro-start');
  expect(sim.counts().sockets).toBe(0);
  // Three to four polls after the line went quiet.
  const detect = sim.at('phase:unknown')! - sim.at('callee-declined')!;
  expect(detect).toBeGreaterThanOrEqual(200);
  expect(detect).toBeLessThan(4 * 100 + SLACK * 2);
  // Not seeing the call is not proof it ended: the next dial waits until the person confirms the end in the Phone app.
  await expect(sim.pilot.perform({action:'start',id:crypto.randomUUID(),voice:'default',name:'다른 상대',number:'020000001',purpose:'확인'}))
    .rejects.toThrow('이전 통화가 끝났는지 전화 앱에서 확인하세요.');
  await screen.perform('ended');
  const status = await sim.pilot.perform({action:'status'}) as PhonePilotStatus;
  expect(status.busy).toBe(false);
  expect(status.current).toBeUndefined();
  expect(sim.counts().dialed).toBe(1);
});

test('a line that drops the call for two reads while it is answered (route switch) keeps waiting for the operator', async () => {
  const {sim, screen} = await setup({answer:'flicker', flickerMs:180});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  // seen → miss → miss → active: still waiting, nothing concluded.
  await Bun.sleep(400);
  expect(screen.state()?.phase).toBe('awaiting-connection');
  expect(kinds(sim)).toContain('line-flicker');
  await screen.perform('connected');
  await screen.until(s => s.phase === 'ai', 8_000, 'ai');
  expect(sim.counts().dialed).toBe(1);
});

test('a line that never shows the call is not declared declined; the operator reports no answer', async () => {
  const {sim, screen} = await setup({answer:'no-answer', ringMs:60_000});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await Bun.sleep(400);
  expect(screen.state()?.phase).toBe('awaiting-connection');
  await screen.perform('no-answer');
  await screen.until(s => s.endingOnPhone, 8_000, 'endingOnPhone');
  await screen.perform('ended');
  const failed = await screen.until(s => s.phase === 'failed');
  expect(failed.notice).toBe(PHONE_NO_ANSWER);
  expect(sim.counts().dialed).toBe(1);
});

test('ringing without an answer stays waiting (no false decline) until the operator says so', async () => {
  const {screen} = await setup({answer:'no-answer'});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await Bun.sleep(600);
  expect(screen.state()?.phase).toBe('awaiting-connection');
  await screen.perform('no-answer');
  await screen.until(s => s.endingOnPhone);
  await screen.perform('ended');
  expect((await screen.until(s => s.phase === 'failed')).notice).toBe(PHONE_NO_ANSWER);
});

test('an invalid Gemini key is caught by the pre-dial probe: nothing is dialed and the reason is named', async () => {
  const {sim, screen} = await setup({key:'invalid'});
  await screen.start();
  const failed = await screen.until(s => s.phase === 'failed');
  expect(failed.notice).toBe('Gemini Live 연결 검사에 실패해 발신하지 않았습니다. Gemini API 키가 유효하지 않거나 접근 권한이 없습니다. API 키를 확인해 다시 등록하세요. (WebSocket 1007)');
  expect(failed.outcome).toBeUndefined();
  expect(sim.counts().dialed).toBe(0);
  expect(sim.counts().sockets).toBe(0);
});

test('a missing Gemini key: the readiness says so, and a forced start is refused before dialing', async () => {
  const {sim, screen} = await setup({key:'missing'});
  const status = await sim.pilot.perform({action:'status'}) as PhonePilotStatus;
  expect(status.gemini).toBe(false);
  await screen.start();
  const failed = await screen.until(s => s.phase === 'failed');
  expect(failed.notice).toBe('Gemini Live 연결 검사에 실패해 발신하지 않았습니다. 먼저 Gemini API 키를 저장하세요.');
  expect(sim.counts().dialed).toBe(0);
});

test('a slow Live connect is hidden behind the intro; only the excess becomes dead air', async () => {
  const {sim, screen} = await setup({connectMs:700, introMs:300});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  await screen.perform('connected');
  await screen.until(s => s.phase === 'ai');
  await screen.event('first-ai-audio');
  const deadAir = sim.at('first-ai-audio')! - sim.at('intro-played')!;
  const excess = sim.profile.connectMs - sim.profile.introMs;
  expect(deadAir).toBeGreaterThanOrEqual(excess);
  expect(deadAir).toBeLessThan(excess + sim.profile.firstReplyMs + SLACK);
});

test('이번 통화 음성 = 내 합성 음성: Gemini audio is never injected, the synthesized sentence is', async () => {
  const {sim, screen} = await setup({synthMs:200});
  await screen.start('personal');
  await screen.until(s => s.needsRoute);
  expect(sim.counts().cloneOpened).toBe(1);
  await screen.event('callee-answered');
  await screen.perform('connected');
  await screen.until(s => s.phase === 'ai');
  await screen.event('first-ai-audio');
  expect(sim.timeline.find(e => e.kind === 'first-ai-audio')?.detail).toBe('personal');
  // Personal voice synthesizes each completed sentence as it streams; its extra dead air is one synthesis.
  const deadAir = sim.at('first-ai-audio')! - sim.at('intro-played')!;
  expect(deadAir).toBeGreaterThanOrEqual(sim.profile.synthMs);
  expect(deadAir).toBeLessThan(sim.profile.firstReplyMs + sim.profile.synthMs + SLACK);
  await screen.until(s => s.captions.some(c => c.speaker === 'peer' && c.final));
});

test('a long AI sentence does not trigger the peer-silence hint while it is still playing', async () => {
  // 1.5 s of AI audio arrives in one burst; the callee answers 300 ms after it finished playing; the window is 600 ms.
  const {sim, screen} = await setup({aiUtteranceMs:1_500, peerDelayMs:300, noticeMs:{peer:600, ai:5_000}, script:['네, 있습니다.']});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  await screen.perform('connected');
  await screen.until(s => s.captions.some(c => c.speaker === 'peer' && c.final), 8_000, 'peer caption');
  expect(sim.timeline.filter(e => e.kind === 'notice' && e.detail === PHONE_NOTICE_PEER_SILENT)).toEqual([]);
  // Once the script is used up the callee goes quiet: the notice then comes one window after playback ended.
  await screen.until(s => s.notice === PHONE_NOTICE_PEER_SILENT, 8_000, 'peer silent notice');
  const lastReply = sim.timeline.filter(e => e.kind === 'ai-reply').at(-1)!.t;
  const notice = sim.timeline.find(e => e.kind === 'notice' && e.detail === PHONE_NOTICE_PEER_SILENT)!.t;
  expect(notice - lastReply).toBeGreaterThanOrEqual(1_500 + 600 - 20);
  expect(screen.state()?.phase).toBe('ai');
});

test('a frozen screen during the AI phase hands the call over with a named reason', async () => {
  const {sim, screen} = await setup({}, {watchdogMs:400});
  await screen.start();
  await screen.until(s => s.needsRoute);
  await screen.event('callee-answered');
  await screen.perform('connected');
  await screen.until(s => s.phase === 'ai');
  screen.pause();
  await screen.event('phone-app-shown', 4_000);
  screen.perform('state').catch(() => {});
  const handed = await screen.until(s => s.handoffReady, 4_000, 'handoffReady');
  expect(handed.notice).toContain('아젠투지 화면 응답이 끊겨 AI를 멈췄습니다.');
  expect(sim.at('audio-helper-stop')).toBeDefined();
});

test('an unresponsive helper is reported as such, not as an old macOS', async () => {
  const {sim} = await setup({helper:'unresponsive'});
  const status = await sim.pilot.perform({action:'status'}) as PhonePilotStatus;
  expect(status.helper).toBe('unresponsive');
  expect(status.supported).toBe(false);
});
