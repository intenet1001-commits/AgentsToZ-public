/**
 * A Workroom entry that only selects a session — no prompt of its own — may ask to leave the new-task composer alone
 * (`keepDraft`). Selecting a conversation the phone just resumed from its history must not wipe a request the person
 * is still writing there; target and AI stay too, so that draft still starts where it was written. Anything else
 * applies as before.
 */
export function entryKeepsComposerDraft(entry: { keepDraft?: boolean; sessionId?: string; prompt?: string }, prompt: string, title: string): boolean {
  return !!entry.keepDraft && !!entry.sessionId && !entry.prompt && (prompt.trim() !== '' || title.trim() !== '');
}

/**
 * A Workroom window opened on a session that already started (openProjectTarget confirmed it, then opened the window on
 * its id) has nothing to show until its first session list answers. Showing the launcher meanwhile put a live 「작업 시작」
 * one press from a second CLI for ~1 s (desk review 3921 ⑤a/⑤b), so the window says 「세션을 불러오는 중…」 instead.
 * It waits only for the session the entry named, only while that session is still selected and not listed, and stops
 * when a list drops it (the panel deselects it), when the list fails, or after WORKROOM_ENTRY_SESSION_WAIT_MS.
 */
export const WORKROOM_ENTRY_SESSION_WAIT_MS = 8_000;
export function workroomEntrySessionLoading(input: { awaiting: string; selected: string; listed: boolean; failed: boolean }): boolean {
  return !!input.awaiting && input.awaiting === input.selected && !input.listed && !input.failed;
}
