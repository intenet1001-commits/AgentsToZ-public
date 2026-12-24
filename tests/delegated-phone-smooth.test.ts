/**
 * 대신 전화 smoothness bench: the latencies a callee (and the operator) feels, measured on the whole-flow simulation
 * with realistic helper costs and the dock's real poll schedule (`phonePilotPollMs`). Not a live-call measurement —
 * the provider and helper delays are fixture values; what is measured is what the app adds on top of them.
 *
 * `SMOOTH_BENCH_PRINT=1 bun test tests/delegated-phone-smooth.test.ts` prints the table recorded in docs/claude/voice-dock.md.
 */
import {afterAll,afterEach,expect,test} from 'bun:test';
import {PHONE_PILOT_INTRO,phonePilotPollMs,type PhonePilotState} from '../src/delegatedPhonePilotProtocol';
import {createCallSim,type CallSim,type CallSimProfile} from './fixtures/delegated-phone-sim';
import {simScreen} from './fixtures/delegated-phone-sim-screen';

/** Realistic edge costs: helper spawns, a Google token fetch, a streamed two-sentence reply, a 1.2 s disclosure. */
export const REALISTIC: Partial<CallSimProfile> = {
  statusMs:180, routeMs:180, showMs:200, voiceLookupMs:0, audioReadyMs:250, audioStopMs:80, cloneOpenMs:900,
  probeMs:600, introMs:1_200, connectMs:400, firstReplyMs:500, replyMs:600, vadMs:300, aiUtteranceMs:1_200, generateMs:600,
  synthMs:700, bargeVadMs:150, peerDelayMs:300, peerSpeechMs:600,
  aiLines:['안녕하세요. 토요일 저녁 7시에 두 명 예약이 가능한지 여쭤봐도 될까요?', '감사합니다. 혹시 창가 자리도 가능할까요?', '확인 감사합니다. 좋은 하루 보내세요.'],
  script:['네, 토요일 저녁 7시에 두 분 자리 있습니다.', '네, 창가 자리도 가능합니다.'],
};
/** Scheduling slack per measured step. Sibling builds load this Mac; the budgets still separate before from after. */
const SLACK = 200;
const open: Array<{sim: CallSim; screen: ReturnType<typeof simScreen>}> = [];
afterEach(() => { for (const item of open.splice(0)) { item.screen.stop(); item.sim.dispose(); } });
async function setup(profile: Partial<CallSimProfile> = {}) {
  // Production host intervals (hang-up probe 500 ms, held-call poll 2 s, connection poll 1 s).
  const sim = createCallSim({...REALISTIC, ...profile});
  await sim.keyReady;
  const screen = simScreen(sim, phonePilotPollMs);
  open.push({sim, screen});
  return {sim, screen};
}
const after = (sim: CallSim, kind: string, from: number) => sim.timeline.find(e => e.kind === kind && e.t >= from)?.t;
/** Stamp when the screen first showed a state, polling at the dock's own interval. */
async function seen(sim: CallSim, screen: ReturnType<typeof simScreen>, predicate: (s: PhonePilotState) => boolean, label: string) {
  await screen.until(predicate, 12_000, label);
  return sim.now();
}
async function dialAndConnect(sim: CallSim, screen: ReturnType<typeof simScreen>, voice: 'default' | 'personal' = 'default') {
  const click = sim.now();
  await screen.start(voice);
  await screen.event('dial');
  const predial = sim.at('dial')! - click;
  await screen.until(s => s.needsRoute, 12_000, 'needsRoute');
  await screen.event('callee-answered');
  await screen.perform('connected');
  return {predial};
}
const rows: Array<[string, number, string]> = [];
const record = (label: string, ms: number, note = '') => { rows.push([label, Math.round(ms), note]); return ms; };

test('default voice: pre-dial, pickup → first AI words, speech end → reply, caption lag, takeover', async () => {
  const {sim, screen} = await setup();
  const {predial} = await dialAndConnect(sim, screen);
  record('발신 클릭 → 발신(준비 확인 포함)', predial, 'probe 600 · status 180');
  await screen.event('first-ai-audio');
  const firstWords = record('상대가 받음 → 첫 AI 말(소개 뒤)', sim.at('first-ai-audio')! - sim.at('callee-answered')!, 'route 180 · helper 250 · 소개 1,200 · 첫 답 500');
  const deadAir = record('소개 끝 → 첫 AI 말(공백)', sim.at('first-ai-audio')! - sim.at('intro-played')!, '첫 답 500');
  const captionSeen = await seen(sim, screen, s => s.captions.some(c => c.speaker === 'ai' && c.text !== PHONE_PILOT_INTRO), 'AI caption');
  const captionLag = record('첫 AI 말 → 화면 자막', captionSeen - sim.at('first-ai-audio')!, '화면 폴링');
  await screen.event('callee-speech-end');
  const speechEnd = sim.at('callee-speech-end')!;
  await screen.until(() => after(sim, 'ai-audio-start', speechEnd) !== undefined, 12_000, 'reply');
  const reply = record('상대 말 끝 → AI 답 시작', after(sim, 'ai-audio-start', speechEnd)! - speechEnd, 'VAD 300 · 답 600');
  const click = sim.now();
  await screen.perform('takeover');
  const handoff = await seen(sim, screen, s => s.handoffReady, 'handoffReady');
  const takeover = record('「내가 이어받기」 → 「내 목소리 연결 확인」', handoff - click, 'helper 종료 80 · show 200');
  record('「내가 이어받기」 → AI 음성 멈춤', sim.at('audio-helper-stop')! - click);
  // Budgets: app overhead on top of the fixture's provider and helper delays.
  expect(predial).toBeLessThan(600 + SLACK); // was probe + status in sequence (816 ms)
  expect(deadAir).toBeLessThan(500 + SLACK);
  expect(firstWords).toBeLessThan(180 + 250 + 1_200 + 500 + 2 * SLACK);
  expect(reply).toBeLessThan(300 + 600 + SLACK);
  expect(captionLag).toBeLessThan(250 + SLACK);
  expect(takeover).toBeLessThan(80 + 200 + SLACK); // was one 450 ms poll later (668 ms)
}, 30_000);

test('personal voice: synthesis follows the streamed sentences, not the end of the turn', async () => {
  const {sim, screen} = await setup();
  const {predial} = await dialAndConnect(sim, screen, 'personal');
  record('내 합성 음성: 발신 클릭 → 발신', predial, 'probe 600 · 토큰 900');
  await screen.event('first-ai-audio');
  const deadAir = record('내 합성 음성: 소개 끝 → 첫 AI 말', sim.at('first-ai-audio')! - sim.at('intro-played')!, '첫 답 500 · 합성 700');
  await screen.event('callee-speech-end');
  const speechEnd = sim.at('callee-speech-end')!;
  await screen.until(() => after(sim, 'ai-audio-start', speechEnd) !== undefined, 12_000, 'reply');
  const reply = record('내 합성 음성: 상대 말 끝 → AI 답', after(sim, 'ai-audio-start', speechEnd)! - speechEnd, 'VAD 300 · 답 600 · 합성 700');
  expect(sim.timeline.filter(e => e.kind === 'personal-synthesized').length).toBeGreaterThanOrEqual(2);
  expect(predial).toBeLessThan(900 + SLACK); // was probe + token in sequence (1,685 ms)
  // First sentence (half of generateMs) + one synthesis, never the whole turn + synthesis.
  expect(deadAir).toBeLessThan(500 + 700 + SLACK); // was the whole turn + synthesis (1,504 ms)
  expect(reply).toBeLessThan(300 + 600 + 700 + SLACK); // was 1,904 ms
}, 30_000);

test('barge-in: the callee talks over the AI and its audio stops within the model detection time', async () => {
  const {sim, screen} = await setup({bargeInMs:400, script:['잠깐만요, 7시는 어렵습니다.']});
  await dialAndConnect(sim, screen);
  await screen.event('callee-barge-in');
  await screen.event('ai-output-cleared');
  const barge = record('상대가 끼어듦 → AI 음성 멈춤', sim.at('ai-output-cleared')! - sim.at('callee-barge-in')!, 'Gemini 감지 150');
  const peer = await seen(sim, screen, s => s.captions.some(c => c.speaker === 'peer'), 'peer caption');
  // The interrupted AI line is not left on screen as if it were still being said.
  expect(screen.state()!.captions.some(c => c.speaker === 'ai' && !c.final)).toBe(false);
  expect(barge).toBeLessThan(150 + SLACK);
  expect(peer).toBeGreaterThan(0);
}, 30_000);

test('callee hangs up during the AI: the screen says so after the line check, Gemini closes with it (no handover)', async () => {
  const {sim, screen} = await setup({script:['네, 자리 있습니다.'], hangUpAtEnd:true});
  await dialAndConnect(sim, screen);
  const ended = await seen(sim, screen, s => s.phase === 'ended', 'ended');
  const hangUp = sim.at('callee-hang-up')!;
  // The helper's audio is gone at once (nothing reaches a dead line). Gemini stays open until the two-read line check
  // decides between a hang-up and a route fault, so a late final transcript of the callee's last words can still land.
  const closed = record('상대가 끊음 → Gemini 연결 닫힘', sim.at('gemini-closed')! - hangUp, '회선 확인과 같이 닫힘(의도)');
  record('상대가 끊음 → 화면 「상대방이 통화를 종료했습니다.」', ended - hangUp, '상태 2회(500 간격) · status 180');
  expect(sim.counts().shows).toBe(0);
  expect(sim.at('gemini-closed')!).toBeLessThanOrEqual(sim.at('phase:ended')!);
  expect(closed).toBeLessThan(500 + 2 * 180 + SLACK);
  expect(ended - hangUp).toBeLessThan(500 + 2 * 180 + 450 + SLACK);
}, 30_000);

test('operator ends the call: AI stops at the click, the Phone app comes forward to hang up', async () => {
  const {sim, screen} = await setup();
  await dialAndConnect(sim, screen);
  await screen.event('first-ai-audio');
  const click = sim.now();
  await screen.perform('end');
  const prompt = await seen(sim, screen, s => s.endingOnPhone, 'endingOnPhone');
  const closed = record('「통화 종료하기」 → Gemini 연결 닫힘', sim.at('gemini-closed')! - click);
  const shown = record('「통화 종료하기」 → 「전화 앱에서 종료 확인」', prompt - click, 'helper 종료 80 · show 200');
  expect(closed).toBeLessThan(SLACK);
  expect(shown).toBeLessThan(80 + 200 + SLACK); // was one 450 ms poll later (553 ms)
}, 30_000);
test('parallel pre-dial checks keep the old refusal order and cancel the personal voice session on a refusal', async () => {
  // No USB and a failing Live probe at once: the USB refusal is still the one named, and nothing is dialed.
  const sim = createCallSim({...REALISTIC, key:'invalid'});
  await sim.keyReady;
  const opened: AbortSignal[] = [];
  (sim.pilot as unknown as {deps: {native: {status(): Promise<unknown>}; clone: {open(signal: AbortSignal): Promise<unknown>}}}).deps.native.status =
    async () => ({usb:false,phone:true,loopback:true,active:false,loopbackOther:[],defaultUsesLoopback:false});
  const deps = (sim.pilot as unknown as {deps: {clone: {open(signal: AbortSignal): Promise<unknown>}}}).deps;
  deps.clone.open = signal => { opened.push(signal); return new Promise(() => {}); };
  const screen = simScreen(sim, 25);
  open.push({sim, screen});
  await screen.start('personal');
  const failed = await screen.until(s => s.phase === 'failed', 12_000, 'failed');
  expect(failed.notice).toBe('iPhone USB 연결과 BlackHole 2ch를 확인하세요.');
  expect(opened).toHaveLength(1);
  expect(opened[0]!.aborted).toBe(true);
  expect(sim.counts().dialed).toBe(0);
}, 30_000);
test('takeover and end answer with the next prompt when it comes quickly (no extra poll)', async () => {
  const {sim, screen} = await setup();
  await dialAndConnect(sim, screen);
  await screen.event('first-ai-audio');
  const handed = await screen.perform('takeover');
  expect(handed.handoffReady).toBe(true);
  await screen.perform('human');
  const ending = await screen.perform('end');
  expect(ending.endingOnPhone).toBe(true);
}, 30_000);
afterAll(() => {
  if (!process.env.SMOOTH_BENCH_PRINT) return;
  console.log('\n| 항목 | 값 (ms) | 픽스처 지연 |\n|---|---|---|');
  for (const [label, ms, note] of rows) console.log(`| ${label} | ${ms.toLocaleString('en-US')} | ${note} |`);
});
