/**
 * The same-Wi‑Fi page a first-time user opens from the Mac's QR (device lane 2026-12-21, M-LAN-08 / M-LAN-STATUS-SIM):
 * plain Korean instead of 「SAME-LAN CONTROL」「Bypass ON」「SAS 승인된 개인 포털」「Mac OPS 패널」, tabs that VoiceOver reads
 * as tabs (not switches), and no dead end after the page's own 「연결 해제」.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { REMOTE_CONTROL_MOBILE_HTML, REMOTE_CONTROL_MOBILE_JS, remoteControlMobileAsset } from '../src/remoteControlMobilePage';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = () => String(remoteControlMobileAsset('/remote/styles.css')?.body ?? '');

describe('same-Wi‑Fi page words', () => {
  test('no English eyebrow or jargon a first-time user cannot read', () => {
    for (const jargon of ['SAME-LAN CONTROL', 'Bypass ON', 'Bypass 권한', 'SAS 승인된', 'Mac OPS 패널', '운영기억 상태 확인', '저장 후보 확인']) {
      expect(REMOTE_CONTROL_MOBILE_HTML).not.toContain(jargon);
    }
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<p class="eyebrow">같은 Wi‑Fi 연결</p>');
    // Same meaning, plain words: viewing only here; saving is decided on the Mac or in the portal paired by the 6-digit code.
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('이 화면에서는 보기만 할 수 있고, 저장할지는 Mac의 「아젠투지 설정」이나 6자리 코드를 맞춰 연결한 개인 포털에서 정합니다.');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('>기억 상태 보기</button>');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('>저장 기다리는 기억 보기</button>');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('"저장을 기다리는 기억이 없습니다."');
  });

  test('Bypass reads as the glossary\'s 「승인 없이 실행 (권한 우회)」, on and off', () => {
    expect(read('docs/ui-glossary.md')).toContain('**승인 없이 실행 (권한 우회)**');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<summary id="terminal-launch-summary">실행 옵션 · 승인 없이 실행 켜짐</summary>');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<input id="terminal-bypass" type="checkbox" checked />승인 없이 실행 (권한 우회)</label>');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain("textContent='실행 옵션 · 승인 없이 실행 '+(terminalBypass.checked?'켜짐':'꺼짐')");
    // The stored choice and what is sent are unchanged.
    expect(REMOTE_CONTROL_MOBILE_JS).toContain("localStorage.setItem('agentstoz.lan.workroom.bypass',String(terminalBypass.checked))");
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('bypassPermissions:terminalBypass.checked');
  });

  test('프로젝트/워크룸 are tabs with a selected state, not pressed toggle buttons', () => {
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<div class="workspace-tabs" role="tablist" aria-label="작업 공간">');
    for (const tab of ['projects', 'workroom']) {
      const button = REMOTE_CONTROL_MOBILE_HTML.match(new RegExp(`<button[^>]*data-workspace-tab="${tab}"[^>]*>`))?.[0] ?? '';
      expect(button).toContain('role="tab"');
      expect(button).toMatch(/aria-selected="(true|false)"/);
      expect(button).not.toContain('aria-pressed');
    }
    expect(REMOTE_CONTROL_MOBILE_JS).toContain("button.setAttribute('aria-selected',String(button.dataset.workspaceTab===workspaceTab))");
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain("button.setAttribute('aria-pressed',String(button.dataset.workspaceTab===workspaceTab))");
    expect(css()).toContain('.workspace-tabs button[aria-selected="true"]{');
    // The app still switches tabs by the same fixed selector.
    expect(read('mobile/ios/App/LANWorkroomView.swift')).toContain(`document.querySelector('button[data-workspace-tab=\\"" + value + "\\"]')?.click()`);
  });
});

/** Runs the shipped `showDisconnectedPage` against a small DOM. */
function disconnectedPage(inApp: boolean) {
  const start = REMOTE_CONTROL_MOBILE_JS.indexOf('function showDisconnectedPage(){');
  const end = REMOTE_CONTROL_MOBILE_JS.indexOf('window.agentstozDisconnect=', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const inIntro = (id: string) => id.startsWith('intro-');
  const control = (id: string) => ({ id, disabled: false, closest: (selector: string) => (selector === '#intro' && inIntro(id) ? {} : null) });
  const controls = ['refresh', 'terminal-start', 'terminal-refresh', 'ops-refresh', 'project-search', 'terminal-line', 'intro-rescan', 'intro-home'].map(control);
  const actions = { hidden: true };
  const intro = { hidden: true };
  const introMessage = { textContent: '' };
  const body = { dataset: {} as Record<string, string> };
  const documentElement = { dataset: inApp ? { nativeLanExit: '1' } : {} as Record<string, string> };
  const context = vm.createContext({
    intro, introMessage,
    document: {
      body, documentElement,
      querySelectorAll: (selector: string) => (selector === 'main button, main input, main select, main textarea' ? controls : []),
      querySelector: (selector: string) => (selector === '#intro-actions' ? actions : null),
    },
    window: { agentstozNativeWorkroom: true },
  });
  vm.runInContext(REMOTE_CONTROL_MOBILE_JS.slice(start, end) + '\nshowDisconnectedPage();', context);
  return { controls, actions, intro, introMessage, body };
}

describe('after the page\'s own 「연결 해제」', () => {
  test('the disconnect ends in the ended page, not only a sentence', () => {
    const disconnect = REMOTE_CONTROL_MOBILE_JS.slice(REMOTE_CONTROL_MOBILE_JS.indexOf('window.agentstozDisconnect='), REMOTE_CONTROL_MOBILE_JS.indexOf("document.querySelector('[data-workspace-disconnect]').onclick"));
    expect(disconnect).toContain("clearSavedSession();sessionToken='';terminalDisconnected();setStatus('연결 해제됨','offline');\n  showDisconnectedPage();");
    expect(disconnect).not.toContain('다시 사용하려면 Mac의 QR로 연결하세요');
    // session.end is still sent once, as before.
    expect(disconnect.split("type:'session.end'").length).toBe(2);
  });

  test('every control that no longer works is disabled and hidden; the intro stays usable', () => {
    const page = disconnectedPage(true);
    expect(page.body.dataset.lanSession).toBe('ended');
    expect(page.controls.filter(c => !c.id.startsWith('intro-')).every(c => c.disabled)).toBe(true);
    expect(page.controls.filter(c => c.id.startsWith('intro-')).every(c => !c.disabled)).toBe(true);
    expect(page.intro.hidden).toBe(false);
    expect(css()).toContain('body[data-lan-session="ended"] :is(.workspace-tabs,#toolbar,#ops-panel,#project-create,#filter,#error-log,#tester-panel,#projects,#terminal-panel){display:none !important;}');
  });

  test('in the app: 「QR로 다시 연결」 and 「처음 화면으로」; elsewhere only what the person can do', () => {
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<button type="button" id="intro-rescan" data-native-lan-exit="rescan">QR로 다시 연결</button>');
    expect(REMOTE_CONTROL_MOBILE_HTML).toContain('<button type="button" class="secondary" id="intro-home" data-native-lan-exit="home">처음 화면으로</button>');
    const app = disconnectedPage(true);
    expect(app.actions.hidden).toBe(false);
    expect(app.introMessage.textContent).toContain('「QR로 다시 연결」을 누르고');
    expect(app.introMessage.textContent).toContain('Mac에서 실행 중인 AI는 계속 실행됩니다.');
    // An older app has `agentstozNativeWorkroom` but does not listen for the buttons: no button that does nothing.
    const browser = disconnectedPage(false);
    expect(browser.actions.hidden).toBe(true);
    expect(browser.introMessage.textContent).toContain('Mac에서 새 QR을 띄우고 카메라로 찍으세요.');
    expect(browser.introMessage.textContent).not.toContain('「QR로 다시 연결」');
  });

  test('the app takes the two buttons in its own script world and forgets the connection before leaving', () => {
    const lan = read('mobile/ios/App/LANWorkroomView.swift');
    const script = lan.slice(lan.indexOf('static let lanPageExitScript = """'), lan.indexOf('"""', lan.indexOf('static let lanPageExitScript = """') + 40));
    expect(script).toContain("document.documentElement.dataset.nativeLanExit = '1';");
    expect(script).toContain("document.body.dataset.lanSession !== 'ended'");
    expect(script).toContain("if (exit !== 'rescan' && exit !== 'home') return;");
    expect(script).toContain("window.webkit.messageHandlers.agentstozLANConnected.postMessage('exit:' + exit);");
    // Same isolated world and handler as 「connected」; LAN pages only (no new page-world bridge).
    expect(lan).toContain('configuration.userContentController.addUserScript(WKUserScript(source: Self.lanPageExitScript,\n                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))');
    expect(lan).toContain('enum LANPageExit: String { case rescan = "exit:rescan", home = "exit:home" }');
    const receive = lan.slice(lan.indexOf('fileprivate func rememberConnectedLANWorkspace'), lan.indexOf('enum LANPageExit'));
    expect(receive.indexOf('actual.protocol == "http", actual.host == host')).toBeLessThan(receive.indexOf('LANPageExit(rawValue: body)'));
    expect(receive).toContain('guard body == "connected" else { return }');
    const view = lan.slice(lan.indexOf('.onChange(of: session.pageExit)'), lan.indexOf('private var webPortalScreenWorkroomOpener'));
    expect(view.indexOf('await session.disconnect()')).toBeLessThan(view.indexOf('if exit == .rescan { onReconnect() } else { onDone() }'));
    // The native ended screen no longer offers 「다시 연결」 where retry() does nothing.
    expect(lan).toContain('if reason != .disconnected { retryPageButton }');
    expect(lan).toContain('guard ended != .disconnected, let web = webView else { return }');
  });
});
