import {afterAll, describe, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {CONTROL_AGENT_LABEL, CONTROL_AGENT_PLIST, CONTROL_BUNDLE_ID, CONTROL_EXECUTABLE, CONTROL_HELPER_REQUIREMENT, CONTROL_MACH_SERVICE,
  CONTROL_PRODUCT, CONTROL_TEAM_ID, controlEntitlements, controlInfoPlist, controlLaunchAgentPlist} from '../scripts/computerUseControlBundle';
import {controlBuildSummary, controlCodesignArguments, controlNotaryPaths, notarizeControlApp, parseControlBuildArgs, readControlSignature,controlSwiftBuildArguments,controlBuildInfoPlist}
  from '../scripts/build-computer-use-control-app';
import type {CheckProcessResult, CheckRunner} from '../src/macOSNotaryPreflight';
import {COMMUNITY_SHARED_KEYCHAIN_GROUP} from '../scripts/communityBuildConfig';
import {assertComputerUseSigningProfile, assertIndependentHelperSigningProfile} from '../scripts/computerUseSigningProfile';
import {assertControlBundleEntitlements, parseControlBundleBuildOptions, RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL, stageComputerUseControlBundle} from '../stageComputerUseControlBundle';
import {stageViewerControlBundle} from '../stageViewerControlBundle';
import {stageScreenControlBundle} from '../stageScreenControlBundle';

// AgentsToZ Control's bundle files agree with the Swift constants and the main app's bridge contract (CONTRACT.md),
// and the packaging script cannot install, register, start or sign implicitly.
const native = (path: string) => readFileSync(join(import.meta.dir, '..', 'native', 'computer-use', path), 'utf8');

describe('AgentsToZ Control bundle', () => {
  test('the bundle, Mach service and LaunchAgent names match the Swift contract', () => {
    const protocol = native('Sources/ComputerUseControlCore/ControlProtocol.swift');
    expect(protocol).toContain(`machService = "${CONTROL_MACH_SERVICE}"`);
    expect(protocol).toContain(`agentLabel = "${CONTROL_AGENT_LABEL}"`);
    expect(protocol).toContain(`agentPlistName = "${CONTROL_AGENT_PLIST}"`);
    const approval = native('Sources/ComputerUseApproval/Approval.swift');
    expect(approval).toContain(`helperIdentifier = "${CONTROL_BUNDLE_ID}"`);
    expect(approval).toContain(`team = "${CONTROL_TEAM_ID}"`);
    expect(native('Package.swift')).toContain(`.executable(name: "${CONTROL_PRODUCT}", targets: ["AgentsToZControl"])`);
  });

  test('Info.plist: a menu bar app with its own identity', () => {
    const info = controlInfoPlist('0.1');
    expect(info).toContain(`<key>CFBundleIdentifier</key><string>${CONTROL_BUNDLE_ID}</string>`);
    expect(info).toContain(`<key>CFBundleExecutable</key><string>${CONTROL_EXECUTABLE}</string>`);
    expect(info).toContain('<key>LSUIElement</key><true/>');
    expect(() => controlInfoPlist('1.0; rm -rf')).toThrow();
  });

  test('the LaunchAgent starts the app on demand for the one Mach service, never at load', () => {
    const agent = controlLaunchAgentPlist();
    expect(agent).toContain(`<key>Label</key><string>${CONTROL_AGENT_LABEL}</string>`);
    expect(agent).toContain(`<key>BundleProgram</key><string>Contents/MacOS/${CONTROL_EXECUTABLE}</string>`);
    expect(agent).toContain(`<key>MachServices</key><dict><key>${CONTROL_MACH_SERVICE}</key><true/></dict>`);
    expect(agent).toContain(`<key>AssociatedBundleIdentifiers</key><array><string>${CONTROL_BUNDLE_ID}</string></array>`);
    expect(agent).toContain('<key>RunAtLoad</key><false/>');
    expect(agent).not.toContain('ProgramArguments');
    expect(agent).not.toContain('EnvironmentVariables');
  });

  test('entitlements give the approval key its own keychain group, nothing more', () => {
    const entitlements = controlEntitlements();
    expect(entitlements).toContain(`<key>keychain-access-groups</key><array><string>${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}</string></array>`);
    expect(entitlements).not.toContain('get-task-allow');
    expect(entitlements).not.toContain('disable-library-validation');
    expect(entitlements).not.toContain('allow-dyld-environment-variables');
  });

  test('every Control keychain item is built in one place that names its access group', () => {
    // A query without a group matches any entitled group, so once a runtime build is entitled to the shared community
    // group an unnamed query could read an item another component planted there (CommunityTrustAnchorChecks).
    const sources = (dir: string): string[] => readdirSync(join(import.meta.dir, '..', 'native', 'computer-use', dir), {withFileTypes: true})
      .flatMap(entry => entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.swift') ? [join(dir, entry.name)] : []);
    const files = sources('Sources');
    expect(files).toContain('Sources/ComputerUseApproval/ControlKeychainQuery.swift');
    for (const file of files) {
      if (file === 'Sources/ComputerUseApproval/ControlKeychainQuery.swift') continue;
      expect([file, native(file).match(/kSecClass|kSecUseDataProtectionKeychain/g)]).toEqual([file, null]);
    }
    const query = native('Sources/ComputerUseApproval/ControlKeychainQuery.swift');
    expect(query).toContain(`ownGroup = "${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}"`);
    expect(query).toContain(`sharedGroup = "${CONTROL_TEAM_ID}.com.intenet.agentstozbycs.community"`);
    // The single group a sealed Control is entitled to today is the one every item now names explicitly.
    expect(controlEntitlements()).toContain(`<array><string>${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}</string></array>`);
    // The shared anchor record is never deleted: no delete names it, and the deletes include the key, its pause, Control's pin and
    // (Phase 1 C2, only after 「내 커뮤니티 연결 해제」 committed its tombstone) Control's own binding item.
    const deletes = files.flatMap(file => native(file).split('\n').filter(line => /SecItemDelete\(|\.delete\(/.test(line)).map(line => [file, line.trim()] as const));
    for (const [, line] of deletes) expect(line).not.toMatch(/anchorRecord|community-anchor\.v1|anchorProposals/);
    const service = 'Sources/AgentsToZControl/CommunityControlService.swift';
    expect(deletes.map(([file]) => file).filter(file => file !== service).sort()).toEqual(['Sources/ComputerUseApproval/Approval.swift',
      'Sources/ComputerUseApproval/Approval.swift',
      'Sources/ComputerUseApproval/CommunityControlAnchorKeychain.swift', 'Sources/ComputerUseApproval/ControlKeychainQuery.swift']);
    expect(native('Sources/ComputerUseApproval/Approval.swift')).toContain('var query = ControlKeychainQuery.standingPause\n        query[kSecAttrGeneric as String] = expected\n        guard items.delete(query)');
    expect(deletes.find(([file]) => file.endsWith('CommunityControlAnchorKeychain.swift'))![1]).toContain('ControlKeychainQuery.anchorPin)');
    // The binding delete is reached only from the reset's steps, which the anchor core runs after the tombstone commits.
    expect(deletes.filter(([file]) => file === service).map(([, line]) => line)).toEqual([
      'let status = SystemControlKeychainItems().delete(ControlKeychainQuery.binding)',
      'deleteBinding: { bindingGone = CommunityControlKeychain.delete() },']);
  });

  test('the anchor gate is the first statement of every community request, and no QA build reaches the resolver', () => {
    // Phase 1 B3: nothing in `run` or `receiveContext` runs before the gate; a sealed or unmarked build passes it unchanged.
    const service = native('Sources/AgentsToZControl/CommunityControlService.swift');
    const firstStatement = (signature: string) => {
      const start = service.indexOf(signature);
      expect(start).toBeGreaterThan(-1);
      return service.slice(start + signature.length).split('\n').find(line => line.trim() !== '')!.trim();
    };
    expect(firstStatement('private func run(_ request: CommunityControlRequest, owner: ControlOwner) throws -> Data {'))
      .toBe('let admission = try CommunityAnchorGate.decide(op: request.operation, trust: Self.anchorTrust)');
    expect(firstStatement('func receiveContext(owner: ControlOwner) throws -> CommunityReceiveContext {'))
      .toBe('let admission = try CommunityAnchorGate.decide(op: CommunityAnchorGate.receiveContext, trust: Self.anchorTrust)');
    // One resolution per request: `handle` holds the cache for the whole request and releases it however it ends.
    const handle = service.slice(service.indexOf('func handle(_ request: CommunityControlRequest, owner: ControlOwner) -> Data {'));
    expect(handle.indexOf('CommunityControlTrust.shared.beginRequest()')).toBeLessThan(handle.indexOf('try run(request, owner: owner)'));
    expect(handle).toContain('defer { CommunityControlTrust.shared.endRequest()');
    // The QA blocks keep their fixed authority and never reach the anchor resolver (Control, Screen, the gate's trust).
    const qaBlock = (text: string, flag: string) => {
      const start = text.indexOf(`#if ${flag}`), middle = text.indexOf('#else', start);
      expect(start).toBeGreaterThan(-1);
      expect(middle).toBeGreaterThan(start);
      return text.slice(start, middle);
    };
    const screenTransport = readFileSync(join(import.meta.dir, '..', 'native', 'screen-control', 'Sources', 'ScreenControlCore', 'ScreenCommunityTransport.swift'), 'utf8');
    for (const block of [qaBlock(native('Sources/ComputerUseApproval/CommunityControlAuthorization.swift'), 'CONTROL_COMMUNITY_QA'),
      qaBlock(service.slice(service.indexOf('private static var anchorTrust')), 'CONTROL_COMMUNITY_QA'),
      qaBlock(screenTransport, 'SCREEN_COMMUNITY_QA')]) {
      expect(block).not.toMatch(/CommunityControlTrust|ScreenCommunityTrust|TrustAnchor|AnchorKeychain|runtimeTrustKey/);
    }
    expect(qaBlock(service.slice(service.indexOf('private static var anchorTrust')), 'CONTROL_COMMUNITY_QA').trim()).toBe('#if CONTROL_COMMUNITY_QA\n        .none');
    // The resolver and Keychain reader are wholly Mac-only. The shared public anchor wire format
    // is checked separately in community-trust-anchor.test.ts.
    for (const file of ['ScreenCommunityTrust.swift', 'ScreenCommunityAnchorKeychain.swift']) {
      const text = readFileSync(join(import.meta.dir, '..', 'native', 'screen-control', 'Sources', 'ScreenControlCore', file), 'utf8').trim();
      expect([file, text.startsWith('#if os(macOS)\n'), text.endsWith('#endif'), text.match(/^#if /gm)?.length, text.match(/^#endif/gm)?.length])
        .toEqual([file, true, true, 1, 1]);
    }
  });

  test('the anchor prompts map only as stated, and nothing about a proposal opens or raises a window', () => {
    // Phase 1 C2: Touch ID or a paired Watch to connect (never the password), the device owner to leave; a fresh LAContext each.
    const service = native('Sources/AgentsToZControl/CommunityControlService.swift');
    const prompt = service.slice(service.indexOf('enum CommunityAnchorPrompt {'), service.indexOf('/// What the person sees in Control'));
    expect(prompt.match(/case \.\w+: \.deviceOwner\w*/g)).toEqual(['case .biometricsOrWatch: .deviceOwnerAuthenticationWithBiometricsOrWatch',
      'case .deviceOwner: .deviceOwnerAuthentication']);
    expect(prompt).toContain('let context = LAContext()');
    expect(prompt).toContain('context.evaluatePolicy(laPolicy(policy), localizedReason: reason)');
    expect(service.match(/LAContext\(\)/g)).toEqual(['LAContext()']);
    expect(service.match(/CommunityAnchorPrompt\.authenticate\(ticket\.reason, ticket\.policy\)/g)?.length).toBe(2);
    // The propose case answers and publishes; it never activates the app or orders a window front.
    const propose = service.slice(service.indexOf('case "community-anchor-propose":'), service.indexOf('case "community-receive-status":'));
    expect(propose).toContain('anchorBook.propose(proposalId: proposalId, anchor: request.body["anchor"], now: nowMs())');
    const publish = service.slice(service.indexOf('func publishAnchor() {'), service.indexOf('var anchorProposalPending'));
    for (const text of [propose, publish, service.slice(service.indexOf('case "community-anchor-status":'), service.indexOf('case "community-anchor-propose":'))]) {
      expect(text).not.toMatch(/NSApp\.activate|makeKeyAndOrderFront|orderFront|show\(|openApplication/);
    }
    // The app only counts it (menu, menu bar, update restart) and shows it in the window the person opened.
    const app = native('Sources/AgentsToZControl/ControlApp.swift');
    expect(app.match(/anchorProposalPending: CommunityControlService\.runtimeAnchorProposalPending/g)?.length).toBe(3);
    expect(app).toContain('&& !CommunityControlService.runtimeAnchorProposalPending ? "settings" : "review")');
    expect(app.match(/anchorProposalPending/gi)?.length).toBe(7);
    // The QA build has no anchor mode either.
    const mode = service.slice(service.indexOf('private static var anchorMode'));
    expect(mode.slice(mode.indexOf('#if CONTROL_COMMUNITY_QA'), mode.indexOf('#else')).trim()).toBe('#if CONTROL_COMMUNITY_QA\n        .none');
    // A sealed build never touches the SecTask entitlement read: the book gets a wrapper, not the eager value.
    expect(service).toContain('entitled: { CommunityControlTrust.entitled() }');
  });

  test('a sealed or unmarked Control never creates the community service from its tick, menu count, update check, reopen or review window', () => {
    // Owner review 2026-11-10: the service's init reads the binding item (WhenUnlocked). Created by the launch tick on a
    // locked Mac, it would mark the store unavailable until Control restarts. Only a runtime-marked build may ask.
    const app = native('Sources/AgentsToZControl/ControlApp.swift');
    const service = native('Sources/AgentsToZControl/CommunityControlService.swift');
    expect(app).not.toContain('CommunityControlService.shared.anchorProposalPending');
    expect(service).toContain('static let anchorsInThisBuild: Bool = anchorMode == .runtime');
    expect(service).toContain('static var runtimeAnchorProposalPending: Bool { anchorsInThisBuild && shared.anchorProposalPending }');
    const tick = app.slice(app.indexOf('    func tick() {'), app.indexOf('    func menuNeedsUpdate('));
    expect(tick).not.toContain('CommunityControlService.shared');
    const activity = app.slice(app.indexOf('    private var activity: ControlBundleUpdate.Activity {'), app.indexOf('    private func startAgainForScreenRecording()'));
    expect(activity).not.toContain('CommunityControlService.shared');
    const reopen = app.slice(app.indexOf('    func applicationShouldHandleReopen('), app.indexOf('    func applicationShouldTerminateAfterLastWindowClosed('));
    expect(reopen).not.toContain('CommunityControlService.shared');
    // The review window: no stored reference (a struct's stored `let` runs at init), and the row only in a runtime build,
    // so a sealed window has no extra TimelineView child and no extra spacing.
    const review = app.slice(app.indexOf('struct ReviewPanel: View {'), app.indexOf('struct AnchorProposalRow: View {'));
    expect(review).not.toMatch(/let community = CommunityControlService\.shared/);
    expect(review).toContain('private var community: CommunityControlService { .shared }');
    const body = review.slice(review.indexOf('VStack(alignment: .leading, spacing: 14) {'));
    expect(body.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('//'))[1]).toBe('if CommunityControlService.anchorsInThisBuild {');
  });

  test('the production trust getters go through the anchor resolvers, not the seal parser alone', () => {
    // Tests review 2026-11-10: reverting either line to the seal-only parse failed no check, and a runtime build would never
    // become configured. The non-QA Control branch and the macOS Screen getter must name the resolvers exactly.
    const authorization = native('Sources/ComputerUseApproval/CommunityControlAuthorization.swift');
    const configured = authorization.slice(authorization.indexOf('public static var configured: Self? {'));
    const elseBranch = configured.slice(configured.indexOf('#else'), configured.indexOf('#endif'));
    expect(elseBranch).toContain('guard let config = CommunityControlTrust.configured(info: Bundle.main.infoDictionary ?? [:]) else { return nil }');
    expect(elseBranch).not.toContain('CommunityControlBundleConfiguration.parse(');
    const transport = readFileSync(join(import.meta.dir, '..', 'native', 'screen-control', 'Sources', 'ScreenControlCore', 'ScreenCommunityTransport.swift'), 'utf8');
    const getter = transport.slice(transport.indexOf('static var authority: ScreenCommunityAuthority? {'));
    const macBranch = getter.slice(getter.indexOf('#if os(macOS)'), getter.indexOf('#else'));
    expect(macBranch.trim()).toBe('#if os(macOS)\n        ScreenCommunityTrust.configured(sealed: sealed, info: Bundle.main.infoDictionary ?? [:])');
  });

  test("the requirement checked after signing is the main app bridge's helper requirement", () => {
    expect(CONTROL_HELPER_REQUIREMENT).toBe('anchor apple generic and identifier "com.intenet.agentstozbycs.control" and certificate leaf[subject.OU] = "DA8QKAQ2C9" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists');
    expect(native('CONTRACT.md')).toContain(CONTROL_HELPER_REQUIREMENT);
  });

  test('the packaging script only builds: no install, launchctl, SMAppService, permission prompt or implicit identity', () => {
    const script = readFileSync(join(import.meta.dir, '..', 'scripts', 'build-computer-use-control-app.ts'), 'utf8');
    const code = script.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');
    for (const forbidden of ['launchctl', 'SMAppService', '/Applications', "'open'", 'tccutil', 'AXIsProcessTrustedWithOptions', '--install',
      'store-credentials', '--password', '--apple-id'])
      expect(code).not.toContain(forbidden);
    expect(code).toContain("'--disable-automatic-resolution'");
    expect(code).toContain("throw Error('--sign and --profile go together')");
    // Importing the script for its helpers must not build anything.
    expect(code).toContain('if (import.meta.main) main();');
  });
});

describe('AgentsToZ Control signing timestamp and opt-in notarization', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'agentstoz-control-test-'));
  const provisioning = join(scratch, 'control.provisionprofile');
  writeFileSync(provisioning, 'fixture');
  const defaultApp = join(scratch, 'AgentsToZ Control.app');
  const signing = ['--sign', 'Developer ID Application: Test (DA8QKAQ2C9)', '--profile', provisioning];
  // The timestamp and notarization checks below are about signing, so they opt out of the community explicitly.
  const signedArgs = [...signing, '--without-community'];
  afterAll(() => rmSync(scratch, {recursive: true, force: true}));

  test('a signed build asks codesign for a secure timestamp by default', () => {
    // Regression: without an explicit --timestamp the signature used --timestamp=none, which Apple's notary service rejects.
    const options = parseControlBuildArgs(signedArgs, defaultApp);
    expect(options.timestamp).toBe('secure');
    const codesign = controlCodesignArguments(options.identity!, '/tmp/e.plist', defaultApp, options.timestamp);
    expect(codesign).toContain('--timestamp');
    expect(codesign).not.toContain('--timestamp=none');
    expect(codesign.slice(0, 3)).toEqual(['--force', '--options', 'runtime']);
    // The old explicit flag still works and means the same.
    expect(parseControlBuildArgs([...signedArgs, '--timestamp'], defaultApp).timestamp).toBe('secure');
    expect(controlBuildSummary({appPath: defaultApp, configuration: 'release', signed: true, timestamp: 'secure', secureTimestamp: 'Oct 28, 2026 at 10:07:50'}))
      .toMatchObject({signed: true, secureTimestamp: true, notarizable: true, notarized: false});
  });
  test('community trust is an explicit separate QA build, public default stays closed and no install flag exists',()=>{
    expect(parseControlBuildArgs(signedArgs,defaultApp).communityQA).toBeUndefined();
    expect(()=>parseControlBuildArgs([...signing,'--community-qa'],defaultApp)).toThrow('explicit separate QA');
    const qa=parseControlBuildArgs([...signing,'--community-qa','--output',defaultApp],defaultApp);expect(qa.communityQA).toBe(true);
    expect(controlSwiftBuildArguments('release')).not.toContain('-DCONTROL_COMMUNITY_QA');
    expect(controlSwiftBuildArguments('release',true)).toContain('-DCONTROL_COMMUNITY_QA');
    expect(controlBuildInfoPlist('0.1')).not.toContain('AgentsToZCommunityQA');
    expect(controlBuildInfoPlist('0.1',true)).toContain('AgentsToZCommunityQA');expect(controlBuildInfoPlist('0.1',true)).toContain('Community QA');
    expect(()=>parseControlBuildArgs([...signing,'--community-qa','--output',defaultApp,'--install'],defaultApp)).toThrow('Unsupported');
  });
  test('a signed release Control without the public community configuration stops before anything is built',()=>{
    // Regression (2026-11-06): a signed Control built without --community-config installed and refused every community request.
    for(const args of [signing,[...signing,'--notarize','--notary-profile','p'],[...signing,'--timestamp']])
      expect(()=>parseControlBuildArgs(args,defaultApp)).toThrow('needs --community-config');
    // The two deliberate ways out stay open, and they cannot be mixed with each other or with a public configuration.
    expect(parseControlBuildArgs(signedArgs,defaultApp).communityConfig).toBeUndefined();
    expect(parseControlBuildArgs([...signing,'--community-qa','--output',defaultApp],defaultApp).communityQA).toBe(true);
    expect(()=>parseControlBuildArgs([...signedArgs,'--community-qa','--output',defaultApp],defaultApp)).toThrow('cannot be combined');
    expect(()=>parseControlBuildArgs([...signedArgs,'--community-config',provisioning],defaultApp)).toThrow('cannot be combined');
    // Unsigned and debug helpers never carry the community, so the opt-out is meaningless there and refused.
    expect(parseControlBuildArgs([],defaultApp).identity).toBeUndefined();
    expect(parseControlBuildArgs(['--debug'],defaultApp).debug).toBe(true);
    expect(()=>parseControlBuildArgs(['--without-community'],defaultApp)).toThrow('only to a signed release');
    expect(()=>parseControlBuildArgs(['--debug','--without-community'],defaultApp)).toThrow('only to a signed release');
  });

  test('--timestamp=none is an explicit local-only opt-out that says it is not notarizable', () => {
    const options = parseControlBuildArgs([...signedArgs, '--timestamp=none'], defaultApp);
    expect(options.timestamp).toBe('none');
    expect(controlCodesignArguments(options.identity!, '/tmp/e.plist', defaultApp, options.timestamp)).toContain('--timestamp=none');
    const summary = controlBuildSummary({appPath: defaultApp, configuration: 'release', signed: true, timestamp: 'none', secureTimestamp: null});
    expect(summary).toMatchObject({signed: true, secureTimestamp: false, notarizable: false, notarized: false});
    expect(summary.note).toContain('not notarizable');
    expect(() => parseControlBuildArgs(['--timestamp=none'], defaultApp)).toThrow('--timestamp=none applies only to a signed build');
    expect(() => parseControlBuildArgs([...signedArgs, '--timestamp', '--timestamp=none'], defaultApp)).toThrow('not both');
    expect(() => parseControlBuildArgs([...signedArgs, '--timestamp=none', '--notarize', '--notary-profile', 'p'], defaultApp))
      .toThrow('never notarizable');
    expect(controlBuildSummary({appPath: defaultApp, configuration: 'debug', signed: false, timestamp: 'secure'}))
      .toMatchObject({signed: false, notarizable: false, notarized: false});
  });

  test('the signature display tells a secure timestamp from a local signing time', () => {
    const cdHash = 'CDHash=0123456789abcdef0123456789abcdef01234567';
    expect(readControlSignature(`Identifier=${CONTROL_BUNDLE_ID}\n${cdHash}\nTimestamp=Oct 28, 2026 at 10:07:50 AM\n`))
      .toEqual({secureTimestamp: 'Oct 28, 2026 at 10:07:50 AM', cdHash: '0123456789abcdef0123456789abcdef01234567'});
    // What the handoff's helper showed: Developer ID and hardened runtime, but only `Signed Time=`.
    expect(readControlSignature(`${cdHash}\nSigned Time=Oct 28, 2026 at 10:07:50 AM\n`).secureTimestamp).toBeNull();
    expect(readControlSignature(`${cdHash}\nTimestamp=none\n`).secureTimestamp).toBeNull();
    expect(() => readControlSignature('Timestamp=Oct 28, 2026')).toThrow('CDHash');
  });

  test('--notarize is opt-in, needs a signed build and an existing profile, and validates it before anything runs', () => {
    expect(parseControlBuildArgs(signedArgs, defaultApp).notary).toBeUndefined();
    expect(parseControlBuildArgs([...signedArgs, '--notarize', '--notary-profile', 'agentstoz-release'], defaultApp).notary)
      .toEqual({profile: 'agentstoz-release'});
    expect(parseControlBuildArgs([...signedArgs, '--notarize', '--notary-profile', 'p', '--notary-keychain', '/k/login.keychain-db'], defaultApp).notary)
      .toEqual({profile: 'p', keychain: '/k/login.keychain-db'});
    expect(() => parseControlBuildArgs(['--notarize', '--notary-profile', 'p'], defaultApp)).toThrow('needs a signed build');
    expect(() => parseControlBuildArgs([...signedArgs, '--notarize'], defaultApp)).toThrow('--notary-profile');
    expect(() => parseControlBuildArgs([...signedArgs, '--notary-profile', 'p'], defaultApp)).toThrow('go with --notarize');
    expect(() => parseControlBuildArgs([...signedArgs, '--notarize', '--notary-profile', 'p\npassword'], defaultApp)).toThrow();
    expect(() => parseControlBuildArgs([...signedArgs, '--notarize', '--notary-profile', 'p', '--notary-keychain', 'login.keychain-db'], defaultApp)).toThrow();
  });

  const SUBMISSION = '2f1c3d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
  const CD_HASH = '0123456789abcdef0123456789abcdef01234567';
  type Reply = Partial<CheckProcessResult> & {writeLog?: string};
  // `recheck`/`recheckLocked` answer only the read-only preflight that runs after an unconfirmed submission.
  function notaryFixture(overrides: {screenLocked?: boolean | null; history?: Reply; submit?: Reply; log?: Reply; spctl?: Reply;
    recheck?: Reply; recheckLocked?: boolean} = {}) {
    const dir = mkdtempSync(join(scratch, 'out-'));
    const appPath = join(dir, 'AgentsToZ Control.app');
    const calls: {command: string; args: string[]}[] = [];
    const reply = (value: Reply | undefined, fallback: CheckProcessResult): CheckProcessResult => ({...fallback, ...value});
    const submitted = () => calls.some(call => call.args[0] === 'notarytool' && call.args[1] === 'submit');
    const run: CheckRunner = (command, args) => {
      calls.push({command, args});
      if (command === '/usr/bin/osascript') {
        const locked = submitted() && overrides.recheckLocked !== undefined ? overrides.recheckLocked : overrides.screenLocked ?? false;
        return {status: 0, stdout: JSON.stringify({screenLocked: locked}), stderr: ''};
      }
      if (args[0] === 'notarytool' && args[1] === 'history') {
        return reply(submitted() && overrides.recheck ? overrides.recheck : overrides.history, {status: 0, stdout: '{"history":[]}', stderr: ''});
      }
      if (args[0] === 'notarytool' && args[1] === 'submit') return reply(overrides.submit, {status: 0, stdout: JSON.stringify({id: SUBMISSION, status: 'Accepted', message: 'Processing complete'}), stderr: ''});
      if (args[0] === 'notarytool' && args[1] === 'log') {
        const answer = overrides.log ?? {writeLog: JSON.stringify({jobId: SUBMISSION, status: 'Accepted', issues: null})};
        if (answer.writeLog !== undefined) writeFileSync(args[args.length - 1]!, answer.writeLog);
        return reply(answer, {status: 0, stdout: '', stderr: ''});
      }
      if (command === '/usr/sbin/spctl') return reply(overrides.spctl, {status: 0, stdout: '', stderr: `${appPath}: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Test (DA8QKAQ2C9)`});
      return {status: 0, stdout: '', stderr: ''};
    };
    const lines: string[] = [];
    const notarize = () => notarizeControlApp({appPath, version: '0.1', cdHash: CD_HASH, secureTimestamp: 'Oct 28, 2026 at 10:07:50 AM',
      notary: {profile: 'agentstoz-release'}, workDir: dir}, run, line => lines.push(line));
    const steps = () => calls.map(call => call.command === '/usr/bin/xcrun' ? `${call.args[0]} ${call.args[1]}` : basename(call.command));
    return {dir, appPath, calls, lines, notarize, steps, paths: controlNotaryPaths(appPath)};
  }
  const auth = ['--keychain-profile', 'agentstoz-release'];

  test('notarization preflights, submits with --wait using the same auth, staples, checks Gatekeeper and writes a receipt', () => {
    const f = notaryFixture();
    const receipt = f.notarize();
    expect(f.steps()).toEqual(['osascript', 'notarytool history', 'ditto', 'notarytool submit', 'notarytool log', 'stapler staple', 'stapler validate', 'codesign', 'spctl']);
    expect(f.calls[1]!.args).toEqual(['notarytool', 'history', ...auth, '--output-format', 'json']);
    expect(f.calls[2]!.args).toEqual(['-c', '-k', '--sequesterRsrc', '--keepParent', f.appPath, join(f.dir, 'AgentsToZ Control.zip')]);
    expect(f.calls[3]!.args).toEqual(['notarytool', 'submit', join(f.dir, 'AgentsToZ Control.zip'), ...auth, '--wait', '--timeout', '60m', '--output-format', 'json']);
    expect(f.calls[4]!.args).toEqual(['notarytool', 'log', SUBMISSION, ...auth, f.paths.log]);
    expect(f.calls[7]!.args).toEqual(['--verify', '--strict', '-R', `=${CONTROL_HELPER_REQUIREMENT}`, f.appPath]);
    expect(f.calls[8]!.args).toEqual(['--assess', '--type', 'execute', '-vv', f.appPath]);
    expect(receipt).toMatchObject({schemaVersion: 1, app: f.appPath, bundleId: CONTROL_BUNDLE_ID, cdHash: CD_HASH, stapled: true, installed: false,
      notary: {storage: 'data-protection-keychain', submissionId: SUBMISSION, status: 'Accepted', issues: [], log: f.paths.log}});
    expect(receipt.gatekeeper).toContain('source=Notarized Developer ID');
    expect(JSON.parse(readFileSync(f.paths.receipt, 'utf8'))).toEqual(JSON.parse(JSON.stringify(receipt)));
    expect(statSync(f.paths.receipt).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(f.calls)).not.toContain('store-credentials');
  });

  test.each([
    [{screenLocked: true, history: {status: 69, stdout: '', stderr: 'Error: No Keychain password item found for profile: agentstoz-release'}},
      'session-locked-profile-unavailable', 'recheck-existing-profile-after-unlock', 'does not show that the profile was deleted'],
    [{screenLocked: false, history: {status: 69, stdout: '', stderr: 'Error: No Keychain password item found for profile: agentstoz-release'}},
      'profile-unavailable', 'check-original-storage-and-login-session', 'does not show that it was deleted'],
    [{history: {status: 1, stdout: '', stderr: 'HTTP status code: 401. Invalid credentials.'}}, 'apple-auth-rejected', 'review-apple-credential', 'HTTP 401'],
  ] as const)('a failed preflight stops before upload and keeps the preflight distinctions (%#)', (overrides, status, nextStep, advice) => {
    const f = notaryFixture(overrides);
    let message = '';
    try {f.notarize();} catch (error) {message = (error as Error).message;}
    expect(message).toContain(status);
    expect(message).toContain(nextStep);
    expect(message).toContain(advice);
    expect(message).toContain('Nothing was submitted');
    expect(f.steps()).toEqual(['osascript', 'notarytool history']);
    expect(existsSync(f.paths.receipt)).toBe(false);
    expect(JSON.stringify(f.calls)).not.toContain('store-credentials');
  });

  test('an unconfirmed submission is never resubmitted and its raw output is not echoed', () => {
    const f = notaryFixture({submit: {status: 1, stdout: '', stderr: 'upload failed near secret-value-should-not-appear'}});
    let message = '';
    try {f.notarize();} catch (error) {message = (error as Error).message;}
    expect(message).toContain('did not confirm a result (exit 1)');
    expect(message).toContain('notarytool history');
    expect(message).toContain('The profile itself is still readable.');
    expect(message).toContain('uploads again');
    expect(message).not.toMatch(/run the build again|changed nothing/iu);
    expect(message).not.toContain('secret-value-should-not-appear');
    expect(f.steps().filter(step => step === 'notarytool submit')).toHaveLength(1);
    // Only a read-only recheck follows the unknown outcome.
    expect(f.steps().slice(4)).toEqual(['osascript', 'notarytool history']);
    expect(existsSync(join(f.dir, 'AgentsToZ Control.zip'))).toBe(false);
    expect(existsSync(f.paths.receipt)).toBe(false);
  });

  // Regression: after an unconfirmed upload the recheck appended the before-upload advice ("run the build again",
  // "this build changed nothing"). The script always builds and uploads, so that advice meant a second upload while
  // the first one's outcome was still unknown.
  const noKeychainItem = {status: 69, stdout: '', stderr: 'Error: No Keychain password item found for profile: agentstoz-release'};
  test.each([
    [{recheck: {status: 1, stdout: '', stderr: 'Error: The Internet connection appears to be offline.'}}, 'lookup-failed', 'inspect-tool-or-network'],
    [{recheck: {status: null, stdout: '', stderr: '', timedOut: true}}, 'lookup-timeout', 'inspect-tool-or-network'],
    [{recheck: {status: 0, stdout: 'not json', stderr: ''}}, 'invalid-response', 'inspect-tool-or-network'],
    [{recheck: noKeychainItem, recheckLocked: true}, 'session-locked-profile-unavailable', 'recheck-existing-profile-after-unlock'],
    [{recheck: noKeychainItem, recheckLocked: false}, 'profile-unavailable', 'check-original-storage-and-login-session'],
    [{recheck: {status: 1, stdout: '', stderr: 'HTTP status code: 401. Invalid credentials.'}}, 'apple-auth-rejected', 'review-apple-credential'],
    [{recheck: {status: 1, stdout: '', stderr: 'User interaction is not allowed.'}}, 'keychain-interaction-required', 'resolve-keychain-interaction'],
  ] as const)('a failed recheck after an unconfirmed upload never advises building (uploading) again (%#)', (overrides, status, nextStep) => {
    const f = notaryFixture({submit: {status: 1, stdout: '', stderr: 'Error: The network connection was lost.'}, ...overrides});
    let message = '';
    try {f.notarize();} catch (error) {message = (error as Error).message;}
    expect(message).toContain('did not confirm a result (exit 1)');
    expect(message).toContain(status);
    expect(message).toContain(nextStep);
    expect(message).toContain('xcrun notarytool history');
    expect(message).toContain('uploads again');
    expect(message).toContain(f.appPath);
    expect(message).not.toMatch(/run the build again|changed nothing|Nothing was submitted/iu);
    expect(f.steps().filter(step => step === 'notarytool submit')).toHaveLength(1);
    expect(f.steps().slice(4)).toEqual(['osascript', 'notarytool history']);
    expect(existsSync(f.paths.receipt)).toBe(false);
  });

  test('a rejected submission reports Apple’s log, does not staple and writes no receipt', () => {
    const log = JSON.stringify({jobId: SUBMISSION, status: 'Invalid', issues: [{severity: 'error', path: 'AgentsToZ Control.app', message: 'The signature does not include a secure timestamp.'}]});
    const f = notaryFixture({submit: {stdout: JSON.stringify({id: SUBMISSION, status: 'Invalid', message: 'Processing complete'})}, log: {writeLog: log}});
    expect(() => f.notarize()).toThrow(/Notarization Invalid[\s\S]*secure timestamp[\s\S]*never submits again/u);
    expect(f.steps()).not.toContain('stapler staple');
    expect(existsSync(f.paths.receipt)).toBe(false);
  });

  test('Gatekeeper must report notarized Developer ID code before a receipt exists', () => {
    const f = notaryFixture({spctl: {stderr: 'AgentsToZ Control.app: accepted\nsource=Developer ID'}});
    expect(() => f.notarize()).toThrow(`Notarization was accepted (${SUBMISSION}); do not submit it again, but Gatekeeper did not accept`);
    expect(existsSync(f.paths.receipt)).toBe(false);
  });

  test('an existing receipt next to the output is never replaced', () => {
    const f = notaryFixture();
    writeFileSync(f.paths.receipt, '{}');
    expect(() => f.notarize()).toThrow('choose a new output directory');
    expect(f.calls).toHaveLength(0);
    expect(readFileSync(f.paths.receipt, 'utf8')).toBe('{}');
  });
});

// Phase 1 D4: a runtime community Control, Screen and Viewer are entitled to their own group and then the shared anchor group.
// Every other build keeps its single own group, byte for byte.
describe('runtime community entitlements and profiles', () => {
  const own = `${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}`;
  // Captured from b9f6a107 (before Phase 1): the sealed and unmarked Control entitlements.
  const golden = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>com.apple.application-identifier</key><string>DA8QKAQ2C9.com.intenet.agentstozbycs.control</string>\n  <key>com.apple.developer.team-identifier</key><string>DA8QKAQ2C9</string>\n  <key>keychain-access-groups</key><array><string>DA8QKAQ2C9.com.intenet.agentstozbycs.control</string></array>\n</dict>\n</plist>\n';
  test('a sealed Control is signed with exactly the pre-Phase 1 entitlements', () => {
    expect(controlEntitlements()).toBe(golden);
    expect(controlEntitlements(false)).toBe(golden);
    expect(golden).not.toContain(COMMUNITY_SHARED_KEYCHAIN_GROUP);
  });
  test('a runtime Control adds the shared group after its own, and the assert tells the two modes apart', () => {
    const runtime = controlEntitlements(true);
    expect(runtime).toBe(golden.replace(`<string>${own}</string></array>`, `<string>${own}</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string></array>`));
    expect(() => assertControlBundleEntitlements(runtime, true)).not.toThrow();
    expect(() => assertControlBundleEntitlements(golden, false)).not.toThrow();
    // Each mode refuses the other's payload, so a sealed build can never sign the shared group in.
    expect(() => assertControlBundleEntitlements(runtime)).toThrow();
    expect(() => assertControlBundleEntitlements(runtime, false)).toThrow();
    expect(() => assertControlBundleEntitlements(golden, true)).toThrow();
    for (const changed of [
      runtime.replace(`<string>${own}</string><string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string>`, `<string>${COMMUNITY_SHARED_KEYCHAIN_GROUP}</string><string>${own}</string>`),
      runtime.replace('</array>', `<string>${CONTROL_TEAM_ID}.com.intenet.agentstozbycs.screen</string></array>`),
      runtime.replace(COMMUNITY_SHARED_KEYCHAIN_GROUP, `${CONTROL_TEAM_ID}.*`),
      runtime.replace(COMMUNITY_SHARED_KEYCHAIN_GROUP, `${CONTROL_TEAM_ID}.com.intenet.agentstozbycs.communityX`),
      runtime.replace(`<string>${own}</string>`, ''),
      runtime.replace('</dict>', '<key>com.apple.security.cs.allow-jit</key><true/></dict>'),
      runtime + runtime,
    ]) expect(() => assertControlBundleEntitlements(changed, true)).toThrow();
  });
  const now = Date.parse('2026-10-27');
  const fingerprint = 'B'.repeat(40);
  const profile = (groups: string[], bundle = CONTROL_BUNDLE_ID) => ({TeamIdentifier: [CONTROL_TEAM_ID], ProvisionsAllDevices: true, ExpirationDate: '2030-01-01T00:00:00Z',
    DeveloperCertificateSHA1: [fingerprint], Entitlements: {'com.apple.application-identifier': `${CONTROL_TEAM_ID}.${bundle}`, 'com.apple.developer.team-identifier': CONTROL_TEAM_ID, 'keychain-access-groups': groups}});
  test('a runtime build needs a profile that grants the shared group exactly or by the team wildcard; sealed admission is unchanged', () => {
    for (const groups of [[own], [`${CONTROL_TEAM_ID}.*`], [own, COMMUNITY_SHARED_KEYCHAIN_GROUP]])
      expect(assertComputerUseSigningProfile(profile(groups), fingerprint, now)).toMatchObject({bundleId: CONTROL_BUNDLE_ID});
    for (const groups of [[own, COMMUNITY_SHARED_KEYCHAIN_GROUP], [`${CONTROL_TEAM_ID}.*`], [COMMUNITY_SHARED_KEYCHAIN_GROUP, own]])
      expect(assertComputerUseSigningProfile(profile(groups), fingerprint, now, true)).toMatchObject({bundleId: CONTROL_BUNDLE_ID});
    expect(() => assertComputerUseSigningProfile(profile([own]), fingerprint, now, true)).toThrow(`does not grant the shared community keychain group ${COMMUNITY_SHARED_KEYCHAIN_GROUP}`);
    expect(() => assertComputerUseSigningProfile(profile([own, `${CONTROL_TEAM_ID}.com.intenet.agentstozbycs.communit`]), fingerprint, now, true)).toThrow('shared community keychain group');
    // The shared group alone never stands in for the helper's own group.
    expect(() => assertComputerUseSigningProfile(profile([COMMUNITY_SHARED_KEYCHAIN_GROUP]), fingerprint, now, true)).toThrow();
    const screen = 'com.intenet.agentstozbycs.screen';
    const helper = (groups: string[], shared?: string) => assertIndependentHelperSigningProfile(profile(groups, screen), fingerprint,
      {bundleId: screen, teamId: CONTROL_TEAM_ID, label: 'Screen', ...(shared ? {sharedKeychainGroup: shared} : {})}, now);
    expect(helper([`${CONTROL_TEAM_ID}.${screen}`])).toMatchObject({bundleId: screen});
    expect(() => helper([`${CONTROL_TEAM_ID}.${screen}`], COMMUNITY_SHARED_KEYCHAIN_GROUP)).toThrow('Screen provisioning profile does not grant');
    expect(helper([`${CONTROL_TEAM_ID}.${screen}`, COMMUNITY_SHARED_KEYCHAIN_GROUP], COMMUNITY_SHARED_KEYCHAIN_GROUP)).toMatchObject({bundleId: screen});
  });
  test('a runtime main build always carries Control and the stage scripts refuse a seal beside the marker', async () => {
    const control = join(tmpdir(), 'control.provisionprofile'); writeFileSync(control, 'fixture');
    try {
      const withControl = ['--developer-id', '--with-viewer', '--with-control', '--control-profile', control];
      expect(parseControlBundleBuildOptions(withControl, false, true)).toEqual({buildArguments: ['--developer-id', '--with-viewer'], profile: control});
      expect(() => parseControlBundleBuildOptions(['--developer-id', '--with-viewer'], false, true)).toThrow(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL);
      expect(() => parseControlBundleBuildOptions(['--developer-id', '--with-viewer', '--without-control'], false, true)).toThrow(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL);
      // Without the runtime flag the earlier rules hold: a bare Developer ID build without the community may leave Control out.
      expect(parseControlBundleBuildOptions(['--developer-id', '--with-viewer'], false)).toEqual({buildArguments: ['--developer-id', '--with-viewer']});
      expect(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL).toContain('--without-control is refused');
    } finally { rmSync(control, {force: true}); }
    if (process.platform !== 'darwin') return;
    const config = {origin: 'https://fixture.workers.dev', issuerPublicKey: 'BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8', profileId: '51c574e8-2109-4065-92e0-66523c206fe8'};
    const base = {appBundlePath: '/nonexistent/AgentsToZ_byCS.app', version: '1.2.3', signingIdentity: 'B'.repeat(40), communityConfig: config, runtimeCommunity: true};
    await expect(stageComputerUseControlBundle({...base, profile: '/nonexistent/control.provisionprofile'})).rejects.toThrow('carries no sealed configuration');
    await expect(stageViewerControlBundle(base)).rejects.toThrow('carries no sealed configuration');
    await expect(stageScreenControlBundle(base)).rejects.toThrow('carries no sealed configuration');
  });
  test('each stage passes the runtime flag to its helper builder and checks the signed copy in the same mode', () => {
    const source = (file: string) => readFileSync(join(import.meta.dir, '..', file), 'utf8');
    expect(source('stageComputerUseControlBundle.ts')).toContain("args.push(...(communitySnapshot ? ['--community-config', communitySnapshot] : runtime ? ['--runtime-community'] : ['--without-community']));");
    expect(source('stageComputerUseControlBundle.ts')).toContain('assertCommunityBuildMode(');
    for (const file of ['stageViewerControlBundle.ts', 'stageScreenControlBundle.ts']) {
      expect(source(file)).toContain("if(runtime)args.push('--runtime-community');");
      expect(source(file)).toContain("assertCommunityBuildMode(join(helperAppPath,'Contents/Info.plist'),options.communityConfig,runtime);");
      expect(source(file)).not.toContain('assertSealedCommunityBuildConfig');
    }
    expect(source('stageComputerUseControlBundle.ts')).not.toContain('assertSealedCommunityBuildConfig');
    const script = source('scripts/build-computer-use-control-app.ts');
    expect(script).toContain('prepareControlSigningProfile(readFileSync(profile),identity,undefined,undefined,runtime)');
    expect(script).toContain('controlEntitlements(runtime)');
  });
});
