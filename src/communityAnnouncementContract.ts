/**
 * What every surface that shows community announcements reads and checks (2026-11-15).
 *
 * The Mac's rooms window and banner read this through the app's dialogue route; 3호's phone screen and 2호's Windows
 * receiver have their own transports but must accept and refuse the same answers. The canonical examples live in
 * tests/fixtures/community-announcements.v1.json, and tests/community-announcement-contract.test.ts holds this module to
 * them — check another implementation against that file rather than copying these functions.
 *
 * The rules the answers carry:
 * - One recipient per other joined device (its OPS endpoint first), offline and Windows devices included. The list of
 *   recipients is fixed when the announcement is stored.
 * - Only a person's 「확인」 on that device records a receipt. Confirming again returns the first `confirmedAt`.
 * - A device that reconnects reads what it has not confirmed, oldest first, for 30 days and at most 10 at a time.
 * - A send whose answer was lost is resent with the **same** requestId and text; the server returns the first receipt.
 */
export const COMMUNITY_ANNOUNCEMENT_CONTRACT_VERSION = 1;
export const COMMUNITY_ANNOUNCEMENT_RETENTION_DAYS = 30;
export const COMMUNITY_ANNOUNCEMENT_PENDING_LIMIT = 10;
export const COMMUNITY_ANNOUNCEMENT_SENT_LIMIT = 10;

export interface PendingAnnouncement {roomId: string; seq: number; text: string; from: string; createdAt: string}
export interface AnnouncementRecipient {participantId: string; name: string; confirmedAt: string | null}
export interface SentAnnouncement {seq: number; text: string; createdAt: string; recipients: AnnouncementRecipient[]}
export interface AnnouncementInbox {inside: boolean; pending: PendingAnnouncement[]; sent: SentAnnouncement[]}
export interface AnnouncementConfirmation {roomId: string; seq: number; confirmedAt: string}
export interface AnnouncementReceipt {roomId: string; seq: number; recipientCount: number}

/** Refusals the database gives for announcements, and what a person reads for each. */
export const COMMUNITY_ANNOUNCEMENT_REFUSALS: Readonly<Record<string, string>> = {
  AGENT_DIALOGUE_ANNOUNCEMENT_NO_RECIPIENTS: '커뮤니티에 참여한 다른 기기가 없습니다.',
  AGENT_DIALOGUE_ANNOUNCEMENT_COMMUNITY_ONLY: '공지는 커뮤니티 전체방에서만 보낼 수 있습니다.',
  AGENT_DIALOGUE_ANNOUNCEMENT_UNAVAILABLE: '이 기기에 온 공지가 아니거나 30일이 지나 확인할 수 없습니다. 목록을 다시 불러오세요.',
  AGENT_DIALOGUE_COMMUNITY_OUTSIDE: '이 기기가 커뮤니티에 먼저 입장해야 합니다.',
};
/** The person-readable text for a refusal code found in an error message, or null when it is not one of them. */
export function announcementRefusal(message: string): string | null {
  for (const [code, text] of Object.entries(COMMUNITY_ANNOUNCEMENT_REFUSALS)) if (message.includes(code)) return text;
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT_BYTES = 4000;
const bytes = (text: string) => new TextEncoder().encode(text).length;
function fail(field: string): never {
  throw new Error(`공지 응답을 확인하지 못했습니다(${field}).`);
}
const record = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field);
const uuid = (value: unknown, field: string) => typeof value === 'string' && UUID.test(value) ? value : fail(field);
const seq = (value: unknown, field: string) => Number.isSafeInteger(value) && Number(value) >= 1 ? Number(value) : fail(field);
const count = (value: unknown, field: string) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : fail(field);
const time = (value: unknown, field: string) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : fail(field);
const text = (value: unknown, field: string) =>
  typeof value === 'string' && value.length > 0 && bytes(value) <= MAX_TEXT_BYTES ? value : fail(field);
const name = (value: unknown, field: string) => typeof value === 'string' && value.length <= 200 ? value : fail(field);
function list(value: unknown, field: string, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) fail(field);
  return value;
}

/**
 * The `announcement-list` answer. Extra keys are ignored (a newer database may add some); a missing or malformed
 * field rejects the whole answer, so a screen never shows a half-read announcement as confirmable.
 */
export function normalizeAnnouncementInbox(raw: unknown): AnnouncementInbox {
  const value = record(raw, 'answer');
  if (typeof value.inside !== 'boolean') fail('inside');
  const pending = list(value.pending, 'pending', COMMUNITY_ANNOUNCEMENT_PENDING_LIMIT).map((item, i) => {
    const row = record(item, `pending.${i}`);
    return {roomId: uuid(row.roomId, `pending.${i}.roomId`), seq: seq(row.seq, `pending.${i}.seq`),
      text: text(row.text, `pending.${i}.text`), from: name(row.from, `pending.${i}.from`),
      createdAt: time(row.createdAt, `pending.${i}.createdAt`)};
  });
  const sent = list(value.sent, 'sent', COMMUNITY_ANNOUNCEMENT_SENT_LIMIT).map((item, i) => {
    const row = record(item, `sent.${i}`);
    const recipients = list(row.recipients, `sent.${i}.recipients`, 64).map((entry, j) => {
      const device = record(entry, `sent.${i}.recipients.${j}`);
      return {participantId: uuid(device.participantId, `sent.${i}.recipients.${j}.participantId`),
        name: name(device.name, `sent.${i}.recipients.${j}.name`),
        confirmedAt: device.confirmedAt === null ? null : time(device.confirmedAt, `sent.${i}.recipients.${j}.confirmedAt`)};
    });
    return {seq: seq(row.seq, `sent.${i}.seq`), text: text(row.text, `sent.${i}.text`),
      createdAt: time(row.createdAt, `sent.${i}.createdAt`), recipients};
  });
  if (!value.inside && (pending.length || sent.length)) fail('inside');
  return {inside: value.inside, pending, sent};
}

/** The `announcement-confirm` answer for exactly the announcement that was confirmed. */
export function normalizeAnnouncementConfirmation(raw: unknown, notice: {roomId: string; seq: number}): AnnouncementConfirmation {
  const value = record(raw, 'answer');
  if (value.confirmed !== true) fail('confirmed');
  const roomId = uuid(value.roomId, 'roomId'), number = seq(value.seq, 'seq');
  if (roomId !== notice.roomId || number !== notice.seq) fail('announcement');
  return {roomId, seq: number, confirmedAt: time(value.confirmedAt, 'confirmedAt')};
}

/** The `announcement-send` answer: stored, with how many devices it was addressed to. A resend returns the same. */
export function normalizeAnnouncementReceipt(raw: unknown): AnnouncementReceipt {
  const value = record(raw, 'answer');
  return {roomId: uuid(value.roomId, 'roomId'), seq: seq(value.seq, 'seq'), recipientCount: count(value.recipientCount, 'recipientCount')};
}

/** A send whose answer this Mac has not seen. Kept so a reopened window resends it with the same ID instead of a new one. */
export interface UnresolvedAnnouncementSend {id: string; text: string; at: number}
export const UNRESOLVED_ANNOUNCEMENT_KEY = 'agentstoz.rooms.announcement-unresolved.v1';
export function readUnresolvedAnnouncementSend(storage: Pick<Storage, 'getItem'> | null): UnresolvedAnnouncementSend | null {
  try {
    const value = JSON.parse(storage?.getItem(UNRESOLVED_ANNOUNCEMENT_KEY) ?? 'null');
    if (!value || typeof value.id !== 'string' || !UUID.test(value.id) || typeof value.text !== 'string' || !value.text.trim()
      || bytes(value.text) > MAX_TEXT_BYTES || !Number.isFinite(value.at)) return null;
    return {id: value.id, text: value.text, at: value.at};
  } catch {
    return null;
  }
}
export function writeUnresolvedAnnouncementSend(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, send: UnresolvedAnnouncementSend | null) {
  try {
    if (send) storage?.setItem(UNRESOLVED_ANNOUNCEMENT_KEY, JSON.stringify(send));
    else storage?.removeItem(UNRESOLVED_ANNOUNCEMENT_KEY);
  } catch {
    /* Storage can be unavailable; the open window still keeps the ID in memory. */
  }
}
/** The ID to send `text` under: the unresolved one when the text is the same, otherwise a fresh one. */
export function announcementSendId(unresolved: UnresolvedAnnouncementSend | null, text: string, fresh: () => string): string {
  return unresolved && unresolved.text === text ? unresolved.id : fresh();
}
