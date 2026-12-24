/** Only the phone's view choice and coordinates, scoped to the exact Workroom. It stores no request or answer text. */
export const WORKROOM_CONVERSATION_READING_KEY = 'agentstoz:workroom-conversation-reading:v1';
const LIMIT = 32;
const MAX_KEY_LENGTH = 720;
const MAX_AGE = 24 * 60 * 60_000;
const MAX_OFFSET = 200_000;

type ReadingStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface WorkroomConversationAnchor {
  startedAt: number;
  index: number;
  offset: number;
}

interface Reading {
  open?: boolean;
  anchor?: WorkroomConversationAnchor | null;
}

interface StoredReading extends Reading {
  key: string;
  at: number;
}

function validAnchor(value: unknown): value is WorkroomConversationAnchor {
  if (!value || typeof value !== 'object') return false;
  const {startedAt, index, offset} = value as WorkroomConversationAnchor;
  return Number.isSafeInteger(startedAt) && startedAt >= 0 && Number.isSafeInteger(index) && index > 0 &&
    Number.isFinite(offset) && Math.abs(offset) <= MAX_OFFSET;
}

function readEntries(storage: ReadingStorage, now: number): StoredReading[] {
  const raw = storage.getItem(WORKROOM_CONVERSATION_READING_KEY);
  if (!raw || raw.length > 65_536) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(-LIMIT).flatMap((item): StoredReading[] => {
    if (!item || typeof item !== 'object' || typeof item.key !== 'string' || !item.key ||
      item.key.length > MAX_KEY_LENGTH || !Number.isFinite(item.at) || item.at > now + 60_000 || now - item.at > MAX_AGE)
      return [];
    return [{key: item.key, at: item.at,
      ...(typeof item.open === 'boolean' ? {open: item.open} : {}),
      ...(item.anchor === null || validAnchor(item.anchor) ? {anchor: item.anchor} : {}),
    }];
  });
}

export function workroomConversationReading(storage: ReadingStorage | null, key: string, now = Date.now()): Reading | undefined {
  if (!storage || !key) return;
  try { return readEntries(storage, now).findLast(item => item.key === key); }
  catch { return; }
}

export function rememberWorkroomConversationReading(storage: ReadingStorage | null, key: string, change: Reading, now = Date.now()): void {
  if (!storage || !key || key.length > MAX_KEY_LENGTH) return;
  try {
    let entries: StoredReading[];
    try { entries = readEntries(storage, now); } catch { entries = []; }
    const previous = entries.findLast(item => item.key === key);
    const next = {...previous, ...change, key, at: now};
    const remaining = entries.filter(item => item.key !== key).slice(-(LIMIT - 1));
    storage.setItem(WORKROOM_CONVERSATION_READING_KEY, JSON.stringify([...remaining, next]));
  } catch { /* Device storage can be restricted. In-memory reading still works. */ }
}
