/**
 * One comparison key for device names (audit 2026-12-12, A-3). Every screen that asks 「is this the same name?」 — the
 * phone's 「연결한 Mac」, the rooms, the Workroom 「기기」 tabs, `@기기`, the desktop roster, the rename warning — uses this
 * function, so 「아젠투지 2호」 and 「아젠투지2호」 are the same name everywhere or nowhere.
 *
 * The key is for comparing only. Stored and shown names stay exactly as the person wrote them, and a name is never an
 * identity: two devices with the same key are still two devices (callers warn, they do not merge — the one exception is
 * written where it is made, src/RemoteFleetCard.tsx `fleetRoster`).
 *
 * Rule: Unicode NFKC (full-width 「２호」 and 「ＭＡＣ」 fold to 「2호」 and 「MAC」), every whitespace and invisible
 * zero-width character removed, lower case. `toLowerCase()` and not `toLocaleLowerCase()`: the key must be the same on
 * every device whatever its region (a Turkish-locale phone would lower 「I」 differently). Pure and browser-safe.
 */
const SEPARATORS = /[\s​-‍⁠﻿]+/gu;

export function deviceNameKey(name: unknown): string {
  if (typeof name !== 'string') return '';
  // Lower-casing can leave a sequence NFKC would fold again; the second pass makes the key stable (key(key(x)) === key(x)).
  return name.normalize('NFKC').replace(SEPARATORS, '').toLowerCase().normalize('NFKC').replace(SEPARATORS, '');
}

/** Both names are written and their keys are equal. Two empty names are not 「the same name」. */
export function sameDeviceName(a: unknown, b: unknown): boolean {
  const key = deviceNameKey(a);
  return key !== '' && key === deviceNameKey(b);
}

/** How many of these names share each key. A name with an empty key is not counted. */
export function deviceNameKeyCounts(names: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    const key = deviceNameKey(name);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** The other names whose key equals this name's, as written, without repeats. Empty when the name is alone. */
export function deviceNameTwins(name: unknown, others: Iterable<string>): string[] {
  const key = deviceNameKey(name);
  if (!key) return [];
  const twins: string[] = [];
  for (const other of others) if (deviceNameKey(other) === key && !twins.includes(other)) twins.push(other);
  return twins;
}
