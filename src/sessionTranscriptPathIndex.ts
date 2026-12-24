/**
 * A time-boxed index of session id → transcript path, with a bounded "look again" for a miss.
 *
 * A lookup that misses asks for a forced rescan, because the transcript may have appeared after the last scan.
 * One forced rescan answers every miss that follows it for `forcedMinGapMs`: the folder cannot tell the second
 * caller anything it did not tell the first a moment ago. Without that bound one context snapshot rescanned the
 * whole folder once per row whose transcript is older than the index keeps (measured 2026-11-24 on a Mac with
 * 3,324 transcripts: 57 rescans, about 1.3 s of synchronous work in every snapshot — the phone's 「에이전트」 list
 * and the desktop's five-second context poll both paid it, and nothing else on the sidecar ran meanwhile).
 *
 * Only paths are kept. What a transcript says is read, stamped and cached by the caller.
 */
export interface SessionTranscriptPathIndexOptions {
  /** Walk the folder and return the paths to keep, or null when it could not be read (the last index stays). */
  scan: () => Map<string, string> | null;
  /** How long an index answers ordinary lookups. */
  ttlMs: number;
  /** How long one rescan — successful or not — answers the forced lookups that follow it. */
  forcedMinGapMs: number;
  now?: () => number;
}

export interface SessionTranscriptPathIndex {
  /** The index, rescanned when it is older than the TTL — or, with `force`, older than the forced gap. */
  current(force?: boolean): Map<string, string>;
  /** One session's path: the index first, then one bounded forced rescan for a miss. */
  find(sessionId: string): string | undefined;
}

export function createSessionTranscriptPathIndex(options: SessionTranscriptPathIndexOptions): SessionTranscriptPathIndex {
  const now = options.now ?? Date.now;
  let paths = new Map<string, string>();
  let indexedAt: number | null = null;
  let scannedAt: number | null = null;
  // A clock that went backwards must not keep an old index for the length of the jump.
  const within = (since: number | null, at: number, limit: number) => since !== null && at >= since && at - since < limit;
  const current = (force = false): Map<string, string> => {
    const at = now();
    // The last attempt — even a failed one — answers everything for the forced gap; after it an ordinary lookup
    // still reuses a good index for the TTL.
    if (within(scannedAt, at, options.forcedMinGapMs) || (!force && within(indexedAt, at, options.ttlMs))) return paths;
    scannedAt = at;
    const scanned = options.scan();
    if (!scanned) return paths;
    paths = scanned;
    indexedAt = at;
    return paths;
  };
  return {current, find: sessionId => current().get(sessionId) ?? current(true).get(sessionId)};
}
