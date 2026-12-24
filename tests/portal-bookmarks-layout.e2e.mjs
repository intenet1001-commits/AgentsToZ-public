/**
 * 북마크 탭 레이아웃 회귀 (2026-10-07 사용자 지적 「북마크 UX가 이상하다」).
 *
 *  1. 앱 기본 창(1000px)에서 왼쪽 카테고리 칸이 접히면 대신 나오는 칩 줄이 세로로 20px까지 눌려
 *     칩이 전부 잘렸다 — 카테고리를 고를 방법이 아예 없었다.
 *  2. 같은 폭에서 카드가 430px 한 줄로만 섰다(220px 칸 + 230px 최소 카드). 이제 두 줄.
 *  3. 카테고리 묶음 안의 카드마다 그 카테고리 이름이 다시 붙었다. 고정됨 묶음에서만 보인다.
 *  4. 열어본 횟수가 숫자만 있어 무엇인지 알 수 없었다 → 「N회」.
 *  5. 카드에 마우스를 올릴 때마다 큰 설명 말풍선이 옆 카드를 덮었다(가이드 모드에서만 설명).
 *  UI 감사 2026-10-24:
 *  6. 768 CSS px 미만(825pt 창 · 125%)에서 폰 포털용 규칙이 앱에도 걸려 북마크 칸이 옆으로 16px 스크롤되고
 *     칩 줄이 사이드바 아래·창 밖으로 나갔다.
 *  7. `data-help-key`만 있는 사이드바 탭의 설명 말풍선이 마우스를 떼도 남았고, 클릭만 해도 떴다.
 *  8. 기본 창 1000x1050에서 사이드바 행의 별명이 테스트 구성 칩에 밀려 1~2글자로 줄었다.
 *  북마크 페이지 개편 2026-11-23(카드 → 목록, 「별도 페이지 개편」):
 *  9. 왼쪽 트리(전체·고정됨·카테고리·미분류)의 개수, 정렬, 여러 개 선택 후 한 번에 옮기기·삭제,
 *     행을 트리로 끌어 옮기기·고정, 카테고리 순서 끌기, 카테고리 삭제 때 북마크는 미분류로.
 *
 * 격리 Vite 빌드 + 합성 API — 3001·Supabase에 닿지 않는다.
 * 사용: ./node_modules/.bin/vite build --outDir <dir> && bun tests/portal-bookmarks-layout.e2e.mjs <dir>
 * 두 데스크톱 사이드바 사이에서 제목이 잘리는 회귀만 확인하려면 --narrow-sidebar-only. WebKit은 --webkit.
 */
import {chromium, webkit} from 'playwright';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';

const dist = process.argv[2];
if (!dist) throw new Error('Pass an isolated Vite build directory');

const DAY = 86400e3;
const savedRoots = [];
const savedPortals = [];
let sidebarAlias = null;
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

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.E2E_PORT ?? 0),
  fetch: req => {
    const path = new URL(req.url).pathname;
    const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
    return file.size ? new Response(file) : new Response(Bun.file(join(dist, 'index.html')));
  },
});

let browser;
const results = [];
const pass = name => { results.push(name); console.log(`✓ ${name}`); };

async function openApp({width = 1440, height = 900, preset = {}, ports = PORTS, opsProjectId = null} = {}) {
  const context = await browser.newContext({viewport: {width, height}});
  await context.addInitScript(values => {
    try {
      if (!sessionStorage.getItem('projects-tab-e2e-init')) {
        sessionStorage.setItem('projects-tab-e2e-init', '1');
        localStorage.setItem('portmanager-setup-wizard-seen-v1', '1');
        for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
      }
    } catch {}
  }, preset);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (!u.pathname.startsWith('/api/') && u.hostname === '127.0.0.1') return route.continue();
    if (u.pathname === '/api/ports' && request.method() === 'POST') return route.fulfill({json: {success: true}});
    if (u.pathname === '/api/ports/merge') return route.fulfill({json: {success: true}});
    if (u.pathname === '/api/portal' && request.method() === 'POST') { savedPortals.push(JSON.parse(request.postData() || '{}')); return route.fulfill({json: {success: true}}); }
    if (u.pathname === '/api/workspace-roots' && request.method() === 'POST') { savedRoots.push(JSON.parse(request.postData() || '[]')); return route.fulfill({json: {success: true}}); }
    if (u.pathname === '/api/list-git-worktrees') return route.fulfill({json: {success: true, worktrees: [
      {path: '/fixture/product/AgentsToZ_byCS', branch: 'main', is_main: true, head: 'a'.repeat(40), locked: false},
      {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-a', branch: 'feature-a', is_main: false, head: 'b'.repeat(40), locked: false},
      {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-b', branch: 'feature-b', is_main: false, head: 'c'.repeat(40), locked: false},
    ]}});
    const now = Date.now();
    const values = {
      '/api/ports': ports,
      '/api/portal': {"items": [{"id": "i0", "name": "Supabase 대시보드", "type": "web", "url": "https://example0.com/path", "category": "c1", "description": "자주 쓰는 사이트", "pinned": true, "visitCount": 12, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i1", "name": "GitHub", "type": "web", "url": "https://example1.com/path", "category": "c1", "description": null, "pinned": false, "visitCount": 0, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i2", "name": "Vercel", "type": "web", "url": "https://example2.com/path", "category": "c1", "description": "자주 쓰는 사이트", "pinned": false, "visitCount": 3, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i3", "name": "Figma 디자인", "type": "web", "url": "https://example3.com/path", "category": "c1", "description": null, "pinned": false, "visitCount": 48, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i4", "name": "Notion 업무", "type": "web", "url": "https://example4.com/path", "category": "c2", "description": "자주 쓰는 사이트", "pinned": false, "visitCount": 1, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i5", "name": "Google 애널리틱스", "type": "web", "url": "https://example5.com/path", "category": "c2", "description": null, "pinned": false, "visitCount": 0, "createdAt": "2026-10-01T00:00:00Z"}, {"id": "i6", "name": "Claude", "type": "web", "url": "https://example6.com/path", "category": "c2", "description": "자주 쓰는 사이트", "pinned": false, "visitCount": 7, "createdAt": "2026-10-01T00:00:00Z"}], "categories": [{"id": "c1", "name": "업무", "color": "teal", "order": 0}, {"id": "c2", "name": "개발 도구", "color": "violet", "order": 1}], "deviceId": "dev1"},
      '/api/workspace-roots': [
        {id: 'root1', name: 'product', path: '/fixture/product'},
        {id: 'root2', name: 'other', path: '/fixture/other'},
        {id: 'root3', name: 'third', path: '/fixture/third'},
        {id: 'root4', name: 'fourth', path: '/fixture/fourth'},
      ],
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
      '/api/discover-registered-git-worktrees': {success: true, worktrees: [], nextCursor: null},
      '/api/cleanup-stale-worktrees': {success: true, removed: []},
      '/api/client-errors': {ok: true},
      ...(opsProjectId ? {'/api/control-profile/status': {success: true, profile: {state: 'ready', projectId: opsProjectId, profileId: null, memoryId: null}}} : {}),
    };
    if (Object.hasOwn(values, u.pathname)) return route.fulfill({status: 200, json: values[u.pathname]});
    return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
  });
  await page.goto(`http://127.0.0.1:${server.port}`);
  await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 20000});
  await page.waitForTimeout(800);
  return {page, context, errors};
}


async function checkNarrowDesktopList() {
  // The regular 1024px Mac window shows both desktop sidebars. Measure the rendered text,
  // because its DOM can contain the title and URL even when their width is zero.
  const narrow = await openApp({width: 1024, height: 796});
  try {
    await narrow.page.locator('#tab-portal').click();
    const row = narrow.page.locator('.portal-bm-row').filter({hasText: 'GitHub'}).first();
    await row.waitFor();
    await narrow.page.locator('.portal-bookmarks').evaluate(el => { el.style.inlineSize = '760px'; });
    await narrow.page.locator('.portal-bookmark-content').evaluate(el => { el.style.inlineSize = '416px'; });
    const layout = await row.evaluate(el => {
      const title = el.querySelector('.portal-bm-name');
      const text = title.querySelector('.portal-bm-name-text');
      const url = el.querySelector('.portal-bm-url');
      const category = el.querySelector('.portal-bm-category');
      return {title: title.clientWidth, titleFits: text.scrollWidth <= text.clientWidth, url: url.clientWidth,
        row: el.clientWidth, category: category.clientWidth};
    });
    assert.ok(await narrow.page.locator('.portal-bookmark-sidebar').isVisible() &&
      layout.row >= 350 && layout.row <= 400 && layout.category > 0,
      `the fixture must leave both desktop sidebars open: ${JSON.stringify(layout)}`);
    assert.ok(layout.title >= 80 && layout.titleFits && layout.url >= 80,
      `desktop bookmark text stays readable next to the open category rail: ${JSON.stringify(layout)}`);
    pass('a 1024px Mac window gives the bookmark title and URL readable space');

    await narrow.page.locator('.portal-bookmark-content').evaluate(el => { el.style.inlineSize = '530px'; });
    const medium = await narrow.page.locator('.portal-bm-row').filter({hasText: 'Supabase 대시보드'}).first().evaluate(el => {
      const title = el.querySelector('.portal-bm-name-text');
      const url = el.querySelector('.portal-bm-url');
      return { title: title.clientWidth, titleText: title.scrollWidth, url: url.clientWidth };
    });
    assert.ok(medium.title >= medium.titleText && medium.url >= 135,
      `a medium-width bookmark row preserves its name and address: ${JSON.stringify(medium)}`);

    // The desktop's larger scale can leave about 300 CSS pixels for a row while the rail stays open.
    await narrow.page.locator('.portal-bookmark-content').evaluate(el => { el.style.inlineSize = '352px'; });
    const pinned = narrow.page.locator('.portal-bm-row').filter({hasText: 'Supabase 대시보드'}).first();
    const compact = await pinned.evaluate(el => {
      const title = el.querySelector('.portal-bm-name-text');
      return {title: title.clientWidth, titleText: title.scrollWidth, row: el.clientWidth};
    });
    assert.ok(compact.row > 290 && compact.row < 320 && compact.title >= compact.titleText,
      `the pinned bookmark stays readable in the scaled desktop window: ${JSON.stringify(compact)}`);
    const more = pinned.getByRole('button', {name: 'Supabase 대시보드 작업 보기'});
    const edit = pinned.getByRole('button', {name: 'Supabase 대시보드 수정', includeHidden: true});
    assert.equal(await more.isVisible(), true);
    assert.equal(await edit.isVisible(), false);
    await more.press('Enter');
    assert.equal(await edit.isVisible(), true);
    await edit.click();
    await narrow.page.getByRole('heading', {name: '북마크 수정'}).waitFor();
    assert.deepEqual(narrow.errors, []);
    pass('a scaled desktop window preserves the full bookmark title and opens edit from the compact menu');
  } finally {
    await narrow.context.close();
  }
}

async function checkCompactDesktopPage() {
  const {page, context, errors} = await openApp({width: 1024, height: 796});
  try {
    await page.locator('#tab-portal').click();
    const row = page.locator('.portal-bm-row').first();
    await row.waitFor();
    await page.locator('.portal-bookmarks').evaluate(el => { el.style.inlineSize = '672px'; });
    const categoryRail = page.locator('.portal-bookmark-sidebar');
    const categoryTabs = page.getByRole('navigation', {name: '북마크 카테고리'});
    assert.equal(await categoryRail.isVisible(), false, 'the sidebar should fold within the desktop content width');
    assert.equal(await categoryTabs.isVisible(), true);
    assert.ok(await row.evaluate(el => el.clientWidth >= 580), 'the bookmark list uses the recovered width');
    const search = page.getByRole('textbox', {name: '북마크 검색'});
    const add = page.getByRole('button', {name: '북마크 추가', exact: true});
    const [searchBox, addBox] = await Promise.all([search.boundingBox(), add.boundingBox()]);
    assert.ok(searchBox.width >= 360 && Math.abs(searchBox.y - addBox.y) < 4, 'search and add share one aligned row');

    await categoryTabs.getByRole('button', {name: /^고정됨/}).click();
    assert.equal(await page.locator('.portal-bm-row').count(), 1);
    assert.ok(await row.locator('.portal-bm-name-text').evaluate(el => el.scrollWidth <= el.clientWidth),
      'the compact page shows the whole representative pinned title');
    const manage = page.getByRole('button', {name: '카테고리 관리'});
    await manage.press('Enter');
    assert.equal(await categoryRail.isVisible(), true);
    assert.ok(await categoryRail.evaluate(el => el.clientWidth >= 580), 'the expanded tools use the full panel width');
    assert.equal(await categoryRail.getByRole('button', {name: '업무 카테고리 삭제'}).isVisible(), true);
    assert.equal(await categoryRail.getByRole('button', {name: '히스토리'}).isVisible(), true);
    await manage.press('Enter');
    assert.equal(await categoryRail.isVisible(), false);
    assert.deepEqual(errors, []);
    pass('the compact desktop reclaims the category rail width and still opens category management by keyboard');
  } finally {
    await context.close();
  }
}

async function checkVoiceDockClearance() {
  const {page, context, errors} = await openApp({width: 1024, height: 796});
  try {
    await page.locator('#tab-portal').click();
    const last = page.locator('.portal-bm-row').last();
    const dock = page.getByTestId('voice-dock');
    await last.waitFor();
    await dock.waitFor();
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue('--voice-dock-offset')) > 0);
    await page.locator('#top-level-portal-panel').evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
    const [lastBox, dockBox] = await Promise.all([last.boundingBox(), dock.boundingBox()]);
    assert.ok(lastBox.y + lastBox.height <= dockBox.y + 1,
      `the last bookmark must scroll above the voice dock: ${JSON.stringify({lastBox, dockBox})}`);
    await last.hover();
    await last.getByRole('button', {name: 'Vercel 수정'}).click();
    await page.getByRole('heading', {name: '북마크 수정'}).waitFor();
    assert.deepEqual(errors, []);
    pass('the last desktop bookmark scrolls above the voice dock and its edit button stays reachable');
  } finally {
    await context.close();
  }
}

async function checkBookmarkJourneys() {
  const {page, context, errors} = await openApp({width: 1000, height: 1050});
  await page.locator('#tab-portal').click();
  await page.locator('.portal-bm-row').first().waitFor({timeout: 10000});
  await page.mouse.move(5, 1000);
  await page.waitForTimeout(300);

  const m = await page.evaluate(() => {
    const chips = [...document.querySelectorAll('.portal-category-tabs > button')];
    const nav = document.querySelector('.portal-category-tabs').getBoundingClientRect();
    const rows = [...document.querySelectorAll('.portal-bm-row')];
    return {
      chipsVisible: chips.length > 0 && chips.map(b => b.getBoundingClientRect()).every(r => r.height >= 30 && r.bottom <= nav.bottom + 1),
      chipNames: chips.map(b => b.textContent.replace(/\s*\d+$/, '').trim()),
      names: rows.map(r => r.querySelector('.portal-bm-name').textContent),
      tallest: Math.max(...rows.map(r => r.getBoundingClientRect().height)),
      categories: rows.map(r => r.querySelector('.portal-bm-category')?.textContent ?? null),
      visits: [...document.querySelectorAll('.portal-bm-visits')].map(e => e.textContent),
    };
  });
  assert.ok(m.chipsVisible, `category chips must be fully visible, got ${JSON.stringify(m)}`);
  pass('category chip row is not squeezed at the 1000px app window');
  assert.deepEqual(m.chipNames, ['전체', '고정됨', '업무', '개발 도구', '미분류', '카테고리'], 'the chips are the tree');
  pass('the chip row is the tree: 전체, 고정됨, each category, 미분류');
  assert.ok(m.tallest < 64, `each bookmark is one row, got ${m.tallest}px`);
  assert.equal(m.names[0], 'Supabase 대시보드', 'the pinned bookmark is on top');
  pass('one row per bookmark, the pinned one on top');
  assert.ok(m.categories.every(c => c === '업무' || c === '개발 도구'), `in 전체 each row names its category, got ${m.categories}`);
  pass('in 전체 each row names its category');
  assert.ok(m.visits.length > 0 && m.visits.every(v => /^\d+회$/.test(v)), `visit counts are labeled, got ${m.visits}`);
  pass('visit count reads 「N회」');

  // An unhovered row's address is not under its (faded) buttons.
  const covered = await page.evaluate(() => {
    const url = document.querySelectorAll('.portal-bm-row')[1].querySelector('.portal-bm-url');
    const box = url.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + Math.min(box.width - 2, 60), box.top + box.height / 2);
    return !(hit && url.contains(hit));
  });
  assert.equal(covered, false, 'the address is not covered by the row buttons');
  pass('the address stays readable while not hovered');

  await page.locator('.portal-bm-row').nth(1).locator('.portal-bm-name').hover();
  await page.waitForTimeout(600);
  const bubble = await page.getByText('클릭하면 새 탭(Chrome)에서 URL을 열어요', {exact: false}).count();
  assert.equal(bubble, 0, 'resting on a row does not pop the guide explanation');
  const actions = await page.locator('.portal-bm-row').nth(1).locator('.portal-bm-actions').evaluate(e => getComputedStyle(e).opacity);
  assert.equal(actions, '1', 'hover reveals the row buttons');
  pass('row hover shows its buttons, not an explanation bubble');

  // 8: the sidebar nickname keeps its room and shares the row with the last activity.
  await page.locator('#tab-ports').click();
  const songProject = page.getByTestId('sidebar-project-row').filter({has: page.getByRole('button', {name: 'song-app', exact: true})});
  await songProject.locator('.workspace-project-row-last-run').waitFor();
  const alias = await songProject.evaluate(row => {
    const nickname = row.querySelector('.workspace-project-row-meta > span:first-child');
    const activity = row.querySelector('.workspace-project-row-last-run').getBoundingClientRect();
    const box = nickname.getBoundingClientRect();
    return {text: nickname.textContent, width: box.width, full: nickname.scrollWidth <= nickname.clientWidth + 1,
      activityWidth: activity.width, sharesLine: Math.abs(box.top - activity.top) <= 1};
  });
  // Checked last (below), so the bookmark checks still run: this one already failed before the 2026-11-23 rebuild.
  sidebarAlias = alias;

  assert.deepEqual(errors, []);
  await context.close();

  // 6: narrow app window — the bookmarks panel must not scroll sideways and its chip row stays inside it.
  {
    const {page, context, errors} = await openApp({width: 660, height: 720});
    await page.locator('#tab-portal').click();
    await page.locator('.portal-bm-row').first().waitFor({timeout: 10000});
    await page.mouse.move(400, 600);
    await page.mouse.wheel(400, 0);
    await page.waitForTimeout(300);
    const narrow = await page.evaluate(() => {
      const panel = document.getElementById('top-level-portal-panel');
      const p = panel.getBoundingClientRect();
      const chips = document.querySelector('.portal-category-tabs').getBoundingClientRect();
      const content = getComputedStyle(document.querySelector('.portal-bookmark-content'));
      const wide = [...panel.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > p.right + 0.5).slice(0, 4).map(e => `${e.tagName}.${String(e.className).slice(0, 40)}`);
      return {wide, overflow: panel.scrollWidth - panel.clientWidth, scrollLeft: panel.scrollLeft, chipsInside: chips.left >= p.left - 0.5 && chips.right <= p.right + 0.5, padLeft: parseFloat(content.paddingLeft)};
    });
    assert.ok(narrow.overflow <= 0 && narrow.scrollLeft === 0, `bookmarks panel does not scroll sideways, got ${JSON.stringify(narrow)}`);
    assert.ok(narrow.chipsInside, `category chip row stays inside the panel, got ${JSON.stringify(narrow)}`);
    assert.ok(narrow.padLeft >= 12, `the list keeps a gutter, got ${narrow.padLeft}`);
    pass('660px app window: bookmarks panel has gutters and no sideways scroll');

    // 7: a data-help-key-only sidebar tab — the bubble goes away when the pointer leaves, and a click shows none.
    const tab = page.locator('#tab-what-i-said');
    await tab.hover();
    await page.getByTestId('tip-bubble').waitFor({timeout: 3000});
    // The bubble sits beside its anchor and inside the window at the browser-mode zoom, where #root is scaled and
    // is the bubble's containing block (2026-11-04: it drew 25% further out and ran under the window).
    await page.waitForTimeout(250);
    const [tabBox, bubbleBox, view] = [await tab.boundingBox(), await page.getByTestId('tip-bubble').boundingBox(), page.viewportSize()];
    const gapBelow = bubbleBox.y - (tabBox.y + tabBox.height), gapAbove = tabBox.y - (bubbleBox.y + bubbleBox.height);
    assert.ok((gapBelow >= -1 && gapBelow <= 16) || (gapAbove >= -1 && gapAbove <= 16), `help bubble is beside its tab, got ${JSON.stringify({tabBox, bubbleBox})}`);
    assert.ok(bubbleBox.x >= -0.5 && bubbleBox.y >= -0.5 && bubbleBox.x + bubbleBox.width <= view.width + 0.5 && bubbleBox.y + bubbleBox.height <= view.height + 0.5, `help bubble stays inside the window, got ${JSON.stringify({bubbleBox, view})}`);
    // A neutral spot with no tooltip of its own (the voice dock input lower down has one).
    const neutral = await page.getByTestId('portal-tab-header').locator('h1').boundingBox();
    await page.mouse.move(neutral.x + neutral.width / 2, neutral.y + neutral.height / 2);
    await page.waitForTimeout(400);
    assert.equal(await page.getByTestId('tip-bubble').count(), 0, 'help bubble hides after the pointer leaves');
    await page.locator('#tab-memory').click();
    const memoryTitle = await page.getByTestId('top-level-memory-header').locator('h1').boundingBox();
    await page.mouse.move(memoryTitle.x + memoryTitle.width / 2, memoryTitle.y + memoryTitle.height / 2);
    await page.waitForTimeout(600);
    assert.equal(await page.getByTestId('tip-bubble').count(), 0, 'a mouse click does not leave a help bubble behind');
    pass('sidebar help bubble hides on mouse-out and is not armed by a click');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 8: a phone (2026-11-23, iPhone: 「체크박스 구멍이 너무 커서 이상하다」, titles cut by three big buttons). The checkbox
  // is a small drawn box over a 44px real input; 고정·수정·삭제 wait behind 「⋯」 so the title keeps the row.
  {
    const {page, context, errors} = await openApp({width: 390, height: 844});
    await page.locator('#tab-portal').click();
    const row = page.locator('.portal-bm-row').first();
    await row.waitFor({timeout: 10000});
    // The checkboxes are not always there (2026-11-24, the person: 「항상 노출될 필요는 없잖아」): 「선택」 in the head turns them on.
    const boxShown = () => page.evaluate(() => [...document.querySelectorAll('.portal-bm-head .portal-bm-check, .portal-bm-row .portal-bm-check')]
      .filter(el => getComputedStyle(el).display !== 'none').length);
    const toggle = page.getByTestId('portal-bm-select-toggle');
    assert.equal(await boxShown(), 0, 'no checkbox until 「선택」');
    assert.equal((await toggle.innerText()).trim(), '선택');
    const quiet = await row.evaluate(r => ({name: r.querySelector('.portal-bm-name').getBoundingClientRect().width, row: r.getBoundingClientRect().width}));
    await toggle.click();
    assert.equal((await toggle.innerText()).trim(), '완료');
    assert.ok(await boxShown() >= 2, 'every row and the head show a checkbox while choosing');
    const look = await row.evaluate(r => {
      // CSS sizes: the browser-mode app is zoomed, so drawn rectangles are larger than the stylesheet's pixels.
      const css = el => [parseFloat(getComputedStyle(el).width), parseFloat(getComputedStyle(el).height)];
      const box = {width: css(r.querySelector('.portal-bm-box'))[0], height: css(r.querySelector('.portal-bm-box'))[1]}, input = r.querySelector('.portal-bm-check input');
      const [hw, hh] = css(input), hit = {width: hw, height: hh}, name = r.querySelector('.portal-bm-name').getBoundingClientRect();
      const shown = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      return {box: [box.width, box.height], hit: [hit.width, hit.height], opacity: getComputedStyle(input).opacity,
        more: shown(r.querySelector('.portal-bm-more')), actions: shown(r.querySelector('.portal-bm-actions')), nameWidth: name.width, rowWidth: r.getBoundingClientRect().width};
    });
    assert.ok(look.box[0] <= 18 && look.box[1] <= 18, `the drawn box is small, got ${JSON.stringify(look)}`);
    assert.ok(look.hit[0] >= 24 && look.hit[1] >= 24 && look.opacity === '0', `the real checkbox fills its label, unseen, got ${JSON.stringify(look)}`);
    assert.ok(look.more && !look.actions, `only 「⋯」 on the row, got ${JSON.stringify(look)}`);
    assert.ok(look.nameWidth >= look.rowWidth * 0.45, `the title keeps most of the row, got ${JSON.stringify(look)}`);
    // The real checkbox still toggles, and its box shows the check.
    await row.locator('.portal-bm-check input').click();
    assert.equal(await row.locator('.portal-bm-box .is-check').evaluate(el => getComputedStyle(el).display), 'block');
    await page.getByTestId('portal-bm-bulk').waitFor();
    // 「완료」 puts the boxes away and drops what was chosen, so nothing hidden stays selected.
    await toggle.click();
    assert.equal(await boxShown(), 0, '「완료」 hides the checkboxes');
    assert.equal(await page.getByTestId('portal-bm-bulk').count(), 0, '「완료」 clears the selection');
    assert.equal(await row.getAttribute('data-selected'), null);
    assert.ok(quiet.name >= quiet.row * 0.55, `without the checkbox the title has more of the row, got ${JSON.stringify(quiet)}`);
    await row.locator('.portal-bm-more').click();
    const actions = row.getByRole('group', {name: /북마크 작업/});
    await actions.waitFor();
    const labels = (await actions.getByRole('button').allInnerTexts()).map(t => t.trim());
    assert.match(labels[0], /^고정( 해제)?$/);
    assert.deepEqual(labels.slice(1), ['수정', '삭제']);
    await row.locator('.portal-bm-more').click();
    assert.equal(await actions.isVisible(), false, '「⋯」 closes them again');
    pass('390px phone: checkboxes only after 「선택」, a small drawn box over a 44px input, and row actions behind 「⋯」');
    assert.deepEqual(errors, []);
    await context.close();
  }

  // 9: the list's journey at a wide window, where the tree is a rail (2026-11-23 rebuild).
  {
    const {page, context, errors} = await openApp({width: 1440, height: 900});
    page.on('dialog', dialog => void dialog.accept());
    await page.locator('#tab-portal').click();
    await page.locator('.portal-bm-row').first().waitFor({timeout: 10000});
    const tree = () => page.evaluate(() => [...document.querySelectorAll('.portal-bookmark-sidebar .portal-sidebar-category')]
      .map(b => `${b.querySelector('.portal-sidebar-category__name').textContent} ${b.querySelector('.portal-sidebar-category__count').textContent}`));
    const names = () => page.locator('.portal-bm-row .portal-bm-name').allTextContents();
    const saved = async (count, test, what) => {
      for (let i = 0; i < 60; i++) {
        if (savedPortals.length > count && test(savedPortals.at(-1))) return savedPortals.at(-1);
        await page.waitForTimeout(100);
      }
      throw new Error(`${what}: not saved, last ${JSON.stringify(savedPortals.at(-1)?.items?.map(i => [i.id, i.category, i.pinned]))}`);
    };
    const item = (data, id) => data.items.find(i => i.id === id);
    const drag = async (from, to, at = 'middle') => {
      const a = await from.boundingBox(), b = await to.boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, {steps: 3});
      await page.mouse.move(b.x + b.width / 2, at === 'top' ? b.y + 3 : b.y + b.height / 2, {steps: 8});
      await page.mouse.up();
    };

    assert.deepEqual(await tree(), ['전체 7', '고정됨 1', '업무 4', '개발 도구 3', '미분류 0']);
    pass('the tree counts 전체, 고정됨, each category and 미분류');

    await page.getByTestId('portal-bm-sort').selectOption('visits');
    assert.deepEqual((await names()).slice(0, 3), ['Supabase 대시보드', 'Figma 디자인', 'Claude']);
    assert.equal(await page.evaluate(() => localStorage.getItem('agentstoz.portal.bookmark-sort')), 'visits');
    pass('많이 연 순 keeps the pinned bookmark on top, and the choice is remembered');

    let count = savedPortals.length;
    await page.getByRole('checkbox', {name: 'GitHub 선택'}).check();
    await page.getByRole('checkbox', {name: 'Vercel 선택'}).check();
    await page.getByTestId('portal-bm-bulk').getByText('2개 선택').waitFor();
    await page.getByTestId('portal-bm-bulk-move').selectOption('c2');
    await saved(count, d => item(d, 'i1').category === 'c2' && item(d, 'i2').category === 'c2', 'bulk move');
    await page.getByTestId('portal-bm-bulk').waitFor({state: 'detached'});
    assert.deepEqual(await tree(), ['전체 7', '고정됨 1', '업무 2', '개발 도구 5', '미분류 0']);
    pass('two selected bookmarks move to another category at once');

    count = savedPortals.length;
    await drag(page.locator('.portal-bm-row', {hasText: 'Claude'}).locator('.portal-bm-name'), page.getByTestId('portal-tree-uncategorized'));
    await saved(count, d => item(d, 'i6').category === '', 'drag to 미분류');
    count = savedPortals.length;
    await drag(page.locator('.portal-bm-row', {hasText: 'Notion 업무'}).locator('.portal-bm-name'), page.getByTestId('portal-tree-pinned'));
    await saved(count, d => item(d, 'i4').pinned === true && item(d, 'i4').category === 'c2', 'drag to 고정됨');
    assert.deepEqual(await tree(), ['전체 7', '고정됨 2', '업무 2', '개발 도구 4', '미분류 1']);
    assert.equal(await page.locator('.portal-bm-row[data-dragging]').count(), 0);
    pass('a row dragged onto 미분류 moves there, onto 고정됨 pins it');

    count = savedPortals.length;
    await drag(page.locator('[data-category-row="c2"]'), page.locator('[data-category-row="c1"]'), 'top');
    await saved(count, d => item({items: d.categories}, 'c2').order === 0 && item({items: d.categories}, 'c1').order === 1, 'category reorder');
    assert.deepEqual((await tree()).slice(2, 4), ['개발 도구 4', '업무 2']);
    assert.equal(await page.locator('.portal-bm-title').textContent(), '전체', 'the drag did not also pick the category');
    pass('a category dragged above another moves up the tree');

    count = savedPortals.length;
    await page.getByRole('button', {name: '업무 카테고리 삭제'}).click();
    await saved(count, d => !d.categories.some(c => c.id === 'c1') && d.items.length === 7 && item(d, 'i0').category === '' && item(d, 'i3').category === '', 'category delete');
    assert.deepEqual(await tree(), ['전체 7', '고정됨 2', '개발 도구 4', '미분류 3']);
    pass('deleting a category keeps its bookmarks, in 미분류');

    count = savedPortals.length;
    await page.getByTestId('portal-tree-uncategorized').click();
    await page.getByTestId('portal-bm-select-all').check();
    await page.getByTestId('portal-bm-bulk').getByText('3개 선택').waitFor();
    await page.getByTestId('portal-bm-bulk-delete').click();
    await saved(count, d => d.items.length === 4 && !['i0', 'i3', 'i6'].some(id => item(d, id)), 'bulk delete');
    assert.deepEqual(await tree(), ['전체 4', '고정됨 1', '개발 도구 4', '미분류 0']);
    pass('the selected bookmarks of a view are deleted together after one question');

    assert.deepEqual(errors, []);
    await context.close();
  }
  assert.ok(sidebarAlias?.text === 'Music Player' && sidebarAlias.width >= 60 && sidebarAlias.full, `sidebar nickname is readable, got ${JSON.stringify(sidebarAlias)}`);
  assert.ok(sidebarAlias.activityWidth > 0 && sidebarAlias.sharesLine, `sidebar activity shares the nickname line, got ${JSON.stringify(sidebarAlias)}`);
  pass('sidebar nickname stays readable next to the last activity at 1000x1050');
}

browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch();
try {
  await checkNarrowDesktopList();
  await checkCompactDesktopPage();
  await checkVoiceDockClearance();
  if (!process.argv.includes('--narrow-sidebar-only')) await checkBookmarkJourneys();
  console.log(`\n${results.length} checks passed`);
} finally { await browser.close(); server.stop(true); }
