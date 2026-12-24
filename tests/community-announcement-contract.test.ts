import {describe, expect, test} from 'bun:test';
import fixtures from './fixtures/community-announcements.v1.json';
import {
  COMMUNITY_ANNOUNCEMENT_CONTRACT_VERSION,
  COMMUNITY_ANNOUNCEMENT_REFUSALS,
  UNRESOLVED_ANNOUNCEMENT_KEY,
  announcementRefusal,
  announcementSendId,
  normalizeAnnouncementConfirmation,
  normalizeAnnouncementInbox,
  normalizeAnnouncementReceipt,
  readUnresolvedAnnouncementSend,
  writeUnresolvedAnnouncementSend,
} from '../src/communityAnnouncementContract';

type Case = {operation: string; answer: unknown; notice?: {roomId: string; seq: number}};
const read = (item: Case) => item.operation === 'announcement-list' ? normalizeAnnouncementInbox(item.answer)
  : item.operation === 'announcement-confirm' ? normalizeAnnouncementConfirmation(item.answer, item.notice!)
  : normalizeAnnouncementReceipt(item.answer);

describe('community announcement contract (shared fixture for Mac, phone and Windows)', () => {
  test('the fixture is the contract version this module reads', () => {
    expect(fixtures.contractVersion).toBe(COMMUNITY_ANNOUNCEMENT_CONTRACT_VERSION);
    expect(Object.keys(fixtures.accept).length).toBeGreaterThan(4);
    expect(Object.keys(fixtures.refuse).length).toBeGreaterThan(6);
  });

  for (const [name, item] of Object.entries(fixtures.accept as Record<string, Case>)) {
    test(`accepts ${name}`, () => expect(() => read(item)).not.toThrow());
  }
  for (const [name, item] of Object.entries(fixtures.refuse as Record<string, Case>)) {
    test(`refuses ${name}`, () => expect(() => read(item)).toThrow('공지 응답을 확인하지 못했습니다'));
  }

  test('a reconnected device reads its unconfirmed announcements oldest first, unchanged', () => {
    const inbox = normalizeAnnouncementInbox(fixtures.accept['list-inbox-after-reconnect'].answer);
    expect(inbox.pending.map(item => item.seq)).toEqual([100, 104]);
    expect(inbox.pending[1]!.text).toBe('리셋이 끝났습니다.\n개선 작업을 이어갑니다.');
    expect(inbox.sent).toEqual([]);
  });

  test('the sender sees each device once with its own confirmation, and extra keys are dropped', () => {
    const inbox = normalizeAnnouncementInbox(fixtures.accept['list-sender-with-receipts'].answer);
    expect(inbox.sent[0]!.recipients.map(device => [device.name, device.confirmedAt])).toEqual([
      ['2호', null], ['3호', '2026-11-15T00:31:12.345Z'],
    ]);
    expect(normalizeAnnouncementInbox(fixtures.accept['list-with-unknown-extra-key'].answer)).toEqual({inside: true, pending: [], sent: []});
  });

  test('every refusal code the database raises has a sentence, found inside any error message', () => {
    expect(Object.keys(COMMUNITY_ANNOUNCEMENT_REFUSALS).sort()).toEqual([...fixtures.refusalCodes].sort());
    for (const code of fixtures.refusalCodes) {
      expect(announcementRefusal(`Supabase RPC failed: ${code} (P0001)`)).toBe(COMMUNITY_ANNOUNCEMENT_REFUSALS[code] ?? 'missing');
    }
    expect(announcementRefusal('fetch failed')).toBeNull();
  });

  test('a send with a lost answer keeps its request ID across a reopened window, for the same text only', () => {
    const items = new Map<string, string>();
    const storage = {getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key)};
    const {requestId, text} = fixtures.requests['announcement-send'];
    writeUnresolvedAnnouncementSend(storage, {id: requestId, text, at: 1});
    const reopened = readUnresolvedAnnouncementSend(storage);
    expect(reopened).toEqual({id: requestId, text, at: 1});
    expect(announcementSendId(reopened, text, () => 'fresh')).toBe(requestId);
    expect(announcementSendId(reopened, `${text} 수정`, () => 'fresh')).toBe('fresh');
    writeUnresolvedAnnouncementSend(storage, null);
    expect(readUnresolvedAnnouncementSend(storage)).toBeNull();

    for (const broken of ['{', JSON.stringify({id: 'not-a-uuid', text, at: 1}), JSON.stringify({id: requestId, text: ' ', at: 1})]) {
      items.set(UNRESOLVED_ANNOUNCEMENT_KEY, broken);
      expect(readUnresolvedAnnouncementSend(storage)).toBeNull();
    }
    const throwing = {getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); }};
    expect(readUnresolvedAnnouncementSend(throwing)).toBeNull();
    expect(() => writeUnresolvedAnnouncementSend(throwing, {id: requestId, text, at: 1})).not.toThrow();
  });
});
