import Foundation
#if !CORE_CHECKS
@testable import AgentsToZCore
#endif

struct ScreenViewerHandoffChecks {
    func runAll() throws {
        try testOpensOnlyTheOneMatchingRow()
        try testPhoneRenameKeepsOneRowPerPinnedMac()
        try testWaitsForTheListAndForTheUseSessionInsteadOfGivingUp()
        try testPendingDirectViewerIsScopedToItsRequest()
        try testOnlyDirectoryLoadingDefersThePresentation()
    }

    func testPhoneRenameKeepsOneRowPerPinnedMac() throws {
        struct Registration: Equatable {
            let fingerprint: String
            let phoneName: String
            let time: Date
        }
        let first = String(repeating: "a", count: 64)
        let second = String(repeating: "b", count: 64)
        let older = Registration(fingerprint: first, phoneName: "iPhone", time: Date(timeIntervalSince1970: 100))
        let newer = Registration(fingerprint: first, phoneName: "New iPhone name", time: Date(timeIntervalSince1970: 120))
        let other = Registration(fingerprint: second, phoneName: newer.phoneName, time: older.time)
        let rows = [older, other, newer]
        let preferred = ScreenViewerHandoff.preferredQRRows(rows, fingerprint: \.fingerprint, registeredAt: \.time)
        try checkEqual(preferred, [newer, other])
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: preferred.filter { $0.fingerprint == first }.count,
                                                loading: false, standing: .notJoined), .openPaired)
    }

    func testOpensOnlyTheOneMatchingRow() throws {
        let open = ScreenRowRoute.CommunityStanding.macNotListed
        try checkEqual(ScreenViewerHandoff.step(community: 1, paired: 0, loading: false, standing: open), .openCommunity)
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 1, loading: false, standing: .notJoined), .openPaired)
        // A row found while a read is still in flight opens at once; the read cannot make it less true.
        try checkEqual(ScreenViewerHandoff.step(community: 1, paired: 0, loading: true, standing: .checking), .openCommunity)
        // Two rows claiming one Mac never open, and waiting would not settle which.
        try checkEqual(ScreenViewerHandoff.step(community: 1, paired: 1, loading: true, standing: .checking), .giveUp)
        try checkEqual(ScreenViewerHandoff.step(community: 2, paired: 0, loading: false, standing: open), .giveUp)
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 2, loading: false, standing: .notJoined), .giveUp)
    }

    func testWaitsForTheListAndForTheUseSessionInsteadOfGivingUp() throws {
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 0, loading: true, standing: .macNotListed), .wait)
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 0, loading: false, standing: .checking), .wait)
        try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 0, loading: false, standing: .useNotStarted), .waitForUse)
        // Read, and the Mac is not on this phone's list: say so once and let the person choose.
        for standing in [ScreenRowRoute.CommunityStanding.macNotListed, .notJoined, .waitingForApproval] {
            try checkEqual(ScreenViewerHandoff.step(community: 0, paired: 0, loading: false, standing: standing), .giveUp)
        }
        try checkTrue(ScreenViewerHandoff.pendingText(.wait) != nil)
        try checkTrue(ScreenViewerHandoff.pendingText(.waitForUse)?.contains("한 번 인증하고 사용 시작") == true)
        for step in [ScreenViewerHandoff.Step.openCommunity, .openPaired, .giveUp] { try checkEqual(ScreenViewerHandoff.pendingText(step), nil) }
    }

    func testPendingDirectViewerIsScopedToItsRequest() throws {
        typealias Request = ScreenViewerHandoff.Request
        let first = UUID(), second = UUID()
        let mac = String(repeating: "a", count: 64)
        let other = String(repeating: "b", count: 64)
        let old = Request.applying("open:\(first):\(mac)", to: nil)
        try checkEqual(old?.fingerprint, mac)
        try checkEqual(old?.allowsDeferredOpen, true)
        try checkEqual(Request.applying("open:\(first):\(other)", to: old), old)
        let current = Request.applying("open:\(second):\(mac)", to: old)
        try checkEqual(current?.id, second)
        try checkEqual(Request.applying("cancel:\(first)", to: current), current)
        for invalid in ["cancel", "cancel:\(second):extra", "open:\(first):\(mac.uppercased())",
                        "open:\(first):", "open:unknown:\(mac)", "open:\(first):\(mac)0"] {
            try checkEqual(Request.applying(invalid, to: current), current)
        }
        try checkEqual(Request.applying("cancel:\(second)", to: current), nil)
    }

    func testOnlyDirectoryLoadingDefersThePresentation() throws {
        let mac = String(repeating: "a", count: 64)
        let request = ScreenViewerHandoff.Request(id: UUID(), fingerprint: mac, allowsDeferredOpen: true)!
        let oldPortal = ScreenViewerHandoff.Request(id: UUID(), fingerprint: mac, allowsDeferredOpen: false)!
        let ready = ScreenViewerHandoff.step(community: 1, paired: 0, loading: false, standing: .macNotListed)
        let loading = ScreenViewerHandoff.step(community: 0, paired: 0, loading: true, standing: .checking)
        try checkEqual([loading, ready].map { ScreenViewerHandoff.presentation(for: $0, request: request, expired: false) }, [.wait, .viewer])
        try checkEqual(ScreenViewerHandoff.presentation(for: loading, request: request, expired: true), .picker)
        try checkEqual(ScreenViewerHandoff.presentation(for: ready, request: request, expired: true), .viewer)
        try checkEqual(ScreenViewerHandoff.presentation(for: loading, request: oldPortal, expired: false), .picker)
        try checkEqual(ScreenViewerHandoff.presentation(for: ready, request: oldPortal, expired: false), .viewer)
        for step in [ScreenViewerHandoff.Step.waitForUse, .giveUp] {
            try checkEqual(ScreenViewerHandoff.presentation(for: step, request: request, expired: false), .picker)
        }
    }
}

#if !CORE_CHECKS
import XCTest

final class ScreenViewerHandoffTests: XCTestCase {
    func testScreenViewerHandoff() throws { try ScreenViewerHandoffChecks().runAll() }
}
#endif
