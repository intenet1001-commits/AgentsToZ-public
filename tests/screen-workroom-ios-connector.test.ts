// The Screen-registered Workroom on the iPhone (design §4.5, C9). The app target is compiled by the simulator build, not by
// bun; its pure rules are AgentsToZCore's ScreenWorkroomBridge (checked by `bun run test:ios`). This file keeps the native
// names, codes and reasons equal to the TypeScript bridge contract (b) and pins how the app wires them: the bridge only on
// the bundled origin, the Mac's signature checked and the precheck answered before Face ID, biometrics only, no Origin
// header, and the resume token never leaving native memory.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SCREEN_WORKROOM_BRIDGE_ERROR_CODES, SCREEN_WORKROOM_BRIDGE_FLAG, SCREEN_WORKROOM_BRIDGE_NAME, SCREEN_WORKROOM_DISCOVERY,
  SCREEN_WORKROOM_OPEN_FAILURES,
} from '../src/screenWorkroomDirectContracts';
import { SCREEN_WORKROOM_OPEN_EVENT } from '../src/remoteControlScreenDirectTransport';
import { SCREEN_WORKROOM_DIRECT_LIMITS } from '../src/screenWorkroomDirectProtocol';
import { WORKROOM_FIXTURE_APP_SOURCES } from '../mobile/ios/scripts/workroomFixtureCompile';

const root = join(import.meta.dir, '..');
const read = (path: string) => existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '';
const bridge = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomBridge.swift');
const connector = read('mobile/ios/App/ScreenWorkroomConnector.swift');
const workroom = read('mobile/ios/App/LANWorkroomView.swift');
const section = read('mobile/ios/App/ScreenMacsSection.swift');
const home = read('mobile/ios/App/RemoteHomeView.swift');
const viewer = read('native/screen-control/Sources/ScreenControlCore/Viewer.swift');
const plist = read('mobile/ios/App/Info.plist');
const stopMenu = read('mobile/ios/App/ScreenRemoteStopMenu.swift');
const pbx = read('mobile/ios/AgentsToZMobile.xcodeproj/project.pbxproj');
const portal = read('src/remote-control-portal-main.tsx');
const direct = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomDirect.swift');
const contractsSource = read('src/screenWorkroomDirectContracts.ts');
const between = (text: string, start: string, end: string) => {
  const at = text.indexOf(start);
  return at < 0 ? '' : text.slice(at, text.indexOf(end, at + start.length));
};
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const swiftLet = (text: string, name: string) => text.match(new RegExp(`static let ${name} = "([^"]*)"`))?.[1];

/** `case a = "x", b, c = "y"` lines of one Swift enum, as raw values in declaration order. */
function swiftRawValues(text: string, enumHead: string): string[] {
  const body = between(text, enumHead, '\n    }');
  return body.split('\n').filter(line => line.trim().startsWith('case ')).flatMap(line => line.trim().slice(5).split(',').map(part => {
    const [name, raw] = part.split('=').map(piece => piece.trim());
    return raw ? JSON.parse(raw) as string : name!;
  }));
}

describe('the native bridge speaks contract (b) exactly', () => {
  test('name, document-start flag and the open event', () => {
    expect(swiftLet(bridge, 'name')).toBe(SCREEN_WORKROOM_BRIDGE_NAME);
    expect(swiftLet(bridge, 'flag')).toBe(SCREEN_WORKROOM_BRIDGE_FLAG);
    expect(swiftLet(bridge, 'flagScript')).toBe(`Object.defineProperty(window,'${SCREEN_WORKROOM_BRIDGE_FLAG}',{value:true,writable:false});`);
    expect(swiftLet(bridge, 'openEvent')).toBe(SCREEN_WORKROOM_OPEN_EVENT);
    expect(SCREEN_WORKROOM_OPEN_EVENT).toBe('agentstoz-open-screen-workroom');
  });

  test('every error code the page reads', () => {
    for (const [key, code] of Object.entries(SCREEN_WORKROOM_BRIDGE_ERROR_CODES)) expect(swiftLet(between(bridge, 'public enum ErrorCode', '\n    }'), key)).toBe(code);
  });

  test('open failures and discovery values, in the same order', () => {
    expect(swiftRawValues(bridge, 'public enum OpenFailure')).toEqual([...SCREEN_WORKROOM_OPEN_FAILURES]);
    expect(swiftRawValues(bridge, 'public enum Discovery')).toEqual([...SCREEN_WORKROOM_DISCOVERY]);
  });

  test('at most 16 Macs, names within the page parser\'s 80 UTF-16 units', () => {
    expect(bridge).toContain('public static let maxMacs = 16');
    expect(bridge).toContain('public static let maxNameUTF16 = 80');
    expect(read('src/screenWorkroomDirectContracts.ts')).toContain('raw.macs.length > 16');
    expect(read('src/screenWorkroomDirectContracts.ts')).toContain('value.length > 80');
  });
});

describe('only the bundled portal gets the bridge', () => {
  test('the handler and the flag are installed inside the bundled-only block', () => {
    const bundledOnly = between(workroom, '        if bundled != nil {', '        if Self.presentsNativePickers(origin: origin, bundled: bundled != nil) {');
    expect(bundledOnly).toContain('addScriptMessageHandler(WorkroomScreenWorkroomHandler(owner: self), contentWorld: .page, name: ScreenWorkroomBridge.name)');
    expect(bundledOnly).toContain('source: ScreenWorkroomBridge.flagScript, injectionTime: .atDocumentStart, forMainFrameOnly: true');
    expect(workroom.split('WorkroomScreenWorkroomHandler(owner: self)').length).toBe(2);
    expect(workroom.split('ScreenWorkroomBridge.flagScript').length).toBe(2);
  });

  test('each message is checked against this page before the connector sees it', () => {
    const handler = between(workroom, 'private final class WorkroomScreenWorkroomHandler', '\n}\n');
    for (const guard of ['owner.bundled != nil', 'owner.ended == nil', 'message.webView === web', 'message.frameInfo.isMainFrame',
      'owner.pageOriginMatches(message.frameInfo.securityOrigin)']) expect(handler).toContain(guard);
    expect(handler.indexOf('owner.pageOriginMatches(')).toBeLessThan(handler.indexOf('ScreenWorkroomConnector.shared.handle('));
  });

  test('a 「워크룸」 tap reaches the page once its list was answered, and a new document asks again', () => {
    expect(workroom).toContain('ScreenWorkroomBridge.openEventScript(macFp:');
    // The waiting and the per-document list are AgentsToZCore's `ScreenWorkroomBridge.RowTaps` (checked by `bun run test:ios`).
    expect(workroom).toContain('private var screenWorkroomTaps = ScreenWorkroomBridge.RowTaps()');
    expect(between(workroom, 'func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!)', '\n    }')).toContain('screenWorkroomTaps.documentCommitted()');
    expect(bridge).toContain('public mutating func documentCommitted() {\n            listed = nil');
    expect(bridge).toContain('return listed == nil ? nil : deliver(now)');
  });

  // Button audit D4 (2026-12-08): a Mac registered in the workspace's 「Mac 화면」 sheet after the page listed its Macs was not
  // in the page's list; the tap closed the sheet and nothing else happened.
  test('a 「워크룸」 tap on a Mac the page has not heard of makes the page list again, and the app says when it is still not named', () => {
    const handler = between(workroom, 'private final class WorkroomScreenWorkroomHandler', '\n}\n');
    // The app reads the same answer the page gets, with a ticket taken before the answer (an older list decides nothing).
    expect(handler).toContain('let asked = listing ? owner.screenWorkroomListAsked() : 0');
    expect(handler.indexOf('owner.screenWorkroomListAsked()')).toBeLessThan(handler.indexOf('ScreenWorkroomConnector.shared.handle('));
    expect(handler).toContain('if listing, owner.webView === web, owner.ended == nil { owner.screenWorkroomListAnswered(reply, asked: asked) }');
    expect(workroom).toContain('runScreenWorkroomSteps(screenWorkroomTaps.listAnswered(ScreenWorkroomBridge.listedMacs(reply), asked: asked, now: .now))');
    const steps = between(workroom, 'private func runScreenWorkroomSteps(', '\n    }\n');
    expect(steps).toContain('case .unlisted:\n                if ended == nil { showWorkroomTapNotice(Self.screenWorkroomUnlistedNotice) }');
    expect(workroom).toContain('static let screenWorkroomUnlistedNotice = "이 Mac은 이 기기의 워크룸 목록에 없어 열지 못했습니다. 「Mac 화면」을 닫고 작업 공간의 「워크룸」에서 저장된 연결을 확인하세요."');
    // The page: a miss reads the native list once more before giving up, and never opens a Mac that list does not name.
    const effect = between(portal, '    const known = screenMacs.find(item => item.macFp === request);', '  }, [screenOpenRequest, screenBridge, screenListed, screenVaultSettled, screenOpening, screenMacs]);');
    expect(effect).toContain('const fresh = await screenBridge.list().catch(() => null);');
    expect(effect).toContain('if (fresh) setScreenMacs(fresh);');
    expect(effect).toContain('mac = fresh?.find(item => item.macFp === request);');
    expect(effect.indexOf('if (!mac) return;')).toBeLessThan(effect.indexOf('await openScreenWorkroom(mac);'));
    expect(effect.match(/screenBridge\.list\(\)/g)).toHaveLength(1);
  });

  test('the 「Mac 화면」 sheet closes only for a tap the page can take; a page that is not up keeps it and says why', () => {
    const opener = between(workroom, '.environment(\\.openScreenWorkroom, session.bundled == nil ? webPortalScreenWorkroomOpener : ScreenWorkroomOpener { macFp in', '})');
    expect(opener).toContain('guard session.requestScreenWorkroom(macFp: macFp) else {');
    expect(opener).toContain('screenRejection = LANWorkroomSession.screenWorkroomPageDownNotice');
    expect(opener.indexOf('guard session.requestScreenWorkroom(macFp: macFp) else {')).toBeLessThan(opener.indexOf('showingScreens = false'));
    const request = between(workroom, '    func requestScreenWorkroom(macFp: String) -> Bool {', '\n    }\n');
    expect(request).toContain('guard bundled != nil, ended == nil, ScreenWorkroomBridge.openEventScript(macFp: macFp) != nil else { return false }');
    expect(request).toContain('return true');
  });

  // Review of D4 (2026-12-08): the list that decides the tap can answer while the sheet is still going away (no other
  // registered Mac, or every registered Mac found nearby). iOS drops a presentation made over a leaving sheet
  // (ScreenMacsSection, 2026-10-25), so the notice was raised into nothing and the tap was silent again.
  test('a Workroom notice raised while 「Mac 화면」 is going away waits for the sheet to be gone', () => {
    const code = withoutComments(workroom);
    // The tap marks the sheet as leaving before it closes it, and only the sheet's own onDismiss says it is gone.
    const opener = between(code, '.environment(\\.openScreenWorkroom, session.bundled == nil ? webPortalScreenWorkroomOpener : ScreenWorkroomOpener { macFp in', '})');
    expect(opener.indexOf('guard session.requestScreenWorkroom(macFp: macFp) else {')).toBeGreaterThanOrEqual(0);
    expect(opener.indexOf('guard session.requestScreenWorkroom(macFp: macFp) else {')).toBeLessThan(opener.indexOf('screensSheetLeaving = true'));
    expect(opener.indexOf('screensSheetLeaving = true')).toBeLessThan(opener.indexOf('showingScreens = false'));
    expect(between(code, '.sheet(isPresented: $showingScreens, onDismiss: {', '}) {')).toContain('screensSheetLeaving = false');
    expect(code.match(/screensSheetLeaving = false/g)).toHaveLength(2); // the declaration and the onDismiss
    // Every close from inside the list marks it first: nothing closes 「Mac 화면」 there without the mark.
    const sheet = between(code, '.sheet(isPresented: $showingScreens, onDismiss: {', '.fullScreenCover(item: $directScreen');
    expect(sheet.match(/showingScreens = false/g)).toHaveLength(2);
    expect(sheet.match(/screensSheetLeaving = true;?\s*showingScreens = false/g)).toHaveLength(2);
    // The alert is bound to the gated value, never straight to the session's notice.
    expect(code).toContain('.alert("워크룸 알림", isPresented: workroomTapNoticePresented) {');
    expect(code.match(/\.alert\("워크룸 알림"/g)).toHaveLength(1);
    const gate = between(code, 'private var workroomTapNoticePresented: Binding<Bool> {', '\n    }\n');
    expect(gate).toContain('let sheetLeaving = screensSheetLeaving');
    expect(gate).toContain('Binding(get: { session.workroomTapNotice != nil && !sheetLeaving }, set: { if !$0 { session.workroomTapNotice = nil } })');
    // The notice itself is still raised at once and kept in the session: only its presentation waits.
    expect(between(code, '    func showWorkroomTapNotice(_ notice: String) {', '\n    }\n')).toContain('workroomTapNotice = notice');
  });
});

describe('the connector proves the Mac before Face ID and keeps its secrets', () => {
  const code = withoutComments(connector);
  test('signed challenge, then precheck, then Face ID (biometrics only), on a person\'s foreground tap', () => {
    const order = ['D.verifyChallenge(', 'ScreenWorkroomPrecheck(', 'UIApplication.shared.applicationState == .active', 'FaceIDApprovedSigner.approve('];
    for (const step of order) expect(code).toContain(step);
    expect(order.map(step => code.indexOf(step))).toEqual(order.map(step => code.indexOf(step)).sort((a, b) => a - b));
    // Two places ask Face ID: `open` and the one-time 「다른 기기 승인 준비」 (2026-12-17). The enroll is biometrics only; `open`
    // is biometrics only unless the person turned on 「기기 암호도 허용」 for a key that itself takes the passcode (2026-12-20).
    const calls = code.split('FaceIDApprovedSigner.approve(').slice(1).map(call => call.slice(0, call.indexOf(')\n')));
    expect(calls.length).toBe(2);
    expect(calls[0]).toContain('policy: PhoneUnlock.policy(at: .workroomOpen, key: mac.authentication) ?? .deviceOwnerAuthenticationWithBiometrics');
    expect(calls[1]).toContain('policy: .deviceOwnerAuthenticationWithBiometrics');
    expect(calls[1]).not.toContain('PhoneUnlock');
    expect(code).not.toMatch(/\.deviceOwnerAuthentication\b(?!WithBiometrics)/);
  });

  test('the Mac key comes from this phone\'s own Screen record and the Face ID key must be the registered one', () => {
    expect(code).toContain('macPublicKeyX963: mac.macPublicKey');
    expect(code).toContain('D.deviceFingerprint(x963: signer.publicKey.x963Representation) == mac.deviceFp');
    expect(code).toContain('ScreenMacStore.load()');
    // The direct filter (no community lease) is shared with the web portal's one boolean (2026-12-17).
    expect(code).toContain('ScreenWorkroomAppWorkspace.isDirect(communityID: mac.communityID');
    expect(bridge).toContain('communityID == nil && ScreenWorkroomDirect.deviceFingerprint(x963: macPublicKey) == macFp && deviceID?.count == 32');
  });

  test('the WebSocket: the one path, no Origin header (the Mac refuses one), bounded frames', () => {
    expect(code).toContain('D.wsPath');
    expect(code).not.toContain('"Origin"');
    expect(code).toContain('maximumMessageSize = 8 + D.Limits.maxPlaintextBytes + 16');
  });

  test('the resume token stays in memory: never stored, logged or handed to the page', () => {
    expect(code).not.toContain('"resumeToken"');
    for (const line of code.split('\n')) {
      if (/resumeToken/.test(line)) expect(line).not.toMatch(/UserDefaults|Keychain|SecItem|log\.|Logger|print\(|evaluateJavaScript/);
    }
    expect(code).toContain('B.Reply.opened(connectionId:');
    expect(code).toContain('link.resumeToken = resumed.resumeToken');
  });

  test('a channel that fails after Face ID passed is the Mac\'s side, never 「Face ID를 쓸 수 없습니다」', () => {
    // The Mac can drop the pre-auth connection while the prompt is up (its 45 s limit, a Wi‑Fi blip, a restart).
    const afterFaceId = between(code, 'FaceIDApprovedSigner.approve(', 'return finishOpen(await socket.nextSealed(within: Self.sealedTimeout)');
    expect(afterFaceId).toContain('guard !socket.closed else');
    expect(between(afterFaceId, 'guard !socket.closed else', '}')).toContain('B.Reply.refused(.macUnavailable)');
    expect(afterFaceId).not.toMatch(/== mac\.deviceFp, !socket\.closed/);
    // Signing stays Face ID's; sending the signed authorize is the channel's.
    const send = between(afterFaceId, 'do { try await socket.send(authorize.json()) }', '\n        }');
    expect(send).toContain('B.Reply.refused(.macUnavailable)');
    expect(send).not.toContain('faceIdUnavailable');
    expect(afterFaceId.split('try await socket.send(').length).toBe(2);
  });

  test('Face ID again after ten minutes or more away; a relaunch starts with no connection at all', () => {
    expect(code).toContain('UIApplication.didEnterBackgroundNotification');
    expect(code).toContain('UIApplication.willEnterForegroundNotification');
    expect(code).toContain('B.reauthDue(away:');
    expect(code).toMatch(/private var links: \[String: Link\] = \[:\]/);
    // The observers already run on the main queue: no `Task` hop, or a suspension before the hop ran skipped the rule and the
    // page's first call after the return raced the Face ID close (RCA S6, 2026-12-07).
    const background = between(code, 'UIApplication.didEnterBackgroundNotification', '})');
    const foreground = between(code, 'UIApplication.willEnterForegroundNotification', '})');
    expect(background).toContain('MainActor.assumeIsolated');
    expect(background).toContain('backgroundedAt = .now');
    expect(background).not.toContain('Task {');
    expect(foreground).toContain('MainActor.assumeIsolated');
    expect(foreground).toContain('returnedToForeground()');
    expect(foreground).not.toContain('Task {');
  });

  test('a closed connection decides the next answer by its close code and the Mac\'s sealed `ended`', () => {
    expect(code).toContain('D.sessionFate(ended: socket.ended, closeCode: socket.task.closeCode.rawValue)');
    expect(code).toContain('B.errorCode(for: link.fate)');
    expect(code).toContain('B.ErrorCode.outcomeUnknown');
    expect(code).toContain('B.ErrorCode.notSent');
  });

  test('Bonjour for both services, and the last good origin per Mac', () => {
    expect(code).toContain('D.bonjourServiceType');
    expect(code).toContain('ScreenNearby.serviceType');
    expect(code).toContain('B.RememberedOrigins.key');
    expect(plist).toContain('<array><string>_atzscreen._tcp</string><string>_atzworkroom._tcp</string></array>');
  });
});

describe('Face ID can be held to biometrics for one approval', () => {
  test('`approve(policy:)` evaluates the policy first, then opens the key without a second prompt', () => {
    expect(viewer).toContain('policy: LAPolicy? = nil, window: FaceIDApprovalWindow? = nil) async throws -> FaceIDApprovedSigner');
    const body = between(viewer, 'public static func approve(dataRepresentation: Data, reason: String,', '    private final class SigningApprovalContext');
    const steps = ['evaluatePolicy(policy, localizedReason: reason)', 'state.context.interactionNotAllowed = true', 'FaceIDApprovedSigner(dataRepresentation: dataRepresentation, context: state.context)'];
    for (const step of steps) expect(body).toContain(step);
    expect(steps.map(step => body.indexOf(step))).toEqual(steps.map(step => body.indexOf(step)).sort((a, b) => a - b));
    // The passcode button stays hidden for every policy but owner authentication (「기기 암호도 허용」), as before.
    expect(body).toContain('hidesPasscodeFallback: hidesPasscodeFallback(authentication: authentication, policy: policy)');
    expect(between(viewer, 'static func hidesPasscodeFallback(', '\n    }\n')).toContain('if let policy { return policy != .deviceOwnerAuthentication }');
  });
});

describe('one Face ID covers one Mac\'s Workroom and 「화면 보기」 for five minutes in the foreground (owner decision 2026-12-19)', () => {
  // Real iPhone 13 Pro Max: opening the Workroom and then the same Mac's screen asked Face ID twice within a minute.
  const windowClass = between(viewer, 'public final class FaceIDApprovalWindow', 'private func locked<T>');
  const approveBody = between(viewer, 'public static func approve(dataRepresentation: Data, reason: String,', '    private static func approvalProbe');
  test('bounded: five minutes from the Face ID, same device key, ended by the background and the lock', () => {
    expect(windowClass).toContain('public static let lifetime: Duration = .seconds(300)');
    expect(windowClass).toContain('[UIApplication.didEnterBackgroundNotification, UIApplication.protectedDataWillBecomeUnavailableNotification]');
    expect(windowClass).toContain('guard now() < current.until else { entry = nil; return (nil, current.signer) }');
    expect(windowClass).toContain('return (current.key == key ? current.signer : nil, nil)');
    // Using the window never moves its deadline: only `keep` (a new Face ID) sets `until`.
    expect(windowClass.split('until = ').length).toBe(2);
  });
  test('only a biometric approval opens it; a reuse is probed first and a failed one asks Face ID again', () => {
    expect(approveBody).toContain('guard policy == .deviceOwnerAuthenticationWithBiometrics || (policy == nil && authentication == .biometricsOnly) else {');
    const reuse = ['window.held(for: dataRepresentation)', 'FaceIDApprovedSigner(sharing: held)', 'signer.key.signature(for: FaceIDApprovedSigner.approvalProbe())', 'window.close()'];
    expect(reuse.map(step => approveBody.indexOf(step))).toEqual(reuse.map(step => approveBody.indexOf(step)).sort((a, b) => a - b));
    // The window's signers never end the window's context; every other signer still ends its own.
    expect(viewer).toContain('defer { if ownsContext { context.invalidate() } }');
    expect(viewer).toContain('deinit { if ownsContext { context.invalidate() } }');
  });
  test('exactly two callers opt in: the Workroom open and the screen connection', () => {
    const optIns = [connector, read('mobile/ios/App/ScreenViewerView.swift'), read('mobile/ios/App/ScreenPushRegistration.swift'),
      read('mobile/ios/App/ScreenCommunityDevices.swift'), read('mobile/ios/App/ScreenCommunityUseSession.swift'),
      read('mobile/ios/App/LANWorkroomView.swift'), read('native/screen-control/Sources/ScreenControlCore/WorkroomPeerApproval.swift')]
      .map(source => withoutComments(source).split('window: .shared').length - 1);
    expect(optIns).toEqual([1, 1, 0, 0, 0, 0, 0]);
    expect(between(withoutComments(connector), 'reason: "\\(mac.name)의 워크룸(AI 작업)을 엽니다"', 'catch {')).toContain('window: .shared');
  });
});

describe('the Mac row\'s 「워크룸」 button and the remote stop wording', () => {
  test('a QR-registered row offers 「워크룸」 where the bundled portal can open it', () => {
    expect(section).toContain('@Environment(\\.openScreenWorkroom) private var openScreenWorkroom');
    expect(section).toContain('.accessibilityIdentifier("screenMacWorkroom")');
    expect(section).toContain('.accessibilityLabel("\\(displayName(for: mac)) 워크룸 열기")');
    expect(home).toContain('.environment(\\.openScreenWorkroom,');
    expect(workroom).toContain('.environment(\\.openScreenWorkroom,');
    expect(workroom).toContain('session.requestScreenWorkroom(macFp:');
  });

  test('the stops say the Workroom ends with the screen', () => {
    expect(stopMenu).toContain('Text("지금 끊기"); Text("화면과 워크룸 연결을 모두 끊습니다")');
    expect(stopMenu).toContain('Text("이 기기 해지"); Text("화면 제어와 워크룸에서 모두 뺍니다")');
    expect(stopMenu).toContain('Text("화면 제어 전체 끄기"); Text("워크룸 연결도 끝납니다")');
  });
});

describe('the app target and the fixtures compile the connector', () => {
  test('project file (App group and the app target\'s sources) and fixture list', () => {
    const fileRef = pbx.match(/(\w{24}) = \{ isa = PBXFileReference; [^}]*path = "ScreenWorkroomConnector\.swift";/)?.[1];
    expect(fileRef).toBeDefined();
    const buildFile = pbx.match(new RegExp(`(\\w{24}) = \\{ isa = PBXBuildFile; fileRef = ${fileRef}; \\};`))?.[1];
    expect(buildFile).toBeDefined();
    expect(pbx.match(/E17E80AD8E2103CF3FC3FD96 = \{ isa = PBXGroup; path = App;[^\n]*/)?.[0]).toContain(fileRef!);
    expect(pbx.match(/878A52FC5FF6A57D50B7B870 = \{ isa = PBXSourcesBuildPhase;[^\n]*/)?.[0]).toContain(buildFile!);
    expect(pbx.split('"ScreenWorkroomConnector.swift"').length).toBe(2);
    expect(WORKROOM_FIXTURE_APP_SOURCES).toContain('mobile/ios/App/ScreenWorkroomConnector.swift');
  });
});

describe('the bundled portal opens what the native button asked for', () => {
  test('a listener for the native event that takes only a Mac fingerprint', () => {
    expect(portal).toContain('window.addEventListener(SCREEN_WORKROOM_OPEN_EVENT, receive)');
    expect(portal).toContain('window.removeEventListener(SCREEN_WORKROOM_OPEN_EVENT, receive)');
    expect(portal).toMatch(/\/\^\[0-9a-f\]\{64\}\$\/\.test\(detail\)/);
  });
});

describe('one Face ID survives the Mac\'s 45 s pre-auth limit with one re-dial', () => {
  // A phone on a stand: the first scan fails, the retry passes after the Mac closed the pre-auth connection (45 s). Nothing
  // reads the socket while the prompt is up, so the phone decides by the connection's age, re-dials once to the same Mac run
  // with a fresh precheck, and makes its one signature over the new transcript.
  const code = withoutComments(connector);
  const openBody = between(code, 'private func open(macFp:', '\n    }\n');
  const signable = between(code, 'private func signable(', '\n    }\n');
  const prechecked = between(code, 'private func prechecked(', '\n    }\n');

  test('one prompt, one signature, and the approval is never stored', () => {
    expect(openBody.split('FaceIDApprovedSigner.approve(').length).toBe(2);
    expect(openBody.split('signer.signature(for:').length).toBe(2);
    expect(code.split('signer.signature(for:').length).toBe(3);
    // The type annotation of the local and the call, in `open` and in `peerEnroll`: no property holds a signer.
    expect(code.split('FaceIDApprovedSigner').length).toBe(5);
    expect(code.split('B.ApprovedOpen(').length).toBe(2);
    expect(code).not.toMatch(/private var \w+: (B\.)?ApprovedOpen/);
    expect(code).not.toMatch(/private var \w+: FaceIDApprovedSigner/);
    expect(code).not.toContain('D.authorityBytes(');
  });

  test('in `open`: approve, then the approval, then the connection, then the one signature and the one authorize', () => {
    const order = ['FaceIDApprovedSigner.approve(', 'B.ApprovedOpen(', 'await signable(', 'guard !socket.closed else', 'approval.authority(',
      'signer.signature(for:', 'try await socket.send(authorize.json())'];
    for (const step of order) expect(openBody).toContain(step);
    expect(order.map(step => openBody.indexOf(step))).toEqual(order.map(step => openBody.indexOf(step)).sort((a, b) => a - b));
    expect(openBody.split('try await socket.send(').length).toBe(2);
    expect(openBody).toContain('switch await prechecked(mac)');
    expect(openBody).not.toContain('reach(');
    // The approval is bound to what the page asked for and to the first connection's verified Mac run.
    expect(between(openBody, 'B.ApprovedOpen(', 'approvedAt: .now)')).toContain('controllerKey: controllerKey, mode: mode, sessionId: sessionId');
    expect(between(openBody, 'B.ApprovedOpen(', 'approvedAt: .now)')).toContain('origin: socket.origin, hostId: socket.challenge.hostId, hostKey: socket.challenge.hostKey');
  });

  test('the re-dial: once, same address, same Mac run, fresh precheck; it never prompts, signs or sends the authorize', () => {
    expect(signable).not.toBe('');
    for (const step of ['approval.next(', 'socket.dialedAt', 'socket.gone', 'prechecked(mac, at: approval.origin)',
      'approval.matches(origin:', 'approval.failedRedial(reason, inFront: inFront(approval))', 'foreground: inFront(approval)'])
      expect(signable).toContain(step);
    expect(signable.indexOf('socket.close(.goingAway)')).toBeLessThan(signable.indexOf('prechecked('));
    for (const forbidden of ['reach(', 'approve(', 'signature(', 'authorize', 'rememberedOrigins', 'Self.browse(']) expect(signable).not.toContain(forbidden);
    // A Mac that answered at that address but is not the same run (a restart, another machine) is closed and refused.
    expect(between(signable, 'guard approval.matches(', 'socket = fresh')).toContain('fresh.close(.goingAway)');
    expect(between(signable, 'guard approval.matches(', 'socket = fresh')).toContain('.failure(.macUnavailable)');
  });

  test('a trip to the background since Face ID, even one the person came back from, drops the approval', () => {
    // Counted as the notification is delivered (no task hop), so a re-dial resumed on return already sees it.
    expect(code).toContain('private var backgroundEntries: UInt64 = 0');
    const observer = between(code, 'UIApplication.didEnterBackgroundNotification', '})');
    expect(observer).toContain('MainActor.assumeIsolated { self?.backgroundEntries &+= 1 }');
    expect(code.split('backgroundEntries &+= 1').length).toBe(2);
    // The approval records the count when Face ID passed; the check compares it and the current background state.
    expect(between(openBody, 'B.ApprovedOpen(', 'approvedAt: .now)')).toContain('backgroundEntries: backgroundEntries');
    const inFront = between(code, 'private func inFront(', '\n    }\n');
    expect(inFront).toContain('applicationState == .background');
    expect(inFront).toContain('backgroundEntries: backgroundEntries');
    expect(signable).not.toContain('applicationState');
    // In the bridge: a moved count is not in front, and a failed re-dial then is the person leaving.
    const inFrontRule = between(bridge, 'public func inFront(', '\n        }\n');
    expect(inFrontRule).toContain('!inBackground && backgroundEntries == self.backgroundEntries');
    const failedRedial = between(bridge, 'public func failedRedial(', '\n        }\n');
    expect(failedRedial).toContain('inFront ? ScreenWorkroomBridge.redialFailure(reason) : .faceIdCancelled');
  });

  test('the precheck is one shared step, for the first connection and the re-dial alike', () => {
    expect(code.split('ScreenWorkroomPrecheck(').length).toBe(2);
    expect(prechecked).toContain('ScreenWorkroomPrecheck(');
    expect(prechecked).toContain('await dial(origin, mac)');
    expect(prechecked).toContain('await reach(mac)');
    expect(prechecked).not.toContain('approve(');
    expect(prechecked).not.toContain('signature(');
  });

  test('a connection\'s age is taken before it starts, and the socket reports a visible close', () => {
    const dial = between(code, 'private func dial(', '\n    }\n');
    expect(dial).toContain('let dialedAt = ContinuousClock.now');
    expect(dial.indexOf('let dialedAt = ContinuousClock.now')).toBeLessThan(dial.indexOf('task.resume()'));
    expect(dial).toContain('dialedAt: dialedAt');
    expect(code).toContain('let dialedAt: ContinuousClock.Instant');
    expect(code).toMatch(/var gone: Bool \{ closed \|\| task\.state != \.running \|\| task\.closeCode != \.invalid \}/);
  });

  test('the window sits inside the Mac\'s limit, which this change leaves as it is', () => {
    const ttl = direct.match(/static let preauthTtlMs: Int64 = ([\d_]+)/)?.[1];
    expect(ttl).toBeDefined();
    expect(Number(ttl!.replaceAll('_', ''))).toBe(SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs);
    expect(SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs).toBe(45_000);
    const seconds = (name: string, text: string) => Number(text.match(new RegExp(`static let ${name}: Duration = \\.seconds\\((\\d+)\\)`))?.[1]);
    const signWithin = seconds('signWithin', bridge), lifetime = seconds('lifetime', bridge);
    expect(signWithin).toBe(30);
    expect(lifetime).toBe(30);
    expect(signWithin * 1000 + 10_000).toBeLessThanOrEqual(SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs);
    expect(bridge).toContain('public static let maxRedials = 1');
    // A same-address re-dial (challenge, then the sealed precheck) fits the approval's lifetime.
    expect(seconds('handshakeTimeout', connector) + seconds('sealedTimeout', connector)).toBeLessThan(lifetime);
    // The closed set of reasons is unchanged: a failed re-dial reuses `mac-unavailable` or the Mac's precheck answer.
    expect(contractsSource).toContain("'mac-unavailable'");
    expect(swiftRawValues(bridge, 'public enum OpenFailure')).toEqual([...SCREEN_WORKROOM_OPEN_FAILURES]);
  });
});

// 2026-12-12 (owner report): a relaunch or 60 idle minutes ended in 「Mac 앱이 다시 시작되어…」 though the Mac never restarted,
// and a restarted Mac cost a Face ID for a rebind that could only be refused. The Mac's relay host key (memory only there)
// tells them apart; nothing about the protocol, the Mac or the phone DTOs changed.
describe('a rebind tells a restarted Mac from a session that ended while the Mac ran', () => {
  const open = between(connector, 'private func open(macFp: String', '/// The connection the one signature goes on');
  test('a restarted Mac is said before Face ID, with nothing signed', () => {
    const restarted = open.indexOf('return B.Reply.refused(.macRestarted)');
    expect(open.indexOf('switch await prechecked(mac)')).toBeLessThan(restarted);
    expect(restarted).toBeGreaterThan(0);
    expect(restarted).toBeLessThan(open.indexOf('FaceIDApprovedSigner.approve('));
    expect(open).toContain('B.rebindHost(recorded: B.SessionHosts.recorded(sessionId!, in: sessionHosts), current: socket.challenge.hostKey)');
    expect(open).toContain('if rebindHost == .restarted, let sessionId {');
  });
  test('a Face ID rebind refused on the same Mac run is `session-expired`; the record follows the session', () => {
    expect(open).toContain('let failure = mode == .rebind ? B.rebindRefusal(refused.reason, host: rebindHost) : B.OpenFailure(refused.reason)');
    expect(open).toContain('if mode == .rebind, refused.reason == .sessionUnknown, let sessionId { forgetSessionHost(sessionId) }');
    expect(open).toContain('if mode == .rebind, let sessionId { recordSessionHost(sessionId, digest: link.hostKeyDigest) }');
    const rpc = between(connector, 'private func rpc(connectionId: String', '/// The link\'s live socket');
    expect(rpc).toContain('recordSessionHost(claimed, digest: link.hostKeyDigest)');
    expect(connector).toContain('self.hostKeyDigest = B.SessionHosts.digest(hostKey: socket.challenge.hostKey)');
    // Only the session id and a digest of a public key are kept; the resume token still never is.
    const record = between(connector, 'private func recordSessionHost(', '\n    }');
    expect(record).not.toMatch(/resumeToken|deviceKey|controllerKey/);
    expect(swiftLet(bridge, 'key')).toBeDefined();
    expect(bridge).toContain('public static let key = "screenWorkroom.sessionHost.v2"');
    expect(bridge).toContain('public static let legacyKey = "screenWorkroom.sessionHost.v1"');
    // Eviction drops the least recently recorded session, never one picked by sorting ids (review 2026-12-12).
    expect(record).toContain('sessionHosts = B.SessionHosts.recording(sessionId, digest: digest, in: sessionHosts)');
    expect(connector).not.toContain('hosts.keys.sorted()');
    const store = between(connector, 'private var sessionHosts: [B.SessionHosts.Entry] {', '\n    }\n');
    expect(store).toContain('if let text = defaults.string(forKey: B.SessionHosts.key) { return B.SessionHosts.decode(text) }');
    expect(store).toContain('return B.SessionHosts.decodeLegacy(defaults.string(forKey: B.SessionHosts.legacyKey))');
    expect(store).toContain('UserDefaults.standard.removeObject(forKey: B.SessionHosts.legacyKey)');
    expect(swiftRawValues(bridge, 'public enum OpenFailure').slice(-4)).toEqual(['mac-restarted', 'session-expired', 'peer-cancelled', 'peer-unsupported']);
  });
});

describe('cross-device approval on the phone (2026-12-17)', () => {
  const code = withoutComments(connector);
  const body = (head: string) => between(code, head, '\n    }\n');
  const peerStatus = body('private func peerStatus(macFp:');
  const peerEnroll = body('private func peerEnroll(macFp:');
  const openPeer = body('private func openPeer(macFp:');

  test('the status asks no Face ID and an older Mac reads as unsupported', () => {
    expect(peerStatus).not.toContain('FaceIDApprovedSigner');
    expect(peerStatus).toContain('ScreenWorkroomPeerQuery(possessionKeyHash:');
    expect(peerStatus).toContain('B.Reply.peerStatus(supported: false, enrolled: false, approvers: false)');
  });

  test('the one-time enroll: one Face ID of the registered device key, then the possession key is kept only once the Mac said enrolled', () => {
    expect(peerEnroll.split('FaceIDApprovedSigner.approve(').length).toBe(2);
    expect(peerEnroll).toContain('UIApplication.shared.applicationState == .active');
    expect(peerEnroll).toContain('D.deviceFingerprint(x963: signer.publicKey.x963Representation) == mac.deviceFp');
    const order = ['FaceIDApprovedSigner.approve(', 'switch await prechecked(mac)', 'D.peerEnrollBytes(', 'signer.signature(for:',
      'socket.send(enroll.json())', 'case .peerEnrolled?:', 'storePossessionKey('];
    expect(order.map(step => peerEnroll.indexOf(step))).toEqual(order.map(step => peerEnroll.indexOf(step)).sort((a, b) => a - b));
    expect(order.every(step => peerEnroll.includes(step))).toBe(true);
  });

  test('the possession key: Secure Enclave, no biometrics, this device only', () => {
    const make = body('private static func newPossessionKey(');
    expect(make).toContain('kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil');
    expect(make).not.toMatch(/biometry|userPresence/);
    expect(make).toContain('SecureEnclave.P256.Signing.PrivateKey(');
    expect(body('private func storePossessionKey(')).toContain('kSecAttrAccessibleWhenUnlockedThisDeviceOnly');
  });

  test('open on another device\'s approval: no Face ID here, one signed authorize, never resent; cancel closes the socket', () => {
    expect(openPeer).not.toContain('FaceIDApprovedSigner');
    expect(openPeer.split('try await socket.send(').length).toBe(2);
    expect(openPeer).toContain('D.peerAuthorityBytes(');
    expect(openPeer).toContain('case .peerPending(let pending)? = first');
    expect(openPeer).toContain('B.Reply.refused(.peerNotEnrolled)');
    const cancel = between(code, 'case let .peerCancel(macFp)?:', 'return B.Reply.closed');
    expect(cancel).toContain('socket.close(.normalClosure)');
  });
});

describe('the https web portal is shown the way to the app workspace (iPhone 17 Pro, TestFlight 4583, 2026-12-17)', () => {
  const code = withoutComments(workroom);
  const handler = between(code, 'private final class WorkroomScreenAppWorkspaceHandler', '\n}\n');

  test('installed only on the https web portal; the Screen Workroom bridge itself stays bundled-only', () => {
    expect(code).toContain('if ScreenWorkroomAppWorkspace.installs(bundled: bundled != nil, origin: origin) {');
    expect(bridge).toContain('public static func installs(bundled: Bool, origin: String) -> Bool { !bundled && origin.hasPrefix("https://") }');
    const bundledOnly = between(code, '        if bundled != nil {', '        if ScreenWorkroomAppWorkspace.installs(');
    expect(bundledOnly).toContain('name: ScreenWorkroomBridge.name)');
  });

  test('one boolean: no Mac name, key or fingerprint reaches the page; the same filter as the connector', () => {
    expect(handler).toContain('return (holds, nil)');
    expect(handler).not.toMatch(/macName|macPublicKey|deviceKey|registered\(\)|\.id\b/);
    expect(connector).toContain('static func holdsDirectRegistration() -> Bool');
    expect(between(connector, 'private func registered() -> [RegisteredMac] {', '\n    }\n')).toContain('ScreenWorkroomAppWorkspace.isDirect(');
  });

  // Review 2026-12-17: a script on the page can post `open` without a tap, and the page used to name the Supabase project of a
  // workspace it made. Now `open` only raises a native alert naming the page and the saved workspace; the person's 「전환」
  // switches, and only to an app workspace this phone already saved.
  test('the switch waits for the person\'s 「전환」 in a native alert, with the app in front, and opens neither a connection nor Face ID', () => {
    const request = between(code, 'func requestAppWorkspace() -> Bool {', '\n    }\n');
    expect(request).toContain('UIApplication.shared.applicationState == .active');
    expect(request).toContain('if let config = ScreenWorkroomAppWorkspace.target(saved: Self.savedBundledConfig) { appWorkspaceConfirm = config }');
    expect(request).toContain('else { appWorkspaceMissing = true }');
    expect(handler).toContain('guard holds, owner.requestAppWorkspace() else { return (false, nil) }');
    // The 「저장된 앱 작업 공간이 없습니다」 alert is the app taking the tap too: the page must not print its failure under it.
    expect(handler).toContain('return (true, nil)');
    expect(handler).not.toContain('appWorkspaceConfirm != nil');
    expect(handler).not.toMatch(/onOpenSaved|appWorkspaceRequested|supabaseUrl|FaceIDApprovedSigner|ScreenWorkroomConnector\.shared|evaluatePolicy/);
    const alert = between(code, '.alert(ScreenWorkroomAppWorkspace.confirmTitle', '} message: { config in');
    expect(alert).toContain('onOpenSaved?(.bundled(config))');
    expect(alert.indexOf('Button(ScreenWorkroomAppWorkspace.confirmAction) {')).toBeLessThan(alert.indexOf('onOpenSaved?(.bundled(config))'));
    expect(code).toContain('?? ScreenWorkroomAppWorkspace.confirmMessage(pageOrigin: session.origin, target: config))');
    expect(code.match(/onOpenSaved\?\(\.bundled\(/g)).toHaveLength(1);
    expect(bridge).toContain('public static func target(saved: BundledPortalConfig?) -> BundledPortalConfig? { saved }');
    expect(bridge).toContain('public static let confirmTitle = "앱 작업 공간으로 전환"');
  });

  test('the page names no backend; asks only when the flag is there and never on the bundled page; copy in the shared text module', () => {
    expect(portal).toContain("const screenAppWorkspaceBridge = useRef(!PORTAL_IS_BUNDLED &&");
    expect(portal).toContain("__agentstozScreenAppWorkspaceV1 === true");
    expect(portal).toContain("screenAppWorkspaceBridge.postMessage('available')");
    expect(portal).toContain("screenAppWorkspaceBridge.postMessage('open')");
    expect(portal).not.toMatch(/agentstozScreenAppWorkspace[^\n]*supabase/i);
    expect(portal).not.toContain('agentstoz-open-app-workspace');
    // The open is only behind the button.
    expect(portal.match(/openScreenAppWorkspace\(\)/g)).toHaveLength(1);
    // 「워크룸」 on a Mac row in the web portal raises the same native confirmation (no page involved, no fingerprint).
    expect(code).toContain('.environment(\\.openScreenWorkroom, session.bundled == nil ? webPortalScreenWorkroomOpener : ScreenWorkroomOpener');
    const rowOpener = between(code, 'private var webPortalScreenWorkroomOpener: ScreenWorkroomOpener? {', '\n    }\n');
    // The tapped Mac is only remembered natively, to be asked first by 「등록된 Mac에서 설정 받기」 (2026-12-17).
    expect(rowOpener).toContain('ScreenWorkroomOpener { macFp in');
    expect(rowOpener).toContain('session.preferAppWorkspaceMac(macFp)');
    expect(rowOpener).toContain('session.requestAppWorkspace()');
    const request = between(code, 'func requestAppWorkspace() -> Bool {', '\n    }\n');
    expect(request).toContain('ScreenWorkroomConnector.holdsDirectRegistration()');
    expect(request).not.toMatch(/macFp|FaceID|evaluateJavaScript/);
    expect(read('src/remoteControlScreenText.ts')).toContain("button: '앱 작업 공간에서 워크룸 열기'");
    expect(read('src/remoteControlScreenText.ts')).toContain("title: '이 iPhone에 화면 제어로 등록된 Mac이 있습니다'");
  });

  test('openPeer, like peerEnroll, starts nothing while the app is not in front (review 2026-12-17)', () => {
    const openPeer = between(connector, 'private func openPeer(', '        let socket: Socket');
    expect(openPeer).toContain('guard UIApplication.shared.applicationState == .active else { return B.Reply.refused(.peerCancelled) }');
    expect(openPeer.indexOf('applicationState == .active')).toBeLessThan(openPeer.indexOf('opening = true'));
  });
});

// ── 「등록된 Mac에서 설정 받기」 (2026-12-17): no QR at the Mac — the registered Mac sends the app workspace's public values ──
describe('the missing app workspace comes from the registered Mac (2026-12-17)', () => {
  const code = withoutComments(workroom);
  const handler = between(code, 'private final class WorkroomScreenAppWorkspaceHandler', '\n}\n');
  const fetch = between(code, 'fileprivate func fetchAppWorkspaceFromMac() {', '\n    }\n');
  const query = between(connector, 'func appWorkspace(preferring macFp: String?) async', '    // MARK: open (the one place Face ID is asked)');

  test('only the person\'s tap in the missing-workspace alert fetches; the page can only raise that alert', () => {
    const missing = between(code, '.alert(ScreenWorkroomAppWorkspace.missingTitle', '} message: { Text(ScreenWorkroomAppWorkspace.missingMessage) }');
    expect(missing).toContain('Button(ScreenWorkroomAppWorkspace.fromMacAction) {');
    expect(missing).toContain('session.fetchAppWorkspaceFromMac()');
    expect(missing).toContain('.accessibilityIdentifier("workroomAppWorkspaceFromMac")');
    expect(code.match(/fetchAppWorkspaceFromMac\(\)/g)).toHaveLength(2); // the definition and the one button
    expect(handler).not.toMatch(/fetchAppWorkspaceFromMac|appWorkspace\(preferring|preferAppWorkspaceMac/);
    expect(fetch).toContain('UIApplication.shared.applicationState == .active');
    expect(fetch).toContain('ScreenWorkroomConnector.shared.appWorkspace(preferring: preferred)');
  });

  test('a fetched workspace goes to the same confirmation (the person\'s 「전환」), naming the Mac; nothing is saved before it', () => {
    expect(fetch).toContain('self.appWorkspaceSource = macName');
    expect(fetch).toContain('self.appWorkspaceConfirm = config');
    expect(fetch).not.toMatch(/onOpenSaved|commit\(|savedWorkspaces/);
    expect(code).toContain('Text(session.appWorkspaceSource.map { ScreenWorkroomAppWorkspace.confirmMessage(fromMac: $0, target: config) }');
    expect(code.match(/onOpenSaved\?\(\.bundled\(/g)).toHaveLength(1);
  });

  test('the connector asks no Face ID and signs nothing; the answer comes over the Screen-verified channel after the precheck', () => {
    expect(query).toContain('switch await prechecked(mac) {');
    expect(query).toContain('ScreenWorkroomWorkspaceQuery().json()');
    expect(query).toContain('guard case .workspaceInfo(let info)? = await socket.nextSealed(within: Self.sealedTimeout) else { return .unsupported(macName: mac.name) }');
    expect(query).not.toMatch(/FaceIDApprovedSigner|evaluatePolicy|LAContext|deviceKey|possessionKey|sign\(/);
    // The Mac's public key is pinned from this phone's own Screen registration: `dial` verifies the challenge against it.
    expect(between(connector, 'private func dial(', '\n    }\n')).toContain('verifyChallenge');
  });
});

describe('「기기 암호도 허용」: the device passcode only by the person\'s choice, turned on with biometrics (2026-12-20)', () => {
  const settings = read('mobile/ios/App/PhoneUnlockSettings.swift');
  const core = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/PhoneUnlockMode.swift');
  const app = (name: string) => withoutComments(read(`mobile/ios/App/${name}`));
  test('the switch is in the app target and on the home screen', () => {
    const fileRef = pbx.match(/(\w{24}) = \{ isa = PBXFileReference; [^}]*path = "PhoneUnlockSettings\.swift";/)?.[1];
    expect(fileRef).toBeDefined();
    const buildFile = pbx.match(new RegExp(`(\\w{24}) = \\{ isa = PBXBuildFile; fileRef = ${fileRef}; \\}`))?.[1];
    expect(buildFile).toBeDefined();
    expect(pbx.match(/E17E80AD8E2103CF3FC3FD96 = \{ isa = PBXGroup; path = App;[^\n]*/)?.[0]).toContain(fileRef!);
    expect(pbx.match(/878A52FC5FF6A57D50B7B870 = \{ isa = PBXSourcesBuildPhase;[^\n]*/)?.[0]).toContain(buildFile!);
    expect(WORKROOM_FIXTURE_APP_SOURCES).toContain('mobile/ios/App/PhoneUnlockSettings.swift');
    expect(home).toContain('PhoneUnlockSection()\n                appInfoSection');
    expect(settings).toContain('Toggle("기기 암호도 허용"');
  });
  test('ON is a fresh biometric-only prompt with no passcode button; OFF asks nothing', () => {
    const enable = between(withoutComments(settings), 'static func enable()', 'static func disable()');
    expect(enable).toContain('canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)');
    expect(enable).toContain('context.localizedFallbackTitle = ""');
    expect(enable).toContain('evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,');
    expect(enable).not.toMatch(/\.deviceOwnerAuthentication\b(?!WithBiometrics)/);
    const change = between(withoutComments(settings), 'private func change(to on: Bool)', '\n    }\n}');
    expect(change.indexOf('PhoneUnlock.disable()')).toBeLessThan(change.indexOf('PhoneUnlock.enable()'));
    expect(between(change, 'if !on {', 'return\n')).not.toMatch(/enable|evaluatePolicy|LAContext/);
  });
  test('stored on this device only, never synced, and no passcode anywhere', () => {
    expect(core).toContain('kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly');
    expect(core).toContain('kSecAttrSynchronizable as String: false');
    for (const source of [settings, core]) expect(source).not.toMatch(/UserDefaults|NSUbiquitousKeyValueStore|passcode\s*[:=]\s*"/);
  });
  test('the switch reads at each ask and only touches the Workroom open and the same-Wi-Fi reopen', () => {
    expect(withoutComments(settings)).toContain('static var mode: PhoneUnlockMode { PhoneUnlockPolicy.mode(store, currentBiometryState: biometryState) }');
    expect(withoutComments(settings)).not.toMatch(/static (let|var) \w+: (LAContext|PhoneUnlockMode) =/);
    const lan = app('LANWorkroomView.swift');
    expect(between(lan, 'case "local":', 'case "prepare":')).toContain('let policy = PhoneUnlock.policy(at: .lanWorkroomReopen)');
    // Coordinator decision 2026-12-20: the switch only widens. Sites that already took the passcode for a userPresence key
    // (their key's own prompt, or owner authentication for 「화면 제어 끄기」) are exactly as on origin/main.
    expect(between(lan, 'case "sign" where body.count == 3:', 'default:')).toContain('authentication: registered.authentication)\n');
    const viewerApp = app('ScreenViewerView.swift');
    expect(viewerApp).toContain('authentication: qr.mac.authentication, window: .shared)');
    expect(viewerApp).toContain('BiometricApproval.request(reason: "\\(macName)의 화면 제어를 끕니다", authentication: authentication)');
    const push = app('ScreenPushRegistration.swift');
    expect(push.split('authentication: mac.authentication)\n').length).toBe(3);
    for (const source of [viewerApp, push]) expect(source).not.toContain('PhoneUnlock');
    expect(between(lan, 'case "sign" where body.count == 3:', 'default:')).not.toContain('PhoneUnlock');
  });
  test('the settings screen says what ON adds, the re-registration hint, and each Mac from its stored kind', () => {
    expect(settings).toContain('켜면 화면 등록 Mac의 워크룸 열기와 같은 Wi‑Fi 워크룸 다시 열기에서도');
    // ON only widens (coordinator 2026-12-20): biometrics still work, so the footer must not say the passcode comes 「대신」
    // (instead of) Face ID/Touch ID. iPad mini simulator, device loop 2026-12-21.
    const explanation = between(withoutComments(settings), 'static func explanation(method: String) -> String {', '\n    }');
    expect(explanation).not.toContain('대신');
    expect(explanation).toContain('\\(method)가 안 될 때');
    // Plain words, no raw cut-off date (device lane 2026-12-21); the per-Mac line below still says which Mac needs a new QR.
    expect(settings).toContain('예전에 등록했거나 「생체 인증만」으로 등록한 Mac은 기기 암호를 쓰려면 Mac의 새 QR로 다시 등록해야 합니다.');
    expect(settings).not.toContain('2026-10-27 전에');
    expect(settings).toContain('guard passcodeCapable else { return "생체 인증만 · 다시 등록해야 암호 사용" }');
    const reload = between(withoutComments(settings), 'private func reload()', '\n    }\n');
    expect(reload).toContain('ScreenMacStore.load()');
    expect(reload).toContain('mac.authentication == .deviceOwner');
    expect(reload).not.toMatch(/LAContext|evaluatePolicy|FaceIDApprovedSigner|deviceKey/);
  });
  test('biometric-only by design: community keys, cross-device approval, the Mac password vault, the enroll', () => {
    for (const name of ['ScreenCommunityUseSession.swift', 'ScreenUnifiedEnrollment.swift', 'ScreenCommunityDevices.swift',
      'PublicCommunityEnrollment.swift', 'ScreenMacStore.swift']) expect(app(name)).not.toContain('PhoneUnlock');
    expect(read('native/screen-control/Sources/ScreenControlCore/WorkroomPeerApproval.swift')).not.toContain('PhoneUnlock');
    expect(between(app('LANWorkroomView.swift'), 'case "approve":', 'default:')).not.toContain('PhoneUnlock');
  });
});
