import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { scrollFadeOf, watchScrollFade } from '../src/workroomScrollFade';
import { inlineCommandHelpButtonShown, inlineImeHintShown } from '../src/workroomComposerHelp';

test('a row that fits has no fade', () => { expect(scrollFadeOf(0, 300, 300)).toBe(''); expect(scrollFadeOf(0, 300, 300.5)).toBe(''); });
test('more to the right fades the end', () => { expect(scrollFadeOf(0, 300, 520)).toBe('end'); });
test('scrolled to the end fades the start only', () => { expect(scrollFadeOf(220, 300, 520)).toBe('start'); });
test('in the middle both edges fade', () => { expect(scrollFadeOf(100, 300, 520)).toBe('both'); });

// ── watchScrollFade with minimal fakes (no DOM library in this repo) ──
type FakeRow = { scrollLeft: number; clientWidth: number; scrollWidth: number; isConnected: boolean; dataset: Record<string, string>;
  listeners: number; addEventListener(): void; removeEventListener(): void };
const fakeRow = (): FakeRow => ({ scrollLeft: 0, clientWidth: 100, scrollWidth: 300, isConnected: true, dataset: {}, listeners: 0,
  addEventListener() { this.listeners++; }, removeEventListener() { this.listeners--; } });
const saved = { MO: globalThis.MutationObserver, RO: globalThis.ResizeObserver, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
afterEach(() => {
  globalThis.MutationObserver = saved.MO; globalThis.ResizeObserver = saved.RO;
  globalThis.requestAnimationFrame = saved.raf; globalThis.cancelAnimationFrame = saved.caf;
});
function harness() {
  let onMutate: ((records: unknown[]) => void) | null = null;
  const observed = new Set<unknown>();
  const frames: Array<() => void> = [];
  (globalThis as any).MutationObserver = class { constructor(cb: (r: unknown[]) => void) { onMutate = cb; } observe() {} disconnect() { onMutate = null; } };
  (globalThis as any).ResizeObserver = class { observe(t: unknown) { observed.add(t); } unobserve(t: unknown) { observed.delete(t); } disconnect() { observed.clear(); } };
  (globalThis as any).requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length; };
  (globalThis as any).cancelAnimationFrame = () => { frames.length = 0; };
  let rows: FakeRow[] = [];
  let queries = 0;
  const root = { querySelectorAll: () => { queries++; return rows; } } as unknown as HTMLElement;
  const record = (insideTerminal: boolean) => ({ target: { nodeType: 1, closest: (sel: string) => (insideTerminal && sel === '.ai-terminal-screen' ? {} : null) } });
  return {
    root, observed, frames, setRows: (next: FakeRow[]) => { rows = next; }, queries: () => queries,
    mutate: (...records: unknown[]) => onMutate?.(records), record,
    flush: () => { const run = frames.splice(0); for (const f of run) f(); },
  };
}

test('terminal output churn does not rescan the view', () => {
  const h = harness();
  const stop = watchScrollFade(h.root, '.ai-terminal-keys', '.ai-terminal-screen');
  const before = h.queries();
  for (let i = 0; i < 50; i++) h.mutate(h.record(true));
  h.flush();
  expect(h.queries()).toBe(before);
  stop();
});

test('many mutations outside the terminal coalesce into one scan per frame', () => {
  const h = harness();
  const stop = watchScrollFade(h.root, '.ai-terminal-keys', '.ai-terminal-screen');
  const before = h.queries();
  for (let i = 0; i < 20; i++) h.mutate(h.record(false));
  expect(h.queries()).toBe(before);
  h.flush();
  expect(h.queries()).toBe(before + 1);
  stop();
});

test('a remounted row releases the detached one instead of piling up', () => {
  const h = harness();
  const first = fakeRow();
  h.setRows([first]);
  const stop = watchScrollFade(h.root, '.ai-terminal-keys', '.ai-terminal-screen');
  expect(first.dataset.scrollFade).toBe('end');
  expect(h.observed.has(first)).toBe(true);
  first.isConnected = false;
  const second = fakeRow();
  h.setRows([second]);
  h.mutate(h.record(false)); h.flush();
  expect(h.observed.has(first)).toBe(false);
  expect(first.listeners).toBe(0);
  expect(h.observed.has(second)).toBe(true);
  expect(h.observed.size).toBe(1);
  stop();
  expect(second.listeners).toBe(0);
  expect(second.dataset.scrollFade).toBeUndefined();
});

test('the session view ignores the terminal host when watching rows', () => {
  const source = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  expect(source).toContain("watchScrollFade(root,'.ai-terminal-keys, .ai-terminal-view-controls','.ai-terminal-screen, .ai-terminal-readable')");
});

// ── inline 「?」 sizing and the composer note ──
test('the compact 26px 「?」 applies only to a wide fine-pointer window', () => {
  const css = readFileSync(new URL('../src/AiTerminalPanel.css', import.meta.url), 'utf8');
  const base = css.match(/^\.ai-terminal-panel \.ai-terminal-command-head \.ai-terminal-command-help \{[^}]*\}/m)?.[0] ?? '';
  expect(base).not.toBe('');
  expect(base).not.toMatch(/width:26px/);
  expect(css).toMatch(/@media \(min-width:641px\) and \(pointer:fine\) \{ \.ai-terminal-panel \.ai-terminal-command-head \.ai-terminal-command-help \{ width:26px;/);
});

test('only the desktop inline composer folds its note behind 「?」', () => {
  expect(inlineImeHintShown({ remote: false, popout: false, commandHelp: false })).toBe(false);
  expect(inlineImeHintShown({ remote: false, popout: false, commandHelp: true })).toBe(true);
  expect(inlineImeHintShown({ remote: false, popout: true, commandHelp: false })).toBe(true);
  expect(inlineImeHintShown({ remote: true, popout: false, commandHelp: false })).toBe(true);
  expect(inlineCommandHelpButtonShown({ remote: false, popout: false, commandHelp: false })).toBe(true);
  expect(inlineCommandHelpButtonShown({ remote: true, popout: false, commandHelp: false })).toBe(false);
  expect(inlineCommandHelpButtonShown({ remote: false, popout: true, commandHelp: false })).toBe(false);
});
