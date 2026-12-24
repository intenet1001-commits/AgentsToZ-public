/**
 * The 「외부 터미널」 Hermes caret (src/HermesVariantSplit.tsx), clicked for real in the shipped App build against a synthetic API.
 * 사용자 보고 2026-12-21: 「Hermes 변형 선택(기본/Claude/Codex/Antigravity)이 작동이 잘 안 한다」 — the person's Mac uses Orca
 * (floating) and the picker on a worktree row. This walks what a person does: open the project, open a worktree row's caret,
 * pick Claude, press that row's Hermes button, and records what the launch request carried; then the same on the main row.
 *
 *   vite build --outDir <dir> && bun tests/hermes-variant-picker.e2e.mjs <dir>
 */
import {chromium} from 'playwright';
import {mkdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';

const dist = process.argv[2];
// Evidence goes under the ignored maintainer folder, never into the checkout's root.
const EVIDENCE = process.env.HV_OUT ?? join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.agentstoz', 'maintainer', 'hermes-variant-picker');
mkdirSync(EVIDENCE, {recursive: true});
if (!dist) throw new Error('Pass an isolated Vite build directory');
const DAY = 86400e3, NOW = Date.parse('2026-12-21T01:00:00Z');
const REPO = '/fixture/product/AgentsToZ_byCS', WT = '/fixture/product/AgentsToZ_hands_longterm';
const PORTS = [
  {id: '11111111-aaaa-4aaa-8aaa-000000000001', name: 'AgentsToZ_byCS', aiName: 'Port Manager App', category: 'tool', port: 9000, folderPath: REPO, favorite: true, isRunning: true},
  {id: '22222222-aaaa-4aaa-8aaa-000000000002', name: 'song-app', category: 'music', port: 5173, folderPath: '/fixture/product/song-app'},
];
const FIXTURE = {
  '/api/ports': PORTS,
  '/api/portal': {},
  '/api/workspace-roots': [{id: 'root1', name: 'product', path: '/fixture/product'}],
  '/api/portal/safety-lease/acquire': {success: true, token: 'a'.repeat(64), metadata: {}, fingerprint: portalLocalMetadataFingerprint({}), expiresInMs: 30000},
  '/api/portal/safety-lease/release': {released: true},
  '/api/ports/merge': {success: true},
  '/api/health': {status: 'ok'},
  '/api/onboarding/status': {stage: 'complete'},
  '/api/last-visits': Object.fromEntries(PORTS.map((p, i) => [p.id, NOW - i * DAY])),
  '/api/last-git-activity': {},
  '/api/check-ports-batch': {success: true, results: [{port: 9000, isRunning: true}]},
  '/api/voc/access': {blocked: false},
  '/api/browser-profiles': {profiles: []},
  '/api/orca-worktrees': {success: true, worktrees: []},
  '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
  '/api/list-git-worktrees': {success: true, worktrees: [
    {path: REPO, branch: 'main', is_main: true, head: 'a'.repeat(40), locked: false},
    {path: WT, branch: 'fix/hands-longterm-20261220', is_main: false, head: 'b'.repeat(40), locked: false},
  ]},
  '/api/repository-workflow/worktree-launch': {ready: true},
  '/api/code-app-launch-options': {success: true, recentState: 'none', appAvailable: true},
  '/api/client-errors': {ok: true, items: []},
};
const results = [];
const pass = (ok, message) => { results.push({ok, message}); console.log(`${ok ? 'PASS' : 'FAIL'} ${message}`); };

const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: req => {
  const path = new URL(req.url).pathname;
  const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
  return file.size ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
}});
const launches = [], blocked = new Set();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({viewport: {width: 1440, height: 900}});
  await context.addInitScript(() => {
    if (sessionStorage.getItem('hv-seeded')) return;
    sessionStorage.setItem('hv-seeded', '1');
    localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
    localStorage.setItem('portmanager-terminalApp', 'orca');
    localStorage.setItem('portmanager-orcaLaunchMode', 'floating');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== `http://127.0.0.1:${server.port}`) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    if (url.pathname === '/api/open-orca-agent') {
      const body = route.request().postDataJSON();
      launches.push(body);
      return route.fulfill({json: {success: true, message: 'Orca Floating Terminal에 Hermes 명령 전송 완료', terminalHandle: 'term_x', orcaSurface: 'floating', worktreeId: 'global-floating-terminal', reused: false}});
    }
    if (url.pathname === '/api/ports' && route.request().method() === 'POST') return route.fulfill({json: {success: true}});
    if (Object.hasOwn(FIXTURE, url.pathname)) return route.fulfill({json: FIXTURE[url.pathname]});
    blocked.add(`${route.request().method()} ${url.pathname}`);
    return route.fulfill({status: 503, json: {error: 'not in fixture'}});
  });
  await page.goto(`http://127.0.0.1:${server.port}/`);
  await page.getByRole('tablist').first().waitFor({timeout: 30000});
  await page.getByTestId('sidebar-project-row').first().click();

  const wtButton = page.locator(`[data-testid="worktree-hermes-agent"][data-worktree-path="${WT}"]`);
  await wtButton.waitFor({timeout: 20000});
  const split = page.locator(`[data-hermes-variant-split="worktree-hermes-agent"]`).filter({has: wtButton});
  const caret = split.getByTestId('worktree-hermes-agent-variant');
  await caret.click();
  const menu = split.getByTestId('worktree-hermes-agent-variant-menu');
  await menu.waitFor({timeout: 5000});
  // Every item a person can see must also be the element a click at its centre lands on (nothing clipped or covering it).
  for (const variant of ['default', 'claude', 'codex', 'antigravity']) {
    const item = menu.getByTestId(`worktree-hermes-agent-variant-${variant}`);
    const box = await item.boundingBox();
    const hit = box && await page.evaluate(([x, y, id]) => {
      const el = document.elementFromPoint(x, y);
      return !!el?.closest(`[data-testid="${id}"]`);
    }, [box.x + box.width / 2, box.y + box.height / 2, `worktree-hermes-agent-variant-${variant}`]);
    pass(!!hit, `worktree menu item ${variant} is on top where it is drawn (${box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : 'no box'})`);
  }
  await page.screenshot({path: join(EVIDENCE, 'menu-open.png')});
  const antigravityNote = (await menu.getByTestId('worktree-hermes-agent-variant-antigravity').textContent()) ?? '';
  pass(antigravityNote.length < 80, `the off Antigravity item keeps to one short note (${antigravityNote.length} chars)`);
  const beforePick = launches.length;
  await menu.getByTestId('worktree-hermes-agent-variant-claude').click();
  await page.waitForTimeout(1500);
  const picked = launches.length > beforePick ? launches.at(-1) : null;
  pass(launches.length - beforePick === 1 && picked?.hermesVariant === 'claude' && picked?.worktreePath === WT,
    `picking Hermes · Claude opens it right away, once, in that worktree (body=${JSON.stringify(picked)})`);
  pass(!(await menu.isVisible().catch(() => false)), 'the menu closes after picking Claude');
  const stored = await page.evaluate(() => localStorage.getItem('agentstoz-hermes-external-variant:terminal'));
  pass(stored === 'claude', `the pick is remembered (stored=${stored})`);
  const label = (await wtButton.textContent())?.trim();
  pass(label === 'Hermes · Claude', `the worktree Hermes button names the pick (label=${label})`);
  await wtButton.click();
  await page.waitForTimeout(1500);
  const wtLaunch = launches.at(-1);
  pass(wtLaunch?.agent === 'hermes' && wtLaunch?.hermesVariant === 'claude', `pressing it asks Orca for Hermes · Claude (body=${JSON.stringify(wtLaunch ?? null)})`);
  pass(wtLaunch?.worktreePath === WT, `…in that worktree (worktreePath=${wtLaunch?.worktreePath})`);

  // The project card's own Hermes (project-hermes-agent) is the same component with the same onLaunch; it renders only in the
  // card grid, which this sidebar layout does not show, so tests/hermes-external-variants.test.ts pins its wiring instead.
  // Antigravity cannot be picked: no launch, no change of the remembered item.
  await caret.click();
  const beforeOff = launches.length;
  await menu.getByTestId('worktree-hermes-agent-variant-antigravity').click({force: true}).catch(() => {});
  await page.waitForTimeout(500);
  pass(launches.length === beforeOff && await page.evaluate(() => localStorage.getItem('agentstoz-hermes-external-variant:terminal')) === 'claude',
    'the off Antigravity item launches nothing and keeps the pick');
  // Back to 기본 from the menu: that pick opens plain Hermes, and so does the next press.
  if (!(await menu.isVisible().catch(() => false))) await caret.click();
  const before = launches.length;
  await menu.getByTestId('worktree-hermes-agent-variant-default').click();
  await page.waitForTimeout(1500);
  await wtButton.click();
  await page.waitForTimeout(1500);
  const plains = launches.slice(before);
  pass(plains.length === 2 && plains.every(body => body.hermesVariant === undefined), `기본 opens plain Hermes from the menu and from the button (bodies=${JSON.stringify(plains)})`);

  const appButton = page.locator(`[data-testid="worktree-hermes-app"][data-worktree-path="${WT}"]`);
  await appButton.click();
  const conversation = page.getByTestId('project-conversation-choice-dialog');
  await conversation.getByTestId('project-conversation-open-app').waitFor();
  pass((await conversation.textContent())?.includes(WT), 'the Hermes Desktop dialog shows the selected worktree path');
  pass(await page.getByTestId('worktree-hermes-app-variant').count() === 0, 'the project app button has no inert model menu');
  await conversation.getByTestId('project-conversation-hermes-cli-variant').click();
  const beforeCodex = launches.length;
  await conversation.getByTestId('project-conversation-hermes-cli-variant-codex').click();
  await page.waitForTimeout(1500);
  pass(launches.length === beforeCodex + 1 && launches.at(-1)?.worktreePath === WT && launches.at(-1)?.hermesVariant === 'codex',
    'selecting Codex in the CLI menu opens that worktree with the Codex preset once');
  pass(!(await conversation.isVisible()), 'the app dialog closes on a CLI launch');
  const toasts = await page.locator('[role="status"], [role="alert"], .toast').allTextContents().catch(() => []);
  console.log('TOASTS', JSON.stringify(toasts.filter(Boolean).slice(-6)));
  console.log('BLOCKED', JSON.stringify([...blocked].sort()));
  pass(errors.length === 0, `no page errors (${errors.slice(0, 3).join(' | ')})`);
} finally {
  await browser.close();
  server.stop(true);
}
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exitCode = failed.length ? 1 : 0;
