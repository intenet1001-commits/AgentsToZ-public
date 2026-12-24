/**
 * Whether this page is hidden now, and how many times it has been hidden since it loaded.
 *
 * iOS suspends a backgrounded app's web content, and a fetch that was in flight comes back as 「TypeError: Load failed」
 * when the app returns (src/remoteTransientNetworkError.ts). That failure says the page was away, not that the phone's
 * network is down now. The relay controller reads this to tell the two apart (iPhone QA 2026-11-10: 3 returns in 10 opened
 * on 「휴대폰 네트워크를 확인하세요 · 릴레이에 닿지 않습니다」 with Wi‑Fi up).
 */
export interface PageActivity { hidden: boolean; hides: number }

type VisibilityDocument = Pick<Document, 'visibilityState' | 'addEventListener'>;

/** Counts hides from the moment it is made; without a document (a server, a test) the page is never hidden. */
export function createPageActivity(doc: VisibilityDocument | null | undefined): () => PageActivity {
  if (!doc) return () => ({hidden: false, hides: 0});
  let hides = doc.visibilityState === 'hidden' ? 1 : 0;
  let wasHidden = doc.visibilityState === 'hidden';
  const seen = () => {
    const hidden = doc.visibilityState === 'hidden';
    if (hidden && !wasHidden) hides += 1;
    wasHidden = hidden;
  };
  doc.addEventListener('visibilitychange', seen);
  // A page frozen without a visibility change still counts as away (WebKit fires `pagehide` on the way into the cache).
  doc.addEventListener('pagehide', () => { hides += 1; });
  return () => { seen(); return {hidden: doc.visibilityState === 'hidden', hides}; };
}

let shared: (() => PageActivity) | null = null;
/** One tracker per page, made on first use. */
export function pageActivity(): PageActivity {
  shared ??= createPageActivity(typeof document === 'undefined' ? null : document);
  return shared();
}
