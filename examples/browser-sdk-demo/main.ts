import {attachBrowserFrame, BrowserView} from '../../packages/browser-sdk/index';
const $ = (id: string) => document.getElementById(id)!;
let lastError = '';
const status = (text: string) => { $('status').textContent = text + (lastError ? '  ⚠ ' + lastError : ''); };
const fail = (e: unknown) => { lastError = e instanceof Error ? e.message : String(e); status(''); };
const browser = new BrowserView({view: 'demo-browser-main', profile: 'demo-profile'});
async function start() {
  if (!(await browser.available())) { status('이 빌드에는 Chromium이 없습니다.'); return; }
  await browser.open();
  attachBrowserFrame(browser, $('page'), {onError: fail});
  const initial = new URLSearchParams(location.search).get('url') ?? 'https://example.com';
  await browser.navigate(initial).catch(fail);
  setInterval(async () => {
    const s = await browser.status().catch(() => null);
    if (!s) return;
    status(`${s.loading ? '불러오는 중… ' : ''}${s.title ?? ''} — ${s.url ?? ''}`);
    const d = s as Record<string, unknown>;
    $('debug').textContent = JSON.stringify({rendererGone: d.rendererGone, loadError: d.loadError, notice: d.notice, human: d.human, readiness: d.readiness});
  }, 700);
}
$('go').addEventListener('click', () => { lastError = ''; void browser.navigate(($('address') as HTMLInputElement).value).catch(fail); });
$('back').addEventListener('click', () => void browser.back().catch(fail));
$('reload').addEventListener('click', () => void browser.reload().catch(fail));
start().catch(fail);
