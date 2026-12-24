import {expect,test} from 'bun:test';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

// 2026-11-07, 1호's iPad: «사설망 · Cloudflare» stayed selected for every Mac, so a Mac without a private-network path on the
// same Wi‑Fi was refused before anything was tried. The route a Mac lacks now resolves to automatic (ScreenControlCore).
const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');

test('the iPhone/iPad viewer resolves the chosen route per Mac before connecting',()=>{
  const viewer=read('mobile/ios/App/ScreenViewerView.swift');
  const run=viewer.slice(viewer.indexOf('func run(mac: SavedScreenMac'),viewer.indexOf('let attempt = gate.start()'));
  expect(run).toContain('let route = route.resolved(hasPrivateNetwork: mac.privateNetwork != nil,');
  expect(run).toContain('hasRelay: mac.relay?.matches(fingerprint: pinned.fingerprint) == true)');
  for(const refusal of ['이 Mac의 사설망 경로가 없습니다','이 Mac에는 자체 중계 경로가 없습니다'])expect(viewer).not.toContain(refusal);
  const core=read('native/screen-control/Sources/ScreenControlCore/DesktopControls.swift');
  expect(core).toContain("case .privateNetwork where !hasPrivateNetwork, .internet where !hasRelay: return .automatic");
  expect(read('native/screen-control/Sources/ScreenControlCore/ScreenConnectionPhase.swift')).toContain("‘화면 연결 경로’를 ‘자동’으로 바꾸면");
});

// 2026-11-08, iPhone 17 Pro → 3호 over Cloudflare: 3호's Screen refused it (`safety-not-ready`) and the phone said only
// 「연결이 끊겼습니다」. A community refusal now reaches the phone with the Mac's name and the watcher steps.
test('the phone names why a Mac refused its community connection, and draws no stale Mac count',()=>{
  const viewer=read('mobile/ios/App/ScreenViewerView.swift');
  // 2026-11-20 (d30487e9): a community attempt that failed for another reason names that reason before the generic one.
  expect(viewer).toContain('?? (error as? CommunityScreenConnectError)?.message(name: mac.macName)\n                ?? (communityTarget == nil ? nil : ScreenConnectionPhase.communityFailure(error)) ?? Self.message(for: error)');
  expect(viewer).toContain('case let error as CommunityScreenConnectError: error.message(name: "Mac")');
  const devices=read('mobile/ios/App/ScreenCommunityDevices.swift');
  expect(devices).not.toContain('Mac \\(macs.count)대');
  expect(devices).toContain('message = "\\(directory.name) · 각 Mac을 따로 등록하지 않습니다."');
});

// 2026-11-08, after v2522: a phone registered at a Mac by QR watches that Mac only once it turned on that Mac's 「알림 받기」
// (the relay counts it in `watching`). The phone offers the switch the moment it registers and marks a Mac whose alerts are off.
test('the phone offers a Mac its 「알림 받기」 right after registering, and says when it is off', () => {
  const sheet = read('mobile/ios/App/ScreenRegistrationSheet.swift');
  expect(sheet).toContain('registeredMac = saved');
  expect(sheet).toContain('Task { alertNotice = await ScreenPushCenter.shared.subscribe(mac); subscribing = false }');
  expect(sheet).toContain('"이 Mac의 \\(CommunityApprovalGuide.phoneAlertAction) · \\(BiometricApproval.methodName)"');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  // One short line (2026-12-17): the route is no longer named on the row — its ⋯ › 「연결 경로」 shows the choice.
  expect(macs).toContain('ScreenRowRoute.rowDetail(community: mac.communityID != nil, qr: mac.communityID == nil, alertsOff: alertsOff(mac))');
  expect(read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenRowRoute.swift')).toContain('return alertsOff ? kind + " · 알림 꺼짐" : kind');
  expect(macs).toContain('return ScreenPushCenter.shared.subscriptionState(for: mac) != .stored');
  const push = read('native/screen-control/Sources/ScreenHost/ScreenPush.swift');
  expect(push).toContain('self?.roundAnswered(reaching: ids.count, watching: round.watching ?? 0)');
  expect(push).toContain('let watched = phones > 0 && watching > 0 ? date : nil');
});

// 2026-11-08, iPhone 17 Pro on TestFlight 2525: the community buttons shared one List row, so 「기능 한 번에 등록·공통 사용
// 인증…」 opened 「커뮤니티 등록 기기」 (with its leave button) instead; a phone with no Mac drew a route picker and no next step.
test('the community buttons tap one at a time, and a phone with no Mac is told the next step instead of a route picker', () => {
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  const controls = devices.slice(devices.indexOf('struct ScreenCommunityControls'), devices.indexOf('private struct ScreenCommunityManagementView'));
  expect(controls).toContain('.buttonStyle(.borderless)');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const body = macs.slice(macs.indexOf('var body: some View'), macs.indexOf('private func displayName('));
  expect(body.indexOf('if !availableMacs.isEmpty {')).toBeGreaterThan(-1);
  expect(body.indexOf('if !availableMacs.isEmpty {')).toBeLessThan(body.indexOf('Picker("기본 화면 연결 경로"'));
  expect(body).toContain('if community.unified.screenTargets.isEmpty && availableMacs.isEmpty && !community.busy && !community.unified.busy');
  // An approved phone whose use is not open yet has 「한 번 인증하고 사용 시작」 as its next step, not a QR; and a phone that
  // asked to join says nothing until its first refresh answered (2026-11-09: the sentence flashed for a registered phone).
  expect(body).toContain('&& ScreenRowRoute.saysNoMacYet(standing) && !showWorkroomAlerts {');
  expect(body).not.toContain('&& (community.unified.authorization == nil || community.unified.useSession.isUsable) {');
  expect(body).toContain('ScreenViewerDirectory(registered: macs, community: community).standing');
  const directory = macs.slice(macs.indexOf('@MainActor struct ScreenViewerDirectory {'));
  const standing = directory.slice(directory.indexOf('var standing: ScreenRowRoute.CommunityStanding {'), directory.indexOf('func nearbyRegistration('));
  expect(standing).toContain('let unified = community.unified');
  expect(standing).toContain('ScreenRowRoute.standing(hasPlan: unified.hasEnrollmentPlan, readSinceLaunch: unified.standingRead,');
  expect(standing).toContain('joined: unified.authorization != nil, useOpen: unified.useSession.isUsable,');
  expect(standing).toContain('waiting: unified.isWaitingForApproval)');
  expect(read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenRowRoute.swift'))
    .toContain('public static func saysNoMacYet(_ standing: CommunityStanding) -> Bool { standing != .checking && standing != .useNotStarted }');
  expect(body.indexOf('Text(Self.noMacYet)')).toBeLessThan(body.indexOf('Button("QR 스캔"'));
  expect(macs).toContain('「QR 스캔」으로 찍으면');
});

// 2026-11-08, after TestFlight 2526: 「모바일버전도 … 불필요버튼은 제거하고」. Controls that cannot act are not drawn, and a
// control that already exists elsewhere on the same screen is not drawn twice. Approval and stop paths themselves stay.
test('the Mac 화면 sheet draws only controls that can act, and no copy of one', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const shortcuts = macs.slice(macs.indexOf('private struct ScreenApprovalShortcuts'), macs.indexOf('.sheet(isPresented: $safety)'));
  expect(shortcuts).toContain('private var commonStop: Bool { center.unified.canWatchScreens }');
  // 2026-12-17: the community alert switch is under 「더 보기」, once.
  const more = macs.slice(macs.indexOf('DisclosureGroup("더 보기") {'), macs.indexOf('.accessibilityIdentifier("screenMacsAdvanced")'));
  expect(more).toContain('if community.unified.canWatchScreens, !community.unified.screenTargets.isEmpty');
  expect(macs.split('Button(CommunityApprovalGuide.commonAlertAction')).toHaveLength(2);
  expect(more.split('Button(CommunityApprovalGuide.commonAlertAction')).toHaveLength(2);
  expect(shortcuts).not.toContain('Button(CommunityApprovalGuide.commonAlertAction');
  expect(shortcuts).toContain('private var qrStops: Bool { ScreenPushConfig.isEnabled && !qrMacs.isEmpty }');
  expect(shortcuts).toContain('if center.administrator || commonStop || qrStops { shortcuts }');
  expect(shortcuts).not.toContain('등록 승인은 관리 역할이 있는 기기에서 합니다.');
  expect(macs).not.toContain('Cloudflare · 사용 세션 인증 공유');
  const enrollment = read('mobile/ios/App/ScreenUnifiedEnrollment.swift');
  const view = enrollment.slice(enrollment.indexOf('struct ScreenUnifiedEnrollmentView'));
  expect(view.split('Button("등록 상태 새로 고침")')).toHaveLength(2);
  expect(view).toContain('if center.unified.authorization != nil, center.administrator {');
  expect(view).toContain('if !MobileUnifiedEnrollment.available.allSatisfy({ center.unified.capabilities.contains($0) }) {');
  expect(view).toContain('.disabled(center.unified.busy || center.unified.capabilities.isEmpty || center.unified.isWaitingForApproval)');
  // The management list's member row holds a destructive button: a tap on the name must not open its confirmation.
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  const members = devices.slice(devices.indexOf('ForEach(directory.members'), devices.indexOf('Button("이 기기 커뮤니티 등록 해제…"'));
  expect(members).toContain('.buttonStyle(.borderless)');
});

// 2026-11-08, iPhone 17 Pro: after 「한 번 인증하고 사용 시작」 3호 became one community row and its QR row was hidden, so the
// QR registration's 「알림 받기」 — the switch that lets 3호 take Cloudflare connections — and its remote stop could not be
// reached (the refusal text pointed at 「그 Mac 줄의 알림 받기」). One row per Mac now keeps them.
test('one row per Mac: a community row keeps its QR registration\'s 「알림 받기」, remote stop and 안전 알림 꺼짐', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  // Same fingerprint = same Mac (community ids are the host key's fingerprint, QR ids the pinned key's).
  const directory = macs.slice(macs.indexOf('@MainActor struct ScreenViewerDirectory {'));
  expect(macs).toContain('ScreenViewerDirectory(registered: macs, community: community).nearbyRegistration(for: target)');
  const nearby = directory.slice(directory.indexOf('func nearbyRegistration('), directory.indexOf('func lookup('));
  expect(nearby).toContain('directRows.first { $0.id == target.id }');
  const row = macs.slice(macs.indexOf('ForEach(community.unified.screenTargets) { target in'), macs.indexOf('ForEach(availableMacs) { mac in'));
  expect(row).toContain('let qr = qrMac(for: target)');
  expect(row).toContain('ScreenRowRoute.rowDetail(community: true, qr: qr != nil, alertsOff: qr.map(alertsOff) == true)');
  expect(row).toContain('rowMenu(for: namedMac, alertsFor: qr, connectionSettings: false,');
  // 2026-12-17: one menu per row — the long press that copied the ⋯ is gone, and the stops are only under 「원격 차단」.
  expect(macs).not.toContain('.contextMenu {');
  const menu = macs.slice(macs.indexOf('private func rowMenu('), macs.indexOf('private func removeFromThisDevice('));
  expect(menu).toContain('if let qrMac { ScreenRemoteStopMenu(mac: displayMac(qrMac), ask: { remoteStop = $0 }, notice: { notice = $0 }, part: .alerts) }');
  // Review 2026-12-17: the stops are one 「원격 차단…」 item in the ⋯ again (same confirmation), not three loose items.
  expect(menu).toContain('Menu("원격 차단…", systemImage: "hand.raised") {');
  expect(menu.match(/part: \.stops/g)).toHaveLength(1);
  expect(menu).not.toContain('part: .all');
  // The approval/stop shortcuts list every QR Mac, including one drawn as a community row.
  expect(macs).toContain('ScreenApprovalShortcuts(qrMacs: macs.filter { $0.communityID == nil }.map(displayMac)');
  expect(macs).not.toContain('ScreenApprovalShortcuts(qrMacs: availableMacs');
  // The QR list itself still hides that Mac, so it is never drawn twice.
  expect(macs).toContain('ScreenViewerDirectory(registered: macs, community: community).pairedRows');
  const paired = directory.slice(directory.indexOf('var pairedRows: [SavedScreenMac] {'), directory.indexOf('var standing:'));
  expect(paired).toContain('let common = Set(community.unified.screenTargets.map(\\.id))');
  expect(paired).toContain('return direct.filter { !common.contains($0.id) }');
  expect(directory).toContain('preferredQRRows(registered.filter { $0.communityID == nil }, fingerprint: \\.id, registeredAt: \\.registeredAt)');
  expect(macs).toContain('deleting = macs.filter { $0.communityID == nil && directIDs.contains($0.id) }');
});

test('opening and ending community use preserves the name of the existing QR Mac and identifies each route', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const rows = macs.slice(macs.indexOf('ForEach(community.unified.screenTargets) { target in'), macs.indexOf('let selected = offsets.map'));
  expect(rows).toContain('let namedMac = qr ?? target.mac');
  expect(rows).toContain('macLabel(displayName(for: namedMac),');
  // 이름 변경… is in the row's ⋯, built for the named Mac.
  expect(rows).toContain('rowMenu(for: namedMac, alertsFor: qr,');
  expect(rows).toContain('ScreenRowRoute.rowDetail(community: true, qr: qr != nil');
  expect(rows).toContain('ScreenRowRoute.rowDetail(community: mac.communityID != nil, qr: mac.communityID == nil');
  expect(macs).toContain('QR로 등록한 Mac은 목록에 남습니다.');
  expect(macs).toContain('displayMac(target.mac, namedLike: qr)');
});

// 2026-11-08, iPhone 17 Pro → 3호 over Cloudflare: the refusal said 「…그 Mac 줄의 「알림 받기」를 켜면…(코드: answer.peer-closed)」
// over the full-screen viewer, whose only button was 「닫기」. The refusal now offers that fix on the screen itself.
test('a refused community connection offers 「이 Mac의 알림 받기」 on the refusal screen, and never retries', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  expect(viewer).toContain('if let refused = error as? CommunityScreenConnectError, refused.reason == .refused { refusalCode = refused.code; refusedAt = Date() }');
  // Only a QR-registered Mac with its alerts off gets the button; the sentence comes from ScreenCommunityRefusal.
  expect(viewer).toContain('if model.refusalCode != nil, let qrMac, ScreenCommunityRefusal.offersAlerts(refusalWatch) {');
  expect(viewer).toContain('.accessibilityIdentifier("screenRefusedTurnOnAlerts")');
  expect(viewer).toContain('guard ScreenPushConfig.isEnabled else { return .pushUnavailable }');
  expect(viewer).toContain('return center.subscribed.contains(qrMac.pushKey) && !center.stale.contains(qrMac.pushKey) ? .watching : .alertsOff');
  expect(viewer).toContain('return ScreenCommunityRefusal.message(name: mac.macName, watch: refusalWatch, code: code, labels: .init(');
  expect(viewer).toContain('"이 Mac의 \\(CommunityApprovalGuide.phoneAlertAction) · \\(BiometricApproval.methodName)"');
  // The switch reuses the existing subscription, its Face ID is held like the lockout recovery's, and nothing reconnects.
  const turnOn = viewer.slice(viewer.indexOf('func turnOnAlerts(for qrMac: SavedScreenMac)'), viewer.indexOf('func recoverBiometricLockout()'));
  expect(turnOn).toContain('let notice = await ScreenPushCenter.shared.subscribe(qrMac)');
  expect(turnOn).toContain('authenticating = true');
  expect(turnOn).toContain('lastApproval = .failed');
  for (const retry of ['run(', 'connect(', 'requireUnifiedUse', 'gate.start']) expect(turnOn).not.toContain(retry);
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  expect(macs).toContain('communityTarget: target.peer, qrMac: qr.map { displayMac($0) },');
  const source = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenCommunityRefusal.swift');
  const copy = source.slice(source.indexOf('public static func message('));
  expect(copy).not.toContain('Mac 줄');
  expect(copy).toContain('이 화면을 닫은 뒤');
});

// 2026-11-09: the refusal screen said 「알림 받기」를 누른 뒤 닫고 다시 여세요, but the Mac counts a new watcher only at its next
// push round (about 30 s), so the reopen was refused again into the already-watching sentence that points at the Mac's
// Screen window. A refusal within three rounds of this phone turning that Mac's alerts on (here or from the list) now
// says to wait, with a 「다시 열기」 that becomes active one round later. Tapping it is a new connection with its own Face
// ID; nothing reopens by itself.
test('a refusal right after 「알림 받기」 waits one push round, then reopens only when the person taps 「다시 열기」', () => {
  const push = read('mobile/ios/App/ScreenPushRegistration.swift');
  expect(push).toContain('private(set) var turnedOnAt: [String: Date] = [:]');
  const subscribe = push.slice(push.indexOf('func subscribe(_ mac: SavedScreenMac)'), push.indexOf('func unsubscribe('));
  expect(subscribe.indexOf('turnedOnAt[mac.pushKey] = Date()')).toBeGreaterThan(subscribe.indexOf('try await ScreenPushConfig.client.register(registration, signer: signer)'));
  const unsubscribe = push.slice(push.indexOf('func unsubscribe('), push.indexOf('func tapped('));
  expect(unsubscribe).toContain('turnedOnAt[mac.pushKey] = nil');
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  expect(viewer).toContain('refused.reason == .refused { refusalCode = refused.code; refusedAt = Date() }');
  // Only a phone that watches the Mac now waits: an APNs token that changed after 「알림 받기」 (`stale`, ScreenPushCenter
  // .received) keeps `turnedOnAt` but is `.alertsOff` again, and must get the switch, not 「다시 열기」 (review 2026-11-09).
  expect(viewer).toContain('guard refusalWatch == .watching, let qrMac, let refusedAt = model.refusedAt,');
  expect(viewer).toContain('let turnedOnAt = ScreenPushCenter.shared.turnedOnAt[qrMac.pushKey],');
  expect(viewer).toContain('ScreenCommunityRefusal.isSettling(turnedOnAt: turnedOnAt, refusedAt: refusedAt, waitSeconds: Self.macPushRoundSeconds)');
  // The button waits for the round on a one-second timeline, and only the person's tap reopens.
  expect(viewer).toContain('TimelineView(.periodic(from: .now, by: 1)) { context in');
  expect(viewer).toContain('.disabled(model.authenticating || context.date < reopenAt)');
  expect(viewer).toContain('.accessibilityIdentifier("screenRefusedReopen")');
  expect(viewer.split('reopen()').length - 1).toBe(1);
  expect(viewer).toContain('Button(ScreenCommunityRefusal.reopenAction, systemImage: "arrow.clockwise") { reopen() }');
  // A reopen is a fresh viewer: a new model, lifecycle and Face ID, through the same start as a tap on the row.
  expect(viewer).toContain('struct ScreenViewerReopening: View {');
  expect(viewer).toContain('make { attempt &+= 1 }.id(attempt)');
  expect(viewer).not.toContain('refusalAlertsTurnedOn');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const cover = macs.slice(macs.indexOf('.fullScreenCover(item: $commonViewing)'), macs.indexOf('.fullScreenCover(item: $viewing)'));
  expect(cover).toContain('ScreenViewerReopening { reopen in');
  expect(cover).toContain('nearbyFirst: commonNearbyFirst, reopen: reopen)');
  // The switch's sentence no longer says to reopen at once.
  const source = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenCommunityRefusal.swift');
  const off = source.slice(source.indexOf('case .alertsOff:'), source.indexOf('case .notRegistered:'));
  expect(off).not.toContain('다시 여');
});

// 2026-11-08 review: after the refusal screen's 「알림 받기」 the Mac sees the new watcher only on its next push round, so an
// immediate reopen was refused again with no word about waiting; and a build without the push relay was told Cloudflare
// could not open at all, though a management device's common safety alerts still watch the Mac.
test('the refusal screen says how long the Mac takes to see new alerts, from the Mac\'s own push round', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  expect(viewer).toContain('private static let macPushRoundSeconds = Int(RemoteStopPoller.interval.components.seconds)');
  expect(viewer).toContain('return ScreenCommunityRefusal.settling(name: mac.macName, code: code, waitSeconds: Self.macPushRoundSeconds,');
  expect(viewer).toContain('alertButton: refusalAlertButton),\n            waitSeconds: Self.macPushRoundSeconds)');
  // The round the copy waits for is the one the Mac polls the relay on (ScreenPush.started → RemoteStopPoller.interval).
  expect(read('native/screen-control/Sources/ScreenControlCore/PushRelay.swift')).toContain('public static let interval: Duration = .seconds(30)');
  expect(read('native/screen-control/Sources/ScreenHost/ScreenPush.swift')).toContain('try? await Task.sleep(for: RemoteStopPoller.interval)');
  const source = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenCommunityRefusal.swift');
  expect(source).not.toContain('Cloudflare 연결을 열 수 없습니다');
  expect(source).toContain('방금 켠 알림은 \\(name)에 \\(waitSeconds)초쯤 뒤 반영');
  expect(source).not.toContain('afterAlerts');
  // 2026-11-09 review: only an admin mobile can be the community watcher (screenSafety.ts), so the no-relay sentence names
  // the admin phone's common alerts, the switch the app draws, and not 「관리 기기」, which also means an admin Mac.
  expect(source).toContain('관리용 iPhone·iPad에서 공통 알림을 켜 두거나');
  expect(source).not.toContain('관리 기기에서 공통 안전 알림');
  expect(read('mobile/ios/App/ScreenUnifiedEnrollment.swift')).toContain('"공통 알림 허용·상태 반영"');
  expect(read('cloud/screen-community/src/screenSafety.ts')).toContain("if(a.deviceKind!=='mobile'||watcher&&!a.capabilities.includes('screen.view'))return;");
});

// 2026-11-08: a Mac registered by QR that was also a community Mac opened only over Cloudflare, even on the same Wi‑Fi, and
// was refused while nobody watched it — the nearby route would have worked. That row now tries its QR route first and moves
// to Cloudflare only when the path could not be opened, before any key exchange (the 「키 교환 전 실패만 재시도」 rule).
// The decision is unit-checked in AgentsToZCore (ScreenRowRouteChecks); this pins where the app calls it.
test('a Mac with both a QR registration and a community target tries nearby first, and Cloudflare only before the key exchange', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  const run = viewer.slice(viewer.indexOf('func run(mac: SavedScreenMac'), viewer.indexOf('// The session arrived for an attempt nobody owns any more'));
  // A community row's QR registration of the same Mac, always automatic.
  expect(run).toContain('qrMac.flatMap { saved in saved.pinned.map { (saved, $0, ScreenConnectionRoute.automatic) } }');
  expect(run).toContain('ScreenRowRoute.first(hasQR: true, hasCommunity: communityTarget != nil) == .qr');
  // Only opening the path is covered by the fallback; the key exchange comes after the catch.
  const open = run.indexOf('do { path = try await Self.openPath(mac: qr.mac, pinned: qr.pinned, route: qr.route, progress: progress) }');
  const fallback = run.indexOf('guard ScreenRowRoute.next(after: stop, hasCommunity: communityTarget != nil) == .community else { throw error }');
  const exchange = run.indexOf('reached = (try await Self.authenticate(over: path.transport, pinned: qr.pinned, signer: signer, progress: progress), path.internet)');
  const community = run.indexOf('guard let connected = try await connectCommunity(communityTarget, attempt: attempt, afterNearby: qr != nil) else { return }');
  for (const at of [open, fallback, exchange, community]) expect(at).toBeGreaterThan(-1);
  expect(open).toBeLessThan(fallback);
  expect(fallback).toBeLessThan(exchange);
  expect(exchange).toBeLessThan(community);
  expect(run).toContain('error is CancellationError || Task.isCancelled || !gate.owns(attempt) ? .cancelled : .beforeKeyExchange');
  // The community route never sees the QR route's one-time signer.
  expect(run.slice(community)).not.toContain('signer');
  // Opening a path signs nothing; only `authenticate` commits the signer.
  const openPath = viewer.slice(viewer.indexOf('private static func openPath('), viewer.indexOf('/// The key exchange over an opened path.'));
  expect(openPath).not.toContain('signer');
  expect(openPath).not.toContain('ScreenViewer.connect(');
  const authenticate = viewer.slice(viewer.indexOf('private static func authenticate('), viewer.indexOf('private func connectCommunity('));
  expect(authenticate).toContain('return try await ScreenViewer.connect(over: transport, mac: pinned, signer: signer)');
  // A second Face ID is said in one line before it is asked.
  const connect = viewer.slice(viewer.indexOf('private func connectCommunity('), viewer.indexOf('func send(_ event: InputEvent)'));
  expect(connect.indexOf('status = ScreenRowRoute.fallbackNotice(needsApproval: needsApproval, method: BiometricApproval.methodName)'))
    .toBeLessThan(connect.indexOf('withBiometrics(.connection)'));
  expect(viewer).toContain('connectionPath = viaCommunity ? "커뮤니티 · Cloudflare"');
});

// 2026-11-08, iPhone 17 Pro on TestFlight 2529: the 「Mac 화면」 sheet showed the community header, two explanations, four
// community buttons, 「커뮤니티 기능」, the shortcuts and a route picker before any Mac, then a long footer. 2026-12-17 (owner:
// 「중복·불필요 항목을 없애고 단순하게」): Macs → next step → QR → remote stop → alerts → 「더 보기」, the account folded too.
test('the Mac 화면 sheet puts the Macs, the next step, QR and remote stop first, and folds the rest under 「더 보기」', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const body = macs.slice(macs.indexOf('var body: some View'), macs.indexOf('private func displayName('));
  const at = (text: string) => { const i = body.indexOf(text); expect(i).toBeGreaterThan(-1); return i; };
  const order = ['ForEach(community.unified.screenTargets) { target in', 'ForEach(availableMacs) { mac in',
    'Button(MobileScreenCommunity.startUseAction, systemImage: "person.badge.key")', 'Text(Self.noMacYet)', 'Button("QR 스캔"',
    'ScreenApprovalShortcuts(qrMacs:', 'Button("원격 작업"', 'DisclosureGroup("워크룸 알림 설정"', 'DisclosureGroup("더 보기") {'];
  for (let k = 1; k < order.length; k++) expect(at(order[k - 1]!)).toBeLessThan(at(order[k]!));
  const more = at('DisclosureGroup("더 보기") {');
  for (const folded of ['ScreenCommunityControls()', 'Button(CommunityApprovalGuide.commonAlertAction', 'Button("커뮤니티 기능 · Teams·CLI·브라우저"',
    'Picker("기본 화면 연결 경로"', 'Text(Self.routeCaption)', 'ScreenCommunityManagementEntry()', 'Text(Self.qrCaption)'])
    expect(at(folded)).toBeGreaterThan(more);
  // Remote stop is never folded, and nothing destructive sits in 「더 보기」.
  expect(body.slice(more)).not.toContain('ScreenApprovalShortcuts');
  expect(body).not.toContain('DisclosureGroup("고급")');
  // Captions are one line each; the long route and alerts paragraphs are gone.
  for (const caption of ['static let routeCaption = "', 'static let qrCaption = "']) {
    const line = macs.slice(macs.indexOf(caption) + caption.length);
    expect(line.slice(0, line.indexOf('"\n')).length).toBeLessThanOrEqual(72);
  }
  expect(macs).not.toContain('커뮤니티 Mac 줄은 늘 자동입니다.');
  expect(macs).not.toContain('QR로 등록한 Mac은 줄의 ⋯ 또는 길게 누르기에');
  expect(body).not.toContain('} footer: {');
  expect(macs).toContain('.screenRemoteStop($remoteStop)');
  // The account block keeps registration and reviews; the start and 등록 기기 관리 moved, nothing was dropped.
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  const controls = devices.slice(devices.indexOf('struct ScreenCommunityControls'), devices.indexOf('struct ScreenCommunityManagementEntry'));
  expect(controls).toContain('Button(MobileScreenCommunity.joinAction) { enrolling = true }');
  expect(controls).toContain('Button("새 기기 승인 알림 받기")');
  expect(controls).toContain('· 등록 요청 검토');
  expect(controls).not.toContain('Button("등록 기기 관리…")');
  expect(controls).not.toContain('startUnifiedUse');
  const entry = devices.slice(devices.indexOf('struct ScreenCommunityManagementEntry'), devices.indexOf('private struct ScreenCommunityManagementView'));
  expect(entry).toContain('if center.registered || managing {');
  expect(entry).toContain('.sheet(isPresented: $managing) { ScreenCommunityManagementView() }');
});

// 2026-11-08 review: the sheet hung on a row drawn only `if center.registered`, so 「이 기기 커뮤니티 등록 해제」 closed it at
// once and the person never read the result there. The row now stays while its sheet is open, and the sheet says what
// happened and the one next step.
test('the 「등록 기기 관리」 sheet stays after this phone leaves the community and says the next step', () => {
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  const entry = devices.slice(devices.indexOf('struct ScreenCommunityManagementEntry'), devices.indexOf('private struct ScreenCommunityManagementView'));
  expect(entry).toContain('if center.registered || managing {');
  expect(entry).not.toContain('if center.registered {');
  const view = devices.slice(devices.indexOf('private struct ScreenCommunityManagementView'), devices.indexOf('private struct ScreenCommunityApprovalView'));
  // The status line (what happened) first, then the next step, which names the account block's control after closing.
  expect(view).toContain('static let afterLeaving = "새 승인은 이 화면을 닫고 「\\(MobileScreenCommunity.joinAction)」에서 요청합니다."');
  const status = view.indexOf('Text(center.message).font(.subheadline).foregroundStyle(.secondary)');
  const left = view.indexOf('if !center.registered {\n                    Text(Self.afterLeaving)');
  expect(status).toBeGreaterThan(-1);
  expect(left).toBeGreaterThan(status);
  // Once out, the members and the leave button are gone; the toolbar's 「닫기」 is the one button.
  expect(view).toContain('} else if let directory = center.directory {');
  expect(view).toContain('if center.registered {\n                    Button("이 기기 커뮤니티 등록 해제…", role: .destructive)');
  expect(view).toContain('.toolbar { Button("닫기") { center.cancelManagement(); dismiss() } }');
  // The control it names is drawn on the Mac 화면 sheet's account block, whatever this phone's standing.
  const controls = devices.slice(devices.indexOf('struct ScreenCommunityControls'), devices.indexOf('struct ScreenCommunityManagementEntry'));
  expect(controls).toContain('Button(MobileScreenCommunity.joinAction) { enrolling = true }.disabled(center.busy)');
  // Leaving still says it was done and that a new approval is needed.
  expect(devices).toContain('message = "이 기기의 커뮤니티 원격 접근 등록을 해제했습니다. 다시 참여하려면 새 승인이 필요합니다."');
});

test('starting the community use has one name everywhere: 「한 번 인증하고 사용 시작」', () => {
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  expect(devices).toContain('nonisolated static let startUseAction = "한 번 인증하고 사용 시작"');
  expect(read('mobile/ios/App/ScreenMacsSection.swift')).toContain('useStartNotice = await community.startUnifiedUse()');
  expect(read('mobile/ios/App/CommunityActionsView.swift')).toContain('Button(MobileScreenCommunity.startUseAction,systemImage:"person.badge.key")');
  expect(read('mobile/ios/App/CommunityActions.swift')).toContain('"「\\(MobileScreenCommunity.startUseAction)」을 누르면 승인된 모든 Mac과 기능이 아래에 함께 나옵니다."');
  expect(read('mobile/ios/App/ScreenUnifiedEnrollment.swift')).toContain('Button(MobileScreenCommunity.startUseAction) { Task { await center.startUnifiedUse() } }');
  for (const file of ['ScreenMacsSection.swift', 'ScreenCommunityDevices.swift', 'CommunityActionsView.swift', 'CommunityActions.swift', 'ScreenUnifiedEnrollment.swift'])
    for (const old of ['공통 인증으로 사용 시작', '한 번 인증하고 커뮤니티 Mac 사용']) expect(read(`mobile/ios/App/${file}`)).not.toContain(old);
});

// 2026-11-08: a phone outside the Wi‑Fi that could not reach a QR Mac was told only to pick 「사설망 · Cloudflare」, which
// needs One Agent and a private address; the community route opens the same Mac over Cloudflare with neither.
test('a nearby failure points to the community (Cloudflare) route, naming only a control the Mac list draws', () => {
  const phase = read('native/screen-control/Sources/ScreenControlCore/ScreenConnectionPhase.swift');
  const nearby = phase.slice(phase.indexOf('case .nearby:\n'), phase.indexOf('case .authenticatingMac:\n'));
  expect(nearby).toContain('밖에서는 커뮤니티(Cloudflare) 경로로 여세요.');
  expect(nearby).not.toContain('밖에서는 사설망 · Cloudflare 경로를 선택하세요');
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  expect(viewer).toContain('let reason = nearbyFailure(error, hasCommunity: communityTarget != nil) ?? connectionPhase.transportFailure(error)');
  expect(viewer).toContain('guard connectionPhase == .nearby, error is TransportError, !hasCommunity else { return nil }');
  expect(viewer).toContain('let standing = ScreenRowRoute.standing(hasPlan: unified.hasEnrollmentPlan, readSinceLaunch: unified.standingRead,');
  expect(viewer).toContain('joined: unified.authorization != nil, useOpen: unified.useSession.isUsable,');
  // 2026-11-09: a phone waiting for the management device's approval is told so, not to register.
  expect(viewer).toContain('waiting: unified.isWaitingForApproval)');
  expect(viewer).not.toContain('밖에서는 Cloudflare One Agent 연결과 사설망 경로를 확인해 주세요');
  // The two controls named are the ones the list draws in that standing: the start under the rows while an approved
  // phone's use is not open, and the account block's registration otherwise.
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  expect(macs).toContain('if community.unified.authorization != nil, !community.unified.useSession.isUsable {');
  const devices = read('mobile/ios/App/ScreenCommunityDevices.swift');
  expect(devices).toContain('nonisolated static let joinAction = "기능 한 번에 등록·공통 사용 인증…"');
  const route = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenRowRoute.swift');
  const copy = route.slice(route.indexOf('public static func nearbyFailure('), route.indexOf('public static func fallbackNotice('));
  expect(copy).not.toContain('One Agent');
  expect(copy.match(/이 화면을 닫고/g)?.length).toBe(3);
});

// 2026-11-08 review: `nearbyFailure` read the community state at the moment of failure. Before the first refresh the
// authorization is nil for a registered phone too, so it could be told to register. It now says 「확인 중」 until a refresh
// answered (or the use ended here), and only a phone that never asked to join is told to register at once.
test('a nearby failure before the community state loaded says 「확인 중」, not to register', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  const failure = viewer.slice(viewer.indexOf('private func nearbyFailure('), viewer.indexOf('func turnOnAlerts(for qrMac'));
  expect(failure).not.toContain('unified.authorization == nil ? .notJoined');
  expect(failure).toContain('readSinceLaunch: unified.standingRead');
  const unified = read('mobile/ios/App/ScreenUnifiedEnrollment.swift');
  expect(unified).toContain('private(set) var standingRead = false');
  // Marked only by an answered refresh (after refreshStored returned) and by ending the use here, never by a failure.
  const observed = unified.slice(unified.indexOf('private func refreshObserved('), unified.indexOf('private func refreshStored('));
  const answered = observed.indexOf('let absence = try await refreshStored(');
  expect(answered).toBeGreaterThan(-1);
  expect(observed.indexOf('standingRead = true')).toBeGreaterThan(answered);
  expect(observed.indexOf('standingRead = true')).toBeLessThan(observed.indexOf('} catch {'));
  expect(observed.slice(observed.indexOf('} catch {'))).not.toContain('standingRead');
  expect(unified).toContain('func endLocally() { generation &+= 1; standingRead = true;');
  const route = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenRowRoute.swift');
  expect(route).toContain('if hasPlan && !readSinceLaunch { return .checking }');
  expect(route).toContain('return hasPlan && waiting ? .waitingForApproval : .notJoined');
  const waiting = route.slice(route.indexOf('case .waitingForApproval:\n'), route.indexOf('case .notJoined:\n'));
  expect(waiting).toContain('관리 기기의 승인을 기다리는 중입니다');
  expect(waiting).toContain('「\\(startUseAction)」');
  expect(waiting).not.toContain('joinAction');
  expect(read('mobile/ios/App/ScreenUnifiedEnrollment.swift')).toContain('var isWaitingForApproval: Bool { waiting && (approvalDeadline ?? 0) > Int64(Date().timeIntervalSince1970 * 1000) }');
  // While waiting, the phone reads its standing every 3 s, so the start appears once approved (ScreenCommunityDevices.resume).
  expect(read('mobile/ios/App/ScreenCommunityDevices.swift')).toContain('(self.unified.isWaitingForApproval ? 3 : nil)');
  const checking = route.slice(route.indexOf('case .checking:\n'), route.indexOf('case .waitingForApproval:\n'));
  expect(checking).toContain('아직 확인 중입니다');
  expect(checking).not.toContain('「');
});

// 2026-11-08 review: the key exchange never moves to Cloudflare by itself, so a merged row whose QR registration the Mac no
// longer accepts (removed or revoked at the Mac, or unused for 90 days — taps went to the community route before one row
// per Mac) reached the Mac nearby, failed its key exchange and could not be opened at all on the same Wi‑Fi. The row now
// offers the community route alone, and that failure names it.
test('a merged row can open the community route alone, and a failed QR key exchange names that open', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const row = macs.slice(macs.indexOf('ForEach(community.unified.screenTargets) { target in'), macs.indexOf('ForEach(availableMacs) { mac in'));
  // A tap (the name or 「화면 보기」) keeps the QR registration first; the ⋯ opens the community route only, on merged rows only.
  expect(row).toContain('Button { commonNearbyFirst = true; commonViewing = target } label: {');
  expect(row).toContain('viewButton(displayName(for: namedMac)) { commonNearbyFirst = true; commonViewing = target }');
  expect(row).toContain('openCommunityOnly: qr == nil ? nil : { commonNearbyFirst = false; commonViewing = target })');
  const menu = macs.slice(macs.indexOf('private func rowMenu('), macs.indexOf('private func removeFromThisDevice('));
  expect(menu).toContain('if let openCommunityOnly { Button(ScreenRowRoute.communityOnlyAction, systemImage: "cloud") { openCommunityOnly() } }');
  expect(macs).toContain('nearbyFirst: commonNearbyFirst, reopen: reopen)');
  // QR-only rows have no community target and no such action.
  const qrRows = macs.slice(macs.indexOf('ForEach(availableMacs) { mac in'), macs.indexOf('.onDelete { offsets in'));
  expect(qrRows).not.toContain('communityOnlyAction');
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  // The community-only open skips the QR route but keeps the QR registration for the refusal screen's alert switch.
  expect(viewer).toContain('await model.run(mac: mac, route: route, communityTarget: communityTarget, qrMac: nearbyFirst ? qrMac : nil)');
  expect(viewer).toContain('guard ScreenPushConfig.isEnabled else { return .pushUnavailable }\n        guard let qrMac else { return .notRegistered }');
  // Only a merged row's QR key exchange that failed (not a cancel) names it; the exchange itself still never falls back.
  const run = viewer.slice(viewer.indexOf('func run(mac: SavedScreenMac'), viewer.indexOf('private func nearbyFailure('));
  const armed = run.indexOf('mergedQRExchange = communityTarget != nil');
  const exchange = run.indexOf('reached = (try await Self.authenticate(over: path.transport, pinned: qr.pinned, signer: signer, progress: progress), path.internet)');
  // After the exchange returned (the declaration before `do` also reads 「= false」).
  const cleared = run.indexOf('mergedQRExchange = false', exchange);
  expect(run.indexOf('var mergedQRExchange = false')).toBeLessThan(run.indexOf('do {'));
  expect(armed).toBeGreaterThan(-1);
  expect(armed).toBeLessThan(exchange);
  expect(exchange).toBeLessThan(cleared);
  expect(run).toContain('finish(mergedQRExchange && !(error is CancellationError)\n                ? ScreenRowRoute.afterQRKeyExchange(reason, action: ScreenRowRoute.communityOnlyAction) : reason)');
  const route = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenRowRoute.swift');
  expect(route).toContain('public static let communityOnlyAction = "Cloudflare로 열기"');
  expect(route).toContain('public static func next(after stop: QRStop, hasCommunity: Bool) -> Path? {\n        stop == .beforeKeyExchange && hasCommunity ? .community : nil');
});

// 2026-11-09: the phone told a first-time person to press 「기기 등록…」 on the Mac's Screen (empty list, scanner hint, 「고급」
// caption, failed-registration footer). No Mac shows that control. The QR was then in the menu bar icon's 「고급」 ›
// 「iPhone·iPad 직접 등록 · QR…」, which works only while that Mac's 원격 허용 is on. The phone names that path, built once.
// 2026-12-21: three menu levels was too far for a first-time person. The menu bar's first level has 「휴대폰·태블릿 연결 (QR)…」
// (and the 「Mac 연결」 window a button of the same name above 「고급」); the old 「고급」 entry stays for people who learned it.
test('the phone names the Mac\'s real QR control and its 원격 허용 condition, never 「기기 등록…」', () => {
  const mac = read('native/screen-control/Sources/AgentsToZScreen/ScreenApp.swift');
  const menu = mac.slice(mac.indexOf('struct ScreenMenu: View'), mac.indexOf('struct NetworkText'));
  const advanced = menu.indexOf('Menu("고급") {');
  const oneStep = menu.indexOf('Button("휴대폰·태블릿 연결 (QR)…") { PanelWindows.showRegistration() }\n            .disabled(!service.isOn || service.session != nil)');
  const qr = menu.indexOf('Button("iPhone·iPad 직접 등록 · QR…") { PanelWindows.showRegistration() }\n                .disabled(!service.isOn || service.session != nil)');
  expect(advanced).toBeGreaterThan(-1);
  expect(oneStep).toBeGreaterThan(-1);
  expect(oneStep).toBeLessThan(advanced);
  expect(qr).toBeGreaterThan(advanced);
  // A dimmed first-level button says why on the next line.
  expect(menu).toContain('if !service.isOn, !service.isWaiting { Text(CommunityApprovalGuide.phoneConnectNeedsOn) }');
  // The 「Mac 연결」 window: the same button, above 「고급」, with the next step under it.
  const panel = mac.slice(mac.indexOf('struct StatusPanel'));
  const panelButton = panel.indexOf('Button("휴대폰·태블릿 연결 (QR)…") { PanelWindows.showRegistration() }');
  expect(panelButton).toBeGreaterThan(-1);
  expect(panelButton).toBeLessThan(panel.indexOf('DisclosureGroup("고급") {'));
  expect(panel).toContain('Text(CommunityApprovalGuide.phoneConnectCaption(isOn: service.isOn, isWaiting: service.isWaiting, connected: service.session != nil,\n                                                            turnOnAbove: service.unifiedReceivingRegistered))');
  // 「원격 허용」 is the Mac's own word for 「on」, and the Mac calls its menu bar item 「메뉴 막대의 화면 아이콘」.
  expect(menu).toContain('Text("이 Mac · 원격 허용 켜짐 · \\(address)")');
  expect(mac).toContain('메뉴 막대의 화면 아이콘에서 언제든 끌 수 있습니다.');
  // The window's device list, which the delete confirmation names.
  expect(mac).toContain('show(id: "status", title: "Mac 연결")');
  expect(mac).toContain('DisclosureGroup("iPhone·iPad 직접 등록 · QR") {');
  expect(mac).toContain('Button("등록 해지", role: .destructive)');
  expect(mac).toContain('Button("승인 (Touch ID)") { Task { await service.approvePending() } }');
  expect(read('native/screen-control/Sources/ScreenControlCore/CommunityApprovalGuide.swift')).toContain('public static let qrAction = "휴대폰·태블릿 연결 (QR)…"');
  const core = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenCommunityRefusal.swift');
  expect(core).toContain('public static func macQRPlace(qrAction: String) -> String { "메뉴 막대의 화면 아이콘 › 「\\(qrAction)」" }');
  expect(core).toContain('\\(name) \\(macQRPlace(qrAction: labels.macQRAction))로 QR을 띄우고');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  expect(macs).toContain('static let macQRPlace = ScreenCommunityRefusal.macQRPlace(qrAction: CommunityApprovalGuide.qrAction)');
  expect(macs).toContain('Mac에서 원격 허용을 켠 뒤 \\(macQRPlace)로 QR을 띄우고');
  expect(macs).toContain('static let scanRejectedHint = "이 QR로는 등록할 수 없습니다. Mac \\(macQRPlace)로 띄운 QR을 비춰 주세요."');
  expect(macs).toContain('static let qrCaption = "Mac \\(macQRPlace)로 띄운 QR을 「QR 스캔」으로 찍으세요.');
  expect(macs).toContain('Mac 컨트롤러 전용 QR은 이 화면에서 등록할 수 없습니다. Mac \\(macQRPlace)로 띄운 QR을 사용해 주세요.');
  expect(macs).toContain('Mac의 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 「등록 해지」를 누르세요.');
  const sheet = read('mobile/ios/App/ScreenRegistrationSheet.swift');
  expect(sheet).toContain('Text("다시 하려면 Mac \\(ScreenMacsSection.macQRPlace)로 새 QR을 띄우세요. QR은 한 번만 쓸 수 있습니다.")');
  expect(sheet).toContain('Mac에서 「승인 (Touch ID)」를 누르세요');
  // Nowhere on the phone, nor in its device checklist, is the control that does not exist.
  const dir = (path: string) => readdirSync(join(import.meta.dir, '..', path)).filter(name => name.endsWith('.swift')).map(name => `${path}/${name}`);
  for (const file of [...dir('mobile/ios/App'), ...dir('mobile/ios/AgentsToZCore/Sources/AgentsToZCore'), 'mobile/ios/DEVICE-CHECKLIST.md'])
    expect(`${file}: ${read(file).includes('기기 등록…')}`).toBe(`${file}: false`);
  expect(read('mobile/ios/DEVICE-CHECKLIST.md')).toContain('메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」');
  expect(read('docs/ui-glossary.md')).toContain('| Mac이 휴대폰 등록 QR을 띄우는 버튼 | **메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」** |');
  // Nothing that tells a person how to connect a phone sends them through 「고급」 any more.
  for (const file of [...dir('mobile/ios/App'), ...dir('mobile/ios/AgentsToZCore/Sources/AgentsToZCore'), 'mobile/ios/DEVICE-CHECKLIST.md',
    'docs/ui-glossary.md', 'docs/claude/mac-viewer.md', 'src/HelpdeskMobileSetup.tsx']) {
    const text = read(file);
    expect(`${file}: ${text.includes('「고급」 › 「iPhone·iPad 직접 등록 · QR…」') || text.includes('고급 → iPhone·iPad 직접 등록 · QR…')}`).toBe(`${file}: false`);
  }
  expect(read('src/HelpdeskMobileSetup.tsx')).toContain('Mac의 메뉴 막대 화면 아이콘에서 「휴대폰·태블릿 연결 (QR)…」를 누르고');
});

// 2026-11-09: while registering by QR the phone said 「등록 후 밖에서 사용하려면 별도로 Cloudflare 사설망 연결을 설정하세요.」,
// which sends the person to One Agent and a private address. Outside, a Mac opens over the community (Cloudflare) route
// (ScreenRowRoute.nearbyFailure, merged rows) once this phone watches it, so the next step is the sheet's own 「알림 받기」.
test('the QR registration sheet points outside use to the community route and its 「알림 받기」, not a private network', () => {
  const sheet = read('mobile/ios/App/ScreenRegistrationSheet.swift');
  expect(sheet).not.toContain('Cloudflare 사설망 연결을 설정');
  expect(sheet).not.toContain('사설망');
  // One title for the 「알림 받기」 button and for the footer line that names it.
  expect(sheet).toContain('static var alertButtonTitle: String { "이 Mac의 \\(CommunityApprovalGuide.phoneAlertAction) · \\(BiometricApproval.methodName)" }');
  expect(sheet).toContain('Button(buttonTitle, systemImage: "bell") {');
  expect(sheet).toContain('if subscription == .stored');
  expect(sheet).toContain('subscription == .needsRenewal ? subscription.actionTitle');
  expect(sheet).toContain('static let outsideRoute = "밖(5G)에서는 커뮤니티(Cloudflare) 연결로 엽니다."');
  // The button exists only in a build with the push relay, so only that build names it.
  expect(sheet).toContain('pushEnabled ? outsideRoute + " 등록이 끝나면 나오는 「\\(alertButtonTitle)」를 켜 두세요." : outsideRoute');
  expect(sheet).toContain('5G만으로 등록할 수는 없습니다. " + Self.outsideLine(pushEnabled: ScreenPushConfig.isEnabled))');
  // That button is drawn in the finished registration, under 「등록했습니다」, only with push.
  const done = sheet.slice(sheet.indexOf('case .done:'), sheet.indexOf('case .failed(let message):'));
  expect(done.indexOf('Label("등록했습니다", systemImage: "checkmark.seal.fill")')).toBeLessThan(done.indexOf('Button(buttonTitle'));
  expect(done).toContain('if ScreenPushConfig.isEnabled, let mac = registeredMac {');
});

// 2026-11-09: on a merged Mac row whose 「알림 받기」 was off, that switch — the one that lets the Mac take Cloudflare
// connections — sat at the bottom of ⋯ and of the long press, under three destructive 「원격 차단」 items. While it is off it
// now comes first in both menus; the stops stay below, each still behind its confirmation and Face ID.
test('a Mac row puts 「알림 받기」 first while it is off, above the destructive remote stops', () => {
  const stop = read('mobile/ios/App/ScreenRemoteStopMenu.swift');
  const menu = stop.slice(stop.indexOf('struct ScreenRemoteStopMenu: View'), stop.indexOf('extension View {'));
  expect(menu).toContain('var part: Part = .all');
  expect(menu).toContain('enum Part { case all, alerts, stops }');
  expect(menu).toContain('ScreenPushCenter.shared.subscriptionState(for: mac) == .stored');
  expect(menu).toContain('case .alerts: alerts');
  expect(menu).toContain('case .stops: stops');
  expect(menu).toContain('if Self.alertsOn(mac) { stops; alerts } else { alerts; stops }');
  // Every stop still only asks; the presenter confirms, then Face ID. None runs from the menu itself.
  const stops = menu.slice(menu.indexOf('private var stops: some View'), menu.indexOf('private var alerts: some View'));
  expect(stops.match(/role: \.destructive\) \{ ask\(\.init\(mac: mac, action: /g)).toHaveLength(3);
  expect(stops).not.toContain('send(');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  // 2026-12-17: the row's ⋯ holds the registration's 알림 on/off first, every time (not only while off); the destructive
  // stops are not repeated there — 「원격 차단」 lists every QR Mac with its confirmation and Face ID.
  const more = macs.slice(macs.indexOf('private func rowMenu('), macs.indexOf('private func removeFromThisDevice('));
  const at = (text: string) => { const i = more.indexOf(text); expect(i).toBeGreaterThan(-1); return i; };
  expect(at('part: .alerts) }')).toBeLessThan(at('Button("이름 변경…", systemImage: "pencil") { beginRename(mac) }'));
  expect(more).not.toContain('part: .all');
  expect(at('Menu("원격 차단…", systemImage: "hand.raised") {')).toBeGreaterThan(at('Button("이름 변경…", systemImage: "pencil") { beginRename(mac) }'));
  expect(more).toContain('.accessibilityIdentifier("screenMacRemoteStop")');
  const shortcuts = macs.slice(macs.indexOf('private struct ScreenApprovalShortcuts'), macs.indexOf('.sheet(isPresented: $safety)'));
  expect(shortcuts).toContain('Menu(mac.macName) { ScreenRemoteStopMenu(mac: mac, ask: ask, notice: notice) }');
  expect(macs).not.toContain('.contextMenu {');
});
test('the short-lived community QR enters native review and binds App Attest to one Face ID and one fresh use key',()=>{
  const home=read('mobile/ios/App/RemoteHomeView.swift');
  expect(home).toContain('pendingCommunityPhoneInvite = invite');
  expect(home).toContain('CommunityPhoneInviteSheet(invite: invite)');
  const routes=home.slice(home.indexOf('private func reviewPhoneInvite'),home.indexOf('private func openScreenRegistration'));
  expect(routes).toContain('workroomPhoneInvite = invite');
  expect(routes).not.toContain('workroom.end');
  expect(read('mobile/ios/App/LANWorkroomView.swift')).toContain('.sheet(item: phoneInvite)');
  const enrollment=read('mobile/ios/App/ScreenUnifiedEnrollment.swift');
  const redeem=enrollment.slice(enrollment.indexOf('func redeem(_ invite:'),enrollment.indexOf('func refresh(account:'));
  expect(redeem.match(/FaceIDApprovedSigner\.approve/g)).toHaveLength(1);
  for(const fragment of ['P256.Signing.PrivateKey()', 'attest.attestKey', 'preapproved-phone-v1', 'requestPermission: true', 'if safetySubscriptionConfirmed', 'useSession.adoptPhoneInvite'])expect(redeem).toContain(fragment);
  expect(redeem.indexOf('attest.attestKey')).toBeLessThan(redeem.indexOf('coordinator.request(.prepare'));
  expect(redeem.indexOf('requestPermission: true',redeem.indexOf('coordinator.request(.prepare'))).toBeLessThan(redeem.indexOf('useSession.adoptPhoneInvite'));
  const viewer=read('native/screen-control/Sources/AgentsToZViewer/ViewerPhoneInviteView.swift');
  expect(viewer).toContain('HumanButton(title: "휴대폰 연결 QR 보이기")');
  expect(viewer).toContain('iPhone의 AgentsToZ 앱에서 QR을 스캔하세요');
});


test('a dropped screen offers a fresh connection to the same Mac only on an explicit tap', () => {
  const viewer = read('mobile/ios/App/ScreenViewerView.swift');
  expect(viewer).toContain('if model.canReconnect, let reopen {');
  expect(viewer).toContain('Button("같은 Mac에 다시 연결", systemImage: "arrow.clockwise", action: reopen)');
  expect(viewer).toContain('canReconnect = viewer.endReason == nil');
  expect(viewer).toContain('case .closed, .timedOut: canReconnect = true');
  expect(viewer).toContain('case .badFrame: break');
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const qrViewer = macs.slice(macs.indexOf('.fullScreenCover(item: $viewing)'), macs.indexOf('.onChange(of: community.macs'));
  expect(qrViewer).toContain('ScreenViewerReopening { reopen in');
  expect(qrViewer).toContain('route: route(for: mac), reopen: reopen');
});

// Phone wave 2 (2026-12-07, iPhone 13 Pro Max, build 3921): a QR-registered Mac row had no ⋯ — d30487e9b removed it — while
// 「고급」 told people to use 「그 줄의 ⋯」, so 알림 받기·화면 연결 경로·원격 중지 hid behind a long press and a tap went straight
// to Face ID. The row draws the menu again, next to its 「워크룸」 button (the Screen-registered Workroom unification).
test('a QR-registered Mac row draws its ⋯ menu beside 「워크룸」, as 「고급」 says', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const qrOnly = macs.slice(macs.indexOf('ForEach(availableMacs) { mac in'), macs.indexOf('.onDelete { offsets in'));
  const row = qrOnly;
  const at = (text: string) => { const i = row.indexOf(text); expect(i).toBeGreaterThan(-1); return i; };
  expect(at('Button { viewing = mac } label: {')).toBeLessThan(at('Spacer()'));
  expect(at('Spacer()')).toBeLessThan(at('viewButton(displayName(for: mac)) { viewing = mac }'));
  expect(at('viewButton(displayName(for: mac)) { viewing = mac }')).toBeLessThan(at('workroomButton(mac)'));
  expect(at('workroomButton(mac)')).toBeLessThan(at('rowMenu(for: mac, alertsFor: mac.communityID == nil ? mac : nil, connectionSettings: true)'));
  // The help text and the row cannot drift apart again: both name the ⋯ › 「연결 경로」.
  expect(macs).toContain('그 줄의 ⋯ › 「연결 경로」에서 고르세요.');
  const menu = macs.slice(macs.indexOf('private func rowMenu('), macs.indexOf('private func removeFromThisDevice('));
  expect(menu).toContain('.accessibilityIdentifier("screenMacMore")');
  expect(menu).toContain('Menu("연결 경로", systemImage: "network") {');
  expect(menu).toContain('if mac.communityID == nil { routeChoices(for: mac) }');
  // 「화면 보기」 is named on every row (2026-12-17).
  expect(macs).toContain('Button("화면 보기", action: action)');
  expect(macs).toContain('.accessibilityIdentifier("screenMacView")');
});

// Phone wave 2: a phone with no approval role saw 「승인·중단 바로 가기」 over a single 「원격 차단」.
test('the shortcuts heading names only what it shows', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  const shortcuts = macs.slice(macs.indexOf('private struct ScreenApprovalShortcuts'), macs.indexOf('.sheet(isPresented: $safety)'));
  expect(shortcuts).toContain('Label(center.administrator ? "승인·중단 바로 가기" : "중단 바로 가기", systemImage: "checkmark.shield")');
  expect(shortcuts).toContain('.accessibilityAddTraits(.isHeader)');
  expect(shortcuts).not.toContain('Label("승인·중단 바로 가기"');
});
// Phone wave 2: the 「Mac 화면」 sheet said 「Mac 화면」 twice — its title and the section header right under it.
test('the Mac 화면 sheet keeps one title; the home screen keeps the section header', () => {
  const macs = read('mobile/ios/App/ScreenMacsSection.swift');
  expect(macs).toContain('var showsHeader = true');
  expect(macs).toContain('if showsHeader { Text("Mac 화면") }');
  const sheet = read('mobile/ios/App/LANWorkroomView.swift');
  expect(sheet).toContain('ScreenMacsSection(scannedInvite: .constant(nil), initialViewerFingerprint: initialScreenFingerprint, showsHeader: false)');
  expect(sheet).toContain('.navigationTitle("Mac 화면")');
  expect(read('mobile/ios/App/RemoteHomeView.swift')).not.toContain('showsHeader: false');
});
