import {expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {attachBrowserFrame, BrowserView, BrowserSdkError, normalizeAddress, BROWSER_OPERATIONS} from '../packages/browser-sdk/index';
import {helperInfoPlist, readAppIdentity, stageBrowser, CEF_VERSION} from '../packages/browser-sdk/stage';

test('addresses: web only, bare hosts become https, words become a search', () => {
  expect(normalizeAddress('example.com/a')).toBe('https://example.com/a');
  expect(normalizeAddress('localhost:1420')).toBe('http://localhost:1420/');
  expect(normalizeAddress('http://x.test')).toBe('http://x.test/');
  expect(normalizeAddress('about:blank')).toBe('about:blank');
  expect(normalizeAddress('hello world')).toBe('https://www.google.com/search?q=hello%20world');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', '  ']) expect(() => normalizeAddress(bad)).toThrow(BrowserSdkError);
});

test('the client offers no AI hand-over, DevTools or script operations', () => {
  for (const op of ['lock', 'unlock', 'grant', 'eval', 'devtools', 'cookies']) expect(BROWSER_OPERATIONS as readonly string[]).not.toContain(op);
});

test('open waits while the profile prepares and sends the plugin request shape', async () => {
  const calls: [string, any][] = []; let n = 0;
  const invoke = async (command: string, args: any) => { calls.push([command, args]); return args.request.operation === 'open' && n++ < 2 ? {available: true, preparing: true} : {available: true, url: 'about:blank'}; };
  const view = new BrowserView({view: 'demo-view-1', profile: 'demo-profile', invoke});
  expect((await view.open({tab: 'main'})).url).toBe('about:blank');
  expect(calls.length).toBe(3);
  expect(calls[0]).toEqual(['plugin:agentstoz-browser|action', {request: {view: 'demo-view-1', operation: 'open', profile: 'demo-profile', tab: 'main'}}]);
  // A new tab's renderer may still be starting: navigate waits instead of reporting a navigation that never happened.
  let renderer = 0; const nav: any[] = [];
  const later = new BrowserView({view: 'demo-view-1', invoke: async (_c, a: any) => { nav.push(a.request); return renderer++ < 2 ? {available: true, preparing: true, phase: 'renderer'} : {available: true}; }});
  await later.navigate('example.com');
  expect(nav.length).toBe(3); expect(nav.at(-1)).toMatchObject({operation: 'navigate', url: 'https://example.com/'});
});

test('ids are validated and plugin errors keep their operation', async () => {
  expect(() => new BrowserView({view: 'short'})).toThrow(BrowserSdkError);
  expect(() => new BrowserView({view: 'valid-view-1', profile: '../x'})).toThrow(BrowserSdkError);
  const view = new BrowserView({view: 'valid-view-1', invoke: async () => { throw 'Take control before navigating.'; }});
  const error = await view.reload().catch(e => e);
  expect(error).toBeInstanceOf(BrowserSdkError); expect(error.operation).toBe('reload'); expect(error.message).toBe('Take control before navigating.');
  await expect(view.frame([0, 0, 10, 10], 'Bad Tab')).rejects.toThrow('Invalid tab name.');
});

test('attachBrowserFrame follows the element and hides when it goes away', async () => {
  const g = globalThis as any, saved = {...g}; const frames: any[] = [];
  let rect = {x: 10, y: 20, width: 300, height: 200}; let connected = true; let rafs: (() => void)[] = [];
  g.requestAnimationFrame = (f: () => void) => { rafs.push(f); return rafs.length; }; g.cancelAnimationFrame = () => {};
  g.ResizeObserver = class { observe() {} disconnect() {} }; g.MutationObserver = class { observe() {} disconnect() {} };
  g.addEventListener = () => {}; g.removeEventListener = () => {};
  g.document = {visibilityState: 'visible', body: {}, addEventListener() {}, removeEventListener() {}};
  const element = {getBoundingClientRect: () => rect, get isConnected() { return connected; }} as any;
  const browser = {frame: async (r: any) => { frames.push(['frame', r]); return {} as any; }, hide: async () => { frames.push(['hide']); return {} as any; }};
  try {
    const stop = attachBrowserFrame(browser, element);
    rafs.shift()!(); expect(frames).toEqual([['frame', [10, 20, 300, 200]]]);
    // The same place is not resent; a new one is.
    // A detached element hides the tab; stopping hides it as well.
    connected = false;
    const second = attachBrowserFrame(browser, element); rafs.shift()!();
    expect(frames.at(-1)).toEqual(['hide']);
    second(); stop();
    expect(frames.filter(f => f[0] === 'hide').length).toBe(3);
  } finally { for (const k of ['requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'MutationObserver', 'addEventListener', 'removeEventListener', 'document']) { if (k in saved) g[k] = saved[k]; else delete g[k]; } }
});

const plist = (exe: string, id: string, min: string) => `<plist><dict><key>CFBundleExecutable</key><string>${exe}</string><key>CFBundleIdentifier</key><string>${id}</string><key>LSMinimumSystemVersion</key><string>${min}</string><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>`;

test('app identity: helpers follow the executable name, macOS 13 minimum', () => {
  expect(readAppIdentity(plist('my-app', 'com.example.app', '13.0'))).toEqual({executable: 'my-app', bundleId: 'com.example.app', minimumSystem: '13.0'});
  expect(() => readAppIdentity(plist('my-app', 'com.example.app', '12.3'))).toThrow('13.0');
  expect(() => readAppIdentity(plist('../x', 'com.example.app', '14.0'))).toThrow('CFBundleExecutable');
  const xml = helperInfoPlist({executable: 'my-app', bundleId: 'com.example.app', minimumSystem: '13.0'}, ' (Renderer)', '1.2.3');
  expect(xml).toContain('<string>my-app Helper (Renderer)</string>'); expect(xml).toContain('<string>com.example.app.helper.renderer</string>');
});

test('staging copies the framework, five named helpers and the Chromium credits into any app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-sdk-stage-'));
  try {
    const app = join(dir, 'My App.app'), sdk = join(dir, 'cef', CEF_VERSION, 'cef_macos_aarch64'), fw = join(sdk, 'Chromium Embedded Framework.framework');
    mkdirSync(join(app, 'Contents/MacOS'), {recursive: true}); mkdirSync(join(app, 'Contents/Resources'), {recursive: true});
    writeFileSync(join(app, 'Contents/Info.plist'), plist('my-app', 'com.example.app', '13.0')); writeFileSync(join(app, 'Contents/MacOS/my-app'), '');
    mkdirSync(join(fw, 'Resources'), {recursive: true}); writeFileSync(join(fw, 'Chromium Embedded Framework'), 'cef');
    writeFileSync(join(fw, 'Resources/Info.plist'), `<string>${CEF_VERSION}.0</string>`); writeFileSync(join(sdk, 'CREDITS.html'), 'credits');
    const helper = join(dir, 'agentstoz-browser-helper'); writeFileSync(helper, 'helper');
    const result = stageBrowser({app, cef: join(dir, 'cef'), helper});
    expect(result.helpers.map(h => h.split('/').pop())).toEqual(['my-app Helper.app', 'my-app Helper (GPU).app', 'my-app Helper (Renderer).app', 'my-app Helper (Plugin).app', 'my-app Helper (Alerts).app']);
    expect(readFileSync(join(app, 'Contents/Frameworks/my-app Helper.app/Contents/MacOS/my-app Helper'), 'utf8')).toBe('helper');
    expect(existsSync(join(app, 'Contents/Resources/Chromium-CREDITS.html'))).toBe(true);
    writeFileSync(join(fw, 'Resources/Info.plist'), '<string>155.0.0.0</string>');
    expect(() => stageBrowser({app, cef: join(dir, 'cef'), helper})).toThrow(`is not ${CEF_VERSION}`);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
