import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS,
  SCREEN_WORKROOM_NOTE_KINDS,
  SCREEN_WORKROOM_NOTE_MAX_BYTES,
  SCREEN_WORKROOM_NOTE_REFRESH_MS,
  parseScreenWorkroomNote,
  screenWorkroomNoteDue,
  screenWorkroomNoteFileName,
  serializeScreenWorkroomNote,
} from '../src/screenWorkroomDirectContracts';
import { SCREEN_WORKROOM_DIRECT_LIMITS } from '../src/screenWorkroomDirectProtocol';

// Contract (f): the notes the sidecar (C6) hands AgentsToZ Screen about a Screen-registered phone's Workroom session, in the
// Workroom notice mailbox (docs/claude/screen-workroom.md 「휴대폰이 워크룸을 열었다」 우편함). Screen keeps the newest
// session as remote stop's fallback holder in memory only, so the sidecar announces a session again while it exists; the
// Swift reader is ScreenWorkroomNote (ScreenWorkroomItemTests, ScreenWorkroomHostTests).
const fp = '0f'.repeat(32);
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a note is exactly version, kind, deviceFp, openedAt and at, in that order', () => {
  const text = serializeScreenWorkroomNote({ kind: 'workroom-opened', deviceFp: fp, openedAt: 1_796_600_000_000, at: 1_796_601_600_000 });
  expect(text).toBe(`{"version":1,"kind":"workroom-opened","deviceFp":"${fp}","openedAt":1796600000000,"at":1796601600000}`);
  expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(SCREEN_WORKROOM_NOTE_MAX_BYTES);
  expect(parseScreenWorkroomNote(text)).toEqual({ kind: 'workroom-opened', deviceFp: fp, openedAt: 1_796_600_000_000, at: 1_796_601_600_000 });
  const closed = serializeScreenWorkroomNote({ kind: 'workroom-closed', deviceFp: fp, openedAt: 5, at: 5 });
  expect(closed).toBe(`{"version":1,"kind":"workroom-closed","deviceFp":"${fp}","openedAt":5,"at":5}`);
  expect([...SCREEN_WORKROOM_NOTE_KINDS]).toEqual(['workroom-opened', 'workroom-closed']);
});

test('the serializer and the parser refuse what Screen would drop', () => {
  for (const note of [
    { kind: 'workroom-opened', deviceFp: fp, openedAt: 2, at: 1 }, // written before it opened
    { kind: 'workroom-opened', deviceFp: fp, openedAt: 0, at: 1 },
    { kind: 'workroom-opened', deviceFp: fp, openedAt: 1.5, at: 2 },
    { kind: 'workroom-opened', deviceFp: fp.toUpperCase(), openedAt: 1, at: 1 },
    { kind: 'workroom-ended', deviceFp: fp, openedAt: 1, at: 1 },
    { kind: 'workroom-opened', deviceFp: fp, openedAt: 1, at: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    expect(() => serializeScreenWorkroomNote(note as never)).toThrow();
  }
  for (const text of [
    `{"version":1,"kind":"workroom-opened","deviceFp":"${fp}","at":1}`, // the C2 layout without openedAt
    `{"version":1,"kind":"workroom-opened","deviceFp":"${fp}","openedAt":1,"at":1,"name":"x"}`,
    `{"version":2,"kind":"workroom-opened","deviceFp":"${fp}","openedAt":1,"at":1}`,
    `{"version":1,"kind":"workroom-opened","deviceFp":"${fp}","openedAt":"1","at":1}`,
    'not json',
  ]) {
    expect(() => parseScreenWorkroomNote(text)).toThrow();
  }
});

test('a file name sorts by when the note was written and fits the mailbox rule', () => {
  const name = screenWorkroomNoteFileName({ kind: 'workroom-opened', deviceFp: fp, openedAt: 1, at: 1_796_601_600_000 }, '0a1b2c3d');
  expect(name).toBe('1796601600000-workroom-opened-0a1b2c3d.json');
  expect(screenWorkroomNoteFileName({ kind: 'workroom-closed', deviceFp: fp, openedAt: 1, at: 42 }, 'ffffffff'))
    .toBe('0000000000042-workroom-closed-ffffffff.json');
  expect(name.startsWith('.')).toBe(false);
  expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(96);
  expect(() => screenWorkroomNoteFileName({ kind: 'workroom-opened', deviceFp: fp, openedAt: 1, at: 1 }, 'xyz')).toThrow();
});

test('the sidecar writes a note on every opening, every pause or resume of it, at least every 10 minutes, and once when it ends', () => {
  const t = 1_796_601_600_000;
  for (const kind of ['authorized', 'rebound', 'resumed'] as const) {
    expect(screenWorkroomNoteDue({ kind }, t, t)).toBe('workroom-opened');
  }
  expect(screenWorkroomNoteDue({ kind: 'ended' }, t, t)).toBe('workroom-closed');
  expect(screenWorkroomNoteDue({ kind: 'ended' }, null, t)).toBe('workroom-closed');
  // Screen stopped running (paused) or came back (open): Screen may be a new process that knows nothing yet.
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'open', after: 'paused' }, t, t + 1)).toBe('workroom-opened');
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'paused', after: 'open' }, t, t + 1)).toBe('workroom-opened');
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'paused', after: 'read-only' }, t, t + 1)).toBe('workroom-opened');
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'open', after: 'read-only' }, t, t + 1)).toBeNull();
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'paused', after: 'paused' }, t, t + 1)).toBeNull();
  // The verdict that ends the session is not a refresh: its end is announced once, by `ended`.
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'open', after: 'end' }, t, t + SCREEN_WORKROOM_NOTE_REFRESH_MS)).toBeNull();
  // Refresh, paused or not.
  for (const after of ['open', 'read-only', 'paused'] as const) {
    expect(screenWorkroomNoteDue({ kind: 'verdict', before: after, after }, t, t + SCREEN_WORKROOM_NOTE_REFRESH_MS - 1)).toBeNull();
    expect(screenWorkroomNoteDue({ kind: 'verdict', before: after, after }, t, t + SCREEN_WORKROOM_NOTE_REFRESH_MS)).toBe('workroom-opened');
  }
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: null, after: 'open' }, null, t)).toBe('workroom-opened');
  expect(screenWorkroomNoteDue({ kind: 'verdict', before: 'open', after: 'open' }, t + 5_000, t)).toBe('workroom-opened'); // a clock that went back
});

test('Screen counts a session for the idle limit and a margin after its newest note, longer than the refresh', () => {
  expect(SCREEN_WORKROOM_NOTE_REFRESH_MS).toBe(10 * 60_000);
  expect(SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS).toBe(SCREEN_WORKROOM_DIRECT_LIMITS.sessionIdleMs + 10 * 60_000);
  expect(SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS).toBeGreaterThan(SCREEN_WORKROOM_NOTE_REFRESH_MS * 2);
  // The Swift reader uses the same layout, kinds and times.
  const swift = read('native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift');
  expect(swift).toContain('exactObject(data, keys: ["version", "kind", "deviceFp", "openedAt", "at"], maxBytes: maxBytes)');
  expect(swift).toContain(`static let maxBytes = ${SCREEN_WORKROOM_NOTE_MAX_BYTES}`);
  expect(swift).toContain(`case opened = "${SCREEN_WORKROOM_NOTE_KINDS[0]}", closed = "${SCREEN_WORKROOM_NOTE_KINDS[1]}"`);
  expect(swift).toContain(`static let refreshInterval: TimeInterval = ${SCREEN_WORKROOM_NOTE_REFRESH_MS / 60_000} * 60`);
  expect(swift).toContain(`static let holderWindow: TimeInterval = ${SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS / 60_000} * 60`);
  const doc = read('docs/claude/screen-workroom.md');
  expect(doc).toContain('{"version":1,"kind":"workroom-opened","deviceFp":"<64 hex>","openedAt":<Unix ms>,"at":<Unix ms>}');
  expect(doc).toContain('`workroom-closed`');
});

test('a round reads the mailbox before it applies remote-stop commands', () => {
  const push = read('native/screen-control/Sources/ScreenHost/ScreenPush.swift');
  const loop = push.slice(push.indexOf('while !Task.isCancelled {'));
  expect(loop.indexOf('self?.deliverWorkroomActivity()')).toBeGreaterThan(-1);
  expect(loop.indexOf('self?.deliverWorkroomActivity()')).toBeLessThan(loop.indexOf('poller.poll(deviceIDs: ids, apply: apply)'));
});
