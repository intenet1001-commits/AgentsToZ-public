/** The phone's unsent Workroom composer text, kept per open session for this browser tab (T11, 2026-11-30).
 *
 * iOS reclaims a backgrounded page and reloads it; the open session already came back (w11, `workroomOpenSession`), but the
 * text being typed did not. This keeps that text in sessionStorage — this tab only, gone when the tab closes — keyed by the
 * Mac (scope) and the session, for at most a day. It is only ever put back into the composer: nothing here sends, and a
 * request whose outcome is unknown is never resent (the submission recovery banner stays the only way forward).
 * Storage that throws (private mode, blocked site data) keeps nothing and never breaks the composer. */
export const WORKROOM_COMPOSER_DRAFT_PREFIX = 'portmanager-workroom-composer-draft:';
export const WORKROOM_COMPOSER_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CHARS = 20_000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function workroomComposerDraftStorage(): StorageLike | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

const keyFor = (scope: string, sessionId: string) => `${WORKROOM_COMPOSER_DRAFT_PREFIX}${scope}:${sessionId}`;

export function keepWorkroomComposerDraft(storage: StorageLike | null | undefined, scope: string, sessionId: string, text: string, now = Date.now()): void {
  if (!storage || !sessionId) return;
  try {
    if (!text.trim()) storage.removeItem(keyFor(scope, sessionId));
    else storage.setItem(keyFor(scope, sessionId), JSON.stringify({ v: 1, at: now, text: text.slice(0, MAX_CHARS) }));
  } catch { /* not kept this time */ }
}

export function readWorkroomComposerDraft(storage: StorageLike | null | undefined, scope: string, sessionId: string, now = Date.now()): string {
  if (!storage || !sessionId) return '';
  try {
    const raw = storage.getItem(keyFor(scope, sessionId));
    if (!raw) return '';
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return '';
    const { v, at, text } = parsed as { v?: unknown; at?: unknown; text?: unknown };
    if (v !== 1 || typeof at !== 'number' || typeof text !== 'string' || now - at > WORKROOM_COMPOSER_DRAFT_MAX_AGE_MS || at - now > 60_000) {
      storage.removeItem(keyFor(scope, sessionId));
      return '';
    }
    return text.slice(0, MAX_CHARS);
  } catch { return ''; }
}

/** The kept text goes the moment a submission of it is dispatched (review fix, 2026-11-30): a reload while that submission is
 * in flight must not put the already-sent text back into the composer next to an enabled send button. */
export function forgetWorkroomComposerDraft(storage: StorageLike | null | undefined, scope: string, sessionId: string): void {
  keepWorkroomComposerDraft(storage, scope, sessionId, '');
}

/** What may go back into the composer: nothing while a submission of this session is pending (or its record cannot be read —
 * it may be one), because that text may be exactly what was sent. */
export function restorableWorkroomComposerDraft(storage: StorageLike | null | undefined, scope: string, sessionId: string,
  pendingSubmission: () => unknown, now = Date.now()): string {
  try { if (pendingSubmission()) return ''; } catch { return ''; }
  return readWorkroomComposerDraft(storage, scope, sessionId, now);
}
