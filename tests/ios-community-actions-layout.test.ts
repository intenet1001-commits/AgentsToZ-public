/**
 * 「커뮤니티 기능」 on the iPhone (mobile/ios/App/CommunityActionsView.swift + CommunityActions.swift).
 * 2026-11-08, iPhone 17 Pro: a 「사용할 기능」 picker came first and emptied the Mac list on every switch, so each feature
 * read as its own step (「하나씩 선택하는 것이지 한 번에 되는 게 아닌」). One use start already carries every approved
 * feature (ScreenUnifiedEnrollment.requireUse starts it with all of them); the screen now lists every Mac with its
 * features after that one start, and one tap connects. XCUITest cannot reach this without a real community enrollment.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// The repository root, not the process cwd: `bun run test` runs with `--cwd tests`.
const repo = (path: string) => join(import.meta.dir, '..', path);
const actions = readFileSync(repo('mobile/ios/App/CommunityActions.swift'), 'utf8');
const view = readFileSync(repo('mobile/ios/App/CommunityActionsView.swift'), 'utf8');
const enrollment = readFileSync(repo('mobile/ios/App/ScreenUnifiedEnrollment.swift'), 'utf8');

function slice(source: string, start: string, end: string): string {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

test('no feature is picked first: one start lists every approved Mac with all of its features', () => {
  expect(view).not.toContain('Picker("사용할 기능"');
  expect(view).not.toContain('selectedPurpose');
  expect(actions).not.toContain('func changePurpose(');
  // The one use episode is started with every approved capability, so listing the others needs no new authentication.
  expect(enrollment).toContain('capabilities: authorization.body.capabilities, authority: authority)');
  const start = slice(actions, 'func start(reuseOnly:', 'func connect(_ target: String, purpose next:');
  // The remote work sheet asks only for the features that its Mac picker presents.
  expect(start).toContain('only.map { [$0] } ?? (includeScreen ? permittedPurposes.filter { $0 == .agent || $0 == .teams || $0 == .browser } : permittedPurposes)');
  expect(view).toContain('features.contains(.browser) { workAction("Mac 브라우저", "safari", .browser, mac) }');
  expect(start).toContain('for feature in features {');
  expect(start).toContain('try await center.unified.actionTargets(for:feature,refresh:true)');
  expect(start).toContain('macs = listed; offers = offered');
  // The 「커뮤니티 기능」 sheet draws every Mac with its features; 원격 작업·여러 Mac 질문 use their own pickers.
  expect(view).toContain('ForEach(fleetOnly || remoteWork || browserFocus ? [] : actions.macs,id:\\.body.deviceId) { mac in');
  expect(view).toContain('ForEach(actions.offers[mac.body.deviceId] ?? [],id:\\.self) { feature in');
  expect(view).toContain('await connectFeature(feature, to: mac)');
});

test('a tap on a Mac\'s feature switches the channel and keeps the list (no re-authentication, no emptied list)', () => {
  const connect = slice(actions, 'func connect(_ target: String, purpose next:', 'private func connect(_ target: String, expectedEnrollment:');
  expect(connect).toContain('offers[target]?.contains(next) == true');
  expect(connect.indexOf('await useFeature(next)')).toBeLessThan(connect.indexOf('await connect(target'));
  const use = slice(actions, 'private func useFeature(', '\n');
  expect(use).toContain('await disconnect(); purpose = next');
  expect(use).not.toContain('macs = ');
  expect(use).not.toContain('requireUnifiedUse');
});

test('Mac Browser opens the current page using the same still-authorized Mac', () => {
  const shell = readFileSync(new URL('../mobile/ios/App/LANWorkroomView.swift', import.meta.url), 'utf8');
  expect(shell).toContain('CommunityActionsView(browserOnly: true)');
  const resume = slice(view, 'private func startBrowser(', 'private static let connectedID');
  expect(resume).toContain('actions.start(reuseOnly: reuseOnly, only: .browser)');
  expect(resume).toContain('allowed.first(where: { $0.body.enrollmentId == lastBrowserMac })');
  expect(resume).toContain('allowed.count == 1');
  expect(resume).toContain('expectedEnrollment: mac.body.enrollmentId');
  expect(resume).toContain('actions.selectedEnrollment == mac.body.enrollmentId');
  // The other sheets still list no tabs on a browser connect; 「Mac 브라우저」 asks for them only through the waiting preselect.
  expect(resume).toContain('loadContexts: !browserOnly, preselectBrowserWait: browserOnly');
});

// 2026-12-01 phone audit (ph-browser 1·2·4·5·7·8·9): 「허용」 was five taps away through 원격 작업, connecting opened Safari
// by itself, results were raw enum words in the status line, and the toolbar was three unlabeled glyphs.
test('「Mac 브라우저」 lists tabs when the Mac offers `waiting` and picks the single tab or the one whose AI waits', () => {
  const open = slice(actions, 'private func open(_ target: String', 'private func installManifest(');
  expect(open).toContain('let browserWait = preselectBrowserWait && selected == .browser && offersBrowserWaiting');
  expect(open).toContain('let listed = commands.contains(where: { $0.op == list && $0.mode == "query" })');
  expect(open).toContain('if browserWait, listed, generation == epoch { try await preselectBrowserTab(listFirst: !loadContexts) }');
  const pick = slice(actions, 'private func waitingBrowserContext()', 'private static let browserWaitProbeLimit');
  expect(pick).toContain('if choices.count == 1 { return choices[0].id }');
  expect(pick).toContain('guard choices.count <= Self.browserWaitProbeLimit else { return nil }');
  expect(pick).toContain('return waiting.count == 1 ? waiting[0] : nil');
  // A tab the Mac cannot read is skipped and counted as unread; a stale answer from the previous tab is never reused.
  expect(pick).toContain('browserWaiting = nil\n            do { _ = try await query("waiting",["context":choice.id]) } catch MobileQueryUnavailable.notRead {}');
  expect(pick).toContain('if let read = browserWaiting { if read.isWaiting { waiting.append(choice.id) } } else { unread += 1 }');
  expect(pick).toContain('browserWaitingTabs = waiting.count; browserWaitProbeComplete = unread == 0');
  // Bounded reads, once per connect: no loop outside the listed tabs and no timer.
  expect(actions).toContain('private static let browserWaitProbeLimit = 4');
  expect(pick).not.toContain('Task.sleep');
  // The preselected tab is read exactly like a tapped one.
  const select = slice(actions, 'private func selectBrowserContext(', 'private func waitingBrowserContext()');
  expect(select).toContain('_ = try await query("observe",["context":id])');
  expect(select).toContain('if offersBrowserWaiting { _ = try await query("waiting",["context":id]); if browserWaiting != nil { browserWaitReadFor = id } }');
});

// Review 2026-12-01: one failed preselect read used to close the whole browser connection from the main entry.
test('the connect-time look is best-effort: a read the Mac cannot make keeps the connection', () => {
  const preselect = slice(actions, 'private func preselectBrowserTab(', 'private func waitingBrowserContext()');
  expect(preselect).toContain('if listFirst { _ = try await query("contexts") }');
  // Only a broken channel (query already disconnected, so the epoch moved) fails the connect.
  expect(preselect).toContain('guard generation == epoch, client != nil else { throw error }');
  expect(preselect).toContain('browserProbing = true; defer { browserProbing = false }');
  // The host answers a failed read with {outcome:'unknown',code:'MOBILE_QUERY_UNAVAILABLE'} — a sound reply, not malformed.
  expect(actions).toContain('v["code"] as? String == "MOBILE_QUERY_UNAVAILABLE" { throw MobileQueryUnavailable.notRead }');
  const query = slice(actions, 'private func query(_ op: String', 'func nextChoices()');
  expect(query.indexOf('catch MobileQueryUnavailable.notRead')).toBeGreaterThan(-1);
  expect(query.indexOf('catch MobileQueryUnavailable.notRead')).toBeLessThan(query.indexOf('catch { await disconnect(); throw error }'));
  expect(actions).toContain('if case MobileQueryUnavailable.notRead = error { return MobileBrowserWaiting.queryUnavailable }');
  // The host side of that shape, so this test notices if it changes.
  const host = readFileSync(repo('src/communityMobileControlHost.ts'), 'utf8');
  expect(host).toContain("raw=canonical({outcome:'unknown',code:'MOBILE_QUERY_UNAVAILABLE'})");
});

test('「없습니다」 only after a waiting read answered; several, unread, unsupported and probing are said as such', () => {
  const status = slice(view, 'private var browserWaitStatus: (text: String, id: String)', 'private var browserFocusMessage');
  expect(status).toContain('if !actions.offersBrowserWaiting {');
  expect(status).toContain('return actions.browserWaitReadFor == id ? ("AI가 기다리는 확인이 없습니다.", "browserWaitNone")');
  expect(status).toContain('"browserWaitUnread"');
  expect(status).toContain('if let count = actions.browserWaitingTabs, count >= 2 {');
  expect(status).toContain('if actions.browserWaitingTabs == 0, actions.browserWaitProbeComplete {');
  expect(status).toContain('return ("탭을 고르면 AI가 기다리는 확인을 볼 수 있습니다.", "browserWaitPickTab")');
  // "Nothing waiting" appears exactly twice: after a read of the chosen tab, and after every probed tab answered.
  expect(status.match(/"browserWaitNone"/g)?.length).toBe(2);
  const tab = slice(view, '@ViewBuilder private var browserTab: some View', 'private var browserWaitStatus');
  expect(tab).toContain('if actions.browserProbing {');
  expect(tab).toContain('.accessibilityIdentifier("browserWaitProbing")');
  expect(tab).not.toContain('다른 탭은 아래에서 고르세요');
});

test('focus mode still shows a refused read or failed list: the status line moves into the tab section', () => {
  const tab = slice(view, '@ViewBuilder private var browserTab: some View', 'private var browserWaitStatus');
  expect(tab).toContain('if browserFocus, let said = browserFocusMessage {');
  expect(tab).toContain('.accessibilityIdentifier("browserStatusLine")');
  const said = slice(view, 'private var browserFocusMessage: String?', 'private var browser: some View');
  expect(said).toContain('guard said != MobileCommunityActions.connectedMessage, !said.isEmpty else { return nil }');
  expect(actions).toContain('message = Self.connectedMessage }');
});

test('connecting never opens Safari by itself; 「이 기기에서 페이지 열기」 stays an explicit button', () => {
  const connectFeature = slice(view, 'private func connectFeature(', 'private var browserFocus');
  expect(connectFeature).not.toContain('continueBrowser()');
  expect(connectFeature).not.toContain('browserContinuation');
  const browser = slice(view, 'private var browser: some View', '\n}\n');
  expect(browser).toContain('Button("이 기기에서 페이지 열기",systemImage:"safari")');
  expect(browser).toContain('if let url = await actions.continueBrowser() { browserContinuation = ContinuedBrowserPage(url:url) }');
  expect(view.match(/continueBrowser\(\)/g)?.length).toBe(1);
});

test('connected from 「Mac 브라우저」, the waiting card is the first Form section and the rest is one line', () => {
  const form = slice(view, 'Form {', 'if remoteWork { remoteWorkPicker }');
  const focus = form.indexOf('if browserFocus {');
  expect(focus).toBeGreaterThan(-1);
  // Nothing else is drawn in the Form before the focus branch, and its first section is the waiting card.
  expect(form.slice(0, focus)).not.toContain('Section');
  expect(form.slice(focus)).toMatch(/if browserFocus \{\s*browserTab\s*browserMacLine\s*\} else \{/);
  expect(view).toContain('private var browserFocus: Bool { browserOnly && actions.connected && actions.purpose == .browser && !changingBrowserMac }');
  const line = slice(view, 'private var browserMacLine: some View', '/// F12: what the AI waits for');
  expect(line).toContain('Text("\\(connectedName) · 연결됨")');
  expect(line).toContain('Button("바꾸기") { changingBrowserMac = true }');
  expect(line).toContain('.frame(minHeight: 44)');
  // The sign-in line, the Mac list and the 60-minute footer are skipped while focused, and the 「연결됨」 block is not repeated.
  expect(view).toContain('ForEach(fleetOnly || remoteWork || browserFocus ? [] : actions.macs');
  expect(view).toContain('if !browserFocus { Section {');
  expect(view).toContain('if !browserFocus { browserTab }');
  const tab = slice(view, '@ViewBuilder private var browserTab: some View', 'private var browser: some View');
  expect(tab).toContain('Section("연결한 브라우저 탭")');
  expect(tab).toContain('"AI가 기다리는 확인이 없습니다."');
});

test('after 「허용」 or a stop, the result stays in the tab section where the card was', () => {
  const tab = slice(view, '@ViewBuilder private var browserTab: some View', 'private var browser: some View');
  expect(tab).toContain('if actions.contextID != nil || actions.browserResult != nil || browserFocus {');
  expect(tab).toContain('if let result = actions.browserResult {');
  expect(tab).toContain('.accessibilityIdentifier("browserWaitResult")');
  expect(actions).toContain('message = said; browserWaiting = nil; browserResult = said');
  expect(actions).toContain('if purpose == .browser { browserResult = MobileBrowserWaiting.unknownResult }');
});

test('outcomes and refusals are Korean sentences from AgentsToZCore; no raw enum is shown', () => {
  expect(actions).not.toMatch(/"브라우저 조작 결과: \\\(/);
  expect(actions).not.toMatch(/"작업 상태: \\\(/);
  expect(actions).toContain('message = MobileBrowserWaiting.resultText(outcome) + " 원래 영수증만 조회할 수 있습니다."');
  expect(actions).toContain('message = MobileBrowserWaiting.refusalText(code)');
  expect(actions).toContain('message = MobileBrowserWaiting.resultText(outcome); browserResult = message; return true');
});

test('decision buttons are full-width, 44pt, named, and the stop asks once first', () => {
  const card = slice(view, '@ViewBuilder private func browserWait(', '@ViewBuilder private var browserTab');
  expect(card).toContain('Text(waiting.approveLabel).frame(maxWidth: .infinity).frame(minHeight: 44)');
  expect(card).toContain('Text(MobileBrowserWaiting.takeActionName).frame(maxWidth: .infinity).frame(minHeight: 44)');
  expect(card.match(/\.frame\(minHeight: 44\)/g)?.length).toBe(2);
  expect(card).toContain('.buttonStyle(.borderedProminent)');
  expect(card).toContain('.buttonStyle(.bordered)');
  // The take button only opens the confirmation; the effect is sent from the confirmation's own button.
  expect(card).toContain('Button(role:.destructive) { takeConfirmation = true } label:');
  const confirm = card.slice(card.indexOf('.confirmationDialog(MobileBrowserWaiting.takeActionName'));
  expect(confirm).toContain('Button(MobileBrowserWaiting.takeActionName,role:.destructive) { human(); Task { await actions.takeBrowserBack() } }');
  expect(card.indexOf('takeBrowserBack')).toBeGreaterThan(card.indexOf('.confirmationDialog('));
  // One name everywhere.
  expect(view).not.toContain('"AI 멈추기"');
  expect(view).not.toContain('허용 · 이 동작 한 번');
});

test('the workspace toolbar is one 「Mac」 menu with worded items that keep their identifiers', () => {
  const shell = readFileSync(repo('mobile/ios/App/LANWorkroomView.swift'), 'utf8');
  const toolbar = slice(shell, '.toolbar {\n                Menu {', '.accessibilityIdentifier("workroomMacMenu")');
  expect(toolbar).toContain('Label("Mac", systemImage: "desktopcomputer").labelStyle(.titleAndIcon)');
  for (const [label, id] of [['Mac 화면', 'workroomScreenMacs'], ['Mac 브라우저', 'workroomMacBrowser'], ['연결 설정', 'workroomConnectionSettings']]) {
    expect(toolbar).toMatch(new RegExp(`Button\\("${label}", systemImage: "[a-z.0-9]+"\\) \\{[^}]*\\}\\s*\\.accessibilityIdentifier\\("${id}"\\)`));
  }
  expect(shell.match(/accessibilityIdentifier\("workroom(ScreenMacs|MacBrowser|ConnectionSettings)"\)/g)?.length).toBe(3);
});

test('「모든 Mac에 같은 질문」 only with two or more Macs, and it runs on the OPS feature whichever feature was open', () => {
  // Two or more Macs in this sheet (「여러 Mac에 묻기」 chooses them itself, so one is enough there), or cards to read.
  expect(view).toContain('if (!remoteWork || showWorkFleet) && (actions.fleetMacs.count > (fleetOnly ? 0 : 1) || actions.fleet != nil) { fleetAsk }');
  expect(actions).toContain('macs.filter { offers[$0.body.deviceId]?.contains(.agent) == true }');
  for (const entry of ['func askFleet(', 'func fleetSendUnsent(', 'func fleetCheckAnswers(', 'func fleetReadReceipt(']) {
    const body = actions.slice(actions.indexOf(entry), actions.indexOf('\n    }\n', actions.indexOf(entry)));
    expect(body).toContain('await useFeature(.agent)');
    expect(body).not.toContain('purpose == .agent,');
  }
});

test('every original-work record stays listed with its Mac and feature; acting on one opens its own feature', () => {
  expect(actions).toContain('records = try journal.records(ownerHash:owner) //');
  expect(view).toContain('Text("\\(record.targetName) · \\(record.purpose.title)")');
  for (const entry of ['func openRecordedResult(', 'func recover(']) {
    const head = actions.slice(actions.indexOf(entry), actions.indexOf('do {', actions.indexOf(entry)));
    expect(head).toContain('await useFeature(record.purpose)');
  }
});

test('rows holding several buttons are borderless, so one tap fires one button', () => {
  const records = slice(view, 'Section("이 기기의 원래 작업 기록")', '.onChange(of:actions.connected)');
  expect(records).toContain('.buttonStyle(.borderless)');
  const browser = slice(view, 'private var browser: some View', '\n}\n');
  expect(browser).toContain('.buttonStyle(.borderless)');
});

test('the missing-feature hint is one short line and appears only when a feature is missing', () => {
  // In 원격 작업 the hint belongs to the registration screen once the use session is live, not above the Mac picker.
  expect(view).toContain('browserOnly ? actions.missingPurposes.contains(.browser) : !actions.missingPurposes.isEmpty');
  expect(view).toContain('&& (!remoteWork || !actions.workUseReady) {');
  expect(actions).toContain('return "승인 범위에 없는 기능: \\(missingPurposes.map(\\.title).joined(separator:" · "))"');
});

test('the focused card can read the tabs again, says when there is no tab, and 「바꾸기」 has a way back', () => {
  // 「다시 확인」: only while focused with no tab chosen; it lists again and repeats the bounded look (reads only).
  const tab = slice(view, '@ViewBuilder private var browserTab: some View {', 'private var browserWaitStatus');
  expect(tab).toContain('} else if browserFocus, actions.offersBrowserWaiting {');
  expect(tab).toContain('Button("다시 확인",systemImage:"arrow.clockwise") { human(); Task { await actions.recheckBrowserWaiting() } }');
  expect(tab).toContain('.accessibilityIdentifier("browserWaitRecheck")');
  const recheck = slice(actions, 'func recheckBrowserWaiting() async {', 'func refreshSelection() async {');
  expect(recheck).toContain('guard !busy, connected, purpose == .browser, offersBrowserWaiting else { return }');
  expect(recheck).toContain('try await preselectBrowserTab(listFirst: true)');
  expect(recheck).not.toContain('effect(');
  // No tab is not 「탭을 고르면」.
  const status = slice(view, 'private var browserWaitStatus', 'private var browserFocusMessage');
  expect(status.indexOf('"browserWaitNoTabs"')).toBeGreaterThan(-1);
  expect(status.indexOf('"browserWaitNoTabs"')).toBeLessThan(status.indexOf('"browserWaitPickTab"'));
  expect(status).toContain('if actions.choices.isEmpty, !actions.choicesHaveMore {');
  // 「그대로 두기」 returns to the focused card while still connected.
  expect(view).toContain('if browserOnly && actions.connected && actions.purpose == .browser && changingBrowserMac {');
  expect(view).toContain('Button("그대로 두기") { changingBrowserMac = false }');
});

test('a read the Mac could not make is not described as a broken connection in the list and page-open paths', () => {
  const next = slice(actions, 'func nextChoices() async {', 'func choose(_ id: String) async {');
  expect(next).toContain('catch MobileQueryUnavailable.notRead { message = "Mac이 지금 다음 목록을 읽지 못했습니다. 연결과 지금 목록은 그대로이고 아무것도 실행하지 않았습니다." }');
  expect(next.indexOf('catch MobileQueryUnavailable.notRead')).toBeLessThan(next.indexOf('Mac에 다시 연결해 처음부터 확인하세요'));
  const open = slice(actions, 'func continueBrowser() async -> URL? {', 'private func suspend()');
  expect(open).toContain('} catch MobileQueryUnavailable.notRead {');
  expect(open.indexOf('catch MobileQueryUnavailable.notRead')).toBeLessThan(open.indexOf('연결과 브라우저 상태를 확인하세요'));
});

// D13 (2026-12-08): a Mac may be registered with the browser feature and without 「이 Mac 화면 보기 허용」. The button
// showed for it anyway, the press opened nothing, and the status line said this (registered) iPhone was not registered.
test('「Mac 화면으로 이어 보기」 is offered only for a Mac that receives screens, and a missing screen is not called an unregistered phone', () => {
  const mac = slice(actions, 'var connectedBrowserMac: CommunityAuthorization? {', 'func openWorkScreen(');
  expect(mac).toContain('center.unified.authorization?.body.capabilities.contains(.screenView) == true else { return nil }');
  expect(mac).toContain('return macs.first { $0.body.deviceId == selectedTarget && $0.body.enrollmentId == selectedEnrollment && $0.body.capabilities.contains(.receiveView) }');
  // The same rule the screen list itself applies, so the button and the list cannot disagree.
  expect(enrollment).toContain('$0.body.enrollmentId != own.body.enrollmentId && $0.body.capabilities.contains(.receiveView) }.map { peer in');
  expect(view).toContain('if let mac = actions.connectedBrowserMac {');

  const open = slice(actions, 'func openWorkScreen(', 'private func useFeature(');
  // A stale list can still reach the press: with this phone's approval current, the code means the Mac is not listed.
  expect(open).toContain('} catch ScreenCommunityError.service("NOT_ENROLLED") where center.unified.authorization?.isCurrent() == true {');
  expect(open.indexOf('catch ScreenCommunityError.service("NOT_ENROLLED") where')).toBeLessThan(open.indexOf('} catch { message = Self.describe(error); return nil }'));
  expect(open).toContain('message = center.unified.useSession.isUsable ? Self.screenNotListed(peer.body.name) : Self.screenUseEnded');
  const listed = slice(open, 'nonisolated static func screenNotListed(_ name: String) -> String {', '\n    }');
  expect(listed).toContain('이 기기가 화면을 볼 수 있는 Mac 목록에 ‘\\(name)’이(가) 없습니다.');
  expect(listed).toContain('「\\(CommunityCapability.receiveView.title)」');
  expect(open).toContain('nonisolated static let screenUseEnded = "공통 사용이 끝나 화면을 열지 못했습니다. 「\\(MobileScreenCommunity.startUseAction)」으로 다시 시작해 주세요."');
  // Neither line tells a registered phone to register again.
  expect(listed).not.toContain('등록되지 않았습니다');
  // The thrown code itself is unchanged: the Mac screen list (ScreenViewerView) reads it too.
  expect(enrollment).toContain('guard let target = screenTargets.first(where: { $0.peer.body.deviceId == deviceID }), target.peer.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }');
});

// D14 (2026-12-08): on a phone whose approval lacks the sheet's feature, 「한 번 인증하고 사용 시작」 stayed enabled. It
// asked for Face ID, opened a use session, failed the capability check and said 「커뮤니티 등록을 확인하지
// 못했습니다(NOT_AUTHORIZED). 다시 조회해 주세요.」; 「Mac 브라우저 새로고침」 then repeated it.
test('a start the approval cannot cover asks for no Face ID, is disabled, and names the missing feature', () => {
  // The capability is checked against the approval that was just read, before the use session (Face ID) starts.
  const use = slice(enrollment, 'func requireUse(account: MobileCommunityAccount, for capability: CommunityCapability = .screenView)', 'func startUse(account: MobileCommunityAccount) async {');
  const guard = 'guard authorization.body.capabilities.contains(capability) else { throw ScreenCommunityError.service("NOT_AUTHORIZED") }';
  expect(use).toContain(guard);
  expect(use.indexOf('try await refresh(account: account)')).toBeLessThan(use.indexOf(guard));
  expect(use.indexOf(guard)).toBeLessThan(use.indexOf('try await useSession.start(authorization: authorization'));

  const needs = slice(actions, 'func startNeedsApproval(includeScreen: Bool = false, only: CommunityMobileControlPurpose? = nil) -> Bool {', 'private func approvalNeeded(');
  // No approval loaded is not 「missing」: the start reads the approval itself, so the button stays usable then.
  expect(needs).toContain('guard let approved = center.unified.authorization?.body.capabilities else { return false }');
  expect(needs).toContain('if let only { return !approved.contains(only.capability) }');
  expect(needs).toContain('return permittedPurposes.isEmpty && !(includeScreen && approved.contains(.screenView))');

  // The failure that still gets through (an open use on the sheet's first read) names the feature and the next step.
  const start = slice(actions, 'func start(reuseOnly:', 'func startNeedsApproval(');
  expect(start).toContain('if case ScreenCommunityError.service("NOT_AUTHORIZED") = error, startNeedsApproval(includeScreen: includeScreen, only: only) {');
  expect(start).toContain('message = approvalNeeded(only: only)');
  expect(start).toContain('} else { message = Self.describe(error) }');
  const words = slice(actions, 'private func approvalNeeded(only: CommunityMobileControlPurpose?) -> String {', '\n    }');
  expect(words).toContain('let feature = only.map { "「\\($0.title)」 기능이" } ?? "이 화면에서 쓰는 기능이"');
  expect(words).toContain('center.unified.isWaitingForApproval ? "보낸 등록 요청이 승인되면 다시 시작해 주세요." : "커뮤니티 등록에서 이 기능을 함께 요청해 승인받은 뒤 다시 시작해 주세요."');
  expect(words).toContain('return "이 기기의 승인 범위에 \\(feature) 없어 Mac 목록을 불러오지 않았습니다. \\(next)"');
  expect(words).not.toMatch(/다시 조회|인터넷|네트워크/);

  // Both buttons that would run that start are disabled on it; the hint and its request button stay right below.
  const section = slice(view, 'Text(actions.message).font(.subheadline).foregroundStyle(.secondary).accessibilityIdentifier("communityActionsStatus")', '} footer: {');
  expect(section).toContain('}.disabled(actions.busy || actions.startNeedsApproval(only: .browser))');
  expect(section).toContain('.disabled(actions.busy || actions.startNeedsApproval(includeScreen: remoteWork, only: browserOnly ? .browser : nil))\n                            .accessibilityIdentifier("communityActionsStart")');
  expect(section).not.toContain('.disabled(actions.busy).accessibilityIdentifier("communityActionsStart")');
  expect(section.indexOf('"communityActionsStart"')).toBeLessThan(section.indexOf('"communityActionsApprovalHint"'));
  expect(section).toContain('Button(actions.approvalButtonTitle,systemImage:"checkmark.seal") { actions.prepareAllFeatures(); enrolling = true }');
  // The request button itself never depends on the missing feature.
  expect(section).toContain('.disabled(actions.busy).accessibilityIdentifier("communityActionsRequestAll")');
});
