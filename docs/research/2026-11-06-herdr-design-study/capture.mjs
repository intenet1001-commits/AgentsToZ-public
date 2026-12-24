/**
 * Herdr 디자인 연구(2026-11-06)의 전후 스크린샷 — 프로젝트 목록 사이드바 + 프로젝트 상세.
 *
 * tests/projects-tab-ui.e2e.mjs 와 같은 격리 방식이다: 격리된 Vite 빌드 + 합성 API 만 쓰고
 * 실사용 사이드카(3001)·Supabase 에 닿지 않는다. 동작은 검사하지 않는다(찍기만 한다).
 *
 * 사용:
 *   ./node_modules/.bin/vite build --outDir <dir>
 *   bun docs/research/2026-11-06-herdr-design-study/capture.mjs <dir> <before|after> [outDir]
 * 결과: <outDir>/<label>-<gray|dark>-<1440|390>[-detail].png 와 metrics-<label>.json
 */
import {chromium} from 'playwright';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, writeFileSync} from 'node:fs';
import {portalLocalMetadataFingerprint} from '../../../src/portalLocalMetadata.ts';

const [dist, label, outArg] = process.argv.slice(2);
if (!dist || !label) throw new Error('usage: capture.mjs <dist> <label> [outDir]');
const outDir = outArg ?? dirname(fileURLToPath(import.meta.url));
mkdirSync(outDir, {recursive: true});

const DAY = 86400e3;
const PORTS = [
  {id: '11111111-aaaa-4aaa-8aaa-000000000001', name: 'AgentsToZ_byCS', aiName: 'Port Manager App', category: 'tool', port: 9000, folderPath: '/fixture/product/AgentsToZ_byCS', favorite: true, isRunning: true, terminalCommand: 'bun run dev'},
  {id: '22222222-aaaa-4aaa-8aaa-000000000002', name: 'song-app', aiName: 'Music Player', category: 'music', port: 5173, folderPath: '/fixture/product/song-app', role: 'dev'},
  {id: '33333333-aaaa-4aaa-8aaa-000000000003', name: 'long-name-project', category: 'tool', port: 3100, folderPath: '/fixture/product/long-name-project'},
  {id: '44444444-aaaa-4aaa-8aaa-000000000004', name: 'vault', aiName: 'AI Knowledge Vault', category: 'notes', folderPath: '/fixture/vault'},
  {id: '55555555-aaaa-4aaa-8aaa-000000000005', name: 'ShadowLoop', category: 'game', port: 8080, folderPath: '/fixture/product/ShadowLoop', favorite: true},
  {id: '66666666-aaaa-4aaa-8aaa-000000000006', name: 'freeparking-1', category: 'web', port: 4000, folderPath: '/fixture/other/freeparking-1'},
  {id: '77777777-aaaa-4aaa-8aaa-000000000007', name: 'old-one', category: 'web', port: 4100, folderPath: '/fixture/other/old-one'},
  {id: '88888888-aaaa-4aaa-8aaa-000000000008', name: 'old-two', category: 'etc', port: 4200, folderPath: '/fixture/other/old-two'},
  {id: '99999999-aaaa-4aaa-8aaa-000000000009', name: 'recent-three', category: 'etc', port: 4300, folderPath: '/fixture/product/recent-three'},
  {id: 'aaaaaaaa-aaaa-4aaa-8aaa-00000000000a', name: 'recent-four', category: 'tool', port: 4400, folderPath: '/fixture/product/recent-four'},
];

const TESTER_SETS = {
  revision: 'a'.repeat(64), runnerVersion: '1', instructionVersion: 2,
  general: {state: 'configured', count: 12, unconfigured: 0, commonVersion: '3', commonCount: 9, commonModified: 0, commonItems: [], projectScenarioCount: 2, profiles: [{id: 'quick', checks: []}], checks: []},
  personas: {state: 'configured', count: 3, commonVersion: '2', commonModified: 0, templates: [{id: 'first-time', title: '처음 쓰는 사람'}], items: [], truncated: false, candidates: 1, needsChecks: 0, candidateRoles: []},
  agents: [{id: 'claude', label: 'Claude', instructionsProvided: true}, {id: 'codex', label: 'Codex', instructionsProvided: true}],
};

const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch: req => {
    const path = new URL(req.url).pathname;
    const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
    return file.size ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
  },
});

async function open(browser, {width, height, theme}) {
  const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: 2});
  await context.addInitScript(t => {
    try {
      localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
      localStorage.setItem('agentstoz-appearance-theme', t);
    } catch {}
  }, theme);
  const page = await context.newPage();
  await page.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (!u.pathname.startsWith('/api/') && u.hostname === '127.0.0.1') return route.continue();
    if (request.method() === 'POST' && ['/api/ports', '/api/ports/merge', '/api/workspace-roots'].includes(u.pathname)) return route.fulfill({json: {success: true}});
    // A configured tester so every row shows its real one-line summary (not the error copy).
    if (u.pathname === '/api/agent-runtime/tester') return route.fulfill({json: {success: true, sets: TESTER_SETS}});
    const now = Date.now();
    const values = {
      '/api/ports': PORTS,
      '/api/portal': {},
      '/api/workspace-roots': [{id: 'root1', name: 'product', path: '/fixture/product'}, {id: 'root2', name: 'other', path: '/fixture/other'}],
      '/api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
      '/api/portal/safety-lease/release': {released: true},
      '/api/health': {status: 'ok'},
      '/api/onboarding/status': {stage: 'complete'},
      '/api/last-visits': Object.fromEntries(PORTS.slice(0, 6).map((p, i) => [p.id, now - i * DAY])),
      '/api/last-git-activity': {},
      '/api/check-ports-batch': {success: true, results: [{port: 9000, isRunning: true}]},
      '/api/voc/access': {blocked: false},
      '/api/browser-profiles': {profiles: []},
      '/api/orca-worktrees': {success: true, worktrees: []},
      '/api/list-git-worktrees': {success: true, worktrees: []},
      '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
      '/api/cleanup-stale-worktrees': {success: true, removed: []},
      '/api/client-errors': {ok: true, items: []},
    };
    if (Object.hasOwn(values, u.pathname)) return route.fulfill({status: 200, json: values[u.pathname]});
    return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
  });
  await page.goto(`http://127.0.0.1:${server.port}`);
  try { await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 20000}); }
  catch (e) { await page.screenshot({path: join(outDir, `failed-${theme}-${width}.png`)}); throw e; }
  await page.waitForTimeout(900);
  return {page, context};
}

// Numbers the report cites: row heights, list rows visible, text sizes in a row.
function metrics(page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="sidebar-project-row"]')];
    const list = document.querySelector('[data-testid="sidebar-project-list"]');
    const lr = list?.getBoundingClientRect();
    const visible = lr && lr.height > 0 ? rows.filter(r => { const b = r.getBoundingClientRect(); return b.top >= lr.top - 1 && b.bottom <= lr.bottom + 1; }).length : -1;
    const sizes = new Set();
    for (const el of document.querySelectorAll('[data-testid="top-toolbar"] *')) {
      if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      sizes.add(cs.fontSize);
    }
    const detailSizes = new Set();
    for (const el of document.querySelectorAll('.workspace-project-detail *')) {
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      detailSizes.add(cs.fontSize);
    }
    const sorted = s => [...s].map(v => parseFloat(v)).sort((a, b) => a - b);
    return {
      rowHeights: rows.slice(0, 6).map(r => Math.round(r.getBoundingClientRect().height)),
      listHeight: lr ? Math.round(lr.height) : -1,
      rowsFullyVisible: visible,
      sidebarFontSizes: sorted(sizes),
      detailFontSizes: sorted(detailSizes),
      sidebarBlocks: [...(document.querySelector('.workspace-project-sidebar')?.children ?? [])]
        .map(c => ({block: c.getAttribute('data-testid') || c.className || c.tagName.toLowerCase(), h: Math.round(c.getBoundingClientRect().height)}))
        .filter(b => b.h > 0),
      sidebarHostHeight: Math.round(document.querySelector('.workspace-sidebar-host')?.getBoundingClientRect().height ?? -1),
      detailTop: Math.round(document.querySelector('.workspace-project-detail')?.getBoundingClientRect().top ?? -1),
      scrollWidth: document.documentElement.scrollWidth,
      viewport: innerWidth,
    };
  });
}

const browser = await chromium.launch();
const report = {};
try {
  for (const theme of ['gray', 'dark']) {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const {page, context} = await open(browser, {width, height, theme});
      const key = `${theme}-${width}`;
      if (width === 1440) {
        await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
        await page.mouse.move(width - 10, 60);
        await page.waitForTimeout(500);
        await page.screenshot({path: join(outDir, `${label}-${key}.png`)});
        report[key] = await metrics(page);
      } else {
        // Phone width: the shell shows the list first; a row opens the detail.
        await page.screenshot({path: join(outDir, `${label}-${key}.png`)});
        report[key] = await metrics(page);
        await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
        await page.mouse.move(width - 10, 60);
        await page.waitForTimeout(600);
        await page.screenshot({path: join(outDir, `${label}-${key}-detail.png`)});
        report[`${key}-detail`] = await metrics(page);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}
writeFileSync(join(outDir, `metrics-${label}.json`), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 1));
