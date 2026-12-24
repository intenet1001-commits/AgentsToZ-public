import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// 2026-11-09: the portal folded language, theme, reload and 「기기 연결 설정」 into one 「설정」 group
// (`details[data-testid=remote-settings]` in the footer). The iPhone workroom probe (check-workroom.ts) still clicked
// `.workspace-theme summary` straight away, which now sits inside that closed group, so its theme checks no longer
// exercised what a person does: open 「설정」, then the theme picker. Source contract only; the probe runs on a device.
const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

test('the portal draws the theme picker inside the folded 「설정」 group', () => {
  const portal = read('src/remote-control-portal-main.tsx');
  const settings = portal.slice(portal.indexOf('<details className="workspace-settings" data-testid="remote-settings">'));
  expect(settings.length).toBeGreaterThan(0);
  const picker = settings.indexOf('<WorkspaceThemePicker />');
  expect(picker).toBeGreaterThan(-1);
  expect(picker).toBeLessThan(settings.indexOf('</details>'));
  expect(read('src/WorkspaceThemePicker.tsx')).toContain('<details ref={picker} className="workspace-theme">');
});

test('the workroom probe opens 「설정」 before the theme picker, and closes it again', () => {
  const probe = read('mobile/ios/scripts/fixtures/WorkroomProbe.swift');
  const openSettings = probe.indexOf(`document.querySelector('[data-testid=remote-settings] > summary').click(); true`);
  const settingsOpen = probe.indexOf('"portal-settings-opens"');
  const openTheme = probe.indexOf(`document.querySelector('[data-testid=remote-settings] .workspace-theme summary').click(); true`);
  const themeOpen = probe.indexOf('"portal-theme-opens"');
  const outside = probe.indexOf('label: "portal-outside-closes-and-navigates"');
  const closeSettings = probe.indexOf(`document.querySelector('[data-testid=remote-settings]').open = false; true`);
  for (const at of [openSettings, settingsOpen, openTheme, themeOpen, outside, closeSettings]) expect(at).toBeGreaterThan(-1);
  expect(openSettings).toBeLessThan(settingsOpen);
  expect(settingsOpen).toBeLessThan(openTheme);
  expect(openTheme).toBeLessThan(themeOpen);
  expect(themeOpen).toBeLessThan(outside);
  // The group is closed again before the later layout checks, which ran with it closed before 「설정」 existed.
  expect(outside).toBeLessThan(closeSettings);
  expect(closeSettings).toBeLessThan(probe.indexOf('"portal-fits-native-viewport"'));
  // No click reaches the theme summary outside the group any more.
  expect(probe).not.toContain(`document.querySelector('.workspace-theme summary').click()`);
});
