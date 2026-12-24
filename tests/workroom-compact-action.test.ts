import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {CONTEXT_COMPACT_WAIT_MS} from '../src/contextCommandOutcome';
import {
  advanceWorkroomCompact, beginWorkroomCompact, observeWorkroomCompaction, requestWorkroomCompact, settleWorkroomCompactSend, workroomCompactAvailability,
  workroomCompactBlocking, workroomCompactCommand, workroomCompactPending, workroomCompactStatus, workroomScreenAsks, workroomScreenSaysWorking,
  WORKROOM_COMPACT_IDLE, WORKROOM_COMPACT_REASON, type WorkroomCompactLive, type WorkroomCompactState, type WorkroomContextReading,
} from '../src/workroomCompactAction';

const S = 'session-a';
const T0 = 1_800_000_000_000;
const reading = (percent: number | null, key: string | null, seenAt: number, sessionId = S): WorkroomContextReading => ({sessionId, percent, key, seenAt});
const free = (state: WorkroomCompactState, agent = 'claude') => workroomCompactAvailability({agent, sessionRunning: true, running: false, waiting: false, state});

/** Press, confirm and let the Mac take it: a sent attempt from a 78% reading seen before the press. */
function sent(result: 'written' | 'failed' = 'written'): WorkroomCompactState {
  const asked = requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE));
  const begun = beginWorkroomCompact(asked, S, reading(78, 'a', T0 - 10_000), T0)!;
  return settleWorkroomCompactSend(begun, result, T0 + 500);
}

test('only Claude Code and Codex have a compact command; others hide the control', () => {
  expect(workroomCompactCommand('claude')).toBe('/compact');
  expect(workroomCompactCommand('codex')).toBe('/compact');
  for (const agent of ['hermes', 'agy', 'aider', undefined]) {
    expect(workroomCompactCommand(agent)).toBeNull();
    expect(workroomCompactAvailability({agent, sessionRunning: true, running: false, waiting: false, state: WORKROOM_COMPACT_IDLE}))
      .toEqual({shown: false, enabled: false, reason: '', short: ''});
  }
  expect(workroomCompactAvailability({agent: 'claude', sessionRunning: false, running: false, waiting: false, state: WORKROOM_COMPACT_IDLE}).shown).toBe(false);
});

test('off while the turn runs or a question waits, with the reason in words', () => {
  const base = {agent: 'codex', sessionRunning: true, state: WORKROOM_COMPACT_IDLE};
  const running = workroomCompactAvailability({...base, running: true, waiting: false});
  expect(running).toMatchObject({shown: true, enabled: false, reason: WORKROOM_COMPACT_REASON.running});
  const waiting = workroomCompactAvailability({...base, running: true, waiting: true});
  expect(waiting).toMatchObject({shown: true, enabled: false, reason: WORKROOM_COMPACT_REASON.waiting});
  // A press while it is off asks nothing.
  expect(requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, running)).toBe(WORKROOM_COMPACT_IDLE);
  expect(requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, waiting)).toBe(WORKROOM_COMPACT_IDLE);
});

test('two taps: the first only asks; the second starts the send for that same session only', () => {
  const asked = requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE));
  expect(asked).toEqual({phase: 'confirm', sessionId: S});
  expect(beginWorkroomCompact(WORKROOM_COMPACT_IDLE, S, null, T0)).toBeNull();
  expect(beginWorkroomCompact(asked, 'session-b', null, T0)).toBeNull();
  expect(beginWorkroomCompact(asked, S, reading(78, 'a', T0 - 1), T0)).toEqual({phase: 'sending', sessionId: S, startedAt: T0, beforePercent: 78});
  // Another session's reading is not this session's 「before」.
  expect(beginWorkroomCompact(asked, S, reading(78, 'a', T0 - 1, 'session-b'), T0)).toMatchObject({beforePercent: null});
});

test('a send that was never handed over leaves nothing pending', () => {
  const begun = beginWorkroomCompact(requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE)), S, null, T0)!;
  expect(settleWorkroomCompactSend(begun, 'refused', T0)).toBe(WORKROOM_COMPACT_IDLE);
});

test('sent, then confirmed by a newer, lower reading', () => {
  let state = sent();
  expect(state.phase).toBe('sent');
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'waiting', text: '압축 보냄 · 확인 중'});
  // The same reading seen before the press is not evidence; neither is a newer one that did not drop.
  state = advanceWorkroomCompact(state, {reading: reading(78, 'a', T0 - 10_000), sessionRunning: true, now: T0 + 5_000});
  state = advanceWorkroomCompact(state, {reading: reading(79, 'b', T0 + 6_000), sessionRunning: true, now: T0 + 6_000});
  expect(workroomCompactPending(state)).toBe(true);
  state = advanceWorkroomCompact(state, {reading: reading(21, 'c', T0 + 70_000), sessionRunning: true, now: T0 + 70_000});
  expect(workroomCompactPending(state)).toBe(false);
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'done', text: '압축됨 · 78% → 21% 사용'});
});

test('no evidence within the wait: 「보냄 · 확인 안 됨」, and it is never sent again on its own', () => {
  let state = sent();
  state = advanceWorkroomCompact(state, {reading: reading(78, 'a', T0 - 10_000), sessionRunning: true, now: T0 + CONTEXT_COMPACT_WAIT_MS + 1_000});
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'unconfirmed', text: '보냄 · 확인 안 됨'});
  expect(workroomCompactStatus(state)!.detail).toContain('다시 보내지 않았습니다');
  // Advancing never produces a send: the only phases out of it are sent/unknown (with or without an outcome).
  for (let i = 0; i < 5; i++) {
    state = advanceWorkroomCompact(state, {reading: null, sessionRunning: true, now: T0 + CONTEXT_COMPACT_WAIT_MS * (2 + i)});
    expect(['sent', 'unknown']).toContain(state.phase);
  }
  // Settled: a person may press again (a new, deliberate attempt with its own confirmation).
  expect(free(state).enabled).toBe(true);
  expect(requestWorkroomCompact(state, S, free(state))).toEqual({phase: 'confirm', sessionId: S});
});

test('while an attempt is unsettled the button is off: no second send', () => {
  for (const state of [sent('written'), sent('failed')]) {
    const availability = free(state);
    expect(availability).toMatchObject({shown: true, enabled: false, reason: WORKROOM_COMPACT_REASON.pending});
    expect(requestWorkroomCompact(state, S, availability)).toBe(state);
    expect(requestWorkroomCompact(state, S, {shown: true, enabled: true, reason: '', short: ''})).toBe(state);
    expect(beginWorkroomCompact(state, S, null, T0 + 1)).toBeNull();
  }
  const sending = beginWorkroomCompact(requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE)), S, null, T0)!;
  expect(free(sending).enabled).toBe(false);
  expect(workroomCompactStatus(sending)).toMatchObject({text: '압축 보내는 중…'});
});

test('a failed send may have been written: it is waited on like a sent one and says so', () => {
  let state = sent('failed');
  expect(state.phase).toBe('unknown');
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'waiting', text: '보냈는지 확인 안 됨 · 확인 중'});
  state = advanceWorkroomCompact(state, {reading: reading(30, 'z', T0 + 40_000), sessionRunning: true, now: T0 + 40_000});
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'done'});
});

test('the session ending before any evidence settles it as unconfirmed', () => {
  const state = advanceWorkroomCompact(sent(), {reading: null, sessionRunning: false, now: T0 + 2_000});
  expect(workroomCompactStatus(state)).toMatchObject({tone: 'unconfirmed', text: '보냄 · 확인 안 됨'});
});

test('the phone reads a running turn from the CLI footer, not from an answer that quotes it', () => {
  expect(workroomScreenSaysWorking('⏺ 작업합니다\n\n✽ Osmosing… (13s · ↓ 67 tokens)\n────\n❯\n────\n  ? for shortcuts · esc to interrupt')).toBe(true);
  expect(workroomScreenSaysWorking('• Working (3s • esc to interrupt)\n›')).toBe(true);
  expect(workroomScreenSaysWorking('• 끝났습니다.\n\n› ')).toBe(false);
  const quoted = ['• 「esc to interrupt」는 Codex가 작업 중일 때 보입니다.', ...Array.from({length: 10}, (_, i) => `  설명 ${i}`), '› '].join('\n');
  expect(workroomScreenSaysWorking(quoted)).toBe(false);
});

test('wiring: the panel sends /compact only through its ordinary input path, and the phone strip sits by the composer', () => {
  const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  // Still the ordinary input path; M3 C8 only wakes the progress strip once the Mac answered.
  expect(panel).toContain(`send:(data,settled)=>sendBoundInput(data,undefined,written=>{settled(written);if(remote)setLiveWake(n=>n+1);})`);
  // From 70% (or with an attempt under way) the strip with 「압축」 sits right above the answer card and the composer; under 70%
  // what is left sits in the composer's tools row without 「압축」 (2026-12-07).
  expect(panel).toMatch(/\{phoneCompactShown&&phoneContextStrip\.offer&&<WorkroomCompactControl compact=\{compact\} variant="phone" percent=\{contextPercent\}\/>\}\n\s+\{phoneAnswerShown&&phoneAnswerPrompt&&<WorkroomPhoneAnswerCard/);
  expect(panel).toContain('{phoneCompactShown&&!phoneContextStrip.offer&&<WorkroomCompactControl compact={compact} variant="phone" percent={contextPercent} offer={false}/>}');
  expect(panel).toContain("const phoneContextStrip=workroomPhoneContextStrip({fullscreen,running:!!activeSession&&activeSession.state==='running',percent:contextPercent,phase:compact.state.phase});");
  expect(panel.match(/<WorkroomCompactControl /g)?.length).toBe(3);
  const control = readFileSync(new URL('../src/WorkroomCompactControl.tsx', import.meta.url), 'utf8');
  // The only send is the confirm handler's.
  expect(control.match(/sendRef\.current\(/g)?.length).toBe(1);
});

// M3 C8 (2026-12-05): the transcript's compaction mark, read by the progress strip from a v5 Mac.
const LEAD = 600_000; // the Mac's clock ten minutes ahead of the phone's
const mark = (at: number, beforeTokens: number | null = 152_000, afterTokens: number | null = 18_000) => ({at, trigger: 'manual' as const, beforeTokens, afterTokens});
const liveOf = (m: ReturnType<typeof mark> | null, offset: number | null = LEAD, sessionId = S): WorkroomCompactLive => ({sessionId, mark: m, offset});
function sentWith(c0: WorkroomCompactLive | null, result: 'written' | 'failed' = 'written'): WorkroomCompactState {
  const asked = requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE));
  return settleWorkroomCompactSend(beginWorkroomCompact(asked, S, reading(78, 'a', T0 - 10_000), T0, c0)!, result, T0 + 500);
}

test('C8: a new transcript mark settles it at once: 「압축됨 · 152k → 18k 토큰」', () => {
  const state = sentWith(liveOf(null));
  const done = observeWorkroomCompaction(state, liveOf(mark(T0 + LEAD + 2_000)), T0 + 3_000);
  expect(workroomCompactPending(done)).toBe(false);
  expect(workroomCompactStatus(done)).toMatchObject({tone: 'done', text: '압축됨 · 152k → 18k 토큰'});
  // Without token counts: just 「압축됨」.
  expect(workroomCompactStatus(observeWorkroomCompaction(state, liveOf(mark(T0 + LEAD + 2_000, null, null)), T0 + 3_000))?.text).toBe('압축됨');
});

test('C8: C0 itself, a mark older than the tap, another session, or no v5 reading at the tap is not evidence', () => {
  const c0 = mark(T0 + LEAD - 120_000, 90_000, 20_000);
  const state = sentWith(liveOf(c0));
  expect(observeWorkroomCompaction(state, liveOf(c0), T0 + 3_000)).toBe(state);
  // A compaction between the strip's last reading and the tap (an auto one at the turn's end) predates the tap.
  expect(observeWorkroomCompaction(state, liveOf(mark(T0 + LEAD - 5_000)), T0 + 3_000)).toBe(state);
  expect(observeWorkroomCompaction(state, liveOf(mark(T0 + LEAD + 2_000), LEAD, 'other'), T0 + 3_000)).toBe(state);
  expect(observeWorkroomCompaction(state, null, T0 + 3_000)).toBe(state);
  const noBase = sentWith(null);
  expect(observeWorkroomCompaction(noBase, liveOf(mark(T0 + LEAD + 2_000)), T0 + 3_000)).toBe(noBase);
  // The offset unknown: only C0 tells old from new.
  const noOffset = sentWith(liveOf(c0, null));
  expect(workroomCompactPending(observeWorkroomCompaction(noOffset, liveOf(mark(T0 - 99_000), null), T0 + 3_000))).toBe(false);
});

test('C8: an unknown send is settled by the mark too, and nothing is ever sent again', () => {
  const unknown = sentWith(liveOf(null), 'failed');
  expect(unknown.phase).toBe('unknown');
  const done = observeWorkroomCompaction(unknown, liveOf(mark(T0 + LEAD + 1_000)), T0 + 2_000);
  expect(done.phase).toBe('unknown');
  expect(workroomCompactStatus(done)?.tone).toBe('done');
  // Settled: the button may be pressed again by a person, but nothing here sends (no state ever does).
  expect(free(done).enabled).toBe(true);
  // A late 5-minute expiry that already said 「확인 안 됨」 is still corrected by the mark.
  const expired = advanceWorkroomCompact(unknown, {reading: null, sessionRunning: true, now: T0 + CONTEXT_COMPACT_WAIT_MS + 1_000});
  expect(workroomCompactStatus(expired)?.tone).toBe('unconfirmed');
  expect(workroomCompactStatus(observeWorkroomCompaction(expired, liveOf(mark(T0 + LEAD + 1_000)), T0 + CONTEXT_COMPACT_WAIT_MS + 2_000))?.tone).toBe('done');
});

test('C8: two evidences settle it once, whichever came first', () => {
  const state = sentWith(liveOf(null));
  const byMark = observeWorkroomCompaction(state, liveOf(mark(T0 + LEAD + 1_000)), T0 + 2_000);
  expect(advanceWorkroomCompact(byMark, {reading: reading(20, 'b', T0 + 4_000), sessionRunning: true, now: T0 + 4_000})).toBe(byMark);
  const byReading = advanceWorkroomCompact(state, {reading: reading(20, 'b', T0 + 4_000), sessionRunning: true, now: T0 + 4_000});
  expect(workroomCompactStatus(byReading)?.text).toContain('78% → 20%');
  expect(observeWorkroomCompaction(byReading, liveOf(mark(T0 + LEAD + 5_000)), T0 + 6_000)).toBe(byReading);
});

test('C8: a fresh v5 state decides the blocking first; the screen only without one', () => {
  const at = T0, fresh = 20_000;
  expect(workroomCompactBlocking({live: {state: 'turn-finished', at}, now: at + 1_000, freshMs: fresh, screenRunning: true, screenWaiting: true})).toEqual({running: false, waiting: false});
  expect(workroomCompactBlocking({live: {state: 'working', at}, now: at + 1_000, freshMs: fresh, screenRunning: false, screenWaiting: false})).toEqual({running: true, waiting: false});
  expect(workroomCompactBlocking({live: {state: 'needs-answer', at}, now: at + 1_000, freshMs: fresh, screenRunning: false, screenWaiting: false})).toEqual({running: false, waiting: true});
  expect(workroomCompactBlocking({live: {state: 'turn-finished', at}, now: at + fresh + 1, freshMs: fresh, screenRunning: true, screenWaiting: false})).toEqual({running: true, waiting: false});
  expect(workroomCompactBlocking({live: null, now: at, freshMs: fresh, screenRunning: false, screenWaiting: true})).toEqual({running: false, waiting: true});
});

test('round 3 S8: the 「압축」 fallback is the screen — a needs-answer reading held for the answer card never blocks it', () => {
  // The strip's needs-answer reading is 60 s old (the card holds it up to 2 min); the screen shows no question.
  expect(workroomCompactBlocking({live: {state: 'needs-answer', at: T0}, now: T0 + 60_000, freshMs: 20_000, screenRunning: false, screenWaiting: false})).toEqual({running: false, waiting: false});
  // The panel's fallback must not carry the held reading: it uses the screen's working sign and answer choices, and an
  // activity state read within 20 s (round 3 follow-up).
  const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  const call = panel.slice(panel.indexOf('const compactBlocking=remote?workroomCompactBlocking('), panel.indexOf('const compactRunning='));
  expect(call).not.toMatch(/phoneWaiting|liveWaiting/);
  expect(call).toContain('screenWaiting:screenAsks');
});

test('round 3 follow-up: a frozen 「응답 필요」 state never keeps 「압축」 off; a question on the screen still does', () => {
  // A v5 session the phone opened from a 「응답 필요」 row, as its full-screen view holds it: the question, then the screen
  // after the answer (the prompt rules are blank lines there).
  const asking = ['● Bash(rm -rf build)', ' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for rm commands",
    '   3. No, and tell Claude what to do differently (esc)', ' Esc to cancel'].join('\n');
  const answered = ['● Bash(rm -rf build)', '  ⎿  (No content)', '', '● build/ 폴더를 지웠습니다.', '', '>', '', '  ? for shortcuts'].join('\n');
  expect(workroomScreenAsks(asking)).toBe(true);
  expect(workroomScreenAsks(answered)).toBe(false);
  expect(workroomScreenAsks('')).toBe(false);
  // The strip's last reading is more than 20 s old, so the screen decides.
  const blocking = (screen: string) => workroomCompactBlocking({live: {state: 'turn-finished', at: T0}, now: T0 + 30_000, freshMs: 20_000,
    screenRunning: workroomScreenSaysWorking(screen), screenWaiting: workroomScreenAsks(screen)});
  const availability = (screen: string) =>
    workroomCompactAvailability({agent: 'claude', sessionRunning: true, ...blocking(screen), state: WORKROOM_COMPACT_IDLE});
  expect(blocking(answered)).toEqual({running: false, waiting: false});
  expect(availability(answered)).toMatchObject({shown: true, enabled: true});
  expect(blocking(asking)).toEqual({running: false, waiting: true});
  expect(availability(asking)).toMatchObject({shown: true, enabled: false, reason: WORKROOM_COMPACT_REASON.waiting});
  // Wiring: the panel's guess reads the question from the screen, and an activity state only when read within 20 s. The aim
  // kept from the 「응답 필요」 row and the state the view was opened with are not re-read there, so neither is in it; nor is
  // the answer card's prompt, which shows only behind them (phoneWaiting).
  const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  const guess = panel.slice(panel.indexOf('const screenAsks='), panel.indexOf('const compactRunning='));
  expect(guess).toContain('workroomScreenAsks(readableScreen)');
  expect(guess).toContain("screenWaiting:screenAsks||remoteEntryFresh&&remoteEntry?.state==='needs-answer'");
  expect(guess).not.toMatch(/answerKeysSession|phoneWaiting|liveWaiting|phoneAnswerPrompt/);
  expect(guess.replaceAll('remoteEntryFresh&&remoteEntry?.state===', '')).not.toContain('remoteEntry?.state');
});

test('C8 wiring: the panel hands the strip\'s reading to 「압축」 and reads the strip once /compact was taken', () => {
  const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  expect(panel).toContain('reading:contextReading,live:compactLive,');
  expect(panel).toContain("send:(data,settled)=>sendBoundInput(data,undefined,written=>{settled(written);if(remote)setLiveWake(n=>n+1);})");
  expect(panel).toMatch(/const compactBlocking=remote\?workroomCompactBlocking\(/);
});

test('review M3-6: a mark read while /compact is still sending settles it as soon as the send settles', () => {
  const asked = requestWorkroomCompact(WORKROOM_COMPACT_IDLE, S, free(WORKROOM_COMPACT_IDLE));
  const sending = beginWorkroomCompact(asked, S, reading(78, 'a', T0 - 10_000), T0, liveOf(null))!;
  const early = liveOf(mark(T0 + LEAD + 1_000));
  // While sending, the mark changes nothing (the effect keyed on it runs once, then never again).
  expect(observeWorkroomCompaction(sending, early, T0 + 1_500)).toBe(sending);
  for (const result of ['written', 'failed'] as const)
    expect(workroomCompactStatus(observeWorkroomCompaction(settleWorkroomCompactSend(sending, result, T0 + 9_000), early, T0 + 9_000))?.text).toBe('압축됨 · 152k → 18k 토큰');
  const control = readFileSync(new URL('../src/WorkroomCompactControl.tsx', import.meta.url), 'utf8');
  expect(control).toContain("observeWorkroomCompaction(settleWorkroomCompactSend(s, written ? 'written' : 'failed', Date.now()), currentRef.current.live, Date.now())");
});

// 2026-12-07: the phone's context chip is always in sight once there is a reading; 「압축」 only from 70% or during an attempt.
test('the phone context chip: shown with a reading in a running full-screen session, offering 「압축」 from 70% or during an attempt', async () => {
  const {workroomPhoneContextStrip} = await import('../src/WorkroomCompactControl');
  const at = (percent: number | null, phase: WorkroomCompactState['phase'] = 'idle', fullscreen = true, running = true) => workroomPhoneContextStrip({fullscreen, running, percent, phase});
  expect(at(42)).toEqual({shown: true, offer: false});
  expect(at(0)).toEqual({shown: true, offer: false});
  expect(at(69.9)).toEqual({shown: true, offer: false});
  expect(at(70)).toEqual({shown: true, offer: true});
  expect(at(93)).toEqual({shown: true, offer: true});
  // An attempt under way or its result keeps 「압축」's state in sight, even under 70% or without a reading.
  for (const phase of ['confirm', 'sending', 'sent', 'unknown'] as const) {
    expect(at(24, phase)).toEqual({shown: true, offer: true});
    expect(at(null, phase)).toEqual({shown: true, offer: true});
  }
  // No reading (agy, Hermes, before the first status): nothing.
  expect(at(null).shown).toBe(false);
  // Only in the full-screen view of a running session.
  expect(at(42, 'idle', false).shown).toBe(false);
  expect(at(93, 'idle', true, false).shown).toBe(false);
});

test('the phone context chip without an offer draws only what is left — no 「압축」, question or reason', async () => {
  const React = await import('react');
  const {renderToStaticMarkup} = await import('react-dom/server');
  const {WorkroomCompactControl} = await import('../src/WorkroomCompactControl');
  const compact = (availability: Partial<ReturnType<typeof free>>, state: WorkroomCompactState = WORKROOM_COMPACT_IDLE) => ({
    state, availability: {shown: true, enabled: false, reason: 'AI가 일하는 중입니다', short: '작업 중', ...availability},
    request() {}, confirm() {}, cancel() {}, dismiss() {},
  });
  const quiet = renderToStaticMarkup(React.createElement(WorkroomCompactControl, {compact: compact({}), variant: 'phone', percent: 42, offer: false}));
  expect(quiet).toContain('컨텍스트 58% 남음');
  expect(quiet).toContain('data-level="ok"');
  expect(quiet).toContain('data-offer="false"');
  expect(quiet).not.toContain('workroom-compact-button');
  expect(quiet).not.toContain('workroom-compact-reason');
  expect(quiet).not.toContain('/compact를 보낼까요?');
  // Asking, even: with no offer nothing asks.
  expect(renderToStaticMarkup(React.createElement(WorkroomCompactControl, {compact: compact({enabled: true, reason: ''}, {phase: 'confirm', sessionId: S}), variant: 'phone', percent: 42, offer: false}))).not.toContain('압축 보내기');
  // The default offers, as before (desktop unchanged; the phone from 70%).
  const offered = renderToStaticMarkup(React.createElement(WorkroomCompactControl, {compact: compact({}), variant: 'phone', percent: 82}));
  expect(offered).toContain('workroom-compact-button');
  expect(offered).toContain('AI가 일하는 중입니다');
  expect(offered).toContain('data-level="warn"');
  const desktop = renderToStaticMarkup(React.createElement(WorkroomCompactControl, {compact: compact({}), variant: 'desktop', offer: false}));
  expect(desktop).toContain('workroom-compact-button');
  expect(desktop).not.toContain('data-offer');
  // Neutral ok level, colour tokens only.
  const css = readFileSync(new URL('../src/WorkroomCompactControl.css', import.meta.url), 'utf8');
  expect(css).toContain('.workroom-compact--phone[data-level="ok"] { border-color:var(--line); background:transparent; color:var(--ink-2); }');
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});
