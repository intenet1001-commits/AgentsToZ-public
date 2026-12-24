/**
 * journey ④ `push.identity` on the Mac: the Screen fingerprint read is shared, cached, and never throws. A fake reader
 * only — the real one spawns the Screen binary (src/workroomViewerScreenIdentity.ts), which touches the keychain.
 */
import {expect, test} from 'bun:test';
import {createWorkroomPushIdentity, WORKROOM_PUSH_IDENTITY_MISS_TTL_MS, WORKROOM_PUSH_IDENTITY_TTL_MS} from '../src/workroomPushIdentity';

const MAC = 'a'.repeat(64);

function reader(answers: (() => Promise<string | null>)[]) {
  let calls = 0;
  return {calls: () => calls, read: () => { const answer = answers[Math.min(calls, answers.length - 1)]!; calls++; return answer(); }};
}

test('concurrent reads share one read of the Screen binary', async () => {
  let release!: (value: string) => void;
  const fake = reader([() => new Promise<string>(resolve => { release = resolve; })]);
  const identity = createWorkroomPushIdentity(fake.read, () => 0);
  const first = identity.read(), second = identity.read(), third = identity.read();
  expect(fake.calls()).toBe(1);
  release(MAC);
  expect(await Promise.all([first, second, third])).toEqual([MAC, MAC, MAC]);
  expect(fake.calls()).toBe(1);
});

test('a found value is kept for five minutes, then read again', async () => {
  let now = 1_000;
  const fake = reader([async () => MAC, async () => 'b'.repeat(64)]);
  const identity = createWorkroomPushIdentity(fake.read, () => now);
  expect(await identity.read()).toBe(MAC);
  now += WORKROOM_PUSH_IDENTITY_TTL_MS - 1;
  expect(await identity.read()).toBe(MAC);
  expect(fake.calls()).toBe(1);
  now += 1;
  expect(await identity.read()).toBe('b'.repeat(64));
  expect(fake.calls()).toBe(2);
  expect(WORKROOM_PUSH_IDENTITY_TTL_MS).toBe(300_000);
});

test('nothing found is kept for thirty seconds only', async () => {
  let now = 0;
  const fake = reader([async () => null, async () => MAC]);
  const identity = createWorkroomPushIdentity(fake.read, () => now);
  expect(await identity.read()).toBeNull();
  now += WORKROOM_PUSH_IDENTITY_MISS_TTL_MS - 1;
  expect(await identity.read()).toBeNull();
  expect(fake.calls()).toBe(1);
  now += 1;
  expect(await identity.read()).toBe(MAC);
  expect(WORKROOM_PUSH_IDENTITY_MISS_TTL_MS).toBe(30_000);
});

test('an invalid value and a failed read are null, cached for thirty seconds, and never throw', async () => {
  for (const bad of ['A'.repeat(64), 'a'.repeat(63), `${MAC}\n`, 42 as never, '']) {
    let now = 0;
    const fake = reader([async () => bad, async () => MAC]);
    const identity = createWorkroomPushIdentity(fake.read, () => now);
    expect(await identity.read()).toBeNull();
    now += WORKROOM_PUSH_IDENTITY_MISS_TTL_MS - 1;
    expect(await identity.read()).toBeNull();
    expect(fake.calls()).toBe(1);
  }
  let now = 0;
  const failing = reader([async () => { throw new Error('codesign failed'); }, async () => MAC]);
  const identity = createWorkroomPushIdentity(failing.read, () => now);
  await expect(identity.read()).resolves.toBeNull();
  expect(await identity.read()).toBeNull();
  expect(failing.calls()).toBe(1);
  now += WORKROOM_PUSH_IDENTITY_MISS_TTL_MS;
  expect(await identity.read()).toBe(MAC);
  // A reader that throws synchronously is also only null.
  const sync = createWorkroomPushIdentity(() => { throw new Error('spawn failed'); }, () => 0);
  await expect(sync.read()).resolves.toBeNull();
});
