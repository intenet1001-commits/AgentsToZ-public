import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planSidecarBuild } from '../build-sidecar';

// The bundled helper's `omher-new-terminal` (src-tauri/native/codex-accessibility-helper/omher_terminal.c). These checks
// never point it at a real omher: every run names a missing or fake bundle, so nothing on screen is pressed.
const source = join(import.meta.dir, '../src-tauri/native/codex-accessibility-helper');
const root = mkdtempSync(join(tmpdir(), 'agentstoz-omher-helper-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const mac = process.platform === 'darwin' && existsSync('/usr/bin/clang');

function compile(args: string[]) {
  const run = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
}
function helper(args: string[]) {
  const run = Bun.spawnSync([join(root, 'helper'), ...args], { stdout: 'pipe', stderr: 'pipe', env: { PATH: '/usr/bin:/bin', HOME: root } });
  return { code: run.exitCode, out: run.stdout.toString().trim() };
}

test.skipIf(!mac)('the pure launcher matching passes its own checks', () => {
  compile(['/usr/bin/clang', '-std=c11', '-Wall', '-Wextra', '-Werror', join(source, 'omher_match.c'),
    join(source, 'tests/omher_match_test.c'), '-o', join(root, 'match-test')]);
  const run = Bun.spawnSync([join(root, 'match-test')], { stdout: 'pipe', stderr: 'pipe' });
  expect(run.stderr.toString()).toBe('');
  expect(run.exitCode).toBe(0);
});

test.skipIf(!mac)('the helper builds with the official flags and refuses without touching omher', () => {
  const plan = planSidecarBuild({ kind: 'development' }, { projectRoot: join(import.meta.dir, '..'), platform: 'darwin', arch: 'arm64' });
  const args = [...plan.nativeCommands[0]!.args];
  args[args.length - 1] = join(root, 'helper');
  compile(args);
  // Usage and an unverifiable bundle refuse before any Accessibility call.
  for (const bad of [[], ['--app', '/x/omher.app'], ['--app', '/x/omher.app', '--folder', '/tmp', '--agent', 'gemini'],
    ['--app', '/x/omher.app', '--folder', 'relative', '--agent', 'codex']]) {
    expect(helper(['omher-new-terminal', ...bad])).toEqual({ code: 64, out: '{"refused":"usage"}' });
  }
  const missing = helper(['omher-new-terminal', '--app', join(root, 'missing/omher.app'), '--folder', '/tmp', '--agent', 'codex']);
  expect(missing.code).toBe(2);
  expect(['{"refused":"accessibility"}', '{"refused":"omher-unverified"}']).toContain(missing.out);
  // A real-looking bundle that is not running is never "found" in another process.
  const fake = join(root, 'Applications/omher.app');
  mkdirSync(join(fake, 'Contents/MacOS'), { recursive: true });
  writeFileSync(join(fake, 'Contents/MacOS/omher'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(fake, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.ohmyhermes.omher</string>
<key>CFBundleExecutable</key><string>omher</string></dict></plist>`);
  const idle = helper(['omher-new-terminal', '--app', fake, '--folder', '/tmp', '--agent', 'claude']);
  expect(idle.code).toBe(2);
  expect(['{"refused":"accessibility"}', '{"refused":"omher-not-running"}']).toContain(idle.out);
  // The Codex composer command keeps its own contract.
  expect(helper(['--pid', '1']).out).toBe('CODEX_DESKTOP_PROCESS_NOT_FOUND');
});

test('the omher command presses only: no key, pointer or value is ever posted', () => {
  const code = readFileSync(join(source, 'omher_terminal.c'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  for (const forbidden of ['CGEventPost', 'CGEventCreateKeyboardEvent', 'CGEventCreateMouseEvent', 'AXUIElementPostKeyboardEvent',
    'AXUIElementSetAttributeValue', 'kAXFocusedAttribute', 'kAXValueAttribute', 'kAXConfirmAction', 'AXEnhancedUserInterface',
    'AXManualAccessibility', 'Choose folder']) {
    expect(code).not.toContain(forbidden);
  }
  expect(code.match(/AXUIElementPerformAction\(/g)?.length).toBe(1);
  expect(code).toContain('kAXPressAction');
  // The person's own input wins, the same as Hands.
  expect(code).toContain('CGEventSourceSecondsSinceLastEventType');
});

test('the macOS app bundle ships the helper: tauri.conf.json lists it, the Windows file keeps its own list', () => {
  // 4933 (2026-12-22): build-sidecar.ts built and the Developer ID step expects Resources/resources/agentstoz-codex-accessibility-helper,
  // but no bundle.resources entry matched it, so the installed app had no helper and every omher pick fell back to
  // 「이 설치본에서는 omher 터미널을 자동으로 만들 수 없습니다.」 (the same gap left the Codex desktop submit without it).
  const root = join(import.meta.dir, '..');
  const base = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const windows = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.windows.conf.json'), 'utf8'));
  expect(base.bundle.resources).toContain('resources/agentstoz-codex-accessibility-helper');
  expect(windows.bundle.resources).not.toContain('resources/agentstoz-codex-accessibility-helper');
});

test('the AX walk reads AXHelp when AXDescription is empty: omher puts folder and agent paths in title=', () => {
  // Real omher 1.3.6 (4935, 2026-12-22): the chip, recent-folder rows and agent rows had an empty AXDescription and
  // their absolute path in AXHelp, so reading AXDescription alone found no chip and every run refused.
  const walk = readFileSync(join(source, 'omher_terminal.c'), 'utf8');
  expect(walk).toContain('kAXChildrenAttribute, kAXHelpAttribute }');
  expect(walk).toContain('CFArrayCreate(kCFAllocatorDefault, names, 6,');
  expect(walk).toMatch(/CFStringGetLength\(description\) == 0\) \{\s*description = attribute_or_null\(values, 5\);/);
});
