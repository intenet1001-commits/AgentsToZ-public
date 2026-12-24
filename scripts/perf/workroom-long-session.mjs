/**
 * (F) 워크룸 긴 세션 — Mac 패널과 휴대폰 세션 화면이 5만 줄 넘는 빠른 출력을 받아도 버티는가.
 *
 * 실제 AiTerminalPanel(프로덕션 번들, scripts/perf/workroom-long-session/)을 Chromium에 띄우고, 터미널 요청은 Playwright가
 * 가짜 호스트(scripts/perf/workroomLongSessionHost.ts — 사이드카와 같은 보관·쪽 나누기·스냅샷)로 답한다. 3001·CLI·네트워크 없음.
 * 정적 파일은 Bun.serve(빈 포트, 127.0.0.1)로 준다 — Vite 개발 서버를 띄우지 않는다.
 *
 * 한 표본:
 *   1. 세션을 열고 첫 화면을 기다린다.
 *   2. 출력: `bursts`번 × `lines`줄을 `intervalMs`마다 호스트에 붙인다(묶음마다 상태줄 다시 그리기). 끝에 표식 한 줄.
 *   3. 표식이 패널의 xterm 버퍼에 보일 때까지: rAF 프레임 간격, Long Task, xterm write→콜백(조각 처리 시간),
 *      보관 범위를 넘어 처음부터 다시 그린 횟수를 모은다.
 *   4. 강제 GC 뒤 JS 힙·DOM 노드 수.
 *   5. 다시 열기: 패널을 숨겼다 보이면(같은 세션을 다시 연 것과 같다 — 읽기 커서 0부터) 표식이 보일 때까지.
 *
 * 사용: bun scripts/perf/workroom-long-session.mjs <빌드 dir> [samples] [--surface desktop,phone] [--lines 100] [--bursts 500]
 *        [--interval 20] [--profile <dir>]  → 표준 출력 마지막 줄에 JSON.
 * 빌드: ./node_modules/.bin/vite build --config scripts/perf/workroom-long-session/vite.config.ts --outDir <dir>
 * (보통은 `bun run perf:baseline -- --only longsession`이 빌드와 함께 부른다.)
 */
import {chromium} from 'playwright';
import {join, resolve} from 'node:path';
import {mkdirSync, writeFileSync} from 'node:fs';
import {LongSessionHost, longSessionBurst, longSessionEndMarker} from './workroomLongSessionHost.ts';
import {workroomBackgroundResponse} from '../../tests/fixtures/workroom-runtime-background-mocks.mjs';

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const positional = argv.filter((value, i) => !value.startsWith('--') && !argv[i - 1]?.startsWith('--'));
const dist = positional[0] ? resolve(positional[0]) : null;
if (!dist) throw new Error('Pass the harness build directory');
const samples = Number(positional[1] ?? 3);
const surfaces = flag('--surface', 'desktop,phone').split(',');
const LINES = Number(flag('--lines', 100)), BURSTS = Number(flag('--bursts', 500)), INTERVAL = Number(flag('--interval', 20));
const profileDir = flag('--profile', '');
if (profileDir) mkdirSync(profileDir, {recursive: true});

const SURFACES = {
  desktop: {remote: false, viewport: {width: 1440, height: 900}, mobile: false, session: {cols: 160, rows: 40}},
  phone: {remote: true, viewport: {width: 390, height: 844}, mobile: true, session: {cols: 100, rows: 28}},
};

const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  fetch: req => {
    const path = new URL(req.url).pathname;
    const file = Bun.file(join(dist, path === '/' ? 'index.html' : path));
    return file.size ? new Response(file) : new Response('not found', {status: 404});
  },
});

const MONITOR = () => {
  const perf = {frames: [], longtasks: [], markerAt: null, marker: ''};
  window.__perfLong = perf;
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) perf.longtasks.push({start: e.startTime, duration: e.duration}); }).observe({type: 'longtask', buffered: true}); } catch {}
  let last = performance.now();
  const frame = t => { perf.frames.push([t, t - last]); last = t; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  // The end marker: the panel's own xterm (its last rows) or, on a phone, the reading view.
  setInterval(() => {
    if (!perf.marker || perf.markerAt !== null) return;
    const term = window.__long?.terminal;
    const buffer = term?.buffer?.active;
    let seen = false;
    if (buffer) for (let y = Math.max(0, buffer.length - 60); y < buffer.length && !seen; y++) seen = !!buffer.getLine(y)?.translateToString(true).includes(perf.marker);
    if (seen) perf.markerAt = performance.now();
  }, 20);
};

const pct = (values, ratio) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * ratio) - 1))] : 0; };

async function runOne(browser, surfaceName, index) {
  const surface = SURFACES[surfaceName];
  const run = `${surfaceName}_${index}_${Date.now().toString(36)}`;
  const session = {id: `long-session-${run}`.replace(/[^A-Za-z0-9_-]/g, '_'), targetId: 'long-session-project', agent: 'claude', state: 'running',
    createdAt: new Date().toISOString(), exitCode: null, ...surface.session};
  const host = new LongSessionHost(surface.session.cols, surface.session.rows);
  host.append('\x1b[1m> 긴 세션 성능 측정을 시작합니다.\x1b[0m\r\n');
  const context = await browser.newContext({viewport: surface.viewport, deviceScaleFactor: 2, isMobile: surface.mobile, hasTouch: surface.mobile, serviceWorkers: 'block'});
  await context.addInitScript(MONITOR);
  const page = await context.newPage();
  const errors = [], unknown = new Set();
  page.on('pageerror', error => errors.push(error.message));
  let truncatedResets = 0, reads = 0;
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
    const background = workroomBackgroundResponse(url.pathname, request.method(), body);
    if (background) return route.fulfill({json: background});
    if (url.pathname.endsWith('/targets')) return route.fulfill({json: {targets: [{targetId: session.targetId, label: '긴 세션 성능 프로젝트'}], complete: true, protocolVersion: 'agentstoz-tasks-v2'}});
    if (url.pathname.endsWith('/access')) return route.fulfill({json: {connections: []}});
    if (url.pathname.endsWith('/memory')) return route.fulfill({json: {jobs: []}});
    if (url.pathname !== '/api/agent-runtime/terminals') { unknown.add(url.pathname); return route.fulfill({status: 503, json: {error: 'fixture blocked'}}); }
    if (body.operation === 'list') return route.fulfill({json: {sessions: [session]}});
    if (body.operation === 'read') {
      reads++;
      const page = await host.read(body.after ?? 0, !!body.snapshot);
      if (page.truncated && !body.snapshot && (body.after ?? 0) > 0) truncatedResets++;
      return route.fulfill({json: {session: {...session, ...page.size}, chunks: page.chunks, nextCursor: page.nextCursor, hasMore: page.hasMore, truncated: page.truncated}});
    }
    if (body.operation === 'workspace') {
      if (body.workspace?.action === 'workroom.status') return route.fulfill({json: {kind: 'workspace', action: 'workroom.status', workroom: {sessionId: session.id, initialized: true, lastSavedAt: null,
        context: {usedPercent: null, observedAt: null, source: 'unavailable'}, save: {requestId: null, state: 'idle', localSaved: false, backupSaved: false, message: ''}}}});
      return route.fulfill({status: 400, json: {error: '모바일 작업 요청 형식이 올바르지 않습니다.'}});
    }
    if (body.operation === 'accounts') return route.fulfill({json: {accounts: {agent: 'claude', selectedAccountId: 'host-default', items: [{id: 'host-default', agent: 'claude', label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'}]}}});
    return route.fulfill({json: {session}});
  });
  const cdp = await context.newCDPSession(page);
  const query = new URLSearchParams({remote: surface.remote ? '1' : '0', session: JSON.stringify(session)});
  await page.goto(`http://127.0.0.1:${server.port}/?${query}`);
  await page.waitForFunction(() => window.__long?.terminal?.buffer?.active?.getLine(0)?.translateToString(true).includes('긴 세션'), null, {timeout: 20_000});
  await page.waitForTimeout(500);

  const marker = longSessionEndMarker(run);
  if (profileDir) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', {interval: 200}); await cdp.send('Profiler.start'); }
  const streamStart = await page.evaluate(m => { window.__long.writes.screen.length = 0; window.__long.writes.reading.length = 0; window.__perfLong.marker = m; return performance.now(); }, marker);
  await new Promise(done => {
    let burst = 0;
    const timer = setInterval(() => {
      host.append(longSessionBurst(burst++, LINES));
      if (burst < BURSTS) return;
      clearInterval(timer); host.append(`\r\x1b[2K${marker}\r\n› `); done();
    }, INTERVAL);
  });
  const streamEnd = await page.evaluate(() => performance.now());
  await page.waitForFunction(() => window.__perfLong.markerAt !== null, null, {timeout: 180_000, polling: 100});
  if (profileDir) { const {profile} = await cdp.send('Profiler.stop'); writeFileSync(join(profileDir, `${run}.cpuprofile`), JSON.stringify(profile)); }
  const stream = await page.evaluate(([from]) => {
    const p = window.__perfLong, to = p.markerAt;
    return {markerAt: to, frames: p.frames.filter(([t]) => t > from && t <= to).map(([, d]) => d),
      longtasks: p.longtasks.filter(t => t.start >= from && t.start <= to), screen: [...window.__long.writes.screen], reading: [...window.__long.writes.reading],
      readable: document.querySelector('[data-testid="workroom-readable-screen"]')?.textContent?.length ?? null};
  }, [streamStart]);
  await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(300);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const dom = await page.evaluate(() => document.getElementsByTagName('*').length);

  // Reopen: hide, then show again — the panel builds a new terminal and reads from cursor 0 (the phone takes a snapshot).
  await page.evaluate(() => window.__long.setVisible(false));
  await page.waitForTimeout(400);
  const reopenStart = await page.evaluate(m => { window.__perfLong.markerAt = null; window.__perfLong.marker = m; window.__long.terminal = null; window.__long.setVisible(true); return performance.now(); }, marker);
  await page.waitForFunction(() => window.__perfLong.markerAt !== null, null, {timeout: 120_000, polling: 50});
  const reopenAt = await page.evaluate(() => window.__perfLong.markerAt);
  await context.close();
  host.dispose();
  const frameTimes = stream.frames;
  return {
    surface: surfaceName,
    lines: LINES * BURSTS, bytes: host.next * 1024,
    catchUpMs: stream.markerAt - streamEnd,
    streamMs: streamEnd - streamStart,
    frameP95: pct(frameTimes, 0.95), frameMax: Math.max(0, ...frameTimes), slowFrames: frameTimes.filter(d => d > 50).length,
    longTaskCount: stream.longtasks.length, longTaskTotal: stream.longtasks.reduce((s, t) => s + t.duration, 0), longTaskMax: stream.longtasks.reduce((m, t) => Math.max(m, t.duration), 0),
    chunkP95: pct(stream.screen, 0.95), chunkCount: stream.screen.length, readingChunkP95: stream.reading.length ? pct(stream.reading, 0.95) : null,
    heapMB: heap.usedSize / 1048576, domNodes: dom,
    reopenFirstFrameMs: reopenAt - reopenStart,
    reads, truncatedResets, errors, unknown: [...unknown],
  };
}

const out = [];
const browser = await chromium.launch();
try {
  for (const surfaceName of surfaces) {
    if (!SURFACES[surfaceName]) throw new Error(`unknown surface ${surfaceName}`);
    await runOne(browser, surfaceName, -1); // 첫 실행은 데우기(버림)
    for (let i = 0; i < samples; i++) {
      const result = await runOne(browser, surfaceName, i);
      console.error(`[perf] ${surfaceName} #${i}: ${JSON.stringify(result)}`);
      out.push(result);
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}
console.log(JSON.stringify({lines: LINES * BURSTS, intervalMs: INTERVAL, bursts: BURSTS, results: out}));
