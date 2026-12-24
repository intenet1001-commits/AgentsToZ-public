/**
 * The Mac's answer to `push.identity` (journey ④): this Mac's AgentsToZ Screen fingerprint — the same lowercase hex
 * SHA-256 the screen-push relay names a Workroom notice's Mac by — or null without a Screen build. The read spawns the
 * Screen binary, so it is shared and cached: one read at a time, a found value for five minutes, nothing for thirty
 * seconds. It never throws: a failed read is null (the phone then binds nothing and keeps today's notice).
 */
export const WORKROOM_PUSH_IDENTITY_TTL_MS = 300_000;
export const WORKROOM_PUSH_IDENTITY_MISS_TTL_MS = 30_000;

export function createWorkroomPushIdentity(read: () => Promise<string | null>, now: () => number = Date.now): {read(): Promise<string | null>} {
  let cached: {value: string | null; until: number} | null = null;
  let inFlight: Promise<string | null> | null = null;
  return {
    read() {
      if (cached && now() < cached.until) return Promise.resolve(cached.value);
      if (inFlight) return inFlight;
      inFlight = (async () => {
        let value: string | null = null;
        try {
          const raw = await read();
          value = typeof raw === 'string' && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
        } catch { value = null; }
        cached = {value, until: now() + (value ? WORKROOM_PUSH_IDENTITY_TTL_MS : WORKROOM_PUSH_IDENTITY_MISS_TTL_MS)};
        return value;
      })().finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}
