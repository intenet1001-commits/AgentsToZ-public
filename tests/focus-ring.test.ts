/**
 * Keyboard focus is an opaque ring (DESIGN_SYSTEM.md: "--accent-line는 경계용이며 키보드 초점에는 불투명한 --accent").
 * The Workroom's own inputs used to replace the global 2px ring with the translucent --accent-line border and a soft
 * halo — 1.6-2.2:1 against the field — and its mention/chip/menu buttons showed only a soft fill. This holds:
 *   - a --focus-ring token in both token files, resolving to an opaque colour at 3:1 on every surface (all four
 *     themes: shared dark/light, desktop dark/light — the desktop pairs are in tests/desktop-appearance-contrast.test.ts);
 *   - a zero-specificity ring for links, summaries and custom tab stops;
 *   - no :focus-visible rule anywhere in src/ that drops the outline without drawing an opaque ring instead.
 */
import {expect, test} from 'bun:test';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const SRC = join(import.meta.dir, '..', 'src');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const read = (file: string) => strip(readFileSync(join(SRC, file), 'utf8'));
const tokens = read('appearanceTokens.css');
const desktop = read('desktopAppearance.css');
const index = read('index.css');
const panel = read('AiTerminalPanel.css');

/** Innermost rules (selector + body); rules inside @media/@layer/@container are found as their own innermost rule. */
const rulesOf = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({selector: match[1]!.trim(), body: match[2]!}));
// The opaque ring colours themselves — not --accent-soft / --accent-line, which are translucent.
const OPAQUE_RING = /var\(--(?:focus-ring|accent|at-accent)\s*[,)]/;

test('--focus-ring is the opaque accent in the shared tokens and in both desktop blocks', () => {
  expect(tokens).toMatch(/:root \{[^}]*--focus-ring: var\(--accent\);/);
  const desktopBlocks = desktop.match(/\{[^{}]*\}/g) ?? [];
  expect(desktopBlocks.length).toBe(2);
  for (const body of desktopBlocks) expect(body).toContain('--focus-ring: var(--accent);');
});

test('links, summaries and custom tab stops get the ring at zero specificity; tabindex="-1" targets are left alone', () => {
  const rule = rulesOf(index).find(({selector}) => selector.startsWith(':where(a, summary'));
  expect(rule?.selector).toBe(':where(a, summary, [tabindex]:not([tabindex^="-"])):focus-visible');
  expect(rule?.body).toMatch(/outline:\s*2px solid var\(--focus-ring\)/);
  for (const selector of ['input:focus-visible,\ntextarea:focus-visible,\nselect:focus-visible', 'button:focus-visible']) {
    const global = rulesOf(index).find(item => item.selector === selector);
    expect(global?.body, selector).toMatch(/outline:\s*2px solid var\(--focus-ring\)/);
  }
});

test('the Workroom inputs and menu buttons keep an opaque 2px ring on keyboard focus', () => {
  const focusRules = rulesOf(panel).filter(({selector}) => selector.includes(':focus-visible'));
  for (const target of ['.ai-terminal-select', '.ai-terminal-textarea', '.ai-terminal-command textarea', '.ai-terminal-history-filter-input',
    '.ai-terminal-mention-menu button', '.ai-terminal-image-chip button', '.workroom-header-menu-item']) {
    const rings = focusRules.filter(({selector, body}) => selector.includes(target) && /outline:\s*2px solid var\(--focus-ring/.test(body));
    expect(rings.length, `${target}:focus-visible draws the --focus-ring outline`).toBeGreaterThan(0);
  }
  // Hover keeps its soft fill only: the ring is in a :focus-visible-only rule, so a mouse pass shows no outline.
  for (const {selector, body} of rulesOf(panel).filter(rule => rule.selector.includes(':hover'))) {
    expect(body, selector).not.toMatch(/outline:\s*2px/);
  }
});

/**
 * Rules outside this change's files that still drop the ring for the translucent pattern. Each entry must still exist
 * (a fixed one fails until it is removed here), and no new file may join the list.
 */
const KNOWN_GAPS = new Set([
  'WorkroomBrowserFrameBar.css :: .wb-bar .wb-omnibox-input:focus-visible', // the field's wrapper draws --accent-line + halo on :focus-within
  'RemoteWorkroomAttachBar.css :: .ai-terminal-panel .ai-terminal-remote-attach-menu [role=menuitem]:hover:not(:disabled),\n.ai-terminal-panel .ai-terminal-remote-attach-menu [role=menuitem]:focus-visible', // soft fill only
]);

test('no :focus-visible rule in src/ removes the outline without an opaque ring in its place', () => {
  const files = readdirSync(SRC, {recursive: true}).map(String).filter(file => file.endsWith('.css'));
  expect(files.length).toBeGreaterThan(10);
  const offenders: string[] = [];
  for (const file of files) {
    for (const {selector, body} of rulesOf(read(file))) {
      if (!selector.includes(':focus-visible')) continue;
      if (!/(?:^|[;\s])outline\s*:\s*(?:0|none)\s*(?:!important)?\s*(?:;|$)/.test(body)) continue;
      const replaced = [...body.matchAll(/(?:^|[;\s])(box-shadow|border(?:-color)?)\s*:\s*([^;]+)/g)].some(([, , value]) => OPAQUE_RING.test(value!));
      if (!replaced) offenders.push(`${file} :: ${selector}`);
    }
  }
  expect(offenders.filter(entry => !KNOWN_GAPS.has(entry))).toEqual([]);
  expect([...KNOWN_GAPS].filter(entry => !offenders.includes(entry)), 'fixed gaps to drop from KNOWN_GAPS').toEqual([]);
});

// ---- The ring against every surface of the shared (portal) palette, from the token values. ----
function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = tokens.slice(start, tokens.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(match => [match[1]!, match[2]!.trim()]));
}
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
const dark = block(':root');
const light = {...dark, ...block(':root[data-app-theme="gray"]')};

for (const [name, theme] of [['dark', dark], ['light', light]] as const) {
  test(`the focus ring keeps 3:1 on every shared surface in the ${name} theme`, () => {
    expect(theme['--focus-ring']).toBe('var(--accent)');
    const ring = theme['--accent']!;
    expect(ring).toMatch(/^#[0-9a-fA-F]{6}$/);
    for (const surface of ['--bg', '--surface', '--raised', '--sunken']) {
      expect(contrast(ring, theme[surface]!), `--focus-ring on ${surface} (${name})`).toBeGreaterThanOrEqual(3);
    }
  });
}
