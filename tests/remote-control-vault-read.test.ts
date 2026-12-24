import {expect, test} from 'bun:test';
import {createRemoteVaultReader} from '../src/remoteControlVaultRead';

test('a stalled vault returns an incomplete result and has at most one outstanding read', async () => {
  let calls = 0;
  let finish!: (values: number[]) => void;
  const read = createRemoteVaultReader(async () => {
    calls++;
    if (calls > 1) return [2];
    return new Promise<number[]>(resolve => { finish = resolve; });
  }, 10);
  const first = read();
  expect(read()).toBe(first);
  expect(await first).toEqual({entries: [], complete: false});
  expect(await read()).toEqual({entries: [], complete: false});
  expect(calls).toBe(1);
  finish([1]);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await read()).toEqual({entries: [2], complete: true});
});

test('a failed enumeration is distinct from a confirmed empty store on retry', async () => {
  let calls = 0;
  const read = createRemoteVaultReader(async () => {
    if (++calls === 1) throw new Error('IndexedDB unavailable');
    return [];
  });
  expect(await read()).toEqual({entries: [], complete: false});
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await read()).toEqual({entries: [], complete: true});
});
