/**
 * 프로젝트·폴더 탭과 공용 셸의 회귀 — 2026-09 UI 감사에서 실측으로 재현된 것들.
 *
 *  1. 설정(⚙ Supabase/기기) 첫 클릭이 아무것도 안 보였다. PortalManager 가 마운트될 때
 *     `showSettings=false` 로 onSettingsClosed 를 불러 부모 플래그를 즉시 내렸고, 모달은
 *     숨겨진 북마크 탭 패널 안에 갇혔다. 두 번째 클릭에서만 열렸다.
 *  2. 가이드(안전 탐색) 모드가 localStorage 에 저장돼, 켠 채로 앱을 다시 열면 모든
 *     클릭이 설명으로 바뀌어 앱이 멈춘 것처럼 보였다. VOC 모드와 같은 세션 한정 규칙.
 *  3. 사이드바 프로젝트 목록이 1440x900 에서 3.8행(242px), 태그·작업 루트를 펼치면
 *     1행 미만(57px)으로 눌렸다. 역할 칩이 데스크톱에서도 44px 터치 높이였다.
 *  4. 새 프로젝트·정리 검토·삭제 확인 대화상자가 Escape 로 닫히지 않았고, 새 프로젝트
 *     바깥 클릭은 입력한 기존 폴더 경로를 말없이 지웠다.
 *  5. 검색 결과 0건일 때 본문이 "왼쪽 목록에서 프로젝트를 선택하세요"라고 했다.
 *  6. 도구 및 설정에서 연 대화상자 안을 누르면 뒤의 도구 및 설정 패널이 접혔다(`--tools-dialog-only`로 이것만 돌린다).
 *  7. 행의 별명·카테고리 줄이 마우스를 올리면 글자가 줄고 칩이 되살아났고, 휴대폰 상세 위에 225px 빈 띠가
 *     남았다(2026-11-06 Herdr 연구, 3b).
 *  8. 상세 상단의 설정 카드들이 실행·AI 작업을 첫 화면 아래(~1,400px)로 밀어냈다 — 접힌 줄로 바꿨다(3c).
 *  9. 검색은 항상 보이고 접힌 필터도 선택과 해제 경로를 보여 준다(`--filters-only`).
 * 10. 도구 및 설정과 앱 설정을 오가도 프로젝트 검색을 유지하고, 데이터 설정은 기존 준비 화면을 한 번만 연다.
 * 11. 워크트리 패널은 바쁜 작업공간 잠금 뒤로 숨지 않는다: 건너뛴 원격 새로고침은 흐린 한 줄, 목록 오류는 지난 목록 위
 *     띠와 「다시 시도」, 잠금 복구 필요는 눈에 띄게, 「+ 추가」는 기다리는 동안 「기다리는 중…」(`--worktree-panel-only`).
 * 12. 「?」와 도구 › 단축키가 단축키 시트를 연다. 검색칸에 친 「?」는 글자로 남고, Esc와 닫기로 닫힌다. 휴대폰 폭에서도
 *     가로로 넘치지 않는다(`--shortcut-sheet-only`, Paseo·Orca 실기 비교 2026-12-06).
 * 13. ⌘K와 사이드바 「찾기」가 찾기 창을 연다. 초성으로 프로젝트를 찾아 Enter로 고르고, 「앱 설정」 동작은 마우스와 같은
 *     버튼을 누르며, 다른 대화상자 위에서는 ⌘K가 아무것도 하지 않고, Esc 뒤 포커스가 돌아온다(`--palette-only`, 데스크톱 #3).
 * 14. 위 줄(「자주 쓰는 프롬프트」 오른쪽 끝)의 주간 사용량 칩: 주간 사용량 상태만 읽고(CLI를 띄우는 /api/ai-usage는 부르지 않음), 누르면 그제야
 *     AI 사용량 패널 묶음을 받으며, 창이 숨겨진 동안은 읽지 않는다(`--usage-chip-only`, 데스크톱 #6).
 * 15. 메인 창의 ⌘N이 선택한 프로젝트의 「+ 워크트리」를 연다(없으면 첫 프로젝트 행). 다시 눌러도 닫지 않고, 다른 대화상자
 *     위에서는 아무것도 하지 않으며, 버튼 설명이 ⌘N을 말한다(`--quick-worktree-only`, 데스크 리뷰 3921 ⑤a).
 * 16. 상세의 「워크트리 N」을 열면 첫 연결 워크트리 행이 화면 안으로 들어온다(`--worktree-reveal-only`, 데스크 리뷰 3921 ⑤b).
 * 17. 도구 및 설정의 아래쪽 묶음을 열어도 고정 앱 셸이 스크롤되지 않는다 — scrollIntoView 가 overflow:hidden 인 셸까지 밀어
 *     머리줄이 창 위로 나가고 아래에 빈 바닥이 남았다(설치본 4579, Chromium·WebKit, `--tools-scroll-only`).
 *
 * 격리된 Vite 빌드 + 합성 API 만 쓴다 — 실사용 사이드카(3001)와 Supabase 에 닿지 않는다.
 *
 * 사용: ./node_modules/.bin/vite build --outDir <dir> && bun tests/projects-tab-ui.e2e.mjs <dir>
 */
import {chromium, webkit} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {A, B} from './fixtures/common-memory/cloud.ts';
import {commonMemoryUiFixture} from './fixtures/common-memory/server.ts';
import {portalLocalMetadataFingerprint} from '../src/portalLocalMetadata.ts';
import {AGENT_RUNTIME_PROTOCOL_VERSION} from '../src/agentRuntimeProtocol.ts';
import {PINNED_ORDER_STORAGE_KEY} from '../src/pinnedOrder.ts';

const dist = process.argv[2];
if (!dist) throw new Error('Pass an isolated Vite build directory');

const DAY = 86400e3;
const savedRoots = [];
const PORTS = [
  {id: '11111111-aaaa-4aaa-8aaa-000000000001', name: 'AgentsToZ_byCS', aiName: 'Port Manager App', category: 'tool', port: 9000, folderPath: '/fixture/product/AgentsToZ_byCS', favorite: true, isRunning: true, terminalCommand: 'bun run dev'},
  {id: '22222222-aaaa-4aaa-8aaa-000000000002', name: 'song-app', aiName: 'Music Player', category: 'music', port: 5173, folderPath: '/fixture/product/song-app', role: 'dev', deployUrl: 'https://deploy.invalid/music'},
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

async function openApp({width = 1440, height = 900, hasTouch = false, preset = {}, ports = PORTS, opsProjectId = null, portalErrors = [], projectNavigation, portsReady, savedSessions, api, clock = false, engine = browser} = {}) {
  const context = await engine.newContext({viewport: {width, height}, hasTouch});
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
    if (u.pathname === '/api/agentstoz-use/workroom-navigation' && projectNavigation) {
      return route.fulfill({json: {success: true, navigation: projectNavigation()}});
    }
    // The session directory needs a successful inventory before it can open an OPS draft.
    if (u.pathname === '/api/agent-runtime/terminals' && JSON.parse(request.postData() || '{}').operation === 'list') {
      return route.fulfill({json: {sessions: []}});
    }
    if (u.pathname === '/api/ports' && request.method() === 'POST') return route.fulfill({json: {success: true}});
    if (u.pathname === '/api/ports' && portsReady) await portsReady;
    if (u.pathname === '/api/ports/merge') return route.fulfill({json: {success: true}});
    if (u.pathname === '/api/workspace-roots' && request.method() === 'POST') { savedRoots.push(JSON.parse(request.postData() || '[]')); return route.fulfill({json: {success: true}}); }
    // A scenario may answer some routes itself (status + json); anything it leaves falls through.
    const answered = api ? await api(u.pathname, request) : undefined;
    if (answered) return route.fulfill({status: answered.status ?? 200, json: answered.json});
    if (u.pathname === '/api/list-git-worktrees') return route.fulfill({json: {success: true, worktrees: [
      {path: '/fixture/product/AgentsToZ_byCS', branch: 'main', is_main: true, head: 'a'.repeat(40), locked: false},
      {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-a', branch: 'feature-a', is_main: false, head: 'b'.repeat(40), locked: false},
      {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-b', branch: 'feature-b', is_main: false, head: 'c'.repeat(40), locked: false},
    ]}});
    const now = Date.now();
    const values = {
      '/api/ports': ports,
      '/api/portal': {},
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
      '/api/client-errors': {ok: true, items: portalErrors},
      ...(savedSessions ? {'/api/project-memory/auto-checkpoint/status': {sessions: savedSessions}} : {}),
      ...(opsProjectId ? {'/api/control-profile/status': {success: true, profile: {state: 'ready', projectId: opsProjectId, profileId: null, memoryId: null}}} : {}),
    };
    if (Object.hasOwn(values, u.pathname)) return route.fulfill({status: 200, json: values[u.pathname]});
    return route.fulfill({status: 503, json: {error: 'fixture blocked'}});
  });
  if (clock) await page.clock.install();
  await page.goto(`http://127.0.0.1:${server.port}`);
  await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 20000});
  await page.waitForTimeout(800);
  return {page, context, errors};
}

function navigationWorktree() {
  const main = PORTS[0];
  const worktreePath = `${main.folderPath}/worktrees/feature-a`;
  return {
    id: 'bbbbbbbb-aaaa-4aaa-8aaa-00000000000b',
    name: 'Registered feature checkout',
    folderPath: worktreePath,
    worktreePath,
    worktreeParentId: main.id,
  };
}

async function coldProjectNavigation() {
  const main = PORTS[0];
  const linked = navigationWorktree();
  const portsReady = Promise.withResolvers();
  let navigationReads = 0;
  const {page, context, errors} = await openApp({
    width: 1024, height: 768, ports: [...PORTS, linked], portsReady: portsReady.promise,
    projectNavigation: () => {
      ++navigationReads;
      // The poller only starts another read once the preceding request has been dispatched.
      // Keep startup blocked until it has consumed both navigation requests in order.
      if (navigationReads === 3) portsReady.resolve();
      return navigationReads === 1
        ? {nonce: 'cold-main', projectId: main.id}
        : {nonce: 'cold-linked', projectId: linked.id};
    },
  });
  try {
    const detail = page.locator('.workspace-project-detail');
    await detail.getByRole('heading', {name: linked.name, exact: true}).waitFor({timeout: 8000});
    assert.equal(await detail.getByRole('heading', {name: main.name, exact: true}).count(), 0);
    assert.deepEqual(errors, []);
    pass('cold startup shows the latest exact checkout after the project list arrives');
  } finally {
    await context.close();
  }
}

async function exactProjectNavigation() {
  const main = PORTS[0];
  const linked = navigationWorktree();
  let navigation = null;
  const {page, context} = await openApp({
    width: 1024, height: 768, ports: [...PORTS, linked], projectNavigation: () => navigation,
  });
  const detail = page.locator('.workspace-project-detail');
  const expectProject = (name) => detail.getByRole('heading', {name, exact: true}).waitFor({timeout: 8000});
  await page.getByTestId('project-search-input').fill('does not match either project');
  navigation = {nonce: 'main', projectId: main.id};
  await expectProject(main.name);
  assert.equal(await page.getByTestId('project-search-input').inputValue(), '');
  navigation = {nonce: 'linked', projectId: linked.id};
  await expectProject(linked.name);
  navigation = {nonce: 'main-again', projectId: main.id};
  await expectProject(main.name);
  assert.equal(await detail.getByRole('heading', {name: linked.name, exact: true}).count(), 0);
  await context.close();
  pass('external navigation selects the registered checkout and returns to the main project');
}

const toolsSummary = page => page.locator('.workspace-sidebar-footer > .workspace-tools > summary');
async function openTools(page) {
  const open = await page.locator('.workspace-sidebar-footer > .workspace-tools').evaluate(el => el.open);
  if (!open) await toolsSummary(page).click();
}

async function openToolGroup(page, group) {
  const section = page.getByTestId(`workspace-tools-${group}`);
  const summary = section.locator(':scope > summary');
  if (!await section.evaluate(node => node.open)) await summary.click();
  return section;
}

function listMetrics(page) {
  return page.evaluate(() => {
    const list = document.querySelector('[data-testid="sidebar-project-list"]');
    const rows = [...document.querySelectorAll('[data-testid="sidebar-project-row"]')];
    const footer = document.querySelector('.workspace-sidebar-footer')?.getBoundingClientRect();
    const roots = document.querySelector('[data-testid="sidebar-workspace-roots-toggle"]')?.getBoundingClientRect();
    return {
      listHeight: list ? Math.round(list.getBoundingClientRect().height) : -1,
      rowHeight: rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : -1,
      footerBottom: footer ? Math.round(footer.bottom) : -1,
      rootsToggleVisible: !!roots && roots.height > 0 && roots.bottom <= (footer?.top ?? innerHeight) + 1,
      viewport: innerHeight,
    };
  });
}

async function sidebarFilters() {
  const longPinnedName = 'A long project name that must end before the reserved pin column';
  const ports = [{...PORTS[0], aiName: undefined, category: undefined}, ...PORTS.slice(1).map(port =>
    port.name === 'ShadowLoop' ? {...port, name: longPinnedName, port: undefined} : port)];
  const {page, context} = await openApp({ports});
  const toggle = page.getByTestId('sidebar-filters-toggle');
  const search = page.getByTestId('project-search-input');
  const rows = page.getByTestId('sidebar-project-row');
  const active = page.getByTestId('sidebar-active-filter');
  const pin = page.getByRole('button', {name: /^고정\s*\d+$/});
  const tagsToggle = page.getByTestId('sidebar-tags-toggle');
  const runningRow = rows.filter({hasText: 'AgentsToZ_byCS'});

  const pinHasOwnTarget = row => row.getByTestId('sidebar-pin-project').evaluate(pin => {
    const box = pin.getBoundingClientRect();
    return pin.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });

  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await search.isVisible(), true);
  assert.equal(await page.getByTestId('project-role-filter-dev').isVisible(), false);
  await runningRow.hover();
  assert.equal(await pinHasOwnTarget(runningRow), true, 'the pin is clickable when hover reveals the process buttons');
  const longPinned = rows.filter({hasText: longPinnedName});
  const nameBox = await longPinned.getByRole('button', {name: longPinnedName, exact: true}).boundingBox();
  const pinBox = await longPinned.getByTestId('sidebar-pin-project').boundingBox();
  assert.ok(nameBox && pinBox && nameBox.x + nameBox.width <= pinBox.x,
    `the long title cannot run underneath the pin on a short desktop window: ${JSON.stringify({nameBox, pinBox})}`);

  await toggle.click();
  await pin.click();
  assert.equal(await pin.getAttribute('aria-pressed'), 'true');
  assert.equal(await rows.count(), 2, 'the pinned filter shows both pinned projects');
  await search.fill('AgentsToZ_byCS');
  assert.equal(await rows.count(), 1, 'search narrows the pinned projects');

  await pin.press('Escape');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await toggle.evaluate(element => document.activeElement === element), true, 'Escape returns focus to the filter button');
  assert.match(await active.innerText(), /고정/);
  assert.equal(await rows.count(), 1, 'closing filters keeps the selection and the query');
  await page.getByTestId('sidebar-clear-filter').click();
  assert.equal(await active.isVisible(), false);
  assert.equal(await search.inputValue(), 'AgentsToZ_byCS', 'clearing the filter preserves search');

  await search.clear();
  await toggle.click();
  await page.getByRole('button', {name: /^실행 중\s*1$/}).click();
  assert.equal(await rows.count(), 1, 'running projects remain available as a status filter');
  assert.equal(await rows.first().getAttribute('data-running'), 'true');
  await tagsToggle.click();
  await page.getByRole('button', {name: /^music\s*1$/}).click();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /song-app/);
  await tagsToggle.click();
  assert.equal(await tagsToggle.getAttribute('aria-expanded'), 'false', 'tags can close with a tag selected');
  await toggle.click();
  assert.match(await active.innerText(), /music/);
  assert.equal(await rows.count(), 1);
  await rows.getByRole('button', {name: 'song-app', exact: true}).press('Enter');
  await page.getByRole('heading', {name: 'song-app', exact: true}).waitFor();
  await page.getByTestId('sidebar-clear-filter').click();
  assert.equal(await rows.count(), PORTS.length);
  await context.close();

  const mobile = await openApp({width: 390, height: 844, hasTouch: true, ports});
  const mobileToggle = mobile.page.getByTestId('sidebar-filters-toggle');
  const mobileSearch = mobile.page.getByTestId('project-search-input');
  const mobileRunningRow = mobile.page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'});
  const mobileControls = mobileRunningRow.getByTestId('sidebar-process-controls');
  assert.equal(await mobileControls.evaluate(controls => getComputedStyle(controls).opacity), '1', 'touch users see the process buttons without hover');
  assert.equal(await pinHasOwnTarget(mobileRunningRow), true, 'the mobile pin does not overlap the process buttons');
  await mobileSearch.fill('song-app');
  await mobileToggle.click();
  await mobile.page.getByTestId('project-role-filter-dev').click();
  await mobile.page.getByRole('heading', {name: 'song-app', exact: true}).waitFor();
  await mobile.page.getByRole('button', {name: '← 목록', exact: true}).click();
  const devFilter = mobile.page.getByTestId('project-role-filter-dev');
  if (await mobileToggle.getAttribute('aria-expanded') === 'false') await mobileToggle.click();
  assert.equal(await devFilter.getAttribute('aria-pressed'), 'true', 'returning to the mobile list retains its filter');
  await mobileSearch.clear();
  await mobileToggle.click();
  await mobile.page.getByTestId('sidebar-clear-filter').click();
  assert.equal(await mobile.page.getByTestId('sidebar-project-row').count(), PORTS.length);
  await mobile.context.close();
  pass('desktop and mobile sidebar filters, keyboard project selection and row actions work');
}

// 6. 도구 및 설정에서 연 대화상자 안을 눌러도 패널이 접히지 않는다
// (2026-10-31 v1601 실측: 대화상자의 입력칸을 누르자 패널의 바깥 클릭 처리가 그것을 바깥으로 보고 접었다).
async function toolsDialogClicks() {
  const {page, context} = await openApp();
  const tools = page.locator('.workspace-sidebar-footer > .workspace-tools');
  const health = page.getByTestId('channel-health-dialog');
  await openTools(page);
  const support = await openToolGroup(page, 'support');
  const channelHealth = support.getByTestId('btn-channel-health');
  await channelHealth.click();
  await health.waitFor({state: 'visible', timeout: 4000});
  await health.locator('#channel-health-title').click();
  assert.equal(await tools.evaluate(el => el.open), true, 'a click inside a dialog opened from the tools panel must not collapse the panel');
  await page.keyboard.press('Escape');
  await health.waitFor({state: 'hidden', timeout: 4000});
  assert.equal(await tools.evaluate(el => el.open), true, 'closing the dialog with Escape leaves the tools panel open');
  // 바깥 막을 눌러 닫아도 아래 패널은 그대로다.
  await channelHealth.click();
  await health.waitFor({state: 'visible', timeout: 4000});
  await health.click({position: {x: 4, y: 4}});
  await health.waitFor({state: 'hidden', timeout: 4000});
  assert.equal(await tools.evaluate(el => el.open), true, 'closing the dialog from its scrim leaves the tools panel open');
  // 대화상자가 없을 때의 바깥 클릭은 여전히 패널을 접는다(화면의 다른 버튼을 누르지 않도록 body에 직접 보낸다).
  await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})));
  assert.equal(await tools.evaluate(el => el.open), false, 'an ordinary outside click still collapses the tools panel');
  pass('clicks inside a dialog opened from the tools panel keep the panel open');
  await context.close();
}

async function memorySettingsFocusReturn() {
  // Desktop WebKit leaves a pointer-clicked button unfocused unless the opener takes focus.
  const engine = await webkit.launch();
  try {
    const {page} = await openApp({width: 1280, height: 800, engine});
    await page.getByTestId('top-level-memory-tab').click();
    const opener = page.getByTestId('memory-role-boundaries').getByRole('button', {name: '아젠투지 설정 열기'});
    await opener.click();
    const dialog = page.getByRole('dialog', {name: '아젠투지 설정', exact: true});
    await dialog.waitFor();
    assert.equal(await dialog.evaluate(element => element.contains(document.activeElement)), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'detached'});
    assert.equal(await opener.evaluate(element => element === document.activeElement), true,
      'closing settings returns focus to the Memory button that opened it');
    pass('desktop WebKit returns focus to the Memory settings entry after a pointer click and Escape');
  } finally {
    await engine.close();
  }
}

async function settingsNavigation() {
  for (const [width, height] of [[1000, 820], [390, 844]]) {
    const {page, context, errors} = await openApp({width, height, hasTouch: width < 500});
    const search = page.getByTestId('project-search-input');
    await search.fill('song-app');
    await openTools(page);
    for (const group of ['devices', 'collaboration', 'data', 'support']) {
      const section = page.getByTestId(`workspace-tools-${group}`);
      assert.equal(await section.locator(':scope > summary').isVisible(), true, `${group} can be found directly`);
    }
    const toolsData = await openToolGroup(page, 'data');
    const openDeployment = toolsData.getByTestId('deployment-open-selected');
    await openDeployment.click();
    const deployment = toolsData.getByTestId('deployment-open-picker-item').getByText('Music Player', {exact: false});
    await deployment.scrollIntoViewIfNeeded();
    const inside = await deployment.evaluate(item => {
      const row = item.closest('button').getBoundingClientRect();
      const panel = item.closest('.workspace-tools-panel').getBoundingClientRect();
      return row.left >= panel.left && row.right <= panel.right;
    });
    assert.equal(inside, true, 'the deployment picker fits with no browser profiles');
    await openDeployment.click();
    await toolsData.locator(':scope > summary').click();
    const support = await openToolGroup(page, 'support');
    await support.getByTestId('btn-channel-health').click();
    await page.getByTestId('channel-health-dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('channel-health-dialog').waitFor({state: 'hidden'});
    await toolsSummary(page).click();

    const opener = page.getByTestId('appearance-settings');
    await opener.focus();
    await page.keyboard.press('Enter');
    const settings = page.getByRole('dialog', {name: '앱 설정'});
    await settings.waitFor();
    assert.equal(await settings.getByTestId('app-settings-tab-general').getAttribute('aria-selected'), 'true');
    await settings.getByTestId('app-settings-tab-data').click();
    const data = settings.getByTestId('app-data-connection');
    await data.getByTestId('device-sync-advanced').locator('summary').click();
    await data.getByTestId('device-sync-advanced-board').click();
    await settings.waitFor({state: 'hidden'});
    const setup = page.getByRole('dialog', {name: '초기 설정'});
    await setup.waitFor();
    assert.equal(await setup.count(), 1);
    await setup.getByRole('button', {name: '건너뛰기', exact: true}).filter({visible: true}).first().click();
    await setup.waitFor({state: 'hidden'});
    assert.equal(await search.inputValue(), 'song-app');
    assert.equal(await page.getByTestId('sidebar-project-row').count(), 1);
    assert.deepEqual(errors, []);
    await context.close();
  }
  pass('the real shell joins tools, app settings and data setup without losing project search');
}

async function projectAccountNavigation() {
  for (const [width, height] of [[1000, 820], [390, 844]]) {
    const [original, target]=PORTS;
    const stale={id:'stale-account-project', name:'Stale fixture folder', folderPath:'/fixture/stale'};
    const remote={id:'other-platform-account-project', name:'Other platform', folderPath:'C:/fixture/other'};
    const noFolder={id:'folderless-account-project', name:'Folderless project'};
    const worktree={id:'worktree-account-project', name:'Worktree', folderPath:'/fixture/linked', worktreeParentId:target.id, worktreePath:'/fixture/linked'};
    const {page,context,errors}=await openApp({width,height,hasTouch:width<500,ports:[original,target,stale,remote,noFolder,worktree]});
    let reads=0,releaseRead;
    await page.route('**/api/agent-runtime/targets',async route=>{
      assert.equal(route.request().method(),'GET');
      assert.equal(new URL(route.request().url()).search,'');
      reads++;
      if(releaseRead)await releaseRead.promise;
      await route.fulfill({json:{protocolVersion:AGENT_RUNTIME_PROTOCOL_VERSION,complete:true,targets:[original,target].map(project=>({
        targetId:project.id,projectTargetId:project.id,label:project.name,scope:'main',branch:null,locked:false,worktreeCapable:true,
      }))}}).catch(()=>{});
    });
    const accountChanges=[];
    await page.route('**/api/agent-runtime/terminals/accounts',route=>{
      const request=route.request().postDataJSON();
      if(request.operation!=='defaults'){
        if(request.operation==='sets')return route.fulfill({json:{sets:[]}});
        accountChanges.push(request);
        return route.fulfill({status:400,json:{error:'No mutation in this fixture'}});
      }
      return route.fulfill({json:{accounts:[{id:'host-default',agent:request.agent,label:'현재 CLI 계정',authState:'unknown',checkedAt:null,loginState:'idle'}],
        setup:{},defaults:{mac:null,projects:{}}}});
    });
    const search=page.getByTestId('project-search-input');
    const modal=page.getByRole('dialog',{name:'앱 설정'});
    const picker=modal.getByTestId('app-settings-project-ai-picker');
    const launch=modal.getByTestId('app-settings-open-project-ai-accounts');
    const fold=page.getByTestId('project-ai-accounts');
    const toggle=fold.getByTestId('project-ai-accounts-toggle');
    const openAccounts=async()=>{
      await page.getByTestId('appearance-settings').click();
      await modal.getByTestId('app-settings-tab-accounts').click();
      await picker.waitFor();
    };
    const choose=async id=>{
      await picker.selectOption(id);
      await launch.focus();
      await page.keyboard.press('Enter');
    };
    await search.fill(original.name);
    await openAccounts();
    assert.deepEqual(await picker.locator('option').evaluateAll(options=>options.map(option=>option.value)),['',original.id,target.id,stale.id]);
    assert.equal(reads,0,'Viewing Accounts does not resolve any project');
    await choose(stale.id);
    await modal.getByText('이 기기의 프로젝트 폴더를 확인한 뒤 다시 시도하세요.').waitFor();
    assert.equal(await search.inputValue(),original.name,'A missing folder leaves the project search alone');
    await choose(target.id);
    await modal.waitFor({state:'hidden'});
    await page.locator('.workspace-project-detail').getByRole('heading',{name:target.name,exact:true}).waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='project-ai-accounts-toggle');
    await fold.getByTestId('project-ai-effective-codex').waitFor();
    assert.equal(await fold.evaluate(details=>details.open),true);
    assert.equal(await search.inputValue(),'');
    await toggle.click();
    assert.equal(await fold.evaluate(details=>details.open),false);
    await openAccounts();
    await choose(target.id);
    await modal.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='project-ai-accounts-toggle');
    assert.equal(await fold.evaluate(details=>details.open),true,'Reopening a previously visited project expands the row again');
    assert.equal(reads,3);

    await openAccounts();
    let complete;
    releaseRead={promise:new Promise(resolve=>{complete=resolve;})};
    await Promise.all([page.waitForRequest(request=>request.url().endsWith('/api/agent-runtime/targets')),choose(original.id)]);
    assert.equal(await launch.isDisabled(),true);
    await page.keyboard.press('Escape');
    await modal.waitFor({state:'hidden'});
    complete();
    await page.waitForFunction(()=>!document.querySelector('dialog:modal'));
    await page.locator('.workspace-project-detail').getByRole('heading',{name:target.name,exact:true}).waitFor();
    assert.equal(await page.locator('.workspace-project-detail').getByRole('heading',{name:original.name,exact:true}).count(),0);
    assert.equal(reads,4);
    assert.deepEqual(accountChanges,[],'Navigation never changes AI account choices');
    assert.deepEqual(errors,[]);
    await context.close();
  }
  pass('wide and narrow Accounts settings verify, open and focus the exact project’s AI accounts');
}

async function desktopSidebarRows() {
  const running = PORTS[0];
  const long = {...PORTS[4], name:'A long project name that wraps across the project column'};
  const ports = PORTS.map(project => project.id === long.id ? long : project);
  for (const [width, height] of [[1024, 768], [1280, 800]]) {
    const {page, context, errors} = await openApp({width, height, ports, preset:{'agentstoz-default-browser':'chrome'}});
    const opened = [];
    const stopped = [];
    const saved = [];
    for (const [path, receipts] of [['open-browser', opened], ['stop-command', stopped], ['ports/merge', saved]]) {
      await page.route(`**/api/${path}`, async route => {
        receipts.push(route.request().postDataJSON());
        await route.fulfill({json:{success:true}});
      });
    }

    const row = project => page.locator(`[data-testid="sidebar-project-row"][data-project-id="${project.id}"]`);
    const name = project => row(project).getByRole('button', {name:project.name, exact:true});
    const filters = page.getByTestId('sidebar-filters-toggle');
    const search = page.getByTestId('project-search-input');
    const list = page.getByTestId('sidebar-project-list');
    const pinned = list.locator('[data-pinned-draggable="1"]');
    const pinnedIds = () => pinned.evaluateAll(rows => rows.map(el => el.dataset.projectId));
    const runningRow = row(running);

    const metrics = async () => {
      const base = await listMetrics(page);
      const horizontalOverflow = await list.evaluate(el => el.scrollWidth - el.clientWidth);
      return {...base, horizontalOverflow};
    };
    const collapsed = await metrics();
    await filters.click();
    await page.getByTestId('sidebar-workspace-roots-toggle').click();
    const expanded = await metrics();
    assert.ok(expanded.listHeight >= expanded.rowHeight * 2 && expanded.rootsToggleVisible,
      `expanded filters and roots leave at least two project rows at ${width}px: ${JSON.stringify(expanded)}`);
    assert.ok(collapsed.horizontalOverflow <= 1 && expanded.horizontalOverflow <= 1, 'the project list owns no horizontal scroll');
    await page.getByTestId('sidebar-workspace-roots-toggle').click();
    await filters.click();

    await name(running).press('Enter');
    assert.equal(await name(running).getAttribute('aria-current'), 'true');
    await page.getByRole('heading', {name:running.name, exact:true}).waitFor();
    await runningRow.getByTestId('sidebar-current-worktree-count').waitFor();
    assert.equal((await runningRow.getByTestId('sidebar-current-worktree-count').innerText()).trim(), '2');
    const geometry = await row(long).evaluate(el => {
      const label = el.querySelector('.workspace-project-row-name');
      const pin = el.querySelector('[data-testid="sidebar-pin-project"]');
      const labelBounds = label.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(label);
      return {nameRight: labelBounds.right, pinLeft: pin.getBoundingClientRect().left, lines: range.getClientRects().length};
    });
    assert.ok(geometry.nameRight <= geometry.pinLeft && geometry.lines >= 2,
      `long project names wrap in their own column at ${width}px: ${JSON.stringify(geometry)}`);
    await page.screenshot({path:join(dist, `project-sidebar-${width}.png`), animations:'disabled'});

    assert.deepEqual(await pinnedIds(), [running.id, long.id]);
    await name(running).press('Alt+ArrowDown');
    assert.deepEqual(await pinnedIds(), [long.id, running.id], 'keyboard reorder follows the visible pinned order');
    assert.equal(await name(running).getAttribute('aria-current'), 'true', 'reordering keeps the active project');
    const starting = await name(running).boundingBox();
    const target = await name(long).boundingBox();
    await page.mouse.move(starting.x + 8, starting.y + 8);
    await page.mouse.down();
    await page.mouse.move(target.x + 8, target.y + 8, {steps:8});
    await page.mouse.up();
    assert.deepEqual(await pinnedIds(), [running.id, long.id], 'the same pinned rows can still be dragged');
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), PINNED_ORDER_STORAGE_KEY), [running.id, long.id]);

    await search.fill('wraps across');
    assert.equal(await list.getByTestId('sidebar-project-row').count(), 1);
    await name(long).press('Enter');
    assert.equal(await name(long).getAttribute('aria-current'), 'true');
    await page.getByRole('heading', {name:long.name, exact:true}).waitFor();
    const pin = row(long).getByTestId('sidebar-pin-project');
    await pin.press('Space');
    await page.waitForFunction(id => document.querySelector(`[data-testid="sidebar-pin-project"][data-project-id="${id}"]`)?.getAttribute('aria-pressed') === 'false', long.id);
    assert.equal(saved.at(-1).ports.find(project => project.id === long.id).favorite, false);
    await pin.press('Space');
    await page.waitForFunction(id => document.querySelector(`[data-testid="sidebar-pin-project"][data-project-id="${id}"]`)?.getAttribute('aria-pressed') === 'true', long.id);
    assert.equal(saved.at(-1).ports.find(project => project.id === long.id).favorite, true);
    await search.clear();

    const preview = runningRow.getByTestId('sidebar-open-localhost');
    const run = runningRow.getByTestId('sidebar-run-stop');
    for (const control of [name(long), preview, run]) await control.click({trial:true});
    await preview.click();
    assert.deepEqual(opened, [{url:'http://localhost:9000/', browser:'chrome', profileId:null}]);
    assert.equal(await name(long).getAttribute('aria-current'), 'true', 'preview leaves the active project selected');
    await run.click();
    assert.deepEqual(stopped, [{portId:running.id, port:running.port}]);
    assert.equal(await name(long).getAttribute('aria-current'), 'true', 'quick stop leaves the active project selected');
    assert.deepEqual(errors, []);
    console.log(`PROJECT_SIDEBAR_${width}=${JSON.stringify({collapsed, expanded, geometry})}`);
    await context.close();
  }
  pass('desktop project names, search, pinning, reordering, worktree count and quick actions at both widths');
}

async function projectDetailPriority() {
  for (const [width, height] of [[1024, 768], [1280, 800]]) {
    const {page, context, errors} = await openApp({width, height});
    const openedFolders = [];
    const codexStatusChecks = [];
    const codexOpens = [];
    await page.route('**/api/code-app-launch-options', async route => {
      codexStatusChecks.push(route.request().postDataJSON());
      await route.fulfill({json:{success:true, recentState:'found', appAvailable:true}});
    });
    await page.route('**/api/open-code-app', async route => {
      codexOpens.push(route.request().postDataJSON());
      await route.fulfill({json:{success:true, mode:'reopened', projectConfirmed:true, deliveryRequested:true, selectionVerified:false}});
    });
    await page.route('**/api/open-folder', async route => {
      openedFolders.push(route.request().postDataJSON().folderPath);
      await route.fulfill({json: {success: true}});
    });

    const row = name => page.getByTestId('sidebar-project-row').filter({hasText: name}).first();
    const details = page.locator('.workspace-project-detail');
    const manage = page.getByTestId('detail-project-manage');
    const toggle = page.getByTestId('detail-project-manage-toggle');
    const selected = PORTS[0];
    await row(selected.name).getByRole('button', {name:selected.name, exact:true}).press('Enter');
    await details.getByRole('heading', {name: selected.name, exact: true}).waitFor();
    assert.equal(await row(selected.name).getAttribute('data-selected'), 'true');
    const dock = page.getByTestId('voice-dock');
    const codex = page.locator('[data-testid="detail-project-launch-codex"][data-codex-intent="continue"]');
    const refresh = details.getByTestId('detail-project-launch').getByRole('button', {name:'Codex 앱 연결 상태 새로고침'});
    await dock.waitFor({state:'visible'});
    await codex.waitFor({state:'visible'});

    const firstScreen = await details.evaluate(element => {
      const pane = element.getBoundingClientRect();
      const measure = selector => {
        const node = element.querySelector(selector);
        const bounds = node.getBoundingClientRect();
        const hit = [.2, .5, .8].every(ratio => node.contains(document.elementFromPoint(
          bounds.x + bounds.width * ratio, bounds.y + bounds.height / 2,
        )));
        return {top: Math.round(bounds.top), bottom: Math.round(bounds.bottom), hit};
      };
      return {
        scrollTop: element.scrollTop,
        overflow: element.scrollWidth - element.clientWidth,
        paneTop: Math.round(pane.top),
        visibleBottom: Math.floor(Math.min(pane.bottom, window.innerHeight)),
        previewHeight: Math.round(element.querySelector('[data-testid="local-preview-panel"]').getBoundingClientRect().height),
        dockTop: Math.round(document.querySelector('[data-testid="voice-dock"]').getBoundingClientRect().top),
        blocks: {
          run: measure('[data-testid="project-run-stop"]'),
          folder: measure('[data-testid="meta-open-folder"]'),
          preview: measure('[data-testid="detail-browser-localhost"]'),
          workroom: measure('[data-testid="detail-project-launch-workroom"]'),
          codex: measure('[data-testid="detail-project-launch-codex"]'),
          refresh: measure('[data-testid="detail-project-launch"] [aria-label="Codex 앱 연결 상태 새로고침"]'),
          worktrees: measure('[data-help-key="card-worktree"]'),
        },
      };
    });
    assert.equal(firstScreen.scrollTop, 0, 'selection starts at the top of the project');
    assert.ok(firstScreen.overflow <= 1, `no project detail horizontal scroll at ${width}px: ${JSON.stringify(firstScreen)}`);
    for (const [name, bounds] of Object.entries(firstScreen.blocks)) {
      assert.ok(bounds.top >= firstScreen.paneTop && bounds.bottom <= firstScreen.visibleBottom && bounds.hit,
        `${name} must be visible and unobscured before scrolling at ${width}x${height}: ${JSON.stringify(firstScreen)}`);
    }
    assert.equal(await page.getByTestId('detail-delete-project').isVisible(), false, 'delete starts in Manage project');
    await page.screenshot({path: join(dist, `project-detail-${width}.png`), animations:'disabled'});
    console.log(`PROJECT_DETAIL_${width}=${JSON.stringify(firstScreen)}`);

    await details.getByTestId('detail-project-launch-workroom').click({trial:true});
    await codex.click();
    assert.deepEqual(codexOpens, [{agent:'codex', folderPath:selected.folderPath, mode:'prepare', bypass:false}]);
    await details.getByRole('status').filter({hasText:'기존(가장 최근) Codex 대화'}).waitFor();
    const expectedStatusRequest = {agent:'codex', folderPath:selected.folderPath};
    const callsBeforeRefresh = codexStatusChecks.length;
    const [refreshResponse] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/code-app-launch-options'),
      refresh.click(),
    ]);
    assert.equal(refreshResponse.status(), 200);
    assert.equal(codexStatusChecks.length, callsBeforeRefresh + 1);
    assert.deepEqual(codexStatusChecks.at(-1), expectedStatusRequest);
    assert.equal(codexOpens.length, 1, 'refresh reads the project connection without opening a conversation');

    await page.getByTestId('meta-open-folder').click();
    assert.deepEqual(openedFolders, [selected.folderPath]);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('detail-delete-project').waitFor({state:'visible'});
    await page.keyboard.press('Tab');
    assert.equal(await page.getByTestId('detail-edit-project').evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    assert.equal(await manage.evaluate(el => el.open), false);
    assert.equal(await toggle.evaluate(el => document.activeElement === el), true);
    await toggle.click();
    await page.getByTestId('detail-delete-project').click();
    const confirmation = page.getByRole('dialog', {name:'프로젝트 목록에서 지우기'});
    await confirmation.waitFor();
    assert.ok((await confirmation.innerText()).includes(selected.name), 'delete targets the selected project');
    assert.equal(await manage.evaluate(el => el.open), false, 'a selected management action closes its disclosure');
    await page.keyboard.press('Escape');
    await confirmation.waitFor({state:'hidden'});

    const next = PORTS[1];
    await row(next.name).getByRole('button', {name:next.name, exact:true}).click();
    await details.getByRole('heading', {name: next.name, exact:true}).waitFor();
    assert.equal(await row(next.name).getAttribute('data-selected'), 'true');
    assert.equal(await manage.evaluate(el => el.open), false, 'project-specific actions close when changing projects');
    await page.getByTestId('meta-open-folder').click();
    assert.deepEqual(openedFolders, [selected.folderPath, next.folderPath]);
    assert.deepEqual(errors, []);
    await context.close();
  }
  pass('desktop project actions are visible and usable at 1024×768 and 1280×800, with keyboard-safe management');

  const {page, context} = await openApp({width:390, height:844, hasTouch:true});
  await page.getByRole('button', {name:PORTS[0].name, exact:true}).click();
  const preview = page.getByTestId('local-preview-panel');
  await preview.waitFor();
  assert.equal(await preview.evaluate(el => {
    const copy = el.querySelector('.workspace-project-preview-copy').getBoundingClientRect();
    const actions = el.querySelector('.workspace-project-preview-actions').getBoundingClientRect();
    return copy.bottom <= actions.top && el.scrollWidth <= el.clientWidth + 1;
  }), true, 'the preview actions wrap below their description on a narrow touch screen');
  await page.getByRole('button', {name:'← 목록', exact:true}).click();
  await page.getByRole('button', {name:'vault', exact:true}).click();
  await page.getByTestId('local-preview-no-port').waitFor();
  assert.equal(await page.getByTestId('local-preview-auto-port').isVisible(), true);
  assert.equal(await page.getByTestId('local-preview-edit-port').isVisible(), true);
  await context.close();
  pass('mobile local preview wraps and folder-only projects keep both port setup choices');
}

async function linkedMemoryImport() {
  const linkedProjectName = 'Fixture browser project';
  const slug = 'linked-browser-project';
  const origin = `https://github.com/fixture/${slug}`;
  for (const [width, height, theme] of [[1024, 768, 'gray'], [1280, 800, 'dark']]) {
    const fixture = await commonMemoryUiFixture();
    let context;
    try {
      const revisions = fixture.cloud.tables.portmgr_project_memory_revisions;
      Object.assign(revisions.find(revision => revision.memory_id === A), {github_url: null});
      const source = revisions.find(revision => revision.memory_id === B);
      Object.assign(source, {project_name: linkedProjectName, github_url: origin});
      for (let i = 0; i < 100; i++) {
        fixture.cloud.source(`18000000-0000-4000-8000-${String(i).padStart(12, '0')}`, '다른 백업 장기기억');
      }
      const app = await openApp({width, height, preset: {'agentstoz-appearance-theme': theme},
        savedSessions: Array.from({length: 3}, (_, i) => ({sessionId: `save-${i}`, projectName: `Fixture saved project ${i}`,
          lastCheckpointAt: new Date(Date.now() - (i + 1) * 60000).toISOString(), lastCheckpointThreshold: 75})),
      });
      const {page, errors} = app;
      context = app.context;
      const clonePath = join(fixture.root, slug);
      const stats = async () => (await fetch(fixture.url + '/fixture/stats')).json();
      const requests = [];
      const firstCursor = '18000000-0000-4000-8000-000000000048';
      const secondCursor = '18000000-0000-4000-8000-000000000098';
      let failNextCatalog = width === 1024;
      let wrongScopeResponse = width === 1280;
      const mismatchedMemoryId = '19000000-0000-4000-8000-123456789012';
      let holdFirstPage = width === 1280;
      let releaseHeldPage;
      const heldPageReleased = new Promise(resolve => { releaseHeldPage = resolve; });
      await page.route('**/api/common-memory/*', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const call = {operation: path.split('/').at(-1), body: request.postDataJSON()};
        requests.push(call);
        if (call.operation === 'catalog' && call.body.after === firstCursor) {
          if (holdFirstPage) {
            holdFirstPage = false;
            await heldPageReleased;
            return route.fulfill({response: await route.fetch({url: fixture.url + path})});
          }
          if (failNextCatalog) {
            failNextCatalog = false;
            return route.fulfill({status: 503, json: {success: false, error: '시험 연결이 잠시 끊겼습니다.'}});
          }
          if (wrongScopeResponse) {
            wrongScopeResponse = false;
            return route.fulfill({json: {success: true, scopeId: 'changed-fixture-account', nextAfter: null,
              sources: [{memoryId: mismatchedMemoryId, name: slug, githubUrl: origin}]}});
          }
        }
        await route.fulfill({response: await route.fetch({url: fixture.url + path})});
      });
      await page.route('**/api/ports', async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const {registered} = await stats();
        await route.fulfill({json: registered.includes(B)
          ? [...PORTS, {id: 'imported-project-fixture', name: linkedProjectName, folderPath: clonePath, githubUrl: origin}]
          : PORTS});
      });
      const notices = page.getByTestId('dock-notice');
      await notices.first().waitFor();
      assert.equal(await notices.count(), 3);
      await page.getByTestId('header-new-project').click();
      const dialog = page.getByTestId('new-project-dialog');
      const choices = dialog.getByRole('group', {name: '프로젝트 추가 방식'});
      const importMode = choices.getByRole('button', {name: '장기기억에서 가져오기', exact: true});
      assert.deepEqual(await choices.getByRole('button').allTextContents(), ['새 폴더 만들기', '기존 폴더 등록', '장기기억에서 가져오기']);
      assert.equal(await importMode.getAttribute('aria-pressed'), 'false');
      await importMode.press('Enter');
      assert.equal(await importMode.getAttribute('aria-pressed'), 'true');
      const panel = dialog.getByTestId('common-memory-projects');
      const memory = panel.getByRole('group', {name: '프로젝트를 가져올 장기기억', exact: true});
      const pick = id => memory.locator(`input[type="checkbox"][value="${id}"]`);
      const root = panel.getByRole('combobox', {name: '공통기억 프로젝트 작업 루트'});
      const search = panel.getByRole('searchbox', {name: '장기기억 검색'});
      const preview = panel.getByRole('button', {name: '등록 상태·추가 계획 확인'});
      const clone = panel.getByRole('button', {name: /추가 · Clone·기억 복원/});
      await memory.waitFor();
      assert.equal(await root.inputValue(), 'root_fixture');
      assert.equal(await preview.isDisabled(), true);
      assert.deepEqual(await memory.getByRole('group').evaluateAll(groups => groups.map(group => group.getAttribute('aria-label'))),
        ['GitHub 저장소가 연결된 장기기억', 'GitHub 저장소가 연결되지 않은 장기기억']);
      await pick(A).check();
      await panel.getByText(/장기기억에 GitHub 주소를 연결한 뒤/).waitFor();
      await preview.click();
      await panel.getByText('원본 장기기억에 GitHub 주소가 필요합니다.', {exact: true}).waitFor();
      assert.equal(await clone.count(), 0);
      assert.equal(await panel.getByText(/프로젝트 가져오기를 완료/).count(), 0);
      const isFirstPagedRequest = request => new URL(request.url()).pathname === '/api/common-memory/catalog'
        && request.postDataJSON()?.after === firstCursor;
      const firstPagedRequest = width === 1280 ? page.waitForRequest(isFirstPagedRequest) : null;
      await search.fill(slug.toUpperCase());
      if (width === 1024) {
        await panel.getByRole('alert').getByText('시험 연결이 잠시 끊겼습니다.', {exact: true}).waitFor();
        await panel.getByRole('button', {name: '검색 다시 시도', exact: true}).click();
      } else {
        await firstPagedRequest;
        await search.fill('');
        const firstPagedResponse = page.waitForResponse(response => isFirstPagedRequest(response.request()));
        releaseHeldPage();
        await firstPagedResponse;
        await page.waitForTimeout(350);
        assert.deepEqual(requests.filter(call => call.operation === 'catalog').map(call => call.body.after), [null, firstCursor],
          'clearing the query stops additional page requests');
        assert.equal(await pick('18000000-0000-4000-8000-000000000050').count(), 0,
          'an in-flight search response is ignored after clearing');
        await search.fill(slug);
        await panel.getByRole('alert').getByText('클라우드 연결이 바뀌었습니다. 프로젝트 가져오기를 다시 여세요.', {exact: true}).waitFor();
        assert.equal(await pick(mismatchedMemoryId).count(), 0, 'a different account page is never displayed');
        await panel.getByRole('button', {name: '검색 다시 시도', exact: true}).click();
      }
      await pick(B).waitFor({state: 'attached'});
      assert.equal(await pick(A).isChecked(), true, 'search preserves the selected memory identity');
      const catalogRequests = () => requests.filter(call => call.operation === 'catalog').map(call => call.body.after);
      const expectedRequests = width === 1024 ? [null, firstCursor, firstCursor, secondCursor] : [null, firstCursor, firstCursor, firstCursor, secondCursor];
      assert.deepEqual(catalogRequests(), expectedRequests);
      await search.fill('a different project with no match');
      await panel.getByText('검색 조건에 맞는 장기기억이 없습니다.', {exact: true}).waitFor();
      await search.fill(slug);
      await pick(B).waitFor({state: 'attached'});
      assert.deepEqual(catalogRequests(), expectedRequests, 'changing the search only filters loaded pages');
      // Several memories can be checked at once; each gets its own one-project plan.
      await pick(B).check();
      assert.equal(await panel.getByText('원본 장기기억에 GitHub 주소가 필요합니다.', {exact: true}).count(), 0);
      await importMode.click();
      assert.deepEqual([await pick(A).isChecked(), await pick(B).isChecked()], [true, true], 'reselecting the current mode preserves the checked memories');
      assert.match(await panel.getByTestId('memory-selection-count').innerText(), /2개 선택/);
      await preview.click();
      await panel.getByText('등록됨 0 · 추가 가능 1 · 확인 필요 1', {exact: true}).waitFor();
      if (width === 1024) {
        assert.equal(await dialog.evaluate(el => {
          const {left, right, top, bottom} = el.getBoundingClientRect();
          const overlappingNotices = [...document.querySelectorAll('[data-testid="dock-notice"]')].map(notice => {
            const rect = notice.getBoundingClientRect();
            return [Math.max(left, rect.left), Math.min(right, rect.right), Math.max(top, rect.top), Math.min(bottom, rect.bottom)];
          }).filter(([x1, x2, y1, y2]) => x1 < x2 && y1 < y2);
          return overlappingNotices.length > 0 && overlappingNotices.every(([x1, x2, y1, y2]) =>
            el.contains(document.elementFromPoint((x1 + x2) / 2, (y1 + y2) / 2)));
        }), true, 'the dialog receives pointer hits where still-present save notices would cover it');
      }
      if (process.env.ATZ_IMPORT_SHOTS) {
        await page.screenshot({path: join(process.env.ATZ_IMPORT_SHOTS, `project-linked-import-${width}-${theme}.png`), animations: 'disabled'});
      }
      await clone.click();
      await panel.getByText('추가 가능한 프로젝트를 가져왔습니다. 확인이 필요한 항목을 살펴보세요.', {exact: true}).waitFor();
      assert.equal(await panel.getByText('Clone·기존 장기기억 복원·프로젝트 등록 완료', {exact: true}).count(), 1);
      const [add] = requests.filter(call => call.operation === 'projects-add');
      assert.deepEqual(requests.filter(call => call.operation === 'memory-project-plan').map(call => call.body),
        [A, A, B].map(memoryId => ({memoryId, workspaceRootId: 'root_fixture', scopeId: fixture.cloud.commonMemoryScope})));
      assert.equal(add.body.memoryId, B);
      assert.equal(add.body.plan.groupId, B);
      assert.equal(add.body.plan.source, 'long-term-memory');
      assert.equal(add.body.plan.members[0].revisionId, source.id);
      assert.equal(add.body.plan.workspaceRootId, 'root_fixture');
      assert.equal(add.body.plan.scopeId, fixture.cloud.commonMemoryScope);
      assert.match(add.body.requestId, /^[0-9a-f-]{36}$/);
      const gitOrigin = Bun.spawnSync(['git', 'remote', 'get-url', 'origin'], {cwd: clonePath});
      assert.equal(gitOrigin.exitCode, 0);
      assert.equal(gitOrigin.stdout.toString().trim(), origin);
      assert.equal(readFileSync(join(clonePath, 'README.md'), 'utf8'), 'owned fixture repository\n');
      assert.equal(JSON.parse(readFileSync(join(clonePath, '.agent-memory/config.json'), 'utf8')).memoryId, B);
      assert.equal(readFileSync(join(clonePath, '.agent-memory/CORE.md'), 'utf8'), source.content);
      // A does not match the search, so it stays listed only while checked.
      await pick(A).click();
      await pick(A).waitFor({state: 'detached'});
      await preview.click();
      await panel.getByText('선택한 프로젝트가 이 기기에 이미 등록되어 있습니다.', {exact: true}).waitFor();
      assert.equal(await clone.count(), 0);
      assert.equal(await panel.getByText('프로젝트 가져오기를 완료했습니다.', {exact: true}).count(), 0);
      const {clones, registered} = await stats();
      assert.equal(clones, 1);
      assert.deepEqual(registered, [B]);
      assert.equal(requests.filter(call => call.operation === 'projects-add').length, 1);
      await page.keyboard.press('Escape');
      assert.equal(await dialog.count(), 0);
      assert.equal(await notices.count(), 3, 'opening the dialog does not dismiss save notices');
      await page.getByTestId('sidebar-project-row').filter({hasText: linkedProjectName}).waitFor();
      assert.deepEqual(errors, []);
      pass(`linked-memory project import restores the selected Git origin, memory and registered project at ${width}×${height}`);
    } finally {
      try { await context?.close(); } finally { fixture.stop(); }
    }
  }
}

// 11. The worktree panel never hides behind a busy workspace lease (2026-12-06).
async function worktreePanelLeaseStates() {
  const rows = [
    {path: '/fixture/product/AgentsToZ_byCS', branch: 'main', is_main: true, head: 'a'.repeat(40), locked: false},
    {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-a', branch: 'feature-a', is_main: false, head: 'b'.repeat(40), locked: false},
    {path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-b', branch: 'feature-b', is_main: false, head: 'c'.repeat(40), locked: false},
  ];
  const busyNote = '이 프로젝트에서 앱이 「장기기억 저장」 중입니다(12초째). 그 작업이 끝나면 풀립니다. 완료 후 다시 시도해 주세요.';
  const recovery = '종료된 프로세스의 작업공간 잠금이 남아 있습니다. 관련 AI·Git 작업이 모두 끝났는지 확인한 뒤 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 잠금을 복구하세요. 앱 재시작만으로는 해제되지 않습니다.';
  let mode = 'busy';
  const listRequests = [];
  let releaseAdd;
  const addHeld = new Promise(resolve => { releaseAdd = resolve; });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    mode = 'busy';
    listRequests.length = 0;
    const {page, context, errors} = await openApp({width, height, hasTouch: width < 500, api: async (pathname, request) => {
      const body = JSON.parse(request.postData() || '{}');
      if (pathname === '/api/list-git-worktrees') {
        listRequests.push(body);
        if (mode === 'fail') return {status: 500, json: {success: false, code: 'GIT_WORKTREE_LIST_TIMEOUT', error: 'Git 워크트리 목록 확인 시간이 초과되었습니다. 기존 목록을 유지합니다.'}};
        if (!body.fetchRemote) return {json: {success: true, worktrees: rows}};
        if (mode === 'recovery') return {json: {success: true, worktrees: rows.map(row => ({...row, remoteRefreshError: recovery, remoteRefreshErrorCode: 'WORKSPACE_LEASE_RECOVERY_REQUIRED'}))}};
        return {json: {success: true, worktrees: rows.map(row => ({...row, remoteRefreshState: 'skipped', remoteRefreshNote: busyNote}))}};
      }
      if (pathname === '/api/git-init' && body.checkOnly) return {json: {alreadyGit: true, hasCommit: true}};
      if (pathname === '/api/repository-workflow/worktree-source') return {json: {ready: true}};
      if (pathname === '/api/git-worktree-add') {
        await addHeld;
        return {json: {success: true, path: '/fixture/product/AgentsToZ_byCS/worktrees/feature-c', branch: 'feature-c'}};
      }
      return undefined;
    }});
    await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
    const main = page.locator('[data-worktree-kind="main"]').first();
    await main.waitFor({state: 'visible', timeout: 6000}).catch(async () => { await page.locator('[data-help-key="card-worktree"]').first().click(); await main.waitFor({state: 'visible', timeout: 6000}); });
    const branchCards = page.locator('[data-worktree-kind="branch"]');

    // a. A busy lease skips the fetch: a dim note, and the list stays.
    if (!listRequests.some(r => r.fetchRemote)) await page.getByTestId('worktree-remote-refresh').first().click();
    const skipped = page.getByTestId('worktree-remote-skipped').first();
    await skipped.waitFor({state: 'visible', timeout: 6000});
    assert.equal((await skipped.innerText()).trim(), `원격 새로고침을 건너뛰었습니다 — ${busyNote}`);
    assert.equal(await branchCards.count(), 2);
    assert.equal(await page.getByTestId('worktree-load-error').count(), 0);

    // b. A failed list read keeps the last list under a banner with 「다시 시도」 (a local read).
    mode = 'fail';
    await page.getByTestId('worktree-remote-refresh').first().click();
    const banner = page.getByTestId('worktree-load-error-banner').first();
    await banner.waitFor({state: 'visible', timeout: 6000});
    assert.match(await banner.innerText(), /지난 목록을 보여줍니다/);
    assert.equal(await branchCards.count(), 2, 'rows stay under the error banner');
    assert.equal(await page.getByTestId('worktree-load-error').count(), 0, 'the list is not replaced');
    mode = 'busy';
    const before = listRequests.length;
    await page.getByTestId('worktree-load-retry').first().click();
    await banner.waitFor({state: 'detached', timeout: 6000});
    assert.equal(listRequests[before]?.fetchRemote, false, 'retry is a local read');
    assert.equal(await branchCards.count(), 2);

    // c. A lock left by a dead process is not "busy": it is shown as the recovery it needs.
    mode = 'recovery';
    await page.getByTestId('worktree-remote-refresh').first().click();
    const leaseError = page.getByTestId('worktree-remote-lease-error').first();
    await leaseError.waitFor({state: 'visible', timeout: 6000});
    assert.equal(await leaseError.getAttribute('role'), 'alert');
    assert.match(await leaseError.innerText(), /잠금 복구/);
    assert.equal(await page.getByTestId('worktree-remote-skipped').count(), 0);
    assert.equal(await branchCards.count(), 2);
    const box = await leaseError.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `recovery banner fits ${width}px`);
    await page.screenshot({path: join(dist, `ui-worktree-lease-${width}.png`)});

    // d. 「+ 추가」 shows that the click landed while the server waits.
    if (width === 1440) {
      await page.getByPlaceholder('브랜치명').first().fill('feature-c');
      const add = page.getByTestId('worktree-add').first();
      await add.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="worktree-add"]')?.textContent === '기다리는 중…', null, {timeout: 6000});
      assert.equal(await add.isDisabled(), true);
      releaseAdd();
      await page.waitForFunction(() => document.querySelector('[data-testid="worktree-add"]')?.textContent === '+ 추가', null, {timeout: 6000});
      assert.equal(await add.isDisabled(), false);
    }
    assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
    await context.close();
  }
  pass('worktree panel keeps its list through a busy lease, a failed read and a recovery-needed lock; 「+ 추가」 shows its wait');
}

async function shortcutSheet() {
  const sheet = page => page.getByTestId('keyboard-shortcuts-sheet');
  {
    const {page, context, errors} = await openApp();
    const search = page.getByTestId('project-search-input');
    await search.click();
    await page.keyboard.press('?');
    assert.equal(await search.inputValue(), '?', '「?」 typed in the search field stays text');
    assert.equal(await sheet(page).count(), 0, 'the sheet does not open over a field');
    await search.fill('');
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press('?');
    await sheet(page).waitFor({timeout: 4000});
    const dialog = page.getByRole('dialog', {name: '단축키'});
    for (const id of ['main-attention-jump', 'main-search', 'main-zoom-in', 'main-voc', 'main-sheet', 'workroom-new-session', 'workroom-finder', 'workroom-nth-session', 'workroom-launch']) {
      assert.equal(await page.getByTestId(`keyboard-shortcut-${id}`).count(), 1, `row ${id}`);
    }
    assert.equal(await page.getByTestId('keyboard-shortcuts-change-global').count(), 0, 'the web build has no app-wide 「앱 열기」 key');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'keyboard-shortcuts-close', 'focus starts on 닫기');
    const box = await dialog.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 900, `the sheet fits the window: ${JSON.stringify(box)}`);
    await page.screenshot({path: join(dist, 'ui-shortcut-sheet.png')});
    await page.keyboard.press('Escape');
    await sheet(page).waitFor({state: 'detached', timeout: 4000});
    await openTools(page);
    const support = await openToolGroup(page, 'support');
    await support.getByTestId('btn-keyboard-shortcuts').click();
    await sheet(page).waitFor({timeout: 4000});
    await page.getByTestId('keyboard-shortcuts-close').click();
    await sheet(page).waitFor({state: 'detached', timeout: 4000});
    assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
    await context.close();
  }
  {
    const {page, context} = await openApp({width: 390, height: 844, hasTouch: true});
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press('?');
    await sheet(page).waitFor({timeout: 4000});
    const fit = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="keyboard-shortcuts-sheet"] [role="dialog"]').getBoundingClientRect();
      return {left: box.left, right: box.right, width: innerWidth, scroll: document.documentElement.scrollWidth};
    });
    assert.ok(fit.left >= 15 && fit.right <= fit.width - 15 && fit.scroll <= fit.width, `phone width keeps a gutter and no sideways scroll: ${JSON.stringify(fit)}`);
    await page.screenshot({path: join(dist, 'ui-shortcut-sheet-phone.png')});
    await context.close();
  }
  pass('「?」 and 도구 › 단축키 open the shortcut sheet; a field keeps 「?」; Esc and 닫기 close it; it fits a phone');
}

async function quickWorktreeShortcut() {
  const popover = page => page.getByTestId('quick-worktree-popover');
  const {page, context, errors} = await openApp();
  const blur = () => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const expected = () => page.evaluate(() => {
    const shown = el => el.getClientRects().length > 0;
    const selected = document.querySelector('[data-testid="sidebar-project-row"][data-selected="true"] [data-testid="sidebar-quick-worktree"]');
    const button = selected && shown(selected) ? selected : [...document.querySelectorAll('[data-testid="sidebar-quick-worktree"]')].find(shown);
    return {id: button?.dataset.projectId, name: button?.closest('[data-testid="sidebar-project-row"]')?.querySelector('.workspace-project-row-name')?.textContent?.trim()};
  });
  // The button names the key.
  assert.match(await page.getByTestId('sidebar-quick-worktree').first().getAttribute('title'), /\(⌘N\)$/);
  // a. No project chosen yet (or the one chosen at start): ⌘N opens 「+ 워크트리」 next to that row's button.
  await blur();
  const first = await expected();
  assert.ok(first.id, 'a project row with 「+ 워크트리」 is on screen');
  await page.keyboard.press('Meta+KeyN');
  await popover(page).waitFor({timeout: 4000});
  assert.equal(await page.locator(`[data-testid="sidebar-quick-worktree"][data-project-id="${first.id}"]`).getAttribute('aria-expanded'), 'true');
  assert.match(await popover(page).getAttribute('aria-label'), new RegExp(`^${first.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · `));
  // b. Pressing it again keeps it open (it opens; it never toggles shut).
  await page.keyboard.press('Meta+KeyN');
  await page.waitForTimeout(200);
  assert.equal(await popover(page).count(), 1, '⌘N again keeps 「+ 워크트리」 open');
  await page.keyboard.press('Escape');
  await popover(page).waitFor({state: 'detached', timeout: 4000});
  // c. The selected project wins over the first row.
  await page.getByTestId('sidebar-project-row').filter({hasText: 'song-app'}).first().locator('.workspace-project-row-name').click();
  await blur();
  const chosen = await expected();
  assert.equal(chosen.name, 'song-app');
  await page.keyboard.press('Meta+KeyN');
  await popover(page).waitFor({timeout: 4000});
  assert.match(await popover(page).getAttribute('aria-label'), /^song-app · /);
  await page.keyboard.press('Escape');
  await popover(page).waitFor({state: 'detached', timeout: 4000});
  // d. Over another dialog (the shortcut sheet) ⌘N does nothing.
  await blur();
  await page.keyboard.press('?');
  await page.getByTestId('keyboard-shortcuts-sheet').waitFor({timeout: 4000});
  assert.equal(await page.getByTestId('keyboard-shortcut-main-new-worktree').count(), 1, 'the sheet lists ⌘N for the main window');
  await page.keyboard.press('Meta+KeyN');
  await page.waitForTimeout(200);
  assert.equal(await popover(page).count(), 0, '⌘N over another dialog opens nothing');
  await page.screenshot({path: join(dist, 'ui-quick-worktree-shortcut.png')});
  assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
  await context.close();
  pass('⌘N in the main window opens 「+ 워크트리」 for the selected project (else the first row), keeps it open, and does nothing over a dialog');
}

async function bypassTag() {
  // 「승인 없이 실행」 is on by default for the Workroom: the 「+ 워크트리」 popover and the worktree rows' 「앱 내부 AI」 say it.
  const {page, context, errors} = await openApp();
  const toggle = page.getByTestId('bypass-toggle');
  await toggle.waitFor({state: 'attached', timeout: 6000});
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'the fixture starts with the Workroom default: bypass on');
  await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().locator('.workspace-project-row-name').click();
  const rowTag = page.getByTestId('worktree-internal-ai-bypass').filter({visible: true}).first();
  await rowTag.waitFor({timeout: 6000});
  assert.equal(await rowTag.textContent(), '권한 우회');
  await page.getByTestId('sidebar-quick-worktree').filter({visible: true}).first().click();
  const popover = page.getByTestId('quick-worktree-popover');
  await popover.waitFor({timeout: 4000});
  const tag = popover.getByTestId('quick-worktree-bypass');
  assert.equal(await tag.textContent(), '권한 우회');
  // Beside the AI buttons: in the same group, on the primary button's line or the next.
  const near = await tag.evaluate(element => {
    const group = element.closest('.quick-worktree-ais'), primary = group?.querySelector('[data-quick-primary="true"]');
    const a = element.getBoundingClientRect(), b = primary?.getBoundingClientRect();
    return !!group && !!b && a.top < b.bottom + 40 && a.height > 0 && a.height <= b.height;
  });
  assert.ok(near, 'the tag sits beside the AI buttons');
  assert.match(await popover.locator('[data-quick-primary="true"]').getAttribute('title'), / · 승인 없이 실행 \(권한 우회\)$/);
  await page.screenshot({path: join(dist, 'ui-bypass-tag.png')});
  await page.keyboard.press('Escape');
  await popover.waitFor({state: 'detached', timeout: 4000});
  // Off (the 실행 도구 menu holds the switch): no tag anywhere, and the AI buttons say nothing about it.
  await page.locator('details:has([data-testid="bypass-toggle"]) > summary').first().click();
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.getByTestId('worktree-internal-ai-bypass').count(), 0, 'no row tag with bypass off');
  await page.getByTestId('sidebar-quick-worktree').filter({visible: true}).first().click();
  await popover.waitFor({timeout: 4000});
  assert.equal(await popover.getByTestId('quick-worktree-bypass').count(), 0, 'no popover tag with bypass off');
  assert.doesNotMatch(await popover.locator('[data-quick-primary="true"]').getAttribute('title'), /권한 우회/);
  assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
  await context.close();
  pass('「권한 우회」 sits beside the Workroom AI buttons in 「+ 워크트리」 and the worktree rows only while 「승인 없이 실행」 is on');
}

async function worktreeReveal() {
  // A short window, so the panel opens below the fold as it did at 1050px with the real project list.
  const {page, context, errors} = await openApp({width: 1440, height: 640});
  await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().locator('.workspace-project-row-name').click();
  const toggle = page.locator('[data-help-key="card-worktree"]').filter({visible: true}).first();
  await toggle.waitFor({timeout: 6000});
  // A project with linked worktrees may open with its panel shown: close it, back to the top, then open it as a person would.
  if (await toggle.getAttribute('aria-pressed') === 'true') { await toggle.click(); await page.locator('[data-worktree-kind="branch"]').first().waitFor({state: 'detached', timeout: 6000}); }
  await page.evaluate(() => { for (const element of document.querySelectorAll('*')) if (element.scrollTop) element.scrollTop = 0; window.scrollTo(0, 0); });
  const before = await toggle.evaluate(element => element.getBoundingClientRect().bottom);
  assert.ok(before > 300, `the toggle sits low enough that the opened list falls below the fold: ${before}`);
  await toggle.click();
  const row = page.locator('[data-worktree-kind="branch"]').filter({visible: true}).first();
  await row.waitFor({timeout: 6000});
  let box = null;
  for (let tries = 0; tries < 40; tries++) {
    box = await row.evaluate(element => { const rect = element.getBoundingClientRect(); return {top: rect.top, bottom: rect.bottom, height: innerHeight}; });
    if (box.top >= 0 && box.top <= box.height - 120) break;
    await page.waitForTimeout(50);
  }
  // The row card can be taller than the window: its start (branch, badges, the first actions) must be on screen.
  assert.ok(box && box.top >= 0 && box.top <= box.height - 120, `the first linked worktree row starts in view without a scroll: ${JSON.stringify(box)}`);
  await page.screenshot({path: join(dist, 'ui-worktree-reveal.png')});
  assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
  await context.close();
  pass('opening 「워크트리 N」 brings the first linked worktree row into view');
}

async function commandPalette() {
  const palette = page => page.getByTestId('command-palette');
  const ports = [...PORTS, {id: 'bbbbbbbb-aaaa-4aaa-8aaa-00000000000b', name: '음악노트', category: 'music', port: 4500, folderPath: '/fixture/product/music-note'}];
  {
    const {page, context, errors} = await openApp({ports});
    const blur = () => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    // The palette's code is not in the first bundle; it arrives with the first ⌘K.
    const chunks = [];
    page.on('request', request => { if (/\/CommandPalette-[^/]*\.js$/.test(request.url())) chunks.push(request.url()); });
    assert.equal(chunks.length, 0, 'the palette chunk is not loaded before it is used');
    await blur();
    await page.keyboard.press('Meta+K');
    await palette(page).waitFor({timeout: 4000});
    assert.equal(chunks.length, 1, 'the first ⌘K loads the palette chunk once');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'command-palette-input', 'focus starts in the field');
    assert.deepEqual(await page.getByTestId('command-palette').getByRole('tab').allTextContents(), ['전체', '프로젝트', '세션', '동작'], 'the App wires the session source (B0 directory), so 「세션」 is shown');
    const box = await page.getByRole('dialog', {name: '찾기'}).boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 900, `the palette fits the window: ${JSON.stringify(box)}`);
    // Hangul initials, then Enter: the project is selected in 「프로젝트·폴더」 and its row gets focus.
    await page.keyboard.type('ㅇㅇㄴ');
    const rows = page.getByTestId('command-palette-row');
    assert.equal(await rows.first().getAttribute('data-key'), 'project:bbbbbbbb-aaaa-4aaa-8aaa-00000000000b');
    await page.screenshot({path: join(dist, 'ui-command-palette.png')});
    await page.keyboard.press('Enter');
    await palette(page).waitFor({state: 'detached', timeout: 4000});
    const selected = page.locator('[data-testid="sidebar-project-row"][data-project-id="bbbbbbbb-aaaa-4aaa-8aaa-00000000000b"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="sidebar-project-row"][data-project-id="bbbbbbbb-aaaa-4aaa-8aaa-00000000000b"]')?.getAttribute('data-selected') === 'true');
    assert.equal(await selected.getAttribute('data-selected'), 'true');
    await page.waitForFunction(() => document.activeElement?.closest('[data-testid="sidebar-project-row"]')?.getAttribute('data-project-id') === 'bbbbbbbb-aaaa-4aaa-8aaa-00000000000b', null, {timeout: 3000})
      .catch(async () => assert.fail(`focus moves to the chosen row, got ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))}`));

    // 「앱 설정」 presses the same button the mouse does.
    await page.getByTestId('command-palette-open').click();
    await palette(page).waitFor({timeout: 4000});
    await page.getByTestId('command-palette-tab-actions').click();
    // The App wires 기록·자동화·워크트리 정리 검토. This fixture's Git lists linked worktrees, so 정리 검토 has candidates and is on.
    const actionKeys = await rows.evaluateAll(list => list.map(row => row.getAttribute('data-key')));
    for (const key of ['action:history', 'action:automations', 'action:worktree-cleanup']) assert.ok(actionKeys.includes(key), `${key} is wired: ${actionKeys}`);
    const cleanupRow = page.locator('[data-testid="command-palette-row"][data-key="action:worktree-cleanup"]');
    assert.equal(await cleanupRow.getAttribute('aria-disabled'), null, 'the fixture has projects with linked worktrees');
    assert.doesNotMatch(await cleanupRow.textContent(), /찾지 못했습니다/);
    assert.equal(await page.getByTestId('command-palette-notes').count(), 0, 'session notes stay under 전체·세션');
    // 「세션」: this Mac has none here, and the saved conversations this fixture refuses are reported, not hidden.
    await page.getByTestId('command-palette-tab-sessions').click();
    await page.getByTestId('command-palette-notes').getByText('저장된 대화를 불러오지 못했습니다', {exact: false}).waitFor({timeout: 4000});
    assert.equal(await rows.count(), 0, 'the fixture Mac has no sessions');
    await page.getByTestId('command-palette-tab-actions').click();
    await page.keyboard.type('앱 설정');
    assert.equal(await rows.first().getAttribute('data-key'), 'action:app-settings');
    await page.keyboard.press('Enter');
    const settings = page.getByRole('dialog', {name: '앱 설정'});
    await settings.waitFor({timeout: 4000});
    assert.equal(await palette(page).count(), 0);
    // Over another dialog ⌘K does nothing.
    await page.keyboard.press('Meta+K');
    await page.waitForTimeout(300);
    assert.equal(await palette(page).count(), 0, '⌘K over 앱 설정 opens nothing');
    await page.keyboard.press('Escape');
    await settings.waitFor({state: 'hidden', timeout: 4000});
    await blur();
    await page.keyboard.press('?');
    await page.getByTestId('keyboard-shortcuts-sheet').waitFor({timeout: 4000});
    assert.equal(await page.getByTestId('keyboard-shortcut-main-palette').count(), 1, 'the sheet lists ⌘K');
    await page.keyboard.press('Meta+K');
    await page.waitForTimeout(300);
    assert.equal(await palette(page).count(), 0, '⌘K over the shortcut sheet opens nothing');
    await page.keyboard.press('Escape');
    await page.getByTestId('keyboard-shortcuts-sheet').waitFor({state: 'detached', timeout: 4000});

    // ⌘K from the project search field (it types nothing there); Escape closes and gives the focus back, search kept.
    const search = page.getByTestId('project-search-input');
    await search.click();
    await search.fill('song');
    await page.keyboard.press('Meta+K');
    await palette(page).waitFor({timeout: 4000});
    assert.equal(await search.inputValue(), 'song');
    await page.keyboard.type('없는항목zz');
    assert.equal(await page.getByTestId('command-palette-empty').textContent(), '‘없는항목zz’와 맞는 항목이 없습니다');
    await page.keyboard.press('Escape');
    await palette(page).waitFor({state: 'detached', timeout: 4000});
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'project-search-input', 'Escape returns the focus');
    assert.equal(await search.inputValue(), 'song', 'Escape closed the palette only, not the search');

    // 「단축키」 and 「AI 사용량」 open their own dialogs; ↑/↓ move through rows.
    await page.getByTestId('command-palette-open').click();
    await palette(page).waitFor({timeout: 4000});
    await page.getByTestId('command-palette-tab-actions').click();
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.locator('[data-testid="command-palette-row"][aria-selected="true"]').getAttribute('data-key'), 'action:shortcuts', '↑ from the first row wraps to the last');
    await page.keyboard.press('Enter');
    await page.getByTestId('keyboard-shortcuts-sheet').waitFor({timeout: 4000});
    await page.keyboard.press('Escape');
    assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
    await context.close();
  }
  {
    const {page, context} = await openApp({width: 1024, height: 720});
    await page.getByTestId('command-palette-open').click();
    const input = page.getByTestId('command-palette-input');
    await input.fill('OPS 수신');
    const row = page.locator('[data-testid="command-palette-row"][data-key="action:agentstoz-rooms"]');
    await row.getByText('아젠투지 대화', {exact:true}).waitFor({timeout: 4000});
    const [rooms] = await Promise.all([page.waitForEvent('popup'), input.press('Enter')]);
    await rooms.waitForURL(url => url.searchParams.get('agentstoz-rooms') === '1' && url.searchParams.get('room') === 'all');
    assert.equal(await palette(page).count(), 0, 'finding OPS reception opens the rooms window directly');
    await context.close();
  }
  {
    const {page, context} = await openApp({width: 390, height: 844, hasTouch: true});
    await page.getByTestId('command-palette-open').click();
    await palette(page).waitFor({timeout: 4000});
    const fit = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="command-palette"] [role="dialog"]').getBoundingClientRect();
      const input = document.querySelector('[data-testid="command-palette-input"]');
      return {left: box.left, right: box.right, bottom: box.bottom, width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth, font: getComputedStyle(input).fontSize};
    });
    assert.ok(fit.left >= 15 && fit.right <= fit.width - 15 && fit.scroll <= fit.width && fit.bottom <= fit.height, `phone width keeps a gutter and no sideways scroll: ${JSON.stringify(fit)}`);
    assert.equal(fit.font, '16px', 'the phone field is 16px so iOS does not zoom');
    await page.screenshot({path: join(dist, 'ui-command-palette-phone.png')});
    await context.close();
  }
  pass('⌘K and 「찾기」 open the palette; initials + Enter select a project; 앱 설정 opens; other dialogs block ⌘K; Esc returns focus; it fits a phone');
}

async function usageChip() {
  const weekly = [];
  const reset = Math.floor(Date.now() / 1000) + 3 * 86400;
  const api = async (pathname, request) => {
    if (pathname === '/api/agent-runtime/weekly-usage') {
      const body = JSON.parse(request.postData() || '{}');
      weekly.push(body.operation);
      if (body.operation !== 'status') return {status: 400, json: {error: 'fixture: status only'}};
      const checkedAt = new Date().toISOString();
      return {json: {items: [
        {provider: 'claude', buckets: [{label: '주간', remainingPercent: 67, resetsAt: reset}], checkedAt, source: 'statusline', connected: true, canConnect: true},
        {provider: 'codex', buckets: [{label: '주간', remainingPercent: 41, resetsAt: reset}], checkedAt, source: 'live', connected: true, canConnect: false},
      ]}};
    }
    return undefined;
  };
  {
    const cliUsage = [];
    const panelChunks = [];
    const {page, context, errors} = await openApp({api, clock: true});
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/ai-usage')) cliUsage.push(request.url());
      if (/\/AiUsagePanel-[^/]*\.js$/.test(request.url())) panelChunks.push(request.url());
    });
    const chip = page.getByTestId('main-usage-chip');
    await page.waitForFunction(() => document.querySelector('[data-testid="main-usage-chip"]')?.getAttribute('data-state') === 'ready', null, {timeout: 6000});
    assert.equal((await chip.textContent()).trim(), 'Claude 67% · Codex 41% 남음');
    assert.equal(await chip.getAttribute('data-level'), 'ok');
    assert.equal(weekly.filter(op => op === 'status').length, 1, `one status read at load: ${JSON.stringify(weekly)}`);
    // Every 5 minutes while visible (a status read can start a Codex app-server process)…
    await page.clock.fastForward(4 * 60_000);
    await page.waitForTimeout(300);
    assert.equal(weekly.filter(op => op === 'status').length, 1, `not yet after four minutes: ${JSON.stringify(weekly)}`);
    await page.clock.fastForward(61_000);
    await page.waitForTimeout(300);
    assert.equal(weekly.filter(op => op === 'status').length, 2, `five minutes later: ${JSON.stringify(weekly)}`);
    // …and not while the window is hidden; showing it again reads once.
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, get: () => true}); document.dispatchEvent(new Event('visibilitychange')); });
    await page.clock.fastForward(5 * 60_000 + 10_000);
    await page.waitForTimeout(300);
    assert.equal(weekly.filter(op => op === 'status').length, 2, `hidden reads nothing: ${JSON.stringify(weekly)}`);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', {configurable: true, get: () => false}); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(300);
    assert.equal(weekly.filter(op => op === 'status').length, 3, `visible again reads once: ${JSON.stringify(weekly)}`);
    // The chip sits at the right end of the top bar, clear of the toast and voice-dock corner below.
    const geometry = await page.evaluate(() => {
      const chip = document.querySelector('[data-testid="main-usage-chip"]').getBoundingClientRect();
      const guide = document.querySelector('.main-top-bar__guide').getBoundingClientRect();
      return {chipTop: chip.top, chipBottom: chip.bottom, chipLeft: chip.left, chipRight: chip.right, guideRight: guide.right, width: innerWidth};
    });
    assert.ok(geometry.chipBottom <= 80 && geometry.chipRight <= geometry.width && geometry.chipLeft >= geometry.guideRight, `the chip stays in the top bar beside the prompt bar: ${JSON.stringify(geometry)}`);
    await page.screenshot({path: join(dist, 'ui-usage-chip.png')});
    assert.equal(panelChunks.length, 0, 'the AI 사용량 panel is not loaded until the chip is pressed');
    // In over ten minutes of reads the chip never touched the CLI-starting route (the open panel may, later).
    assert.deepEqual(cliUsage, [], 'the chip never calls /api/ai-usage');
    await chip.click();
    await page.waitForFunction(() => !!document.querySelector('[role="dialog"]'), null, {timeout: 6000});
    assert.equal(panelChunks.length, 1, 'pressing the chip loads the panel');
    assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
    await context.close();
  }
  {
    // A failed read: 「사용량 —」; at phone width the lowest provider only.
    const {page, context} = await openApp({width: 390, height: 844, hasTouch: true});
    const chip = page.getByTestId('main-usage-chip');
    await page.waitForFunction(() => document.querySelector('[data-testid="main-usage-chip"]')?.getAttribute('data-state') === 'error', null, {timeout: 6000});
    assert.equal((await chip.textContent()).trim(), '사용량 —');
    assert.match(await chip.getAttribute('title'), /사용량을 읽지 못했습니다/);
    await context.close();
    const ok = await openApp({width: 390, height: 844, hasTouch: true, api});
    await ok.page.waitForFunction(() => document.querySelector('[data-testid="main-usage-chip"]')?.getAttribute('data-state') === 'ready', null, {timeout: 6000});
    assert.equal((await ok.page.getByTestId('main-usage-chip').textContent()).trim(), '주간 41% 남음');
    const fit = await ok.page.evaluate(() => ({scroll: document.documentElement.scrollWidth, width: innerWidth}));
    assert.ok(fit.scroll <= fit.width, `no sideways scroll at phone width: ${JSON.stringify(fit)}`);
    await ok.page.screenshot({path: join(dist, 'ui-usage-chip-phone.png')});
    await ok.context.close();
  }
  pass('the usage chip reads weekly status only while visible, never /api/ai-usage; a press loads the panel; failure and phone width read right');
}

// 17. Opening a 도구 및 설정 group must never leave the fixed app shell scrolled (build 4579, 1000x869, `--tools-scroll-only`).
function shellScrollOffsets(page) {
  return page.evaluate(() => {
    const seen = new Set();
    const out = [];
    const note = (label, el) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      if (el.scrollTop || el.scrollLeft) out.push(`${label}:${el.scrollTop},${el.scrollLeft}`);
    };
    note('scrollingElement', document.scrollingElement);
    note('html', document.documentElement);
    note('body', document.body);
    note('#root', document.getElementById('root'));
    const panel = document.querySelector('.workspace-sidebar-footer .workspace-tools-panel');
    for (let el = panel?.parentElement; el; el = el.parentElement) {
      note(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`, el);
    }
    if (scrollX || scrollY) out.push(`window:${scrollY},${scrollX}`);
    return out;
  });
}

async function toolsPanelKeepsShellInPlace() {
  for (const [name, engine] of [['chromium', browser], ['webkit', await webkit.launch()]]) {
    const {page, context} = await openApp({width: 1000, height: 869, engine});
    try {
      assert.deepEqual(await shellScrollOffsets(page), [], `${name}: nothing scrolled before opening`);
      await openTools(page);
      const panel = page.locator('.workspace-sidebar-footer .workspace-tools-panel');
      await panel.waitFor({state: 'visible'});
      assert.deepEqual(await shellScrollOffsets(page), [], `${name}: opening the panel scrolls nothing`);
      // A lower group that opens below the panel's visible area is brought into view by scrolling the panel only.
      const groups = await panel.locator('[data-testid^="workspace-tools-"]').evaluateAll(n => n.map(e => e.dataset.testid));
      assert.ok(groups.length >= 3, `${name}: tool groups are listed (${groups})`);
      for (const id of groups) {
        const group = await openToolGroup(page, id.replace('workspace-tools-', ''));
        await page.waitForTimeout(150);
        assert.deepEqual(await shellScrollOffsets(page), [], `${name}: opening ${id} leaves no ancestor scrolled`);
        const box = await group.locator(':scope > summary').evaluate(summary => {
          const s = summary.getBoundingClientRect();
          const p = summary.closest('.workspace-tools-panel').getBoundingClientRect();
          return {top: s.top, bottom: s.bottom, panelTop: p.top, panelBottom: p.bottom};
        });
        assert.ok(box.top >= box.panelTop - 1 && box.bottom <= box.panelBottom + 1, `${name}: ${id} heading is visible in the panel ${JSON.stringify(box)}`);
      }
      await toolsSummary(page).click();
      await page.waitForTimeout(300);
      assert.deepEqual(await shellScrollOffsets(page), [], `${name}: nothing stays scrolled after the panel closes`);
      const header = await page.evaluate(() => {
        const shell = document.querySelector('.workspace-shell').getBoundingClientRect();
        const first = document.querySelector('.workspace-shell').firstElementChild.getBoundingClientRect();
        return {shellTop: shell.top, firstTop: first.top, shellBottom: shell.bottom, viewport: innerHeight};
      });
      assert.ok(header.firstTop >= header.shellTop - 1 && Math.abs(header.shellBottom - header.viewport) <= 1, `${name}: shell content stays in the window ${JSON.stringify(header)}`);
    } finally {
      await context.close();
      if (engine !== browser) await engine.close();
    }
  }
  pass('opening and closing 도구 및 설정 never scrolls the fixed app shell (Chromium and WebKit)');
}

try {
  browser = await chromium.launch();
  const runScenarios = async () => {
  if (process.argv.includes('--project-navigation-only')) { await coldProjectNavigation(); await exactProjectNavigation(); return; }
  if (process.argv.includes('--tools-scroll-only')) { await toolsPanelKeepsShellInPlace(); return; }
  if (process.argv.includes('--tools-dialog-only')) { await toolsDialogClicks(); return; }
  if (process.argv.includes('--shortcut-sheet-only')) { await shortcutSheet(); return; }
  if (process.argv.includes('--palette-only')) { await commandPalette(); return; }
  if (process.argv.includes('--usage-chip-only')) { await usageChip(); return; }
  if (process.argv.includes('--quick-worktree-only')) { await quickWorktreeShortcut(); return; }
  if (process.argv.includes('--worktree-reveal-only')) { await worktreeReveal(); return; }
  if (process.argv.includes('--bypass-tag-only')) { await bypassTag(); return; }
  if (process.argv.includes('--memory-settings-focus-only')) { await memorySettingsFocusReturn(); return; }
  if (process.argv.includes('--settings-only')) { await toolsDialogClicks(); await settingsNavigation(); await projectAccountNavigation(); await memorySettingsFocusReturn(); return; }
  if (process.argv.includes('--project-accounts-only')) { await projectAccountNavigation(); return; }
  if (process.argv.includes('--linked-memory-import-only')) { await linkedMemoryImport(); return; }
  if (process.argv.includes('--filters-only')) { await sidebarFilters(); return; }
  if (process.argv.includes('--worktree-panel-only')) { await worktreePanelLeaseStates(); return; }
  if (process.argv.includes('--sidebar-metrics-only')) {
    const {page, context} = await openApp({width: 1440, height: 900});
    console.log('SIDEBAR_METRICS=' + JSON.stringify(await listMetrics(page)));
    await context.close(); return;
  }
  await projectDetailPriority();
  if (process.argv.includes('--project-detail-only')) return;
  await desktopSidebarRows();
  if (process.argv.includes('--project-redesign-only')) return;
  await coldProjectNavigation();
  await linkedMemoryImport();
  // A phone report needs no knowledge of the tools menu. Use the actual App and isolated API, covering both the empty inbox and pending reports.
  for (const count of [0, 2]) {
    const {page, context, errors} = await openApp({width: 1024, height: 768,
      portalErrors: Array.from({length: count}, (_, i) => ({id: `fixture-${i}`, resolved: false}))});
    const badge = page.getByTestId('portal-errors-badge');
    assert.equal(await page.locator('.workspace-sidebar-footer > .workspace-tools').evaluate(el => el.open), false);
    if (count) {
      await badge.waitFor({state: 'visible'});
      assert.equal(await badge.getAttribute('aria-label'), '휴대폰 포털 오류 2건 확인');
      for (const tab of ['tab-ports', 'tab-memory', 'tab-what-i-said']) {
        await page.locator(`#${tab}`).click();
        assert.equal(await badge.isVisible(), true, `pending report visible in ${tab} without opening tools`);
      }
      const bounds = await badge.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.y + bounds.height <= 768,
        'badge fits the narrow sidebar footer');
      await page.screenshot({path: join(dist, 'portal-errors-outside-tools.png')});
      await badge.click();
      await page.getByTestId('voc-banner').waitFor({state: 'visible'});
      assert.equal(await page.locator('.workspace-sidebar-footer > .workspace-tools').evaluate(el => el.open), false);
    } else { assert.equal(await badge.count(), 0); }
    assert.deepEqual(errors.filter(e => !e.includes('fixture blocked')), []);
    await context.close();
  }
  pass('pending phone reports are visible outside closed tools across tabs; empty inbox stays quiet');
  if (process.argv.includes('--portal-errors-only')) return;

  // 1. 설정 첫 클릭
  {
    const {page, context} = await openApp();
    await openTools(page);
    await openToolGroup(page, 'data');
    await page.locator('.workspace-tools[open] [data-help-key="btn-settings"]').click();
    const dialog = page.locator('[role=dialog]').filter({hasText: 'Project URL'}).first();
    await dialog.waitFor({state: 'visible', timeout: 4000}).catch(() => {});
    assert.equal(await dialog.isVisible(), true, 'settings dialog must be visible after the FIRST gear click');
    pass('settings gear opens the dialog on the first click');
    // 닫은 뒤 다시 열어도 열린다(닫힘 통지는 true→false 전환에서만).
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'hidden', timeout: 4000}).catch(async () => {
      await page.locator('[role=dialog]').filter({hasText: 'Project URL'}).getByRole('button', {name: /취소|닫기/}).first().click();
    });
    await dialog.waitFor({state: 'hidden', timeout: 4000});
    await openTools(page);
    await openToolGroup(page, 'data');
    await page.locator('.workspace-tools[open] [data-help-key="btn-settings"]').click();
    await dialog.waitFor({state: 'visible', timeout: 4000});
    pass('settings gear reopens after closing');
    await context.close();
  }

  // 2. 가이드 모드는 세션 한정
  {
    const {page, context} = await openApp();
    await openTools(page);
    const data = await openToolGroup(page, 'data');
    await page.locator('.workspace-tools[open] [data-help-key="btn-guide-toggle"]').click();
    await page.locator('.guide-mode-banner').waitFor({state: 'visible', timeout: 4000});
    assert.equal(await data.locator('[data-help-key="btn-settings"]').isVisible(), true, 'guide keeps visible tool targets available for safe exploration');
    await page.reload();
    await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 20000});
    await page.waitForTimeout(800);
    assert.equal(await page.locator('.guide-mode-banner').count(), 0, 'guide mode must not come back after a restart');
    // 실제로 클릭이 통과해야 한다(오버레이가 가로채면 timeout).
    await toolsSummary(page).click({timeout: 4000});
    const stored = await page.evaluate(() => localStorage.getItem('pm-guide-mode'));
    assert.equal(stored, null, 'guide mode must not be written to localStorage');
    pass('guide mode is session-only and clicks work after reload');
    await context.close();
  }

  // 2b. 이전 버전이 남긴 저장값('1')도 무시한다 — 업데이트 직후 첫 실행이 곧 그 상황이다.
  {
    const {page, context} = await openApp({preset: {'pm-guide-mode': '1'}});
    assert.equal(await page.locator('.guide-mode-banner').count(), 0, 'a stored guide flag from an older build must be ignored');
    await toolsSummary(page).click({timeout: 4000});
    pass('stale stored guide flag is ignored');
    await context.close();
  }

  await sidebarFilters();

  // 3. 사이드바 목록 높이
  {
    const {page, context} = await openApp({width: 1440, height: 900});
    const collapsed = await listMetrics(page);
    assert.ok(collapsed.listHeight >= 300, `collapsed list must keep ≥300px at 1440x900, got ${JSON.stringify(collapsed)}`);
    await page.getByTestId('sidebar-filters-toggle').click();
    await page.getByTestId('sidebar-tags-toggle').click();
    await page.getByTestId('sidebar-workspace-roots-toggle').click();
    await page.waitForTimeout(400);
    const expanded = await listMetrics(page);
    assert.ok(expanded.listHeight >= 190, `list must keep ≥190px with 태그+작업 루트 open, got ${JSON.stringify(expanded)}`);
    assert.ok(expanded.rootsToggleVisible, `작업 루트 header must stay visible, got ${JSON.stringify(expanded)}`);
    assert.ok(expanded.footerBottom <= expanded.viewport + 1, `sidebar footer must stay on screen, got ${JSON.stringify(expanded)}`);
    // 루트 목록은 자체 스크롤로 전부 닿을 수 있어야 한다.
    const lastRoot = page.getByTestId('workspace-root-move-down-root4');
    await lastRoot.scrollIntoViewIfNeeded();
    assert.equal(await lastRoot.isVisible(), true, 'last work root must be reachable by scrolling');
    pass(`sidebar list keeps room (collapsed ${collapsed.listHeight}px, expanded ${expanded.listHeight}px)`);
    await context.close();
  }

  // 3b. 행의 별명·카테고리 줄은 마우스를 올려도 그대로다(2026-11-06 Herdr 연구에서 발견).
  //     TitleTipHost가 올린 동안 title을 떼므로 `[title^=…]` 선택자가 풀려 별명이 11.5→10px로 줄고
  //     카테고리에 옛 동색 칩이 되살아났다. 휴대폰 상세 위에는 숨은 사이드바 자리가 빈 띠(225px)로 남았다.
  {
    const {page, context} = await openApp({width: 1440, height: 900});
    const row = page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first();
    const look = () => row.evaluate(el => {
      const span = el.querySelector('.workspace-project-row-meta > span');
      const cs = getComputedStyle(span);
      const r = span.getBoundingClientRect();
      return {titled: span.hasAttribute('title'), fontSize: cs.fontSize, paddingLeft: cs.paddingLeft, background: cs.backgroundColor, x: r.x + r.width / 2, y: r.y + r.height / 2};
    });
    const resting = await look();
    assert.equal(resting.titled, true, 'the alias/category span carries its title at rest');
    await page.mouse.move(resting.x, resting.y);
    await page.waitForTimeout(400);
    const hovered = await look();
    assert.equal(hovered.titled, false, 'TitleTipHost takes the title while hovered — the case this guards');
    const style = ({fontSize, paddingLeft, background}) => ({fontSize, paddingLeft, background});
    assert.deepEqual(style(hovered), style(resting), 'the alias/category line must keep its size and stay chip-less while hovered');
    await context.close();
  }
  {
    const {page, context} = await openApp({width: 390, height: 844});
    await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
    await page.locator('.workspace-project-detail').waitFor({state: 'visible', timeout: 4000});
    const hostHeight = await page.locator('.workspace-sidebar-host').evaluate(el => Math.round(el.getBoundingClientRect().height));
    assert.equal(hostHeight, 0, `the phone detail must not sit under a blank sidebar band, got ${hostHeight}px`);
    pass('row alias line is stable on hover; phone detail starts without a blank band');
    await context.close();
  }

  // 3c. 상세 상단의 설정 줄(테스트 세트·CLI 계정·프로젝트 정보)은 접힌 채 시작해 실행 버튼이 첫 화면에 온다
  //     (2026-11-06, 사용자: 「프로젝트 상단영역에 전반적으로 접어두기해도 될것들이 많은거같은데」). 예전에는 설정
  //     카드들 아래 ~1,400px에서야 실행·AI 작업이 나왔다. 펼친 줄은 다시 열어도 이 브라우저에서 기억된다.
  {
    const {page, context} = await openApp({width: 1440, height: 900});
    const select = async () => {
      await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
      await page.locator('.workspace-project-detail').waitFor({state: 'visible', timeout: 4000});
    };
    const folds = () => Promise.all(['project-tester-sets', 'project-cli-accounts', 'detail-project-info']
      .map(id => page.getByTestId(id).evaluate(el => el.open)));
    await select();
    assert.deepEqual(await folds(), [false, false, false], 'setup rows start folded');
    const actions = await page.locator('.workspace-primary-actions').evaluate(el => {
      const pane = el.closest('.workspace-project-detail').getBoundingClientRect(), r = el.getBoundingClientRect();
      return {bottom: Math.round(r.bottom - pane.top), pane: Math.round(pane.height)};
    });
    assert.ok(actions.bottom <= actions.pane, `run controls must be on the detail's first screen at 1440x900, got ${JSON.stringify(actions)}`);
    assert.equal(await page.getByTestId('meta-copy-project-code').isVisible(), false, 'the project code waits in 프로젝트 정보');
    await page.getByTestId('detail-project-info-toggle').click();
    assert.equal(await page.getByTestId('meta-copy-project-code').isVisible(), true, 'opening 프로젝트 정보 shows the project code');
    await page.waitForFunction(() => localStorage.getItem('agentstoz-detail-fold:project-info') === 'open');
    await page.reload();
    await select();
    assert.deepEqual(await folds(), [false, false, true], 'an opened row stays open after reopening; the others stay folded');
    pass('setup rows start folded, run controls reach the first screen, an opened row is remembered');
    await context.close();
  }

  // 4. 대화상자 Escape · 바깥 클릭
  {
    const {page, context} = await openApp();
    // 새 프로젝트: 기존 폴더 탭에 경로를 입력한 뒤 바깥 클릭은 지우지 않고, Escape 는 닫는다.
    await page.getByTestId('header-new-project').click();
    const dialog = page.getByTestId('new-project-dialog');
    await dialog.waitFor({state: 'visible', timeout: 4000});
    // 한글 조합 중의 Esc 는 조합 취소일 뿐 — 대화상자를 닫으면 입력이 지워진다.
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', isComposing: true, bubbles: true})));
    await page.waitForTimeout(200);
    assert.equal(await dialog.isVisible(), true, 'Escape during IME composition must not close the new-project dialog');
    await page.keyboard.press('Escape');
    await dialog.waitFor({state: 'hidden', timeout: 4000});
    pass('new-project dialog closes on Escape (not during IME composition)');

    // 정리 검토
    await page.getByTestId('open-cleanup-review').click();
    const cleanup = page.getByRole('dialog', {name: /정리 검토/});
    await cleanup.waitFor({state: 'visible', timeout: 4000});
    await page.keyboard.press('Escape');
    await cleanup.waitFor({state: 'hidden', timeout: 4000});
    pass('cleanup review is a dialog and closes on Escape');

    // 삭제 확인: 안전한 선택이 먼저, 제목은 프로젝트 기준
    await page.getByTestId('sidebar-project-row').filter({hasText: 'song-app'}).first().click();
    await page.getByTestId('detail-project-manage-toggle').click();
    await page.getByTestId('detail-delete-project').click();
    const delDialog = page.getByRole('dialog', {name: '프로젝트 목록에서 지우기'});
    await delDialog.waitFor({state: 'visible', timeout: 4000});
    const order = await delDialog.evaluate(el => [...el.querySelectorAll('[data-testid^="delete-confirm-"]')].map(b => b.getAttribute('data-testid')));
    assert.deepEqual(order, ['delete-confirm-local', 'delete-confirm-remote', 'delete-confirm-cancel'], 'safer local-only choice comes first');
    await page.keyboard.press('Escape');
    await delDialog.waitFor({state: 'hidden', timeout: 4000});
    pass('delete dialog puts the safe choice first and closes on Escape');
    await context.close();
  }

  // 6. 도구 및 설정에서 연 대화상자 안의 클릭
  await toolsDialogClicks();

  // 4b. 새 프로젝트 — 기존 폴더 입력 후 바깥 클릭은 입력을 지우지 않는다
  {
    const {page, context} = await openApp();
    await page.getByTestId('header-new-project').click();
    const dialog = page.getByTestId('new-project-dialog');
    await dialog.waitFor({state: 'visible', timeout: 4000});
    const existingTab = dialog.getByRole('button', {name: /기존 폴더/}).first();
    if (await existingTab.count()) {
      await existingTab.click();
      const input = dialog.locator('input[type="text"], input:not([type])').first();
      await input.fill('/fixture/product/typed-path');
      await page.mouse.click(5, 450);
      await page.waitForTimeout(300);
      assert.equal(await dialog.isVisible(), true, 'backdrop click must not discard a typed folder path');
      pass('new-project backdrop click keeps typed input');
    }
    await context.close();
  }

  // 5. 검색 0건
  {
    const {page, context} = await openApp();
    await page.getByTestId('project-search-input').fill('zzzz-no-match');
    const empty = page.getByTestId('sidebar-empty-state');
    await empty.waitFor({state: 'visible', timeout: 4000});
    assert.match(await empty.innerText(), /zzzz-no-match/);
    const main = await page.locator('.workspace-empty').innerText();
    assert.doesNotMatch(main, /왼쪽 목록에서 프로젝트를 선택/, 'main pane must not ask to pick from an empty list');
    await empty.getByRole('button', {name: '검색 지우기'}).click();
    await page.getByTestId('sidebar-project-row').first().waitFor({timeout: 4000});
    pass('zero-result search explains itself and offers a way back');
    await context.close();
  }

  // 6. The OPS Workroom landing has no voice entry of its own; the dock is the only one, and the box says it
  //    types to the OPS AI (VOC 2026-09-29).
  {
    const ops = {id: 'bbbbbbbb-aaaa-4aaa-8aaa-00000000000b', name: 'AgentsToZ-Control', role: 'ops', folderPath: '/fixture/product/AgentsToZ-Control'};
    const {page, context} = await openApp({ports: [...PORTS, ops], opsProjectId: ops.id});
    // The header chip became the always-on voice dock; the OPS Workroom is in its menu (VOC 2026-09-29).
    await page.getByTestId('voice-dock-settings').click();
    await page.getByTestId('voice-dock-open-ops-workroom').click();
    await page.locator('[data-top-level-tab="terminal"][aria-selected="true"]').waitFor({timeout: 4000});
    // One voice entry (VOC 2026-09-29): no 음성으로 시작 here; the box says it types to the OPS AI.
    assert.equal(await page.getByTestId('workroom-ops-voice-start').count(), 0);
    assert.match(await page.getByTestId('workroom-ops-input-hint').innerText(), /OPS 워크룸의 .*아젠투지 호출/);
    await page.getByTestId('voice-dock').waitFor({state: 'visible', timeout: 4000});
    pass('OPS landing has one voice entry (the dock) and labels its box');
    await context.close();
  }

  // 6b. 「아젠투지 대화」 (2026-11-07): the dock opens the window in place of its per-device and ask-all entries, and the
  //     window's 「이 기기 OPS 워크룸 열기」 hand-off reaches the main window (BroadcastChannel in the web build).
  {
    const ops = {id: 'bbbbbbbb-aaaa-4aaa-8aaa-00000000000b', name: 'AgentsToZ-Control', role: 'ops', folderPath: '/fixture/product/AgentsToZ-Control'};
    const {page, context} = await openApp({ports: [...PORTS, ops], opsProjectId: ops.id});
    // 「아젠투지봇 대화」 (2026-12-11): the dock opens this device's bots in the shared conversation window.
    await page.getByTestId('voice-dock-settings').click();
    const bots = page.getByTestId('voice-dock-open-bots');
    assert.equal(await bots.textContent(), '아젠투지봇 대화');
    const [botWindow] = await Promise.all([context.waitForEvent('page'), bots.click()]);
    await botWindow.waitForURL(/\?agentstoz-rooms=1&room=bots$/, {timeout: 4000});
    await botWindow.getByTestId('rooms-local-bots').waitFor();
    pass('the dock opens bots inside the conversation window');
    await page.getByTestId('voice-dock-settings').click();
    await page.getByTestId('voice-dock-menu').waitFor();
    assert.equal(await page.getByTestId('voice-dock-ask-all-ops').count(), 0, 'the window holds 「모든 OPS에 묻기」');
    assert.equal(await page.locator('[data-testid^="voice-dock-open-device-workroom-"]').count(), 0, 'the window holds the device rooms');
    await page.getByTestId('voice-dock-open-rooms').click();
    const popup = botWindow;
    await popup.waitForURL(/\?agentstoz-rooms=1&room=all$/, {timeout: 4000});
    assert.equal(context.pages().length, 2, 'Conversation and Bots reuse the same window');
    await popup.evaluate(() => { const c = new BroadcastChannel('agentstoz-rooms:action'); c.postMessage({kind: 'ops-workroom', key: null}); c.close(); });
    await page.locator('[data-top-level-tab="terminal"][aria-selected="true"]').waitFor({timeout: 4000});
    // A device the main window does not list is refused with a note, never opened.
    await popup.evaluate(() => { const c = new BroadcastChannel('agentstoz-rooms:action'); c.postMessage({kind: 'device-workroom', key: '30000000-0000-4000-8000-000000000009'}); c.close(); });
    await page.getByText('그 기기가 지금 커뮤니티 기기 목록에 없어 작업 세션을 열 수 없습니다.').waitFor({timeout: 4000});
    pass('the dock opens 「아젠투지 대화」; the window hands OPS to the main window and an unlisted device is refused');
    await context.close();
  }

  // 7. Work roots: reorder is a clear control that saves, and 「−」 only removes from the list after a
  //    neutral confirmation (VOC 2026-09-25).
  {
    const {page, context} = await openApp();
    const rootsToggle = page.getByTestId('sidebar-workspace-roots-toggle');
    if (!(await page.getByTestId('workspace-root-move-down-root1').isVisible().catch(() => false))) await rootsToggle.click();
    const before = savedRoots.length;
    await page.getByRole('button', {name: 'product 아래로'}).click();
    await page.waitForFunction(n => true, before);
    for (let i = 0; i < 20 && savedRoots.length === before; i++) await page.waitForTimeout(100);
    assert.deepEqual(savedRoots.at(-1).map(r => r.id).slice(0, 2), ['root2', 'root1'], 'moving down must save the new order');
    await page.getByRole('button', {name: 'other 목록에서 빼기'}).click();
    const confirm = page.getByTestId('workspace-root-remove-confirm');
    await confirm.waitFor({state: 'visible', timeout: 4000});
    assert.match(await page.locator('h3', {hasText: '작업 루트 목록에서 빼기'}).innerText(), /목록에서 빼기/);
    assert.match(await confirm.innerText(), /목록에서 빼기/);
    await page.getByRole('button', {name: '취소'}).last().click();
    await confirm.waitFor({state: 'hidden', timeout: 4000});
    pass('work roots reorder saves; remove is a neutral list-only confirmation');
    await page.screenshot({path: join(dist, 'ui-work-roots.png')});
    await context.close();
  }

  // 8. Main vs worktree cards read differently at a glance (VOC 2026-09-25).
  {
    const {page, context} = await openApp();
    await page.getByTestId('sidebar-project-row').filter({hasText: 'AgentsToZ_byCS'}).first().click();
    const main = page.locator('[data-worktree-kind="main"]').first();
    await main.waitFor({state: 'visible', timeout: 6000}).catch(async () => { await page.locator('[data-help-key="card-worktree"]').first().click(); await main.waitFor({state: 'visible', timeout: 6000}); });
    assert.equal(await page.getByTestId('worktree-main-label').first().innerText(), '메인 작업 폴더');
    assert.match(await page.getByTestId('worktree-branch-divider').first().innerText(), /워크트리 2개/);
    const indent = await page.locator('[data-worktree-kind="branch"]').first().evaluate(el => getComputedStyle(el).marginLeft);
    assert.equal(indent, '14px');
    await main.scrollIntoViewIfNeeded();
    await page.screenshot({path: join(dist, 'ui-worktrees.png')});
    pass('main working folder vs indented worktrees are visually distinct');
    await context.close();
  }
  await worktreePanelLeaseStates();

  // 9. The last group is still usable in a height-capped, scrolling panel (VOC 2026-09-29).
  for (const [width, height] of [[1512, 982], [1280, 800]]) {
    const {page, context} = await openApp({width, height});
    await openTools(page);
    const support = await openToolGroup(page, 'support');
    const diagnostics = support.getByTestId('btn-channel-health');
    await diagnostics.scrollIntoViewIfNeeded();
    const box = await page.evaluate(() => {
      const panel = document.querySelector('.workspace-sidebar-footer .workspace-tools-panel').getBoundingClientRect();
      const control = document.querySelector('[data-testid="btn-channel-health"]').getBoundingClientRect();
      return {panelTop: panel.top, panelBottom: panel.bottom, controlTop: control.top, controlBottom: control.bottom};
    });
    assert.ok(box.controlTop >= box.panelTop - 1 && box.controlBottom <= box.panelBottom + 1,
      `diagnostics button can be reached inside the tools panel at ${width}x${height}: ${JSON.stringify(box)}`);
    await context.close();
  }
  pass('advanced tools can be reached inside the scrolling panel');
  await settingsNavigation();
  await projectAccountNavigation();
  await memorySettingsFocusReturn();

  // 10. Tapping 총괄 in the voice dock only switches who answers; it must not pop up 아젠투지 설정 (VOC 2026-09-30).
  {
    const {page, context} = await openApp();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('agentstoz:voice-target-change', {detail: {kind: 'ops', label: 'AgentsToZ OPS'}})));
    await page.waitForTimeout(400);
    assert.equal(await page.getByTestId('control-profile-panel').count(), 0);
    pass('switching the voice back to 총괄 opens nothing');
    await context.close();
  }

  await shortcutSheet();
  await commandPalette();
  await usageChip();
  await quickWorktreeShortcut();
  await bypassTag();
  await worktreeReveal();

  console.log(`\n${results.length} checks passed`);
  };
  await runScenarios();
} finally {
  await browser?.close();
  server.stop(true);
}
