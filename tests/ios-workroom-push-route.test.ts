import {describe, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {isScreenViewerFingerprint} from '../src/mobileExternalSessions';

// Journey ④ on the iPhone app (C9–C11): where a tapped Workroom notice goes. The pure decision is tested in AgentsToZCore
// (WorkroomPushTests); the app target is compiled by the unsigned simulator build, not by bun, so these are source contracts
// for the wiring around it.
const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const home = read('mobile/ios/App/RemoteHomeView.swift');
const at = (needle: string, text: string, from = 0) => {
  const index = text.indexOf(needle, from);
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
};

describe('iPhone app: routing a tapped Workroom notice', () => {
  test('the notification delegate uses the protocol-sized Workroom envelope before validating the pinned Mac', () => {
    const registration = read('mobile/ios/App/ScreenPushRegistration.swift');
    const handler = registration.slice(at('func tappedWorkroom(', registration), at('func takeLiveReport(', registration));
    expect(at('WorkroomActivityEvent.notificationMessage(message: message, signature: signature)', handler))
      .toBeLessThan(at('WorkroomActivityEvent.open(signed, mac: pinned, device: device, now: now)', handler));
  });

  const activePass = home.slice(at('if scenePhase == .active {', home), at('.onChange(of: ScreenPushCenter.shared.liveReport?.report)', home));

  test('a tap switching workspaces is never followed by another resumed workspace', () => {
    expect(home).toContain('private var workroomSwitchPending: Bool { openAfterWorkroom != nil || tapAfterWorkroom != nil }');
    // The .active pass neither resumes the saved workspace nor the LAN model while the closing cover opens the tapped one.
    expect(activePass).toContain('if workroom == nil, !workroomSwitchPending, !showScanner,');
    expect(activePass).toContain('if workroom == nil, !workroomSwitchPending { await model.resume() }');
    // Nor does a live report or a cancelled scan in between.
    const resume = home.slice(at('private func resumeIfIdle()', home), at('/// A tapped Workroom notice, routed once', home));
    expect(resume).toContain('if workroom == nil, !workroomSwitchPending, scenePhase == .active,');
  });

  test('a tap arriving while the .active pass waits joins its routing, so its notice reaches the resumed workspace', () => {
    // Held from launch until the first .active pass routes: a cold-launch tap waits for the store wipe and the resume too.
    expect(home).toContain('@State private var activePassRoutingPending = true');
    const observer = home.slice(at('.onChange(of: ScreenPushCenter.shared.workroomTapID, initial: true)', home));
    expect(at('if activePassRoutingPending { heldWorkroomTap = tap; return }', observer)).toBeLessThan(at('routeWorkroomTap(tap)', observer));
    // Order inside the pass: raise the gate, purge a pending store wipe (before any page, a tap's included), lower the gate,
    // route the held tap, then resume the saved workspace and hand it the plain notice.
    const raise = at('activePassRoutingPending = true', activePass);
    const purge = at('if workroom == nil { WorkroomStoreWipe.purgePending() }', activePass);
    const lower = at('activePassRoutingPending = false', activePass);
    const route = at('if let held = heldWorkroomTap { heldWorkroomTap = nil; tapNotice = routeWorkroomTap(held) }', activePass);
    const resumed = at('let resumed = LANWorkroomSession.resumeSaved()', activePass);
    const notice = at('if let tapNotice { resumed.showWorkroomTapNotice(tapNotice) }', activePass);
    expect(raise).toBeLessThan(purge);
    expect(purge).toBeLessThan(lower);
    expect(lower).toBeLessThan(route);
    expect(route).toBeLessThan(resumed);
    expect(resumed).toBeLessThan(notice);
    // No await between lowering the gate and routing: no tap can slip past both.
    expect(activePass.slice(lower, route)).not.toContain('await');
  });

  test('an unloaded page that still holds a one-use link is never closed for a tap', () => {
    const session = read('mobile/ios/App/LANWorkroomView.swift');
    expect(session).toContain('opensWithOneUseLink = !(bootstrapURL.fragment ?? "").isEmpty');
    expect(home).toContain('opensWithOneUseLink: $0.opensWithOneUseLink) },');
    const route = read('mobile/ios/AgentsToZCore/Sources/AgentsToZCore/WorkroomPush.swift');
    expect(route).toContain('if !open.hasLoadedDocument, !open.opensWithOneUseLink,');
  });
});

describe('the tap Mac and push.identity name a Mac the same way (design §5.4)', () => {
  // One fixed P-256 key (private scalar 0x01 × 32): its X9.63 point, and SHA-256 of it in lowercase hex. The Swift side pins
  // the same two literals (WorkroomPushTests.testTheTapMacMatchesTheMacIdentityGolden), so neither encoding can drift alone.
  const x963 = '046ff03b949241ce1dadd43519e6960e0a85b41a69a05c328103aa2bce1594ca163c4f753a55bf01dc53f6c0b0c7eee78b40c6ff7d25a96e2282b989cef71c144a';
  const mac = '256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0';

  test('SHA-256 of the X9.63 point, lowercase hex, is what push.identity accepts', () => {
    expect(createHash('sha256').update(Buffer.from(x963, 'hex')).digest('hex')).toBe(mac);
    expect(isScreenViewerFingerprint(mac)).toBe(true);
    expect(isScreenViewerFingerprint(mac.toUpperCase())).toBe(false);
  });

  test('the Swift golden test and the phone tap use the same literals and derivation', () => {
    const swift = read('mobile/ios/AgentsToZCore/Tests/AgentsToZCoreTests/WorkroomPushTests.swift');
    expect(swift).toContain(`static let goldenX963 = "${x963}"`);
    expect(swift).toContain(`static let goldenMac = "${mac}"`);
    expect(read('mobile/ios/App/ScreenPushRegistration.swift')).toContain('mac = WorkroomPushTap.macFingerprint(x963PublicKey: event.macKey)');
    // The Mac side prints the same derivation for push.identity (read only here; nothing in native/screen-control changes).
    expect(read('native/screen-control/Sources/ScreenControlCore/Signing.swift'))
      .toContain('public static func fingerprint(of key: P256.Signing.PublicKey) -> Data { sha256(key.x963Representation) }');
    expect(read('native/screen-control/Sources/AgentsToZScreen/main.swift'))
      .toContain('print(fingerprint.map { String(format: "%02x", $0) }.joined())');
  });
});
