import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 「이 창 열기」 → the same Mac's screen. The workspace page names the Mac (its Screen fingerprint); the 「Mac 화면」 list opens
// it only through a row it already draws. Before 2026-11-28 the list looked once, as it appeared, so a community list still
// loading — or one shown only after 「한 번 인증하고 사용 시작」 — always ended in 「확인하지 못했습니다」. The decision lives in
// AgentsToZCore (`ScreenViewerHandoff`, checked by the core checks); this pins how the screen drives it.
const root = join(import.meta.dir, '..');
const section = readFileSync(join(root, 'mobile/ios/App/ScreenMacsSection.swift'), 'utf8');
const shell = readFileSync(join(root, 'mobile/ios/App/LANWorkroomView.swift'), 'utf8');
const handoff = readFileSync(join(root, 'mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenViewerHandoff.swift'), 'utf8');
const body = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = source.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};

test('both presentations select only one of the same already-authorized Mac rows', () => {
  const resolve = body(section, 'func lookup(_ fingerprint:', '\n    }\n');
  expect(resolve).toContain('matchesRegisteredFingerprint(fingerprint, id: mac.id, publicKey: mac.macPublicKey)');
  expect(resolve).toContain('community.unified.screenTargets.filter');
  expect(resolve).toContain('pairedRows.filter(matches)');
  expect(resolve).toContain('ScreenViewerHandoff.step(community: common.count, paired: paired.count');
  expect(resolve).toMatch(/case \.openCommunity: return \(step, common\.first\.map/);
  expect(resolve).toMatch(/case \.openPaired: return \(step, paired\.first\.map/);
  expect(resolve).toContain('case .wait, .waitForUse, .giveUp: return (step, nil)');
  expect(resolve).not.toMatch(/connect\(|sign\(|URL\(|openURL/);

  const open = body(section, 'private func openInitialViewer()', '\n    }\n');
  expect(open).toContain('guard let fingerprint = pendingViewer, viewing == nil, commonViewing == nil, !registering, !actionsOpen');
  expect(open).toContain('.lookup(fingerprint)');
  expect(open).toMatch(/case let \.community\(target, _\):\s*pendingViewer = nil[\s\S]*commonViewing = target/);
  expect(open).toMatch(/case let \.paired\(mac\):\s*pendingViewer = nil\s*viewing = mac/);
  expect(open).toMatch(/if lookup.step == \.giveUp \{\s*pendingViewer = nil\s*notice = ScreenViewerHandoff\.giveUpText/);
});

test('an activity handoff waits in place and presents Viewer once when the exact Mac is ready', () => {
  const open = body(shell, 'private func presentViewer(', 'private func screenDisplayMac(');
  expect(open).toContain('guard session.screenViewerRequest == request else { return }');
  expect(open).toContain('guard canPresentScreens else');
  expect(open).toContain('.lookup(request.fingerprint)');
  expect(open).toMatch(/if presentation == \.wait \{\s*waitingViewer = WaitingViewer\(workspace: session.id, request: request\)\s*return\s*\}/);
  expect(open).toMatch(/session\.clearScreenViewerRequest\(request.id\)\s*waitingViewer = nil\s*if let destination = lookup.destination \{\s*directScreen = destination\s*return\s*\}/);
  expect(open).toContain('showScreenPicker(fingerprint: timedOut ? nil : request.fingerprint)');
  expect(shell).toContain('.onChange(of: waitingViewerStep)');
  expect(shell).toContain('.task(id: waitingViewer)');
  expect(shell).toContain('guard !Task.isCancelled, waitingViewer == waiting, waiting.workspace == session.id else { return }');
  expect(shell).toContain('presentViewer(waiting.request, expired: true)');
  const cover = body(shell, '.fullScreenCover(item: $directScreen', '.onChange(of: session.fleetAskRequested)');
  expect(cover).toContain('ScreenViewerReopening');
  expect(cover).toContain('communityTarget: peer.peer');
  expect(cover).toContain('qrMac: nearby.map(screenDisplayMac), nearbyFirst: true');
  expect(cover).toContain('route: mac.connectionRoute ?? legacyScreenRoute');
  expect(cover).toContain('!ids.contains(target.id) { directScreen = nil }');
  expect(cover).toContain('mac.communityID != nil, !ids.contains(mac.id) { directScreen = nil }');
});

test('the portal cancels only the activity intent it issued and older native apps still get the fingerprint', () => {
  const portal = readFileSync(join(root, 'src/remote-control-portal-main.tsx'), 'utf8');
  expect(portal).toContain('pending.bridge.postMessage(`cancel:${pending.id}`)');
  expect(portal).toContain('useLayoutEffect(()=>cancelActivityViewer,[workspaceConnectionKey,workspaceTab,cancelActivityViewer])');
  const open = body(portal, 'const openActivityViewer=', '// 기록 › 내가 한 말');
  expect(open).toContain('selectedHostIdRef.current!==selectedHostId');
  expect(open).toContain('manager.controller(selectedHostId)!==selectedController');
  expect(open).toContain('nativeScreenViewerIntent.postMessage(`open:${id}:${fingerprint}`)');
  expect(open).toContain('else nativeScreenViewer?.postMessage(fingerprint)');
  const select = body(portal, 'const applySelection = ', 'const selectHost = ');
  expect(select).toMatch(/if \(selectedHostIdRef.current !== hostId\) \{\s*cancelActivityViewer\(\)/);
});

test('the request is taken once per presentation and looked for again as the list and standing change', () => {
  expect(section).not.toContain('handledInitialViewer');
  expect(section).toContain('if !armedViewer { armedViewer = true; pendingViewer = initialViewerFingerprint }');
  for (const trigger of [
    '.onChange(of: macs.map(\\.id)) { _, _ in openInitialViewer() }',
    '.onChange(of: community.busy || community.unified.busy) { _, _ in openInitialViewer() }',
    '.onChange(of: standing) { _, _ in openInitialViewer() }',
    '.onChange(of: registering) { _, _ in openInitialViewer() }',
    '.onChange(of: actionsOpen) { _, _ in openInitialViewer() }',
  ]) expect(section).toContain(trigger);
  expect(body(section, '.onChange(of: community.macs.map(\\.id))', '.onChange(of: community.unified.screenTargets')).toContain('openInitialViewer()');
});

test("the person's own choice spends the hint, and the waiting line says what is next", () => {
  expect(section).toContain('.onChange(of: viewing?.id) { _, id in if id != nil { pendingViewer = nil } }');
  expect(section).toContain('.onChange(of: commonViewing?.id) { _, id in if id != nil { pendingViewer = nil } }');
  expect(section).toContain('if pendingViewer != nil, let step = viewerStep, let text = ScreenViewerHandoff.pendingText(step)');
  expect(section).toContain('.accessibilityIdentifier("screenViewerHandoffPending")');
  // The use session is started by the person under the rows; the list only waits for it.
  expect(handoff).toContain('「한 번 인증하고 사용 시작」');
  expect(handoff).toContain('return standing == .useNotStarted ? .waitForUse : .giveUp');
});
