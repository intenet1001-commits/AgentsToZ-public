import { invoke } from '@tauri-apps/api/core';
import { isTauri, isDeployedWeb } from './lib/env';
import { preferredBrowserWasChosen, readPreferredBrowser, type PreferredBrowser } from './browserPreference';
import type { BrowserProfile } from './browserProfile';
import {BROWSER_HUB_TARGET} from './browserHub';
import {readBrowserHubActiveSession} from './browserHubSpaces';
import {openAgentstozBrowserWindow,showAgentstozMain,showWorkroomBrowserOwner,AGENTSTOZ_BROWSER_LABEL} from './agentstozBrowserWindow';
import {readWorkroomBrowserPlacement} from './workroomBrowserPlacement';

export function projectAsideUrl(project: {port?: number; deployUrl?: string; isRunning?: boolean}): string | null {
  const port = project.port;
  const local = typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? `http://localhost:${port}` : null;
  if (local && project.isRunning) return local;
  if (project.deployUrl) {
    try {
      const deployed = new URL(project.deployUrl);
      if ((deployed.protocol === 'http:' || deployed.protocol === 'https:') && !deployed.username && !deployed.password) return deployed.href;
    } catch { /* A registered port still gives the project a preview URL. */ }
  }
  return local;
}

export async function openProjectInAside(url: string): Promise<string> {
  return invoke('open_preferred_browser', {url,browser:'aside',profileDirectory:null});
}

/** Which browser took the address. `'system'` means Ego Lite was only the default and is not on this Mac. */
export type OpenedBrowser = PreferredBrowser | 'web';

/** A chosen account profile deliberately overrides the general browser preference. */
export async function openPreferredBrowser(url: string, profile?: BrowserProfile | null, preferOwned=false, defaultBrowser?: PreferredBrowser): Promise<OpenedBrowser> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('브라우저에서는 http 또는 https 주소만 열 수 있습니다.');
  }
  // A hosted portal cannot launch applications on a visitor's computer.
  if (isDeployedWeb()) {
    // The iPhone app's web view drops popups; the app hands tapped links to the system browser and says so.
    // An app build that cannot must not let a bookmark count a visit for a link that never opened.
    const shell = window as Window & { agentstozNativeWorkroom?: boolean; agentstozNativeExternalLinks?: boolean };
    if (shell.agentstozNativeWorkroom === true && shell.agentstozNativeExternalLinks !== true) {
      throw new Error('이 앱 버전에서는 외부 링크를 열 수 없습니다. 앱을 업데이트하거나 Safari에서 여세요.');
    }
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
    return 'web';
  }
  const browser = preferOwned ? 'agentstoz' : profile ? 'chrome' : defaultBrowser ?? readPreferredBrowser();
  if (browser === 'agentstoz') {
    if (!isTauri() || !/Macintosh/.test(navigator.userAgent)) throw new Error('이 환경에서는 아젠투지 브라우저를 사용할 수 없습니다.');
    const {getCurrentWebviewWindow}=await import('@tauri-apps/api/webviewWindow');
    const caller=getCurrentWebviewWindow().label;
    const sessionId=readBrowserHubActiveSession(localStorage);
    const owner=await showWorkroomBrowserOwner(sessionId,BROWSER_HUB_TARGET);
    const target=owner || (readWorkroomBrowserPlacement()==='window'?AGENTSTOZ_BROWSER_LABEL:'main');
    if (target!=='main' && target!==AGENTSTOZ_BROWSER_LABEL) throw new Error('기존 브라우저가 열린 창을 확인해 주세요.');
    if (!owner && target===AGENTSTOZ_BROWSER_LABEL && caller!==AGENTSTOZ_BROWSER_LABEL) await openAgentstozBrowserWindow();
    if (!owner && target==='main') {
      if (caller==='main') window.dispatchEvent(new Event('agentstoz-browser-open-hub'));
      else await showAgentstozMain('browser');
    }
    await invoke('browser_open_request',{target,sessionId,url:parsed.href});
    return browser;
  }
  // Ego Lite is the macOS default, so a new Mac without it could open no link at all. Someone who picked Ego Lite
  // still gets its error; everyone else gets the system browser, and only after a definite refusal (never a resend).
  const fallbackToSystem = browser === 'ego-lite' && !preferredBrowserWasChosen();
  if (isTauri()) {
    const opened = await invoke<unknown>('open_preferred_browser', { url: parsed.href, browser, profileDirectory: profile?.profileDirectory ?? null, fallbackToSystem });
    return fallbackToSystem && opened === 'system' ? 'system' : browser;
  }
  const response = await fetch('/api/open-browser', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: parsed.href, browser, profileId: profile?.id ?? null, fallbackToSystem }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success !== true) {
    throw new Error(result.error || '선택한 브라우저를 열지 못했습니다. 로컬 API를 최신 버전으로 실행해주세요.');
  }
  return fallbackToSystem && result.browser === 'system' ? 'system' : browser;
}
