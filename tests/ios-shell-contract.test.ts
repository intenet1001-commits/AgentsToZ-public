// iPhone app shell (mobile/ios/App), production audit 2026-10-16 (track w5-ios). The app target is compiled by the
// unsigned simulator build (verify.yml native-ios), not by bun, and its pure rules live in AgentsToZCore
// (`bun run test:ios`). This file pins how the app wires them. Behaviour that needs WebKit itself is proven by the
// macOS probe of WorkroomStoreWipe.swift (see the w5-ios report): the old order left localStorage and IndexedDB on
// disk; the new one removes the store ~0.1 s after the view goes, and still clears every record when it does not.
// IOS_SHELL_SOURCE_DIR points this at another checkout (used to show the checks failing on the previous code).
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.IOS_SHELL_SOURCE_DIR ?? join(import.meta.dir, '..');
const read = (path: string) => existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '';
const workroom = read('mobile/ios/App/LANWorkroomView.swift');
const home = read('mobile/ios/App/RemoteHomeView.swift');
const model = read('mobile/ios/App/RemoteModel.swift');
const scheme = read('mobile/ios/App/PortalSchemeHandler.swift');
const between = (text: string, start: string, end: string) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start) + start.length));

describe('「이 앱의 연결 정보 지우기」 deletes for real and says what happened', () => {
  test('the store error is no longer thrown away', () => {
    expect(workroom).not.toContain('{ _ in continuation.resume() }');
    expect(read('mobile/ios/App/WorkroomStoreWipe.swift')).toContain('try await WKWebsiteDataStore.remove(forIdentifier: identifier)');
  });
  test('the page is asked within a bound, the live store is cleared, then the store is removed', () => {
    const body = between(workroom, '    func disconnect() async {', '    /// The host page owns the session');
    const order = ['WorkroomStoreWipe.retire(openedStoreIdentifier, for: identifier)', 'Self.savedWorkspaces.forget(workspace)', 'askPageToDisconnect()', 'endAndStartStoreRemoval()', 'await job.wait()', 'wipeReport = WorkroomWipeReport(local: local'];
    for (const step of order) expect(body).toContain(step);
    expect(order.map(step => body.indexOf(step))).toEqual([...order.map(step => body.indexOf(step))].sort((a, b) => a - b));
    expect(workroom).toContain('try? await Task.sleep(for: Self.pageDisconnectTimeout)');
    const clear = between(workroom, '    private func endAndStartStoreRemoval()', '    func retry()');
    expect(clear.indexOf('end(.disconnected)')).toBeLessThan(clear.indexOf('WorkroomStoreWipe.clearLive(store)'));
  });
  test('the session opens and wipes its project store, and an old shared store is only checked for existence', () => {
    const open = between(workroom, '    private init(origin: String, bootstrapURL:', '    static func forget(origin: String)');
    const disconnect = between(workroom, '    func disconnect() async {', '    /// The host page owns the session');
    for (const body of [open, disconnect]) expect(body).toContain('let identifier = workspace.webDataStoreIdentifier');
    expect(open).toContain('previousBundledStoreForNotice(opening: workspace)');
    expect(open).toContain('finishPreviousStoreCheck(for: self.workspace)');
    expect(open).toContain('WorkroomStoreWipe.hasPreviousStore(legacy, for: identifier)');
    const helper = between(read('mobile/ios/App/WorkroomStoreWipe.swift'), 'static func hasPreviousStore(', '    /// About 6.3 s');
    expect(helper).toContain('!isPending(identifier, defaults: defaults), !isPending(previous, defaults: defaults)');
    expect(helper).toContain('WKWebsiteDataStore.allDataStoreIdentifiers.contains(previous)');
    expect(helper).not.toContain('WKWebsiteDataStore(forIdentifier:');
    expect(open).not.toContain('openStore(legacy');
    expect(disconnect).toContain('WorkroomStoreWipe.retire(openedStoreIdentifier, for: identifier)');
    expect(open).toContain('openedStoreIdentifier = WorkroomStoreWipe.currentIdentifier(for: identifier)');
  });
  test('retirement clears only that workspace’s public alert registrations before asking the Macs', () => {
    const body = between(workroom, '    func disconnect() async {', '    /// The host page owns the session');
    const retire = body.indexOf('WorkroomStoreWipe.retire(openedStoreIdentifier, for: identifier)');
    const remove = body.indexOf('PublicWorkroomPushPins.forget(bundled)');
    expect(remove).toBeGreaterThan(retire);
    expect(remove).toBeLessThan(body.indexOf('await askPageToDisconnect()'));
    expect(body).toContain('workroomPush.end()');
    const push = read('mobile/ios/App/PublicCommunityEnrollment.swift');
    expect(push).toContain('workspace.admitsSubscription(generation: pin.storeIdentifier)');
    expect(push).toContain('owner.publicWorkroomPushScope == workspace');
    expect(home).toContain('LANWorkroomSession.currentPublicWorkroomPushScope(for: bundled) == scope');
    const bridge = between(workroom, '    fileprivate func workroomPush(', '    /// Stored only for an internet workspace');
    expect(bridge).toContain('wipeStage == nil');
    expect(bridge).toContain('openedStoreIdentifier == WorkroomStoreWipe.currentIdentifier(for: workspace.webDataStoreIdentifier)');
  });
  test('the sheet shows progress, and the first screen shows the real outcome', () => {
    expect(workroom).toContain('if let stage = session.wipeStage {');
    expect(home).toContain('if let report = session.wipeReport { model.notice = report.message }');
    expect(home).not.toContain('이 iPhone의 연결 정보는 지웠습니다');
  });
  test('a store that could not be removed is not revived and goes at the next launch', () => {
    const wipe = read('mobile/ios/App/WorkroomStoreWipe.swift');
    expect(workroom).toContain('configuration.websiteDataStore = WorkroomStoreWipe.openStore(identifier)');
    expect(wipe).toContain('let identifier = currentIdentifier(for: workspace, defaults: defaults)');
    expect(wipe).toContain('isPending(identifier, defaults: defaults) ? .nonPersistent() : WKWebsiteDataStore(forIdentifier: identifier)');
    expect(home).toContain('if workroom == nil { WorkroomStoreWipe.purgePending() }');
  });
});

describe('tapped external links open in the system browser', () => {
  test('popups and link taps reach the system browser through one rule; the view never opens a second page', () => {
    expect(workroom).toContain('UIApplication.shared.open(target)');
    expect(workroom).toContain('WorkroomExternalLink.target(url, origin: origin, request: request, sealed: !usesInternet)');
    const create = between(workroom, 'createWebViewWith configuration: WKWebViewConfiguration,', '    /// WebKit asks about a given tap');
    expect(create).toContain('openExternally(navigationAction, request: .popup)');
    expect(create).toContain('return nil');
    expect(workroom).toContain('configuration.preferences.javaScriptCanOpenWindowsAutomatically = false');
  });
  // Review 2026-10-16: WebKit reports a scripted `a.click()` on a main-frame anchor as `.linkActivated` (macOS WebKit probe),
  // so `.linkActivated` alone let page script launch Safari or a universal-link app with no tap. Only new-window links
  // (WebKit's popup gate: a scripted `_blank` click reaches neither delegate) may leave from decidePolicyFor.
  test('a main-frame link activation never leaves — only a new-window link or a popup does', () => {
    const policy = between(workroom, 'decidePolicyFor navigationAction: WKNavigationAction,', 'decidePolicyFor navigationResponse');
    expect(policy).toContain('openExternally(navigationAction, request: .navigation(linkActivated: navigationAction.navigationType == .linkActivated, newWindow: navigationAction.targetFrame == nil))');
    expect(workroom).not.toContain('userActivated:');
    expect(read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/WorkroomShell.swift')).not.toContain('Script-driven navigations stay cancelled');
  });
  test('the portal is told it can open links; the LAN page is not', () => {
    const internetOnly = between(workroom, 'if origin.hasPrefix("https://") || bundled != nil {', 'configuration.preferences.javaScriptCanOpenWindowsAutomatically');
    expect(internetOnly).toContain("agentstozNativeExternalLinks");
    expect(workroom.split('agentstozNativeExternalLinks').length).toBe(2); // only there
  });
});

describe('the saved workspace survives a new connection until that one loads', () => {
  test('internet workspaces save after a page load; LAN saves only on the verified connection state', () => {
    const init = between(workroom, '    private init(origin: String, bootstrapURL: URL', '    static func forget(origin: String)');
    expect(init).not.toContain('UserDefaults.standard.set(');
    expect(init).toContain('contentWorld: world, name: "agentstozLANConnected"');
    expect(init).toContain("connection.matches('.status.online')");
    const onLoad = between(workroom, 'didFinish navigation: WKNavigation!)', 'didFailProvisionalNavigation');
    expect(onLoad).toContain('if usesInternet, !hasLoadedDocument, wipeStage == nil { Self.savedWorkspaces.commit(workspace) }');
    const onLAN = between(workroom, 'func rememberConnectedLANWorkspace', 'static let presentationBridgeNames');
    expect(onLAN).toContain('!usesInternet, ended == nil, wipeStage == nil');
    expect(onLAN).toContain('message.webView === webView');
    expect(onLAN).toContain('message.frameInfo.isMainFrame');
    expect(onLAN).toContain('actual.protocol == "http", actual.host == host, actual.port == (expected.port ?? 80)');
    expect(onLAN).toContain('Self.savedWorkspaces.commit(workspace)');
  });
  test('the first screen offers the saved workspace, and a failed LAN page offers the internet one', () => {
    expect(home).toContain('.accessibilityIdentifier("openSavedWorkspace")');
    const recovery = between(workroom, 'private var savedWorkspaceRecoveryButton', 'private var workspaceAndScreenSheets');
    expect(recovery).toContain('!session.usesInternet && !other.isLAN');
    expect(recovery).toContain('.accessibilityIdentifier(fromLANToInternet ? "workroomOpenInternetWorkspace" : "workroomLoadOpenSavedWorkspace")');
    expect(home).toContain('if let other = openAfterWorkroom { openAfterWorkroom = nil; workroom = LANWorkroomSession.open(other) }');
  });
  test('a slow load offers a token-free retry and the previous saved workspace', () => {
    const timer = between(workroom, 'slowLoadTask = Task { [weak self]', 'private func clearSlowLoad');
    expect(timer).toContain('self.loadIsSlow = true');
    expect(timer).not.toContain('stopLoading()');
    const retry = between(workroom, 'func retry()', 'func foreground()');
    expect(retry).toContain('loadPage(URL(string: origin + "/remote/")!, in: web)');
    const recovery = between(workroom, 'private var savedWorkspaceRecoveryButton', 'private var workspaceAndScreenSheets');
    expect(recovery).toContain('let prior = saved.resumeTarget');
    const notice = between(workroom, 'if session.loadIsSlow', 'else if session.loading');
    expect(notice).toContain('retryPageButton');
    expect(notice).toContain('savedWorkspaceRecoveryButton');
  });
  // Review 2026-10-16: a live workroom had no way to the other saved workspace. On the same Wi‑Fi the LAN page loads and
  // becomes the one reopened (relaunch, foreground, a cancelled 「다른 연결 QR 스캔」), and 「내 작업 공간(인터넷) 열기」 appeared
  // only when the LAN page failed — so the saved internet workspace was unreachable while it was still stored.
  test('a live workroom can switch to the other saved workspace from 연결 설정', () => {
    const sheet = between(workroom, '.sheet(isPresented: $showingConnection', '.onChange(of: scenePhase)');
    expect(sheet).toContain('LANWorkroomSession.alternativeWorkspaces(to: session.workspace)');
    expect(sheet).toContain('.accessibilityIdentifier("workroomOpenOtherSavedWorkspace")');
    // The sheet closes first; the cover closes next and the other workspace opens once it has (home's onDismiss).
    expect(sheet).toContain('if let other = openAfterSheet { openAfterSheet = nil; onOpenSaved?(other) }');
    expect(home).toContain('session.end(.disconnected); openAfterWorkroom = other; workroom = nil');
    // Both places name a saved workspace by the same hosts.
    expect(sheet).toContain('other.hostLabel');
    expect(home).toContain('workspace.hostLabel');
  });
  // Phone wave 2 (HT-06, 2026-12-07): Home's 「저장된 작업 공간 확인」 opened the whole 연결 설정 sheet — QR scan, the red
  // 「이 앱의 연결 정보 지우기」 and 'Supabase 프로젝트' — and its guide said Home shows a scan button it does not show then.
  test('the page\'s saved-workspace request opens only the other saved workspaces, in plain words', () => {
    const onRequest = between(workroom, '.onChange(of: session.savedWorkspacesRequested)', '.onChange(of: session.remoteWorkRequested)');
    expect(onRequest).toContain('guard !choices.isEmpty, canPresentScreens, onOpenSaved != nil else { return }');
    expect(onRequest).toContain('alternativeWorkspaces = choices; savedWorkspacesOnly = true; showingConnection = true');
    const sheet = between(workroom, '.sheet(isPresented: $showingConnection', '.onChange(of: scenePhase)');
    expect(sheet).toContain('savedWorkspacesOnly = false');
    // The switch list is drawn in both; the scanner, the guide and the destructive wipe only in the full sheet.
    const settingsOnly = between(sheet, 'if !savedWorkspacesOnly {', '.navigationTitle(');
    for (const part of ['.accessibilityIdentifier("workroomScanOtherQR")', '.accessibilityIdentifier("workroomDisconnect")', '같은 연결에 다른 작업 기기를 더하려면'])
      expect(settingsOnly).toContain(part);
    expect(sheet.indexOf('workroomOpenOtherSavedWorkspace')).toBeLessThan(sheet.indexOf('if !savedWorkspacesOnly {'));
    expect(sheet).toContain('.navigationTitle(savedWorkspacesOnly ? "다른 작업 공간" : "연결 설정")');
    // Person-facing words: no backend name, no claim about Home that depends on its state.
    expect(workroom).toContain('return ["포털: " + bundled.portalHost, "데이터 연결: " + bundled.supabaseHost]');
    expect(workroom).not.toContain('"Supabase 프로젝트: "');
    expect(sheet).not.toContain('Supabase');
    expect(sheet).not.toContain('작업 공간 홈에 바로 보입니다');
    expect(sheet).toContain('같은 연결에 다른 작업 기기를 더하려면 작업 공간 워크룸 탭의 「작업 기기 연결 · QR 스캔」을 쓰세요. 이미 연결된 Mac이 있으면 ‘더보기 → 연결 정보’ 안에 있습니다. 기기별 작업 권한은 해당 컴퓨터에서 관리합니다.');
  });
  // Review minor after phone wave 2 (HT-06): the request opened the saved-only sheet even when the native list was empty
  // (a race with the page's 'available', or a workspace removed meanwhile) — titled 「다른 작업 공간」 with nothing to pick.
  test('the saved-only sheet never opens, or stays, empty', () => {
    const onRequest = between(workroom, '.onChange(of: session.savedWorkspacesRequested)', '.onChange(of: session.remoteWorkRequested)');
    // The list is read again at the moment of the request, and the sheet opens only when it holds something.
    expect(onRequest).toContain('let choices = await LANWorkroomSession.alternativeWorkspaces(to: session.workspace)');
    expect(onRequest.indexOf('let choices = await')).toBeLessThan(onRequest.indexOf('guard !choices.isEmpty'));
    expect(onRequest.indexOf('guard !choices.isEmpty')).toBeLessThan(onRequest.indexOf('showingConnection = true'));
    expect(onRequest).not.toContain('if canPresentScreens, onOpenSaved != nil { savedWorkspacesOnly = true; showingConnection = true }');
    // A list that empties while the sheet is open (its own reload) says so instead of showing a bare 현재 작업 공간.
    const sheet = between(workroom, '.sheet(isPresented: $showingConnection', '.onChange(of: scenePhase)');
    const empty = between(sheet, '} else if savedWorkspacesOnly {', 'if !savedWorkspacesOnly {');
    expect(empty).toContain('Text("이 기기에 저장된 다른 작업 공간이 없습니다.")');
    expect(empty).toContain('.accessibilityIdentifier("workroomNoOtherSavedWorkspace")');
    expect(sheet.indexOf('workroomOpenOtherSavedWorkspace')).toBeLessThan(sheet.indexOf('} else if savedWorkspacesOnly {'));
  });
  // Integration review (HT-06, 2026-12-07): 'open' answered true before reading the list, so with nothing saved the sheet never
  // opened and the page's fallback (go to the Workroom, say where 연결 설정 is) never ran — the button did nothing.
  test('the page\'s open request is refused when no other saved workspace remains, so the page falls back', () => {
    const handler = between(workroom, 'private final class WorkroomSavedWorkspacesHandler', 'private final class WorkroomScreenWorkroomHandler');
    const open = between(handler, 'case "open":', 'default: return (false, nil)');
    expect(open).toContain('let choices = await LANWorkroomSession.alternativeWorkspaces(to: owner.workspace)');
    expect(open).toContain('guard owner.webView === web, owner.ended == nil, !choices.isEmpty else { return (false, nil) }');
    expect(open.indexOf('let choices = await')).toBeLessThan(open.indexOf('owner.savedWorkspacesRequested = true'));
    expect(open.indexOf('!choices.isEmpty')).toBeLessThan(open.indexOf('return (true, nil)'));
    const portal = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
    expect(portal).toContain("if (await savedWorkspaceBridge?.postMessage('open') === true) return;");
    expect(portal).toContain("setNotice('오른쪽 위 Mac 메뉴의 연결 설정에서 다른 작업 공간을 확인하세요.');");
  });
  test('the ended-LAN line is said only when one ended, and old notices clear when a workspace opens', () => {
    expect(model).toContain('notice = hadSession ? "연결을 종료했습니다.');
    expect(home).toContain('.onAppear { model.notice = nil }');
  });
  test('an older web connection is offered only when its existing store is not pending deletion', () => {
    const discover = between(workroom, '    static func alternativeWorkspaces(to workspace:', '    /// Reopen the workspace');
    expect(discover).toContain('saved.legacyWebCandidate(for: workspace)');
    expect(discover).toContain('!WorkroomStoreWipe.isPending(identifier)');
    expect(discover).toContain('WKWebsiteDataStore.allDataStoreIdentifiers.contains(identifier)');
    expect(discover).not.toContain('WKWebsiteDataStore(forIdentifier:');
    expect(discover).not.toContain('evaluateJavaScript');
    expect(discover).not.toContain('commit(');
    expect(workroom).toContain('case .web(let origin), .lan(let origin):');
    expect(workroom).toContain('return LANWorkroomSession(resuming: origin)');
  });

  test('a phone without a trusted community can keep using its direct workspace links', () => {
    const actions = read('mobile/ios/App/CommunityActionsView.swift');
    const entry = between(actions, '    var body: some View {', '    private var navigationTitle:');
    expect(entry).toContain('if ScreenCommunityAuthority.configured != nil');
    expect(entry).toContain('ScreenCommunityUnavailableSection()');
    expect(entry).toContain('if remoteWork { workspaceLinks }');
    expect(entry).not.toMatch(/actions\.(start|prepareAllFeatures)/);
    expect(actions).toContain('onOpenWorkspace(true); dismiss()');
    expect(actions).toContain('onOpenWorkspace(false); dismiss()');
    const model = read('mobile/ios/App/ScreenUnifiedEnrollment.swift');
    const startup = between(model, '    convenience init() {', '    var isWaitingForApproval:');
    expect(startup).toContain('self.init(authority: ScreenCommunityAuthority.configured, store: MobileUnifiedStore(), scoped: false)');
    expect(startup).toContain('store: MobileUnifiedStore(service: scope.keychainService), scoped: true');
    const gate = startup.indexOf('guard trustedAuthority != nil else { return }');
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(gate).toBeLessThan(startup.indexOf('store.read()'));
  });

  test('bundled workroom registration summary only exposes the three presence flags to its own main frame', () => {
    // This handler alone (to its closing brace): the web portal's app-workspace handler that follows it is checked in
    // screen-workroom-ios-connector.test.ts.
    const handler = between(workroom, 'private final class WorkroomSavedWorkspacesHandler', '\n}\n');
    expect(handler).toContain('owner.bundled != nil');
    expect(handler).toContain('message.frameInfo.isMainFrame, owner.pageOriginMatches(message.frameInfo.securityOrigin)');
    expect(handler).toContain('owner.webView === web, owner.ended == nil');
    expect(handler).toContain('var summary: [String: Any] = ["alternateWorkspace": !choices.isEmpty, "screenMacRegistered": !ScreenMacStore.load().isEmpty]');
    // 2026-12-06: whether a community enrollment is stored, only as a Bool, and only when the store could be read.
    expect(handler).toContain('if let community = MobileUnifiedEnrollment.holdsAcceptedCommunityEnrollment() { summary["communityMacPaired"] = community }');
    expect([...handler.matchAll(/summary\["(\w+)"\]\s*=/g)].map(m => m[1])).toEqual(['communityMacPaired']);
    expect(handler).not.toMatch(/fingerprint|macName|password|enrollmentId|communityId|envelope/i);
    const enrollment = read('mobile/ios/App/ScreenUnifiedEnrollment.swift');
    const presence = between(enrollment, 'static func holdsAcceptedCommunityEnrollment() -> Bool?', '\n    }\n}');
    expect(presence.indexOf('guard let authority = ScreenCommunityAuthority.configured else { return nil }')).toBeGreaterThanOrEqual(0);
    expect(presence.indexOf('ScreenCommunityAuthority.configured')).toBeLessThan(presence.indexOf('MobileUnifiedStore().read()'));
    // `accepted` is never cleared, so a phone that left (or was verified revoked) must not keep reading as connected:
    // the same `locallyLeft` gate that every community use checks first decides it, and an unreadable store is unknown.
    expect(presence).toContain('account.enrollment?.locallyLeft != true');
    expect(presence).toContain('CommunityAccessReply.verify(saved.envelope, authority: authority, now: saved.checkedAt)');
    expect(presence).toContain('reply.authorization(authority: authority, now: saved.checkedAt)');
    expect(presence).toContain('grant.body.deviceKind == .mobile && grant.body.deviceId == account.deviceID');
    expect(presence).toContain('} catch { return nil }');
    expect(read('mobile/ios/App/ScreenCommunityDevices.swift')).toContain('guard (await model.snapshot()).locallyLeft != true else { throw ScreenCommunityError.service("LOCALLY_LEFT") }');
    const legacy = read('native/screen-control/Sources/ScreenControlCore/ScreenCommunityEnrollment.swift');
    expect(between(legacy, 'public func leave() async throws {', 'public func directory(')).toContain('state.locallyLeft = true');
    expect(presence).not.toMatch(/LAContext|transport|request\(|evaluatePolicy|signer|SecItem(?:Add|Delete|Update)/);
  });
});

describe('smaller shell fixes', () => {
  test('camera permission already given to the app is not asked again by WebKit', () => {
    const media = between(workroom, 'requestMediaCapturePermissionFor origin: WKSecurityOrigin', '/// Resumes once');
    expect(media).toContain('if type == .camera, AVCaptureDevice.authorizationStatus(for: .video) == .authorized {');
  });
  test('a reclaimed page reloads by itself, bounded, before any failure screen', () => {
    const terminated = between(workroom, 'func webViewWebContentProcessDidTerminate', 'createWebViewWith configuration');
    expect(terminated).toContain('WorkroomContentRecovery.mayReload(lastReload: lastContentReload, now: now)');
    expect(terminated).toContain('reloadAfterContentProcess()');
    expect(terminated).toContain('failureIsContentProcess = true');
    expect(workroom).toContain('if phase == .active { session.foreground() }');
  });
  // Review 2026-10-16: the first termination of a page that never loaded used the "repeatedly … same connection" text.
  test('the content-process failure text depends on whether the page had loaded', () => {
    expect(workroom).toContain('WorkroomContentRecovery.failureMessage(loaded: hasLoadedDocument)');
  });
  // Review 2026-10-16: the automatic reload skipped what end(.failed) used to release, so a confirm shown before the app switch
  // stayed over the reloaded page (and blocked its dialogs), and a sign-in in flight answered a page that no longer waited.
  test('a reload after a reclaimed process first lets go of what the dead page held', () => {
    const terminated = between(workroom, 'func webViewWebContentProcessDidTerminate', 'createWebViewWith configuration');
    const release = 'releaseDocumentBoundState(signInNotice: WorkroomContentRecovery.signInCancelledMessage)';
    expect(terminated).toContain(release);
    expect(terminated.indexOf(release)).toBeLessThan(terminated.indexOf('reloadAfterContentProcess()'));
    expect(terminated.indexOf(release)).toBeLessThan(terminated.indexOf('contentReloadPending = true'));
    const helper = between(workroom, '    private func releaseDocumentBoundState(', '    fileprivate func receiveOAuth');
    for (const step of ['completeJavaScriptDialog(dialog.id, response: nil)', 'resetVocShare()', 'authenticationSession?.cancel()',
      'authenticationAttempt = nil', 'authenticationTimeout?.cancel()', 'authenticationIssue = signInNotice']) expect(helper).toContain(step);
    // end() keeps releasing the same things, through the same helper.
    expect(between(workroom, '    func end(_ reason: EndReason) {', '    private func releaseDocumentBoundState(')).toContain('releaseDocumentBoundState(signInNotice: nil)');
  });
  test('connection settings name the portal and the Supabase project, not the internal page origin', () => {
    expect(workroom).toContain('ForEach(session.connectionSummary, id: \\.self)');
    expect(workroom).not.toContain('Text(session.origin)');
  });
  test('a self-hosted Supabase project is served and signed in to, and a refused sign-in answers at once', () => {
    expect(scheme).toContain('data = Data(config.servedHTML(page).utf8)');
    expect(workroom).toContain('NativeOAuthRequest(authorizationURL: url, state: state, projectHost: bundled?.supabaseHost)');
    const refused = between(workroom, 'projectHost: bundled?.supabaseHost) else {', '        guard authenticationSession == nil');
    expect(refused).toContain('publishOAuth(state: state, code: nil)');
  });
  test('every build of the app compiles the new file', () => {
    const project = read('mobile/ios/AgentsToZMobile.xcodeproj/project.pbxproj');
    expect(project).toContain('path = "WorkroomStoreWipe.swift"');
    expect(project).toMatch(/PBXSourcesBuildPhase;[^}]*D40000000000000000000002/);
    // The fixtures share one compile list (mobile/ios/scripts/workroomFixtureCompile.ts, tests/ios-workroom-fixture-compile.test.ts).
    expect(read('mobile/ios/scripts/workroomFixtureCompile.ts')).toContain("'mobile/ios/App/WorkroomStoreWipe.swift'");
    for (const script of ['mobile/ios/scripts/check-workroom.ts', 'mobile/ios/scripts/check-common-memory-device.ts']) {
      expect(read(script)).toContain("from './workroomFixtureCompile'");
    }
  });
});

// A tapped Screen safety notification (build 4048, iPhone 13). Its stop choices were a confirmationDialog and a sheet on
// the app's root view, under the workspace's full-screen cover — the app's resting state. With the workspace open, SwiftUI
// closed the workspace to show the dialog (the page and its draft were thrown away); with the dialog up first, the
// workspace resuming on the active pass dismissed it and the binding cleared the tap for good. The viewer and the
// 「Mac 화면」 sheet are further presentations of that same root. Push needs a real device, so this pins the structure.
describe('a tapped Screen notification offers its stops above whatever the app is showing', () => {
  const stop = read('mobile/ios/App/ScreenRemoteStopMenu.swift');
  const app = read('mobile/ios/App/AgentsToZMobileApp.swift');
  const rootHook = between(stop, 'private struct ScreenPushTapPresenter: ViewModifier {', 'final class ScreenPushTapWindow {');
  const tapWindow = between(stop, 'final class ScreenPushTapWindow {', 'private struct ScreenPushTapChoices: View {');
  const choices = between(stop, 'private struct ScreenPushTapChoices: View {', '    static func title(_ tapped: TappedScreenEvent) -> String {');

  test('the root view only watches for the tap: it presents no dialog and no sheet of its own', () => {
    expect(app).toContain('RemoteHomeView().screenPushTaps()');
    expect(stop).toContain('func screenPushTaps() -> some View { modifier(ScreenPushTapPresenter()) }');
    for (const presentation of ['.confirmationDialog(', '.sheet(', '.alert(', '.fullScreenCover(', '.screenRemoteStop(']) expect(rootHook).not.toContain(presentation);
    // The tap is raised when it arrives, at the first render after a cold launch, and once a scene is in front.
    expect(rootHook).toContain('.onChange(of: center.tapped?.id, initial: true) { _, id in');
    expect(rootHook).toContain('if id != nil { ScreenPushTapWindow.shared.show() }');
    expect(rootHook).toContain('if phase == .active, center.tapped != nil { ScreenPushTapWindow.shared.show() }');
  });

  test('the choices live in a window of their own, above the app window and outside its presentations', () => {
    expect(tapWindow).toContain('guard window == nil, ScreenPushCenter.shared.tapped != nil, let scene = Self.scene else { return }');
    expect(tapWindow).toContain('PassThroughWindow(windowScene: scene)');
    expect(tapWindow).toContain('window.windowLevel = .alert');
    expect(tapWindow).toContain('UIHostingController(rootView: ScreenPushTapChoices(finished:');
    // Nothing here walks the app window's presented controllers or closes a cover to make room.
    for (const word of ['presentedViewController', 'isKeyWindow', 'makeKey', 'dismiss(']) expect(tapWindow).not.toContain(word);
    // The keyboard is drawn above every app window; it is put away without touching what was typed.
    expect(tapWindow).toContain('UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)');
  });

  test('that window never takes the key window or a touch that is not on the dialog or the sheet', () => {
    const pass = tapWindow.slice(tapWindow.indexOf('private final class PassThroughWindow: UIWindow {'));
    expect(pass).toContain('override var canBecomeKey: Bool { false }');
    expect(pass).toContain('guard let hit = super.hitTest(point, with: event) else { return nil }');
    expect(pass).toContain('if let root = rootViewController?.view, hit.isDescendant(of: root) { return nil }');
    expect(tapWindow).toContain('host.view.backgroundColor = .clear');
    expect(tapWindow).toContain('window.backgroundColor = .clear');
  });

  test('the same four choices, each stop behind Face ID in the progress sheet, and the window goes when nothing is left', () => {
    for (const label of ['"지금 끊기 · \\(BiometricApproval.methodName)"', '해지 · \\(BiometricApproval.methodName)"', '"화면 제어 전체 끄기 · \\(BiometricApproval.methodName)"', '"괜찮아요", role: .cancel']) {
      expect(choices).toContain(label);
    }
    // A choice is a confirmed request for the progress sheet; nothing is sent from the dialog itself.
    expect(choices).toContain('request = ScreenRemoteStopRequest(mac: tapped.mac, action: action, confirmed: true)');
    expect(choices).not.toContain('ScreenPushCenter.shared.send(');
    expect(stop.match(/await ScreenPushCenter\.shared\.send\(request\.action, to: request\.mac\)/g)).toHaveLength(1);
    // The window stays through the gap between the dialog and the sheet, and for a tap that arrives while it closes.
    expect(choices).toContain('private var idle: Bool { center.tapped == nil && !stopping }');
    expect(choices.indexOf('stopping = true')).toBeLessThan(choices.indexOf('center.tapped = nil\n        request ='));
    expect(choices).toContain('.screenRemoteStop($request) { stopping = false }');
    expect(stop).toContain('.sheet(item: $running, onDismiss: finished) { pending in');
    expect(choices).toContain('guard idle, (try? await Task.sleep(for: .milliseconds(450))) != nil, center.tapped == nil, !stopping else { return }');
  });

  test('the device checklist asks for the cases only a real phone can show', () => {
    const checklist = read('mobile/ios/DEVICE-CHECKLIST.md');
    expect(checklist).toContain('선택창은 앱이 보여 주던 화면 **위에** 뜬다');
    for (const state of ['워크스페이스가 열려 있을 때', '「Mac 화면」 시트가 열려 있을 때', 'Mac 뷰어를 보고 있을 때', '앱을 완전히 끄고 알림으로 열어도']) expect(checklist).toContain(state);
  });

  // Review 2026-12-08: the row above stops at the dialog and 「괜찮아요」. Face ID and the send happen only in the
  // progress sheet, which was blocked exactly as the dialog was, and that sheet in a window that is never the key
  // window, the `stopping` flag and the sheet's `onDismiss` have run on no device. A tester starting from the home
  // screen passes the older 「지금 끊기」 rows without touching any of it.
  const rowStarting = (checklist: string, start: string) => checklist.split('\n').find((line) => line.startsWith(`| ${start}`)) ?? '';

  test('the checklist has a stop chosen over the open workspace and its sheet carried through to 「닫기」', () => {
    const checklist = read('mobile/ios/DEVICE-CHECKLIST.md');
    const push = read('mobile/ios/App/ScreenPushRegistration.swift');
    const row = rowStarting(checklist, '선택창에서 고른 끊기를 **끝까지** 한다');
    for (const place of ['워크스페이스가 열려 있을 때', '「Mac 화면」 시트가 열려 있을 때', '홈 화면에서만 해 보면 이 줄은 통과가 아님']) expect(row).toContain(place);
    // Every step is one the app really shows, in the order it shows them: a choice from the notification is already
    // confirmed, so there is no second dialog; the sheet asks for Face ID, sends, and shows the Mac's answer.
    const steps = ['「지금 끊기」', '확인창을 다시 묻지 않고', '「기기 인증으로 승인해 주세요.」', 'Face ID', '「Mac의 답을 기다리는 중…」', '「Mac이 연결을 끊었습니다.」', '「닫기」'];
    const positions = steps.map((step) => row.indexOf(step));
    expect(positions.every((at) => at >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    for (const shown of ['기기 인증으로 승인해 주세요.', 'Mac의 답을 기다리는 중…', 'Mac이 연결을 끊었습니다.', '취소했습니다.']) expect(push).toContain(`"${shown}`);
    expect(stop).toContain('Button(phase.isFinished ? "닫기" : "기다리지 않고 닫기") { dismiss() }');
    expect(stop.indexOf('phase(.approving)')).toBe(-1);
    const send = between(push, '    func send(_ action: RemoteStopAction, to mac: SavedScreenMac', '    static func title(of action: RemoteStopAction) -> String {');
    expect(send.indexOf('phase(.approving)')).toBeGreaterThan(-1);
    expect(send.indexOf('phase(.approving)')).toBeLessThan(send.indexOf('FaceIDApprovedSigner.approve('));
    expect(send.indexOf('FaceIDApprovedSigner.approve(')).toBeLessThan(send.indexOf('phase(.waiting)'));
    // What must still be there afterwards, and the other ways out of the sheet.
    for (const after of ['워크스페이스·시트가 닫히지 않고 그대로 있고', '화면 어디든 눌리며', '글자칸에 다시 입력됨', '「‘A’ 해지」', '「화면 제어 전체 끄기」', 'Face ID 취소', '「기다리지 않고 닫기」']) expect(row).toContain(after);
    // A stop also ends that Mac's Screen-registered Workroom; the row says so, so a cut connection is not read as the
    // window closing the workspace.
    expect(row).toContain('화면은 남고 연결만 끊긴 것으로 바뀌면 정상');
    expect(read('docs/claude/screen-workroom.md')).toContain('| 지금 끊기(endSession) |');
    // The older rows now say where they start, so they are not mistaken for this one.
    expect(rowStarting(checklist, 'Mac 행 길게 누르기 메뉴(홈 화면, 또는 워크스페이스의 「Mac 화면」 시트)의 「지금 끊기」: 확인창 → Face ID')).not.toBe('');
  });

  test('the checklist says what the viewer underneath does when the stop\'s Face ID is quick and when it is not', () => {
    const checklist = read('mobile/ios/DEVICE-CHECKLIST.md');
    const viewer = read('mobile/ios/App/ScreenViewerView.swift');
    const lifecycle = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenViewerLifecycle.swift');
    // The viewer bounds any inactive scene it did not ask for itself; the stop's Face ID is one. The seconds in the
    // checklist are the lifecycle's own.
    const seconds = /public static let graceSeconds: Double = (\d+)\n/.exec(lifecycle)?.[1];
    expect(seconds).toBeDefined();
    expect(viewer).toContain('.onChange(of: scenePhase) { _, phase in apply(lifecycle.sceneChanged(to: .init(phase))) }');
    expect(viewer).toContain('try? await Task.sleep(for: .seconds(ScreenViewerLifecycle.graceSeconds))');
    expect(lifecycle).toContain('return authenticating ? .none : armGrace()');
    expect(stop).not.toContain('authenticationStarted');
    const quick = rowStarting(checklist, `Mac 뷰어를 보고 있을 때 선택창의 「지금 끊기」, Face ID를 ${seconds}초 안에 마침`);
    for (const expected of ['진행 시트가 뷰어 **위에** 뜬 채 뷰어가 뒤에 남고', '조작이 Mac에 닿음', '「Mac이 연결을 끝냈습니다.」로 닫히는 것이 정상']) expect(quick).toContain(expected);
    expect(viewer).toContain('"Mac이 연결을 끝냈습니다."');
    const slow = rowStarting(checklist, `같은 자리에서 Face ID가 ${seconds}초를 넘김`);
    for (const expected of ['뷰어가 Mac의 답보다 먼저 닫히고', '`ScreenViewerLifecycle.graceSeconds`', '고장이 아님', '끊기는 그대로 이어져 진행 시트가 남고']) expect(slow).toContain(expected);
    expect(checklist.indexOf(quick)).toBeLessThan(checklist.indexOf(slow));
  });

  test('the checklist covers the keyboard and the status bar, which sit outside the app\'s own window', () => {
    const checklist = read('mobile/ios/DEVICE-CHECKLIST.md');
    const viewer = read('mobile/ios/App/ScreenViewerView.swift');
    const keyboard = rowStarting(checklist, '키보드: 워크스페이스 글자칸에 쓰는 중');
    for (const expected of ['키보드가 내려가고', '선택창이 키보드에 가리지 않으며', '쓰던 글은 칸에 남음', '키보드가 다시 올라오고 입력됨', 'Mac 뷰어의 키보드 입력줄에서도 같고', '친 글자가 Mac에 닿음']) expect(keyboard).toContain(expected);
    // The viewer hides the status bar and can be held sideways; a second window with a root controller of its own is
    // what could bring the bar back or turn the picture.
    expect(viewer).toContain('.statusBarHidden()');
    expect(viewer).toContain('.persistentSystemOverlays(.hidden)');
    expect(read('mobile/ios/App/Info.plist')).toContain('UIInterfaceOrientationLandscapeLeft');
    const bar = rowStarting(checklist, '상태 막대·방향: Mac 뷰어');
    for (const expected of ['상태 막대가 뷰어 위에 나타나지 않음', '닫힌 뒤에도 남으면 실패', '선택창·시트도 가로로 뜨고 뷰어가 세로로 돌아가지 않음', '워크스페이스에서는 상태 막대의 글자색이 뜨기 전과 같음']) expect(bar).toContain(expected);
  });
});

// AgentsToZ Screen viewer (mobile/ios/App/ScreenViewerView.swift), review 2026-10-25. The viewer cannot be opened in the
// simulator (App Attest, Face ID), so this pins the layout that keeps the Mac's own signals out of the picture.
describe('AgentsToZ Screen: the Mac\'s signals sit outside its picture, and turning off says what it does', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  const body = between(viewer, '    private var screenContent: some View {', '    private var runningContent: some View {');
  const band = between(viewer, '    private var macSignalBand: some View {', '    private var toolbar: some View {');
  const lockText = 'Mac이 잠겨 있습니다. 보안 입력 중에는 원격 조작이 제한될 수 있습니다.';
  const pauseText = 'Mac에서 조작을 잠시 멈췄습니다. Mac의 입력·권한 상태를 확인하세요.';
  // Before: both banners floated in the toolbar's overlay over a full-screen picture, so in landscape (an iPhone with a
  // 16:10 Mac) and at any zoom a fake lock strip drawn by a process on the Mac showed where the real banner would.
  test('the lock and pause banners are a band above the picture, never an overlay on it', () => {
    expect(band).toContain(lockText);
    expect(band).toContain(pauseText);
    expect(band).toContain("reason.viewerMessage");
    expect(viewer.split(lockText).length - 1).toBe(1);
    expect(viewer.split(pauseText).length - 1).toBe(1);
    const overlays = body.split('.overlay(').slice(1);
    expect(overlays.length).toBeGreaterThan(0);
    for (const overlay of overlays) {
      for (const word of ['macSignalBand', 'macState.locked', 'macState.inputPaused', lockText, pauseText]) expect(overlay).not.toContain(word);
    }
  });
  test('the band and the picture are stacked, so the picture is laid out below the band', () => {
    const stack = body.indexOf('VStack(spacing: 0) {');
    expect(stack).toBeGreaterThan(-1);
    expect(body.indexOf('macSignalBand')).toBeGreaterThan(stack);
    expect(body.indexOf('ScreenSurface(')).toBeGreaterThan(body.indexOf('macSignalBand'));
    // A zoomed picture is wider than its surface; the surface cuts it off at its own edges.
    expect(between(viewer, '        init(hosted: CALayer) {', '        required init?(coder: NSCoder)')).toContain('clipsToBounds = true');
  });
  test('an authenticated Mac that is locked before the first frame does not offer password entry', () => {
    expect(viewer).toContain('!ended && connectionPhase == .firstFrame && macState.locked == true');
    const passwordAction = between(viewer, 'Button { show(.password) }', 'Button { show(.keyboard) }');
    expect(passwordAction).toContain('.disabled(model.waitingForRemoteUnlock)');
    // The white toolbar does not dim a disabled button by itself: the key looked live and did nothing (build 4048).
    expect(passwordAction).toContain('.opacity(model.waitingForRemoteUnlock ? 0.4 : 1)');
    // Before: the sentence promised 「이 화면에서 잠금 암호를 보내거나」 while the unlock card stayed hidden behind this very
    // status, the key was disabled, and the Mac answers every password with `.blocked` until it is unlocked there.
    const waiting = between(viewer, 'case .macLocked where connectionPhase == .firstFrame:', 'case .macUnlocked where connectionPhase == .firstFrame:');
    expect(waiting).toContain('Mac에서 계정 인증을 완료하면 이 연결에서 화면과 허용된 조작이 열립니다.');
    expect(waiting).toContain('3분 안에 완료하지 않으면 이 연결은 끝납니다.');
    expect(viewer).not.toContain('이 화면에서 잠금 암호를 보내');
    // The limit the sentence names is the viewer's own wait for a locked Mac's first picture, and the Mac's refusal is real.
    expect(read('native/screen-control/Sources/ScreenControlCore/Viewer.swift')).toContain('value.state == .locked ? .seconds(180) : firstFrameTimeout');
    const pump = read('native/screen-control/Sources/ScreenControlCore/VideoPump.swift');
    expect(between(pump, 'if features.captureReady(), let receiver {', 'case .file:')).toContain('ControlMessage.textAndReturnResult(id: id, .blocked)');
    // The card that does take the password belongs to a Mac that locks during a live session: no status is showing then.
    expect(viewer).toContain('endedStatus == nil && model.macState.locked == true && model.sessionControls == true && model.unlockPhase != .unlocked');
  });
  test('even without lock or pause, a neutral app-owned slot excludes all Mac pixels', () => {
    expect(band.replace('private var macSignalBand: some View {', '').trimStart()).toMatch(/^VStack\(spacing: 0\) \{/);
    expect(band).toContain('.frame(minHeight: 44)');
    expect(band).toContain('Mac은 잠겨 있지 않습니다.');
    expect(band).toContain('Mac 잠김 상태를 확인하지 못했습니다.');
    const picture = between(body, '            ZStack {', '            // The phone');
    expect(picture).not.toContain('.ignoresSafeArea()');
    expect(picture).toContain('.clipped()');
  });
  test('turning off from the phone says screen control goes off and the Mac app stays in the menu bar', () => {
    const message = between(viewer, '.confirmationDialog("\\(mac.macName)의 화면 제어를 끌까요?"', '    /// Leaving the foreground ends the session at once');
    expect(message).not.toContain('AgentsToZ Screen이 꺼지고');
    expect(message).toContain('Mac의 화면 제어가 꺼지고 이 연결도 끝납니다.');
    expect(message).toContain('메뉴 막대');
  });
  // Before (build 4048): every community (Cloudflare) session offered the destructive item and its confirmation, and the
  // request was refused before any Face ID, leaving only a four-second hint after 「…꺼지고 이 연결도 끝납니다」.
  test('a community session does not offer a turn-off it always refuses; it says where to turn it off', () => {
    expect(viewer).toContain('var canTurnOffFromPhone: Bool { commonUse == nil && sessionControls == true }');
    const more = between(viewer, 'Picker("디스플레이", selection:', '.accessibilityLabel("더 보기")');
    const offered = between(more, 'if model.canTurnOffFromPhone {', '} else {');
    expect(offered).toContain('Button(role: .destructive) { confirmingTurnOff = true }');
    // The only way into the confirmation is that gated item.
    expect(viewer.split('confirmingTurnOff = true').length - 1).toBe(1);
    const unavailable = more.slice(more.indexOf('} else {'));
    expect(unavailable).toContain('Text("공통 화면 연결에서는 Mac에서 직접 끕니다")');
    expect(unavailable).toContain('.disabled(true)');
    expect(unavailable).not.toContain('confirmingTurnOff');
    // The refusal itself stays, ahead of Face ID, as the second line of defence.
    const handler = between(viewer, '    func turnOffScreenControl(macName: String', '    /// Ends this session.');
    expect(handler.indexOf('if commonUse != nil { return')).toBeGreaterThan(-1);
    expect(handler.indexOf('if commonUse != nil { return')).toBeLessThan(handler.indexOf('withBiometrics(.sessionControl)'));
    // Every community connection sets it, so the gate holds for the whole session.
    expect(between(viewer, '    private func connectCommunity(', '    func send(_ event: InputEvent) {')).toContain('commonUse = center.unified.useSession');
  });
});

// The phone's AZ browser (MobileAZBrowser.swift) had no WKUIDelegate: a page's confirm() answered false, prompt() null,
// alert() nothing and window.open() no window, with no notice, so 「삭제」·「로그아웃」 confirmations and 「… 계정으로 로그인」
// popups on ordinary sites did nothing (button audit, 2026-12-08). Source contract, as above; WebKit's own behaviour needs
// a device (mobile/ios/DEVICE-CHECKLIST.md).
describe('AZ 브라우저: a page\'s dialogs and popups reach the person', () => {
  const browser = read('mobile/ios/App/MobileAZBrowser.swift');
  const tab = between(browser, 'private final class PhoneBrowserTab:', '\nprivate struct PhoneBrowserPage');
  const method = (head: string) => between(tab, head, '\n    }\n');

  test('the tab is its web view\'s UI delegate', () => {
    expect(browser).toContain('private final class PhoneBrowserTab: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {');
    expect(tab).toContain('view.uiDelegate = self');
  });

  test('alert, confirm and prompt each show a dialog and answer with what the person chose', () => {
    expect(method('runJavaScriptAlertPanelWithMessage')).toContain('presentPageDialog(.alert, message: message, frame: frame) { _ in completionHandler() }');
    expect(method('runJavaScriptConfirmPanelWithMessage')).toContain('presentPageDialog(.confirm, message: message, frame: frame) { completionHandler($0 != nil) }');
    expect(method('runJavaScriptTextInputPanelWithPrompt')).toContain('presentPageDialog(.prompt, message: prompt, defaultText: defaultText, frame: frame, completion: completionHandler)');
    const present = method('private func presentPageDialog(');
    // Cancel answers nil (confirm false, prompt null); 「확인」 answers a value (confirm true, the typed text).
    expect(present).toContain('UIAlertAction(title: "취소", style: .cancel)');
    expect(present).toContain('Self.settle(answer, kind == .prompt ? alert?.textFields?.first?.text ?? "" : "", after: alert)');
    expect(present).toContain('presenter.present(alert, animated: true)');
  });

  test('the dialog names the site that asked, never the app, and only for the tab on screen', () => {
    const present = method('private func presentPageDialog(');
    expect(present).toContain('let site = frame.securityOrigin.host');
    expect(present).toContain('UIAlertController(title: "\\(site) 페이지의 메시지"');
    expect(present).toContain('!site.isEmpty, let root = view.window?.rootViewController else {');
    expect(present).toContain('guard !(presenter is UIAlertController), !presenter.isBeingDismissed else { return answer.finish(nil) }');
    expect(present).toContain('String(message.prefix(Self.dialogTextLimit))');
  });

  test('every dialog is answered exactly once, whatever takes it away', () => {
    // WebKit raises when a dialog's completion handler is dropped unanswered.
    const answer = between(browser, 'private final class PhoneBrowserDialogAnswer {', '\n}\n');
    expect(answer).toContain('let reply = self.reply\n        self.reply = nil\n        reply?(value)');
    const present = method('private func presentPageDialog(');
    // Each early return answers, and nothing in the function returns without one.
    expect(present.match(/return answer\.finish\(nil\)/g)).toHaveLength(2);
    expect(present.replace(/return answer\.finish\(nil\)/g, '')).not.toMatch(/\breturn\b/);
    // The tab leaving the screen and the page's process ending both answer as cancelled.
    expect(method('func detach(from container: UIView)')).toContain('closePageDialog()');
    expect(method('func webViewWebContentProcessDidTerminate(')).toContain('closePageDialog()');
    expect(method('private func closePageDialog()')).toContain('open.answer.finish(nil)');
    // A tap answers after the alert has gone (a confirm followed at once by a prompt), and shortly after in any case.
    const settle = method('private static func settle(');
    expect(settle).toContain('alert.dismiss(animated: false) { answer.finish(value) }');
    expect(settle).toContain('try? await Task.sleep(for: .milliseconds(600))');
  });

  test('a page that asks in a loop can be told to stop, until the next page', () => {
    const present = method('private func presentPageDialog(');
    expect(present).toContain('if pageDialogCount >= Self.dialogsBeforeMuteOffer {');
    expect(present).toContain('UIAlertAction(title: "이 페이지의 대화상자 그만 보기", style: .destructive)');
    expect(present).toContain('guard !pageDialogsMuted, pageDialog == nil,');
    const commit = method('func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!)');
    expect(commit).toContain('pageDialogCount = 0');
    expect(commit).toContain('pageDialogsMuted = false');
  });

  test('a popup opens in the same tab when it is an HTTPS page, and the tab says when it cannot', () => {
    const popup = method('createWebViewWith configuration: WKWebViewConfiguration');
    expect(popup).toContain('if let url = navigationAction.request.url, AZBrowserNavigation.permits(url) {');
    expect(popup).toContain('webView.load(navigationAction.request)');
    expect(popup).toContain('notice = "이 페이지가 새 창을 열려고 했지만, AZ 브라우저는 새 창을 열지 않아 열지 못했습니다."');
    // Never a second web view: every path returns nil.
    expect(popup.match(/return nil/g)).toHaveLength(2);
    expect(popup).not.toContain('WKWebView(');
  });
});

// A 「폰 연결 링크」 or a community-phone invite tapped in KakaoTalk/Messages that fails validation (garbled, or an invite older
// than its 120 s) wrote its reason only to the first screen's notice. Under an open workspace nobody saw it; with a saved
// workspace the resuming cover cleared it unread (button audit D7, 2026-12-08). Source contract, as above.
describe('a link the app was opened with that it cannot use is said where the person is looking', () => {
  const handler = between(home, '.onOpenURL { url in', '.task(id: scenePhase)');
  const reject = between(home, '    private func rejectOpenedLink() {', '\n    }\n');

  test('both kinds of opened link report a failure, not only a success', () => {
    expect(handler).toContain('if url.scheme == "agentstoz", url.host == "community-phone" { return reviewPhoneInvite(url.absoluteString, opened: true) }');
    // An opened link names itself, not 「복사한 내용」 (device loop 2026-12-21: no paste happened).
    expect(handler).toContain('guard let link = parseConnectLink(url.absoluteString, source: .opened) else { return rejectOpenedLink() }');
    const invite = between(home, '    private func reviewPhoneInvite(_ text: String, opened: Bool = false) {', '    /// The iPhone Camera read');
    expect(invite).toContain('model.notice = MobileScreenCommunity.describePhoneInvite(error)\n            if opened { rejectOpenedLink() }');
    // The scanner and the address field keep their own path: their notice is on the screen the person is on.
    expect(between(home, '    private func review(_ value: String', '\n    }\n')).toContain('return reviewPhoneInvite(value) }');
  });

  test('inside an open workspace it is an alert there, and no stale line is left on the first screen', () => {
    expect(reject).toContain('if let session = workroom {\n            model.notice = nil\n            session.openedLinkIssue = reason');
    expect(workroom).toContain('@Published var openedLinkIssue: String?');
    const alert = between(workroom, '.alert("이 링크는 열 수 없습니다"', '} message: { Text(session.openedLinkIssue ?? "") }');
    expect(alert).toContain('isPresented: Binding(get: { session.openedLinkIssue != nil }, set: { if !$0 { session.openedLinkIssue = nil } })');
    expect(alert).toContain('Button("확인") { session.openedLinkIssue = nil }');
  });

  test('with no workspace open it is an alert that holds the saved workspace back until it is answered', () => {
    expect(reject).toContain('} else {\n            rejectedLink = reason');
    const alert = between(home, '.alert("이 링크는 열 수 없습니다"', '} message: { Text(rejectedLink ?? "") }');
    expect(alert).toContain('Button("확인") { rejectedLink = nil; model.notice = nil; resumeIfIdle() }');
    // Neither coming back to the app nor a closing sheet reopens the workspace over the alert (its cover clears the notice).
    const activePass = between(home, 'if scenePhase == .active {', '.onChange(of: ScreenPushCenter.shared.liveReport?.report)');
    expect(activePass).toContain('rejectedLink == nil, rejectedScan == nil, !screenRegistrationPending, let resumed = LANWorkroomSession.resumeSaved()');
    expect(between(home, 'private func resumeIfIdle()', '/// A tapped Workroom notice, routed once')).toContain('connectLink == nil, rejectedLink == nil, rejectedScan == nil,');
    expect(between(home, 'private var workroomTapBlockingUI: Bool {', '\n    }\n')).toContain('rejectedLink != nil');
    // Leaving the app drops it with the other reviews of that visit.
    expect(between(home, 'if scenePhase == .background {', 'workroom?.end(.background)')).toContain('rejectedLink = nil');
  });
});

// Pull to refresh on the first screen called only `RemoteModel.refresh`, which returns at once without the same-Wi-Fi
// project list that nothing in the app opens any more: a spinner, and no row changed (button audit D8, 2026-12-08).
describe('pull to refresh on the first screen reloads the rows it shows', () => {
  const refresh = between(home, '    private func refreshHome() async {', '\n    }\n');

  test('the gesture is the screen\'s own refresh, and the old list is refreshed only when there is one', () => {
    expect(home).toContain('.refreshable { await refreshHome() }');
    expect(home).not.toContain('.refreshable { await model.refresh() }');
    expect(refresh).toContain('if model.snapshot != nil { await model.refresh() }');
    expect(model).toContain('guard !busy, snapshot != nil else { return }');
  });

  test('the QR-registered Macs are read again from this device', () => {
    // The section loads them when it appears; a new identity makes it appear again.
    expect(home).toContain('ScreenMacsSection(scannedInvite: $screenInvite, registrationOpen: $screenRegistrationOpen, otherQR: { pendingSectionScan = $0 })\n                    .id(screenMacsReload)');
    expect(refresh).toContain('if !screenRegistrationPending { screenMacsReload &+= 1 }');
    expect(read('mobile/ios/App/ScreenMacsSection.swift')).toMatch(/\.onAppear \{\n\s+macs = ScreenMacStore\.load/);
  });

  test('a phone in a community asks for its Macs again, under the polling\'s own condition, and waits for the answer', () => {
    expect(refresh).toContain('guard ScreenCommunityAuthority.configured != nil, !community.busy, !community.unified.busy,');
    expect(refresh).toContain('let saved = try? MobileCommunityStore.read(),');
    expect(refresh).toContain('saved.enrollment?.automaticRefreshInterval() != nil || community.unified.hasEnrollmentPlan else { return }');
    expect(refresh).toContain('await community.refresh()');
    // The same condition the list's polling starts under: a phone that never asked to join is not touched.
    expect(read('mobile/ios/App/ScreenCommunityDevices.swift')).toContain('let saved = try? MobileCommunityStore.read(), (saved.enrollment?.automaticRefreshInterval() != nil || unified.hasEnrollmentPlan) else { return }');
  });
});
