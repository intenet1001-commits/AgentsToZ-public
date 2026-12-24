/**
 * E2E: 첫 기기는 앱 설정 → 「기기·동기화」에서 시작한다 (2026-12-18, Phase A — 옛 초기 설정 마법사 화면 검사를 대신한다).
 *
 * 실행: LOCAL_URL=http://127.0.0.1:9000 bun tests/e2e/onboarding-1st.spec.ts
 * 전제: 이 작업 트리의 Vite 개발 화면(`bun run dev`, 또는 `PORT=… bunx vite`). 모든 `/api` 요청은 이 스크립트가 가짜로 답하고
 *       다른 출처 요청은 막으므로 실제 로컬 API·Supabase에는 닿지 않는다.
 * 허브가 없거나, 화면에 닿지 못하거나, 상태·버튼이 다르면 실패한다. 건너뛰고 통과하는 길은 없다.
 *
 * 브라우저 화면(Mac 앱이 아님)에서 확인하는 것:
 *  - 시작 로드가 끝나기 전에는 사이드바가 「프로젝트 없음」 대신 「불러오는 중」을 보인다.
 *  - 「기기·동기화」 상태 줄은 이 컴퓨터의 저장된 연결(`/api/portal` GET)만 읽고 Supabase에 묻지 않는다.
 *  - 안 켜짐: 「동기화 시작」 → 설치 마법사(Windows·웹은 Phase C까지 마법사) · 「고급」은 닫혀 있고 현황판·직접 설정·개인 웹 포털.
 *  - 켜짐: 「동기화 켜짐 · 이 컴퓨터: 이름」 · 「다른 컴퓨터 추가」 안내 카드 · 「이 컴퓨터를 새 컴퓨터로 옮기기」 → 기기 백업·이식.
 *  - 읽지 못함: 「연결 상태를 확인하지 못했어요」 → 「다시 확인」.
 */
import { chromium, type Locator, type Route } from 'playwright';

const LOCAL_URL = process.env.LOCAL_URL ?? 'http://localhost:9000';
const ORIGIN = new URL(LOCAL_URL).origin;
const NOT_CONNECTED = { _hostname: 'onboarding-e2e' };
// Synthetic values only: the host never resolves and every outside request is aborted below.
const CONNECTED = { _hostname: 'onboarding-e2e', supabaseUrl: 'https://e2e-fixture-offline.supabase.co', supabaseAnonKey: 'e2e-public-fixture', deviceId: 'e2e-fixture-device', deviceName: 'E2E 맥북' };

function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error('❌ ' + msg);
  console.log('✓ ' + msg);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  let failed = false;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    let portal: Record<string, unknown> | null = NOT_CONNECTED;
    let releasePorts!: () => void;
    const portsHeld = new Promise<void>(resolve => { releasePorts = resolve; });
    const portalReads: string[] = [], outside: string[] = [], unserved = new Set<string>(), errors: string[] = [];
    await context.route('**/*', async (route: Route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) { outside.push(url.host); return route.abort(); }
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const method = route.request().method();
      if (url.pathname === '/api/portal') {
        portalReads.push(method);
        if (method !== 'GET') return route.fulfill({ status: 409, json: { error: 'e2e: the hub never writes this computer’s connection' } });
        return portal ? route.fulfill({ json: portal }) : route.fulfill({ status: 503, json: { error: 'e2e: unreadable' } });
      }
      if (url.pathname === '/api/ports') { await portsHeld; return route.fulfill({ json: [] }); }
      if (url.pathname === '/api/onboarding/status') return route.fulfill({ json: {
        stage: 'fresh', recommendedAction: 'choose-first-or-additional', hasSupabaseConfig: false, hasDeviceIdentity: false,
        localAdminPresent: false, canCreateAdditionalDeviceInvite: false, needsExistingDeviceAnswer: true,
      } });
      unserved.add(method + ' ' + url.pathname);
      return route.fulfill({ status: 503, json: { error: 'e2e: not served' } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => errors.push(error.message));
    // The first-run wizard stays closed so the hub is reached the way a returning person reaches it, and the one-time
    // bookmark-folder migration (another reader of portal.json) is already done.
    await page.addInitScript(() => {
      try { localStorage.setItem('portmanager-setup-wizard-seen-v1', '1'); localStorage.setItem('folder-portal-migrated-v1', '1'); } catch { /* checked below */ }
    });

    await page.goto(LOCAL_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(error => {
      throw new Error(`❌ ${LOCAL_URL}에 닿지 못했습니다 — 이 작업 트리의 개발 화면을 먼저 켜세요 (${error instanceof Error ? error.message : error})`);
    });

    // Test 1: the project list is not called empty while the startup load is still running (PLAN E12).
    await page.getByTestId('sidebar-projects-loading').waitFor({ timeout: 30_000 });
    check(await page.getByTestId('sidebar-empty-state').count() === 0, '시작 로드 중에는 「프로젝트 없음」 대신 「불러오는 중」');
    releasePorts();
    await page.getByTestId('sidebar-empty-state').waitFor({ timeout: 30_000 });
    check(await page.getByTestId('sidebar-projects-loading').count() === 0, '로드가 끝난 뒤에야 빈 목록 안내');

    const opener = page.getByTestId('appearance-settings');
    const settings = page.getByRole('dialog', { name: '앱 설정' });
    const hub = settings.getByTestId('app-data-connection');
    const status = hub.getByTestId('device-sync-status');
    const openHub = async (text: string, state: string) => {
      const reads = portalReads.length, supabase = outside.filter(host => host.includes('supabase')).length;
      await opener.click();
      await settings.waitFor();
      const tab = settings.getByTestId('app-settings-tab-data');
      check((await tab.textContent()) === '기기·동기화', '설정 섹션 이름은 「기기·동기화」');
      await tab.click();
      await status.filter({ hasText: text }).waitFor();
      check((await status.getAttribute('data-state')) === state, `상태 ${state}: ${text}`);
      check(portalReads.length > reads && portalReads.slice(reads).every(method => method === 'GET'), '여는 동안 이 컴퓨터의 저장된 연결만 읽음');
      check(outside.filter(host => host.includes('supabase')).length === supabase, '여는 동안 Supabase에 묻지 않음');
    };
    const closed = async (target: Locator) => { await target.waitFor({ state: 'hidden' }); };

    // Test 2: not connected — 동기화 시작 is the one primary button; 고급 holds the old board.
    await openHub('아직 이 컴퓨터만 쓰고 있어요.', 'not-connected');
    const start = hub.getByTestId('device-sync-start');
    check((await start.textContent()) === '동기화 시작', '「동기화 시작」 버튼');
    check(await hub.getByTestId('device-sync-move-in').count() === 0, '「쓰던 컴퓨터에서 옮겨오기」는 Mac 앱에만');
    const advanced = hub.getByTestId('device-sync-advanced');
    check(await advanced.evaluate(el => !(el as HTMLDetailsElement).open), '「고급」은 닫혀 있음');
    await advanced.locator('summary').click();
    for (const [id, label] of [['board', '설치·연결 현황판'], ['manual-setup', '직접 설정'], ['web-portal', '개인 웹 포털']] as const)
      check((await hub.getByTestId('device-sync-advanced-' + id).textContent()) === label, `고급 → ${label}`);
    await start.click();
    await closed(settings);
    const wizard = page.getByRole('dialog', { name: '초기 설정' });
    await wizard.waitFor();
    check(await wizard.isVisible(), '브라우저 화면의 「동기화 시작」은 설치 마법사를 연다 (Windows·웹 같은 흐름은 Phase C)');
    await wizard.getByRole('button', { name: '건너뛰기', exact: true }).filter({ visible: true }).first().click();
    await closed(wizard);

    // Test 3: connected — the computer's name, an inline 다른 컴퓨터 추가 card and 이 컴퓨터를 새 컴퓨터로 옮기기.
    portal = CONNECTED;
    await openHub('동기화 켜짐 · 이 컴퓨터: E2E 맥북', 'connected');
    check(await hub.getByTestId('device-sync-start').count() === 0, '켜진 뒤에는 「동기화 시작」이 없음');
    await hub.getByTestId('device-sync-add-computer').click();
    const card = hub.getByTestId('device-sync-add-card');
    await card.getByText('이 컴퓨터와 같은 Supabase 계정으로 로그인하세요.', { exact: true }).waitFor();
    check(await card.getByText('나머지는 자동으로 연결돼요.', { exact: true }).isVisible(), '「다른 컴퓨터 추가」 안내 카드');
    await hub.getByTestId('device-sync-move-out').click();
    await closed(settings);
    const backup = page.getByRole('dialog', { name: '기기 백업·이식' });
    await backup.waitFor();
    check(await backup.isVisible(), '「이 컴퓨터를 새 컴퓨터로 옮기기」는 기기 백업·이식을 연다');
    await page.getByTestId('device-backup-close').click();
    await closed(backup);

    // Test 4: unreadable — no guess, 다시 확인 reads again.
    portal = null;
    await openHub('연결 상태를 확인하지 못했어요.', 'unknown');
    portal = NOT_CONNECTED;
    await hub.getByTestId('device-sync-recheck').click();
    await status.filter({ hasText: '아직 이 컴퓨터만 쓰고 있어요.' }).waitFor();
    check(portalReads.every(method => method === 'GET'), '허브는 저장된 연결을 바꾸지 않음');
    check(await page.evaluate(() => performance.getEntriesByName('atz.sync-hub.open-to-ready', 'measure').length) >= 1,
      '성능 표지 atz.sync-hub.open → atz.sync-hub.ready 측정');
    await page.keyboard.press('Escape');
    await closed(settings);
    check(errors.length === 0, '화면 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
    if (unserved.size) console.log('ⓘ 가짜로 답하지 않은 API(503): ' + [...unserved].sort().join(', '));

    console.log('\n✅ onboarding-1st: 기기·동기화 hub assertions passed');
  } catch (e: unknown) {
    console.error('\n❌ TEST FAILED:', e instanceof Error ? e.message : e);
    failed = true;
  } finally {
    await browser.close();
  }
  if (failed) process.exit(1);
}

if (import.meta.main && process.env.NODE_ENV !== 'test') {
  main().catch((error: unknown) => {
    console.error('\n❌ TEST FAILED:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
