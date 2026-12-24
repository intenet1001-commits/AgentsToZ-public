/**
 * Desktop Workroom visual calm (wr-type, 2026-12-01): one three-step type scale, one title bar in the main-app dialog,
 * and a 4pt rhythm across header, rail, footer and browser bar.
 *
 * Measures, on the real production bundle at 1280×800 and 1000×700 (Chromium, dark theme, pointer:fine):
 *  - the pop-out Workroom (rail layout): the distinct font sizes and text colours of everything a person reads outside
 *    the terminal canvas, and that no text is smaller than the meta step;
 *  - the main-app 「대화 세션」 dialog (WorkroomSessionDirectory's <dialog>, opened here through the window-blocked
 *    fallback so the real App shell owns it): how many title bars stack above the terminal;
 *  - the 4pt rhythm: header, rail rows, footer and composer heights are multiples of 4.
 *
 * Isolated: a Vite build plus the rail fixture's synthetic APIs (tests/fixtures/workroom-rail-fixture.mjs) — no 3001, no
 * Supabase, no CLI. Screenshots go to WORKROOM_TYPE_EVIDENCE_DIR when set; WORKROOM_TYPE_REPORT=1 only prints the
 * measurements (for a before/after comparison on an older build) and asserts nothing.
 *   ./node_modules/.bin/vite build --outDir <dir> && bun tests/workroom-type-scale.e2e.mjs <dir>
 */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {S, SESSIONS, POPOUT, serveDist, openFixture} from './fixtures/workroom-rail-fixture.mjs';

const dist = process.argv[2];
if (!dist) throw new Error('usage: bun tests/workroom-type-scale.e2e.mjs <vite build dir>');
const evidence = process.env.WORKROOM_TYPE_EVIDENCE_DIR;
const reportOnly = process.env.WORKROOM_TYPE_REPORT === '1';
const tag = process.env.WORKROOM_TYPE_TAG || 'after';
const server = serveDist(dist);
const browser = await chromium.launch();
let failed = 0;
const check = async (name, run) => {
  if (reportOnly) { try { await run(); } catch (error) { console.log(`(report) ${name}: ${error instanceof Error ? error.message : error}`); } return; }
  try { await run(); console.log(`ok  ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n     ${error instanceof Error ? error.message : error}`); }
};
const until = async (probe, message, timeout = 10_000) => {
  const end = Date.now() + timeout;
  for (;;) { if (await probe()) return; if (Date.now() > end) throw new Error(message); await new Promise(r => setTimeout(r, 100)); }
};

/**
 * Every visible piece of text a person reads inside `root` (the terminal canvas and screen-reader-only text excluded):
 * its font size, weight and colour. Text is a non-blank text node or a form control's value/placeholder.
 */
const typeInventory = (page, root) => page.evaluate(rootSelector => {
  const root = document.querySelector(rootSelector);
  if (!root) return null;
  const out = [];
  const visible = el => {
    if (el.closest('.xterm, .wb-sr-only, .sr-only, [aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    // A 1px clip is screen-reader text.
    const cs = getComputedStyle(el);
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || (cs.position === 'absolute' && r.width <= 2 && r.height <= 2)) return false;
    return el.checkVisibility ? el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) : true;
  };
  const add = (el, text) => {
    const cs = getComputedStyle(el);
    out.push({size: cs.fontSize, weight: cs.fontWeight, color: cs.color, family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      text: text.trim().slice(0, 32), cls: String(el.className).split(' ').slice(0, 2).join('.'), testid: el.closest('[data-testid]')?.getAttribute('data-testid') ?? ''});
  };
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el || !visible(el)) continue;
    // Only text that actually lays out (a closed <details> keeps its contents in the DOM).
    const range = document.createRange(); range.selectNodeContents(node);
    if (![...range.getClientRects()].some(r => r.width > 0 && r.height > 0)) continue;
    add(el, node.textContent);
  }
  for (const el of root.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select')) {
    if (!visible(el) || el.closest('.xterm')) continue;
    const text = el.value || el.getAttribute('placeholder') || '';
    if (text.trim()) add(el, text);
  }
  return out;
}, root);

const summarize = items => {
  const sizes = [...new Set(items.map(i => i.size))].sort((a, b) => parseFloat(a) - parseFloat(b));
  const colors = [...new Set(items.map(i => i.color))];
  return {sizes, colors, count: items.length};
};

/** The bars stacked above the terminal canvas that a person reads as a window's or a session's title. */
const titleBars = page => page.evaluate(() => {
  const dialog = document.querySelector('dialog.workroom-session-dialog[open]');
  if (!dialog) return null;
  const xterm = dialog.querySelector('.xterm-screen, .xterm')?.getBoundingClientRect();
  const candidates = ['.workroom-session-dialog-header', '.ai-terminal-panel > .ai-terminal-head', '.ai-terminal-current', '.ai-terminal-session-head'];
  const bars = [];
  for (const selector of candidates) for (const el of dialog.querySelectorAll(selector)) {
    if (!el.getClientRects().length) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (r.height < 4 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (xterm && r.top >= xterm.top) continue;
    bars.push({selector, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 60)});
  }
  // A bar is a horizontal band: elements whose vertical extents overlap read as one bar.
  const bands = [];
  for (const bar of [...bars].sort((a, b) => a.top - b.top)) {
    const band = bands.find(b => bar.top < b.bottom - 2 && bar.bottom > b.top + 2);
    if (band) { band.bottom = Math.max(band.bottom, bar.bottom); band.parts.push(bar); } else bands.push({top: bar.top, bottom: bar.bottom, parts: [bar]});
  }
  return {bars: bands.map(b => ({top: b.top, height: b.bottom - b.top, text: b.parts.map(p => p.text).join(' | '), selectors: b.parts.map(p => p.selector)})), terminalTop: xterm ? Math.round(xterm.top) : null};
});

const SCALE = ['12px', '13px', '15px'];

async function popout(width, height) {
  const opened = await openFixture(browser, server, {width, height, theme: 'dark', path: POPOUT});
  const {page} = opened;
  await page.getByTestId('ai-terminal-panel').waitFor({timeout: 20_000});
  await page.locator('.xterm-rows').first().waitFor({timeout: 10_000});
  await until(async () => (await page.locator('.ai-terminal-panel--rail').count()) === 1, `No rail layout at ${width}×${height}`);
  await page.waitForTimeout(600);
  return opened;
}

async function mainDialog(width, height) {
  const opened = await openFixture(browser, server, {width, height, theme: 'dark', path: '/'});
  const {page, context} = opened;
  // The web build opens a session in a window; a blocked window falls back to the main-app dialog (the same shell a
  // community Mac's session opens in).
  await page.evaluate(() => { window.open = () => null; });
  await page.locator('#tab-terminal').click({timeout: 20_000});
  const row = page.locator(`[data-session-key$=":${S.c}"]`).first();
  await row.waitFor({timeout: 20_000});
  await row.click();
  await page.locator('dialog.workroom-session-dialog[open]').waitFor({timeout: 15_000});
  await page.locator('dialog.workroom-session-dialog .xterm-rows').first().waitFor({timeout: 15_000});
  await page.waitForTimeout(800);
  return {page, context};
}

const report = {};
try {
  for (const [width, height] of [[1280, 800], [1000, 700]]) {
    {
      const {page, context} = await popout(width, height);
      try {
        if (evidence) await page.screenshot({path: `${evidence}/${tag}-popout-${width}.png`, animations: 'disabled'});
        const items = await typeInventory(page, '#root');
        const sum = summarize(items);
        report[`popout-${width}`] = sum;
        console.log(`popout ${width}×${height}: ${sum.sizes.length} sizes ${JSON.stringify(sum.sizes)}, ${sum.colors.length} colours`);
        if (process.env.WORKROOM_TYPE_DEBUG) for (const i of items) console.log('   ', i.size, i.weight, i.color, i.cls, i.testid, '|', i.text);
        await check(`${width}×${height} pop-out: every text size is one of the three steps ${SCALE.join('/')}`, async () => {
          const stray = items.filter(i => !SCALE.includes(i.size));
          assert.deepEqual(stray.map(i => `${i.size} ${i.testid || i.cls} «${i.text}»`), []);
        });
        await check(`${width}×${height} pop-out: at most four text colours (ink, muted, warn, on-accent) — no second gray`, async () => {
          assert.ok(sum.colors.length <= 4, `colours: ${sum.colors.join(' | ')}`);
        });
        await check(`${width}×${height} pop-out: header, rail rows, footer and composer sit on the 4pt grid`, async () => {
          const boxes = await page.evaluate(() => Object.fromEntries([
            ['header', '.ai-terminal-current'], ['rail-row', '.ai-terminal-panel--rail .ai-terminal-tab'], ['footer', '.workroom-session-footer'],
            ['composer', '.ai-terminal-panel--rail .ai-terminal-command-field'],
          ].map(([name, sel]) => { const e = document.querySelector(sel); return [name, e && e.getClientRects().length ? e.getBoundingClientRect().height : null]; })));
          const off = Object.entries(boxes).filter(([, h]) => h != null && Math.abs(h / 4 - Math.round(h / 4)) > 0.05);
          assert.deepEqual(off, [], JSON.stringify(boxes));
        });
        // The browser view (ux-c's bar and empty first screen) on the same scale.
        await page.getByTestId('workroom-browser-only').click();
        await page.waitForTimeout(800);
        if (evidence) await page.screenshot({path: `${evidence}/${tag}-browser-${width}.png`, animations: 'disabled'});
        const browserItems = await typeInventory(page, '#root');
        const browserSum = summarize(browserItems);
        report[`browser-${width}`] = browserSum;
        console.log(`browser view ${width}×${height}: ${browserSum.sizes.length} sizes ${JSON.stringify(browserSum.sizes)}, ${browserSum.colors.length} colours`);
        if (process.env.WORKROOM_TYPE_DEBUG) for (const i of browserItems) console.log('   ', i.size, i.weight, i.color, i.cls, i.testid, '|', i.text);
        await check(`${width}×${height} browser view: the request box, not 「보내기」, takes the composer's width`, async () => {
          const widths = await page.evaluate(() => {
            const field = document.querySelector('.ai-terminal-panel--rail .ai-terminal-command-field');
            const w = sel => field?.querySelector(sel)?.getBoundingClientRect().width ?? 0;
            return {field: field?.getBoundingClientRect().width ?? 0, textarea: w('textarea'), send: w('.ai-terminal-start')};
          });
          assert.ok(widths.textarea > widths.field * 0.6 && widths.send < 160, JSON.stringify(widths));
        });
        await check(`${width}×${height} browser view: every text size is one of the three steps`, async () => {
          const stray = browserItems.filter(i => !SCALE.includes(i.size));
          assert.deepEqual(stray.map(i => `${i.size} ${i.testid || i.cls} «${i.text}»`), []);
        });
      } finally { await context.close(); }
    }
    {
      const {page, context} = await mainDialog(width, height);
      try {
        if (evidence) await page.screenshot({path: `${evidence}/${tag}-dialog-${width}.png`, animations: 'disabled'});
        const bars = await titleBars(page);
        const items = await typeInventory(page, 'dialog.workroom-session-dialog[open]');
        const sum = summarize(items);
        report[`dialog-${width}`] = {...sum, titleBars: bars.bars.length, bars: bars.bars};
        console.log(`dialog ${width}×${height}: terminal top ${bars.terminalTop}px, ${bars.bars.length} title bars ${JSON.stringify(bars.bars)}; ${sum.sizes.length} sizes ${JSON.stringify(sum.sizes)}, ${sum.colors.length} colours`);
        if (process.env.WORKROOM_TYPE_DEBUG) for (const i of items) console.log('   ', i.size, i.weight, i.color, i.cls, i.testid, '|', i.text);
        await check(`${width}×${height} dialog: one title bar above the terminal`, async () => {
          assert.equal(bars.bars.length, 1, JSON.stringify(bars.bars));
        });
        await check(`${width}×${height} dialog: the one bar names the session, its device, and closes the dialog`, async () => {
          const close = page.getByTestId('session-directory-dialog-close');
          assert.equal(await close.isVisible(), true);
          assert.equal(await page.locator('.ai-terminal-current [data-testid="session-directory-dialog-close"]').count(), 1, 'the × lives in the session header');
          assert.match(bars.bars[0]?.text ?? '', /ShadowLoop/);
          assert.match(await page.getByTestId('session-directory-dialog-headbar').textContent(), /\S/);
          // Its terminal starts higher than under the old three bars.
          // (before wr-type: 269px at 1280×800, 265px at 1000×700, under the fallback's notice line).
          assert.ok(bars.terminalTop <= (height === 800 ? 210 : 206), `terminal starts at ${bars.terminalTop}px`);
          await close.click();
          await page.locator('dialog.workroom-session-dialog[open]').waitFor({state: 'detached', timeout: 5000}).catch(async () => {
            assert.equal(await page.locator('dialog.workroom-session-dialog[open]').count(), 0, 'the × closes the dialog');
          });
        });
        await check(`${width}×${height} dialog: every text size is one of the three steps`, async () => {
          const stray = items.filter(i => !SCALE.includes(i.size));
          assert.deepEqual(stray.map(i => `${i.size} ${i.testid || i.cls} «${i.text}»`), []);
        });
      } finally { await context.close(); }
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}
if (process.env.WORKROOM_TYPE_JSON) await Bun.write(process.env.WORKROOM_TYPE_JSON, JSON.stringify(report, null, 2));
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log(reportOnly ? 'report only' : 'all passed');
