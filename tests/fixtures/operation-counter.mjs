/**
 * Counts a person's operations the way m2-baseline's 「조작 수 세는 규칙」 does (M4, 2026-12-05): a click, a tap or a
 * shortcut is 1; typing into one field is 1; a needed scroll is 1; waiting is 0.
 *
 * Playwright's `locator.click()` scrolls its target into view by itself, which would hide a needed scroll. So every
 * click here first checks that the target is inside the viewport and inside each clipping ancestor; when it is not, the
 * helper scrolls it into view explicitly and counts that scroll as one more operation.
 *
 * `repeatRuns()` reads REPEAT (default 1). The measurement script asks for 30 runs with at least 29 passing; a tester
 * suite runs once.
 */
export function operationCounter(page) {
  let count = 0;
  const log = [];
  const inView = locator => locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const inside = (box, rect) => rect.bottom > box.top + 1 && rect.top < box.bottom - 1 && rect.right > box.left + 1 && rect.left < box.right - 1;
    if (!inside({top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth}, r)) return false;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX + style.overflowY) && !inside(parent.getBoundingClientRect(), r)) return false;
    }
    return true;
  });
  return {
    get count() { return count; },
    get log() { return [...log]; },
    reset() { count = 0; log.length = 0; },
    /** One click; plus one scroll when the target was not in view. */
    async click(locator, what = '') {
      await locator.waitFor({state: 'visible'});
      if (!(await inView(locator))) {
        count++; log.push(`scroll ${what}`.trim());
        await locator.evaluate(el => el.scrollIntoView({block: 'center', inline: 'nearest'}));
        if (!(await inView(locator))) throw new Error(`${what || 'target'} is still out of view after one scroll`);
      }
      count++; log.push(`click ${what}`.trim());
      await locator.click();
    },
    async press(key, what = key) { count++; log.push(`press ${what}`); await page.keyboard.press(key); },
    /** Reaching a control from the keyboard (Tab to it) counts once, however many Tabs a page needs. */
    async focus(locator, what = '') { count++; log.push(`focus ${what}`.trim()); await locator.focus(); },
    /** Focus + typing into one field counts once. */
    async fill(locator, text, what = '') { count++; log.push(`type ${what}`.trim()); await locator.fill(text); },
  };
}

export function repeatRuns() {
  const n = Number(process.env.REPEAT);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/** 30 runs need 29 passes (MEASUREMENT-SCRIPTS.md); fewer runs need all. */
export function passLine(runs) { return runs >= 30 ? runs - 1 : runs; }
