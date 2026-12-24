import {useEffect, useState} from 'react';

/**
 * `Date.now()`, renewed every second while `active` — for a live elapsed count. Off (no timer) otherwise, so a view with
 * nothing running costs nothing. It ticks in the page only: it never asks the Mac for anything.
 */
export function useWorkroomSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
