/**
 * The same-Wi-Fi QR page (src/remoteControlMobilePage.ts, shipped inside the Mac app) draws with the desktop's tokens
 * (phone audit 2026-11-08, finding 4; changed 2026-11-09). Its stylesheet is src/appearanceTokens.css itself, but the
 * browser theme colour, the home-screen manifest and the icon cannot read a CSS variable, and they had stayed the old
 * navy and teal. They now come from LAN_PAGE_TOKEN_VALUES, which mirrors the token file by name; this test reads the
 * token file and keeps the two equal.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  LAN_PAGE_THEME,
  LAN_PAGE_TOKEN_VALUES,
  REMOTE_CONTROL_MOBILE_CSS,
  REMOTE_CONTROL_MOBILE_HTML,
  REMOTE_CONTROL_MOBILE_ICON,
  REMOTE_CONTROL_MOBILE_JS,
  REMOTE_CONTROL_MOBILE_MANIFEST,
} from '../src/remoteControlMobilePage';

const repo = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const tokens = repo('src/appearanceTokens.css');
const tokenCss = tokens.replace(/@import[^;]+;/g, '');
const pageRules = REMOTE_CONTROL_MOBILE_CSS.slice(tokenCss.length).replace(/\/\*[\s\S]*?\*\//g, '');

function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = tokens.slice(start, tokens.indexOf('\n}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map(match => [match[1]!, match[2]!.toLowerCase()]));
}
const light = {...block(':root'), ...block(':root[data-app-theme="gray"]')};

test('the page is the light theme, and its stylesheet is the token file itself', () => {
  expect(LAN_PAGE_THEME).toBe('gray');
  expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<html lang="ko" data-app-theme="gray">');
  expect(REMOTE_CONTROL_MOBILE_CSS.startsWith(tokenCss)).toBe(true);
  expect(pageRules).toContain(':root {color-scheme:light;');
});

test('every colour used outside CSS mirrors the token of the same name in the light theme', () => {
  const names = Object.keys(LAN_PAGE_TOKEN_VALUES);
  expect(names.length).toBeGreaterThan(0);
  for (const [name, value] of Object.entries(LAN_PAGE_TOKEN_VALUES)) {
    expect(light[name], `${name} in src/appearanceTokens.css`).toBeDefined();
    expect(value.toLowerCase(), name).toBe(light[name]!);
  }
});

test('the browser theme colour and the home-screen manifest are the page background', () => {
  expect(REMOTE_CONTROL_MOBILE_HTML).toContain(`<meta name="theme-color" content="${LAN_PAGE_TOKEN_VALUES['--bg']}" />`);
  const manifest = JSON.parse(REMOTE_CONTROL_MOBILE_MANIFEST);
  expect(manifest.background_color).toBe(LAN_PAGE_TOKEN_VALUES['--bg']);
  expect(manifest.theme_color).toBe(LAN_PAGE_TOKEN_VALUES['--bg']);
  // A home-screen copy draws the status bar over the page: white text (black-translucent) on a light page is unreadable.
  expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
});

test('the icon and the header mark are the AZ brand mark image', () => {
  expect(REMOTE_CONTROL_MOBILE_ICON).toContain('<image width="512" height="512" href="data:image/png;base64,');
  expect(REMOTE_CONTROL_MOBILE_ICON).not.toMatch(/(?:fill|stroke)="#/);
  expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<img class="brand-mark" src="data:image/png;base64,');
  expect(REMOTE_CONTROL_MOBILE_HTML).not.toContain('>AZ<');
  expect(pageRules).toContain('.brand-mark { display: block; width: 44px; height: 44px; border-radius: 10px; object-fit: cover; }');
});

test('no old navy or teal is left in anything the page serves, and no teal alias', () => {
  for (const asset of [REMOTE_CONTROL_MOBILE_HTML, REMOTE_CONTROL_MOBILE_CSS, REMOTE_CONTROL_MOBILE_JS, REMOTE_CONTROL_MOBILE_MANIFEST, REMOTE_CONTROL_MOBILE_ICON]) {
    expect(asset.toLowerCase()).not.toContain('5eead4');
    expect(asset.toLowerCase()).not.toContain('07111f');
    expect(asset).not.toMatch(/rgba?\(\s*94\s*,\s*234\s*,\s*212/);
    expect(asset).not.toContain('--mint');
  }
});

test('the page rules use tokens; the one literal is the terminal background, the same as the xterm theme on both surfaces', () => {
  expect(pageRules.match(/rgba?\(\s*\d[^)]*\)/g) ?? []).toEqual([]);
  expect(pageRules.match(/var\(--[a-z0-9-]+,\s*#[^)]*\)/g) ?? []).toEqual([]);
  // Selectors such as #terminal-panel are ids, not colours: a colour literal is a value after a colon.
  const colours = [...pageRules.matchAll(/:\s*(#[0-9a-fA-F]{3,8})\b/g)].map(match => match[1]!.toLowerCase());
  const xterm = REMOTE_CONTROL_MOBILE_JS.match(/theme:\{background:'(#[0-9a-fA-F]{6})'/)?.[1]?.toLowerCase();
  const desktopXterm = repo('src/AiTerminalPanel.tsx').match(/theme:\{background:'(#[0-9a-fA-F]{6})'/)?.[1]?.toLowerCase();
  expect(xterm).toBeDefined();
  expect(xterm).toBe(desktopXterm);
  expect(colours).toEqual([xterm!]);
  expect(pageRules).toContain(`#terminal-panel .terminal-screen{height:clamp(160px,calc(var(--workroom-viewport-height,100dvh) - 180px),400px);background:${xterm};`);
});

test('a hint under an error reads as text, as on the portal, not in the accent', () => {
  expect(pageRules).toContain('.error-hint { margin: 6px 0 0; color: var(--ink-2);');
  expect(repo('src/remote-control-portal.css')).toContain('.remote-alert-hint { margin: 6px 0 0; color: var(--ink-2);');
});

// ---- Contrast of the pairs the page draws, from the token values (WCAG 2 relative luminance). ----
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

test('the page keeps its contrast in the light theme it draws', () => {
  const pairs: Array<[string, string, number]> = [
    ['--on-accent', '--accent', 4.5], // buttons and the selected tab
    ['--ink', '--surface', 4.5], ['--ink-2', '--surface', 4.5], ['--ink-3', '--bg', 4.5], ['--ink-2', '--raised', 4.5],
    ['--ok', '--surface', 3], ['--warn', '--surface', 3], ['--danger', '--surface', 3], // the connection pill and the error words
    ['--accent', '--surface', 3], // branch and worktree lines on a card
  ];
  for (const [fg, bg, floor] of pairs) {
    expect(light[fg], fg).toBeDefined();
    expect(light[bg], bg).toBeDefined();
    expect(contrast(light[fg]!, light[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(floor);
  }
});

test('the safe-area insets stay on all four sides of the page', () => {
  expect(pageRules).toContain('main { width: min(760px, 100%); margin: 0 auto; padding: max(24px, env(safe-area-inset-top)) max(18px, env(safe-area-inset-right, 0px)) calc(44px + env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left, 0px)); }');
});
