import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  WORKROOM_ANSWER_EVIDENCE_MS, WORKROOM_ANSWER_IDLE, beginWorkroomAnswer, expireWorkroomAnswer, observeWorkroomAnswer, refusedWorkroomAnswer,
  settleWorkroomAnswer, stepWorkroomAnswerFor, workroomAnswerAgain, workroomAnswerHidesCard, workroomAnswerMayTap, workroomAnswerStatusText,
} from '../src/workroomAnswerSend';

const T = 1_800_000_000_000, S0 = T - 4_000;

describe('M3 C6: an answer sent from the card', () => {
  test('a different question on screen sends nothing (the card is drawn again)', () => {
    const shown = {promptKey: 's|[1,2]', context: 'Bash command\n rm -rf build\nDo you want to proceed?'};
    expect(workroomAnswerMayTap(shown, shown)).toBe(true);
    expect(workroomAnswerMayTap(shown, {...shown, context: 'Bash command\n rm -rf dist\nDo you want to proceed?'})).toBe(false);
    expect(workroomAnswerMayTap(shown, {...shown, promptKey: 's|[1,2,3]'})).toBe(false);
    expect(workroomAnswerMayTap({promptKey: '', context: ''}, {promptKey: '', context: ''})).toBe(false);
  });
  test('refused: nothing went and the card stays; written: 「답 보냄 · 확인 중」; unknown: said so, never sent again', () => {
    const sending = beginWorkroomAnswer('1', 'p', S0, T);
    expect(workroomAnswerHidesCard(sending)).toBe(true);
    expect(refusedWorkroomAnswer(sending)).toEqual(WORKROOM_ANSWER_IDLE);
    expect(workroomAnswerHidesCard(refusedWorkroomAnswer(sending))).toBe(false);
    const sent = settleWorkroomAnswer(sending, T, true);
    expect(sent.phase).toBe('sent');
    expect(workroomAnswerStatusText(sent)).toBe('답 보냄 · 확인 중');
    const unknown = settleWorkroomAnswer(sending, T, false);
    expect(workroomAnswerStatusText(unknown)).toBe('보냈는지 확인 안 됨 · 다시 보내지 않았습니다');
    expect(workroomAnswerHidesCard(unknown)).toBe(true);
    // A second settle (a late duplicate) changes nothing.
    expect(settleWorkroomAnswer(sent, T, false)).toBe(sent);
    // Unknown never expires into anything that would offer the card on its own.
    expect(expireWorkroomAnswer(unknown, T + 10 * WORKROOM_ANSWER_EVIDENCE_MS)).toBe(unknown);
  });
  test('v5 evidence: the state left needs-answer (delivered), the same question (nothing yet), a new question (its own card)', () => {
    const sent = settleWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), T, true);
    expect(observeWorkroomAnswer(sent, {kind: 'live', state: 'needs-answer', since: S0}, T + 500)).toBe(sent);
    const working = observeWorkroomAnswer(sent, {kind: 'live', state: 'working', since: T + 400}, T + 900);
    expect(working).toMatchObject({phase: 'confirmed', outcome: 'working'});
    expect(workroomAnswerStatusText(working)).toBe('전달됨 · AI가 다시 일합니다');
    expect(workroomAnswerHidesCard(working)).toBe(false);
    expect(workroomAnswerStatusText(observeWorkroomAnswer(sent, {kind: 'live', state: 'turn-finished', since: T + 400}, T + 900))).toBe('전달됨 · 턴이 끝났습니다');
    expect(observeWorkroomAnswer(sent, {kind: 'live', state: 'needs-answer', since: T + 700}, T + 900)).toEqual(WORKROOM_ANSWER_IDLE);
    // Unknown is settled by the same evidence — still without sending again.
    const unknown = settleWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), T, false);
    expect(observeWorkroomAnswer(unknown, {kind: 'live', state: 'working', since: T + 400}, T + 900).phase).toBe('confirmed');
  });
  test('an older Mac: the choices gone and the screen saying it works; screen evidence is ignored where v5 answers', () => {
    const old = settleWorkroomAnswer(beginWorkroomAnswer('2', 'p', null, T), T, true);
    expect(observeWorkroomAnswer(old, {kind: 'screen', choicesShown: true, working: true}, T + 1)).toBe(old);
    expect(observeWorkroomAnswer(old, {kind: 'screen', choicesShown: false, working: false}, T + 1)).toBe(old);
    expect(observeWorkroomAnswer(old, {kind: 'screen', choicesShown: false, working: true}, T + 1).phase).toBe('confirmed');
    const v5 = settleWorkroomAnswer(beginWorkroomAnswer('2', 'p', S0, T), T, true);
    expect(observeWorkroomAnswer(v5, {kind: 'screen', choicesShown: false, working: true}, T + 1)).toBe(v5);
  });
  test('30 s without evidence ends as 「보냄 · 화면에서 확인하세요」; Esc goes the same way', () => {
    const sent = settleWorkroomAnswer(beginWorkroomAnswer('\x1b', 'p', S0, T), T, true);
    expect(expireWorkroomAnswer(sent, T + WORKROOM_ANSWER_EVIDENCE_MS - 1)).toBe(sent);
    const done = expireWorkroomAnswer(sent, T + WORKROOM_ANSWER_EVIDENCE_MS);
    expect(workroomAnswerStatusText(done)).toBe('보냄 · 화면에서 확인하세요');
    expect(workroomAnswerHidesCard(done)).toBe(false);
  });
  test('review M3-2: no receipt within 30 s is not 「보냄」 — it is unknown, the card stays hidden, and a late receipt still counts', () => {
    const sending = beginWorkroomAnswer('1', 'p', S0, T);
    const late = expireWorkroomAnswer(sending, T + WORKROOM_ANSWER_EVIDENCE_MS);
    expect(late.phase).toBe('unknown');
    expect(workroomAnswerStatusText(late)).toBe('보냈는지 확인 안 됨 · 다시 보내지 않았습니다');
    expect(workroomAnswerHidesCard(late)).toBe(true);
    expect(expireWorkroomAnswer(late, T + 10 * WORKROOM_ANSWER_EVIDENCE_MS)).toBe(late);
    // A late failure keeps it unknown; a late written receipt moves it to 「답 보냄 · 확인 중」 from then.
    expect(settleWorkroomAnswer(late, T, false, T + 40_000)).toBe(late);
    const sent = settleWorkroomAnswer(late, T, true, T + 40_000);
    expect(sent).toMatchObject({phase: 'sent', at: T + 40_000});
    expect(workroomAnswerHidesCard(sent)).toBe(true);
    // An unknown that came from the receipt itself is not reopened by anything later.
    const unknown = settleWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), T, false);
    expect(settleWorkroomAnswer(unknown, T, true, T + 1)).toBe(unknown);
  });
  test('re-review R5/R11: a receipt settles only its own answer — A timed out, B re-answered, A\'s late receipt leaves B alone', () => {
    const a = expireWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), T + WORKROOM_ANSWER_EVIDENCE_MS);
    expect(a.phase).toBe('unknown');
    // 「다시 답하기」 after the warning: idle, then B.
    const B = T + 45_000;
    const b = beginWorkroomAnswer('2', 'p', S0, B);
    expect(settleWorkroomAnswer(b, T, true, B + 1_000)).toBe(b);
    // B with no receipt of its own times out too: A's late receipt still does not make it 「보냄」.
    const bLate = expireWorkroomAnswer(b, B + WORKROOM_ANSWER_EVIDENCE_MS);
    expect(settleWorkroomAnswer(bLate, T, true, B + 31_000)).toBe(bLate);
    expect(workroomAnswerStatusText(bLate)).toBe('보냈는지 확인 안 됨 · 다시 보내지 않았습니다');
    // B's own receipt does.
    expect(settleWorkroomAnswer(b, B, true, B + 1_000).phase).toBe('sent');
    expect(settleWorkroomAnswer(bLate, B, true, B + 31_000).phase).toBe('sent');
  });
  test('round 3 S5/S16: each session keeps its own answer — A\'s late receipt never wipes B\'s unsettled one', () => {
    let sends = new Map<string, ReturnType<typeof beginWorkroomAnswer>>() as ReadonlyMap<string, ReturnType<typeof beginWorkroomAnswer>>;
    sends = stepWorkroomAnswerFor(sends, 'A', () => beginWorkroomAnswer('1', 'pa', S0, T));
    sends = stepWorkroomAnswerFor(sends, 'B', () => beginWorkroomAnswer('2', 'pb', S0, T + 2_000));
    // A's receipt settles A only.
    sends = stepWorkroomAnswerFor(sends, 'A', state => settleWorkroomAnswer(state, T, true, T + 3_000));
    expect(sends.get('A')?.phase).toBe('sent');
    expect(sends.get('B')?.phase).toBe('sending');
    expect(workroomAnswerHidesCard(sends.get('B')!)).toBe(true);
    // B's own unknown receipt is shown, not dropped.
    sends = stepWorkroomAnswerFor(sends, 'B', state => settleWorkroomAnswer(state, T + 2_000, false, T + 4_000));
    expect(workroomAnswerStatusText(sends.get('B')!)).toBe('보냈는지 확인 안 됨 · 다시 보내지 않았습니다');
    // A step that changes nothing keeps the same map; idle leaves the map.
    expect(stepWorkroomAnswerFor(sends, 'C', state => settleWorkroomAnswer(state, T, true))).toBe(sends);
    expect(stepWorkroomAnswerFor(sends, 'A', () => WORKROOM_ANSWER_IDLE).has('A')).toBe(false);
  });
  test('round 3 S5/S16: the panel keeps answer state per session', () => {
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('stepWorkroomAnswerFor(previous,sessionId,step)');
    expect(panel).not.toContain('answerSendFor');
  });
  test('round 3 S6: after 「다시 답하기」, the earlier answer\'s evidence never confirms the newer one', () => {
    const a = expireWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), T + WORKROOM_ANSWER_EVIDENCE_MS);
    const again = workroomAnswerAgain(a);
    expect(workroomAnswerHidesCard(again)).toBe(false);
    const B = T + 45_000;
    const b = beginWorkroomAnswer('2', 'p', S0, B, again);
    // A was delivered after all: the Mac's record leaves needs-answer. That is A's evidence, not B's.
    const seen = observeWorkroomAnswer(b, {kind: 'live', state: 'working', since: B + 1_000}, B + 2_000);
    expect(seen.phase).toBe('sending');
    const failed = settleWorkroomAnswer(seen, B, false, B + 3_000);
    expect(workroomAnswerStatusText(failed)).toBe('보냈는지 확인 안 됨 · 다시 보내지 않았습니다');
    expect(observeWorkroomAnswer(failed, {kind: 'live', state: 'working', since: B + 1_000}, B + 4_000)).toBe(failed);
    // The screen is no better evidence (an older Mac).
    const old = beginWorkroomAnswer('2', 'p', null, B, again);
    expect(observeWorkroomAnswer(old, {kind: 'screen', choicesShown: false, working: true}, B + 2_000)).toBe(old);
    // B's own written receipt first: then the evidence is B's too.
    const written = settleWorkroomAnswer(b, B, true, B + 1_000);
    expect(workroomAnswerStatusText(observeWorkroomAnswer(written, {kind: 'live', state: 'working', since: B + 1_000}, B + 2_000))).toBe('전달됨 · AI가 다시 일합니다');
    // A first answer (no earlier unsettled one) is confirmed by evidence alone, as before.
    expect(observeWorkroomAnswer(beginWorkroomAnswer('1', 'p', S0, T), {kind: 'live', state: 'working', since: T + 1}, T + 2).phase).toBe('confirmed');
  });
});
