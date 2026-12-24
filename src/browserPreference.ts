import { isWindowsClient } from './clientPlatform';

export const BROWSER_PREFERENCE_KEY = 'agentstoz-default-browser';
export const BROWSER_PREFERENCE_EVENT = 'agentstoz-browser-preference-changed';
export type PreferredBrowser = 'ego-lite' | 'chrome' | 'system' | 'agentstoz';
export function normalizePreferredBrowser(value: unknown, windows = isWindowsClient()): PreferredBrowser {
  if (value === 'ego-lite' || value === 'chrome' || value === 'system' || value === 'agentstoz') return value;
  return windows ? 'system' : 'ego-lite';
}
let current: PreferredBrowser | undefined;
export function readPreferredBrowser(): PreferredBrowser {
  if (current) return current;
  try { return normalizePreferredBrowser(localStorage.getItem(BROWSER_PREFERENCE_KEY)); }
  catch { return normalizePreferredBrowser(undefined); }
}
/** Whether the person picked a browser here. Until they do, macOS falls back from Ego Lite to the system browser. */
export function preferredBrowserWasChosen(): boolean {
  if (current) return true;
  try {
    const saved = localStorage.getItem(BROWSER_PREFERENCE_KEY);
    return saved !== null && normalizePreferredBrowser(saved, false) === saved;
  } catch { return false; }
}
export function savePreferredBrowser(value: PreferredBrowser): boolean {
  current = value;
  let saved = true;
  try { localStorage.setItem(BROWSER_PREFERENCE_KEY, value); current = undefined; } catch { saved = false; }
  window.dispatchEvent(new CustomEvent(BROWSER_PREFERENCE_EVENT, { detail: value }));
  return saved;
}
export function browserDisplayName(browser: PreferredBrowser): string {
  return browser === 'agentstoz' ? '아젠투지 브라우저' : browser === 'ego-lite' ? 'Ego Lite' : browser === 'chrome' ? 'Chrome' : '시스템 기본 브라우저';
}
