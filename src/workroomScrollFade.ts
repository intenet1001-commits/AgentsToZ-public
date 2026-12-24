/** Phone session view (T5, 2026-11-30): the key row and the tools row scroll sideways, and what lay past the right edge was
 * simply cut — 「미처리」 and 「↓」 read as missing. A row with more to its right (or left) says so with a fade on that edge. */
export type ScrollFade = '' | 'start' | 'end' | 'both';

export function scrollFadeOf(scrollLeft: number, clientWidth: number, scrollWidth: number): ScrollFade {
  const before = scrollLeft > 1, after = scrollLeft + clientWidth < scrollWidth - 1;
  return before && after ? 'both' : after ? 'end' : before ? 'start' : '';
}

/** Marks each matching row under `root` with `data-scroll-fade` and keeps it current; returns the cleanup.
 * `ignoreWithin` names a subtree whose churn never adds rows — the xterm host renders every output batch as DOM rows, so
 * without it each batch re-ran the whole-view query. Rescans are coalesced to one per frame, and a row that left the
 * document is let go (scroll listener and ResizeObserver) instead of piling up while the view stays open. */
export function watchScrollFade(root: HTMLElement, selector: string, ignoreWithin?: string): () => void {
  const rows = new Set<HTMLElement>();
  const mark = (row: HTMLElement) => {
    const fade = scrollFadeOf(row.scrollLeft, row.clientWidth, row.scrollWidth);
    if ((row.dataset.scrollFade ?? '') !== fade) { if (fade) row.dataset.scrollFade = fade; else delete row.dataset.scrollFade; }
  };
  const onScroll = (event: Event) => mark(event.currentTarget as HTMLElement);
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => { for (const entry of entries) mark(entry.target as HTMLElement); });
  const release = (row: HTMLElement) => { rows.delete(row); row.removeEventListener('scroll', onScroll); resize?.unobserve(row); };
  const scan = () => {
    for (const row of [...rows]) if (!row.isConnected) release(row);
    for (const row of root.querySelectorAll<HTMLElement>(selector)) {
      if (rows.has(row)) continue;
      rows.add(row); row.addEventListener('scroll', onScroll, { passive: true }); resize?.observe(row); mark(row);
    }
  };
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
  const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null;
  let pending: number | null = null;
  const schedule = () => {
    if (pending !== null) return;
    if (!raf) { scan(); return; }
    pending = raf(() => { pending = null; scan(); });
  };
  const ignored = (node: Node) => {
    if (!ignoreWithin) return false;
    const element = node.nodeType === 1 ? node as Element : node.parentElement;
    return Boolean(element?.closest(ignoreWithin));
  };
  // Rows mount later (a session's keys appear once it is running): pick them up as they come. Marks are attributes on the
  // rows themselves, so watching the subtree for children only never loops on our own writes.
  const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(records => {
    if (records.some(record => !ignored(record.target))) schedule();
  });
  mutations?.observe(root, { childList: true, subtree: true });
  scan();
  return () => {
    mutations?.disconnect(); resize?.disconnect();
    if (pending !== null) { caf?.(pending); pending = null; }
    for (const row of rows) { row.removeEventListener('scroll', onScroll); delete row.dataset.scrollFade; }
    rows.clear();
  };
}
