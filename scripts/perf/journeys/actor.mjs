/**
 * Journey scoring (M6) — the only way a scenario acts on the app (M6-DESIGN §1.3).
 *
 * A scenario receives `actor` (acts) and `probe` (read-only queries), never `page`, so it cannot hide a step behind
 * `el.click()`. Every actor method logs the steps it took; the runner compares that log with what the in-page recorder
 * saw (`count-mismatch` when they differ).
 *
 * - `tap(selector, {send})`: waits (0 steps) until the target is `visibleNow`, enabled and still for two frames. When it is
 *   off screen, or on screen with its centre under a bar pinned to the top/bottom edge, it scrolls with an explicit wheel
 *   burst (1 step per burst — Playwright's auto-scroll would hide it), checks
 *   the centre point hit-tests to the target, then taps by coordinates (touch on the phone, mouse on the desktop).
 * - `type(selector, text)`: taps the field and types — 「focus + input」 = 1.
 * - `press(key, {send})` / `shortcut(combo)`: one key.
 * - `acceptDialog()`: the only way to accept a page dialog (1). Dialogs are recorded and left open by the runner.
 * - `launch({url})`: a cold start opens a new page in the same context (1). `launch({state: 'warm'})` brings the open page
 *   back from the background without reloading it (the fake's `__atzJourneyVisibility.show()`, 1); `launch({state: 'reload'})`
 *   reopens the open page as iOS does after it dropped the WebContent (a reload of the same page, 1).
 * - `waitFor(selector | {watch})`: 0 steps.
 *
 * Send guard: at most `sends` taps/presses marked `{send: true}` per run (default 1). One more throws
 * `harness-replay-blocked` and fails the run. The actor never retries anything; when the result is unknown it simply
 * waits for the end condition and fails if it does not come.
 */

export class HarnessError extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

const WHEEL_GAP_MS = 450; // > the 400 ms burst window: each burst is its own step
const READY_TIMEOUT_MS = 30_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @param {{
 *   surface: 'phone' | 'desktop',
 *   page: () => import('playwright').Page,
 *   newPage: () => Promise<import('playwright').Page>,
 *   mark: (kind: 'launch' | 'notification-tap' | 'dialog-accept', target?: string | null) => void,
 *   pendingDialogs: () => import('playwright').Dialog[],
 *   sends?: number,
 * }} session
 */
export function createActor(session) {
  const log = [];
  let sendsUsed = 0;
  let pendingAction = null;
  const sendsAllowed = session.sends ?? 1;
  const entry = (kind, target, extra = {}) => log.push({kind, target: target ?? null, t: Date.now(), ...extra});
  const guardSend = send => {
    if (!send) return;
    if (sendsUsed >= sendsAllowed) throw new HarnessError('harness-replay-blocked', `send #${sendsUsed + 1} refused (declared ${sendsAllowed})`);
    sendsUsed += 1;
  };
  const testIdOf = selector => /data-testid="([^"]+)"/.exec(selector)?.[1] ?? selector;

  async function state(selector) {
    return session.page().evaluate(sel => window.__atzJourney.targetState(sel), selector);
  }

  /** Wait until the target can be tapped; scroll with explicit wheel bursts when it is off screen. Returns its centre. */
  async function ready(selector) {
    const page = session.page();
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let previous = null;
    let lastWheel = 0;
    let lastPinnedY = null;
    while (Date.now() < deadline) {
      const s = await state(selector);
      if (s.exists && !s.disabled && s.visible) {
        // Still for two frames: the same box after two animation frames.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const again = await state(selector);
        if (again.visible && previous && again.rect.x === s.rect.x && again.rect.y === s.rect.y && again.rect.w === s.rect.w && again.rect.h === s.rect.h) return again;
        previous = again;
        continue;
      }
      previous = null;
      // On screen but its centre is under something pinned to the top or bottom edge (a phone's bottom navigation): a person
      // scrolls it toward the middle. Only near an edge, and only while scrolling still moves it — a dialog over the middle
      // is never scrolled away, and a page that cannot scroll is not wheeled again (each burst is a step).
      const pinned = s.exists && !s.disabled && !s.offscreen && !s.visible && s.rect && s.rect.y !== lastPinnedY
        ? (s.cy > (page.viewportSize()?.height ?? 600) * 0.75 ? 'down' : s.cy < (page.viewportSize()?.height ?? 600) * 0.25 ? 'up' : null) : null;
      if (pinned) lastPinnedY = s.rect.y;
      if (s.exists && !s.disabled && (s.offscreen || pinned)) {
        const wait = WHEEL_GAP_MS - (Date.now() - lastWheel);
        if (wait > 0) await sleep(wait);
        const viewport = page.viewportSize() ?? {width: 800, height: 600};
        await page.mouse.move(viewport.width / 2, viewport.height / 2);
        await page.mouse.wheel(0, Math.round(s.scrollBy));
        lastWheel = Date.now();
        entry('scroll', testIdOf(selector));
        await sleep(WHEEL_GAP_MS);
        continue;
      }
      await sleep(50);
    }
    throw new HarnessError('target-not-ready', `not tappable within ${READY_TIMEOUT_MS} ms: ${testIdOf(selector)}`);
  }

  async function hit(selector, point) {
    const page = session.page();
    if (!await page.evaluate(([sel, x, y]) => window.__atzJourney.topmostAt(sel, x, y), [selector, point.cx, point.cy])) {
      throw new HarnessError('target-covered', `another element covers ${testIdOf(selector)}`);
    }
    const action = session.surface === 'phone' ? page.touchscreen.tap(point.cx, point.cy) : page.mouse.click(point.cx, point.cy);
    // A page dialog opened by this tap blocks the input call until the dialog is handled; the dialog stays open for the
    // scenario to accept explicitly. So stop waiting when one appears and finish the call after acceptDialog().
    let finished = false;
    const dialogShown = (async () => {
      while (!finished) { if (session.pendingDialogs().length) return 'dialog'; await sleep(20); }
      return 'done';
    })();
    try {
      const outcome = await Promise.race([action.then(() => 'done'), dialogShown]);
      if (outcome === 'dialog') pendingAction = action.catch(() => {});
    } finally { finished = true; }
  }

  const actor = {
    async launch({url, state = 'cold'} = {}) {
      if (state !== 'cold' && state !== 'warm' && state !== 'reload') throw new HarnessError('harness-error', `unknown launch state: ${state}`);
      if (state === 'warm' && !await session.page().evaluate(() => !!window.__atzJourneyVisibility)) {
        throw new HarnessError('target-not-ready', 'a warm launch needs the fake\'s visibility hook');
      }
      session.mark('launch');
      entry('launch', null);
      if (state === 'warm') { await session.page().evaluate(() => window.__atzJourneyVisibility.show()); return; }
      if (state === 'reload') { await session.page().reload(); return; }
      const page = await session.newPage();
      await page.goto(url);
    },
    async tap(selector, {send = false} = {}) {
      guardSend(send);
      const point = await ready(selector);
      entry('tap', testIdOf(selector), send ? {send: true} : {});
      await hit(selector, point);
    },
    async type(selector, text) {
      const point = await ready(selector);
      entry('type', testIdOf(selector));
      await hit(selector, point);
      await session.page().keyboard.type(text);
    },
    async press(key, {send = false} = {}) {
      guardSend(send);
      const shortcut = /(^|\+)(Meta|Control|Alt)\+/.test(key);
      entry(shortcut ? 'shortcut' : 'key', null, send ? {send: true} : {});
      await session.page().keyboard.press(key);
    },
    async shortcut(combo) {
      entry('shortcut', null);
      await session.page().keyboard.press(combo);
    },
    async acceptDialog({timeoutMs = 5_000} = {}) {
      const deadline = Date.now() + timeoutMs;
      while (!session.pendingDialogs().length) {
        if (Date.now() > deadline) throw new HarnessError('no-dialog', 'acceptDialog: no dialog is open');
        await sleep(20);
      }
      const dialog = session.pendingDialogs()[0];
      session.mark('dialog-accept');
      entry('dialog', null);
      await dialog.accept();
      if (pendingAction) { await pendingAction; pendingAction = null; }
    },
    async waitFor(selector, {timeoutMs = 30_000} = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const s = await state(selector);
        if (s.exists && s.visible) return;
        await sleep(50);
      }
      throw new HarnessError('wait-timeout', `not visible within ${timeoutMs} ms: ${testIdOf(selector)}`);
    },
  };

  const probe = {
    text: selector => session.page().evaluate(sel => document.querySelector(sel)?.textContent ?? null, selector),
    count: selector => session.page().evaluate(sel => document.querySelectorAll(sel).length, selector),
    visible: selector => session.page().evaluate(sel => window.__atzJourney.visibleNow(document.querySelector(sel)), selector),
    attr: (selector, name) => session.page().evaluate(([sel, n]) => document.querySelector(sel)?.getAttribute(n) ?? null, [selector, name]),
  };

  return {actor: Object.freeze(actor), probe: Object.freeze(probe), log, sendsUsed: () => sendsUsed};
}
