/**
 * The iOS wiring of 「등록된 모든 Mac에 같은 질문」 (mobile/ios/App/CommunityActions.swift), the home screen's
 * 「승인·중단 바로 가기」 and the read-only effort label. The rules themselves are unit-checked in
 * mobile/ios/AgentsToZCore/Tests/AgentsToZCoreTests/FleetAskLedgerTests.swift; this guards the order of the app's calls,
 * which XCUITest cannot reach without a real community enrollment.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// The repository root, not the process cwd: `bun run test` runs with `--cwd tests`.
const repo = (path: string) => join(import.meta.dir, '..', path);
import {FLEET_NATIVE_LINKS_NOTE, FLEET_OPS_MEMORY_MAC_ONLY} from '../src/remoteControlScreenText';

const actions = readFileSync(repo('mobile/ios/App/CommunityActions.swift'), 'utf8');
const view = readFileSync(repo('mobile/ios/App/CommunityActionsView.swift'), 'utf8');
const home = readFileSync(repo('mobile/ios/App/ScreenMacsSection.swift'), 'utf8');

function body(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

test('each Mac mints its own id after connecting and before its own send, with the journal written first', () => {
  const send = body(actions, 'private func fleetSend(', 'func fleetCheckAnswers(');
  const order = ['try await open(deviceID)', 'CommunityMobileControlOperation.make()', 'fleet?.beginSend(', 'journal.prepare(', '.effect(purpose:.agent'];
  const positions = order.map(step => send.indexOf(step));
  for (const position of positions) expect(position).toBeGreaterThan(-1);
  expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  expect(send.split('CommunityMobileControlOperation.make()')).toHaveLength(2);
  // No id is minted once for all Macs.
  const loop = body(actions, 'func askFleet(', 'private func fleetSend(');
  expect(loop).not.toContain('CommunityMobileControlOperation.make');
  expect(loop).toContain('for deviceID in pending { await fleetSend(deviceID) }');
});

test('after the journal entry an error is unknown (never a resend); before it, nothing left', () => {
  const send = body(actions, 'private func fleetSend(', 'func fleetCheckAnswers(');
  const failure = send.slice(send.indexOf('} catch {'));
  expect(failure).toContain('journal.markUnknown(record.id');
  expect(failure).toContain('fleet?.markUnknown(deviceID)');
  expect(failure).toContain('fleet?.markNotSent(deviceID');
  expect(failure.indexOf('if let record')).toBeLessThan(failure.indexOf('markNotSent'));
});

test('an unknown card reads only the receipt of its original id; answers use the existing status query', () => {
  const receipt = body(actions, 'func fleetReadReceipt(', 'func fleetClear(');
  expect(receipt).toContain('.receipt(operation:record.operation)');
  expect(receipt).not.toContain('.effect(');
  expect(receipt).not.toContain('CommunityMobileControlOperation.make');
  const answers = body(actions, 'func fleetCheckAnswers(', 'func fleetReadReceipt(');
  expect(answers).toContain('.query(purpose:.agent,command:command("status"');
  expect(answers).not.toContain('.effect(');
});

test('one card per Mac framed as another device\'s answer: 결론 and 근거, nothing merged', () => {
  expect(view).toContain('Text("다른 기기의 답 · \\(entry.name)")');
  expect(view).toContain('Text("결론")');
  expect(view).toContain('Text("근거")');
  expect(view).toContain('"근거 없음"');
  expect(view).toContain('원래 요청 결과만 조회');
  expect(view).toContain('보내지 못한 Mac에 다시 보내기');
});

test('the effort label is read only and the home shortcuts match the web card\'s note', () => {
  expect(actions).toContain('effortLabel = MacEffortLabel.text(');
  expect(view).toContain('LabeledContent("현재 에포트",value:actions.effortLabel)');
  expect(view).toContain('MacEffortLabel.changesOnThatMac');
  // The web card points to this section by name; shared OPS memory is approved only on the Mac.
  expect(FLEET_NATIVE_LINKS_NOTE).toContain('「승인·중단 바로 가기」에서 등록·승인 대기와 원격 차단을');
  expect(FLEET_NATIVE_LINKS_NOTE).toContain('「중단 바로 가기」에서 원격 차단을 엽니다.');
  expect(home).toContain('"승인·중단 바로 가기"');
  expect(home).toContain('"중단 바로 가기"');
  expect(home).toContain(`"${FLEET_OPS_MEMORY_MAC_ONLY}"`);
  expect(home).toContain('ScreenUnifiedEnrollmentView()');
  expect(home).toContain('ScreenRemoteStopMenu(mac: mac');
  expect(home).toMatch(/if center\.administrator \{\s*Button\("등록·승인 대기"/);
});

test('the bundled Workroom can open the existing Mac picker with no question or automatic authentication', () => {
  const shell = readFileSync(repo('mobile/ios/App/LANWorkroomView.swift'), 'utf8');
  const bridge = body(shell, 'fileprivate func receiveCommunityPresentation(', 'func clearFleetAskRequest(');
  expect(bridge).toContain('guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil');
  expect(bridge).toContain('message.webView === webView');
  expect(bridge).toContain('message.frameInfo.isMainFrame, pageOriginMatches(message.frameInfo.securityOrigin)');
  expect(bridge).toMatch(/let body = message\.body as\? String else \{ return \}[\s\S]*guard body == "open" else \{ return \}\s*switch message\.name/);
  expect(bridge).toContain('case "agentstozFleetAsk": fleetAskRequested = true');
  expect(bridge).not.toContain('askFleet');
  expect(shell).toContain('CommunityActionsView(fleetOnly: true)');
  expect(view).toContain('if fleetOnly { await actions.start(reuseOnly: true) }');
  expect(view).toContain('if !fleetOnly && !remoteWork && fleetChosen.isEmpty');
  const reuse = body(actions, 'if reuseOnly {', '} else {');
  expect(reuse).toContain('center.unified.liveUse');
  expect(reuse).not.toContain('requireUnifiedUse');
});

test('remote work selects the signed enrollment and opens only its verified route', () => {
  const shell = readFileSync(repo('mobile/ios/App/LANWorkroomView.swift'), 'utf8');
  const bridge = body(shell, 'fileprivate func receiveCommunityPresentation(', 'func clearFleetAskRequest(');
  expect(bridge).toContain('case "agentstozRemoteWork": remoteWorkRequested = true');
  expect(bridge).not.toMatch(/start\(|effect\(|submit|sign/);
  expect(view).toContain('if remoteWork { await actions.start(reuseOnly: true, includeScreen: true) }');
  expect(view).toContain('seen.insert($0.body.enrollmentId).inserted');
  expect(view).toContain('.tag(mac.body.enrollmentId)');
  expect(view).toContain('expectedEnrollment: mac.body.enrollmentId');
  expect(view).toContain('communityTarget: target.peer, qrMac: qr, nearbyFirst: false');
  expect(actions).toContain('target.peer.body.enrollmentId == peer.body.enrollmentId');
  expect(actions).toContain('context.receiver.body.enrollmentId != expectedEnrollment');
});

test('the bundled feed can request a picker or an already registered Viewer without connecting itself', () => {
  const shell = readFileSync(repo('mobile/ios/App/LANWorkroomView.swift'), 'utf8');
  const registration = body(shell, 'if Self.presentsNativePickers(origin: origin, bundled: bundled != nil) {', '// WKWebView otherwise treats');
  expect(registration).toContain('for name in Self.presentationBridgeNames');
  expect(shell).toContain('static let presentationBridgeNames = ["agentstozFleetAsk", "agentstozRemoteWork", "agentstozScreenMacs", "agentstozScreenViewer", "agentstozScreenViewerIntent"]');
  const bridge = body(shell, 'fileprivate func receiveCommunityPresentation(', 'func clearFleetAskRequest(');
  expect(bridge).toContain('guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil');
  expect(bridge).toContain('message.webView === webView');
  expect(bridge).toContain('message.frameInfo.isMainFrame, pageOriginMatches(message.frameInfo.securityOrigin)');
  expect(bridge).toMatch(/let body = message\.body as\? String else \{ return \}[\s\S]*guard body == "open" else \{ return \}\s*switch message\.name/);
  expect(bridge).toContain('ScreenViewerHandoff.Request.applying(body, to: screenViewerRequest)');
  expect(bridge).toContain('case "agentstozScreenMacs": screenMacsRequested = true');
  expect(bridge).not.toMatch(/screenTarget|ScreenViewerView|connect\(|sign/);
  const open = body(shell, '.onChange(of: session.screenMacsRequested)', '.onChange(of: session.screenViewerRequest)');
  expect(open).toContain('session.clearScreenMacsRequest()');
  expect(open).toContain('if canPresentScreens { showScreenPicker(fingerprint: nil) }');
  const present = body(shell, 'private var canPresentScreens:', 'private func receiveScreenInvite(');
  expect(present).toContain('scenePhase == .active');
  expect(present).toContain('phoneInvite.wrappedValue == nil');
  expect(present).toContain('initialScreenFingerprint = fingerprint');
  expect(present).toContain('showingScreens = true');
  expect(present).not.toMatch(/connect\(|sign\(/);
  expect(shell).toContain('ScreenMacsSection(scannedInvite: .constant(nil), initialViewerFingerprint: initialScreenFingerprint, showsHeader: false)');
});

test('a recorded original effect reopens only to the enrollment it was signed for, before any request goes out', () => {
  for (const name of ['func openRecordedResult(', 'func recover(']) {
    const reopen = body(actions, name, 'try loadRecords()');
    expect(reopen).toContain('try await open(record.targetDeviceID, expectedEnrollment: record.targetEnrollmentID)');
    // The channel is refused on a mismatch, so the later owner/enrollment guard is a second fence, not the first one.
    expect(reopen).toContain('context.receiver.body.enrollmentId == record.targetEnrollmentID');
  }
  // Binding the enrollment never decides the target preselection: only remote work's own tap asks for that.
  const open = body(actions, 'private func open(_ target: String', 'private func installManifest(');
  expect(open).toContain('if preselectSingleTarget, selected == .agent, choices.count == 1, !choicesHaveMore {');
  expect(view).toContain('connectFeature(purpose, to: mac, preselectSingleTarget: true)');
  expect(view).toContain('expectedEnrollment: mac.body.enrollmentId, preselectSingleTarget: preselectSingleTarget');
  expect(body(actions, 'func openRecordedResult(', 'func createTeam(')).not.toContain('preselectSingleTarget');
});

test('a Mac list that could not be confirmed still shows this phone\'s own unknown requests', () => {
  const failed = body(actions, '} catch {\n            // The list is cleared', 'func connect(_ target: String, purpose next:');
  expect(failed).toContain('macs = []; offers = [:]; workScreens = []; try? loadRecords()');
  expect(failed).not.toContain('records = []');
});

test('two Macs sharing a name are told apart wherever a request names its target', () => {
  expect(view).toContain('Text(workMacLabel(mac)).tag(mac.body.enrollmentId)');
  const label = body(view, 'private func workMacLabel(', 'private var agentActions');
  expect(label).toContain('mac.body.enrollmentId.suffix(4)');
  // The connected header and the send button read the enrollment that actually opened, not a name lookup by device.
  expect(body(view, 'private var connectedName: String {', 'private static func symbol(')).toContain('workMacs.first(where: { $0.body.enrollmentId == enrollment })');
  expect(view).toContain('Button(remoteWork ? "\\(connectedName)에 요청 보내기" : "OPS에 요청 보내기")');
  expect(view).toContain('if remoteWork, let enrollment { workSelection = enrollment }');
});

test('a team plan is read, not started: the start sends back only what the Mac answered', () => {
  const plan = body(actions, 'func planTeam(', 'func forgetPlan()');
  expect(plan).toContain('supports("plan",mode:"query")');
  expect(plan).toContain('_ = try await query("plan"');
  // A plan decides nothing: no effect, and the previous plan is dropped before the read.
  expect(plan).not.toContain('effect(');
  expect(plan).toContain('teamPlan = nil; planExcluded = []');
  const start = body(actions, 'func startPlannedTeam()', 'func instruct(_ text: String, member:');
  expect(start).toContain('await effect("create",["plan":plan.reference,"revision":plan.revision,"digest":plan.digest])');
  // Nothing about the plan is rebuilt here, and a start whose result is unknown keeps the plan to read again.
  expect(start).toContain('if teamRef != nil { teamPlan = nil }');
  expect(start).not.toMatch(/digest\s*=|revision\s*=\s*UUID/);
  // A plan that was never started does not outlive the channel or the use session.
  for (const name of ['private func suspend()', 'func disconnect() async'])
    expect(body(actions, name, '\n    ')).toContain('teamPlan = nil; planExcluded = []; teamMembers = []');
});

test('a plan team keeps every member as its own evidence and addresses one at a time', () => {
  const read = body(actions, 'guard op == "status" else { throw ScreenCommunityError.malformed }', 'case .agentSettings:');
  // The older single-member answer and the plan answer never mix: a member list excludes the team-wide keys.
  expect(read).toContain('guard v["delivery"] == nil, v["report"] == nil, rows.count <= MobileTeamPlan.maximumMembers');
  expect(read).toContain('guard v["members"] == nil else { throw ScreenCommunityError.malformed }');
  const member = body(actions, 'private static func memberStatus(', 'private static func memberIdentifiers(');
  expect(member).toContain('"^m[1-9][0-9]?$"');
  // 「시작된 팀원의 실제 정지 결과를 확인한다」: a member with no session is reported apart from a confirmed stop.
  const stop = body(actions, 'if v["outcome"] as? String == "cancelled" {', 'guard op == "status"');
  expect(stop).toContain('try ActionJSON.exact(v,["outcome","closed","unstarted"])');
  expect(stop).toContain('시작 기록이 없는 팀원');
  expect(actions).toContain('await effect("instruct",["ref":teamRef,"generation":teamGeneration,"text":text,"member":member])');
  expect(actions).toContain('await effect("cancel",["ref":teamRef,"generation":teamGeneration,"member":member])');
});

test('the plan screen appears only where the Mac offers it, and the Mac sets the member ceiling', () => {
  // A Mac that never advertised 「팀 계획 확인」 keeps the single-member form it already serves.
  expect(view).toContain('if actions.contextID != nil && actions.supports("plan",mode:"query") { teamPlanning }');
  expect(view).toContain('else if actions.contextID != nil && actions.supports("create",mode:"effect") {');
  const planning = body(view, '@ViewBuilder private var teamPlanning: some View {', 'private var planExclusions');
  // 「팀 시작」 exists only after a plan came back, and 「구성 수정」 goes back to the rows the person typed.
  expect(planning).toContain('if let plan = actions.teamPlan, actions.teamRef == nil {');
  expect(planning).toContain('Button("팀 시작"');
  expect(planning).toContain('Button("구성 수정") { actions.forgetPlan() }');
  expect(planning).toContain('planMembers.count < MobileTeamPlan.maximumMembers');
  expect(planning).not.toContain('startPlannedTeam()\n');
  expect(actions).toContain('static let maximumMembers = 6');
  // An excluded member is always shown, with or without a startable plan.
  expect((planning.match(/planExclusions/g) ?? []).length).toBe(2);
});

// iPhone 17 Pro, TestFlight 3039 (2026-11-23): a phone paired through the https portal before the portal was bundled kept
// that web workspace, got none of these bridges, and 「Mac 화면으로 열기」 did nothing. The https portal gets them too;
// a LAN page (http) never does, and the origin check still runs on every message.
test('the https portal workspace gets the same native picker bridges as the bundled one, a LAN page none', () => {
  const shell = readFileSync(repo('mobile/ios/App/LANWorkroomView.swift'), 'utf8');
  expect(shell).toContain('static func presentsNativePickers(origin: String, bundled: Bool) -> Bool { bundled || origin.hasPrefix("https://") }');
  const bundledOnly = body(shell, 'if let bundled, let handler = PortalSchemeHandler', 'if Self.presentsNativePickers(origin: origin, bundled: bundled != nil) {');
  expect(bundledOnly).not.toContain('WorkroomCommunityPresentationHandler');
  const open = body(shell, 'func openPortalWorkroom(threads: Bool) {', '}');
  expect(open).toContain('guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil, let webView');
  const bridge = body(shell, 'fileprivate func receiveCommunityPresentation(', 'func clearFleetAskRequest(');
  expect(bridge).toContain('pageOriginMatches(message.frameInfo.securityOrigin)');
});
