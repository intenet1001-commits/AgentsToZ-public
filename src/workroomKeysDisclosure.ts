/** The desktop Workroom's 「키·명령」 fold (T8, 2026-11-30): the on-screen key grid and the slash chips sit behind one
 * disclosure, closed by default, so the terminal keeps the room. The choice is remembered per browser; storage that throws
 * (private window, blocked site data) falls back to closed and never breaks the panel. */
export const WORKROOM_KEYS_OPEN_KEY = 'portmanager-workroom-keys-open';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function readWorkroomKeysOpen(storage: StorageLike | null | undefined): boolean {
  try { return storage?.getItem(WORKROOM_KEYS_OPEN_KEY) === '1'; } catch { return false; }
}

export function rememberWorkroomKeysOpen(storage: StorageLike | null | undefined, open: boolean): void {
  try { storage?.setItem(WORKROOM_KEYS_OPEN_KEY, open ? '1' : '0'); } catch { /* storage unavailable: the fold resets on reload */ }
}

/** Shown open while raw input is on: its off switch is one of the folded keys. */
export function workroomKeysShown(open: boolean, rawInput: boolean): boolean {
  return open || rawInput;
}
