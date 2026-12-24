import {expect, test} from 'bun:test';
import {rememberWorkroomConversationReading, workroomConversationReading, WORKROOM_CONVERSATION_READING_KEY} from '../src/workroomConversationReading';

function browserStorage() {
  const values = new Map<string, string>();
  return {getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }};
}

test('a remembered choice and reading coordinate restore in their exact Workroom only', () => {
  const storage = browserStorage();
  const room = JSON.stringify(['mac-a', 'project-a', 'same-session']);
  const otherMac = JSON.stringify(['mac-b', 'project-a', 'same-session']);
  const otherProject = JSON.stringify(['mac-a', 'project-b', 'same-session']);
  const anchor = {startedAt: 50_000, index: 6, offset: 35};
  rememberWorkroomConversationReading(storage, room, {open: true}, 51_000);
  rememberWorkroomConversationReading(storage, otherMac, {open: true, anchor: null}, 51_001);
  rememberWorkroomConversationReading(storage, room, {anchor}, 51_002);
  expect(workroomConversationReading(storage, room, 51_003)).toMatchObject({open: true, anchor});
  expect(workroomConversationReading(storage, otherMac, 51_003)).toMatchObject({open: true, anchor: null});
  expect(workroomConversationReading(storage, otherProject, 51_003)).toBeUndefined();
  rememberWorkroomConversationReading(storage, room, {open: false}, 51_004);
  expect(workroomConversationReading(storage, room, 51_005)).toMatchObject({open: false, anchor});
});

test('reading records are bounded and corrupt, expired or inaccessible storage falls back safely', () => {
  const storage = browserStorage();
  for (let n = 0; n < 40; n++) rememberWorkroomConversationReading(storage, 'session-' + n, {open: true}, 60_000 + n);
  const parsed = JSON.parse(storage.getItem(WORKROOM_CONVERSATION_READING_KEY)!);
  expect(parsed).toHaveLength(32);
  expect(workroomConversationReading(storage, 'session-0', 61_000)).toBeUndefined();
  expect(workroomConversationReading(storage, 'session-39', 60_039 + 24 * 60 * 60_000 + 1)).toBeUndefined();
  storage.setItem(WORKROOM_CONVERSATION_READING_KEY, '{malformed');
  expect(workroomConversationReading(storage, 'session-39', 61_000)).toBeUndefined();
  rememberWorkroomConversationReading(storage, 'new-session', {open: false}, 62_000);
  expect(workroomConversationReading(storage, 'new-session', 62_001)).toMatchObject({open: false});
  const restricted = {getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }};
  expect(workroomConversationReading(restricted, 'either')).toBeUndefined();
  expect(() => rememberWorkroomConversationReading(restricted, 'either', {open: true})).not.toThrow();
});
