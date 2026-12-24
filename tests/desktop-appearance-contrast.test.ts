/**
 * The Mac app draws with src/desktopAppearance.css laid over src/appearanceTokens.css (index.css imports them in that
 * order). tests/remote-portal-colors.test.ts measures only the shared/portal palette, and the desktop palette's one
 * contrast check was a Playwright script outside `bun run test` (3 tokens on 2 surfaces). This reads both token files,
 * resolves the cascade the app actually gets in each desktop theme, and holds every text, state, accent and focus pair
 * to its WCAG 2 floor: 4.5:1 for text, 3:1 for the focus ring.
 *
 * Cascade, as the browser resolves it on <html data-desktop-appearance data-app-theme=…>:
 *   dark  = :root  →  :root[data-desktop-appearance]
 *   light = :root  →  :root[data-app-theme="gray"]  →  :root[data-desktop-appearance]  →  the desktop gray block
 * (the shared gray block and the desktop dark block have the same specificity, so the later file wins).
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const shared = read('src/appearanceTokens.css');
const desktop = read('src/desktopAppearance.css');
const index = read('src/index.css');

type Tokens = Record<string, string>;
function block(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} is declared`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(match => [match[1]!, match[2]!.trim()]));
}
const sharedDark = block(shared, ':root');
const sharedGray = block(shared, ':root[data-app-theme="gray"]');
const desktopDark = block(desktop, ':root[data-desktop-appearance],\n.workspace-theme-preview[data-app-theme="dark"]');
const desktopGray = block(desktop, ':root[data-desktop-appearance][data-app-theme="gray"],\n.workspace-theme-preview[data-app-theme="gray"]');
const themes = {
  dark: {...sharedDark, ...desktopDark},
  light: {...sharedDark, ...sharedGray, ...desktopDark, ...desktopGray},
} as const;

function resolve(theme: Tokens, name: string, seen: string[] = []): string | undefined {
  const value = theme[name];
  if (value === undefined || seen.includes(name)) return undefined;
  const ref = value.match(/^var\((--[a-z0-9-]+)\)$/);
  return ref ? resolve(theme, ref[1]!, [...seen, name]) : value;
}
function hex(theme: Tokens, name: string): string {
  const value = resolve(theme, name);
  expect(value, `${name} resolves`).toBeDefined();
  const short = value!.match(/^#([0-9a-fA-F]{3})$/);
  const full = short ? `#${[...short[1]!].map(c => c + c).join('')}` : value!;
  expect(full, `${name} is an opaque hex colour`).toMatch(/^#[0-9a-fA-F]{6}$/);
  return full.toLowerCase();
}
const luminance = (color: string) => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

const SURFACES = ['--bg', '--surface', '--raised', '--sunken'];
const TEXT = ['--ink', '--ink-2', '--ink-3', '--text-faint'];
const STATES = ['--ok', '--warn', '--danger', '--info', '--violet'];
const SEMANTIC = [...SURFACES, ...TEXT, ...STATES, '--accent', '--on-accent', '--focus-ring', '--term'];

test('the desktop palette is imported after the shared tokens, in that order', () => {
  const tokensAt = index.indexOf("@import './appearanceTokens.css';");
  expect(tokensAt).toBe(0);
  expect(index.indexOf("@import './desktopAppearance.css';")).toBeGreaterThan(tokensAt);
});

test('the light desktop block states every token the dark block states, so no dark value leaks into light', () => {
  const missing = Object.keys(desktopDark).filter(name => !(name in desktopGray));
  expect(missing).toEqual([]);
});

for (const [name, theme] of Object.entries(themes)) {
  test(`every semantic token resolves to an opaque colour in the desktop ${name} theme, with matching -rgb`, () => {
    for (const token of SEMANTIC) hex(theme, token);
    for (const token of SEMANTIC) {
      const rgb = resolve(theme, `${token}-rgb`);
      if (!rgb || !/^\d+ \d+ \d+$/.test(rgb)) continue;
      const value = hex(theme, token);
      expect(rgb, `${token}-rgb matches ${token} (${name})`).toBe([1, 3, 5].map(at => parseInt(value.slice(at, at + 2), 16)).join(' '));
    }
  });

  test(`text, state, accent and focus pairs keep their floor in the desktop ${name} theme`, () => {
    const failures: string[] = [];
    const check = (fg: string, bg: string, floor: number) => {
      const ratio = contrast(hex(theme, fg), hex(theme, bg));
      if (ratio < floor) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${floor}`);
    };
    for (const bg of SURFACES) {
      for (const fg of TEXT) check(fg, bg, 4.5); // body, secondary, captions, faint labels
      for (const fg of STATES) check(fg, bg, 4.5); // state words ("실행 중", "오래됨") are text, not only dots
      check('--focus-ring', bg, 3); // WCAG 2.4.11/1.4.11: the ring against what it sits on
    }
    check('--on-accent', '--accent', 4.5); // primary buttons, accent fills
    expect(failures, `desktop ${name}`).toEqual([]);
  });
}
