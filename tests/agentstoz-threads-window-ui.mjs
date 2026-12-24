// The 「업무 스레드」 window (src/agentstozThreadsWindow.ts) on the real bundle with a fixture host — no AI, no PTY, no 3001.
// Checks that the window shows only the community and work-thread hub, and that the Workroom's 「새 창」 opens it.
// Run by scripts/check-maintainer-web.ts user-memory.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const origin = process.argv[2];
if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(origin).port === '3001') throw Error('Owned fixture origin required');
const panel = await fetch(origin + '/src/AiTerminalPanel.tsx').then(r => r.text());
const main = await fetch(origin + '/src/main.tsx').then(r => r.text());
const react = panel.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom = main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react && reactDom, 'React dependency URLs from the owned Vite server');

const TARGETS = [{targetId: 'fixture-shadow', label: 'ShadowLoop'}];
const PORTS = [{id: 'fixture-shadow', name: 'ShadowLoop', folderPath: '/tmp/fixture-shadow'}];
// The main window's Workroom, rendered alone: the hub nav carries 「새 창」.
const harness = `<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {WorkroomDeviceSwitch}=await import('/src/WorkroomDeviceSwitch.tsx');
window.__opened=[];window.open=(url,name)=>{window.__opened.push([String(url),String(name)]);return {};};
const transport=async request=>request.operation==='list'?{sessions:[]}:{};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(WorkroomDeviceSwitch,{projects:${JSON.stringify(TARGETS)},transport,sessionScope:'threads-fixture'}));
</script>`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message, timeout = 10000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await predicate()) return; await sleep(25); } assert.fail(message); }

const browser = await chromium.launch({headless: true});
const context = await browser.newContext({viewport: {width: 1100, height: 800}, serviceWorkers: 'block'});
const blocked = [];
await context.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.origin !== origin) { blocked.push(url.origin + url.pathname); return route.abort('blockedbyclient'); }
  if (url.pathname === '/__threads-harness') return route.fulfill({contentType: 'text/html', body: harness});
  if (!url.pathname.startsWith('/api/')) return route.continue();
  if (url.pathname === '/api/ports') return route.fulfill({json: PORTS});
  if (url.pathname === '/api/agent-runtime/targets') return route.fulfill({json: {protocolVersion: 'agentstoz-tasks-v2', targets: TARGETS, complete: true}});
  if (url.pathname === '/api/agent-runtime/terminals/access') return route.fulfill({json: {connections: []}});
  return route.fulfill({json: {}});
});
const errors = [];
const results = [];
const check = async (name, body) => { try { await body(); results.push(['ok', name]); } catch (error) { results.push(['FAIL', name, String(error)]); } };

await check('the window shows the community and work-thread hub only, never the session screen', async () => {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${origin}/?agentstoz-threads=1`);
  await until(async () => await page.locator('[data-testid="agentstoz-threads-window"] [data-testid="community-workspace"]').count() > 0, 'The hub never appeared in the threads window');
  assert.equal(await page.title(), '업무 스레드');
  assert.equal(await page.locator('.ai-terminal-panel').count(), 0, 'No Workroom session screen in this window');
  assert.equal(await page.getByRole('button', {name: '작업 세션', exact: true}).count(), 0, 'No switch back to the session screen');
  assert.equal(await page.locator('[data-testid="community-threads-window"]').count(), 0, 'No 「새 창」 inside the window itself');
  await until(async () => await page.getByLabel('기준 프로젝트').count() > 0, 'The project choice for new work never appeared');
  await page.close();
});

await check('a different address is not this window', async () => {
  const page = await context.newPage();
  await page.goto(`${origin}/?agentstoz-threads=1&path=/etc`);
  await sleep(800);
  assert.equal(await page.locator('[data-testid="agentstoz-threads-window"]').count(), 0);
  await page.close();
});

await check('「새 창」 beside 「커뮤니티 · 업무 스레드」 opens the threads window and keeps this screen', async () => {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${origin}/__threads-harness`);
  await until(async () => await page.locator('[data-testid="community-threads-window"]').count() > 0, 'No 「새 창」 in the Workroom nav');
  await page.locator('[data-testid="community-threads-window"]').click();
  await until(async () => (await page.evaluate(() => window.__opened.length)) > 0, 'The threads window was not opened');
  const [[url, name]] = await page.evaluate(() => window.__opened);
  assert.equal(new URL(url).search, '?agentstoz-threads=1');
  assert.equal(name, 'agentstoz-threads');
  assert.equal(await page.getByRole('button', {name: '작업 세션', exact: true}).getAttribute('aria-pressed'), 'true', 'This screen stays where it was');
  await page.close();
});

await browser.close();
assert.deepEqual(blocked, [], `No request may leave the fixture origin: ${JSON.stringify(blocked)}`);
const ignorable = errors.filter(text => !/ResizeObserver|Failed to fetch/.test(text));
for (const [status, name, detail] of results) console.log(`${status === 'ok' ? '✓' : '✗'} ${name}${detail ? `\n    ${detail}` : ''}`);
if (ignorable.length) console.log('page errors:', ignorable);
const failed = results.filter(([status]) => status !== 'ok');
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length || ignorable.length) process.exit(1);
