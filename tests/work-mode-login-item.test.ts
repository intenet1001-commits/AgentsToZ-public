import {expect, test} from 'bun:test';
import {workModeCopy, workModeMessages} from '../src/i18n';
import {createWorkModeClient, type WorkModeNativeInvoker} from '../src/workModeClient';
import {workModeLoginItemView} from '../src/workModeLoginItem';

const ko = workModeCopy('ko');

test('「Mac을 다시 켜면 앱 자동으로 열기」 says on, off or what macOS still waits for, with one switch', () => {
  expect(workModeLoginItemView({state: 'on'}, ko)).toEqual({value: ko.enabled, action: {enabled: false, label: ko.loginItemDisable}, approve: null});
  expect(workModeLoginItemView({state: 'off', error: null}, ko)).toEqual({value: ko.disabled, action: {enabled: true, label: ko.loginItemEnable}, approve: null});
  // Registered but not yet allowed: the switch can still take it back, and the approval button finishes it.
  expect(workModeLoginItemView({state: 'approval'}, ko)).toEqual({value: ko.loginItemApproval, action: {enabled: false, label: ko.loginItemDisable}, approve: ko.loginItemApprove});
  expect(ko.loginItemApprove).toBe('로그인 항목 허용하기…');
});

test('no row where there is no login item: Windows, Linux, a development run or an older host', () => {
  expect(workModeLoginItemView({state: 'unsupported'}, ko)).toBeNull();
  expect(workModeLoginItemView(undefined, ko)).toBeNull();
});

test('every language names the row, both switch directions and the approval, and says 퇴근 leaves it alone', () => {
  for (const [lang, copy] of Object.entries(workModeMessages)) {
    for (const key of ['loginItem', 'loginItemApproval', 'loginItemEnable', 'loginItemDisable', 'loginItemApprove', 'loginItemRequested', 'loginItemHint'] as const) {
      expect(copy[key].trim().length, `${lang}.${key}`).toBeGreaterThan(0);
    }
    expect(copy.loginItemEnable, lang).not.toBe(copy.loginItemDisable);
    expect(copy.loginItemApproval, lang).not.toBe(copy.disabled);
    expect(copy.loginItemRequested, lang).toContain('AgentsToZ_byCS');
    // Asked, not confirmed: macOS reports nothing back about opening System Settings.
    expect(copy.loginItemRequested, lang).not.toBe(copy.loginItemApprove);
  }
  // The start side is said before pressing it, and the hint names the stop button that does not change it.
  expect(ko.alwaysHint).toContain('자동으로 열기');
  expect(ko.loginItemHint).toContain(`「${ko.stop}」`);
  expect(ko.loginItemHint).toContain('로그인');
});

test('the client switches the login item and asks for System Settings through their own native commands', async () => {
  const calls: unknown[][] = [];
  const invoke = (async (...args: unknown[]) => {
    calls.push(args);
    return args[0] === 'open_login_item_settings' ? undefined : {supported: true, revision: 2, endsAt: null, keepDisplayOn: false, loginItem: {state: 'off', error: null}};
  }) as WorkModeNativeInvoker;
  const workMode = createWorkModeClient(invoke);
  expect((await workMode.setLoginItem(false)).loginItem?.state).toBe('off');
  await workMode.setLoginItem(true);
  await workMode.openLoginItemSettings();
  expect(calls).toEqual([['set_login_item', {enabled: false}], ['set_login_item', {enabled: true}], ['open_login_item_settings']]);
});
