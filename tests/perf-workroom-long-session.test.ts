/**
 * 워크룸 긴 세션(T13) — 시간은 단언하지 않는다(perf-baseline.test.ts와 같은 이유). 여기서 보는 것:
 *  - 가짜 호스트가 사이드카와 같은 규칙(1,024자 조각·1MB 보관·8.5KB 쪽·스냅샷)으로 답하는가 — 하네스 숫자가 실제와 같은 길을 잰다는 근거;
 *  - 휴대폰 따라잡기 판정(createRemoteCatchUp)과 패널 배선;
 *  - 기준선의 MB 단위·측정별 회귀 비율(1.2), 커밋된 긴 세션 기준선 파일.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {LongSessionHost, longSessionBurst, longSessionEndMarker, LONG_SESSION_HOST_MAX_BUFFER_CHARS} from '../scripts/perf/workroomLongSessionHost';
import {createRemoteCatchUp, createTerminalReadPlan, WORKROOM_CATCH_UP_SNAPSHOT_PAGES} from '../src/aiTerminalScheduling';
import {AI_TERMINAL_PAGE_MAX_BYTES, AI_TERMINAL_PAGE_MAX_CHUNKS} from '../src/aiTerminalScreen';
import {compareBaselines, measurement, validateBaseline} from '../scripts/perf/stats';

const root = join(import.meta.dir, '..');

describe('long-session fixture host', () => {
  test('keeps the sidecar retention: 1,024-char chunks, oldest dropped past 1,000,000 chars', () => {
    const host = new LongSessionHost(100, 28, {headless: false});
    for (let burst = 0; burst < 150; burst++) host.append(longSessionBurst(burst, 100));
    expect(host.chunks.every(chunk => chunk.text.length <= 1024)).toBe(true);
    expect(host.buffered).toBeLessThanOrEqual(LONG_SESSION_HOST_MAX_BUFFER_CHARS);
    expect(host.buffered).toBe(host.chunks.reduce((sum, chunk) => sum + chunk.text.length, 0));
    expect(host.chunks[0]!.seq).toBeGreaterThan(1);
    expect(host.chunks.at(-1)!.seq).toBe(host.next);
  });
  test('answers reads in v1 pages and marks a read from before the retained window as truncated', async () => {
    const host = new LongSessionHost(100, 28, {headless: false});
    for (let burst = 0; burst < 150; burst++) host.append(longSessionBurst(burst, 100));
    const page = await host.read(5, false);
    expect(page.truncated).toBe(true);
    expect(page.hasMore).toBe(true);
    expect(page.chunks.length).toBeLessThanOrEqual(AI_TERMINAL_PAGE_MAX_CHUNKS);
    expect(new TextEncoder().encode(JSON.stringify(page.chunks)).length).toBeLessThanOrEqual(AI_TERMINAL_PAGE_MAX_BYTES);
    const tail = await host.read(host.next - 1, false);
    expect(tail).toMatchObject({truncated: false, hasMore: false, nextCursor: host.next});
    host.dispose();
  });
  test('a snapshot read returns the current screen in at most two pages, like the sidecar', async () => {
    const host = new LongSessionHost(100, 28);
    for (let burst = 0; burst < 40; burst++) host.append(longSessionBurst(burst, 100));
    host.append(`\r\x1b[2K${longSessionEndMarker('t')}\r\n› `);
    const first = await host.read(0, true);
    expect(first.truncated).toBe(true);
    const text = [first, ...(first.hasMore ? [await host.read(first.nextCursor, true)] : [])].flatMap(page => page.chunks.map(chunk => chunk.text)).join('');
    expect(text).toContain('LONG_SESSION_END_t');
    expect(text).not.toContain('line 0:');
    host.dispose();
  });
  test('the generator numbers every line once and redraws a status line per burst', () => {
    const text = longSessionBurst(3, 5);
    expect(text.startsWith('\r\x1b[2K')).toBe(true);
    expect((text.match(/line \d+/g) ?? [])).toEqual(['line 15', 'line 16', 'line 17', 'line 18', 'line 19']);
    expect(text).toContain('Working… 3');
  });
});

describe('phone catch-up (createRemoteCatchUp)', () => {
  test('jumps to the current screen after consecutive pages that all had more, and only then', () => {
    const catchUp = createRemoteCatchUp(3);
    expect(catchUp.read({hasMore: true}, true)).toBe('keep');
    expect(catchUp.read({hasMore: true}, true)).toBe('keep');
    expect(catchUp.read({hasMore: false}, true)).toBe('keep'); // a normal answer of a few pages resets the count
    expect(catchUp.read({hasMore: true}, true)).toBe('keep');
    expect(catchUp.read({hasMore: true}, true)).toBe('keep');
    expect(catchUp.read({hasMore: true}, true)).toBe('jump');
    expect(catchUp.read({hasMore: true}, true)).toBe('keep'); // counting starts over after a jump
  });
  test('a read past the retained window jumps when it can, else keeps the old reset', () => {
    expect(createRemoteCatchUp().read({truncated: true, hasMore: true}, true)).toBe('jump');
    expect(createRemoteCatchUp().read({truncated: true, hasMore: true}, false)).toBe('truncated');
  });
  test('never jumps when it cannot (an older Mac without snapshots, or the person reading back)', () => {
    const catchUp = createRemoteCatchUp();
    for (let i = 0; i < WORKROOM_CATCH_UP_SNAPSHOT_PAGES * 3; i++) expect(catchUp.read({hasMore: true}, false)).toBe('keep');
    expect(catchUp.read({hasMore: true}, true)).toBe('jump');
  });
  test('the panel takes every read decision from createTerminalReadPlan', () => {
    const source = readFileSync(join(root, 'src', 'AiTerminalPanel.tsx'), 'utf8');
    expect(source).toContain('const plan=createTerminalReadPlan(remote);');
    expect(source).toContain('const snapshot=plan.wantsSnapshot();');
    expect(source).toContain('plan.answer(r,snapshot,cursor.current,!snapshot&&readingBack())');
    expect(source).toContain('if(snapshot&&aiTerminalSnapshotUnsupported(e)){plan.snapshotUnsupported();');
    expect(source).toContain("if(r.session.state==='exited'&&!r.hasMore&&!jumped)return;");
  });
});

/**
 * The panel's poll loop without the timer and the terminal: the same plan, the same cursor rule (0 after a jump, else the
 * last written seq), and the same stop (no more output and not a jump — the exited-session return).
 */
async function drivePhone(host: LongSessionHost, plan = createTerminalReadPlan(true), start = 0, {readingBack = false, maxReads = 5000} = {}) {
  let cursor = start, reads = 0, jumps = 0, resets = 0, notices = 0;
  while (reads < maxReads) {
    const snapshot = plan.wantsSnapshot();
    reads++;
    const r = await host.read(cursor, snapshot);
    const step = plan.answer(r, snapshot, cursor, !snapshot && readingBack);
    if (step.reset) resets++;
    if (step.notice) notices++;
    if (step.jumped) { jumps++; cursor = 0; continue; }
    if (step.chunks.length) cursor = step.chunks.at(-1)!.seq;
    if (!r.hasMore) return {done: true, cursor, reads, jumps, resets, notices, plan};
  }
  return {done: false, cursor, reads, jumps, resets, notices, plan};
}
const flood = (host: LongSessionHost, bursts = 150, from = 0) => { for (let burst = from; burst < from + bursts; burst++) host.append(longSessionBurst(burst, 100)); };

describe('phone poll loop against the long-session host (createTerminalReadPlan)', () => {
  test('a Mac with a headless copy: the phone lands on the latest output in a few reads', async () => {
    const host = new LongSessionHost(100, 28);
    flood(host);
    const result = await drivePhone(host);
    expect(result).toMatchObject({done: true, cursor: host.next, jumps: 0});
    expect(result.reads).toBeLessThanOrEqual(3);
    host.dispose();
  });
  test('a Mac that answers the snapshot read with plain pages (no headless copy): one jump, then in order to the end', async () => {
    // Review 2026-11-30: before the fix this looped forever — 5,000 reads, 500 jumps, cursor 0.
    const host = new LongSessionHost(100, 28, {headless: false});
    flood(host);
    const result = await drivePhone(host);
    expect(result.done).toBe(true);
    expect(result.cursor).toBe(host.next);
    expect(result.jumps).toBe(1);
    expect(result.plan.canJump).toBe(false);
    // In order through the retained window: about one read per page, not thousands.
    expect(result.reads).toBeLessThan(host.chunks.length);
    // A later flood never jumps again and still reaches the end (the old reset-with-notice past the window).
    flood(host, 150, 150);
    const later = await drivePhone(host, result.plan, result.cursor);
    expect(later).toMatchObject({done: true, cursor: host.next, jumps: 0});
    expect(later.notices).toBe(1);
  });
  test('the first open of a short session keeps snapshots on (a plain answer there means "nothing to snapshot")', async () => {
    const host = new LongSessionHost(100, 28);
    host.append(longSessionBurst(0, 3));
    const opened = await drivePhone(host);
    expect(opened).toMatchObject({done: true, cursor: host.next});
    expect(opened.plan.canJump).toBe(true);
    flood(host, 150, 1);
    const later = await drivePhone(host, opened.plan, opened.cursor);
    expect(later).toMatchObject({done: true, cursor: host.next, jumps: 1});
    expect(later.reads).toBeLessThanOrEqual(3);
    host.dispose();
  });
  test('never jumps while the person reads back, and still reaches the end in order', async () => {
    const host = new LongSessionHost(100, 28);
    host.append(longSessionBurst(0, 3));
    const opened = await drivePhone(host);
    flood(host, 40, 1);
    const reading = await drivePhone(host, opened.plan, opened.cursor, {readingBack: true});
    expect(reading).toMatchObject({done: true, cursor: host.next, jumps: 0, resets: 0});
    expect(reading.reads).toBeGreaterThan(WORKROOM_CATCH_UP_SNAPSHOT_PAGES);
    host.dispose();
  });
  test('an exited session whose last answer is a jump does not stop on that stale answer', async () => {
    // A tiny window: the stale read is past the window (truncated) and already has no more output.
    for (const headless of [true, false]) {
      const host = new LongSessionHost(100, 28, {headless, maxBufferChars: 3000});
      host.append(longSessionBurst(0, 3));
      const opened = await drivePhone(host);
      flood(host, 20, 1);
      host.append(`\r\x1b[2K${longSessionEndMarker('x')}\r\n`);
      const stale = await host.read(opened.cursor, false);
      expect(stale).toMatchObject({truncated: true, hasMore: false});
      const result = await drivePhone(host, opened.plan, opened.cursor);
      expect(result).toMatchObject({done: true, cursor: host.next});
      expect(result.jumps).toBe(1);
      host.dispose();
    }
  });
});

describe('baseline: MB unit and per-measurement ratio', () => {
  const m = (samples: number[], extra: Parameters<typeof measurement>[0] extends infer T ? Partial<T> : never = {}) =>
    measurement({unit: 'ms', samples, method: 'fixture measurement method', reproducible: true, ...extra});
  test('a measurement-level 1.2 ratio fails a 25% regression that the default 1.5 would pass', () => {
    const base = {measurements: {a: m([1000, 1000, 1000], {regressionRatio: 1.2, regressionFloor: 100}), b: m([1000, 1000, 1000], {regressionFloor: 100})}};
    const current = {measurements: {a: m([1250, 1250, 1250], {regressionFloor: 100}), b: m([1250, 1250, 1250], {regressionFloor: 100})}};
    const result = compareBaselines(base, current);
    expect(result.regressed).toEqual(['a']);
  });
  test('the committed baseline file decides the ratio: a looser current ratio cannot hide a regression', () => {
    const base = {measurements: {a: m([100, 100, 100], {regressionRatio: 1.2, regressionFloor: 5})}};
    const current = {measurements: {a: m([130, 130, 130], {regressionRatio: 2, regressionFloor: 5})}};
    expect(compareBaselines(base, current).regressed).toEqual(['a']);
  });
  test('a stricter --ratio from the caller still applies over a looser measurement ratio', () => {
    const base = {measurements: {a: m([100, 100, 100], {regressionRatio: 1.5, regressionFloor: 5})}};
    const current = {measurements: {a: m([130, 130, 130], {regressionFloor: 5})}};
    expect(compareBaselines(base, current).regressed).toEqual([]);
    expect(compareBaselines(base, current, {ratio: 1.2}).regressed).toEqual(['a']);
  });
  test('MB is a valid unit and a ratio must be above 1', () => {
    const doc = (extra: object) => ({schemaVersion: 1, measuredAt: '2026-11-30T00:00:00.000Z',
      environment: {machineModel: 'Mac', cpuModel: 'M', cpuCount: 8, totalMemoryGiB: 16, os: 'Darwin', bunVersion: '1', gitHead: 'abc', gitDirty: false, loadavgStart: [1, 1, 1], loadavgEnd: [1, 1, 1]},
      measurements: {'x.y': {...measurement({unit: 'MB', samples: [7, 8, 9], method: 'fixture measurement method', reproducible: true}), ...extra}}});
    expect(validateBaseline(doc({}))).toEqual([]);
    expect(validateBaseline(doc({regressionRatio: 1})).some(p => p.includes('regressionRatio'))).toBe(true);
  });
  test('the committed long-session baseline has both surfaces, every metric and the 20% ratio', () => {
    const doc = JSON.parse(readFileSync(join(root, 'docs', 'perf', 'workroom-long-session.json'), 'utf8'));
    expect(validateBaseline(doc)).toEqual([]);
    for (const surface of ['desktop', 'phone']) for (const metric of ['catch-up', 'chunk-p95', 'frame-p95', 'long-tasks', 'heap', 'reopen-first-frame']) {
      const entry = doc.measurements[`workroom.long.${surface}.${metric}`];
      expect(entry).toBeDefined();
      expect(entry.regressionRatio).toBe(1.2);
      expect(entry.loadavg.start.length).toBe(3);
    }
    expect(doc.measurements['workroom.long.phone.heap'].unit).toBe('MB');
    // Recorded from a committed tree; the desktop reopen samples swing too much to gate at 20%, so it is shown, not gated.
    expect(doc.environment.gitDirty).toBe(false);
    expect(doc.measurements['workroom.long.desktop.reopen-first-frame'].reproducible).toBe(false);
    expect(doc.measurements['workroom.long.phone.reopen-first-frame'].reproducible).toBe(true);
    // Floors scale with their metric: a sub-millisecond chunk p95 is not given an 8 ms allowance.
    expect(doc.measurements['workroom.long.desktop.chunk-p95'].regressionFloor).toBeLessThanOrEqual(1);
  });
  test('the committed pre-fix run backs the phone catch-up headline', () => {
    const before = JSON.parse(readFileSync(join(root, 'docs', 'perf', 'workroom-long-session.before-fix.json'), 'utf8'));
    const after = JSON.parse(readFileSync(join(root, 'docs', 'perf', 'workroom-long-session.json'), 'utf8'));
    expect(validateBaseline(before)).toEqual([]);
    const id = 'workroom.long.phone.catch-up';
    expect(before.measurements[id].median).toBeGreaterThan(after.measurements[id].median * 10);
    expect(compareBaselines(before, after).rows.find(row => row.id === id)?.verdict).toBe('improved');
  });
});
