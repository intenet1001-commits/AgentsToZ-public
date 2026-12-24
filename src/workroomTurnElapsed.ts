/**
 * How long the running turn has been going, ticking on the viewer's own clock (2026-12-05, phone UX quick win 1). Orca's
 * phone shows 「Working for 12m 36s」 during a long turn; ours showed only 「AI가 일하는 중입니다…」. Pure; browser-safe.
 *
 * The turn's start is a Mac timestamp; the phone ticks with its own clock. No Workroom answer carries the Mac's current time
 * (the turns DTO is fixed — adding a key would break older phones), so the only correction available is a lower bound:
 * every timestamp in an answer was at or before the Mac's «now» when it answered, so the Mac's clock leads the phone's by at
 * least `max(timestamps) − receivedAt`. When the Mac runs ahead this keeps the count from going negative or standing still;
 * when the Mac runs behind, nothing in the answer can tell, and the count is that much too long. It is never negative.
 *
 * M3 (2026-12-05): a `workroom.turns.v5` answer carries the Mac's own `now`. Then the count is anchored on it: the Mac's
 * clock minus this device's at arrival (`workroomHostClockOffset`, signed), so the turn shows `now − startedAt` on arrival
 * and ticks on this device from there. While the two clocks keep their difference — whichever way and however far they
 * disagree — the only error is the time the answer spent travelling, and it makes the count shorter. A clock step while
 * watching (this device's forward, or the Mac's back) makes it longer: by the step until the next reading, and after a step
 * of 30 s or less by up to that step for up to 4 readings (`workroomKeepHostClockOffset`, re-review R10). A shown count
 * never goes back (`workroomElapsedNeverBack`, round 3 S7), so one shown too long stands still until the real count
 * passes it. v4 and older keep the lower bound above.
 */

/** «45초», «12분 36초», «1시간 4분». Seconds are shown under an hour, so a ticking count never jumps a column. */
export function workroomElapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(Number.isFinite(ms) ? ms / 1000 : 0));
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return h ? `${h}시간 ${m}분` : m ? `${m}분 ${s}초` : `${s}초`;
}

/**
 * The least the Mac's clock leads this device's, from one answer: its newest timestamp minus when the answer arrived here.
 * 0 when the answer says nothing (no timestamp newer than the arrival).
 */
export function workroomHostClockLead(timestamps: readonly (number | null | undefined)[], receivedAt: number): number {
  let newest = -Infinity;
  for (const at of timestamps) if (typeof at === 'number' && Number.isFinite(at) && at > newest) newest = at;
  return Number.isFinite(newest) && Number.isFinite(receivedAt) ? Math.max(0, newest - receivedAt) : 0;
}

/** Elapsed ms of a turn that started at `startedAt` (Mac clock), seen at `now` (this device) with `hostLead` ms of correction. */
export function workroomRunningElapsedMs(startedAt: number, now: number, hostLead = 0): number {
  const elapsed = now + Math.max(0, hostLead) - startedAt;
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}

/** «AI가 일하는 중 · 12분 36초». */
export function workroomRunningLabel(startedAt: number, now: number, hostLead = 0): string {
  return `AI가 일하는 중 · ${workroomElapsedText(workroomRunningElapsedMs(startedAt, now, hostLead))}`;
}

/**
 * v5: the Mac's clock minus this device's, from one answer's `now` and the moment it arrived here (signed). It is short of
 * the real difference by the answer's travel time, so a count built on it is not too long until a clock steps (the kept
 * offset can then run ahead for a few readings, `workroomKeepHostClockOffset`). Null for junk.
 */
export function workroomHostClockOffset(hostNow: number, receivedAt: number): number | null {
  const offset = hostNow - receivedAt;
  return Number.isFinite(offset) ? offset : null;
}

/** A measurement this much lower than the kept offset is taken as a clock step at once (review M3-9). */
export const WORKROOM_HOST_CLOCK_STEP_MS = 30_000;
/** The offset is the largest of this many latest measurements (re-review R10). */
export const WORKROOM_HOST_CLOCK_WINDOW = 4;

/** The kept offset (`offset`) and the latest measurements it is the largest of. */
export type WorkroomHostClock = {recent: number[]; offset: number};

/**
 * Fold one measurement into the kept offset. The largest of the latest WORKROOM_HOST_CLOCK_WINDOW measurements lost the
 * least time in transit, so it is kept: one slow answer never lowers it. A clock step (this device's forward, or the Mac's
 * back) lowers every later measurement: one more than WORKROOM_HOST_CLOCK_STEP_MS lower replaces the window at once (review
 * M3-9); a smaller one leaves the window within WORKROOM_HOST_CLOCK_WINDOW readings (re-review R10). Until then the offset
 * runs ahead of the Mac by at most that step (≤ 30 s), so a count can be that much too long for those few readings. A
 * reply held longer than 30 s (the relay keeps an action minutes) can make it too low: that errs short and the next
 * readings correct it.
 */
export function workroomKeepHostClockOffset(kept: WorkroomHostClock | null, measured: number): WorkroomHostClock {
  const recent = kept === null || measured < kept.offset - WORKROOM_HOST_CLOCK_STEP_MS ? [measured] : [...kept.recent, measured].slice(-WORKROOM_HOST_CLOCK_WINDOW);
  return {recent, offset: Math.max(...recent)};
}

/** How many turns' shown counts are kept (the strip shows one, the 대화 view at most a few running ones). */
const NEVER_BACK_KEPT = 16;

/**
 * The count a running turn shows never goes back (round 3 S7). The kept offset can drop without a clock step — the fastest
 * answer leaves the window and slower ones follow — and the raw count would then tick back by that much. The shown count
 * stands still instead until the raw one passes it. `kept`: the largest count shown per turn (`key`), owned by the view.
 */
export function workroomElapsedNeverBack(kept: Map<string, number>, key: string, ms: number): number {
  const shown = Math.max(kept.get(key) ?? 0, ms);
  kept.delete(key);
  kept.set(key, shown);
  if (kept.size > NEVER_BACK_KEPT) kept.delete(kept.keys().next().value!);
  return shown;
}

/** Elapsed ms of a turn that started at `startedAt` (Mac clock), seen at `now` (this device) with a v5 `offset`. */
export function workroomAnchoredElapsedMs(startedAt: number, now: number, offset: number): number {
  const elapsed = now + offset - startedAt;
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
}
