import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  WORKROOM_FOLLOW_UP_WAIT_MS, workroomFollowUpBase, workroomFollowUpStep, workroomFollowUpText, workroomFollowUpView, workroomFollowUpWritten,
} from '../src/workroomFollowUp';
import type {WorkroomConversationLive} from '../src/workroomPhoneTurnsProtocol';

const T = 1_800_000_000_000;
/** A reading whose latest turn has `index` and started at `startedAt` (the Mac's clock). */
const live = (index: number | null, startedAt = T - 1_000, request: string | null = '요청'): WorkroomConversationLive => ({
  turns: index === null ? [] : [{index, request, startedAt, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false}],
  earlier: index === null ? 0 : index - 1, now: T,
  live: {state: index === null ? 'idle' : 'working', since: T - 1_000, exact: true, lastOutputAt: null, turn: null, compaction: null},
});

describe('M3 C7: a follow-up request on the progress strip', () => {
  test('the base is the latest turn of the last reading (index 0 and no start with none); no reading tracks nothing', () => {
    expect(workroomFollowUpBase(live(4, T - 9_000))).toEqual({i0: 4, s0: T - 9_000});
    expect(workroomFollowUpBase(live(null))).toEqual({i0: 0, s0: null});
    expect(workroomFollowUpBase(null)).toBeNull();
    expect(workroomFollowUpWritten('s', null, true, T)).toBeNull();
  });
  test('only a written receipt records it; any other outcome claims nothing', () => {
    expect(workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, false, T)).toBeNull();
    expect(workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, true, T)).toEqual({sessionId: 's', i0: 4, s0: T - 9_000, at: T, line: null});
    expect(workroomFollowUpView(null, 's', live(5), T + 10)).toBeNull();
  });
  test('「전달됨 · 새 턴 시작 대기」 until a reading after the receipt shows a turn that started later, then 「내 요청」', () => {
    const follow = workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, true, T)!;
    expect(workroomFollowUpStep(follow, live(4, T - 9_000), T + 50, T + 100)).toBe(follow);
    expect(workroomFollowUpText(workroomFollowUpView(follow, 's', live(4, T - 9_000), T + 100))).toBe('전달됨 · 새 턴 시작 대기');
    // A reading taken before the receipt never claims a turn, even a newer one (it came from somewhere else).
    expect(workroomFollowUpStep(follow, live(5, T - 500), T - 1, T + 100)).toBe(follow);
    const claimed = workroomFollowUpStep(follow, live(5, T + 100), T + 200, T + 300)!;
    expect(claimed.mine).toBe(T + 100);
    const mine = workroomFollowUpView(claimed, 's', live(5, T + 100), T + 300);
    expect(mine).toEqual({kind: 'mine', index: 5});
    expect(workroomFollowUpText(mine)).toBe('내 요청');
    // Another session shows nothing.
    expect(workroomFollowUpView(claimed, 'other', live(5, T + 100), T + 300)).toBeNull();
  });
  test('review M3-7: past the Mac\'s 80-request record the new turn keeps index 80 — found by its start and its own first line', () => {
    const follow = workroomFollowUpWritten('s', workroomFollowUpBase(live(80, T - 9_000)), true, T, '요청')!;
    const claimed = workroomFollowUpStep(follow, live(80, T + 100), T + 200, T + 300)!;
    expect(claimed.mine).toBe(T + 100);
    expect(workroomFollowUpView(claimed, 's', live(80, T + 100), T + 300)).toEqual({kind: 'mine', index: 80});
  });
  test('re-review R8/R12: a later turn that is not the follow-up\'s own is never 「내 요청」', () => {
    const follow = workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, true, T, '요청')!;
    // The first reading after the receipt already shows I0+2 (a Mac-typed or MCP request came after the phone's): nothing is claimed.
    const other = live(6, T + 2_000, 'Mac에서 친 요청');
    expect(workroomFollowUpStep(follow, other, T + 3_000, T + 3_000)).toBeNull();
    expect(workroomFollowUpView(workroomFollowUpStep(follow, other, T + 3_000, T + 3_000), 's', other, T + 3_000)).toBeNull();
    // A trimmed record (index stays 80): a new turn whose first line is not the one this phone sent is someone else's.
    const trimmed = workroomFollowUpWritten('s', {i0: 80, s0: T - 9_000}, true, T, '마이그레이션을 고쳐 주세요')!;
    expect(workroomFollowUpStep(trimmed, live(80, T + 100, '다른 사람의 요청'), T + 200, T + 300)).toBeNull();
    expect(workroomFollowUpStep(trimmed, live(80, T + 100, null), T + 200, T + 300)).toBeNull();
    expect(workroomFollowUpStep(trimmed, live(80, T + 100, '마이그레이션을 고쳐 주세요'), T + 200, T + 300)!.mine).toBe(T + 100);
    // The line the phone keeps is the Mac's: the first non-empty line, collapsed, at most 120 characters.
    const long = '가'.repeat(130);
    expect(workroomFollowUpWritten('s', {i0: 80, s0: null}, true, T, `\n  ${long}\n둘째 줄`)!.line).toBe('가'.repeat(119) + '…');
  });
  test('round 3 S10/S12: with a line to compare, the turn must carry it — at I0+1 too (the Mac trims by events as well)', () => {
    // A long session's record is trimmed by events, so a desk or MCP request can land at I0+1.
    const trimmed = workroomFollowUpWritten('s', {i0: 80, s0: T - 9_000}, true, T, '마이그레이션을 고쳐 주세요')!;
    expect(workroomFollowUpStep(trimmed, live(81, T + 100, 'other'), T + 200, T + 300)).toBeNull();
    expect(workroomFollowUpStep(trimmed, live(81, T + 100, null), T + 200, T + 300)).toBeNull();
    expect(workroomFollowUpStep(trimmed, live(81, T + 100, '마이그레이션을 고쳐 주세요'), T + 200, T + 300)!.mine).toBe(T + 100);
    expect(workroomFollowUpStep(trimmed, live(79, T + 100, '마이그레이션을 고쳐 주세요'), T + 200, T + 300)!.mine).toBe(T + 100);
    // No line to compare (nothing typed): the index alone, as before.
    const bare = workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, true, T)!;
    expect(workroomFollowUpStep(bare, live(5, T + 100, 'other'), T + 200, T + 300)!.mine).toBe(T + 100);
  });
  test('round 3 S11: a line typed while the CLI asks a question is an answer — no follow-up, and no later turn is claimed', () => {
    const base = live(5, T - 9_000);
    const asking: WorkroomConversationLive = {...base, live: {...base.live!, state: 'needs-answer'}};
    expect(workroomFollowUpBase(asking)).toBeNull();
    expect(workroomFollowUpWritten('s', workroomFollowUpBase(asking), true, T, 'yes, use the second option')).toBeNull();
    // Even if a base was kept, the next unrelated turn at I0+1 does not carry the answer's line.
    const follow = workroomFollowUpWritten('s', {i0: 5, s0: T - 9_000}, true, T, 'yes, use the second option')!;
    expect(workroomFollowUpStep(follow, live(6, T + 60_000, 'Run the migration on staging'), T + 61_000, T + 61_000)).toBeNull();
  });
  test('a turn after the claimed one, or five minutes without the turn, ends the line', () => {
    const follow = workroomFollowUpWritten('s', {i0: 4, s0: T - 9_000}, true, T)!;
    const claimed = workroomFollowUpStep(follow, live(5, T + 100), T + 200, T + 300)!;
    // Claimed: the line stays past five minutes, until a later turn.
    expect(workroomFollowUpStep(claimed, live(5, T + 100), T + 400, T + WORKROOM_FOLLOW_UP_WAIT_MS + 1)).toBe(claimed);
    expect(workroomFollowUpStep(claimed, live(6, T + 60_000), T + 61_000, T + 61_000)).toBeNull();
    expect(workroomFollowUpView(claimed, 's', live(6, T + 60_000), T + 61_000)).toBeNull();
    expect(workroomFollowUpStep(follow, live(4, T - 9_000), T + 200, T + WORKROOM_FOLLOW_UP_WAIT_MS - 1)).toBe(follow);
    expect(workroomFollowUpStep(follow, live(4, T - 9_000), T + 200, T + WORKROOM_FOLLOW_UP_WAIT_MS)).toBeNull();
    expect(workroomFollowUpView(follow, 's', live(4, T - 9_000), T + WORKROOM_FOLLOW_UP_WAIT_MS)).toBeNull();
  });
  test('the panel records it only on a written receipt and leaves the receipt logic as it was', () => {
    const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain("if(remote){setFollowUp(workroomFollowUpWritten(sessionId,followBase,true,Date.now(),text));setLiveWake(n=>n+1);}");
    expect(panel).toContain("if(receipt.state!=='written'){remember({id,sessionId,receipt});void kept.then(draftVault.bump);setError(withSealNote('요청 전송 결과가 미확정입니다. 터미널과 제출 결과를 확인하세요. 자동으로 다시 보내지 않습니다.'));return;}");
    expect(readFileSync(new URL('../src/workroomFollowUp.ts', import.meta.url), 'utf8')).not.toMatch(/request\(|fetch\(|sessionStorage/);
  });
});
