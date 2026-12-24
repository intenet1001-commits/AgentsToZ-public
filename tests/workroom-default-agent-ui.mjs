// 「워크룸 새 세션 AI」 (src/workroomDefaultAgent.ts) on the real AiTerminalPanel and the real 아젠투지 설정 row, side by side
// with a fixture host — no AI, no PTY, no 3001. Run by scripts/check-maintainer-web.ts user-memory.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const origin = process.argv[2];
if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(origin).port === '3001') throw Error('Owned fixture origin required');
const panel = await fetch(origin + '/src/AiTerminalPanel.tsx').then(r => r.text());
const main = await fetch(origin + '/src/main.tsx').then(r => r.text());
const react = panel.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react\.js[^"\n]*)"/)?.[1];
const reactDom = main.match(/"([^"\n]*\/node_modules\/\.vite\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert.ok(react && reactDom, 'React dependency URLs from the owned Vite server');

const LOCAL = [{targetId: 'fixture-ops', label: 'AgentsToZ-OPS · 총괄'}, {targetId: 'fixture-shadow', label: 'ShadowLoop'}];
const html = `<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(reactDom)};
import '/src/index.css';import '/src/workspaceDesign.css';
RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
const {AiTerminalPanel}=await import('/src/AiTerminalPanel.tsx');
const {WorkroomDefaultAgentSetting}=await import('/src/WorkroomDefaultAgentSetting.tsx');
const LOCAL=${JSON.stringify(LOCAL)};
const transport=async request=>request.operation==='list'?{sessions:[]}:{};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement('main',{style:{padding:'16px'}},
  React.createElement(WorkroomDefaultAgentSetting,{buttonClass:'fixture-select'}),
  React.createElement(AiTerminalPanel,{projects:LOCAL,transport,sessionScope:'default-agent-fixture',entry:{nonce:1,targetId:LOCAL[1].targetId}})));
</script>`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message, timeout = 8000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await predicate()) return; await sleep(25); } assert.fail(message); }

const browser = await chromium.launch({headless: true});
const blocked = [];
async function open(stored) {
  const context = await browser.newContext({viewport: {width: 1100, height: 900}, serviceWorkers: 'block'});
  if (stored) await context.addInitScript(value => { try { localStorage.setItem('agentstoz-workroom-default-agent', value); } catch {} }, stored);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { blocked.push(url.origin + url.pathname); return route.abort('blockedbyclient'); }
    if (url.pathname === '/__default-agent') return route.fulfill({contentType: 'text/html', body: html});
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/agent-runtime/targets') return route.fulfill({json: {protocolVersion: 'agentstoz-tasks-v2', targets: LOCAL, complete: true}});
    if (url.pathname === '/api/agent-runtime/terminals/access') return route.fulfill({json: {connections: []}});
    return route.fulfill({json: {}});
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${origin}/__default-agent`);
  await until(async () => await page.getByLabel('터미널 AI').count() > 0, 'The Workroom AI select never appeared');
  return {context, page};
}
const errors = [];
const results = [];
const check = async (name, body) => { try { await body(); results.push(['ok', name]); } catch (error) { results.push(['FAIL', name, String(error)]); } };
const firstOption = page => page.getByLabel('터미널 AI').locator('option').first().getAttribute('value');
const stored = page => page.evaluate(() => localStorage.getItem('agentstoz-workroom-default-agent'));

await check('without a setting nothing changes: Codex first and chosen, and no 「기본으로」', async () => {
  const {context, page} = await open(null);
  assert.equal(await page.getByLabel('터미널 AI').inputValue(), 'codex');
  assert.equal(await firstOption(page), 'codex');
  assert.equal(await page.getByTestId('workroom-default-agent-select').inputValue(), 'codex');
  assert.equal(await page.locator('[data-testid="workroom-default-agent"]').count(), 0);
  await context.close();
});

await check('a saved default opens the Workroom with that AI, listed first', async () => {
  const {context, page} = await open('claude');
  assert.equal(await page.getByLabel('터미널 AI').inputValue(), 'claude');
  assert.equal(await firstOption(page), 'claude');
  assert.equal(await page.getByTestId('workroom-default-agent-select').inputValue(), 'claude');
  await context.close();
});

await check('「기본으로」 in the Workroom saves the chosen AI and the settings row shows it at once', async () => {
  const {context, page} = await open('claude');
  await page.getByLabel('터미널 AI').selectOption('agy');
  await until(async () => await page.locator('[data-testid="workroom-default-agent"]').count() > 0, 'No 「기본으로」 for an AI that is not the default');
  await page.locator('[data-testid="workroom-default-agent"]').click();
  await until(async () => await stored(page) === 'agy', 'The default was not saved');
  await until(async () => await page.getByTestId('workroom-default-agent-select').inputValue() === 'agy', 'The settings row did not follow');
  assert.equal(await firstOption(page), 'agy');
  assert.equal(await page.locator('[data-testid="workroom-default-agent"]').count(), 0, 'The button goes away once it is the default');
  await context.close();
});

await check('changing it in 앱 설정 moves the open Workroom to that AI at once, Hermes variants included', async () => {
  const {context, page} = await open(null);
  await page.getByTestId('workroom-default-agent-select').selectOption('hermes:claude');
  await until(async () => await page.getByLabel('터미널 AI').inputValue() === 'hermes:claude', 'The open Workroom did not follow the setting');
  assert.equal(await firstOption(page), 'hermes:claude');
  assert.equal(await stored(page), 'hermes:claude');
  await context.close();
});

await check('a stored value that is no longer a launch is ignored', async () => {
  const {context, page} = await open('retired-ai');
  assert.equal(await page.getByLabel('터미널 AI').inputValue(), 'codex');
  assert.equal(await firstOption(page), 'codex');
  await context.close();
});

await browser.close();
assert.deepEqual(blocked, [], `No request may leave the fixture origin: ${JSON.stringify(blocked)}`);
const ignorable = errors.filter(text => !/ResizeObserver|Failed to fetch/.test(text));
for (const [status, name, detail] of results) console.log(`${status === 'ok' ? '✓' : '✗'} ${name}${detail ? `\n    ${detail}` : ''}`);
if (ignorable.length) console.log('page errors:', ignorable);
const failed = results.filter(([status]) => status !== 'ok');
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length || ignorable.length) process.exit(1);
