/**
 * One-line previews of what was asked in a Workroom session (2026-12-01): the first line of the first and of the latest
 * request this Mac's composer sent, so the session directory, 저장된 대화 and the ⌘K finder can say what a session is
 * about. This device's browser storage only — never sent anywhere, never part of a session summary or a phone DTO, and
 * not evidence of delivery (the composer records it when it hands the request over). A phone has none and shows none.
 * Plain text, so it does not stay: a preview older than WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS is dropped the next time the
 * store is read or written, and a line sent as an answer to the CLI's question is not noted (`answering`).
 */
export const WORKROOM_REQUEST_PREVIEW_KEY = 'agentstoz-workroom-request-preview';
const MAX_SESSIONS = 64, MAX_CHARS = 120;
/** Nothing older than this stays in browser storage (the same bound as the turn log). */
export const WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

export interface WorkroomRequestPreview {first: string; last: string; at: number}
type Store = Record<string, WorkroomRequestPreview>;

/** The first non-empty line, collapsed and cut to a preview length. Pure. */
export function workroomPreviewLine(text: string): string {
  const line = text.split(/\r?\n/).map(part => part.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
  const points = [...line];
  return points.length > MAX_CHARS ? points.slice(0, MAX_CHARS - 1).join('') + '…' : line;
}

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function read(store: Storage | null, now = Date.now()): Store {
  if (!store) return {};
  try {
    const value = JSON.parse(store.getItem(WORKROOM_REQUEST_PREVIEW_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Store = {};
    for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
      const row = entry as Partial<WorkroomRequestPreview> | null;
      if (row && typeof row.first === 'string' && typeof row.last === 'string' && typeof row.at === 'number' && row.at >= now - WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS) out[id] = {first: row.first, last: row.last, at: row.at};
    }
    return out;
  } catch { return {}; }
}

/** Remembers a request the composer handed to `sessionId`. Slash commands and empty text are not requests. */
export function noteWorkroomRequest(sessionId: string, text: string, now = Date.now(), store: Storage | null = storage(), answering = false): void {
  const line = workroomPreviewLine(text);
  if (!store || !sessionId || !line || answering || /^[/$]\S*$/.test(line)) return;
  const all = read(store, now), prior = all[sessionId];
  all[sessionId] = {first: prior?.first || line, last: line, at: now};
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SESSIONS);
  try { store.setItem(WORKROOM_REQUEST_PREVIEW_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* a preview is a convenience */ }
}

/** What this device remembers of `sessionId`'s requests, or null. */
export function workroomRequestPreview(sessionId: string, store: Storage | null = storage(), now = Date.now()): WorkroomRequestPreview | null {
  return sessionId ? read(store, now)[sessionId] ?? null : null;
}

/** A directory can look up visible sessions after a single read of the bounded store. */
export function workroomRequestPreviews(store: Storage | null = storage(), now = Date.now()): ReadonlyMap<string, WorkroomRequestPreview> {
  return new Map(Object.entries(read(store, now)));
}

/** Use the usual preview unless the search needs the other line to explain the match. */
export function matchWorkroomRequest(
  metadata: string,
  preview: WorkroomRequestPreview | undefined,
  matches: (text: string) => boolean,
  preferred: 'first' | 'last' = 'first',
): {requestPreview?: string} | null {
  const primary = preview?.[preferred];
  const text = primary ? `${metadata} ${primary}` : metadata;
  if (matches(text)) return primary ? {requestPreview: primary} : {};
  const alternate = preview?.[preferred === 'first' ? 'last' : 'first'];
  return alternate && alternate !== primary && matches(`${text} ${alternate}`) ? {requestPreview: alternate} : null;
}
