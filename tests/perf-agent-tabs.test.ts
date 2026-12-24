/**
 * F14 측정 스크립트의 모양만 본다 — 숫자 자체는 단언하지 않는다(실제 CEF·기기 부하에 따라 흔들린다).
 * 실제 숫자는 `bun scripts/perf/agent-tabs.ts`가 docs/perf/agent-tabs.json에 남긴다.
 */
import {describe, expect, test} from 'bun:test';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {agentTabsBaseline, agentTabsMeasurements, phaseCpuPercent, type AgentTabsReport} from '../scripts/perf/agent-tabs';
import {validateBaseline} from '../scripts/perf/stats';

const sample = (at: number, rssMB: number, cpuS: number, renderers = 1) => ({at, processes: 4 + renderers, rssMB, byType: {browser: {count: 1, rssMB: rssMB / 2, cpuS: cpuS / 2}, renderer: {count: renderers, rssMB: rssMB / 2, cpuS: cpuS / 2}}});
const report = (tabs = 4): AgentTabsReport => ({
  tabs, opens: Array(tabs).fill(120), loads: Array(tabs).fill(300), reads: Array.from({length: tabs}, () => [4, 5, 6]), readFailures: Array(tabs).fill(0),
  screenshots: [{ok: true, ms: 40}, ...Array(tabs - 1).fill({ok: false, ms: 5000, error: 'timeout'})], closes: Array(tabs).fill(30), targetsAfterClose: 1,
  phases: [
    {label: 'person-tab-only', ms: 5000, start: sample(0, 400, 1), end: sample(5000, 410, 1.5)},
    {label: 'agent-tabs-idle', ms: 6000, start: sample(10000, 700, 3, 1 + tabs), end: sample(16000, 720, 3.6, 1 + tabs)},
    {label: 'agent-tabs-busy', ms: 7500, start: sample(16000, 720, 3.6, 1 + tabs), end: sample(23500, 760, 6.6, 1 + tabs)},
    {label: 'after-close', ms: 5000, start: sample(25000, 500, 7, 1), end: sample(30000, 480, 7.2, 1)},
  ],
});
const env = {machineModel: 'Mac', cpuModel: 'Apple M', cpuCount: 8, totalMemoryGiB: 16, os: 'Darwin', bunVersion: '1', gitHead: 'abc', gitDirty: false, loadavgStart: [1], loadavgEnd: [1]};

describe('F14 AI background tab measurements', () => {
  test('the report becomes a valid perf:baseline-shaped document with machine and build', () => {
    const doc = agentTabsBaseline(report(), env, '2026-11-30T00:00:00.000Z');
    expect(validateBaseline(doc)).toEqual([]);
    expect(doc.environment.gitHead).toBe('abc');
    expect(Object.keys(doc.measurements).sort()).toEqual([
      'browser.agent-tabs.close', 'browser.agent-tabs.cpu-busy-pct', 'browser.agent-tabs.cpu-idle-pct', 'browser.agent-tabs.load', 'browser.agent-tabs.open', 'browser.agent-tabs.read',
      'browser.agent-tabs.rss-after-close-mb', 'browser.agent-tabs.rss-busy-mb', 'browser.agent-tabs.rss-idle-mb', 'browser.agent-tabs.rss-person-only-mb', 'browser.agent-tabs.screenshot',
    ]);
    // Real CEF on one machine: shown, never judged as a regression.
    for (const m of Object.values(doc.measurements)) expect(m.reproducible).toBe(false);
    expect(doc.measurements['browser.agent-tabs.read']!.samples).toHaveLength(12);
    expect(doc.measurements['browser.agent-tabs.screenshot']!.notes).toContain('1/4');
    expect(doc.measurements['browser.agent-tabs.rss-idle-mb']!.notes).toContain('탭당 +78MB');
  });
  test('CPU is the whole tree\'s CPU time over the phase\'s wall time, per core', () => {
    expect(phaseCpuPercent(report().phases[2]!)).toBe(40);
    expect(phaseCpuPercent({label: 'x', ms: 0, start: sample(5, 1, 2), end: sample(5, 1, 3)})).toBe(0);
  });
  test('more than the real AI tab limit, or a missing phase, is refused', () => {
    expect(() => agentTabsMeasurements(report(5))).toThrow('1..4');
    const r = report();
    r.phases = r.phases.filter(p => p.label !== 'agent-tabs-busy');
    expect(() => agentTabsMeasurements(r)).toThrow('agent-tabs-busy');
  });
  test('a recorded result, when present, stays valid', () => {
    const path = join(import.meta.dir, '..', 'docs', 'perf', 'agent-tabs.json');
    if (!existsSync(path)) return;
    expect(validateBaseline(JSON.parse(readFileSync(path, 'utf8')))).toEqual([]);
  });
});
