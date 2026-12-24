/**
 * @agentstoz/browser-sdk — the AgentsToZ browser (Chromium via CEF) inside your own Tauri 2 window.
 * Pair with the Rust plugin `tauri-plugin-agentstoz-browser`. The browser is the person's: this client places, opens
 * and navigates views; it has no AI hand-over, DevTools, cookies or script execution.
 */
export const BROWSER_SDK_VERSION = '0.1.0';
export const BROWSER_OPERATIONS = ['availability', 'open', 'status', 'frame', 'hide', 'tabs', 'retarget', 'close-popups', 'close',
  'back', 'forward', 'reload', 'stop', 'navigate'] as const;
export type BrowserOperation = typeof BROWSER_OPERATIONS[number];
export type BrowserRect = [x: number, y: number, width: number, height: number];

export interface BrowserTab { tab: string; title: string; url: string | null; targetId: string | null; closed: boolean; closing: boolean; visible: boolean; loading: boolean; profileKey: string; popupCount: number }
export interface BrowserStatus {
  available: boolean; preparing?: boolean; phase?: string; sessionId?: string; tab?: string; tabs?: BrowserTab[];
  url?: string | null; title?: string; loading?: boolean; progress?: number; canGoBack?: boolean; canGoForward?: boolean;
  visible?: boolean; closed?: boolean; closing?: boolean; popupCount?: number; notice?: string | null; loadError?: unknown; rendererGone?: unknown;
}
export type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

const VIEW = /^[A-Za-z0-9_-]{8,160}$/, TAB = /^[a-z0-9]{1,16}$/;
export class BrowserSdkError extends Error {
  constructor(message: string, readonly operation: string) { super(message); this.name = 'BrowserSdkError'; }
}

/** Addresses the engine will load: http(s) and about:blank. A bare host or search words become https / a search. */
export function normalizeAddress(input: string, search = 'https://www.google.com/search?q='): string {
  const text = input.trim();
  if (!text) throw new BrowserSdkError('Enter an address.', 'navigate');
  if (text === 'about:blank') return text;
  if (/^https?:\/\//i.test(text)) return new URL(text).toString();
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^\s/:]+:\d+(\/|$)/.test(text)) throw new BrowserSdkError('Only web addresses (http, https) can be opened.', 'navigate');
  if (!/\s/.test(text) && /^(localhost|[^\s/]+\.[^\s/]+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(text)) {
    return new URL((/^(localhost|127\.|\d{1,3}(\.\d{1,3}){3})/i.test(text) ? 'http://' : 'https://') + text).toString();
  }
  return search + encodeURIComponent(text);
}

export interface BrowserViewOptions {
  /** Your id for this browser (8–160 of A-Z a-z 0-9 _ -). One id = one set of tabs in one window. */
  view: string;
  /** Profile folder name (same rules); cookies and logins persist per profile. Defaults to `view`. */
  profile?: string;
  /** Tauri invoke; defaults to `@tauri-apps/api/core`'s. */
  invoke?: Invoke;
}

/** One browser (a set of up to 6 tabs) in the calling window. */
export class BrowserView {
  readonly view: string; readonly profile: string;
  #invoke: Invoke | undefined;
  constructor(options: BrowserViewOptions) {
    if (!VIEW.test(options.view)) throw new BrowserSdkError('Invalid view id.', 'open');
    const profile = options.profile ?? options.view;
    if (!VIEW.test(profile)) throw new BrowserSdkError('Invalid profile id.', 'open');
    this.view = options.view; this.profile = profile; this.#invoke = options.invoke;
  }
  async #call(operation: BrowserOperation, extra: { url?: string; rect?: BrowserRect; tab?: string } = {}): Promise<BrowserStatus> {
    if (extra.tab !== undefined && !TAB.test(extra.tab)) throw new BrowserSdkError('Invalid tab name.', operation);
    const invoke = this.#invoke ?? (this.#invoke = (await import('@tauri-apps/api/core')).invoke as Invoke);
    try {
      return await invoke('plugin:agentstoz-browser|action', { request: { view: this.view, operation, profile: this.profile, ...extra } }) as BrowserStatus;
    } catch (error) { throw new BrowserSdkError(error instanceof Error ? error.message : String(error), operation); }
  }
  /** Whether this build carries Chromium (Apple Silicon macOS, plugin feature `embedded`, bundle staged). */
  async available(): Promise<boolean> { return (await this.#call('availability')).available === true; }
  /** Opens (or reuses) a tab, waiting while Chromium prepares the profile. */
  async open(options: { tab?: string; timeoutMs?: number } = {}): Promise<BrowserStatus> {
    return this.#untilReady('open', { tab: options.tab }, options.timeoutMs, 'The browser profile did not finish preparing.');
  }
  /** The engine answers `preparing` (not an error) while the profile or a new tab's renderer starts; nothing happened yet. */
  async #untilReady(operation: BrowserOperation, extra: { url?: string; tab?: string }, timeoutMs = 15_000, message = 'The page was not ready in time.'): Promise<BrowserStatus> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const status = await this.#call(operation, extra);
      if (!status.preparing) return status;
      if (Date.now() > deadline) throw new BrowserSdkError(message, operation);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  /** Places the tab over `rect` (CSS pixels from the window's top-left). */
  frame(rect: BrowserRect, tab?: string) { return this.#call('frame', { rect, tab }); }
  hide(tab?: string) { return this.#call('hide', { tab }); }
  status(tab?: string) { return this.#call('status', { tab }); }
  tabs() { return this.#call('tabs'); }
  /** Navigates to a typed address (see normalizeAddress). */
  navigate(address: string, tab?: string) { return this.#untilReady('navigate', { url: normalizeAddress(address), tab }); }
  back(tab?: string) { return this.#call('back', { tab }); }
  forward(tab?: string) { return this.#call('forward', { tab }); }
  reload(tab?: string) { return this.#call('reload', { tab }); }
  stop(tab?: string) { return this.#call('stop', { tab }); }
  closePopups() { return this.#call('close-popups'); }
  /** Closes every tab of this view. */
  close() { return this.#call('close'); }
}

/**
 * Keeps a tab over `element`: follows resizes, scrolling, layout changes and visibility. A hidden, detached or
 * zero-size element hides the tab. Returns a function that stops following and hides it.
 */
export function attachBrowserFrame(browser: Pick<BrowserView, 'frame' | 'hide'>, element: Element, options: { tab?: string; onError?: (error: unknown) => void } = {}): () => void {
  let raf = 0, last = '', disposed = false;
  const send = (frame: string, action: () => Promise<unknown>) => { if (frame === last) return; last = frame; action().catch(error => { last = ''; if (!disposed) options.onError?.(error); }); };
  const update = () => {
    raf = 0; if (disposed) return;
    const r = element.getBoundingClientRect();
    const show = element.isConnected && document.visibilityState === 'visible' && r.width >= 1 && r.height >= 1;
    if (show) { const rect: BrowserRect = [r.x, r.y, r.width, r.height]; send(JSON.stringify(rect), () => browser.frame(rect, options.tab)); }
    else send('hide', () => browser.hide(options.tab));
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
  const resize = new ResizeObserver(schedule); resize.observe(element);
  const mutation = new MutationObserver(schedule); mutation.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style', 'open'] });
  addEventListener('resize', schedule); addEventListener('scroll', schedule, true); document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    disposed = true; cancelAnimationFrame(raf); resize.disconnect(); mutation.disconnect();
    removeEventListener('resize', schedule); removeEventListener('scroll', schedule, true); document.removeEventListener('visibilitychange', schedule);
    void browser.hide(options.tab).catch(() => {});
  };
}
