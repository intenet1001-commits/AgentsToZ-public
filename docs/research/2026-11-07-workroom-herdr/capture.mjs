/**
 * 워크룸 Herdr식 정리(2026-11-07)의 전후 스크린샷 — 대화 세션 목록 + 워크룸 창(팝아웃).
 *
 * docs/research/2026-11-06-herdr-design-study/capture.mjs 와 같은 격리 방식이다. 격리된 Vite 빌드와
 * 합성 API만 쓰고, 실사용 사이드카(3001)·Supabase·CLI에는 닿지 않는다. 동작은 검사하지 않고 찍기만 한다.
 *
 * 사용:
 *   ./node_modules/.bin/vite build --outDir <dir>
 *   bun docs/research/2026-11-07-workroom-herdr/capture.mjs <dir> <before|after> [outDir]
 * 결과: <outDir>/<label>-<popout|directory>-<gray|dark>-<width>.png, metrics-<label>.json
 */
import {chromium} from 'playwright';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, writeFileSync} from 'node:fs';
import {S, serveDist, openFixture, POPOUT} from '../../../tests/fixtures/workroom-rail-fixture.mjs';

const [dist, label, outArg] = process.argv.slice(2);
if (!dist || !label) throw new Error('usage: capture.mjs <dist> <label> [outDir]');
const outDir = outArg ?? dirname(fileURLToPath(import.meta.url));
mkdirSync(outDir, {recursive: true});

function metrics(page) {
  return page.evaluate(() => {
    const visible = el => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    const panel = document.querySelector('[data-testid="ai-terminal-panel"]');
    const screen = document.querySelector('.ai-terminal-screen, .xterm');
    const sizes = new Set();
    const colors = new Set();
    let buttons = 0;
    for (const el of (panel ?? document.body).querySelectorAll('*')) {
      if (!visible(el)) continue;
      if (el.matches('button, [role="tab"], select')) buttons++;
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      if (el.closest('.xterm')) continue;
      const cs = getComputedStyle(el);
      sizes.add(parseFloat(cs.fontSize));
      colors.add(cs.color);
    }
    const sr = screen?.getBoundingClientRect();
    return {
      viewport: [innerWidth, innerHeight],
      terminal: sr ? {top: Math.round(sr.top), height: Math.round(sr.height), width: Math.round(sr.width), share: Math.round(100 * sr.width * sr.height / (innerWidth * innerHeight))} : null,
      visibleButtons: buttons,
      fontSizes: [...sizes].sort((a, b) => a - b),
      textColors: colors.size,
      scrollWidth: document.documentElement.scrollWidth,
      // How far the panel itself scrolls: content that does not fit the window.
      panelOverflow: panel ? Math.max(0, panel.scrollHeight - panel.clientHeight) : null,
    };
  });
}

const server = serveDist(dist);
const unmocked = new Set();
const open = (browser, options) => openFixture(browser, server, {...options, unmocked});
const browser = await chromium.launch();
const report = {};
try {
  for (const theme of ['gray', 'dark']) {
    for (const [width, height] of [[1280, 820], [900, 760]]) {
      const {page, context} = await open(browser, {width, height, theme, path: POPOUT});
      const key = `popout-${theme}-${width}`;
      try { await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20000}); await page.locator('.xterm-rows').first().waitFor({timeout: 10000}); }
      catch (e) { await page.screenshot({path: join(outDir, `failed-${key}.png`)}); throw e; }
      await page.waitForTimeout(1800);
      await page.mouse.move(width - 4, height - 4);
      await page.screenshot({path: join(outDir, `${label}-${key}.png`)});
      report[key] = await metrics(page);
      await context.close();
    }
    {
      const width = 1440, height = 900;
      const {page, context} = await open(browser, {width, height, theme, path: '/'});
      const key = `directory-${theme}-${width}`;
      try {
        await page.locator('#tab-terminal').waitFor({timeout: 20000});
        await page.locator('#tab-terminal').click();
        await page.getByTestId('session-directory-live').waitFor({timeout: 15000});
      } catch (e) { await page.screenshot({path: join(outDir, `failed-${key}.png`)}); throw e; }
      await page.waitForTimeout(1200);
      await page.mouse.move(width - 4, height - 4);
      await page.screenshot({path: join(outDir, `${label}-${key}.png`)});
      report[key] = await page.evaluate(() => ({rows: [...document.querySelectorAll('[data-testid="session-directory-row"]')].map(r => Math.round(r.getBoundingClientRect().height)), firstRowTop: Math.round(document.querySelector('[data-testid="session-directory-row"]')?.getBoundingClientRect().top ?? -1)}));
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}
report.unmocked = [...unmocked].sort();
writeFileSync(join(outDir, `metrics-${label}.json`), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 1));
