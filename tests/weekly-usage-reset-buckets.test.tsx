/**
 * 「주간 잔여」 when a limit window has already reset (2026-11-04 on this Mac: Antigravity's three buckets all past their
 * reset time, the dock still showing 「최소 12.8%」 from a week before). A bucket past its reset is not what is left: its
 * window started over and no CLI has reported the new one yet. It must never be the figure, on the dock or the phone.
 */
import {expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DockWeeklyUsageFigure} from '../src/components/DockWeeklyUsage';
import {phoneDateTime} from '../src/phoneTime';
import {weeklyUsageCardLines} from '../src/RemoteWeeklyUsageCard';
import type {WeeklyUsage} from '../src/weeklyUsage';
import {weeklyBucketNames, weeklyBucketReset, weeklyUsageFigure} from '../src/weeklyUsageDisplay';
import {toRemoteWeeklyUsage} from '../src/weeklyUsageRemote';

const NOW = Date.parse('2026-11-04T13:20:00.000Z');
const s = (iso: string) => Date.parse(iso) / 1000;
// The real snapshot's shape: read 10-28, every reset since passed.
const agyAllReset: WeeklyUsage = {provider: 'agy', source: 'statusline', connected: true, canConnect: true, checkedAt: '2026-10-28T02:06:28.383410+00:00', buckets: [
  {label: '추가 한도', remainingPercent: 100, resetsAt: s('2026-11-04T02:06:28Z')},
  {label: 'Gemini', remainingPercent: 12.8, resetsAt: s('2026-10-29T16:47:12Z')},
  {label: 'Gemini', remainingPercent: 100, resetsAt: s('2026-11-04T02:06:28Z')},
]};
const agyOneReset: WeeklyUsage = {...agyAllReset, checkedAt: '2026-11-04T10:00:00Z', buckets: [
  {label: 'Gemini', remainingPercent: 12.8, resetsAt: s('2026-10-29T16:47:12Z')},
  {label: 'Gemini', remainingPercent: 70, resetsAt: s('2026-11-08T02:00:00Z')},
  {label: 'Claude/GPT', remainingPercent: 45, resetsAt: s('2026-11-08T02:00:00Z')},
]};

test('a bucket past its reset is never the figure; the lowest of the buckets that still hold is', () => {
  expect(weeklyBucketReset({resetsAt: NOW / 1000}, NOW)).toBe(true);
  expect(weeklyBucketReset({resetsAt: NOW / 1000 + 1}, NOW)).toBe(false);
  expect(weeklyBucketReset({resetsAt: null}, NOW)).toBe(false);
  expect(weeklyUsageFigure(agyAllReset.buckets, NOW)).toEqual({lowest: null, holding: 0, reset: 3});
  const partly = weeklyUsageFigure(agyOneReset.buckets, NOW);
  expect(partly).toMatchObject({holding: 2, reset: 1});
  expect(partly.lowest?.remainingPercent).toBe(45);
  expect(weeklyUsageFigure([{label: '주간', remainingPercent: 63, resetsAt: null}], NOW).lowest?.remainingPercent).toBe(63);
  expect(weeklyUsageFigure([], NOW)).toEqual({lowest: null, holding: 0, reset: 0});
});

test('two buckets with the same label are told apart by their reset time, and by order when that is the same too', () => {
  const short = (r: number) => `R${r}`;
  expect(weeklyBucketNames(agyAllReset.buckets, short)).toEqual(['추가 한도', `Gemini(R${s('2026-10-29T16:47:12Z')})`, `Gemini(R${s('2026-11-04T02:06:28Z')})`]);
  expect(weeklyBucketNames([{label: 'Gemini', remainingPercent: 1, resetsAt: 5}, {label: 'Gemini', remainingPercent: 2, resetsAt: 5}], short)).toEqual(['Gemini(R5) 1', 'Gemini(R5) 2']);
  expect(weeklyBucketNames([{label: 'Gemini', remainingPercent: 1, resetsAt: null}, {label: 'Gemini', remainingPercent: 2, resetsAt: null}], short)).toEqual(['Gemini 1', 'Gemini 2']);
  expect(weeklyBucketNames([{label: '주간', remainingPercent: 1, resetsAt: null}], short)).toEqual(['주간']);
});

test('the dock says a reset window as reset, not as the week-old minimum, and says how old a stale value is', () => {
  const allReset = renderToStaticMarkup(<DockWeeklyUsageFigure row={agyAllReset} provider="agy" itemsLoaded now={NOW}/>);
  expect(allReset).toContain('초기화됨');
  expect(allReset).toContain('다음 CLI 사용 때 갱신');
  expect(allReset).not.toContain('12.8');
  expect(allReset).not.toContain('az-weekly__low');
  const partly = renderToStaticMarkup(<DockWeeklyUsageFigure row={agyOneReset} provider="agy" itemsLoaded now={NOW}/>);
  expect(partly).toContain('최소 45%');
  expect(partly).not.toContain('12.8');
  expect(partly).toContain('이전 값 · 3시간 전');
  expect(partly).toContain('1개 한도 초기화됨');
  // Old but not reset: the age is on the dock now, not only on the phone.
  const claude: WeeklyUsage = {provider: 'claude', source: 'statusline', connected: true, canConnect: true, checkedAt: '2026-11-04T08:36:42.367766+00:00', buckets: [{label: '주간', remainingPercent: 95, resetsAt: s('2026-11-10T00:00:00Z')}]};
  const stale = renderToStaticMarkup(<DockWeeklyUsageFigure row={claude} provider="claude" itemsLoaded now={NOW}/>);
  expect(stale).toContain('95%');
  expect(stale).toContain('이전 값 · 4시간 전');
});

test('the phone says the same: reset is reset, the figure comes from the buckets that still hold', () => {
  const [, , allReset] = weeklyUsageCardLines(toRemoteWeeklyUsage([agyAllReset]), NOW);
  expect(allReset).toMatchObject({provider: 'agy', state: 'stale', figure: '초기화됨', low: false});
  expect(allReset!.detail).toBe('이전 값 · 7일 전 · 다음 CLI 사용 때 갱신');
  const [, , partly] = weeklyUsageCardLines(toRemoteWeeklyUsage([agyOneReset]), NOW);
  expect(partly).toMatchObject({figure: '최소 45% 남음', low: false});
  // Names carry the phone's own date format, in whatever zone the phone is in.
  const when = (iso: string) => phoneDateTime(Date.parse(iso), NOW);
  expect(partly!.detail).toContain(`Gemini(${when('2026-10-29T16:47:12Z')}) 초기화됨`);
  expect(partly!.detail).toContain(`Gemini(${when('2026-11-08T02:00:00Z')}) 70%`);
  expect(partly!.detail).toContain('Claude/GPT 45%');
  expect(partly!.detail).toContain('이전 값 · 3시간 전 · 1개 한도 초기화됨');
  expect(partly!.detail).not.toContain('12.8');
});
