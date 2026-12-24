#if os(macOS)
import CryptoKit
import XCTest
@testable import ScreenControlCore
@testable import AgentsToZViewer

/// One keychain item for every Viewer process of a Mac. In-memory only: nothing here reads an installed account.
private final class SharedUnifiedItem: ViewerTargetsBackend, @unchecked Sendable {
    var bytes: Data?
    var unreadable = false
    private(set) var writes = 0
    func read() throws -> Data? {
        if unreadable { throw ScreenCommunityError.service("LOCKED") }
        return bytes
    }
    func write(_ data: Data) throws { bytes = data; writes += 1 }
}

/// 2026-11-08: 1호 and 3호 each ran two Viewers at once. The main window and the sheet must count the same Macs.
@MainActor
final class ViewerSharedStoreChecks: XCTestCase {
    private func fixture() throws -> (ScreenCommunityAuthority, ScreenCommunityHostIdentity, CommunityAccessPlan) {
        let host = P256.Signing.PrivateKey(), bio = P256.Signing.PrivateKey(), operation = P256.Signing.PrivateKey()
        let profile = UUID().uuidString.lowercased(), device = UUID().uuidString.lowercased()
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: P256.Signing.PrivateKey().publicKey, profileID: profile)
        let identity = ScreenCommunityHostIdentity(profileID: profile, deviceID: device, name: "아젠투지3호", publicKey: host.publicKey, boundViewerKey: nil)
        let plan = try CommunityAccessPlan(profileId: profile, deviceId: device, name: "아젠투지3호", kind: .desktop,
            hostKey: host.publicKey.x963Representation, biometricKey: bio.publicKey.x963Representation,
            operationKey: operation.publicKey.x963Representation, capabilities: [.screenView, .receiveView])
        return (authority, identity, plan)
    }

    /// A Viewer launched before the other one made the plan kept 「no plan」 from launch: it listed the common Macs its
    /// refresh found but counted the old community's, and still offered the old community's rows.
    func testAPlanAnotherViewerProcessMadeIsSeenAtTheNextRefresh() async throws {
        let (authority, identity, plan) = try fixture()
        let item = SharedUnifiedItem()
        let earlier = ViewerUnifiedEnrollment(authority: authority, store: ViewerUnifiedStore(backend: item))
        XCTAssertFalse(earlier.hasEnrollmentPlan)
        let other = ViewerUnifiedStore(backend: item)
        try other.install(.init(operationBlob: Data("not-a-secure-enclave-key".utf8)))
        try other.stage(plan, expectedAcceptedPlan: nil)
        XCTAssertFalse(earlier.hasEnrollmentPlan, "only the launch-time read so far")
        let writes = item.writes
        // The fixture key stops the refresh before any request is made; the plan was read first.
        _ = try? await earlier.refresh(identity: identity)
        XCTAssertTrue(earlier.hasEnrollmentPlan)
        XCTAssertEqual(item.writes, writes, "reading the shared item changes nothing in it")
    }

    func testAnAccountWithoutAPlanIsNotCountedAsOneAndTheFlagIsNeverLowered() async throws {
        let (authority, identity, _) = try fixture()
        let item = SharedUnifiedItem()
        let fresh = ViewerUnifiedEnrollment(authority: authority, store: ViewerUnifiedStore(backend: item))
        try ViewerUnifiedStore(backend: item).install(.init(operationBlob: Data("not-a-secure-enclave-key".utf8)))
        _ = try? await fresh.refresh(identity: identity)
        XCTAssertFalse(fresh.hasEnrollmentPlan, "a device key alone is no plan")
        // An unreadable store at launch already counts as a plan (it cannot authorize the weaker path); a later empty read
        // does not lower it.
        let locked = SharedUnifiedItem(); locked.unreadable = true
        let guarded = ViewerUnifiedEnrollment(authority: authority, store: ViewerUnifiedStore(backend: locked))
        XCTAssertTrue(guarded.hasEnrollmentPlan)
        locked.unreadable = false
        _ = try? await guarded.refresh(identity: identity)
        XCTAssertTrue(guarded.hasEnrollmentPlan)
    }

    /// 3호: the main window listed 1호 while 「현재 등록 동작」 said 「연결할 다른 Mac 0대」. The status is written when a refresh ends,
    /// and the list changes after it (a connection's own refresh, a lapsed lease), so the status names no count.
    func testTheRegisteredStatusNamesNoCountThatCouldGoStale() {
        let status = ViewerCommunityAccount.registeredStatus(member: "아젠투지3호", community: "내 AgentsToZ 커뮤니티")
        XCTAssertTrue(status.hasPrefix("아젠투지3호 등록 완료 · 내 AgentsToZ 커뮤니티"))
        XCTAssertNil(status.range(of: #"\d+\s*대"#, options: .regularExpression), status)
        XCTAssertFalse(status.contains("연결할 다른 Mac"))
        // The one count left is the summary's, drawn from the list each time the sheet draws.
        XCTAssertEqual(ViewerCommunitySummary.make(.init(registered: true, needsControl: false, control: .notAttempted, otherMacs: 1)).line,
                       "이 Mac · 커뮤니티 연결됨 · 연결할 다른 Mac 1대")
    }
}
#endif
