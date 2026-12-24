import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { INTERNET_REMOTE_OFF_LABEL, INTERNET_REMOTE_OFF_NOTE, InternetQrRemoteControlDialog } from '../src/InternetQrRemoteControlDialog';
import { DEFAULT_REMOTE_CONTROLLER_ORIGIN } from '../src/defaultRemoteControllerOrigin';
import { isInternetRemotePairingClaimed } from '../src/internetRemoteControlPairingState';
import { t } from '../src/i18n';

const source = readFileSync(new URL('../src/InternetQrRemoteControlDialog.tsx', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

describe('external internet QR remote-control desktop dialog', () => {
  test('is a separate beta menu and dialog, not a rename of trusted-Wi-Fi LAN control', () => {
    expect(renderToStaticMarkup(createElement(InternetQrRemoteControlDialog, {
      open: false,
      onClose() {},
    }))).toBe('');
    const html = renderToStaticMarkup(createElement(InternetQrRemoteControlDialog, {
      open: true,
      onClose() {},
    }));
    expect(html).toContain('data-testid="internet-qr-remote-control-dialog"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('외부 인터넷 QR 원격제어 · 베타');
    expect(html).toContain('같은 Wi‑Fi가 아니어도');
    expect(appSource).toContain('showQrRemoteControl');
    expect(appSource).toContain('showInternetQrRemoteControl');
    expect(appSource).toContain('QR 원격제어 · 이 Mac');
    // Menu copy lives in the language catalog. app-language-ui.mjs checks the
    // actual menu in every language and keeps it separate from the LAN dialog.
    expect(t('ko','internetRemoteBeta')).toBe('외부 인터넷 QR 원격제어 · 베타');
    expect(appSource).toContain("t(lang,'internetRemoteBeta')");
    expect(appSource).toContain('data-testid="open-internet-qr-remote-control"');
  });

  // 2026-12-12: the relay host on 1호 had been off since 12-04 and the dialog only said 「꺼짐」. Off must read as the setting it is.
  test('says plainly that external internet remote control is off, that it stays off, and what still works', () => {
    expect(INTERNET_REMOTE_OFF_LABEL).toBe('외부 인터넷 원격제어 꺼짐');
    expect(source).toContain('disabled: INTERNET_REMOTE_OFF_LABEL,');
    expect(INTERNET_REMOTE_OFF_NOTE).toContain('외부 인터넷 원격제어가 꺼져 있어');
    expect(INTERNET_REMOTE_OFF_NOTE).toContain('저절로 다시 켜지지 않으며');
    expect(INTERNET_REMOTE_OFF_NOTE).toContain('같은 Wi‑Fi의 생체 인증 워크룸');
    // The note sits in the disabled branch, before the enable heading, and is a status, not an error.
    const offBranch = source.slice(source.indexOf('{!status.enabled ? ('), source.indexOf('외부 인터넷 원격제어 켜고 QR 발급'));
    expect(offBranch).toContain('data-testid="internet-remote-off-note"');
    expect(offBranch).toContain('role="status"');
    expect(offBranch.indexOf('internet-remote-off-note')).toBeLessThan(offBranch.indexOf('원격제어 켜기 · 앱으로 원격제어'));
    expect(offBranch.slice(offBranch.indexOf('internet-remote-off-note'), offBranch.indexOf('{INTERNET_REMOTE_OFF_NOTE}'))).not.toMatch(/red-|amber-/);
  });

  test('app-only by default: the web-portal address is optional and blank means app-only', () => {
    // Friends who self-host Supabase and use only the iPhone app have no web portal.
    // A required HTTPS field used to block them at the first step.
    expect(source).toContain('data-testid="internet-remote-origin-hint"');
    expect(source).toContain('웹 포털 없이 앱으로만 원격제어합니다.');
    expect(source).toContain('data-testid="internet-remote-web-app-options"');
    expect(source).toContain('{WEB_APP_OPTIONAL_TITLE}');
    expect(source).toContain('data-testid="internet-remote-controller-origin"');
    expect(source).toContain('suggestedControllerOrigin');
    expect(source).toContain(': DEFAULT_REMOTE_CONTROLLER_ORIGIN;');
    // Blank no longer disables enable.
    expect(source).toContain('disabled={busy !== null || !riskAcknowledged}');
    expect(source).not.toContain('!riskAcknowledged || !controllerOrigin.trim()');
    // The literal lives in one module only.
    expect(source).not.toContain(new URL(DEFAULT_REMOTE_CONTROLLER_ORIGIN).host);
    expect(source).not.toContain('HTTPS controller origin\n');
    expect(source).toContain('내가 배포한 포털의 HTTPS 주소(선택)');
  });

  test('names the two remote channels one QR serves: the app and the web app', () => {
    for (const phrase of ['앱으로 원격제어', '웹앱으로 원격제어', '원격제어 켜기 · 앱으로 원격제어', '식별값으로만 쓰입니다(접속하지 않음)', 'data-testid="internet-remote-app-channel"', 'data-testid="internet-remote-web-channel-app-only"'])
      expect(source).toContain(phrase);
    expect(source).not.toContain('연결 중인 개인 컨트롤러');
  });

  test('uses the theme-aware solid foreground for the primary enable action', () => {
    const button = source.slice(
      source.indexOf('data-testid="enable-internet-qr-remote-control"'),
      source.indexOf('외부 인터넷 원격제어 켜고 QR 발급'),
    );
    expect(button).toContain('bg-[rgb(var(--info-rgb))]');
    expect(button).toContain('text-[var(--text-on-solid)]');
    expect(button).toContain('hover:brightness-110');
    expect(button).not.toContain('bg-sky-300');
    expect(button).not.toContain('text-slate-950');
  });

  test('states the hosting, login, expiry, approval, and least-authority contract before enable', () => {
    for (const phrase of [
      '현재 구성은 Vercel에서 검증합니다.',
      '정적 /remote 파일·Supabase 환경값·보안 헤더',
      'ChatGPT Sites는 배포·보안 헤더 호환성을 확인한 뒤 대체 후보',
      'Google 로그인',
      '30일·1회용',
      '유효기간이 길어도',
      '6자리 코드가 정확히 같을 때만 승인되며, 승인된 연결도 최대 30일 유지됩니다',
      '승인된 연결은 최대 30일',
      '등록 프로젝트·워크트리 제어, 프로젝트·AgentsToZ/Orca 워크트리 생성',
      '안전한 Codex 첫 대화 생성',
      '확인된 Git Commit·안전 Pull·Push·기본 브랜치 Merge와 허용된 앱 열기만 제공합니다.',
      '임의 파일 읽기·쓰기, 임의 명령, 워크트리 삭제',
      'Git 작업은 등록 프로젝트에서 휴대폰 확인 후 정해진 안전 동작만 실행하며',
      '이 Mac은 외부에 로컬 포트를 열지 않고',
      '경로, query, fragment, ID·토큰·키를 넣을 수 없습니다.',
      '허용된 프로젝트 열기·프로세스 제어 요청을 만들 수 있으므로',
      '이 주소의 /remote 코드 자체가',
      '본인이 배포하고 신뢰하는 HTTPS 주소만 입력하세요.',
      '베타 기능이며, 30일 1회용 QR',
      '최대 30일 연결',
    ]) expect(source).toContain(phrase);
    expect(source).not.toContain('파일 내용·Git 변경');
    expect(source).toContain('riskAcknowledged');
    expect(source).toContain('외부 인터넷 원격제어 켜고 QR 발급');
  });

  test('prefills only the previously verified personal Vercel origin', () => {
    expect(appSource).toContain("import { normalizeVercelPortalDeployUrl } from './portalDeployUrl';");
    expect(appSource).toContain('defaultControllerOrigin={normalizeVercelPortalDeployUrl(');
    expect(appSource).toContain('portalConfigRef.current?.portalDeployUrl');
    expect(source).toContain('defaultControllerOrigin?: string | null');
    expect(source).toContain('normalizeInternetRemoteControllerOrigin(defaultControllerOrigin)');
  });

  test('requires an exact user-entered SAS before calling approval', () => {
    expect(source).toContain("entered !== session.sasCode");
    expect(source).toContain('휴대폰과 Mac에 보이는 6자리 코드');
    expect(source).toContain('휴대폰과 일치한 6자리 코드를 직접 입력');
    expect(source).toContain('pattern="[0-9]{6}"');
    expect(source).toContain('maxLength={6}');
    expect(source).toContain('data-testid="approve-internet-remote-session"');
    expect(source).toContain('grantConversationScope,');
    expect(source).toContain('data-testid="grant-internet-remote-task-scope"');
    expect(source).toContain('data-testid="grant-internet-workroom-features"');
    expect(source).toContain('data-testid="approved-internet-workroom-permissions"');
    expect(source).toContain('data-testid="save-approved-internet-workroom-permissions"');
    expect(source).toContain('MOBILE_WORKSPACE_SCOPE_LABELS');
    expect(source).toContain('AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED');
    expect(source).toContain('안전 격리가 준비되지 않아 새 Codex 작업 권한을 켤 수 없습니다');
    expect(source).toContain('disabled={busy !== null || !AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED}');
    expect(source).toContain('과거 승인 권한 · 현재 실행 불가 · 해제만 가능');
    expect(source).toContain('위험 권한 우회 실행은 원격에서 허용되지 않습니다');
    expect(source).toContain("typeof error === 'string' && error.trim()");
  });

  test('renders QR locally but never copies, logs, or persists its fragment-bearing URL', () => {
    expect(source).toContain("import { QRCodeSVG } from 'qrcode.react';");
    expect(source).toContain('<QRCodeSVG');
    expect(source).toContain('title="30일 일회용 외부 인터넷 원격제어 QR"');
    expect(source).toContain('setPairing(null)');
    expect(source).not.toContain('navigator.clipboard');
    expect(source).not.toContain('localStorage');
    expect(source).not.toContain('sessionStorage');
    expect(source).not.toContain('console.log');
    expect(source).not.toContain('chart.googleapis.com');
    expect(source).not.toContain('api.qrserver.com');
    expect(source).toContain('QR 링크 자체는 브라우저 저장소·클립보드에 기록하지 않습니다.');
    expect(source).toContain('QR 연결 식별자·비밀값과 호스트 키');
    expect(source).toContain('이 계정 전용 파일(권한 0600)에 저장합니다.');
    expect(source).not.toContain('링크 원문은 저장·복사·재조회하지 않습니다.');
  });

  // 2026-11-09: the phone's 「저장된 Codex 대화」 console — the only client of the conversations-v1 scope — was removed on
  // 2026-11-08 (the portal, the same-Wi-Fi page and the iOS app send no conversation request; history uses its own
  // workroom history scopes). Offering the box to a new phone granted an authority nothing uses. The host, the wire
  // field and earlier grants are unchanged: an earlier grant is still shown so the person can turn it off.
  test('a new phone is not offered the stored-Codex-conversation scope; an earlier grant can only be turned off', () => {
    expect(source).not.toContain('data-testid="grant-internet-remote-conversation-scope"');
    expect(source).not.toContain('conversationScopeApprovals');
    expect(source).not.toContain('지속형 Codex 대화 및 대화 기록 열람 허용');
    expect(source).toContain('const grantConversationScope = false;');
    // A remembered tick from an earlier approval is neither pre-selected nor named in the card's summary: the preset has
    // no conversation field since 2026-11-09 (tests/internet-approval-preset.test.ts reads an old stored one).
    expect(source).toContain('const prefill = prefillFromPreset(preset, workroomOptions, AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED);');
    expect(source).toContain('if (!prefill || !(prefill.workroom || prefill.task)) return;');
    expect(source).not.toMatch(/prefill\.conversation|conversation: false \}/);
    // The approved card draws the box only for an earlier grant, and saving can keep or clear it, never add it.
    expect(source).toContain('const showConversationScope = session.conversationScopeGranted;');
    expect(source).toContain('{showConversationScope && <label');
    expect(source).toContain('const nextConversationScope = session.conversationScopeGranted && draft.conversation;');
    expect(source).toContain('nextConversationScope,\n      ));');
    expect(source).toContain('과거 승인 권한 · 지금 휴대폰 화면은 쓰지 않음 · 해제만 가능');
    // 2026-12-07: every remembered approval is also mirrored as a Screen-registered device's default (decisions 2 and 3).
    expect(source).toContain("rememberAndMirrorInternetApproval({task:nextTaskScope});");
    expect(source).not.toMatch(/\brememberInternetApproval\(/);
  });

  test('polls sanitized status without racing mutations and exposes revoke/disable controls', () => {
    expect(source).toContain('document.hidden');
    expect(source).toContain('pollInFlight');
    expect(source).toContain('managementRevisionRef.current');
    expect(source).toContain('3_000');
    expect(source).toContain("document.addEventListener('visibilitychange', handleVisibilityChange)");
    expect(source).toContain('api.revokeSession(session.sessionId)');
    expect(source).toContain('api.updateSessionScopes(');
    expect(source).toContain('data-testid="update-internet-remote-task-scope"');
    expect(source).toContain('data-testid="update-internet-remote-conversation-scope"');
    expect(source).toContain('data-testid="save-internet-remote-session-scopes"');
    expect(source).toContain('QR 재연결 없이 바로 적용됩니다');
    expect(source).toContain('api.disable()');
    expect(source).toContain('외부 인터넷 원격제어 전체 끄기');
  });

  test('uses the local phone alias consistently in rows, confirmation, and outcomes',()=>{
    expect(source).toContain('RemoteConnectionLabel');
    expect(source).toContain('internetConnectionLabelKey(session.sessionId)');
    expect(source).toContain('connectionDisplayName(internetConnectionLabelKey(session.sessionId)');
  });

  test('remains keyboard-contained and scrollable at saved high zoom', () => {
    expect(source).toContain("event.key === 'Escape'");
    expect(source).toContain("event.key !== 'Tab'");
    expect(source).toContain('previousFocusRef.current?.focus()');
    expect(source).toContain("maxHeight: 'calc(var(--ui-viewport-height, 100dvh) - max(24px, 10dvh))'");
    expect(source).toContain('w-full max-w-4xl min-w-0');
    expect(source).toContain('min-h-0 flex-1 overflow-y-auto');
    expect(source).toContain('grid-cols-1');
    expect(source).toContain('lg:grid-cols-[minmax(0,1fr)_280px]');
    expect((source.match(/min-h-11/g) ?? []).length).toBeGreaterThanOrEqual(7);
  });
});

describe('adding a second device over the internet path', () => {
  const source = readFileSync(new URL('../src/InternetQrRemoteControlDialog.tsx', import.meta.url), 'utf8');
  const apiServerSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');

  test('offers a new QR without disabling the host, and no longer says to turn it off', () => {
    // The relay binds one pairing row to one controller key, so a second phone
    // needs its own QR. The only documented route used to be disable→enable,
    // which revoked every connected device (VOC 2026-08-31 23:42).
    expect(source).toContain('data-testid="issue-internet-qr-remote-control-pairing"');
    expect(source).toContain('다른 기기 추가 (새 QR)');
    expect(source).toContain('handleIssuePairing');
    expect(source).toContain('api.issuePairing()');
    expect(source).not.toContain('새 QR이 꼭 필요하면 외부 인터넷 원격제어를 끈 뒤 다시 켜세요');
    expect(source).toContain('연결된 기기는 그대로 유지됩니다');
    expect(source).toContain('REMOTE_CONTROL_MAX_SESSIONS');
    expect(source).toContain('초과 발급 시 가장 오래된 미사용 QR이 자동 폐기됩니다');
  });

  test('the freshly minted QR survives unrelated sessions and clears only on its exact claim', () => {
    // Adding a device happens precisely when sessions already exist, and that
    // is the condition the poll uses to drop the QR from memory.
    expect(source).toContain('visiblePairingIdRef');
    expect(source).toContain('isInternetRemotePairingClaimed(');
    const current = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    expect(isInternetRemotePairingClaimed(current, [{ pairingId: other, approvalState: 'approved' }])).toBe(false);
    // Revocation cannot un-spend a one-use QR; leaving it visible invites a
    // rescan that the relay must reject.
    expect(isInternetRemotePairingClaimed(current, [{ pairingId: current, approvalState: 'revoked' }])).toBe(true);
    expect(isInternetRemotePairingClaimed(current, [{ pairingId: current, approvalState: 'pending' }])).toBe(true);
    expect(isInternetRemotePairingClaimed(current, [{ pairingId: current, approvalState: 'approved' }])).toBe(true);
  });

  test('an older database at the unused-QR limit gives an actionable upgrade path', () => {
    const issueRoute = apiServerSource.slice(
      apiServerSource.indexOf("pathname === '/api/remote-control/internet/pairing/issue'"),
      apiServerSource.indexOf("pathname === '/api/remote-control/internet/sessions/approve'"),
    );
    expect(issueRoute).toContain("error.code === 'REMOTE_CONTROL_PAIRING_LIMIT'");
    expect(issueRoute).toContain("'INTERNET_REMOTE_MIGRATION_REQUIRED'");
    expect(issueRoute).toContain('가장 오래된 미사용 QR을 안전하게 정리');
  });
});

describe('published QR lifetime and restart contract', () => {
  const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const guide = readFileSync(new URL('../docs/user-guide/GUIDE.md', import.meta.url), 'utf8');

  test('documents 30-day one-use QR, 24-hour pending approval, and distinct restart behavior', () => {
    for (const source of [agents, readme, guide]) {
      expect(source).toContain('30일');
      expect(source).toContain('24시간');
      expect(source).toContain('0600');
    }
    expect(agents).toContain('LAN·외부 모두 30일·일회용');
    expect(readme).toContain('LAN은 같은 기기의 저장된 연결로 최대 30일 안에 재접속');
    expect(readme).toContain('LAN 주소가 바뀐 경우의 자동 탐색은 아직 지원하지 않습니다');
    expect(readme).toContain('재시작 뒤 복원을 시도');
    expect(guide).toContain('내부 호스트 행만 최대 62일 유지');
    expect(readme).not.toContain('내부 릴레이 준비 행만 최대 32일');
  });
});

describe('phone connect link box (step ① data connection)', () => {
  // The dialog must stay clipboard-free (its QR URL carries the one-time pairing secret); the
  // copy lives in PhoneConnectLinkBox, which only accepts a PhoneConnectLinkText made by
  // buildPhoneConnectLink from public Supabase values.
  const box = readFileSync(new URL('../src/PhoneConnectLinkBox.tsx', import.meta.url), 'utf8');
  test('copies only a built connect link, never a pairing URL', () => {
    expect(box).toContain('link: PhoneConnectLinkText | null');
    expect(box).toContain('navigator.clipboard?.writeText(link)');
    expect(box).not.toMatch(/pairingUrl|pairing\.|bootstrap/);
    expect(box).not.toContain('localStorage');
    expect(source).toContain('<PhoneConnectLinkBox link={phoneConnectLink}');
    expect(source).toContain('useState<PhoneConnectLinkText | null>');
  });
});
