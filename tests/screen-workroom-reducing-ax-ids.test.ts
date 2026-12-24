import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

// Screen automation phase 0 (2026-12-08): the AgentsToZ Screen controls that only take privilege away carry a stable
// accessibility identifier, so an agent's osascript/AX presses them by identity instead of by button index (the row
// buttons read 'missing value' for their name in build 4006). No control that raises privilege carries one. These read
// the committed sources; the identifier values themselves are checked by ScreenReducingControlTests (swift test). They
// build, sign, launch and press nothing.
const screenDir = 'native/screen-control/Sources/AgentsToZScreen';
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const files = readdirSync(new URL(`../${screenDir}`, import.meta.url)).filter((name) => name.endsWith('.swift')).sort();
const sources: Record<string, string> = Object.fromEntries(files.map((name) => [name, read(`${screenDir}/${name}`)]));
/** A Screen source by file name; a missing file fails the test instead of reading as empty. */
function source(name: string): string {
  const text = sources[name];
  if (text === undefined) throw new Error(`${screenDir}/${name} is missing`);
  return text;
}

/** The line a SwiftUI modifier hangs from: walk up over `.modifier` lines to the statement that starts the control. */
function head(lines: string[], at: number): string {
  let index = at;
  while (index > 0 && (lines[index] ?? '').trim().startsWith('.')) index -= 1;
  return (lines[index] ?? '').trim();
}

/** A control's whole statement: its line, its trailing closure to the matching brace, then the `.modifier` lines after. */
function chain(lines: string[], at: number): string {
  const out = [lines[at] ?? ''];
  let depth = 0;
  const count = (line: string) => { for (const c of line) depth += c === '{' ? 1 : c === '}' ? -1 : 0; };
  count(lines[at] ?? '');
  let index = at + 1;
  for (; index < lines.length && depth > 0; index += 1) { out.push(lines[index] ?? ''); count(lines[index] ?? ''); }
  for (; index < lines.length && (lines[index] ?? '').trim().startsWith('.'); index += 1) out.push(lines[index] ?? '');
  return out.join('\n');
}

/** Any way Swift sets an accessibility identifier: SwiftUI's modifier, its deprecated `.accessibility(identifier:)` form, or
 * AppKit's setter. A check that misses one form would let an identifier onto a raising control unseen. */
const ANY_IDENTIFIER = /ccessibilityIdentifier|accessibility\s*\(\s*identifier\s*:/;

/** The argument of the call whose `(` is at `open`, up to its matching `)` (nested parentheses included). */
function argument(line: string, open: number): string {
  let depth = 0;
  for (let index = open; index < line.length; index += 1) {
    if (line[index] === '(') depth += 1;
    if (line[index] === ')' && --depth === 0) return line.slice(open + 1, index);
  }
  return line.slice(open + 1);
}

/** Every identifier set in the Screen app's sources, as [file, the control's line, the identifier expression]. Every call
 * on a line counts, wherever it sits on the line (a trailing comment or another modifier after it changes nothing). */
function identifierSites(): [string, string, string][] {
  const sites: [string, string, string][] = [];
  for (const name of files) {
    const lines = source(name).split('\n');
    lines.forEach((line, index) => {
      for (const match of line.matchAll(/\.accessibilityIdentifier\(/g)) {
        sites.push([name, head(lines, index), argument(line, match.index! + match[0].length - 1)]);
      }
      for (const match of line.matchAll(/setAccessibilityIdentifier\(/g)) {
        sites.push([name, line.trim(), argument(line, match.index! + match[0].length - 1)]);
      }
      // The deprecated SwiftUI form is never used here: any such line is a site no expected row matches.
      if (/accessibility\s*\(\s*identifier\s*:/.test(line)) sites.push([name, line.trim(), 'deprecated .accessibility(identifier:)']);
    });
  }
  return sites;
}

// [file, the control, its identifier, why it only lowers].
const REDUCE: [string, string, string, string][] = [
  ['ScreenApp.swift', 'Button("끄기") { service.turnOff() }', 'ScreenReducingControl.menuOff', 'menu bar, on: turns screen control off'],
  ['ScreenApp.swift', 'Button("끄기") { service.turnOff() }', 'ScreenReducingControl.menuOff', 'menu bar, waiting: turns screen control off'],
  ['ScreenApp.swift', 'Button("연결 끊기 (\\(EndSessionHotKey.label))") { service.disconnect() }', 'ScreenReducingControl.menuDisconnect', 'menu bar: ends the phone session'],
  ['ScreenApp.swift', 'Button("연결 끊기") { service.disconnect() }', 'ScreenReducingControl.statusDisconnect', 'status window: ends the phone session'],
  ['ScreenApp.swift', 'Button("끄기") { service.turnOff() }', 'ScreenReducingControl.statusOff', 'status window, on: turns screen control off'],
  ['ScreenApp.swift', 'Button("끄기") { service.turnOff() }', 'ScreenReducingControl.statusOff', 'status window, waiting: turns screen control off'],
  ['ScreenApp.swift', 'Button(ScreenWorkroomText.turnOff) { service.disableWorkroom(device) }', 'ScreenReducingControl.workroomOff(deviceID: device.id)', '「워크룸에도 쓰기」 끄기 for one phone'],
  ['ControllerSection.swift', 'Button("\\(watching.disconnect.menuTitle) (\\(EndSessionHotKey.label))") { ControllerSectionActions.fromMenu(watching.disconnect, service: service) }', 'ScreenReducingControl.menuMacDisconnect', 'menu bar, 이전 직접 등록 관리: ends another Mac\'s session'],
  ['ControllerSection.swift', 'button(watching.disconnect)', 'ScreenReducingControl.statusMacDisconnect', 'status window, 이전 직접 등록 관리: ends another Mac\'s session (never raises, so a plain Button)'],
  ['ScreenSessionBarView.swift', 'if let identifier = action.reducingAccessibilityIdentifier { pill.setAccessibilityIdentifier(identifier) }', 'identifier', 'session bar: 원격 입력 멈추기 · 보기만 · 끊기 only'],
];

// Controls that raise privilege (or start a registration/approval): none may carry an identifier.
const RAISE: [string, string][] = [
  ['ScreenApp.swift', 'Button("원격 허용 켜기…")'],
  ['ScreenApp.swift', 'Button("원격 허용 켜기") {'],
  ['ScreenApp.swift', 'HardwareButton(title: "원격 허용 켜기")'],
  ['ScreenApp.swift', 'Button("이 네트워크 승인 (Touch ID)…")'],
  ['ScreenApp.swift', 'Button("이 네트워크 승인 (Touch ID)")'],
  ['ScreenApp.swift', 'Button("직접 등록으로 켜기 (Touch ID)…")'],
  ['ScreenApp.swift', 'Button("직접 등록으로 켜기 (Touch ID)")'],
  ['ScreenApp.swift', 'Button("iPhone·iPad 직접 등록 · QR…")'],
  ['ScreenApp.swift', 'Button("휴대폰·태블릿 연결 (QR)…")'],
  ['ScreenApp.swift', 'Button("이 Mac의 QR 열기…")'],
  ['ScreenApp.swift', 'Button("등록 해지")'],
  ['ScreenApp.swift', 'Button("등록 해지", role: .destructive)'],
  ['ScreenApp.swift', 'Button("입력 보류 · 계정 소유자 확인…")'],
  ['ScreenApp.swift', 'Button("모든 기능으로 등록 요청…")'],
  ['ScreenApp.swift', 'Button("커뮤니티 열기…")'],
  ['ScreenApp.swift', 'Button("내 커뮤니티 연결 확인")'],
  ['ScreenApp.swift', 'Button("위임 등록·관리 열기…")'],
  ['ScreenApp.swift', 'Button("자체 중계 켜기 (Touch ID)")'],
  ['ScreenApp.swift', 'Button("승인 (Touch ID)")'],
  ['ScreenApp.swift', 'HardwareButton(title: ScreenWorkroomText.turnOn)'],
  ['ScreenApp.swift', 'Toggle("로그인할 때 자동으로 열기"'],
  ['ControllerPairingWindow.swift', 'HardwareButton(title: "등록 창 열기 (120초)")'],
  ['ControllerPairingWindow.swift', 'HardwareButton(title: "승인 (Touch ID 또는 Apple Watch)"'],
  ['ControllerSection.swift', 'HardwareButton(title: choice.title'],
];

test('each lowering control carries its identifier, and nothing else in the Screen app has one', () => {
  const sites = identifierSites().map(([file, control, identifier]) => [file, control, identifier]);
  const expected = REDUCE.map(([file, control, identifier]) => [file, control, identifier]);
  const key = (row: string[]) => row.join(' | ');
  expect(sites.map(key).sort()).toEqual(expected.map(key).sort());
});

test('the menu bar and the status window each use their own identifiers for 끄기', () => {
  const app = source('ScreenApp.swift');
  const menu = app.slice(app.indexOf('struct ScreenMenu: View'), app.indexOf('struct NetworkText'));
  const status = app.slice(app.indexOf('struct StatusPanel: View'), app.indexOf('struct RegistrationPanel: View'));
  const row = app.slice(app.indexOf('struct WorkroomSwitchRow: View'));
  const count = (text: string, needle: string) => text.split(needle).length - 1;
  expect(count(menu, '.accessibilityIdentifier(ScreenReducingControl.menuOff)')).toBe(2);
  expect(count(menu, '.accessibilityIdentifier(ScreenReducingControl.menuDisconnect)')).toBe(1);
  expect(count(status, '.accessibilityIdentifier(ScreenReducingControl.statusOff)')).toBe(2);
  expect(count(status, '.accessibilityIdentifier(ScreenReducingControl.statusDisconnect)')).toBe(1);
  expect(count(row, '.accessibilityIdentifier(ScreenReducingControl.workroomOff(deviceID: device.id))')).toBe(1);
  const controller = source('ControllerSection.swift');
  const controllerMenu = controller.slice(controller.indexOf('struct ControllerMenuSection: View'), controller.indexOf('struct ControllerStatusSection: View'));
  const controllerStatus = controller.slice(controller.indexOf('struct ControllerStatusSection: View'));
  expect(count(controllerMenu, '.accessibilityIdentifier(ScreenReducingControl.menuMacDisconnect)')).toBe(1);
  expect(count(controllerStatus, '.accessibilityIdentifier(ScreenReducingControl.statusMacDisconnect)')).toBe(1);
  // The row's 끄기 keeps a spoken name beside the identifier; its 다시 켜기 stays a HardwareButton without one.
  expect(row).toContain('.accessibilityLabel("\\(device.displayName) \\(ScreenWorkroomText.switchTitle) \\(ScreenWorkroomText.turnOff)")');
  expect(row).toContain('Task { await service.enableWorkroom(device, click: click) }');
});

test('no raising control carries an identifier', () => {
  for (const [file, marker] of RAISE) {
    const lines = source(file).split('\n');
    const hits = lines.flatMap((line, index) => (line.includes(marker) ? [index] : []));
    expect(hits.length, `${file}: ${marker} is still in the source`).toBeGreaterThan(0);
    for (const index of hits) expect(chain(lines, index), `${file}: ${marker}`).not.toMatch(ANY_IDENTIFIER);
  }
  // HardwareButton (the physical-click gate) and the session bar's 다시 넘기기 stay without a stable handle.
  const pairing = source('ControllerPairingWindow.swift');
  expect(pairing.slice(pairing.indexOf('struct HardwareButton'))).not.toMatch(ANY_IDENTIFIER);
  const model = read('native/screen-control/Sources/ScreenHost/ScreenSessionBarModel.swift');
  expect(model).toContain('case .handBack, .files: nil');
  expect(model).toContain('public var needsPersonAtMac: Bool { self == .handBack }');
});

test('the row key is eight fingerprint characters and never names, addresses or tokens', () => {
  const ids = read('native/screen-control/Sources/ScreenHost/ScreenReducingControl.swift');
  expect(ids).toContain('public static let rowKeyLength = 8');
  expect(ids).toContain('let key = deviceID.prefix(rowKeyLength).lowercased()');
  const body = ids.slice(ids.indexOf('public static func workroomOff('));
  expect(body).not.toMatch(/displayName|\bname\b|alias|address|token|publicKey/);
  // The verdict CLI's `fp` is the same device ID, so `fp.slice(0, 8)` finds the row.
  expect(read('native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift')).toContain('rows.append((device.id, optOut.isEnabled(device.id)');
});

test('the identifier values run with the project gates, not only in a by-hand swift test', () => {
  // ScreenReducingControlTests is the only check on the values the device checklist presses by; test:screen-control (and
  // test:ios, the maintainer's ios-core) must run it, or a renamed value stays green until the device day.
  expect(read('scripts/check-screen-control.ts')).toContain('|ScreenReducingControlTests');
  const values = read('native/screen-control/Tests/ScreenHostTests/ScreenReducingControlTests.swift');
  const checklist = read('mobile/ios/DEVICE-CHECKLIST.md');
  for (const pressed of new Set(checklist.match(/agentstoz\.screen\.reduce\.[a-z.-]+[a-z]/g) ?? [])) {
    // The row identifier is `workroom-off.<fp8>`: its prefix is pinned with a sample key.
    if (pressed.startsWith('agentstoz.screen.reduce.workroom-off')) {
      expect(values).toContain('"agentstoz.screen.reduce.workroom-off.ab12cd34"');
      continue;
    }
    expect(values, `the checklist presses ${pressed}`).toContain(`"${pressed}"`);
  }
});
