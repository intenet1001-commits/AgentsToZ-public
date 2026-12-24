import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {WORKROOM_LIVE_CHANGE_MS, WORKROOM_LIVE_SETTLE_MS, WORKROOM_LIVE_UNAVAILABLE, WORKROOM_LIVE_WORKING_MS, workroomLiveAfterRead, workroomLiveNextRead, workroomLivePeriodic, workroomLiveRefused, type WorkroomLiveCadence} from '../src/useWorkroomLive';
import {WorkroomLiveStrip, workroomLiveAge, workroomLiveChangesShown, workroomLiveHeadline, workroomLiveStripShown, workroomLiveToolsGlance, workroomLiveToolsLine} from '../src/WorkroomLiveStrip';
import {AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from '../src/aiTerminalProtocol';
import type {WorkroomConversationLive} from '../src/workroomPhoneTurnsProtocol';

const T = 1_800_000_000_000;
const cadence = (extra: Partial<WorkroomLiveCadence> = {}): WorkroomLiveCadence => ({lastReadAt: T, changedAt: null, wakePending: false, working: false, ...extra});

describe('M3 C5: when the progress strip reads', () => {
  test('at once when the view opens and on a wake; nothing more while idle and still', () => {
    expect(workroomLiveNextRead({lastReadAt: null, changedAt: null, wakePending: false, working: false}, T)).toBe(T);
    expect(workroomLiveNextRead(cadence(), T + 60_000)).toBeNull();
    expect(workroomLiveNextRead(cadence({wakePending: true}), T + 10)).toBe(T + 10);
    // An already-started read and a later receipt can share the same browser clock value.
    expect(workroomLiveNextRead(cadence({wakePending: true}), T)).toBe(T);
    // A wake that came before the last read started is already answered.
    expect(workroomLiveNextRead(cadence({wakePending: false}), T + 10)).toBeNull();
  });
  test('a screen change reads at most every 1.2 s, then once more 4 s after the last change', () => {
    expect(workroomLiveNextRead(cadence({changedAt: T + 100}), T + 100)).toBe(T + WORKROOM_LIVE_CHANGE_MS);
    expect(workroomLiveNextRead(cadence({changedAt: T + 2_000}), T + 2_000)).toBe(T + 2_000);
    // Read after the change: the settle read follows 4 s after the change, and only once.
    expect(workroomLiveNextRead(cadence({lastReadAt: T + 2_000, changedAt: T + 2_000}), T + 2_100)).toBe(T + 2_000 + WORKROOM_LIVE_SETTLE_MS);
    expect(workroomLiveNextRead(cadence({lastReadAt: T + 2_000 + WORKROOM_LIVE_SETTLE_MS, changedAt: T + 2_000}), T + 7_000)).toBeNull();
  });
  test('every 10 s while the AI works, whichever comes first', () => {
    expect(workroomLiveNextRead(cadence({working: true}), T + 1)).toBe(T + WORKROOM_LIVE_WORKING_MS);
    expect(workroomLiveNextRead(cadence({working: true, lastReadAt: T, changedAt: T}), T + 1)).toBe(T + WORKROOM_LIVE_SETTLE_MS);
  });
  test('review M3-8: a read that comes back after the hook was turned off and on again plans the next read for the live effect', () => {
    const calls: string[] = [];
    workroomLiveAfterRead(false, true, () => calls.push('own'), () => calls.push('current'));
    workroomLiveAfterRead(true, true, () => calls.push('own'), () => calls.push('current'));
    workroomLiveAfterRead(true, false, () => calls.push('own'), () => calls.push('current'));
    expect(calls).toEqual(['own', 'current']);
    const hook = readFileSync(new URL('../src/useWorkroomLive.ts', import.meta.url), 'utf8');
    expect(hook).toContain('workroomLiveAfterRead(closed, mine === control.current.generation, plan, () => kick.current());');
  });
  test('review M3-1: a waiting question is read every 10 s too, so the answer card never goes stale on a still screen', () => {
    expect(workroomLivePeriodic('needs-answer')).toBe(true);
    expect(workroomLivePeriodic('working')).toBe(true);
    for (const state of ['turn-finished', 'idle', 'starting', 'exited', undefined]) expect(workroomLivePeriodic(state)).toBe(false);
    const hook = readFileSync(new URL('../src/useWorkroomLive.ts', import.meta.url), 'utf8');
    expect(hook).toContain('working: workroomLivePeriodic(conversation.live?.state)}');
    // The card trusts a reading 20 s; the periodic read comes well before that.
    expect(WORKROOM_LIVE_WORKING_MS).toBeLessThan(20_000 / 1.5);
  });
  test('an older Mac\'s refusal or a negotiated older action ends the reads; a network failure does not', () => {
    expect(workroomLiveRefused(new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR))).toBe(true);
    expect(workroomLiveRefused(new Error(WORKROOM_LIVE_UNAVAILABLE))).toBe(true);
    expect(workroomLiveRefused(new Error('네트워크 연결이 끊겼습니다.'))).toBe(false);
  });
  test('the hook stops while hidden or off, reads one at a time, and never resizes or writes', () => {
    const hook = readFileSync(new URL('../src/useWorkroomLive.ts', import.meta.url), 'utf8');
    expect(hook).toContain('if (closed || c.reading || c.refused || document.hidden) return;');
    expect(hook).not.toMatch(/resize|operation: 'input'|submit/);
  });
});

describe('M3 C5: what the strip says', () => {
  const started = T - (4 * 60 + 12) * 1000;
  const live = (state: 'working' | 'needs-answer' | 'turn-finished' | 'idle', extra: Partial<WorkroomConversationLive> = {}): WorkroomConversationLive => ({
    turns: [{index: 7, request: '요청', startedAt: started, endedAt: state === 'turn-finished' ? T - 1000 : null, endExact: false,
      outcome: state === 'turn-finished' ? 'finished' : state === 'needs-answer' ? 'needs-answer' : 'running', files: state === 'turn-finished' ? 3 : null, answer: null, answerTruncated: false}],
    earlier: 6, now: T,
    live: {state, since: T - 5_000, exact: true, lastOutputAt: T - 100,
      turn: state === 'working' || state === 'needs-answer' ? {index: 7, note: '테스트를 돌립니다', noteAt: T - 12_000,
        steps: {done: 3, total: 7, current: '테스트 돌리는 중'}, tools: {commands: 12, edits: 4, reads: 9, other: 0, failed: 1}, files: 3, partial: false} : null,
      compaction: null},
    ...extra,
  });
  test('running: turn, state, elapsed on the Mac\'s clock, steps and the current step', () => {
    expect(workroomLiveHeadline(live('working'), T, 0)).toBe('턴 7 · 실행 중 · 4분 12초 · 단계 3/7 · 테스트 돌리는 중');
    // The phone ten minutes ahead: the anchor takes it off.
    expect(workroomLiveHeadline(live('working'), T + 600_000 + 3_000, -600_000)).toBe('턴 7 · 실행 중 · 4분 15초 · 단계 3/7 · 테스트 돌리는 중');
    expect(workroomLiveHeadline(live('needs-answer'), T, 0)).toContain('턴 7 · 답을 기다립니다 · 4분 12초');
    expect(workroomLiveHeadline(live('turn-finished'), T, 0)).toBe('턴 7 · 끝남 · 파일 3개 수정');
  });
  test('the counts line and its 「이상」; the note\'s age', () => {
    expect(workroomLiveToolsLine({tools: {commands: 12, edits: 4, reads: 9, other: 0, failed: 1}, files: 3, partial: false})).toBe('명령 12 · 수정 4(파일 3) · 읽기 9 · 실패 1');
    expect(workroomLiveToolsLine({tools: {commands: 1, edits: 0, reads: 0, other: 2, failed: 0}, files: null, partial: true})).toBe('명령 1 · 수정 0 · 읽기 0 · 기타 2 이상');
    expect(workroomLiveAge(T - 12_000, T, 0)).toBe('12초 전');
    expect(workroomLiveAge(T - 180_000, T + 600_000, -600_000)).toBe('3분 전');
  });
  test('2026-12-07 C5 glance: only the non-zero counts, in the full line\'s order, with 「이상」; null when all are zero', () => {
    const tools = (commands: number, edits: number, reads: number, other: number, failed: number) => ({commands, edits, reads, other, failed});
    expect(workroomLiveToolsGlance({tools: tools(12, 4, 9, 0, 1), files: 3, partial: false})).toBe('명령 12 · 수정 4(파일 3) · 읽기 9 · 실패 1');
    expect(workroomLiveToolsGlance({tools: tools(0, 0, 0, 2, 0), files: null, partial: true})).toBe('기타 2 이상');
    expect(workroomLiveToolsGlance({tools: tools(1, 2, 0, 3, 4), files: 5, partial: false})).toBe('명령 1 · 수정 2(파일 5) · 기타 3 · 실패 4');
    // The files part only with a file count and an edit.
    expect(workroomLiveToolsGlance({tools: tools(0, 2, 0, 0, 0), files: null, partial: false})).toBe('수정 2');
    expect(workroomLiveToolsGlance({tools: tools(3, 0, 0, 0, 0), files: 2, partial: false})).toBe('명령 3');
    expect(workroomLiveToolsGlance({tools: tools(0, 0, 0, 0, 0), files: 0, partial: true})).toBeNull();
    expect(workroomLiveToolsGlance({tools: tools(0, 0, 0, 0, 0), files: null, partial: false})).toBeNull();
    // The full line under 「자세히」 is unchanged.
    expect(workroomLiveToolsLine({tools: tools(0, 0, 0, 2, 0), files: null, partial: true})).toBe('명령 0 · 수정 0 · 읽기 0 · 기타 2 이상');
  });
  test('2026-12-07 C5 glance: drawn under the headline while there is progress, beside 「자세히」 on a short portrait phone, gone with the keyboard', () => {
    const strip = readFileSync(new URL('../src/WorkroomLiveStrip.tsx', import.meta.url), 'utf8');
    expect(strip).toContain('const glance = progress ? workroomLiveToolsGlance(progress) : null;');
    expect(strip).toMatch(/<\/p>\}\n\s+\{glance && <p className="workroom-live-strip-glance" data-testid="workroom-live-glance">\{glance\}<\/p>\}/);
    const css = readFileSync(new URL('../src/WorkroomLiveStrip.css', import.meta.url), 'utf8');
    // Review 2026-12-07: a tools row holding an open 「변경 보기」 dialog is kept (only its buttons hide), with the keyboard up
    // and on a short landscape screen, where the dialog takes taps the strip lets through.
    expect(css).toContain('[data-keyboard="open"] :is(.workroom-live-strip-note, .workroom-live-strip-glance, .workroom-live-strip-tools:not(:has(dialog[open])))');
    expect(css).toContain('[data-keyboard="open"] .workroom-live-strip-tools:has(dialog[open]) > :not(dialog),');
    expect(css).toContain('  .ai-terminal-panel.ai-terminal-session-view :is(.workroom-live-strip-note, .workroom-live-strip-glance, .workroom-live-strip-tools:not(:has(dialog[open]))),');
    expect(css).toContain('  .ai-terminal-panel.ai-terminal-session-view .workroom-live-strip-tools:has(dialog[open]) > :not(dialog),');
    expect(css).toContain('.ai-terminal-panel.ai-terminal-session-view .workroom-live-strip dialog { pointer-events: auto; }');
    // No hiding list takes the whole tools row any more.
    expect(css).not.toMatch(/:is\([^)]*\.workroom-live-strip-tools\)/);
    expect(css).toContain('.workroom-live-strip > .workroom-live-strip-glance { order: 2; flex: 1 1 0; min-width: 0; }');
  });
  test('2026-12-07 「변경 보기」: only on a finished turn that changed files', () => {
    expect(workroomLiveChangesShown(live('turn-finished'))).toBe(true);
    const finished = live('turn-finished');
    expect(workroomLiveChangesShown({...finished, turns: [{...finished.turns[0]!, files: 0}]})).toBe(false);
    expect(workroomLiveChangesShown({...finished, turns: [{...finished.turns[0]!, files: null}]})).toBe(false);
    expect(workroomLiveChangesShown(live('working'))).toBe(false);
    expect(workroomLiveChangesShown(live('needs-answer'))).toBe(false);
    expect(workroomLiveChangesShown({...finished, turns: []})).toBe(false);
    const strip = readFileSync(new URL('../src/WorkroomLiveStrip.tsx', import.meta.url), 'utf8');
    expect(strip).toContain('const changesShown = !!changes && workroomLiveChangesShown(live, changesOpen);');
    expect(strip).toContain('{changesShown && changes}');
  });
  test('review 2026-12-07 「변경 보기」: an open dialog keeps its entry drawn whatever the session does next', () => {
    const finished = live('turn-finished');
    for (const next of [live('working'), live('needs-answer'), live('idle'), {...finished, turns: [{...finished.turns[0]!, files: 0}]}]) {
      expect(workroomLiveChangesShown(next)).toBe(false);
      expect(workroomLiveChangesShown(next, true)).toBe(true);
    }
    const entry = createElement('button', {'data-testid': 'workroom-live-changes'}, '변경 보기');
    const draw = (value: WorkroomConversationLive, changesOpen?: boolean) => renderToStaticMarkup(createElement(WorkroomLiveStrip, {live: value, offset: 0, changes: entry, changesOpen}));
    expect(draw(finished)).toContain('workroom-live-changes');
    expect(draw(live('working'))).not.toContain('workroom-live-changes');
    expect(draw(live('working'), true)).toContain('workroom-live-changes');
    // Idle: no strip of its own, yet the open entry stays (and nothing else is drawn).
    expect(draw(live('idle'))).toBe('');
    const idle = draw(live('idle'), true);
    expect(idle).toContain('workroom-live-changes');
    expect(idle).toContain('data-state="changes"');
    expect(idle).not.toContain('workroom-live-headline');
    // One section with fixed slots: the tools row is the section's fifth slot in every branch, so the entry is never remounted.
    const strip = readFileSync(new URL('../src/WorkroomLiveStrip.tsx', import.meta.url), 'utf8');
    expect(strip.match(/<section className="workroom-live-strip"/g)?.length).toBe(1);
    expect(strip).toContain("if (!shown && followUp?.kind !== 'waiting' && !changesShown) return null;");
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('transport={workspaceTransport} onOpenChange={setLiveChangesOpen}/>:undefined}\n     changesOpen={liveChangesOpen}/>}');
  });
  test('shown only while a turn runs, waits or has just finished', () => {
    expect(workroomLiveStripShown(live('working'))).toBe(true);
    expect(workroomLiveStripShown(live('turn-finished'))).toBe(true);
    expect(workroomLiveStripShown(live('idle'))).toBe(false);
    expect(workroomLiveStripShown({...live('working'), turns: []})).toBe(false);
    expect(workroomLiveStripShown({...live('working'), live: null})).toBe(false);
  });
  test('review M3-11: the panel shows the strip only while the session runs', () => {
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toMatch(/\{liveFound&&activeSession\?\.state==='running'&&<WorkroomLiveStrip /);
    expect(panel.match(/<WorkroomLiveStrip /g)?.length).toBe(1);
  });
  test('colour tokens only; the strip sends nothing', () => {
    const css = readFileSync(new URL('../src/WorkroomLiveStrip.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    const strip = readFileSync(new URL('../src/WorkroomLiveStrip.tsx', import.meta.url), 'utf8');
    expect(strip).not.toMatch(/draggable|onDrop|request\(|fetch\(/);
  });
});

describe('re-review R6: the answer card stays through a failed or slow strip read', () => {
  test('a needs-answer reading is trusted until a newer successful reading says otherwise (two minutes at most)', async () => {
    const {workroomLiveAnswerWaiting, WORKROOM_LIVE_ANSWER_HOLD_MS} = await import('../src/useWorkroomLive');
    const T = 1_800_000_000_000;
    const reading = (state: 'needs-answer' | 'working') => ({live: {state}, at: T});
    // Read A arrived at T; read B (T+8 s) failed; read C (T+18 s) takes 8 s over the relay: the card stays at T+20..26 s.
    for (const now of [T, T + 20_001, T + 26_000, T + 60_000]) expect(workroomLiveAnswerWaiting(reading('needs-answer'), now)).toBe(true);
    expect(WORKROOM_LIVE_ANSWER_HOLD_MS).toBeGreaterThanOrEqual(60_000);
    expect(workroomLiveAnswerWaiting(reading('needs-answer'), T + WORKROOM_LIVE_ANSWER_HOLD_MS + 1)).toBe(false);
    // A successful reading that is not needs-answer ends it at once.
    expect(workroomLiveAnswerWaiting(reading('working'), T + 1)).toBe(false);
    expect(workroomLiveAnswerWaiting(null, T)).toBe(false);
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('const liveWaiting=!!liveFound&&workroomLiveAnswerWaiting({live:liveFound.live.live,at:liveFound.at},Date.now());');
  });
});

describe('round 3 follow-up: 「대화」 says the AI waits from the strip on a v5 Mac', () => {
  test('the 「응답 필요」 aim and the state the view opened with never keep the line up; the card keeps its own gate', () => {
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    // The open view does not re-read activity on a v5 Mac, so only the strip's reading counts there; an older Mac (no strip
    // reading) still re-reads it. e2e: pa-answered-conversation-390x844 in tests/remote-phone-layout.e2e.mjs.
    expect(panel).toContain('const conversationWaiting=phoneWaiting&&(!liveFound||liveWaiting);');
    expect(panel).toContain('changeKey={readableScreen} waiting={conversationWaiting} answerShown={phoneAnswerShown}');
    expect(panel).toContain('const phoneAnswerPrompt=useMemo(()=>phoneWaiting&&readableScreen?parseWorkroomAnswerChoices(readableScreen):null,[phoneWaiting,readableScreen]);');
  });
});
