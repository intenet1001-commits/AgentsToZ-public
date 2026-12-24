/**
 * The phone portal draws with the desktop's tokens (phone audit 2026-11-08, finding 4). src/remote-control-portal.css used
 * to redefine them at its top (`html:root { --bg:#0d1720 … --accent:#63d4c0 … }` and a light twin) — a slate-and-teal phone
 * beside a warm-stone, copper desktop — and kept a `--mint` alias, the accent standing in for 「online」, and literal
 * shadows/backdrops. This reads the stylesheet and the token file, and checks the contrast of the pairs the portal draws
 * with the token values themselves, in both themes.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const repo = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const portal = repo('src/remote-control-portal.css');
const tokens = repo('src/appearanceTokens.css');
const rules = portal.replace(/\/\*[\s\S]*?\*\//g, '');

test('the portal does not redefine the desktop tokens, and keeps no teal alias', () => {
  expect(portal.startsWith("@import './appearanceTokens.css';")).toBe(true);
  expect(rules).not.toMatch(/html:root/);
  for (const token of ['--bg', '--surface', '--raised', '--sunken', '--line', '--ink', '--ink-2', '--ink-3', '--accent', '--accent-rgb', '--on-accent', '--info', '--violet', '--shadow']) {
    expect(rules).not.toMatch(new RegExp(`(^|[;{\\s])${token.replace(/-/g, '\\-')}\\s*:`, 'm'));
  }
  expect(rules).not.toContain('--mint');
});

test('no colour literal in the portal stylesheet: tokens, or rgb(var(--*-rgb) / a)', () => {
  expect(rules.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  expect(rules.match(/rgba?\(\s*\d[^)]*\)/g) ?? []).toEqual([]);
  expect(rules.match(/var\(--[a-z0-9-]+,\s*#[^)]*\)/g) ?? []).toEqual([]);
});

test('「online」 is the fixed state colour, not the accent; text on an accent fill is --on-accent', () => {
  expect(rules).toContain('.remote-state--online { background: var(--ok-soft); color: var(--ok); }');
  expect(rules).toContain('.remote-host-dot--online { background: var(--ok); }');
  // The healthy 「응답 중」 liveness line and a running project are states too (review 2026-11-09): copper read as a warning.
  expect(rules).toContain('.remote-toolbar div { color: var(--ok);');
  expect(rules).toContain('.remote-project-status--running { color: var(--ok); }');
  for (const rule of rules.match(/[^{}]+\{[^{}]*background:\s*var\(--accent\)[^{}]*\}/g) ?? []) {
    if (/\bcolor:/.test(rule.slice(rule.indexOf('{')))) expect(rule).toMatch(/[{;\s]color:\s*var\(--on-accent\)/);
  }
});

// ---- Contrast, from the token values (WCAG 2 relative luminance). ----
function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = tokens.slice(start, tokens.indexOf('\n}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map(match => [match[1]!, match[2]!]));
}
const dark = block(':root');
const light = {...dark, ...block(':root[data-app-theme="gray"]')};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

for (const [name, theme] of [['dark', dark], ['light', light]] as const) {
  test(`the portal's pairs keep their contrast in the ${name} theme`, () => {
    const pairs: Array<[string, string, number]> = [
      ['--on-accent', '--accent', 4.5], // the primary buttons and accent fills
      ['--ink', '--surface', 4.5], ['--ink-2', '--surface', 4.5], ['--ink-3', '--bg', 4.5], ['--ink-2', '--sunken', 4.5], // text, secondary buttons
      // State colours are read as words (「연결됨」, 「응답 중」, 「오래됨」), so they are text: 4.5:1 on a card, the page and a well.
      ['--ok', '--surface', 4.5], ['--warn', '--surface', 4.5], ['--danger', '--surface', 4.5],
      ['--ok', '--bg', 4.5], ['--warn', '--bg', 4.5], ['--ok', '--sunken', 4.5], ['--warn', '--sunken', 4.5],
      // --text-faint is used as label text across the app and portal.
      ['--text-faint', '--bg', 4.5], ['--text-faint', '--surface', 4.5], ['--text-faint', '--raised', 4.5], ['--text-faint', '--sunken', 4.5],
      ['--accent', '--surface', 3], // accent icons on a card
    ];
    for (const [fg, bg, floor] of pairs) {
      expect(theme[fg], `${fg} in ${name}`).toBeDefined();
      expect(theme[bg], `${bg} in ${name}`).toBeDefined();
      expect(contrast(theme[fg]!, theme[bg]!), `${fg} on ${bg} (${name})`).toBeGreaterThanOrEqual(floor);
    }
  });
}
