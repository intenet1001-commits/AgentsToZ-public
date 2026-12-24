import {phoneDateTime} from './phoneTime';
import {agoText, checkedLine, readingStale} from './readingFreshness';

/**
 * 「12월 12일 12:26 확인」 on the phone, honest about its age (audit 2026-12-12, A-4). The phone's lists of what a Mac is
 * doing each end their header with when they last read that Mac. While the Mac answers, the time moves; once it stops — the
 * Mac slept, the phone lost it — the same time stayed for hours and read as the present. Past five minutes
 * (src/readingFreshness.ts) the line leads with the age, in the warning tone: 「42분 전 확인 · 12월 12일 12:26」.
 *
 * Display only. It reads nothing and starts no timer: it is redrawn whenever the page redraws, which the page's existing
 * display clock (`useLinkClock`, every 10 s while visible) already makes happen.
 */
export function phoneCheckedLine(at: number, now: number = Date.now()): {text: string; stale: boolean} {
  return checkedLine(at, now, time => phoneDateTime(time, now));
}

/** 「…에 확인한 상태입니다」 for a list kept after a failed read: the clock time, with the age in front once it is old. */
export function phoneCheckedAtWords(at: number, now: number = Date.now()): string {
  const exact = phoneDateTime(at, now);
  return readingStale(at, now) ? `${agoText(at, now)}(${exact})` : exact;
}

export function RemoteCheckedTime({at, now}: {at: number; now?: number}) {
  const line = phoneCheckedLine(at, now);
  return <span className={line.stale ? 'remote-checked-stale' : undefined} data-testid="remote-checked-at" data-stale={line.stale ? 'true' : undefined}>{line.text}</span>;
}
