/**
 * D4 (real run 2026-12-13 09:40, v4304, Claude 2.1.346): the hold's own rules, with the session's screen scripted look by look.
 * Esc during a max turn's thinking: Claude interrupts, its composer is empty for a moment, then the interrupted prompt is
 * back. The service-level journey (real AiTerminalService, fake PTY) is in tests/workroom-effort-turn-end.test.ts 「D4」.
 */
import {expect, test} from 'bun:test';
import {
  WORKROOM_TURN_HOLD_ATTEMPTS, WORKROOM_TURN_HOLD_MAX_MS, WorkroomTurnHold, WorkroomTurnHoldNotReady, type WorkroomTurnHoldProbe,
} from '../src/workroomTurnHold';

/** A hold whose probe answers the scripted looks in order (the last one repeats). */
function scripted(looks: WorkroomTurnHoldProbe[], clock = {now: 1_000}) {
  const seen: WorkroomTurnHoldProbe[] = [];
  const hold = new WorkroomTurnHold<string>({now: () => clock.now, pollMs: 1, sleep: () => new Promise(r => setTimeout(r, 1)),
    probe: async () => { const look = looks.length > 1 ? looks.shift()! : looks[0]!; seen.push(look); return look; }});
  return {hold, seen, looks, clock};
}
const until = async (check: () => boolean, ms = 2_000) => { const by = Date.now() + ms; while (!check() && Date.now() < by) await Bun.sleep(2); return check(); };

test('D4: one ready look between the interrupt and the restore does not release; two in a row do', async () => {
  // running (thinking) → ready (the empty moment) → busy (the prompt restored) … → the person clears it → ready, ready.
  const {hold, seen} = scripted(['running', 'running', 'ready', 'busy', 'busy', 'busy', 'ready', 'ready']);
  const attempts: number[] = [], looksAtDelivery: number[] = [];
  const held = hold.hold({key: 'k1', sessionId: 's', intent: 'i', deliver: async attempt => { attempts.push(attempt); looksAtDelivery.push(seen.length); return 'written'; }});
  expect(await held.promise).toBe('written');
  expect(attempts).toEqual([0]);
  // Delivered after the second ready look in a row (look 8) — not at the empty moment (look 3).
  expect(looksAtDelivery).toEqual([8]);
  expect(hold.find('k1')).toMatchObject({state: 'delivered', attempt: 0});
});

test('D4: a busy refusal at delivery (nothing typed) holds it again in the same place, behind nothing and ahead of later ones', async () => {
  const {hold, looks} = scripted(['ready']);
  const calls: string[] = [];
  let busy = true;
  const first = hold.hold({key: 'k1', sessionId: 's', intent: 'i1', deliver: async attempt => {
    calls.push('k1#' + attempt);
    if (busy) { busy = false; looks.splice(0, looks.length, 'busy'); throw new WorkroomTurnHoldNotReady('composer busy', true); }
    return 'one';
  }});
  const second = hold.hold({key: 'k2', sessionId: 's', intent: 'i2', deliver: async attempt => { calls.push('k2#' + attempt); return 'two'; }});
  expect(await until(() => calls.length === 1)).toBe(true);
  await Bun.sleep(30);
  // Still held, first in line; the later one still waits behind it.
  expect(hold.find('k1')).toMatchObject({state: 'waiting-for-turn', position: 1});
  expect(hold.find('k2')).toMatchObject({state: 'waiting-for-turn', position: 2});
  // The composer is cleared: the next attempt (its receipt id spent, so attempt 1) goes, then the second.
  looks.splice(0, looks.length, 'ready');
  expect(await first.promise).toBe('one');
  expect(await second.promise).toBe('two');
  expect(calls).toEqual(['k1#0', 'k1#1', 'k2#0']);
  expect(hold.find('k1')).toMatchObject({state: 'delivered', attempt: 1});
});

test('D4: a refusal that is not a busy composer, or an unknown outcome, still ends it — never delivered again', async () => {
  const {hold} = scripted(['ready']);
  let calls = 0;
  const held = hold.hold({key: 'k1', sessionId: 's', intent: 'i', deliver: async () => { calls++; throw Error('워크룸 세션에 지시가 전달됐는지 확인하지 못했습니다.'); }});
  await expect(held.promise).rejects.toThrow('확인하지 못했습니다');
  await Bun.sleep(30);
  expect(calls).toBe(1);
  expect(hold.find('k1')).toMatchObject({state: 'not-sent'});
});

test('D4: busy at every attempt — ends after the attempt cap; a person who never clears ends at the 30-minute bound', async () => {
  const capped = scripted(['ready']);
  const attempts: number[] = [];
  const held = capped.hold.hold({key: 'k1', sessionId: 's', intent: 'i', deliver: async attempt => { attempts.push(attempt); throw new WorkroomTurnHoldNotReady('composer busy', true); }});
  await expect(held.promise).rejects.toThrow('composer busy');
  expect(attempts).toEqual(Array.from({length: WORKROOM_TURN_HOLD_ATTEMPTS}, (_, i) => i));

  const bounded = scripted(['busy']);
  const waiting = bounded.hold.hold({key: 'k2', sessionId: 's', intent: 'i', deliver: async () => 'never'});
  await Bun.sleep(20);
  bounded.clock.now += WORKROOM_TURN_HOLD_MAX_MS;
  await expect(waiting.promise).rejects.toThrow('30분');
});
