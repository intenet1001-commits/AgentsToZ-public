import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { REGISTERED_PROJECT_ACTIONS } from '../src/remoteControlCore';
import { remoteActionErrorHint, remoteControlActionLabel } from '../src/remoteControlScreenText';
import {
  REMOTE_CONTROL_MOBILE_HTML,
  REMOTE_CONTROL_MOBILE_JS,
  REMOTE_CONTROL_MOBILE_MANIFEST,
  remoteControlMobileAsset,
  remoteControlSecurityHeaders,
} from '../src/remoteControlMobilePage';

describe('QR remote-control mobile shell', () => {
  /**
   * The page's JS is a TEMPLATE LITERAL, so TypeScript consumes one level of
   * backslash before the browser ever sees the file: a `\n` written inside a
   * JS string literal in that template becomes a REAL newline and terminates
   * the string, killing the whole script with a SyntaxError.
   *
   * That is exactly what 85aef4b (2026-08-31) shipped — `confirm(... + "\n‘" ...)`
   * in sendAction — and nothing caught it: tsc only checks the TypeScript, and
   * source-substring assertions still matched. The same-Wi-Fi remote page was
   * dead on load (no project list, no actions, no search) with no error anywhere
   * on the host. Parse the emitted asset, not the source that produces it.
   */
  test('emits JavaScript the browser can actually parse', () => {
    expect(() => new Bun.Transpiler({ loader: 'js' }).transformSync(REMOTE_CONTROL_MOBILE_JS)).not.toThrow();
    // A newline that survived into the emitted asset means an escape was eaten.
    for (const line of REMOTE_CONTROL_MOBILE_JS.split('\n')) {
      const quotes = line.split('"').length - 1;
      expect({ line, quotes }).toEqual({ line, quotes: quotes - (quotes % 2) });
    }
  });

  test('removes the one-time fragment before DOM access or network activity', () => {
    const capture = REMOTE_CONTROL_MOBILE_JS.indexOf('let initialPairFragment = location.hash.slice(1)');
    const clear = REMOTE_CONTROL_MOBILE_JS.indexOf('history.replaceState');
    const dom = REMOTE_CONTROL_MOBILE_JS.indexOf('document.querySelector');
    const network = REMOTE_CONTROL_MOBILE_JS.indexOf('new WebSocket');
    expect(capture).toBe(0);
    expect(clear).toBeGreaterThan(capture);
    expect(clear).toBeLessThan(dom);
    expect(clear).toBeLessThan(network);
  });

  test('persists only resumable sessions and bounded opaque UI choices for fixed actions', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('sessionToken');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('project.controlId');
    // The labels are the portal's own function, embedded verbatim (remoteControlScreenText.ts).
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('const actionLabel=' + remoteControlActionLabel.toString());
    expect(['start', 'stop', 'restart', 'folder.open'].map(remoteControlActionLabel)).toEqual(['실행', '중지', '재실행', 'Finder']);
    // Web storage holds the pairing so a dropped socket does not cost a trip back to the
    // Mac. This used to forbid localStorage outright, on the grounds that per-tab storage is
    // erased when the tab closes — but that also erased the phone's half of a session the host
    // keeps for 30 days, so "paired tonight, works in the morning" could not happen at all: iOS
    // discards backgrounded tabs on its own. The boundary is narrowed rather than dropped — the
    // pairing and bounded tab/opaque terminal choices may persist; never paths,
    // commands, drafts or output. The Mac still owns expiry and revocation.
    for (const match of REMOTE_CONTROL_MOBILE_JS.matchAll(/(?:local|session)Storage\.(\w+)\(([^),]*)/g)) {
      expect(['getItem', 'setItem', 'removeItem']).toContain(match[1]!);
      expect(['SESSION_STORAGE_KEY','HOST_BINDING_STORAGE_KEY','WORKSPACE_TAB_STORAGE_KEY','TERMINAL_SELECTION_STORAGE_KEY',"'agentstoz.lan.workroom.bypass'"]).toContain(match[2]!.trim());
    }
    // What persists is the pairing bound to the Mac's identity (HOST_BINDING_STORAGE_KEY): half of a secret that is
    // never sent. The session token itself, which an older page kept under SESSION_STORAGE_KEY and sent to whoever
    // answered at this address, is only read (to upgrade it once) and removed — never written again.
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('localStorage.setItem(HOST_BINDING_STORAGE_KEY');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('setItem(SESSION_STORAGE_KEY');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain("localStorage.setItem('agentstoz.lan.workroom.bypass',String(terminalBypass.checked))");
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('localStorage.getItem(SESSION_STORAGE_KEY)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('sessionStorage');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('crypto.randomUUID');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('serviceWorker');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('projectId');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('/api/');
    expect(REMOTE_CONTROL_MOBILE_JS.toLowerCase()).not.toContain('what-i-said');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('commandPath');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('folderPath');
  });

  test('serves only self-contained /remote/ assets and no inline or third-party script', () => {
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('src="/remote/app.js"');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('href="/remote/styles.css"');
    expect(REMOTE_CONTROL_MOBILE_HTML).not.toContain('https://');
    expect(REMOTE_CONTROL_MOBILE_HTML).not.toContain('<script>');
    expect(remoteControlMobileAsset('/remote/')).not.toBeNull();
    expect(remoteControlMobileAsset('/remote/app.js')?.contentType).toContain('javascript');
    expect(remoteControlMobileAsset('/')).toBeNull();
    expect(remoteControlMobileAsset('/api/ports')).toBeNull();
    expect(JSON.parse(REMOTE_CONTROL_MOBILE_MANIFEST)).toMatchObject({
      start_url: '/remote/',
      scope: '/remote/',
      display: 'standalone',
    });
  });

  test('applies no-store, no-referrer, frame denial, exact self CSP, and no CORS grant', () => {
    const headers = remoteControlSecurityHeaders('http://192.168.10.20:43123');
    expect(headers.get('cache-control')).toContain('no-store');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(headers.get('permissions-policy')).toContain('camera=()');
    const csp = headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('ws://192.168.10.20:43123');
    expect(headers.has('access-control-allow-origin')).toBe(false);
  });
  test('renders every project action the host can offer — the LAN page must not silently drop a feature', () => {
    // The Git and worktree actions were added to the host and to the Internet
    // controller card, but not to this page's ACTION_LABELS map, so on the
    // same-Wi-Fi QR surface Merge/Commit/Pull/Push and both worktree buttons
    // simply never rendered: the host offered them and nothing drew a button.
    // Nothing recorded that gap, which is why it survived several releases.
    // Both surfaces now read one table (remoteControlScreenText.ts); every action must have a real
    // label there — the fallback is the raw id, which would show as an English code on a button.
    const missing = [...REGISTERED_PROJECT_ACTIONS].filter(action => remoteControlActionLabel(action) === action);
    expect(missing).toEqual([]);
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('const actionLabel=' + remoteControlActionLabel.toString());
  });

  test('separates new, recent, Orca, and the two non-duplicate worktree choices', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('heading: "새 대화"');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('actions: ["codex.thread.start"]');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('actions: ["claude.thread.start", "codex.thread.start"]');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('heading: "최근 대화 다시 열기"');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('heading: "Orca에서 열기"');
    expect(remoteControlActionLabel('app.codex')).toBe('최근 Codex 대화 다시 열기');
    expect(remoteControlActionLabel('app.hermes')).toBe('최근 Hermes 대화 열기 요청');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('Hermes는 Desktop 실행과 딥링크 전달까지만 확인');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('실제 대화 선택은 Mac의 앱에서 확인');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('lastActionCode === "app.hermes"');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('최근 Hermes 대화 열기 요청을 Mac에 전달했습니다.');
    expect(remoteControlActionLabel('worktree.add')).toBe('+ 표준 Git 워크트리');
    expect(remoteControlActionLabel('worktree.add.orca')).toBe('+ Orca 등록 워크트리');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('Orca 등록만 사이드바 카드도 추가');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('최초 로그인·약관 동의·폴더 신뢰 확인은 Mac의 Orca 화면');
  });

  test('collects the one-line input the host requires, and rejects an over-length value before the round trip', () => {
    for (const action of ['git.commit', 'worktree.add', 'worktree.add.orca']) {
      expect(REMOTE_CONTROL_MOBILE_JS).toContain(`"${action}": "`);
    }
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('ACTION_PROMPTS[action]');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('input.length > 120');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('message.input = input');
  });

  test('renders the branch too — a field on only one phone surface is the Merge-button defect', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('project.branch');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('branch.className = "branch"');
    // The \u escapes in the source resolve inside the template literal, so the
    // emitted page carries the real Korean.
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('워크트리 브랜치');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('메인트리 브랜치');
  });

  test('searches every loaded page by name, alias, or branch and filters by path-free workspace-root labels', () => {
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('id="workspace-root-filter"');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('normalize("NFKC")');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('searchKey(project.name).includes(projectQuery)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('searchKey(project.alias).includes(projectQuery)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('searchKey(project.branch).includes(projectQuery)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('project.workspaceRoot === selectedWorkspaceRoot.slice(WORKSPACE_ROOT_FILTER_PREFIX.length)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('sendAction("projects.list", "", false, nextProjectPage)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('sendAction("workspace-roots.list", "", false)');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('totalProjectCount');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('workspaceRoot.path');
  });

  test('states the session expiry with a date, not a bare clock time', () => {
    // Sessions last 30 days; toLocaleTimeString() alone made that read as
    // "expires today".
    // "expires today". It is the phone's one format now (「10월 16일 14:04」), which always carries the date and
    // does not follow the device region (「Oct 16, 2026, 02:04 PM」 inside a Korean sentence).
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('toLocaleTimeString()');
    expect(REMOTE_CONTROL_MOBILE_JS.match(/"최대 " \+ phoneDate\(message\.expiresAt\)/g)).toHaveLength(2);
    expect(REMOTE_CONTROL_MOBILE_JS).not.toMatch(/toLocaleString\(undefined/);
  });
});

describe('Internet remote controller page CSP', () => {
  test('the inline bootstrap hash matches the script, in the page and in every vercel route', () => {
    // The hash is hand-copied into three files and generated by nothing. If the
    // inline script changes without them, the internet remote page's bootstrap
    // is blocked with no visible error and no test failure — a total outage for
    // the remote-control feature.
    // Resolve from this file, not the cwd: `bun run verify` runs
    // `bun test --cwd tests`, so a repo-root-relative path does not exist.
    const html = readFileSync(new URL('../remote/index.html', import.meta.url), 'utf8');
    const inline = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(inline).not.toBeNull();
    const digest = `sha256-${createHash('sha256').update(inline![1]!, 'utf8').digest('base64')}`;
    expect(html).toContain(digest);
    const vercel = readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
    const declared = [...vercel.matchAll(/'(sha256-[A-Za-z0-9+/=]+)'/g)].map(match => match[1]);
    expect(declared.length).toBeGreaterThan(0);
    for (const value of declared) expect(value).toBe(digest);
  });
});

test('a request the Mac never answers releases the phone instead of disabling it forever', () => {
  // The page is shipped as a string, so this is a presence check rather than a behavioural one.
  // It exists because the failure it guards is invisible: the pill keeps reading 연결됨 while
  // every button stays disabled, which reads as "the app is broken", not "no reply came".
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('ACTION_RESPONSE_TIMEOUT_MS');
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('ACTION_NO_RESPONSE');
  // setBusy owns the timer on both edges: arming on true, clearing on false. Losing the clear
  // would fire a stale timeout over a later, healthy request.
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('if (inFlightTimer) { clearTimeout(inFlightTimer); inFlightTimer = null; }');
});

test('a rate refusal is wired to the resume path and reads as waiting, not as a dead end', () => {
  // The scheduler's behaviour is executed in tests/remote-control-mobile-retry.test.ts. What is
  // left here is the wiring the harness cannot reach: that the failure branch actually calls it,
  // and that the user is told a retry is coming rather than being left with a short list.
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('scheduleEnumerationRetry(lastActionCode, lastRequestedPage, RATE_LIMIT_RETRY_MS)');
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('const errorNextStep=' + remoteActionErrorHint.toString());
  expect(remoteActionErrorHint('RATE_LIMITED')).toStartWith('잠시 뒤 자동으로 다시 시도합니다.');
  // The retried page has to be the one that was asked for, which means recording it on send.
  expect(REMOTE_CONTROL_MOBILE_JS).toContain('lastRequestedPage = action === "projects.list" && Number.isInteger(page) ? page : null;');
});

test('the LAN page sends the device reference on the envelope and falls back to this Mac', () => {
  // Behavioural where it can be: the wire builder is extracted and run, because the mistake this
  // guards is silent — a reference inside `request` is dropped by the executing Mac's key check and
  // the work runs on the wrong device.
  const source = REMOTE_CONTROL_MOBILE_JS.match(/function terminalWireBytes\(request\)\{[^\n]*\}/)?.[0];
  expect(source).toBeTruthy();
  const build = new Function('sessionToken', 'terminalDevice', `${source}\nreturn terminalWireBytes;`) as
    (sessionToken: string, device: string) => (request: Record<string, unknown>) => number;
  // The byte counter mirrors the real message, so a longer count proves the key is carried.
  const withoutDevice = build('t'.repeat(43), '')({operation: 'list'});
  const withDevice = build('t'.repeat(43), 'ab12ef3456789012')({operation: 'list'});
  expect(withDevice - withoutDevice).toBe('"device":"ab12ef3456789012",'.length);
  // The message itself: the reference sits beside `request`, never inside it.
  expect(REMOTE_CONTROL_MOBILE_JS).toContain("request:{...request,requestId},...(terminalDevice?{device:terminalDevice}:{})");
  // One switch, and every other path that refills the project list returns to this Mac.
  expect(REMOTE_CONTROL_MOBILE_HTML).toContain('id="terminal-device"');
  expect(REMOTE_CONTROL_MOBILE_JS).toContain("if(projectRows!==terminalRemoteRows&&terminalDevice){terminalDevice='';");
  // Community reads are asked of the connected Mac, so the reference is cleared while asking.
  expect(REMOTE_CONTROL_MOBILE_JS).toContain("const device=terminalDevice;terminalDevice='';");
});

describe('phone surfaces honor the horizontal safe area', () => {
  // `viewport-fit=cover` with only top/bottom insets put the first column of text
  // and one row of buttons under the notch and the rounded corner in landscape,
  // where the side inset is ~47px on a notched iPhone.
  const landscapeSafeArea = (css: string, selector: string) => {
    const rule = css.slice(css.indexOf(selector));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('env(safe-area-inset-left');
    expect(body).toContain('env(safe-area-inset-right');
  };

  test('the LAN QR page pads for the side inset', () => {
    landscapeSafeArea(readFileSync(new URL('../src/remoteControlMobilePage.ts', import.meta.url), 'utf8'), '\nmain { width: min(760px');
  });

  test('the internet portal shell and its bottom dock do too', () => {
    const css = readFileSync(new URL('../src/remote-control-portal.css', import.meta.url), 'utf8');
    landscapeSafeArea(css, '.remote-shell { width: min(760px');
    landscapeSafeArea(css, '.workspace-navigation {');
  });
});

// w13 step B: the phone portal attaches photos and files through the internet transit; the same-Wi‑Fi page has no transit
// (no Supabase session there). It says so instead of offering a button that cannot work, and a file dropped on its terminal
// area is refused the same way — never read, never typed.
describe('LAN page: attachments are internet-only', () => {
  test('a disabled 첨부 button beside 전송, the copy, and no file input', () => {
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<button id="terminal-attach" type="button" aria-disabled="true">첨부</button><button id="terminal-send">전송</button>');
    expect(REMOTE_CONTROL_MOBILE_HTML).not.toContain('type="file"');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('type="file"');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('첨부는 인터넷 연결에서만 할 수 있습니다');
  });

  test('a tap and a file drop on the terminal panel both say it in #terminal-error, and the drop is not opened', () => {
    const error = { textContent: '' };
    const panel: Record<string, (event: unknown) => void> = {}, button: Record<string, (event: unknown) => void> = {};
    const start = REMOTE_CONTROL_MOBILE_JS.indexOf('// w13: attachments are internet-only');
    const end = REMOTE_CONTROL_MOBILE_JS.indexOf('// w13 end', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    new Function('document', 'terminalError', REMOTE_CONTROL_MOBILE_JS.slice(start, end))(
      { querySelector: (selector: string) => selector === '#terminal-attach' ? button : selector === '#terminal-panel' ? panel : null }, error);
    button.onclick!({});
    expect(error.textContent).toBe('첨부는 인터넷 연결에서만 할 수 있습니다');
    error.textContent = '';
    let prevented = 0;
    const drag = (types: string[]) => ({ dataTransfer: { types, dropEffect: '' }, preventDefault: () => { prevented += 1; } });
    // Said while the file is over the panel: a real browser never dispatches `drop` after dropEffect 'none'
    // (tests/remote-control-mobile-attach-drop.e2e.mjs drives that real pipeline).
    panel.ondragenter!(drag(['Files']));
    expect(error.textContent).toBe('첨부는 인터넷 연결에서만 할 수 있습니다');
    error.textContent = '';
    const over = drag(['Files']);
    panel.ondragover!(over);
    expect(over.dataTransfer.dropEffect).toBe('none');
    expect(error.textContent).toBe('첨부는 인터넷 연결에서만 할 수 있습니다');
    panel.ondrop!(drag(['Files']));
    expect(prevented).toBe(3);
    // Text dragged inside the page passes through untouched.
    error.textContent = '';
    panel.ondragover!(drag(['text/plain']));
    panel.ondrop!(drag(['text/plain']));
    expect(prevented).toBe(3);
    expect(error.textContent).toBe('');
  });
});
