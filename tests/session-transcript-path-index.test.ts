import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createSessionTranscriptPathIndex} from '../src/sessionTranscriptPathIndex';

function harness(initial: Record<string, string>, options: {ttlMs?: number; forcedMinGapMs?: number} = {}) {
  let clock = 1_000_000;
  let scans = 0;
  let folder: Record<string, string> | null = {...initial};
  const index = createSessionTranscriptPathIndex({
    scan: () => { scans += 1; return folder ? new Map(Object.entries(folder)) : null; },
    ttlMs: options.ttlMs ?? 30_000,
    forcedMinGapMs: options.forcedMinGapMs ?? 1_000,
    now: () => clock,
  });
  return {
    index,
    scans: () => scans,
    advance: (ms: number) => { clock += ms; },
    put: (id: string, path: string) => { folder = {...(folder ?? {}), [id]: path}; },
    unreadable: () => { folder = null; },
    readable: (next: Record<string, string>) => { folder = {...next}; },
  };
}

describe('session transcript path index', () => {
  test('one pass over many rows the index does not hold rescans the folder once, not once per row', () => {
    const h = harness({kept: '/t/kept.jsonl'});
    expect(h.index.find('kept')).toBe('/t/kept.jsonl');
    expect(h.scans()).toBe(1);
    // The next snapshot, five seconds later: 57 rows older than the index keeps (the count measured on 2026-11-24).
    h.advance(5_000);
    for (let row = 0; row < 57; row += 1) expect(h.index.find(`old-${row}`)).toBeUndefined();
    expect(h.scans()).toBe(2);
    // Rows the index holds never ask for a rescan.
    for (let row = 0; row < 40; row += 1) expect(h.index.find('kept')).toBe('/t/kept.jsonl');
    expect(h.scans()).toBe(2);
  });

  test('a transcript that appears later is still found by the next forced lookup', () => {
    const h = harness({});
    expect(h.index.find('new')).toBeUndefined();
    const scansAfterMiss = h.scans();
    expect(scansAfterMiss).toBe(1);
    h.put('new', '/t/new.jsonl');
    // Inside the forced gap the last rescan still answers.
    h.advance(999);
    expect(h.index.find('new')).toBeUndefined();
    expect(h.scans()).toBe(scansAfterMiss);
    // After it, a miss looks again — long before the 30 s TTL.
    h.advance(1);
    expect(h.index.find('new')).toBe('/t/new.jsonl');
    expect(h.scans()).toBe(scansAfterMiss + 1);
  });

  test('ordinary lookups reuse the index for the TTL and rescan after it', () => {
    const h = harness({a: '/t/a.jsonl'}, {ttlMs: 30_000});
    expect(h.index.current().get('a')).toBe('/t/a.jsonl');
    h.advance(29_999);
    h.put('b', '/t/b.jsonl');
    expect(h.index.current().has('b')).toBe(false);
    expect(h.scans()).toBe(1);
    h.advance(1);
    expect(h.index.current().get('b')).toBe('/t/b.jsonl');
    expect(h.scans()).toBe(2);
  });

  test('a forced lookup is not held back by the TTL', () => {
    const h = harness({a: '/t/a.jsonl'});
    h.index.current();
    h.advance(5_000);
    h.put('b', '/t/b.jsonl');
    expect(h.index.current(true).get('b')).toBe('/t/b.jsonl');
    expect(h.scans()).toBe(2);
  });

  test('an unreadable folder keeps the last index and is not retried for every row', () => {
    const h = harness({a: '/t/a.jsonl'});
    expect(h.index.find('a')).toBe('/t/a.jsonl');
    h.unreadable();
    h.advance(60_000);
    for (let row = 0; row < 20; row += 1) expect(h.index.find(`missing-${row}`)).toBeUndefined();
    // One retry (the TTL passed); every other lookup of the pass reuses that answer.
    expect(h.scans()).toBe(2);
    expect(h.index.find('a')).toBe('/t/a.jsonl');
    h.readable({a: '/t/a2.jsonl'});
    h.advance(1_000);
    expect(h.index.find('a')).toBe('/t/a2.jsonl');
  });

  test('a clock that went backwards does not keep an old index for the length of the jump', () => {
    let clock = 5_000_000;
    let scans = 0;
    const index = createSessionTranscriptPathIndex({scan: () => { scans += 1; return new Map(); }, ttlMs: 30_000, forcedMinGapMs: 1_000, now: () => clock});
    index.current();
    clock -= 3_600_000;
    index.current();
    expect(scans).toBe(2);
  });

  test('the host reads Claude transcript paths through this index', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
    expect(source).toContain('createSessionTranscriptPathIndex({');
    expect(source).toContain('forcedMinGapMs: CLAUDE_SESSION_METADATA_FORCED_RESCAN_MIN_GAP_MS');
    // The folder walk itself is never called per lookup outside the index.
    expect(source.match(/scanClaudeSessionMetadataPaths\(/g)?.length).toBe(1);
  });
});
