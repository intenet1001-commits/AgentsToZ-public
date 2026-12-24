/**
 * Native app words a first-time user meets (device lane 2026-12-21, M-A11Y-04 / M-A11Y-05 / M-SET-PCODE-SIM): guidance names
 * controls this app really has, an iPad is not called an iPhone or 휴대폰, the passcode copy has no raw cut-off date, and the
 * 「기기 암호도 허용」 switch has a visible way in.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const app = (name: string) => read(`mobile/ios/App/${name}`);
const code = (source: string) => source.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
/** Swift string literal contents of user-facing code (comments and log lines dropped). */
function literals(source: string): string[] {
  const found: string[] = [];
  for (const line of source.split('\n')) {
    const code = line.trimStart();
    if (code.startsWith('//') || /\b(Logger|log|logger)\.\w+\(|print\(/.test(code)) continue;
    const parts = line.split('"');
    for (let i = 1; i < parts.length; i += 2) found.push(parts[i]!);
  }
  return found;
}

describe('guidance names controls this app has', () => {
  test('the no-community guide points to 「Mac 화면」 › 「QR 스캔」, not the portal\'s labels', () => {
    const enrollment = app('ScreenUnifiedEnrollment.swift');
    const unavailable = code(enrollment).slice(code(enrollment).indexOf('struct ScreenCommunityUnavailableSection'), code(enrollment).indexOf('struct ScreenUnifiedEnrollmentView'));
    expect(unavailable).not.toContain('작업 기기 연결 · QR 스캔');
    expect(unavailable).not.toContain('‘워크룸’에서 연결한 Mac');
    expect(unavailable).toContain('static let workroomWithoutCommunity = "커뮤니티 없이도 워크룸은 쓸 수 있습니다. 이 창을 닫고 「Mac 화면」의 「QR 스캔」으로 Mac의 연결 QR을 찍으세요.');
    // Those controls exist: the home's 「Mac 화면」 section header and its 「QR 스캔」 row, which takes any AgentsToZ QR.
    const macs = app('ScreenMacsSection.swift');
    expect(macs).toContain('if showsHeader { Text("Mac 화면") }');
    expect(macs).toContain('Button("QR 스캔", systemImage: "qrcode.viewfinder") {');
    expect(macs).toContain('if otherQR != nil, !text.hasPrefix(RegistrationInvite.prefix) { return true }');
  });

  test('a scanner without a camera offers what it names: 「주소 직접 입력」 only where there is an address field', () => {
    const scanner = app('QRScannerSheet.swift');
    expect(scanner).not.toContain('연결 주소를 직접 입력해 주세요');
    expect(scanner).toContain('var manualEntry: (() -> Void)? = nil');
    expect(scanner).toContain('if let manualEntry {\n                            Button(Self.manualEntryAction) { manualEntry() }');
    expect(scanner).toContain('UIApplication.openSettingsURLString');
    // An identifier on the container would replace the buttons' own (simulator lane: 「scannerManualEntry」 not found).
    expect(scanner).not.toContain('.accessibilityIdentifier("scannerCameraUnavailable")');
    expect(scanner).toContain('.buttonStyle(.borderedProminent).controlSize(.large).accessibilityIdentifier("scannerManualEntry")');
    expect(scanner).toContain('static func cameraUnavailableText(manualEntry: Bool) -> String {');
    const text = scanner.slice(scanner.indexOf('static func cameraUnavailableText'));
    expect(text).toContain('? "「설정 열기」에서 AgentsToZ의 카메라를 켜거나, 「\\(manualEntryAction)」으로');
    expect(text).toContain(': "「설정 열기」에서 AgentsToZ의 카메라를 켠 뒤 다시 찍어 주세요."');
    // Home has the address field; it opens it without the saved workspace covering it (`scanDelivered`).
    expect(app('RemoteHomeView.swift')).toContain('manualEntry: { scanDelivered = true; scanFromWorkroom = false; showScanner = false; showConnectionOptions = true }');
    // The other scanners have no address field and pass none.
    for (const name of ['ScreenMacsSection.swift', 'PublicCommunityEnrollment.swift']) expect(app(name)).not.toContain('manualEntry:');
  });

  test('a build without the Workroom push relay says so in plain words', () => {
    const macs = app('ScreenMacsSection.swift');
    expect(macs).toContain('Text(Self.workroomAlertsUnsupported)\n                .accessibilityIdentifier("workroomAlertUnsupported")');
    const unsupported = macs.match(/static let workroomAlertsUnsupported = "([^"]+)"/)?.[1] ?? '';
    expect(unsupported).toStartWith('이 버전의 앱은 워크룸 알림을 받을 수 없습니다.');
    for (const word of ['iPhone', '휴대폰', '중계', '배포본', '이 Mac']) expect(unsupported).not.toContain(word);
  });
});

describe('device-neutral words (an iPad mini showed 「아직 이 휴대폰에서…」「휴대폰 인증」)', () => {
  const sources = [
    ...readdirSync(new URL('../mobile/ios/App', import.meta.url)).filter(name => name.endsWith('.swift')).map(name => `mobile/ios/App/${name}`),
    ...readdirSync(new URL('../mobile/ios/AgentsToZCore/Sources/AgentsToZCore', import.meta.url)).filter(name => name.endsWith('.swift'))
      .map(name => `mobile/ios/AgentsToZCore/Sources/AgentsToZCore/${name}`),
  ];
  test('no user-facing 「이 iPhone」「이 휴대폰」 or iPhone-only settings paths', () => {
    expect(sources.length).toBeGreaterThan(40);
    const offending: string[] = [];
    for (const path of sources) {
      for (const text of literals(read(path))) {
        if (/이 (iPhone|휴대폰)|(다른|관리|결재) 휴대폰|iPhone (설정|잠금|앱)|휴대폰 인증/.test(text)) offending.push(`${path}: ${text}`);
      }
    }
    expect(offending).toEqual([]);
  });
  test('the home strings the lane saw', () => {
    expect(app('ScreenMacsSection.swift')).toContain('static let noMacYet = "아직 이 기기에서 열 수 있는 Mac이 없습니다.');
    expect(app('PhoneUnlockSettings.swift')).toContain('static let title = "기기 인증"');
    expect(app('PhoneUnlockSettings.swift')).toContain('Text(Self.title)');
  });
});

describe('「기기 암호도 허용」: plain re-registration words and a visible way in', () => {
  const settings = app('PhoneUnlockSettings.swift');
  test('no raw cut-off date; the per-Mac line still names the Mac to register again', () => {
    for (const text of literals(settings)) expect(text).not.toMatch(/20\d\d-\d\d-\d\d/);
    expect(settings).toContain('static let reregistrationHint = "예전에 등록했거나 「생체 인증만」으로 등록한 Mac은 기기 암호를 쓰려면 Mac의 새 QR로 다시 등록해야 합니다. 어느 Mac인지는 위 목록에 「다시 등록해야 암호 사용」으로 나옵니다."');
    expect(settings).toContain('guard passcodeCapable else { return "생체 인증만 · 다시 등록해야 암호 사용" }');
    expect(settings).toContain('LabeledContent(mac.name, value: Self.macLine(passcodeCapable: mac.passcodeCapable, on: allowsPasscode))');
  });
  test('the home toolbar\'s 「기기 인증」 scrolls to the switch; nothing else moved', () => {
    const home = app('RemoteHomeView.swift');
    expect(home).toContain('Button(PhoneUnlockSection.title, systemImage: "lock.shield") { phoneUnlockScrollRequest &+= 1 }\n                    .accessibilityIdentifier("openPhoneUnlockSettings")');
    expect(home).toContain('withAnimation { scroll.scrollTo(PhoneUnlockSection.sectionID, anchor: .center) }');
    expect(settings).toContain('.accessibilityIdentifier("allowDevicePasscode")\n                // The home toolbar');
    expect(settings).toContain('.id(Self.sectionID)');
    // Same place in the list as before.
    expect(home).toContain('PhoneUnlockSection()\n                appInfoSection');
    const list = home.slice(home.indexOf('            List {'), home.indexOf('PhoneUnlockSection()'));
    expect(list.indexOf('welcomeSection')).toBeLessThan(list.indexOf('ScreenMacsSection('));
  });
});
