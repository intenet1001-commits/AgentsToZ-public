/**
 * The phone portal's browser chrome and icon draw with the desktop tokens (2026-11-09).
 *
 * The portal's stylesheet uses src/appearanceTokens.css (tests/remote-portal-colors.test.ts), but three things it serves
 * cannot read a CSS variable: the browser theme colour in remote/index.html, the home-screen manifest and the favicon.
 * They had stayed the old navy, near-black and teal (#07111f, #0a0a0b, #5eead4, #7dd3fc). They are static files with no
 * build step, so their literals mirror the token of the same name; this test reads the token file and keeps them equal,
 * as tests/remote-control-mobile-page-colors.test.ts does for the same-Wi-Fi QR page.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const repo = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const tokens = repo('src/appearanceTokens.css');
const remoteHtml = repo('remote/index.html');
const favicon = repo('public/favicon.svg');
const manifestText = repo('public/site.webmanifest');
const manifest = JSON.parse(manifestText) as {background_color: string; theme_color: string; icons: Array<{src: string}>};

function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = tokens.slice(start, tokens.indexOf('\n}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map(match => [match[1]!, match[2]!.toLowerCase()]));
}
const dark = block(':root');
const light = {...dark, ...block(':root[data-app-theme="gray"]')};

test('the browser theme colour is the page background of the theme the device asks for', () => {
  const metas = [...remoteHtml.matchAll(/<meta name="theme-color"([^>]*)>/g)].map(match => match[1]!);
  expect(metas).toEqual([
    ` media="(prefers-color-scheme: light)" content="${light['--bg']}"`,
    ` media="(prefers-color-scheme: dark)" content="${dark['--bg']}"`,
  ]);
  // The portal follows the device theme unless the person picks one: the same two values the page then draws.
  expect(light['--bg']).not.toBe(dark['--bg']);
  expect(repo('src/WorkspaceThemePicker.tsx')).toContain("return stored === 'gray' || stored === 'dark' ? stored : 'system';");
});

test('the home-screen manifest is the light page background, the default theme', () => {
  expect(manifest.background_color).toBe(light['--bg']!);
  expect(manifest.theme_color).toBe(light['--bg']!);
  expect(manifest.icons.map(icon => icon.src)).toEqual(['/favicon.svg']);
  expect(remoteHtml).toContain('<link rel="manifest" href="/site.webmanifest">');
  expect(remoteHtml).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
});

test('the favicon is the AZ brand mark, the same image the portal header and the app icon draw', () => {
  expect(favicon).toContain('<image width="64" height="64" clip-path="url(#tile)" href="data:image/png;base64,');
  expect(favicon).not.toMatch(/(?:fill|stroke)="#/);
  // The portal header draws the same image (.remote-brand), not the old accent tile with letters.
  expect(repo('src/remote-control-portal.css')).toContain('.remote-brand { display: block; width: 44px; height: 44px; border-radius: 10px; object-fit: cover; }');
  expect(repo('src/remote-control-portal-main.tsx')).toContain('<img className="remote-brand" src={brandMarkUrl} alt="" aria-hidden="true" />');
});

test('every colour literal in these files is a token of the theme it stands for, and no old colour is left', () => {
  const allowed = new Set<string | undefined>([light['--bg'], dark['--bg'], light['--accent'], light['--on-accent']]);
  for (const [name, text] of [['remote/index.html', remoteHtml], ['public/favicon.svg', favicon], ['public/site.webmanifest', manifestText]] as const) {
    const literals = [...text.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)].map(match => match[0].toLowerCase());
    for (const literal of literals) expect(allowed.has(literal), `${name}: ${literal}`).toBe(true);
    for (const old of ['07111f', '0a0a0b', '5eead4', '7dd3fc']) expect(text.toLowerCase(), `${name}: #${old}`).not.toContain(old);
    expect(text).not.toMatch(/rgba?\(/);
  }
});

// ---- Contrast of the accent pair, from the token values (WCAG 2 relative luminance). ----
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

test('buttons keep text contrast on the accent', () => {
  expect(contrast(light['--on-accent']!, light['--accent']!)).toBeGreaterThanOrEqual(4.5);
});
