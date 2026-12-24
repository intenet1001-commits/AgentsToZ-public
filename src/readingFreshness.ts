/**
 * How old a reading of another device is, said on the screen (audit 2026-12-12, A-4).
 *
 * A line like 「12:26 확인」 is true when it is written and reads as 「now」 for as long as it stays. Wherever this app shows
 * when it last read another device, a reading older than READING_STALE_MS is shown by its age — 「42분 전 확인」 — in the
 * warning tone, with the clock time kept beside it. Nothing is read to make this line: it is arithmetic on a time the
 * screen already holds, redrawn by a clock the screen already has (no new poll, no relay read — docs/claude/remote-relay.md).
 *
 * The bound is five minutes: the same line the phone already draws for a directly connected Mac that went quiet
 * (`hostSilentLong`, 「5분 넘게 조용합니다」 — src/remote-control-portal-main.tsx). A reading that old may describe a Mac
 * that has since slept, so it is no longer said as the present. Pure and browser-safe.
 */
export const READING_STALE_MS = 5 * 60_000;

/** 「방금」, 「7분 전」, 「3시간 전」, 「2일 전」. Relative, so it reads the same in every time zone. A clock that ran backwards is 「방금」. */
export function agoText(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / (24 * 60))}일 전`;
}

/** Whether a reading taken at `at` is too old to be shown as the present. An unreadable time is not called stale. */
export function readingStale(at: number | null | undefined, now: number): boolean {
  return typeof at === 'number' && Number.isFinite(at) && now - at > READING_STALE_MS;
}

export interface CheckedLine { text: string; stale: boolean }
/**
 * The 「확인」 line of a reading. Fresh: 「<clock> 확인」, as before. Stale: 「42분 전 확인 · <clock>」 — the age first, because
 * the age is the news. `clock` is the caller's own time format (the phone and the desktop each keep theirs).
 */
export function checkedLine(at: number, now: number, clock: (at: number) => string): CheckedLine {
  const exact = clock(at);
  if (!readingStale(at, now)) return {text: `${exact} 확인`, stale: false};
  return {text: `${agoText(at, now)} 확인${exact ? ` · ${exact}` : ''}`, stale: true};
}

/** 「 (42분 전)」 after a value read that long ago, or '' while the reading is fresh — a count from an old reading is not the count now. */
export function staleSuffix(at: number | null | undefined, now: number): string {
  return readingStale(at, now) ? ` (${agoText(at as number, now)})` : '';
}

/**
 * The desktop's 「확인 <clock>」 line, which puts the word first. Fresh or never read: 「확인 <clock>」, as before (the caller's
 * `clock` says what an unread device shows). Stale: 「12분 전 확인 · <clock>」.
 */
export function observedLine(at: number | null, now: number, clock: (at: number | null) => string): CheckedLine {
  if (readingStale(at, now)) return {text: `${agoText(at as number, now)} 확인 · ${clock(at)}`, stale: true};
  return {text: `확인 ${clock(at)}`, stale: false};
}
