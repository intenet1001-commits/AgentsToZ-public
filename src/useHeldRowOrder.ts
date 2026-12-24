import {useEffect, useRef, useState} from 'react';
import {holdRowOrder} from './remoteWorkroomActivity';

/** After the finger lifts, the order stays put this long: the click (and a quick second tap) lands where it aimed. */
export const ROW_ORDER_HOLD_MS = 1_000;
/** A press whose release never reaches the list (a mouse let go outside it) stops holding after this. */
export const ROW_ORDER_HOLD_MAX_MS = 10_000;

/**
 * The phone's state-ordered session rows (overview, home feed): while a pointer is down on the list, and for
 * ROW_ORDER_HOLD_MS after it lifts or the gesture turns into a scroll, the rows keep the order they had when it touched
 * (src/remoteWorkroomActivity.ts holdRowOrder). Spread `handlers` on the list's container. Rows are never hidden or added
 * late by this — only their places wait.
 */
export function useHeldRowOrder<T extends {id: string}>(rows: readonly T[]): {rows: readonly T[]; handlers: {onPointerDown: () => void; onPointerUp: () => void; onPointerCancel: () => void}} {
  const [held, setHeld] = useState(false);
  const shown = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const out = held ? holdRowOrder(shown.current, rows) : rows;
  shown.current = out.map(row => row.id);
  const unholdAfter = (ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => { timer.current = undefined; setHeld(false); }, ms); };
  const hold = () => { unholdAfter(ROW_ORDER_HOLD_MAX_MS); setHeld(true); };
  const release = () => unholdAfter(ROW_ORDER_HOLD_MS);
  return {rows: out, handlers: {onPointerDown: hold, onPointerUp: release, onPointerCancel: release}};
}
