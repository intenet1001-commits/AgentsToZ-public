import { expect, test } from 'bun:test';
import examples from './fixtures/a2ui/examples.json';
import { WorkroomSurfaceHost } from '../src/workroomSurfaceHost';
import type { SurfaceSource } from '../src/workroomSurfaceProtocol';

const id = (n: number) => `12345678-1234-4234-8234-${n.toString(16).padStart(12, '0')}`;
const message = (surfaceId: string) => [
  { ...examples[0]![0], createSurface: { ...examples[0]![0]!.createSurface, surfaceId } },
  { ...examples[0]![1], updateComponents: { ...examples[0]![1]!.updateComponents, surfaceId } },
];

function harness() {
  let time = 0;
  let nonce = 0;
  const host = new WorkroomSurfaceHost(() => time, () => (++nonce).toString(16).padStart(24, '0'));
  const advance = (ms: number) => { time += ms; };
  const create = (session = 'a', card = 'one', request = 1) => {
    const result = host.send(session, id(request), message(card));
    if (!result.ok) throw new Error(result.reason);
    return result;
  };
  const press = (card: ReturnType<typeof create>, uuid = 2) => ({
    op: 'press', actionId: id(uuid), boot: card.boot, instance: card.instance, componentId: 'a',
  });
  return { host, create, advance, press };
}

test('card sends are bound to the session and replay the original result', () => {
  const { host, create, advance, press } = harness();
  const first = create();
  expect(host.send('a', id(1), message('one'))).toEqual(first);
  expect(host.send('a', id(1), message('different'))).toEqual({ ok: false, reason: 'integrity' });
  const other = create('b');
  expect(other.instance).not.toBe(first.instance);
  expect(host.read('b').current?.card.surfaceId).toBe('one');
  advance(2000);
  expect(host.send('a', id(2), message('one'))).toEqual({ ok: false, reason: 'integrity' });
  advance(2000);
  expect(create('a', 'two', 3).effect).toBe('replaced');
  expect(host.read('a').current?.card.surfaceId).toBe('two');
  expect(host.read('b').current?.instance).toBe(other.instance);
  return expect(host.act('b', press(first), {
    by: 'phone', ready: () => true, write: async () => { throw new Error('must not write'); },
  })).resolves.toMatchObject({ state: 'stale' });
});

test('send budgets count new cards and use a rolling hour', () => {
  const { host, create, advance } = harness();
  create();
  expect(host.send('a', id(2), message('two'))).toEqual({ ok: false, reason: 'budget' });
  advance(2000);
  create('a', 'two', 3);
  advance(2000);
  create('a', 'three', 4);
  advance(2000);
  expect(host.send('a', id(5), message('four'))).toEqual({ ok: false, reason: 'budget' });
  for (let n = 6; n <= 12; n++) {
    host.startTurn('a');
    advance(2000);
    create('a', `c${n}`, n);
  }
  host.startTurn('a');
  advance(2000);
  expect(host.send('a', id(13), message('too-many'))).toEqual({ ok: false, reason: 'budget' });
  advance(60 * 60 * 1000);
  create('a', 'fresh', 14);
});

test('deletion and recreation invalidate a tap, including a different host boot', async () => {
  const { host, create, advance, press } = harness();
  const first = create();
  advance(2000);
  expect(host.send('a', id(2), [{ version: '1.0', deleteSurface: { surfaceId: 'one' } }]))
    .toMatchObject({ ok: true, effect: 'deleted' });
  advance(2000);
  const next = create('a', 'one', 3);
  const access = { by: 'mac' as const, ready: () => true, write: async () => { throw new Error('must not write'); } };
  expect(next.instance).not.toBe(first.instance);
  expect(await host.act('a', press(first, 4), access)).toMatchObject({ state: 'closed', reason: 'deleted' });
  expect(await host.act('a', { ...press(next, 5), boot: 'f'.repeat(24) }, access)).toMatchObject({ state: 'stale' });
  host.changeConversation('a');
  expect(await host.act('a', press(next, 6), access)).toMatchObject({ state: 'closed', reason: 'conversation-changed' });
  host.endSession('a');
  expect(host.read('a').current).toBeNull();
  expect(host.receipt('a', id(6)).state).toBe('not-found');
});

test('only the first of simultaneous taps writes and replay returns that receipt', async () => {
  const { host, create, press } = harness();
  const card = create();
  const sent: string[] = [];
  const { promise, resolve } = Promise.withResolvers<'written'>();
  const access = {
    by: 'phone' as const, ready: () => true,
    write: (line: string, actionId: string, canWrite: () => boolean) => {
      expect(canWrite()).toBe(true);
      expect(actionId).toBe(id(2));
      sent.push(line);
      return promise;
    },
  };
  const first = host.act('a', press(card), access);
  expect(host.receipt('a', id(2)).state).toBe('in-flight');
  expect(await host.act('a', press(card), access)).toMatchObject({ state: 'in-flight' });
  expect(await host.act('a', press(card, 3), { ...access, by: 'mac' })).toMatchObject({ state: 'rejected', reason: 'busy' });
  resolve('written');
  const result = await first;
  expect(result).toMatchObject({ state: 'written', by: 'phone', line: sent[0] });
  expect(await host.act('a', press(card), access)).toEqual(result);
  expect(sent).toHaveLength(1);
});

test('only known zero-byte writes reopen a card; an uncertain write is never retried', async () => {
  const { host, create, press } = harness();
  const card = create();
  let ready = false;
  const access = { by: 'mac' as const, ready: () => ready };
  const never = async () => { throw new Error('must not write'); };
  expect(await host.act('a', press(card), undefined)).toBeNull();
  expect(await host.act('a', press(card), { ...access, write: never })).toMatchObject({ state: 'rejected', reason: 'not-ready' });
  ready = true;
  expect(await host.act('a', press(card, 3), { ...access, write: async (_line, _id, canWrite) => {
    ready = false;
    expect(canWrite()).toBe(false);
    return 'unwritten';
  } })).toMatchObject({ state: 'rejected', reason: 'not-written' });
  expect(host.read('a').current?.state).toBe('open');
  ready = true;
  expect(await host.act('a', press(card, 4), { ...access, write: never })).toMatchObject({ state: 'unknown' });
  expect(await host.act('a', press(card, 5), { ...access, write: never })).toMatchObject({ state: 'unknown' });
  expect(host.read('a').current?.state).toBe('unknown');
});

test('dismiss stays quiet, mute is session-scoped, and only Mac may unmute', async () => {
  const { host, create, advance, press } = harness();
  const access = (by: SurfaceSource) => ({
    by, ready: () => true, write: async () => 'written' as const,
  });
  const first = create();
  expect(await host.act('a', {
    op: 'dismiss', actionId: id(2), boot: first.boot, instance: first.instance,
  }, access('phone'))).toMatchObject({ state: 'closed', reason: 'dismissed' });
  advance(2000);
  const second = create('a', 'two', 3);
  expect(host.read('a').quiet).toBe(true);
  expect(await host.act('a', press(second, 4), access('mac'))).toMatchObject({ state: 'written' });
  expect(host.read('a').quiet).toBe(false);
  const mute = (actionId: number, on: boolean) => ({ op: 'mute', actionId: id(actionId), on });
  await host.act('a', mute(5, true), access('phone'));
  expect(host.read('b').muted).toBe(false);
  expect(host.send('a', id(6), message('third'))).toEqual({ ok: false, reason: 'muted' });
  expect(await host.act('a', mute(7, false), access('phone'))).toMatchObject({ state: 'rejected', reason: 'mac-only' });
  expect(host.read('a').muted).toBe(true);
  await host.act('a', mute(8, false), access('mac'));
  expect(host.read('a').muted).toBe(false);
});
