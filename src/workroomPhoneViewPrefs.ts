/** Per-device choices of the phone's full-screen Workroom session (T5·T10, 2026-11-30). They live in this browser only —
 * nothing is sent to the Mac, and storage that throws (private window, blocked site data) falls back to the default and
 * never breaks the view. */
export const WORKROOM_READABLE_MODE_KEY = 'portmanager-workroom-readable-mode';
export const WORKROOM_PHONE_KEYS_HIDDEN_KEY = 'portmanager-workroom-phone-keys-hidden';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function workroomPhoneStorage(): StorageLike | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** 읽기 보기 is the default on a remote Workroom (unchanged since w11); 원본 터미널 once chosen is remembered. */
export function readWorkroomReadablePreferred(storage: StorageLike | null | undefined): boolean {
  try { return storage?.getItem(WORKROOM_READABLE_MODE_KEY) !== 'raw'; } catch { return true; }
}

export function rememberWorkroomReadablePreferred(storage: StorageLike | null | undefined, readable: boolean): void {
  try { storage?.setItem(WORKROOM_READABLE_MODE_KEY, readable ? 'reading' : 'raw'); } catch { /* not remembered this time */ }
}

/** 「마지막 답만」 or 「전체」 inside 읽기 보기 (mission 7, 2026-12-01). An explicit choice is kept on this device. */
export const WORKROOM_READABLE_SCOPE_KEY = 'portmanager-workroom-readable-scope';
export type WorkroomReadableScope = 'last' | 'all';

/** The person's explicit choice, or null when there is none (or storage cannot be read). */
export function readWorkroomReadableScopeChoice(storage: StorageLike | null | undefined): WorkroomReadableScope | null {
  try { const value = storage?.getItem(WORKROOM_READABLE_SCOPE_KEY); return value === 'last' || value === 'all' ? value : null; } catch { return null; }
}

export function rememberWorkroomReadableScope(storage: StorageLike | null | undefined, scope: WorkroomReadableScope): void {
  try { storage?.setItem(WORKROOM_READABLE_SCOPE_KEY, scope); } catch { /* not remembered this time */ }
}

/** Without a choice the default comes from the session the phone already holds: Claude Code and Codex draw a reply block
 * the phone can find (src/workroomLastReply.ts), so they open on the last reply; any other CLI opens on the whole view. */
export function workroomReadableScope(choice: WorkroomReadableScope | null, agent: string | undefined): WorkroomReadableScope {
  return choice ?? (agent === 'claude' || agent === 'codex' ? 'last' : 'all');
}

/** The key row under the phone composer is folded unless the person opened it with 「⌨︎ 키」 (uxp-pa, 2026-12-01: folded by
 * default — it shows by itself while a session waits for an answer, see `workroomPhoneKeysShown`). */
export function readWorkroomPhoneKeysHidden(storage: StorageLike | null | undefined): boolean {
  try { return storage?.getItem(WORKROOM_PHONE_KEYS_HIDDEN_KEY) !== '0'; } catch { return true; }
}

export function rememberWorkroomPhoneKeysHidden(storage: StorageLike | null | undefined, hidden: boolean): void {
  try { storage?.setItem(WORKROOM_PHONE_KEYS_HIDDEN_KEY, hidden ? '1' : '0'); } catch { /* not remembered this time */ }
}

/** Folded keys come back by themselves while they are the way to answer: a question on screen (응답 필요) or direct input
 * (its off switch is one of the keys). */
export function workroomPhoneKeysShown(hidden: boolean, opts: { needsAnswer: boolean; rawInput: boolean }): boolean {
  return !hidden || opts.needsAnswer || opts.rawInput;
}
