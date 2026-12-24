import {afterEach, expect, test} from 'bun:test';
import {accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {assessTestFlightArchive, assessUnsignedArchive, IOS_BUNDLE_ID, parseSignedEntitlements,
  type ArchiveFacts, type TestFlightArchiveFacts} from '../mobile/ios/scripts/ios-release-readiness';

// 2026-11-08: the phone opened Macs nearby while Cloudflare connections were refused (`safety-not-ready`). A phone build
// without the `aps-environment` entitlement or without `AgentsToZScreenPushURL` cannot watch any Mac, so it can never
// clear that refusal. The archive verifier now refuses such an archive before it is exported or uploaded.

const root = resolve(import.meta.dir, '..');
const temporary: string[] = [];
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, {recursive: true, force: true}); });

const bundle = `${IOS_BUNDLE_ID}.testflight`;
const device = (): ArchiveFacts => ({applicationPath: 'Applications/AgentsToZMobile.app', archiveVersion: 2,
  archiveBundleId: bundle, archiveMarketingVersion: '2529.0.0', archiveBuildNumber: '2529', bundleId: bundle,
  marketingVersion: '2529.0.0', buildNumber: '2529', executable: 'AgentsToZMobile', packageType: 'APPL', platform: 'iphoneos',
  supportedPlatforms: ['iPhoneOS'], minimumOS: '17.0', sdkName: 'iphoneos26.5', hasIconName: true, hasCompiledAssets: true,
  hasPrivacyManifest: true, encryptionDeclaration: false, hasEmbeddedProvision: true, executablePresent: true,
  architectures: ['arm64'], binaryPlatform: 'IOS', signature: 'signed'});
const signed = (patch: Partial<TestFlightArchiveFacts> = {}): TestFlightArchiveFacts => ({...device(),
  entitlements: {'aps-environment': 'production', 'com.apple.security.application-groups': [`group.${bundle}`]},
  screenPushURL: 'https://push.example.test/screen', ...patch});

test('a signed TestFlight archive with the push entitlement and a push endpoint passes, and still claims no release', () => {
  const report = assessTestFlightArchive(signed());
  expect(report.failures).toEqual([]);
  expect(report.archiveValid).toBe(true);
  expect(report.pushEnvironment).toBe('production');
  expect(report.testFlightReady).toBe(false);
  expect(report.distributable).toBe(false);
  expect(report.releaseGates).toContain('APNS_DELIVERY_NOT_VERIFIED');
  // Xcode's archive keeps the development value until export re-signs it; both are a working push entitlement.
  const archived = assessTestFlightArchive(signed({entitlements: {'aps-environment': 'development', 'com.apple.security.application-groups': [`group.${bundle}`]}}));
  expect(archived.archiveValid).toBe(true);
  expect(assessTestFlightArchive(signed({bundleId: IOS_BUNDLE_ID, archiveBundleId: IOS_BUNDLE_ID,
    entitlements: {'aps-environment': 'production', 'com.apple.security.application-groups': [`group.${IOS_BUNDLE_ID}`]}})).archiveValid).toBe(true);
});

test('no aps-environment entitlement fails the TestFlight archive', () => {
  for (const entitlements of [{'com.apple.security.application-groups': [`group.${bundle}`]},
    {'aps-environment': '', 'com.apple.security.application-groups': [`group.${bundle}`]},
    {'aps-environment': 'sandbox', 'com.apple.security.application-groups': [`group.${bundle}`]}]) {
    const report = assessTestFlightArchive(signed({entitlements}));
    expect(report.archiveValid).toBe(false);
    expect(report.failures).toContain('PUSH_ENTITLEMENT_MISSING');
    expect(report.pushEnvironment).toBeNull();
  }
  const unreadable = assessTestFlightArchive(signed({entitlements: null}));
  expect(unreadable.failures).toEqual(['ENTITLEMENTS_UNREADABLE', 'PUSH_ENTITLEMENT_MISSING']);
});

test('a public runtime archive must seal its Workroom push capability and no legacy relay', () => {
  const runtime: Partial<TestFlightArchiveFacts> = {bundleId: IOS_BUNDLE_ID, archiveBundleId: IOS_BUNDLE_ID,
    entitlements: {'aps-environment': 'production', 'com.apple.security.application-groups': [`group.${IOS_BUNDLE_ID}`]},
    screenPushURL: '', runtimeCommunity: 'runtime', communityWorkroomPush: true};
  const report=assessTestFlightArchive(signed(runtime));
  expect(report.archiveValid).toBe(true);
  expect(report.pushMode).toBe('runtime-community');
  expect(report.releaseGates).toContain('APNS_DELIVERY_NOT_VERIFIED');
  for(const change of [{communityWorkroomPush:undefined},{communityWorkroomPush:'true'},{runtimeCommunity:undefined},
    {screenPushURL:'https://fixed.example.test/push'},{hasCommunitySealOrQA:true}]) {
    expect(assessTestFlightArchive(signed({...runtime,...change})).failures).toContain('RUNTIME_WORKROOM_PUSH_INVALID');
  }
  expect(assessTestFlightArchive(signed({...runtime,entitlements:null})).failures).toContain('PUSH_ENTITLEMENT_MISSING');
});

test('an empty, unresolved or unsafe AgentsToZScreenPushURL fails the TestFlight archive', () => {
  for (const screenPushURL of [undefined, null, '', '   ', 42]) {
    expect(assessTestFlightArchive(signed({screenPushURL})).failures).toEqual(['SCREEN_PUSH_URL_MISSING']);
  }
  // An undefined build setting, a plain-http relay, credentials or a query never count as a push endpoint.
  for (const screenPushURL of ['$(AGENTSTOZ_SCREEN_PUSH_URL)', 'http://push.example.test/screen',
    'https://user:secret@push.example.test/screen', 'https://push.example.test/screen?token=1', ' https://push.example.test/screen']) {
    expect(assessTestFlightArchive(signed({screenPushURL})).failures).toEqual(['SCREEN_PUSH_URL_INVALID']);
  }
});

test('the TestFlight gate needs a signed, provisioned device archive of a TestFlight bundle with its own App Group', () => {
  expect(assessTestFlightArchive(signed({signature: 'unsigned'})).failures).toEqual(['SIGNED_ARCHIVE_REQUIRED']);
  expect(assessTestFlightArchive(signed({signature: 'unknown'})).failures).toEqual(['SIGNED_ARCHIVE_REQUIRED']);
  expect(assessTestFlightArchive(signed({hasEmbeddedProvision: false})).failures).toEqual(['PROVISIONING_PROFILE_MISSING']);
  expect(assessTestFlightArchive(signed({bundleId: `${IOS_BUNDLE_ID}.dev`, archiveBundleId: `${IOS_BUNDLE_ID}.dev`})).failures)
    .toContain('BUNDLE_ID_MISMATCH');
  expect(assessTestFlightArchive(signed({entitlements: {'aps-environment': 'production', 'com.apple.security.application-groups': ['group.other']}})).failures)
    .toEqual(['APP_GROUP_ENTITLEMENT_MISMATCH']);
  expect(assessTestFlightArchive(signed({platform: 'iphonesimulator', supportedPlatforms: ['iPhoneSimulator']})).failures).toContain('DEVICE_ARCHIVE_REQUIRED');
});

test('the unsigned rehearsal keeps its own rules and failure order', () => {
  const rehearsal: ArchiveFacts = {...device(), archiveBundleId: IOS_BUNDLE_ID, bundleId: IOS_BUNDLE_ID, signature: 'unsigned', hasEmbeddedProvision: false};
  expect(assessUnsignedArchive(rehearsal).failures).toEqual([]);
  expect(assessUnsignedArchive({...rehearsal, archiveVersion: 1, bundleId: bundle, archiveBundleId: bundle}).failures)
    .toEqual(['ARCHIVE_FORMAT_UNEXPECTED', 'BUNDLE_ID_MISMATCH']);
  expect(assessUnsignedArchive({...rehearsal, bundleId: bundle, archiveBundleId: bundle, buildNumber: 'x'}).failures)
    .toEqual(['BUNDLE_ID_MISMATCH', 'BUILD_NUMBER_INVALID']);
});

test.skipIf(process.platform !== 'darwin')('signed entitlements are read from the one plist codesign prints', () => {
  const plist = '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>aps-environment</key><string>production</string>'
    + `<key>com.apple.security.application-groups</key><array><string>group.${bundle}</string></array></dict></plist>`;
  expect(parseSignedEntitlements(plist)).toEqual({'aps-environment': 'production', 'com.apple.security.application-groups': [`group.${bundle}`]});
  expect(parseSignedEntitlements('')).toBeNull();
  expect(parseSignedEntitlements(plist + plist)).toBeNull();
  expect(parseSignedEntitlements('<plist version="1.0"><array></array></plist>')).toBeNull();
});

test.skipIf(process.platform !== 'darwin')('verify-archive --testflight exits 1 for an archive without a signature, push entitlement or endpoint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ios-testflight-gate-'));
  temporary.push(dir);
  const archive = join(dir, 'fixture.xcarchive'), app = join(archive, 'Products/Applications/AgentsToZMobile.app');
  mkdirSync(app, {recursive: true});
  const plist = (dictionary: string) => '<?xml version="1.0"?><plist version="1.0"><dict>' + dictionary + '</dict></plist>';
  const strings = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join('');
  writeFileSync(join(archive, 'Info.plist'), plist('<key>ArchiveVersion</key><integer>2</integer><key>ApplicationProperties</key><dict>'
    + strings({ApplicationPath: 'Applications/AgentsToZMobile.app', CFBundleIdentifier: bundle, CFBundleShortVersionString: '2529.0.0', CFBundleVersion: '2529'}) + '</dict>'));
  writeFileSync(join(app, 'Info.plist'), plist(strings({CFBundleIdentifier: bundle, CFBundleShortVersionString: '2529.0.0', CFBundleVersion: '2529',
    CFBundleExecutable: 'AgentsToZMobile', CFBundlePackageType: 'APPL', DTPlatformName: 'iphoneos', DTSDKName: 'iphoneos26.5', MinimumOSVersion: '17.0',
    AgentsToZScreenPushURL: ''}) + '<key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>'));
  writeFileSync(join(app, 'AgentsToZMobile'), 'a harmless fixture, not an executable');
  const run = Bun.spawnSync(['bun', join(root, 'mobile/ios/scripts/verify-archive.ts'), '--testflight', archive], {stdout: 'pipe', stderr: 'pipe', timeout: 60_000});
  expect(run.exitCode).toBe(1);
  const report = JSON.parse(new TextDecoder().decode(run.stdout));
  expect(report.purpose).toBe('testflight-archive-push-gate');
  expect(report.archiveValid).toBe(false);
  for (const failure of ['SIGNED_ARCHIVE_REQUIRED', 'PUSH_ENTITLEMENT_MISSING', 'SCREEN_PUSH_URL_MISSING']) expect(report.failures).toContain(failure);
  // The verifier only reads: the fixture is unchanged.
  expect(readFileSync(join(app, 'AgentsToZMobile'), 'utf8')).toBe('a harmless fixture, not an executable');
  // The plain form is still the unsigned rehearsal.
  const rehearsal = Bun.spawnSync(['bun', join(root, 'mobile/ios/scripts/verify-archive.ts'), archive], {stdout: 'pipe', stderr: 'pipe', timeout: 60_000});
  expect(JSON.parse(new TextDecoder().decode(rehearsal.stdout)).purpose).toBe('unsigned-device-archive-rehearsal');
});

test('the TestFlight procedure runs the push gate before export', () => {
  const readme = readFileSync(join(root, 'mobile/ios/README.md'), 'utf8');
  expect(readme).toContain('bun mobile/ios/scripts/verify-archive.ts --testflight <서명된.xcarchive>');
  expect(readme).toContain('AGENTSTOZ_APP_ENTITLEMENTS=App/AgentsToZMobile.push.entitlements');
  expect(readme).toContain('AGENTSTOZ_SCREEN_PUSH_URL=');
});

// 2026-11-08 review: the gate above was a README step after a hand-made archive, so a TestFlight build without push
// still came out of `xcodebuild archive`. The archive now fails by itself, in an Xcode build phase of the app target.
const gate = join(root, 'mobile/ios/scripts/testflight-push-gate.sh');
const archiveEnv = (patch: Record<string, string> = {}) => ({PATH: '/usr/bin:/bin', SRCROOT: join(root, 'mobile/ios'),
  ACTION: 'install', CONFIGURATION: 'Release', PLATFORM_NAME: 'iphoneos', CODE_SIGNING_ALLOWED: 'YES',
  PRODUCT_BUNDLE_IDENTIFIER: bundle, CODE_SIGN_ENTITLEMENTS: 'App/AgentsToZMobile.push.entitlements',
  INFOPLIST_FILE: 'App/Info.plist', AGENTSTOZ_SCREEN_PUSH_URL: 'https://push.example.test/screen', ...patch});
const runGate = (patch: Record<string, string> = {}) => {
  const child = Bun.spawnSync(['/bin/sh', gate], {env: archiveEnv(patch), stdout: 'pipe', stderr: 'pipe', timeout: 10_000});
  return {code: child.exitCode, out: new TextDecoder().decode(child.stdout)};
};

test.skipIf(process.platform !== 'darwin')('the public Xcode archive phase checks its plist capability and keeps the signing gate', () => {
  const directory=mkdtempSync(join(tmpdir(),'runtime-testflight-gate-'));temporary.push(directory);
  const snapshot=join(directory,'Info.plist');
  const runtime=(marker:string,extra='')=>writeFileSync(snapshot,`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
    <key>AgentsToZCommunityTrustV1</key><string>runtime</string>
    <key>AgentsToZCommunityWorkroomPush</key>${marker}<key>AgentsToZScreenPushURL</key><string></string>${extra}</dict></plist>`);
  const patch={PRODUCT_BUNDLE_IDENTIFIER:IOS_BUNDLE_ID,INFOPLIST_FILE:snapshot,AGENTSTOZ_SCREEN_PUSH_URL:''};
  runtime('<true/>');
  expect(runGate(patch)).toEqual({code:0,out:''});
  expect(runGate({...patch,CODE_SIGN_ENTITLEMENTS:'App/AgentsToZMobile.entitlements'}).out).toContain('PUSH_ENTITLEMENT_MISSING');
  expect(runGate({...patch,PRODUCT_BUNDLE_IDENTIFIER:bundle}).out).toContain('RUNTIME_WORKROOM_PUSH_INVALID');
  runtime('<string>true</string>');
  expect(runGate(patch).out).toContain('RUNTIME_WORKROOM_PUSH_INVALID');
  runtime('<true/>','<key>AgentsToZCommunityQA</key><true/>');
  expect(runGate(patch).out).toContain('RUNTIME_WORKROOM_PUSH_INVALID');
});

test.skipIf(process.platform !== 'darwin')('a signed Release archive of a TestFlight bundle without push fails in Xcode', () => {
  expect(runGate()).toEqual({code: 0, out: ''});
  expect(runGate({PRODUCT_BUNDLE_IDENTIFIER: IOS_BUNDLE_ID}).code).toBe(0);
  // The archive runs the install action; `-showBuildSettings archive` reports it as archive. Both are gated.
  for (const ACTION of ['install', 'archive']) expect(runGate({ACTION, AGENTSTOZ_SCREEN_PUSH_URL: ''}).code).toBe(1);
  expect(runGate({CODE_SIGN_ENTITLEMENTS: join(root, 'mobile/ios/App/AgentsToZMobile.push.entitlements')}).code).toBe(0);
  // The default entitlements have no aps-environment; a missing or unreadable file is the same.
  for (const entitlements of ['App/AgentsToZMobile.entitlements', '', 'App/missing.entitlements']) {
    const run = runGate({CODE_SIGN_ENTITLEMENTS: entitlements});
    expect(run.code).toBe(1);
    expect(run.out).toContain('error: PUSH_ENTITLEMENT_MISSING');
    expect(run.out).not.toContain('SCREEN_PUSH_URL');
  }
  const none = runGate({AGENTSTOZ_SCREEN_PUSH_URL: ''});
  expect(none.code).toBe(1);
  expect(none.out).toContain('error: SCREEN_PUSH_URL_MISSING');
  // The same endpoint rules as verify-archive.ts (scripts/screenPushEndpoint.ts).
  for (const url of ['http://push.example.test/screen', 'https://user:secret@push.example.test/screen', 'https://push.example.test/screen?token=1',
    ' https://push.example.test/screen', 'https://push.example.test/screen\nhttps://x', 'https://' + 'a'.repeat(510)]) {
    const run = runGate({AGENTSTOZ_SCREEN_PUSH_URL: url});
    expect(run.code).toBe(1);
    expect(run.out).toContain('error: SCREEN_PUSH_URL_INVALID');
  }
  const both = runGate({CODE_SIGN_ENTITLEMENTS: 'App/AgentsToZMobile.entitlements', AGENTSTOZ_SCREEN_PUSH_URL: ''});
  expect(both.code).toBe(1);
  expect(both.out).toContain('PUSH_ENTITLEMENT_MISSING');
  expect(both.out).toContain('SCREEN_PUSH_URL_MISSING');
});

test.skipIf(process.platform !== 'darwin')('the push gate leaves every other build alone, including the unsigned rehearsal', () => {
  const unpushed = {CODE_SIGN_ENTITLEMENTS: 'App/AgentsToZMobile.entitlements', AGENTSTOZ_SCREEN_PUSH_URL: ''};
  const others: Record<string, string>[] = [{CODE_SIGNING_ALLOWED: 'NO'}, {ACTION: 'build'}, {ACTION: ''}, {ACTION: 'installhdrs'}, {CONFIGURATION: 'Debug'}, {PLATFORM_NAME: 'iphonesimulator'},
    {PRODUCT_BUNDLE_IDENTIFIER: `${IOS_BUNDLE_ID}.dev`}, {PRODUCT_BUNDLE_IDENTIFIER: `${IOS_BUNDLE_ID}.uitest`}];
  for (const patch of others) {
    expect(runGate({...unpushed, ...patch})).toEqual({code: 0, out: ''});
  }
  // archive-unsigned.ts is exactly such an archive.
  expect(readFileSync(join(root, 'mobile/ios/scripts/ios-release-readiness.ts'), 'utf8')).toContain("'CODE_SIGNING_ALLOWED=NO'");
});

test('the app target runs the push gate first, from an executable script', () => {
  const project = readFileSync(join(root, 'mobile/ios/AgentsToZMobile.xcodeproj/project.pbxproj'), 'utf8');
  const phase = project.split('\n').find(line => line.includes('name = "TestFlight push gate";')) ?? '';
  expect(phase).toContain('isa = PBXShellScriptBuildPhase;');
  expect(phase).toContain('shellScript = "\\"${SRCROOT}/scripts/testflight-push-gate.sh\\"\\n";');
  expect(phase).toContain('runOnlyForDeploymentPostprocessing = 0;');
  const id = phase.trim().split(' ')[0]!;
  const app = project.split('\n').find(line => line.includes('isa = PBXNativeTarget;') && line.includes('name = AgentsToZMobile;')) ?? '';
  expect(app).toContain(`buildPhases = (${id},`);
  expect(project.split('\n').filter(line => line.includes(id)).length).toBe(2);
  expect(() => accessSync(gate, constants.X_OK)).not.toThrow();
  // The README names the gate beside the settings it reads.
  const readme = readFileSync(join(root, 'mobile/ios/README.md'), 'utf8');
  expect(readme).toContain('testflight-push-gate.sh');
});

// Review 2026-11-09: the archive carries Info.plist's `AgentsToZScreenPushURL`, not the build setting. The checked-in plist
// resolves it from AGENTSTOZ_SCREEN_PUSH_URL, but a sealed community snapshot (`prepareIOSCommunityInfoPlist`, passed as
// AGENTSTOZ_APP_INFO_PLIST, the only way a signed build gets the community configuration) carries the value literally. Judged
// by the build setting alone, an empty sealed value passed and a sealed URL without the setting failed.
test.skipIf(process.platform !== 'darwin')('the push gate judges the push URL the archive will carry, from its Info.plist', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentstoz-push-gate-'));
  temporary.push(directory);
  const original = readFileSync(join(root, 'mobile/ios/App/Info.plist'), 'utf8');
  const placeholder = '<key>AgentsToZScreenPushURL</key>\n\t<string>$(AGENTSTOZ_SCREEN_PUSH_URL)</string>';
  expect(original).toContain(placeholder);
  const sealed = (name: string, entry: string) => {
    const path = join(directory, `${name}.plist`);
    writeFileSync(path, original.replace(placeholder, entry));
    return path;
  };
  const withURL = sealed('url', '<key>AgentsToZScreenPushURL</key>\n\t<string>https://push.example.test/screen</string>');
  const empty = sealed('empty', '<key>AgentsToZScreenPushURL</key>\n\t<string></string>');
  const absent = sealed('absent', '');
  const insecure = sealed('http', '<key>AgentsToZScreenPushURL</key>\n\t<string>http://push.example.test/screen</string>');
  const trailing = sealed('newline', '<key>AgentsToZScreenPushURL</key>\n\t<string>https://push.example.test/screen\n</string>');
  // A sealed URL is the archive's URL; the build setting is not read for it.
  expect(runGate({INFOPLIST_FILE: withURL, AGENTSTOZ_SCREEN_PUSH_URL: ''})).toEqual({code: 0, out: ''});
  // A sealed empty or missing value ships no relay, whatever the build setting says.
  for (const path of [empty, absent]) {
    const run = runGate({INFOPLIST_FILE: path});
    expect(run.code).toBe(1);
    expect(run.out).toContain('error: SCREEN_PUSH_URL_MISSING');
  }
  for (const path of [insecure, trailing]) {
    const run = runGate({INFOPLIST_FILE: path});
    expect(run.code).toBe(1);
    expect(run.out).toContain('error: SCREEN_PUSH_URL_INVALID');
  }
  // The checked-in plist keeps resolving the build setting; a plist the gate cannot read fails closed.
  expect(runGate({INFOPLIST_FILE: join(root, 'mobile/ios/App/Info.plist')}).code).toBe(0);
  for (const INFOPLIST_FILE of ['', 'App/missing.plist']) {
    const run = runGate({INFOPLIST_FILE});
    expect(run.code).toBe(1);
    expect(run.out).toContain('error: SCREEN_PUSH_URL_MISSING');
  }
  expect(readFileSync(join(root, 'mobile/ios/README.md'), 'utf8')).toContain('archive에 실릴 Info.plist(`INFOPLIST_FILE`)의 https `AgentsToZScreenPushURL`');
});
