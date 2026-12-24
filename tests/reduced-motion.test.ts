/**
 * DESIGN_SYSTEM.md: 「움직임 줄이기 설정에서는 장식 애니메이션을 중단한다.」 Nineteen selector-scoped
 * prefers-reduced-motion blocks covered their own components only: the guide banner's infinite pulse, the slide-in
 * toast and Tailwind animate-pulse kept moving. index.css now ends with one global block. It collapses durations
 * (so animationend/transitionend still fire) instead of removing animations, and lets spinners keep turning, slower —
 * a frozen spinner reads as a hung app.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = read('src/index.css');
const tokens = read('src/appearanceTokens.css');

const GLOBAL = '@media (prefers-reduced-motion: reduce) {';
const globalBlock = () => {
  const start = index.lastIndexOf(GLOBAL);
  expect(start).toBeGreaterThan(0);
  return index.slice(start);
};

test('index.css ends with one global reduced-motion block that collapses every animation and transition', () => {
  const block = globalBlock();
  // Last in the file, so no later rule of equal weight wins back an animation.
  expect(block.trimEnd().endsWith('}\n}') || block.trimEnd().endsWith('}}')).toBe(true);
  expect(block.match(/\{/g)?.length).toBe(3);
  const everything = block.match(/\{\s*([^{}]+)\{([^{}]*)\}/);
  expect(everything?.[1]!.split(',').map(part => part.trim())).toEqual(['*:not(.animate-spin)', '*::before', '*::after']);
  const body = everything![2]!;
  expect(body).toMatch(/animation-duration:\s*\.001ms !important;/);
  expect(body).toMatch(/animation-iteration-count:\s*1 !important;/);
  expect(body).toMatch(/transition-duration:\s*\.001ms !important;/);
  // Not `animation: none` / `transition: none`: code that waits for the end events must still get them.
  expect(body).not.toMatch(/(?:animation|transition)\s*:\s*none/);
});

test('spinners keep turning under reduced motion, slower, instead of freezing', () => {
  const spin = globalBlock().match(/\.animate-spin\s*\{([^{}]*)\}/);
  expect(spin?.[1]).toMatch(/animation-duration:\s*1\.6s !important;/);
  expect(spin?.[1]).not.toMatch(/animation(?:-name)?\s*:\s*none/);
});

test('the decorative animations the scoped blocks missed are not exempted', () => {
  // The infinite banner pulse and the slide-in still exist and are matched by `*:not(.animate-spin)`.
  expect(index).toMatch(/\.guide-mode-banner\s*\{\s*animation: guide-banner-pulse [^;]*infinite;/);
  expect(index).toContain('.animate-slide-in-right {');
  const selectors = globalBlock().match(/\{\s*([^{}]+)\{/)![1]!;
  for (const name of ['guide-mode-banner', 'animate-pulse', 'animate-slide-in-right']) expect(selectors).not.toContain(name);
});

test('motion tokens are named once, in the shared tokens', () => {
  expect(tokens).toMatch(/:root \{[^}]*--dur-fast: 120ms; --dur-pane: 160ms; --ease-out: cubic-bezier\(\.23,1,\.32,1\);/);
});

// ---- DS-12: the CJK fallback follows the UI language (tokens file, read here with the other global rules). ----
const DEFAULT_SANS = '--font-sans:"Manrope Variable",Manrope,"Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Segoe UI","Malgun Gothic",sans-serif;';

test('Korean keeps the default font stack byte for byte; Japanese and Simplified Chinese put their own CJK fonts first', () => {
  const root = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('\n}', tokens.indexOf(':root {')));
  expect(root).toContain(DEFAULT_SANS);
  expect(tokens.split('--font-sans:').length - 1).toBe(3);
  const stack = (lang: string) => tokens.match(new RegExp(`:root:lang\\(${lang}\\) \\{\\s*--font-sans:([^;]+);\\s*\\}`))?.[1] ?? '';
  const order = (value: string, first: string, after: string) => {
    expect(value.indexOf(first), `${first} in ${value}`).toBeGreaterThan(0);
    expect(value.indexOf(first)).toBeLessThan(value.indexOf(after));
  };
  const ja = stack('ja'), zh = stack('zh-CN');
  for (const value of [ja, zh]) {
    expect(value.startsWith('"Manrope Variable",Manrope,')).toBe(true);
    expect(value.endsWith('sans-serif')).toBe(true);
    expect(value).not.toContain('Pretendard');
  }
  order(ja, '"Hiragino Sans"', '"Apple SD Gothic Neo"');
  order(ja, '"Yu Gothic UI"', '"Malgun Gothic"');
  order(zh, '"PingFang SC"', '"Apple SD Gothic Neo"');
  order(zh, '"Microsoft YaHei UI"', '"Malgun Gothic"');
});
