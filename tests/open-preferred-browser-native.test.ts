// In the iPhone app a bookmark tap went through window.open, which the app's web view dropped, and the bookmark
// still counted a visit. The app now opens tapped external links in the system browser and says so with
// `agentstozNativeExternalLinks`; an app build that cannot (the web portal opened by an older app) refuses
// instead of pretending, so no visit is counted for nothing.
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPreferredBrowser, openProjectInAside, projectAsideUrl } from '../src/openPreferredBrowser';
import { BROWSER_PREFERENCE_KEY, preferredBrowserWasChosen } from '../src/browserPreference';

// Restore the property itself, not just its value: leaving `window` defined as undefined makes later files in the same
// run see a browser (`'window' in globalThis`), which broke tests/workroom-device-selection.test.ts when run after this one.
const hadWindow = 'window' in globalThis;
const original = (globalThis as { window?: unknown }).window;
afterEach(() => {
  if (hadWindow) (globalThis as { window?: unknown }).window = original;
  else delete (globalThis as { window?: unknown }).window;
});

function fakeWindow(flags: Record<string, boolean>) {
  const opened: unknown[][] = [];
  (globalThis as { window?: unknown }).window = { location: { hostname: 'portal' }, open: (...args: unknown[]) => { opened.push(args); return null; }, ...flags };
  return opened;
}

describe('openPreferredBrowser in a native shell', () => {
  test('an app that cannot open external links refuses, and nothing is opened', async () => {
    const opened = fakeWindow({ agentstozNativeWorkroom: true });
    await expect(openPreferredBrowser('https://github.com/owner/repo')).rejects.toThrow('업데이트');
    expect(opened).toEqual([]);
  });

  test('an app that hands links to the system browser gets the one open', async () => {
    const opened = fakeWindow({ agentstozNativeWorkroom: true, agentstozNativeExternalLinks: true });
    await openPreferredBrowser('https://github.com/owner/repo');
    expect(opened).toEqual([['https://github.com/owner/repo', '_blank', 'noopener,noreferrer']]);
  });

  test('a phone browser (no app) opens as before', async () => {
    const opened = fakeWindow({});
    await openPreferredBrowser('https://example.com/');
    expect(opened.length).toBe(1);
  });
});

test('a bookmark visit is counted only after the open went through', () => {
  const manager = readFileSync(join(import.meta.dir, '..', 'src', 'PortalManager.tsx'), 'utf8');
  const body = manager.slice(manager.indexOf('async function openItem('), manager.indexOf('// ── Category CRUD'));
  expect(body.indexOf('await PortalAPI.openUrl(item.url)')).toBeGreaterThan(0);
  expect(body.indexOf('visitCount: i.visitCount + 1')).toBeGreaterThan(body.indexOf('await PortalAPI.openUrl(item.url)'));
  // The refusal lands in the catch, which shows it and never persists a visit.
  expect(body.slice(body.indexOf('} catch')).includes('persist(')).toBe(false);
});

test('the project opens its active preview or deployment in the selected Aside app', async () => {
  const project = {port:5173,deployUrl:'https://example.com/preview'};
  expect(projectAsideUrl({...project,isRunning:true})).toBe('http://localhost:5173');
  expect(projectAsideUrl(project)).toBe('https://example.com/preview');
  expect(projectAsideUrl({port:5173})).toBe('http://localhost:5173');
  expect(projectAsideUrl({port:65536,deployUrl:'file:///private/fixture'})).toBeNull();
  expect(projectAsideUrl({deployUrl:'https://user:secret@example.test'})).toBeNull();
  const calls:unknown[]=[];
  (globalThis as {window?:unknown}).window={__TAURI_INTERNALS__:{invoke:async (command:string,args:unknown)=>{
    calls.push({command,args});
    return 'Aside에 주소 열기를 요청했습니다.';
  }}};
  expect(await openProjectInAside(projectAsideUrl(project)!)).toBe('Aside에 주소 열기를 요청했습니다.');
  expect(calls).toEqual([{command:'open_preferred_browser',args:{url:project.deployUrl,browser:'aside',profileDirectory:null}}]);
});

// Ego Lite is the macOS default, so on a new Mac without it no link opened at all: not the sign-up page, not the page for
// the free organization (first run of a brand-new Mac, 2026-12-19).
describe('Ego Lite is only the default until the person picks a browser', () => {
  const URL_TO_OPEN = 'https://supabase.com/dashboard/organizations';
  // Another test file in the same run may have left a read-only localStorage, so it is defined, not assigned.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  afterEach(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });
  function app(saved: string | null, answer: string) {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true,
      value: { getItem: (key: string) => key === BROWSER_PREFERENCE_KEY ? saved : null, setItem: () => {} } });
    (globalThis as { window?: unknown }).window = { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => { calls.push({ command, args }); return answer; } } };
    return calls;
  }

  test('nothing chosen: the app may use the system browser, and the caller hears which one opened', async () => {
    const calls = app(null, 'system');
    expect(preferredBrowserWasChosen()).toBe(false);
    expect(await openPreferredBrowser(URL_TO_OPEN, null, false, 'ego-lite')).toBe('system');
    expect(calls).toEqual([{ command: 'open_preferred_browser', args: { url: URL_TO_OPEN, browser: 'ego-lite', profileDirectory: null, fallbackToSystem: true } }]);
    app(null, 'Ego Lite에 주소 열기를 요청했습니다.');
    expect(await openPreferredBrowser(URL_TO_OPEN, null, false, 'ego-lite')).toBe('ego-lite');
  });

  test('Ego Lite chosen, another browser, or a Chrome profile: no other browser is used instead', async () => {
    for (const [saved, browser] of [['ego-lite', 'ego-lite'], ['chrome', 'chrome'], ['system', 'system']] as const) {
      const calls = app(saved, 'system');
      expect(preferredBrowserWasChosen()).toBe(true);
      expect(await openPreferredBrowser(URL_TO_OPEN)).toBe(browser);
      expect(calls[0]!.args).toMatchObject({ browser, fallbackToSystem: false });
    }
    const calls = app(null, 'x');
    const profile = { id: 'fixture', profileDirectory: 'Profile 1' } as Parameters<typeof openPreferredBrowser>[1];
    expect(await openPreferredBrowser(URL_TO_OPEN, profile)).toBe('chrome');
    expect(calls[0]!.args).toMatchObject({ browser: 'chrome', profileDirectory: 'Profile 1', fallbackToSystem: false });
  });

  test('a damaged saved value is not a choice', () => {
    app('safari-typo', '');
    expect(preferredBrowserWasChosen()).toBe(false);
  });
});
