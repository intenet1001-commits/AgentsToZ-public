import {useEffect, useRef, useState} from 'react';

/**
 * Which keys' flags have been true, without a break, for at least `delayMs`. `since` remembers when each flag turned
 * true and is updated in place (a false flag, or a key that is gone, forgets it). `nextAt` is the earliest moment a
 * flag still waiting would cross the line, or null when none is waiting.
 *
 * The phone's Mac chip said 「요청 중」 for every request it counted as the person's (iPhone QA 2026-11-10: on opening
 * 원격 작업 it showed beside a connected Mac for 0.6–4.8 s, 4 runs in 10 for most of the first 5 s). A request that is
 * answered within the delay never shows it; one that is still waiting does, from then on.
 */
export function sustainedFlags(since: Map<string, number>, flags: Iterable<readonly [string, boolean]>, now: number, delayMs: number): {shown: Set<string>; nextAt: number | null} {
  const shown = new Set<string>(), present = new Set<string>();
  let nextAt: number | null = null;
  for (const [key, on] of flags) {
    present.add(key);
    if (!on) { since.delete(key); continue; }
    const start = since.get(key) ?? now;
    since.set(key, start);
    if (now - start >= delayMs) shown.add(key);
    else nextAt = nextAt === null ? start + delayMs : Math.min(nextAt, start + delayMs);
  }
  for (const key of [...since.keys()]) if (!present.has(key)) since.delete(key);
  return {shown, nextAt};
}

/** How long a request may run before the Mac chip says 「요청 중」: about two result polls of the relay (1 s each). */
export const REQUESTING_BADGE_DELAY_MS = 2_000;

/** `sustainedFlags` for a component: re-renders once when a waiting flag crosses the line. */
export function useSustainedFlags(flags: readonly (readonly [string, boolean])[], delayMs: number): ReadonlySet<string> {
  const since = useRef(new Map<string, number>());
  const [, wake] = useState(0);
  const {shown, nextAt} = sustainedFlags(since.current, flags, Date.now(), delayMs);
  useEffect(() => {
    if (nextAt === null) return;
    const timer = setTimeout(() => wake(value => value + 1), Math.max(0, nextAt - Date.now()) + 16);
    return () => clearTimeout(timer);
  }, [nextAt]);
  return shown;
}
