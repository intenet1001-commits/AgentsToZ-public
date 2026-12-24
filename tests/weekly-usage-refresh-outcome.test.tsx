import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  RemoteWeeklyUsageView, WEEKLY_USAGE_REFRESHED_NEW, WEEKLY_USAGE_REFRESHED_SAME, WEEKLY_USAGE_SLOW, WEEKLY_USAGE_SLOW_MS,
  createRemoteWeeklyUsageReader, weeklyUsageAnswerAdvanced,
  type RemoteWeeklyUsageCardState, type RemoteWeeklyUsageMemory,
} from '../src/RemoteWeeklyUsageCard';
import {createWeeklyUsageRemoteReader} from '../src/weeklyUsageRemoteHost';
import {phoneDateTime} from '../src/phoneTime';
import {toRemoteWeeklyUsage, type RemoteWeeklyUsageRow} from '../src/weeklyUsageRemote';
import type {WeeklyUsage} from '../src/weeklyUsage';

// QA 2026-11-10 (L3): five 「새로고침」 left 「11월 10일 11:43 확인」 unchanged. The phone did ask each time, but the Mac answers
// from its snapshot within 30 s and the received time is shown to the minute, so nothing on the card moved. Each manual refresh
// now says whether anything new came back, and a read waiting long says so.

const NOW = Date.parse('2026-11-10T02:43:00.000Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();
const row = (over: Partial<RemoteWeeklyUsageRow> = {}): RemoteWeeklyUsageRow => ({provider: 'codex', buckets: [{label: '주간', remainingPercent: 50, resetsAt: null}], checkedAt: iso(), source: 'live', connected: true, ...over});
const claude = (over: Partial<RemoteWeeklyUsageRow> = {}) => row({provider: 'claude', source: 'statusline', checkedAt: iso(-20 * 60_000), ...over});
const memory = (): RemoteWeeklyUsageMemory => ({answers: new Map(), refused: new Set()});

test('an answer is new only with a later check time or other figures', () => {
  expect(weeklyUsageAnswerAdvanced(undefined, [row()])).toBe(true);
  expect(weeklyUsageAnswerAdvanced([claude(), row()], [claude(), row()])).toBe(false);
  expect(weeklyUsageAnswerAdvanced([claude(), row()], [claude(), row({checkedAt: iso(31_000)})])).toBe(true);
  expect(weeklyUsageAnswerAdvanced([claude(), row()], [claude({buckets: [{label: '주간', remainingPercent: 49, resetsAt: null}]}), row()])).toBe(true);
  expect(weeklyUsageAnswerAdvanced([claude({connected: false})], [claude()])).toBe(true);
  expect(weeklyUsageAnswerAdvanced([claude(), row()], [claude()])).toBe(true);
  // An earlier or missing time is not news by itself.
  expect(weeklyUsageAnswerAdvanced([row()], [row({checkedAt: iso(-1)})])).toBe(false);
});

test('each manual refresh reports new or same; an automatic read reports nothing; a new read clears it', async () => {
  const published: RemoteWeeklyUsageCardState[] = [];
  let clock = NOW;
  let answer: RemoteWeeklyUsageRow[] = [claude(), row()];
  const reader = createRemoteWeeklyUsageReader(async () => answer, state => published.push(state), {memory: memory(), now: () => clock});
  reader.point({host: 'host_1', controlId: 'control_1'});
  await reader.read();
  expect(published.at(-1)).toMatchObject({busy: false, refreshed: null});
  // The Mac answers again from the same snapshot: the card says so instead of looking unchanged.
  clock += 5_000;
  await reader.read(true);
  expect(published.at(-1)).toMatchObject({busy: false, refreshed: 'same', readAt: clock});
  // While the next read runs, the last outcome is not shown as if it were this one's.
  let release: (rows: RemoteWeeklyUsageRow[]) => void = () => undefined;
  const slowReader = createRemoteWeeklyUsageReader(() => new Promise(resolve => { release = resolve; }), state => published.push(state), {memory: memory(), now: () => clock});
  slowReader.point({host: 'host_2', controlId: 'control_2'});
  const pending = slowReader.read(true);
  expect(published.at(-1)).toMatchObject({busy: true, refreshed: null});
  release([row()]);
  await pending;
  // The first answer for that Mac on this page: nothing to compare with, so no outcome is claimed — its 「확인」 time is new.
  expect(published.at(-1)).toMatchObject({busy: false, refreshed: null, readAt: clock});
  // A newer Codex check after the Mac's 30 s window: 'new'.
  clock += 30_000;
  answer = [claude(), row({checkedAt: iso(35_000)})];
  await reader.read(true);
  expect(published.at(-1)?.refreshed).toBe('new');
  // A failed refresh reports the failure, not an outcome.
  const failing = createRemoteWeeklyUsageReader(async () => { throw new Error('휴대폰이 오프라인입니다.'); }, state => published.push(state), {memory: memory(), now: () => clock});
  failing.point({host: 'host_3', controlId: 'control_3'});
  await failing.read(true);
  expect(published.at(-1)).toMatchObject({error: '휴대폰이 오프라인입니다.', refreshed: null});
  // Moving to another Mac forgets the outcome.
  reader.point({host: 'host_9', controlId: 'control_9'});
  expect(published.at(-1)?.refreshed).toBeNull();
});

test('after a failed first read, a refresh that succeeds does not claim the Mac checked anew', async () => {
  // The rows can be an old snapshot (shown as 「이전 값」); with no earlier answer the phone cannot tell, so it says nothing more.
  const published: RemoteWeeklyUsageCardState[] = [];
  let fail = true;
  const old = [claude(), row({checkedAt: iso(-2 * 60 * 60_000)})];
  const reader = createRemoteWeeklyUsageReader(async () => { if (fail) throw new Error('Mac이 응답하지 않습니다.'); return old; },
    state => published.push(state), {memory: memory(), now: () => NOW});
  reader.point({host: 'host_1', controlId: 'control_1'});
  await reader.read();
  expect(published.at(-1)).toMatchObject({error: 'Mac이 응답하지 않습니다.', rows: null});
  fail = false;
  await reader.read(true);
  expect(published.at(-1)).toMatchObject({busy: false, error: '', refreshed: null, readAt: NOW});
  expect(published.at(-1)?.rows).toEqual(old);
  // The next refresh has something to compare with.
  await reader.read(true);
  expect(published.at(-1)?.refreshed).toBe('same');
});

test('through the Mac\'s own reader: refreshes inside 30 s come back the same, and the card says why', async () => {
  let clock = NOW, reads = 0;
  const items = (): WeeklyUsage[] => [{provider: 'codex', buckets: [{label: '주간', remainingPercent: 50, resetsAt: null}], checkedAt: new Date(clock).toISOString(), source: 'live', connected: true} as unknown as WeeklyUsage];
  const mac = createWeeklyUsageRemoteReader({now: () => clock, waitMs: 50, status: async () => { reads++; return items(); }});
  const published: RemoteWeeklyUsageCardState[] = [];
  const reader = createRemoteWeeklyUsageReader(() => mac(), state => published.push(state), {memory: memory(), now: () => clock});
  reader.point({host: 'host_1', controlId: 'control_1'});
  await reader.read(true);
  expect(reads).toBe(1);
  for (let index = 0; index < 4; index++) {
    clock += 5_000;
    await reader.read(true);
    expect(published.at(-1)?.refreshed).toBe('same');
  }
  expect(reads).toBe(1);
  clock += 30_000;
  await reader.read(true);
  expect(reads).toBe(2);
  expect(published.at(-1)?.refreshed).toBe('new');
  expect(toRemoteWeeklyUsage(items())[0]!.checkedAt).toBe(new Date(clock).toISOString());
});

const view = (over: Partial<React.ComponentProps<typeof RemoteWeeklyUsageView>> = {}) => renderToStaticMarkup(<RemoteWeeklyUsageView hostName="아젠투지 1호"
  rows={[claude(), row()]} readAt={NOW} busy={false} error="" phoneOnline macOnline now={NOW} onRefresh={() => {}} {...over}/>);

test('the footer uses the newest Mac check time and the offline notice keeps the phone receipt time', () => {
  const received = NOW + 60_000;
  const input = {rows: [claude(), row(), row({provider: 'grok' as const, checkedAt: null})], readAt: received, now: received};
  const checked = `${phoneDateTime(NOW, received)} 확인`;
  expect(view({...input, refreshed: 'same'})).toContain(`CLI·앱 계정 기준 · 열린 세션과 다를 수 있음 · ${checked}`);
  expect(view(input)).not.toContain(`${phoneDateTime(received, received)} 확인`);
  expect(view({...input, phoneOnline: false})).toContain(`아래는 ${phoneDateTime(received, received)}에 받은 값입니다.`);
  expect(view({...input, phoneOnline: false})).not.toContain(checked);
  expect(view({...input, rows: [row({checkedAt: null})]})).not.toContain(' 확인</p>');
});

test('the reader distinguishes a manual refresh from an automatic read', async () => {
  const presses: boolean[] = [];
  const reader = createRemoteWeeklyUsageReader(async (_controlId, pressed) => {
    presses.push(pressed);
    return [row()];
  }, () => {}, {memory: memory(), now: () => NOW});
  reader.point({host: 'host_1', controlId: 'control_1'});
  await reader.read();
  await reader.read(true);
  expect(presses).toEqual([false, true]);
});

test('the card says what the refresh did, and that a long wait is still waiting', () => {
  expect(view()).not.toContain('remote-weekly-usage-refreshed');
  const same = view({refreshed: 'same'});
  expect(same).toContain('data-testid="remote-weekly-usage-refreshed"');
  expect(same).toContain(WEEKLY_USAGE_REFRESHED_SAME);
  expect(view({refreshed: 'new'})).toContain(WEEKLY_USAGE_REFRESHED_NEW);
  // Not while reading, offline, or after a failure.
  expect(view({refreshed: 'same', busy: true})).not.toContain(WEEKLY_USAGE_REFRESHED_SAME);
  expect(view({refreshed: 'same', phoneOnline: false})).not.toContain(WEEKLY_USAGE_REFRESHED_SAME);
  expect(view({refreshed: 'same', error: '주간 잔여를 확인하지 못했습니다.'})).not.toContain(WEEKLY_USAGE_REFRESHED_SAME);
  expect(view({busy: true, slow: true})).toContain(WEEKLY_USAGE_SLOW);
  expect(view({busy: true})).not.toContain(WEEKLY_USAGE_SLOW);
  expect(view({busy: false, slow: true})).not.toContain(WEEKLY_USAGE_SLOW);
  expect(WEEKLY_USAGE_SLOW_MS).toBeLessThan(20_000);
});

test('source contract: the slow notice is a one-shot timer per read, styled with tokens', () => {
  const card = readFileSync(new URL('../src/RemoteWeeklyUsageCard.tsx', import.meta.url), 'utf8');
  expect(card).toContain('const timer = setTimeout(() => setSlow(true), WEEKLY_USAGE_SLOW_MS);');
  expect(card).toContain('}, [state.busy]);');
  expect(card).toContain('refreshed={state.refreshed} slow={slow && state.busy}');
  expect(card).not.toMatch(/setInterval/);
  const css = readFileSync(new URL('../src/remote-control-portal.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('.remote-panel .workspace-weekly-refreshed {'));
  expect(rule.indexOf('.remote-panel .workspace-weekly-refreshed {')).toBe(0);
  expect(rule.slice(0, rule.indexOf('}'))).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});
