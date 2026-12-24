import { expect, test } from 'bun:test';
import { readWorkroomKeysOpen, rememberWorkroomKeysOpen, workroomKeysShown, WORKROOM_KEYS_OPEN_KEY } from '../src/workroomKeysDisclosure';

const memory = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, map }; };

test('closed by default and remembered once chosen', () => {
  const storage = memory();
  expect(readWorkroomKeysOpen(storage)).toBe(false);
  rememberWorkroomKeysOpen(storage, true);
  expect(storage.map.get(WORKROOM_KEYS_OPEN_KEY)).toBe('1');
  expect(readWorkroomKeysOpen(storage)).toBe(true);
  rememberWorkroomKeysOpen(storage, false);
  expect(readWorkroomKeysOpen(storage)).toBe(false);
});

test('storage that throws or is missing reads as closed and does not throw', () => {
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  expect(readWorkroomKeysOpen(broken)).toBe(false);
  expect(() => rememberWorkroomKeysOpen(broken, true)).not.toThrow();
  expect(readWorkroomKeysOpen(null)).toBe(false);
});

test('raw input keeps the keys shown so its off switch stays reachable', () => {
  expect(workroomKeysShown(false, false)).toBe(false);
  expect(workroomKeysShown(false, true)).toBe(true);
  expect(workroomKeysShown(true, false)).toBe(true);
});
