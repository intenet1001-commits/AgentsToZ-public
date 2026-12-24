import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  SCREEN_WORKROOM_CLI_CAPABILITY_KEY,
  SCREEN_WORKROOM_CLI_CAPABILITY_VALUE,
  SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG,
  SCREEN_WORKROOM_CLI_MAX_DEVICES,
  SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE,
  SCREEN_WORKROOM_CLI_VERDICT_FLAG,
  SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS,
  SCREEN_WORKROOM_UNNAMED_DEVICE,
} from '../src/screenWorkroomDirectContracts';

// The Screen app's side of the Screen-registered Workroom (docs/claude/screen-workroom.md, design commit C2). The Swift
// behaviour is checked by ScreenWorkroomItemTests, ScreenWorkroomCLITests and ScreenWorkroomHostTests (bun run
// test:screen-control); these read the committed sources so the two command-line entries, the Info.plist capability and the
// owner's wording stay the strings the sidecar and the phone expect. They build, sign and run nothing.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const workroom = read('native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift');

test('the bundle declares the capability the sidecar reads, as the integer 1', () => {
  const build = read('scripts/build-screen-app.ts');
  expect(SCREEN_WORKROOM_CLI_CAPABILITY_VALUE).toBe('1');
  expect(build).toContain(`<key>${SCREEN_WORKROOM_CLI_CAPABILITY_KEY}</key><integer>${SCREEN_WORKROOM_CLI_CAPABILITY_VALUE}</integer>`);
  // Unconditional: every Screen built from this source speaks the entries, push relay or not.
  const line = build.split('\n').find((row) => row.includes(SCREEN_WORKROOM_CLI_CAPABILITY_KEY)) ?? '';
  expect(line.trim().startsWith('<key>')).toBe(true);
});

test('main.swift answers both contract flags with the read-only CLI, and nothing else runs for them', () => {
  expect(workroom).toContain(`case verdict = "${SCREEN_WORKROOM_CLI_VERDICT_FLAG}"`);
  expect(workroom).toContain(`case hostStatement = "${SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG}"`);
  const main = read('native/screen-control/Sources/AgentsToZScreen/main.swift');
  // The app-workspace statement (2026-12-17) shares the branch; an older Screen never gets it (Info.plist capability).
  const entry = main.indexOf('case ScreenWorkroomCommand.Entry.verdict.rawValue, ScreenWorkroomCommand.Entry.hostStatement.rawValue,\n     ScreenWorkroomCommand.Entry.workspaceStatement.rawValue:');
  expect(entry).toBeGreaterThan(-1);
  // Before the menu app's default branch, exactly one argument, and the process exits with the CLI's status.
  expect(entry).toBeLessThan(main.indexOf('default:\n    // Any other argument opens the menu app'));
  const branch = main.slice(entry, main.indexOf('case "--workroom-viewer-fingerprint":'));
  expect(branch).toContain('guard arguments.count == 1');
  expect(branch).toContain('exit(await ScreenWorkroomCommand.run(entry))');
  // The CLI's store only reads (no prompt, no write) and never makes an identity.
  expect(workroom).toContain('let store = ScreenStore(items: ScreenWorkroomReadOnlyItems())');
  expect(workroom).toContain('KeychainScreenStoreItems().read(account, interactionAllowed: false)');
  expect(workroom).toContain('func write(_ account: String, _ data: Data) throws { throw ScreenStoreError.corrupt }');
  expect(workroom).not.toMatch(/(?:store|Store\(\))\.identity\(\)/); // ScreenStore.identity() would make one
});

test('the Swift CLI uses the contract codes, limits and fallback name', () => {
  expect(workroom).toContain(`static let refusedStatus: Int32 = ${SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE}`);
  expect(workroom).toContain(`static let maxDevices = ${SCREEN_WORKROOM_CLI_MAX_DEVICES}`);
  expect(workroom).toContain(`static let unnamedDevice = "${SCREEN_WORKROOM_UNNAMED_DEVICE}"`);
  // `enum Refusal: String, … { case noIdentity = "no-identity", clock, … }`: a bare case is its own raw value.
  const start = workroom.indexOf('enum Refusal: String');
  const body = workroom.slice(workroom.indexOf('{', start) + 1, workroom.indexOf('}', start)).replace(/^\s*case\s+/, '');
  const codes = body.split(',').map((item) => {
    const [name, raw] = item.split('=').map((part) => part.trim());
    return raw ? JSON.parse(raw) as string : name;
  });
  expect(codes.length).toBe(SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS.length);
  expect(new Set(codes)).toEqual(new Set(SCREEN_WORKROOM_HOST_STATEMENT_REFUSALS));
});

test("the owner's wording (decision 2) for the approval window and the switch", () => {
  expect(workroom).toContain('public static let approvalLine = "이 기기는 Face ID로 이 Mac의 워크룸(AI 작업)도 열 수 있습니다. Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 끌 수 있습니다"');
  expect(workroom).toContain('public static let switchTitle = "워크룸에도 쓰기"');
  expect(workroom).toContain('static let offFailure = "‘워크룸에도 쓰기’를 끄지 못해 화면 제어를 껐습니다');
  const app = read('native/screen-control/Sources/AgentsToZScreen/ScreenApp.swift');
  // Every phone approval shows the line (new registrations start on).
  const confirming = app.slice(app.indexOf('case .confirming(let name, let model, let sas):'), app.indexOf('case .finished(let message):'));
  expect(confirming).toContain('Label(ScreenWorkroomText.approvalLine');
  // 끄기 is a plain button that asks nothing; 다시 켜기 is a HardwareButton handing the click's judgement to the service.
  const row = app.slice(app.indexOf('struct WorkroomSwitchRow: View {'));
  expect(row).toContain('HardwareButton(title: ScreenWorkroomText.turnOn) { click in');
  expect(row).toContain('Task { await service.enableWorkroom(device, click: click) }');
  expect(row).toContain('Button(ScreenWorkroomText.turnOff) { service.disableWorkroom(device) }');
  expect(app).toContain('WorkroomSwitchRow(service: service, device: device)');
  // Turning back on is called from that one hardware-click button only, and no source claims a click.
  const appSources = ['ScreenApp.swift', 'ControllerSection.swift', 'ControllerPairingWindow.swift', 'main.swift']
    .map((name) => read(`native/screen-control/Sources/AgentsToZScreen/${name}`)).join('\n');
  expect(appSources.split('enableWorkroom(').length - 1).toBe(1);
  expect(appSources).not.toContain('setWorkroom(');
});

test('re-enabling asks for biometrics or a Watch only, after the click gate', () => {
  const service = read('native/screen-control/Sources/ScreenHost/ScreenService.swift');
  const set = service.slice(service.indexOf('public func enableWorkroom('), service.indexOf('func setWorkroom(_ device: RegisteredDevice, enabled: Bool'));
  expect(set.indexOf('ScreenWorkroomSwitchGate.refusal(enabling: true, click: click)')).toBeGreaterThan(-1);
  expect(set.indexOf('ScreenWorkroomSwitchGate.refusal')).toBeLessThan(set.indexOf('authenticate('));
  expect(set).toContain('policy: ScreenAuthentication.raising');
  expect(set).not.toContain('deviceOwnerAuthentication)');
});

test('the Workroom session notes share the Workroom mailbox in their documented layout (contract (f))', () => {
  expect(workroom).toContain('exactObject(data, keys: ["version", "kind", "deviceFp", "openedAt", "at"], maxBytes: maxBytes)');
  expect(workroom).toContain('case opened = "workroom-opened", closed = "workroom-closed"');
  const doc = read('docs/claude/screen-workroom.md');
  expect(doc).toContain('{"version":1,"kind":"workroom-opened","deviceFp":"<64 hex>","openedAt":<Unix ms>,"at":<Unix ms>}');
  // The C2 layout without openedAt is gone: a refreshed note must not move when remote stop thinks the session began.
  expect(doc).not.toContain('{"version":1,"kind":"workroom-opened","deviceFp":"<64 hex>","at":<Unix ms>}');
  expect(doc).toContain('workroom-push/push-outbox');
  // One pass reads both kinds, so neither reader drops the other's files.
  const push = read('native/screen-control/Sources/ScreenHost/ScreenPush.swift');
  expect(push).toContain('WeeklyUsageOutbox.takeWorkroom(activityLimit: workroomBudget.remaining(at: now))');
  expect(push).not.toContain('WeeklyUsageOutbox.take(from: WeeklyUsageOutbox.workroomURL');
});

test('the new Swift checks run in test:screen-control', () => {
  const check = read('scripts/check-screen-control.ts');
  for (const name of ['ScreenWorkroomItemTests', 'ScreenWorkroomCLITests', 'ScreenWorkroomHostTests']) expect(check).toContain(`|${name}`);
});

// The switch is in 「고급 › iPhone·iPad 직접 등록 · QR」 (the phone rows), not a 「컨트롤러」 section: 「화면 제어 › 컨트롤러」 was a
// paraphrase in the design brief, not the owner's words, and sent people to a place that lists Mac controllers (2026-12-07).
// Review B1 (2026-12-07): the path starts at the window. Nothing in Screen is labelled 「화면 제어」, and the menu bar's own
// 「고급 › iPhone·iPad 직접 등록 · QR…」 opens the QR window (「Mac 화면 기기 등록」), which has no switch. The switch is in the
// 「Mac 연결」 window (menu 「Mac 연결 열기…」), so the words name that window and every sentence uses the one same path.
const SWITCH_PLACE = 'Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」';
test('every sentence that names the 「워크룸에도 쓰기」 switch names where it is', () => {
  const screenApp = read('native/screen-control/Sources/AgentsToZScreen/ScreenApp.swift');
  // The words and the real place stay tied: the window title, its 고급 group, the phone-rows group, and the switch inside it.
  expect(screenApp).toContain('show(id: "status", title: "Mac 연결") { StatusPanel(service: ScreenShared.service) }');
  expect(screenApp).toContain('Button("Mac 연결 열기…") { PanelWindows.showStatus() }');
  const statusPanel = screenApp.slice(screenApp.indexOf('DisclosureGroup("고급") {'));
  expect(statusPanel).toContain('DisclosureGroup("고급") {');
  const phoneRows = statusPanel.slice(statusPanel.indexOf('DisclosureGroup("iPhone·iPad 직접 등록 · QR") {'));
  expect(phoneRows.indexOf('DisclosureGroup("iPhone·iPad 직접 등록 · QR") {')).toBe(0);
  expect(phoneRows.indexOf('WorkroomSwitchRow(service: service, device: device)')).toBeGreaterThan(0);
  expect(phoneRows.indexOf('WorkroomSwitchRow(service: service, device: device)')).toBeLessThan(phoneRows.indexOf('DisclosureGroup("이 Mac의 입력 보류 해제 위임")'));
  // The menu bar's QR button opens the registration window, not the switch: the words never start there.
  expect(screenApp).toContain('Button("iPhone·iPad 직접 등록 · QR…") { PanelWindows.showRegistration() }');
  for (const file of ['native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift', 'src/remoteControlScreenText.ts', 'src/ScreenWorkroomDevicesSection.tsx', 'docs/claude/screen-workroom.md']) {
    const text = read(file);
    expect(text).not.toContain('› 컨트롤러에서');
    expect(text).not.toContain('화면 제어 › 고급');
    expect(text).not.toContain('Screen의 고급 ›');
    expect(text).toContain(SWITCH_PLACE);
  }
  expect(read('native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift')).toContain(`"이 기기는 Face ID로 이 Mac의 워크룸(AI 작업)도 열 수 있습니다. ${SWITCH_PLACE}에서 끌 수 있습니다"`);
  expect(read('src/remoteControlScreenText.ts')).toContain(`'not-enabled': '${SWITCH_PLACE}에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다'`);
  expect(read('src/ScreenWorkroomDevicesSection.tsx')).toContain(`${SWITCH_PLACE}에서 ‘워크룸에도 쓰기’를 켠 기기가 없어 기다리지 않습니다.`);
});
