/**
 * C7: the 「화면 등록으로 연결된 기기」 section of the 「QR 원격제어 · 이 Mac」 dialog — each live Screen-registered session with
 * its device name, start time, 끊기 and its scope; widening the scope says it asks for Touch ID.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MOBILE_WORKSPACE_SCOPE_LABELS } from '../src/mobileWorkspaceProtocol';
import { ScreenWorkroomDevicesView, type ScreenWorkroomDevicesViewProps } from '../src/ScreenWorkroomDevicesSection';
import { SCREEN_WORKROOM_SCOPE_FEATURES, type ScreenWorkroomStatus } from '../src/screenWorkroomScope';

const SESSION = '6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b';
const status = (sessions: ScreenWorkroomStatus['sessions'], running = true): ScreenWorkroomStatus => ({ supported: true, running, sessions });
const row = (patch: Partial<ScreenWorkroomStatus['sessions'][number]> = {}): ScreenWorkroomStatus['sessions'][number] => ({
  sessionId: SESSION, name: '아이폰 13 Pro Max', startedAt: '2026-12-07T01:02:03.000Z', gate: 'open', grantRevision: 2,
  scope: { targetIds: ['a'], workspaceScopes: ['tester.read'], revision: 2 }, ...patch,
});
const noop = () => {};
const render = (props: Partial<ScreenWorkroomDevicesViewProps>) => renderToStaticMarkup(createElement(ScreenWorkroomDevicesView, {
  status: null, error: '', notice: null, busy: false, editing: null,
  onDisconnect: noop, onEdit: noop, onCancelEdit: noop, onDraftChange: noop, onSave: noop, onTurnOff: noop, ...props,
}));

describe('「화면 등록으로 연결된 기기」 section', () => {
  test('is absent where the Screen-registered Workroom is not supported (or not yet read)', () => {
    expect(render({})).toBe('');
    expect(render({ status: { supported: false, running: false, sessions: [] } })).toBe('');
  });

  test('says when no device is connected, and whether it is waiting', () => {
    const waiting = render({ status: status([]) });
    expect(waiting).toContain('화면 등록으로 연결된 기기');
    expect(waiting).toContain('아직 연결된 기기가 없습니다.');
    expect(waiting).toContain('data-testid="screen-workroom-listener-on"');
    const off = render({ status: status([], false) });
    expect(off).toContain('data-testid="screen-workroom-listener-off"');
    expect(off).toContain('‘워크룸에도 쓰기’');
  });

  test('lists each session with name, start time, scope, 끊기 and 범위 바꾸기', () => {
    const html = render({ status: status([row()]) });
    expect(html).toContain('아이폰 13 Pro Max');
    expect(html).toContain('시작 ');
    expect(html).toContain('프로젝트 1개 · 기능 1개');
    expect(html).toContain('data-testid="screen-workroom-disconnect"');
    expect(html).toContain('>끊기<');
    expect(html).toContain('data-testid="screen-workroom-scope-edit"');
    expect(html).toContain('범위 바꾸기');
    const none = render({ status: status([row({ scope: null, grantRevision: null })]) });
    expect(none).toContain('워크룸 범위를 아직 고르지 않았습니다');
  });

  test('says when the oracle holds the session read-only or paused', () => {
    expect(render({ status: status([row({ gate: 'read-only' })]) })).toContain('읽기만');
    expect(render({ status: status([row({ gate: 'paused' })]) })).toContain('멈춤');
  });

  test('the editor: project choice, the allowed features only, and Touch ID named when it widens', () => {
    const options = [{ value: 'target:a', label: '프로젝트 A' }];
    const editing = { sessionId: SESSION, draft: { scope: 'target:a', workspaceScopes: ['tester.read' as const] }, options, optionsNotice: '', widens: true };
    const html = render({ status: status([row()]), editing });
    expect(html).toContain('data-testid="screen-workroom-scope-target"');
    expect(html).toContain('프로젝트 A');
    for (const feature of SCREEN_WORKROOM_SCOPE_FEATURES) expect(html).toContain(MOBILE_WORKSPACE_SCOPE_LABELS[feature]);
    for (const consent of ['files.read', 'automation.manage', 'external-sessions.read', 'voice.remote-ops'] as const) {
      expect(html).not.toContain(MOBILE_WORKSPACE_SCOPE_LABELS[consent]);
    }
    expect(html).toContain('Touch ID로 확인하고 저장');
    expect(html).toContain('넓히는 저장은 이 Mac의 Touch ID(또는 Apple Watch)로 확인합니다.');
    expect(html).toContain('data-testid="screen-workroom-scope-off"');
    const narrowing = render({ status: status([row()]), editing: { ...editing, widens: false } });
    expect(narrowing).not.toContain('Touch ID로 확인하고 저장');
    expect(narrowing).toContain('>저장<');
  });

  test('the dialog shows the section, and the container reads, ends and saves only through the screen workroom client', () => {
    const dialog = readFileSync(new URL('../src/QrRemoteControlDialog.tsx', import.meta.url), 'utf8');
    expect(dialog).toContain("import { ScreenWorkroomDevicesSection } from './ScreenWorkroomDevicesSection';");
    expect(dialog.indexOf('<ScreenWorkroomDevicesSection')).toBeGreaterThan(dialog.indexOf('<ScreenHelperEntry />'));
    const section = readFileSync(new URL('../src/ScreenWorkroomDevicesSection.tsx', import.meta.url), 'utf8');
    expect(section).toContain('export function ScreenWorkroomDevicesSection({ api = screenWorkroomApi }');
    expect(section).toContain('api.status()');
    expect(section).toContain('api.disconnect(row.sessionId)');
    expect(section).toContain('api.saveScope(args, widens)');
    expect(section).toContain('SCREEN_WORKROOM_STATUS_POLL_MS');
    expect(section).not.toContain('/api/');
    const client = readFileSync(new URL('../src/qrRemoteControlClient.ts', import.meta.url), 'utf8');
    // Widening goes only through the Touch ID command; narrowing is an ordinary management request.
    expect(client).toContain("invoke<unknown>('screen_workroom_scope_write', { args })");
    expect(client).toContain('if (widens)');
  });
});
