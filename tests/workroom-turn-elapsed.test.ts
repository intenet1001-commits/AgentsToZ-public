import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {workroomAnchoredElapsedMs, workroomElapsedText, workroomHostClockLead, workroomHostClockOffset, workroomRunningElapsedMs, workroomRunningLabel, workroomKeepHostClockOffset, WORKROOM_HOST_CLOCK_STEP_MS, WORKROOM_HOST_CLOCK_WINDOW, workroomElapsedNeverBack} from '../src/workroomTurnElapsed';

test('elapsed text: seconds, minutes with seconds, hours with minutes', () => {
  expect(workroomElapsedText(0)).toBe('0초');
  expect(workroomElapsedText(999)).toBe('0초');
  expect(workroomElapsedText(45_400)).toBe('45초');
  expect(workroomElapsedText(60_000)).toBe('1분 0초');
  expect(workroomElapsedText((12 * 60 + 36) * 1000)).toBe('12분 36초');
  expect(workroomElapsedText((64 * 60 + 12) * 1000)).toBe('1시간 4분');
  expect(workroomElapsedText(2 * 3600_000)).toBe('2시간 0분');
});

test('elapsed text is never negative and survives junk', () => {
  expect(workroomElapsedText(-5_000)).toBe('0초');
  expect(workroomElapsedText(Number.NaN)).toBe('0초');
  expect(workroomElapsedText(Number.POSITIVE_INFINITY)).toBe('0초');
});

test('the running label reads 「AI가 일하는 중 · 12분 36초」', () => {
  const now = 1_800_000_000_000;
  expect(workroomRunningLabel(now - (12 * 60 + 36) * 1000, now)).toBe('AI가 일하는 중 · 12분 36초');
});

test('a Mac clock ahead of the phone: the lead from the answer keeps the count from going negative', () => {
  const phoneNow = 1_800_000_000_000;
  // The Mac runs 90 s ahead: the running turn started 10 s ago by the Mac's clock, i.e. 80 s in the phone's future.
  const startedAt = phoneNow + 80_000;
  expect(workroomRunningElapsedMs(startedAt, phoneNow)).toBe(0); // without correction: clamped, never negative
  const lead = workroomHostClockLead([phoneNow - 3_600_000, null, startedAt], phoneNow);
  expect(lead).toBe(80_000);
  expect(workroomRunningElapsedMs(startedAt, phoneNow, lead)).toBe(0);
  // Then it ticks with the phone's clock.
  expect(workroomRunningElapsedMs(startedAt, phoneNow + 5_000, lead)).toBe(5_000);
});

test('a Mac clock behind (or equal): no lead is invented, and a negative lead is ignored', () => {
  const phoneNow = 1_800_000_000_000;
  expect(workroomHostClockLead([phoneNow - 60_000, phoneNow - 1], phoneNow)).toBe(0);
  expect(workroomHostClockLead([], phoneNow)).toBe(0);
  expect(workroomHostClockLead([null, undefined, Number.NaN], phoneNow)).toBe(0);
  expect(workroomRunningElapsedMs(phoneNow - 30_000, phoneNow, -10_000)).toBe(30_000);
});

test('the phone view keeps the per-second count out of its live region; the desktop row label stays without it', () => {
  const phone = readFileSync(new URL('../src/WorkroomPhoneConversation.tsx', import.meta.url), 'utf8');
  expect(phone).toContain(`<span role={last ? 'status' : undefined}>AI가 일하는 중</span>`);
  expect(phone).toMatch(/data-testid="workroom-conversation-elapsed"> · \{workroomElapsedText\(/);
  expect(phone).not.toContain('AI가 일하는 중입니다…');
  const timeline = readFileSync(new URL('../src/WorkroomTurnTimeline.tsx', import.meta.url), 'utf8');
  expect(timeline).toContain(`aria-label={workroomTurnSummary(turn, now)`);
  expect(timeline).toContain(`variant === 'drawer' && turns.some(turn => turn.outcome === 'running' && turn.endedAt === null)`);
});

test('M3 v5: anchored on the Mac\'s own time, a phone clock ±10 minutes off never counts long', () => {
  const hostNow = 1_800_000_000_000, startedAt = hostNow - (4 * 60 + 12) * 1000, transit = 700;
  for (const skew of [-600_000, -1, 0, 1, 600_000]) {
    // The answer was built at hostNow (Mac clock) and arrived `transit` ms later; this phone's clock reads `skew` off.
    const receivedAt = hostNow + transit + skew;
    const offset = workroomHostClockOffset(hostNow, receivedAt)!;
    expect(offset).toBe(-transit - skew);
    for (const later of [0, 1_000, 65_000]) {
      const shown = workroomAnchoredElapsedMs(startedAt, receivedAt + later, offset);
      const real = hostNow + transit + later - startedAt;
      expect(shown).toBe(real - transit); // short by the travel time only
      expect(shown).toBeLessThanOrEqual(real);
    }
    // The v4 lower bound, by contrast, counts the whole skew too long when the phone runs ahead.
    if (skew > 0) expect(workroomRunningElapsedMs(startedAt, receivedAt, workroomHostClockLead([startedAt], receivedAt))).toBeGreaterThan(hostNow + transit - startedAt);
  }
  // A Mac answer built after the turn started never shows a negative count; junk is no anchor.
  expect(workroomAnchoredElapsedMs(hostNow + 5_000, hostNow, 0)).toBe(0);
  expect(workroomHostClockOffset(Number.NaN, hostNow)).toBeNull();
  expect(workroomAnchoredElapsedMs(startedAt, Number.NaN, 0)).toBe(0);
});

test('the phone view anchors on v5 time and keeps the v4 lower bound otherwise', () => {
  const phone = readFileSync(new URL('../src/WorkroomPhoneConversation.tsx', import.meta.url), 'utf8');
  expect(phone).toContain('hostOffset !== null ? workroomAnchoredElapsedMs(turn.startedAt, now, hostOffset) : workroomRunningElapsedMs(turn.startedAt, now, hostLead)');
  expect(phone).toContain('workroomConversationIsLive(conversation) ? workroomHostClockOffset(conversation.now, receivedAt) : null');
});

test('review M3-9: the kept offset follows a clock step instead of keeping a maximum that makes every count too long', () => {
  // Slower answers measure lower: the largest of the recent readings is kept.
  let kept = workroomKeepHostClockOffset(null, 600_000);
  kept = workroomKeepHostClockOffset(kept, 599_200);
  expect(kept.offset).toBe(600_000);
  kept = workroomKeepHostClockOffset(kept, 600_150);
  expect(kept.offset).toBe(600_150);
  // This device's clock stepped forward 2 minutes: every later measurement is ~120 s lower — that replaces the old one.
  kept = workroomKeepHostClockOffset(kept, 480_100);
  expect(kept.offset).toBe(480_100);
  expect(workroomKeepHostClockOffset(workroomKeepHostClockOffset(null, 600_000), 600_000 - WORKROOM_HOST_CLOCK_STEP_MS).offset).toBe(600_000);
  for (const file of ['../src/useWorkroomLive.ts', '../src/WorkroomPhoneConversation.tsx'])
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain('workroomKeepHostClockOffset(');
});

test('re-review R10: a step of 30 s or less is followed too — the offset is the largest of the last few readings only', () => {
  let kept = workroomKeepHostClockOffset(null, 600_000);
  kept = workroomKeepHostClockOffset(kept, 599_000);
  // This device's clock steps forward 20 s: each later reading is ~20 s lower. The old maximum leaves the window.
  const offsets: number[] = [];
  for (let i = 0; i < WORKROOM_HOST_CLOCK_WINDOW; i++) { kept = workroomKeepHostClockOffset(kept, 580_000 + i * 10); offsets.push(kept.offset); }
  expect(offsets[0]).toBe(600_000);
  expect(kept.offset).toBe(580_000 + (WORKROOM_HOST_CLOCK_WINDOW - 1) * 10);
  expect(WORKROOM_HOST_CLOCK_WINDOW).toBeLessThanOrEqual(5);
  // One slow answer among fast ones never lowers it.
  kept = workroomKeepHostClockOffset(kept, kept.offset - 3_000);
  expect(kept.offset).toBe(580_000 + (WORKROOM_HOST_CLOCK_WINDOW - 1) * 10);
  // No place still promises an offset that never runs ahead of the Mac.
  expect(readFileSync(new URL('../src/workroomCompactAction.ts', import.meta.url), 'utf8')).not.toContain('never runs ahead');
});

test('round 3 S7: one fast answer then four slower ones lowers the offset, and the shown count still never goes back', () => {
  // Clocks agree; the turn started at Mac time 0; a read every 10 s while working. Read 1 took 0.3 s, reads 2-5 took 2.8 s.
  let clock = null as ReturnType<typeof workroomKeepHostClockOffset> | null;
  const kept = new Map<string, number>();
  const raw: number[] = [], shown: number[] = [];
  for (let i = 0; i < 5; i++) {
    const arrive = 10_000 * (i + 1) + (i === 0 ? 300 : 2_800);
    // Just before this answer (the offset so far), then just after it.
    const show = (now: number) => {
      if (!clock) return;
      const ms = workroomAnchoredElapsedMs(0, now, clock.offset);
      raw.push(ms);
      shown.push(workroomElapsedNeverBack(kept, 'turn@0', ms));
    };
    show(arrive - 1);
    clock = workroomKeepHostClockOffset(clock, workroomHostClockOffset(arrive - (i === 0 ? 300 : 2_800), arrive)!);
    show(arrive + 1);
  }
  // The raw count did step back (the case the review found)…
  expect(raw.some((ms, i) => i > 0 && ms < raw[i - 1]!)).toBe(true);
  // …the shown one never does.
  for (let i = 1; i < shown.length; i++) expect(shown[i]!).toBeGreaterThanOrEqual(shown[i - 1]!);
  // A new turn starts from its own count; the kept map stays small.
  expect(workroomElapsedNeverBack(kept, 'turn@60000', 1_000)).toBe(1_000);
  for (let i = 0; i < 40; i++) workroomElapsedNeverBack(kept, `t${i}`, i);
  expect(kept.size).toBeLessThanOrEqual(16);
});

test('round 3 S7: the strip and the 대화 view show the count through workroomElapsedNeverBack', () => {
  for (const file of ['../src/WorkroomLiveStrip.tsx', '../src/WorkroomPhoneConversation.tsx'])
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain('workroomElapsedNeverBack(');
});
