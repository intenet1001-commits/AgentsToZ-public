import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const PORTAL = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');
const PORTAL_CSS = readFileSync(new URL('../src/remote-control-portal.css', import.meta.url), 'utf8');

/**
 * Every unmapped failure collapsed into "Mac과 인터넷 상태를 확인해 주세요".
 *
 * The screen said to check the internet while the real state was
 * `approval-required`, so the actual code never reached the user and could not
 * be reported or acted on. The fallback stays as the human sentence, but the
 * machine-readable token has to travel with it.
 */
describe('portal remote control surfaces the real failure token', () => {
  test('an unmapped error keeps its code alongside the human message', () => {
    expect(PORTAL).toContain('remoteControlErrorDetail');
    // The fallback sentence remains, but is no longer the whole story.
    expect(PORTAL).toContain('Mac과 인터넷 상태를 확인해 주세요');
  });

  test('the failure detail is rendered, not just stored', () => {
    expect(PORTAL).toContain('remote-alert-detail');
    expect(PORTAL_CSS).toContain('.remote-alert-detail');
  });

  test('the detail can be copied so it can be pasted into a report', () => {
    expect(PORTAL).toContain('navigator.clipboard');
    expect(PORTAL).toContain('오류 정보 복사');
  });
});

/**
 * The resume note tells the user to scan a new QR to add another Mac, but the
 * scan button lived only in the portal header — a different screen. Put the
 * entry point where the instruction is.
 */
describe('portal remote control offers QR scanning on this screen', () => {
  test('a scan entry point exists on the remote control screen', () => {
    expect(PORTAL).toContain('remote-portal-scan');
    expect(PORTAL).toContain('QR 스캔');
  });

  test('the scan control sits with the top navigation, not at the bottom', () => {
    const navIndex = PORTAL.indexOf('workspace-navigation');
    const scanIndex = PORTAL.indexOf('remote-portal-scan');
    expect(navIndex).toBeGreaterThan(-1);
    expect(scanIndex).toBeGreaterThan(-1);
    // Rendered in the same header block, before the security note and panels.
    expect(scanIndex).toBeLessThan(PORTAL.indexOf('remote-security-note'));
  });

  test('scanning uses the shared scanner without unloading the connection owner', () => {
    expect(PORTAL).toContain('onDetected={acceptPairing}');
    expect(PORTAL).not.toContain('href="/?scan=remote"');
  });
});

/**
 * uxp-pb (2026-12-01): the error card was a code, a copy button and two VOC buttons over every screen. It is one line now:
 * a plain cause, 「자세히」 and a ✕; the rest opens under 자세히 with the same test IDs.
 */
describe('portal error line', () => {
  test('a refusal code reads as its cause, any other message as itself', async () => {
    const { remoteAlertLine, remoteAlertKey } = await import('../src/remoteAlertLine.ts');
    expect(remoteAlertLine('이 테스트 Mac에는 없는 동작입니다.', 'ACTION_NOT_ALLOWED')).toBe('이 Mac에서는 할 수 없는 동작입니다');
    expect(remoteAlertLine('Mac이 응답하지 않습니다.', 'SOMETHING_NEW')).toBe('Mac이 응답하지 않습니다.');
    expect(remoteAlertLine('문장', '')).toBe('문장');
    expect(remoteAlertKey('a', 'X')).not.toBe(remoteAlertKey('a', 'Y'));
    const { remoteAlertDismissal, remoteShownAlertKey } = await import('../src/remoteAlertLine.ts');
    // The same controller sentence on another Mac is another alert: closing it on Mac A does not hide Mac B's.
    const onA = remoteShownAlertKey({error: '', statusError: 'unsettled', code: '', hostId: 'mac-a'});
    expect(remoteShownAlertKey({error: '', statusError: 'unsettled', code: '', hostId: 'mac-b'})).not.toBe(onA);
    expect(remoteAlertKey('a', 'X', '')).toBe(remoteAlertKey('a', 'X'));
    // One tap closes the line when the phone's error and the controller's error are both there.
    const both = remoteAlertDismissal({error: 'unsettled', statusError: 'unsettled', code: 'C', hostId: 'mac-a', loginRecovery: false});
    expect(both.clearError).toBe(true);
    expect(both.dismissed).toBe(remoteShownAlertKey({error: '', statusError: 'unsettled', code: 'C', hostId: 'mac-a'}));
    // Only the phone's error: cleared, nothing hidden. Only the controller's, or a sign-in failure: hidden as shown.
    expect(remoteAlertDismissal({error: 'mine', statusError: '', code: '', hostId: 'mac-a', loginRecovery: false})).toEqual({clearError: true, dismissed: null});
    expect(remoteAlertDismissal({error: '', statusError: 'unsettled', code: '', hostId: 'mac-a', loginRecovery: false})).toEqual({clearError: false, dismissed: onA});
    expect(remoteAlertDismissal({error: 'login', statusError: '', code: 'L', hostId: 'mac-a', loginRecovery: true})).toEqual({clearError: false, dismissed: remoteAlertKey('login', 'L')});
  });

  test('the line has 자세히 and a ✕, and the code and VOC actions sit inside 자세히', () => {
    expect(PORTAL).toContain('data-testid="remote-alert-more"');
    expect(PORTAL).toContain('data-testid="remote-alert-close"');
    const body = PORTAL.indexOf('data-testid="remote-alert-body"');
    expect(body).toBeGreaterThan(-1);
    expect(PORTAL.indexOf('<ErrorVocActions message={error || status.error}')).toBeGreaterThan(body);
    expect(PORTAL.indexOf('오류 정보 복사', body)).toBeGreaterThan(body);
  });

  test('it gives way to a sheet, a tab change and a successful action', () => {
    expect(PORTAL).toContain('alertKey !== dismissedAlert && !sheetOpen');
    expect(PORTAL).toContain("if (tab !== workspaceTab) { setNotice(''); leaveTabAlert(); }");
    expect(PORTAL).toContain('// A successful action puts away the last error line');
  });

  test('its controls are 44px and the cause keeps to one line', () => {
    expect(PORTAL_CSS).toMatch(/\.remote-alert-close \{[^}]*width: 44px; height: 44px;/);
    expect(PORTAL_CSS).toMatch(/\.remote-alert-more \{[^}]*min-height: 44px;/);
    // Two lines at most (uxp-pb fix): a one-line ellipsis cut the half of a long message that matters.
    expect(PORTAL_CSS).toMatch(/\.remote-alert \.remote-alert-cause \{[^}]*-webkit-line-clamp: 2;/);
    expect(PORTAL_CSS).not.toMatch(/\.remote-alert \.remote-alert-cause \{[^}]*white-space: nowrap;/);
  });

  test('an unsettled request reads as 「may already have run」, never cut before it (uxp-pb fix)', async () => {
    const { remoteAlertLine } = await import('../src/remoteAlertLine.ts');
    const { REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES } = await import('../src/remoteControlRelayController.ts');
    expect(REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES.size).toBeGreaterThan(0);
    for (const message of REMOTE_CONTROL_UNSETTLED_REQUEST_MESSAGES) {
      const line = remoteAlertLine(message, '');
      expect(line).toContain('완료 여부를 알 수 없습니다');
      expect(line).toContain('이미 실행됐을 수 있으니');
      expect(line.length).toBeLessThanOrEqual(48);
    }
  });

  test('a tab change clears only the phone\'s own error, and never a sign-in failure (uxp-pb fix)', () => {
    // The controller's warning (status.error) is not put away by leaving a tab; ✕ hides it only while it lasts.
    const at = PORTAL.indexOf('const leaveTabAlert');
    const leave = PORTAL.slice(at, PORTAL.indexOf('\n', at));
    expect(leave).toContain('error && !loginRecovery');
    expect(leave).not.toContain('status.error');
    expect(leave).not.toContain('setDismissedAlert');
    const close = PORTAL.slice(PORTAL.indexOf('const closeAlert'), at);
    // ✕ decides through remoteAlertDismissal (the phone's own error is cleared unless it is a sign-in failure).
    expect(close).toContain('remoteAlertDismissal({error, statusError: status.error ||');
    expect(close).toContain("if (close.clearError) setError('')");
    // The login recovery row still hangs on `error`, which a hidden sign-in failure keeps.
    expect(PORTAL).toContain('{error && loginRecovery && <div className="portal-login-recovery">');
  });

  test('a closed controller warning shows again when it comes back (uxp-pb fix)', () => {
    expect(PORTAL).toContain("useEffect(() => { if (!error && !status.error) setDismissedAlert(''); }, [error, status.error]);");
  });
});
