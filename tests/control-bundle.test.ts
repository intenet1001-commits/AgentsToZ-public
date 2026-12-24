import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CONTROL_BUNDLE_ID, CONTROL_EXECUTABLE, CONTROL_TEAM_ID, controlEntitlements} from '../scripts/computerUseControlBundle';
import {assertControlBundleEntitlements, CONTROL_HELPER_BUNDLE_PATH, CONTROL_HELPER_EXECUTABLE_PATH,
  CONTROL_HELPER_SIGNING_REQUIREMENT, INSTALLABLE_BUILD_NEEDS_CONTROL, parseControlBundleBuildOptions} from '../stageComputerUseControlBundle';
import {classifyDeveloperIdMachO, developerIdCodesignArguments, planDeveloperIdSigning} from '../src/macOSDeveloperIdBuild';

// AgentsToZ Control rides inside the main app since 2026-11-07 (DESIGN 2026-11-04 item E): a new Mac had no way to
// get it before, so computer use and the community stopped at 「Control 도우미를 설치한 뒤 열어 주세요」.
const rust = readFileSync(join(import.meta.dir, '../src-tauri/src/screen_helper.rs'), 'utf8');
const control = rust.match(/const fn control\(\) -> Helper \{([\s\S]*?)\n\}/u)?.[1] ?? '';
const field = (name: string) => control.match(new RegExp(`${name}: "([^"\\n]+)"`, 'u'))?.[1];

test('the staged Control is what the native installer looks for and installs', () => {
  expect(control).not.toBe('');
  expect(CONTROL_HELPER_BUNDLE_PATH).toBe(`Contents/Helpers/${field('app_name')}`);
  expect(field('bundle_id')).toBe(CONTROL_BUNDLE_ID);
  expect(field('executable')).toBe(CONTROL_EXECUTABLE);
  expect(CONTROL_HELPER_EXECUTABLE_PATH).toBe(`${CONTROL_HELPER_BUNDLE_PATH}/Contents/MacOS/${CONTROL_EXECUTABLE}`);
  // The bridge opens and checks only /Applications/AgentsToZ Control.app, so the installer puts it nowhere else.
  const bridge = readFileSync(join(import.meta.dir, '../src-tauri/native/computer-use/ClientBridge/ComputerUseClientBridge.m'), 'utf8');
  expect(bridge).toContain(`@"/Applications/${field('app_name')}"`);
  expect(control).toContain('system_applications_only: true');
  // Files are swapped under a running Control, which is never stopped; Control restarts itself when idle.
  expect(control).toContain('replace_while_running: true');
  expect(control).toContain('defer_while_running: false');
  expect(rust).toMatch(/for helper in \[&SCREEN, &VIEWER, &CONTROL\] \{\n\s+tauri::async_runtime::spawn_blocking/u);
});

test('the signing requirement the build checks is the installer\'s Developer ID form', () => {
  expect(rust).toContain('certificate leaf[subject.OU] = \\"{TEAM_ID}\\"');
  expect(CONTROL_HELPER_SIGNING_REQUIREMENT).toContain(`identifier "${CONTROL_BUNDLE_ID}"`);
  expect(CONTROL_HELPER_SIGNING_REQUIREMENT).toContain(`certificate leaf[subject.OU] = "${CONTROL_TEAM_ID}"`);
  expect(CONTROL_HELPER_SIGNING_REQUIREMENT).toContain('certificate 1[field.1.2.840.113635.100.6.2.6] exists');
});

test('the payload keeps only Control\'s own keychain identity', () => {
  const xml = controlEntitlements();
  expect(() => assertControlBundleEntitlements(xml)).not.toThrow();
  for (const changed of [
    xml.replaceAll(CONTROL_BUNDLE_ID, 'com.intenet.agentstozbycs'),
    xml.replace('</array>', `<string>${CONTROL_TEAM_ID}.*</string></array>`),
    xml.replace('</dict>', '<key>com.apple.security.cs.allow-jit</key><true/></dict>'),
    xml + xml,
    '',
  ]) expect(() => assertControlBundleEntitlements(changed)).toThrow();
});

test('the main Developer ID pipeline preserves the separately signed Control and never re-signs it', () => {
  const target = classifyDeveloperIdMachO(CONTROL_HELPER_EXECUTABLE_PATH);
  expect(target).toEqual({path: CONTROL_HELPER_BUNDLE_PATH, kind: 'control-app', entitlements: 'none'});
  expect(planDeveloperIdSigning(['Contents/MacOS/app', CONTROL_HELPER_EXECUTABLE_PATH])).toEqual([
    target, {path: '', kind: 'app', entitlements: 'gui'},
  ]);
  expect(() => developerIdCodesignArguments(target, {appBundlePath: '/tmp/app.app', certificateFingerprint: 'A'.repeat(40),
    entitlementPaths: {gui: '/tmp/gui', jit: '/tmp/jit'}})).toThrow('never re-signed');
  expect(() => classifyDeveloperIdMachO(`${CONTROL_HELPER_BUNDLE_PATH}/Contents/MacOS/foreign`)).toThrow('Unplanned Mach-O');
});

test('an installable community build cannot forget Control, and the flags stay explicit', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'agentstoz-control-options-'));
  try {
    const profile = join(scratch, 'control.provisionprofile');
    writeFileSync(profile, 'profile');
    const base = ['--embedded-browser', '--developer-id'];
    expect(() => parseControlBundleBuildOptions(base, true)).toThrow(INSTALLABLE_BUILD_NEEDS_CONTROL);
    expect(parseControlBundleBuildOptions([...base, '--with-control', '--control-profile', profile], true))
      .toEqual({buildArguments: base, profile});
    expect(parseControlBundleBuildOptions([...base, '--without-control'], true)).toEqual({buildArguments: base});
    // A build without the community, or not for Developer ID, is never forced to carry Control.
    expect(parseControlBundleBuildOptions(base, false)).toEqual({buildArguments: base});
    expect(parseControlBundleBuildOptions(['--embedded-browser'], true)).toEqual({buildArguments: ['--embedded-browser']});
    for (const wrong of [
      [...base, '--with-control', '--without-control', '--control-profile', profile],
      ['--with-control', '--control-profile', profile],
      ['--without-control'],
      [...base, '--with-control'],
      [...base, '--control-profile', profile],
      [...base, '--with-control', '--control-profile', 'relative.provisionprofile'],
      [...base, '--with-control', '--control-profile', join(scratch, 'missing.provisionprofile')],
      [...base, '--with-control', '--control-profile', `${scratch}/../${scratch.split('/').pop()}/control.provisionprofile`],
      [...base, '--with-control', '--control-profile'],
      [...base, '--with-control', '--control-profile', '--without-control'],
      [...base, '--with-control', '--control-profile', profile, '--control-profile', profile],
    ]) expect(() => parseControlBundleBuildOptions(wrong, true)).toThrow();
  } finally { rmSync(scratch, {recursive: true, force: true}); }
});

test('opening Control from computer use installs the carried one first and explains a missing one', () => {
  const bridge = readFileSync(join(import.meta.dir, '../src-tauri/src/computer_use_bridge.rs'), 'utf8');
  const open = bridge.slice(bridge.indexOf('"open" => {'), bridge.indexOf('_ => json!({"success":false,"code":"operation-not-allowed"'));
  expect(open.indexOf('ensure_control_installed()')).toBeGreaterThan(0);
  expect(open.indexOf('ensure_control_installed()')).toBeLessThan(open.indexOf('agentstoz_control_open()'));
  expect(open).toContain('if code==-7');
});
