/*
 * Journey scoring (M6) — in-page recorder, added with `context.addInitScript({path})` to every page of a run's context.
 *
 * - Records trusted and untrusted input events at window capture: pointerdown/up, click, touchstart/end, keydown,
 *   beforeinput, input, wheel. Each carries a gesture id that survives a target re-render, the target's test id,
 *   aria-label, tag and whether it is a text field. The character typed is never recorded (`key: 'printable'`), nor any
 *   input value.
 * - `visibleNow(el)`: the one definition of 「visible」 used by the actor's tap readiness, the end condition and the first
 *   meaningful screen (M6-DESIGN §1.3): ≥50% of the box in the viewport, the box centre hit-tests to the element (or a
 *   descendant), and no aria-hidden/inert/hidden, visibility visible, opacity > 0 on it or its ancestors.
 * - Watches: named conditions (selector + optional attribute/text/count) evaluated on every mutation and animation frame.
 *   Each change of truth is an edge `{t, value}`. Times are epoch ms (`performance.timeOrigin + performance.now()`).
 * - Everything is streamed to the runner through the `__atzJourneyEmit` binding, so a page that closes loses nothing.
 */
(() => {
  // A window the page opens (window.open, same origin) keeps its initial about:blank Window when it loads its URL, so this
  // runs twice on one window. The event listeners on `window` carry over; the watch loop (observer + animation frames)
  // belonged to the replaced document and is gone, so it is started again on the new one — or the end condition of a
  // journey that ends in such a window (⑦b-main: ⌘J opens the Workroom window) is never seen.
  if (window.__atzJourney) { window.__atzJourney.rebind(); return; }
  const now = () => performance.timeOrigin + performance.now();
  const emit = (kind, payload) => {
    try { const send = window.__atzJourneyEmit; if (typeof send === 'function') send(kind, payload); } catch {}
  };

  // ───── targets ─────
  const fieldKeys = new WeakMap();
  let nextField = 0;
  const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color', 'image', 'hidden']);
  const isEditable = el => !!el && el.nodeType === 1 && (el.isContentEditable || el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT' && !NON_TEXT_INPUTS.has(String(el.type || '').toLowerCase())));
  const elementOf = target => (target && target.nodeType === 1 ? target : (target && target.parentElement) || null);
  const summary = target => {
    const el = elementOf(target);
    if (!el) return {testId: null, ariaLabel: null, tag: 'document', editable: false, field: null};
    const withId = el.closest('[data-testid]');
    const testId = withId ? withId.getAttribute('data-testid') : null;
    const labelled = el.closest('[aria-label]');
    const ariaLabel = labelled ? String(labelled.getAttribute('aria-label') || '').slice(0, 60) : null;
    const editable = isEditable(el);
    let field = null;
    if (editable) {
      const own = el.getAttribute('data-testid');
      if (own) field = own;
      else { if (!fieldKeys.has(el)) fieldKeys.set(el, `field-${++nextField}`); field = fieldKeys.get(el); }
    }
    return {testId, ariaLabel, tag: el.tagName.toLowerCase(), editable, field};
  };
  const mods = e => ({meta: !!e.metaKey, ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey});

  // ───── gestures ─────
  let seq = 0;
  const touches = new Map(); // touch identifier → {id, t, claimed}
  const pointers = new Map(); // pointerId → gesture id
  // WebKit fires pointerdown(touch) before touchstart, Chromium the other way round: whichever comes second joins the first.
  const touchPointers = []; // {id, t, linked} for touch-type pointerdowns not yet matched to a touchstart
  let lastEnded = null; // {id, t}
  const GESTURE_MS = 800;

  const record = (kind, e, extra) => emit('event', {kind, t: now(), trusted: !!e.isTrusted, target: summary(e.target), ...extra});

  window.addEventListener('touchstart', e => {
    let first = null;
    const t = now();
    for (const touch of Array.from(e.changedTouches || [])) {
      const earlier = touchPointers.find(g => !g.linked && t - g.t < 200);
      const id = earlier ? earlier.id : `t${++seq}`;
      if (earlier) earlier.linked = true;
      touches.set(touch.identifier, {id, t, claimed: !!earlier});
      if (!first) first = id;
    }
    record('touchstart', e, {gesture: first});
  }, {capture: true, passive: true});

  window.addEventListener('pointerdown', e => {
    let id = null;
    if (e.pointerType === 'touch') {
      const t = now();
      for (const g of touches.values()) if (!g.claimed && t - g.t < 200) { g.claimed = true; id = g.id; break; }
    }
    if (!id) {
      id = `p${++seq}`;
      if (e.pointerType === 'touch') {
        touchPointers.push({id, t: now(), linked: false});
        while (touchPointers.length > 16) touchPointers.shift();
      }
    }
    pointers.set(e.pointerId, id);
    record('pointerdown', e, {gesture: id});
  }, {capture: true, passive: true});

  window.addEventListener('pointerup', e => {
    const id = pointers.get(e.pointerId) || null;
    pointers.delete(e.pointerId);
    if (id) lastEnded = {id, t: now()};
    record('pointerup', e, {gesture: id});
  }, {capture: true, passive: true});

  window.addEventListener('touchend', e => {
    let first = null;
    for (const touch of Array.from(e.changedTouches || [])) {
      const g = touches.get(touch.identifier);
      touches.delete(touch.identifier);
      if (g && !first) first = g.id;
    }
    if (first) lastEnded = {id: first, t: now()};
    record('touchend', e, {gesture: first});
  }, {capture: true, passive: true});

  window.addEventListener('click', e => {
    const t = now();
    let id = null;
    if (lastEnded && t - lastEnded.t <= GESTURE_MS) id = lastEnded.id;
    else if (e.detail === 0) id = 'key';
    record('click', e, {gesture: id});
  }, {capture: true, passive: true});

  window.addEventListener('keydown', e => {
    const key = typeof e.key === 'string' && e.key.length === 1 ? 'printable' : String(e.key || '');
    record('keydown', e, {key, mods: mods(e), repeat: !!e.repeat});
  }, {capture: true, passive: true});

  window.addEventListener('beforeinput', e => record('beforeinput', e, {inputType: e.inputType || null}), {capture: true, passive: true});
  window.addEventListener('input', e => record('input', e, {inputType: e.inputType || null}), {capture: true, passive: true});
  window.addEventListener('wheel', e => record('wheel', e, {}), {capture: true, passive: true});

  // ───── visibility ─────
  const visibleNow = el => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    const area = rect.width * rect.height;
    if (!(area > 0)) return false;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const h = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
    if ((w * h) / area < 0.5) return false;
    const cx = Math.min(Math.max(rect.left + rect.width / 2, 0), vw - 1);
    const cy = Math.min(Math.max(rect.top + rect.height / 2, 0), vh - 1);
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || (hit !== el && !el.contains(hit))) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert') || node.hidden) return false;
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible' && node === el) return false;
      if (style.display === 'none' || Number(style.opacity) === 0) return false;
    }
    return getComputedStyle(el).visibility === 'visible';
  };

  // ───── watches ─────
  const watches = new Map(); // name → {spec, value}
  const holds = spec => {
    let list;
    try { list = Array.from(document.querySelectorAll(spec.selector)); } catch { return false; }
    const matching = list.filter(el => {
      if (!visibleNow(el)) return false;
      if (spec.attr && el.getAttribute(spec.attr[0]) !== spec.attr[1]) return false;
      if (spec.text && !String(el.textContent || '').includes(spec.text)) return false;
      return true;
    });
    return matching.length >= (spec.count || 1);
  };
  const evaluate = () => {
    for (const [name, w] of watches) {
      const value = holds(w.spec);
      if (value !== w.value) { w.value = value; emit('edge', {name, t: now(), value}); }
    }
  };
  let scheduled = false;
  const schedule = () => { if (scheduled) return; scheduled = true; requestAnimationFrame(() => { scheduled = false; evaluate(); }); };
  const tick = () => { evaluate(); requestAnimationFrame(tick); };
  const watch = (name, spec) => { watches.set(name, {spec, value: false}); schedule(); };
  let boundTo = null;
  const start = () => {
    if (boundTo === document) return;
    boundTo = document;
    scheduled = false; // a frame asked for on the replaced document never comes
    new MutationObserver(schedule).observe(document.documentElement, {subtree: true, childList: true, attributes: true, characterData: true});
    requestAnimationFrame(tick);
  };
  const startWhenReady = () => { if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start, {once: true}); };
  startWhenReady();

  // ───── actor helpers (read-only) ─────
  const query = selector => { try { return document.querySelector(selector); } catch { return null; } };
  /** Where the actor stands with a target: readiness, centre point, and which way to scroll when it is off screen. */
  const targetState = selector => {
    const el = query(selector);
    if (!el) return {exists: false};
    const rect = el.getBoundingClientRect();
    const disabled = !!el.disabled || el.getAttribute('aria-disabled') === 'true';
    const visible = visibleNow(el);
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    // On screen but under a sticky bar (it scrolls with the page and then sticks to an edge) and away from the middle:
    // scrolling it toward the middle uncovers it, as a person would. Anything else over it — a dialog in the middle, a
    // toast or tooltip (fixed/absolute, it goes away by itself) — leaves it not ready, so the actor waits (0 steps)
    // instead of spending a counted scroll.
    const hit = !visible && document.elementFromPoint(Math.min(Math.max(cx, 0), window.innerWidth - 1), Math.min(Math.max(cy, 0), window.innerHeight - 1));
    const covered = !!hit && hit !== el && !el.contains(hit) && Math.abs(cy - window.innerHeight / 2) > rect.height && underStickyBar(hit, el);
    const offscreen = rect.bottom <= 0 ? 'up' : rect.top >= window.innerHeight ? 'down'
      : (!visible && (rect.top < 0 ? 'up' : rect.bottom > window.innerHeight ? 'down' : covered ? (cy < window.innerHeight / 2 ? 'up' : 'down') : null));
    // A wheel's delta moves the scroller by that many of its own CSS pixels. Under a scaled ancestor (the browser-mode UI
    // zoom puts `transform: scale(1.25)` on #root) that is 1.25 screen pixels each, so a screen distance is divided by the
    // scroller's on-screen scale — or one burst overshoots and a second one is counted.
    const scale = scrollScaleOf(el);
    return {exists: true, visible, disabled, rect: {x: rect.left, y: rect.top, w: rect.width, h: rect.height}, cx, cy, offscreen: offscreen || null, scale, scrollBy: (cy - window.innerHeight / 2) / scale};
  };
  /** True when `hit` sits in a `position: sticky` box that is not also around `el` (a sticky bar over the target). */
  const underStickyBar = (hit, el) => {
    for (let node = hit; node && node.nodeType === 1; node = node.parentElement) {
      if (node.contains && node.contains(el)) return false;
      if (getComputedStyle(node).position === 'sticky') return true;
    }
    return false;
  };
  /** The on-screen size of one CSS pixel of the nearest scroller around `el` (1 without a transform). */
  const scrollScaleOf = el => {
    let node = el.parentElement;
    for (; node && node !== document.documentElement && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') && node.scrollHeight > node.clientHeight) break;
    }
    if (!node || node === document.documentElement || node === document.body || !(node.offsetHeight > 0)) return 1;
    const ratio = node.getBoundingClientRect().height / node.offsetHeight;
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  };
  /** True when the element at (x, y) is the target or inside it. */
  const topmostAt = (selector, x, y) => { const el = query(selector); const hit = document.elementFromPoint(x, y); return !!el && !!hit && (hit === el || el.contains(hit)); };

  window.__atzJourney = Object.freeze({visibleNow, watch, targetState, topmostAt, now, rebind: startWhenReady});
  const config = window.__atzJourneyConfig;
  if (config && config.watches) for (const [name, spec] of Object.entries(config.watches)) watch(name, spec);
})();
