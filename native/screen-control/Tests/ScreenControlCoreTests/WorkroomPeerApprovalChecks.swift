import CryptoKit
import Foundation
#if !CORE_CHECKS
import XCTest
@testable import ScreenControlCore
#endif

struct WorkroomPeerApprovalChecks {
    private func fixture(_ name: String = "workroom-peer-approval-v1") throws -> [String: Any] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let url = root.appending(path: "tests/fixtures/\(name).json")
        guard let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] else {
            throw CheckFailure(description: "Missing Workroom approval fixture")
        }
        return fixture
    }

    private func challenge() throws -> [String: Any] {
        guard let challenge = try fixture()["challenge"] as? [String: Any] else {
            throw CheckFailure(description: "Missing Workroom challenge")
        }
        return challenge
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    private func refuses(_ message: String, _ use: () throws -> Void) throws {
        do { try use() } catch is WorkroomPeerApprovalError { return }
        throw CheckFailure(description: message)
    }

    func wireBytesMatchTypeScript() throws {
        let data = try fixture()
        let parsed = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: challenge()))
        try check(parsed.workroomLabel == "배포 검토 워크룸", "Workroom label changed")
        try check(hex(parsed.challengeBytes) == data["challengeHex"] as? String, "Host challenge bytes differ")
        try check(hex(parsed.approvalBytes) == data["approvalHex"] as? String, "Approver signature bytes differ")
    }

    func agentWireBytesMatchTypeScript() throws {
        let data = try fixture("agent-mobile-confirmation-v1")
        guard var row = data["challenge"] as? [String: Any] else { throw CheckFailure(description: "Missing agent request") }
        let parsed = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: row))
        try check(parsed.isAgentConfirmation, "Expected an agent confirmation")
        try check(hex(parsed.challengeBytes) == data["challengeHex"] as? String, "Agent challenge bytes differ")
        try check(hex(parsed.approvalBytes) == data["approvalHex"] as? String, "Agent approval bytes differ")
        row["workroomLabel"] = "다른 작업"
        try refuses("Accepted a label that did not match the agent confirmation") {
            _ = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: row))
        }
    }

    /// Opening a Screen-registered Workroom on another device's approval (2026-12-17): its own domains, a fingerprint requester.
    func screenOpenWireBytesMatchTypeScript() throws {
        let data = try fixture("screen-workroom-peer-open-v1")
        guard var row = data["challenge"] as? [String: Any] else { throw CheckFailure(description: "Missing Screen open request") }
        let parsed = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: row))
        try check(parsed.isScreenOpen && !parsed.isAgentConfirmation, "Expected a Screen open")
        try check(hex(parsed.challengeBytes) == data["challengeHex"] as? String, "Screen open challenge bytes differ")
        try check(hex(parsed.approvalBytes) == data["approvalHex"] as? String, "Screen open approval bytes differ")
        var other = row
        other["workroomLabel"] = "배포 검토 워크룸"
        try refuses("Accepted a Screen open whose label does not say so") {
            _ = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: other))
        }
        row["requesterDeviceId"] = "00000000-0000-4000-8000-000000000005"
        try refuses("Accepted a Screen open named by a controller id") {
            _ = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: row))
        }
        var unknown = data["challenge"] as! [String: Any]
        unknown["purpose"] = "screen-workroom-open-v2"
        try refuses("Accepted an unknown purpose") {
            _ = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: unknown))
        }
    }

    func pinsHostAndChecksDeadline() throws {
        let parsed = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: challenge()))
        let host = P256.Signing.PrivateKey(), other = P256.Signing.PrivateKey()
        let signature = try ScreenCommunityRequest.base64(host.signature(for: parsed.challengeBytes).rawRepresentation)
        let wrongPurpose = try ScreenCommunityRequest.base64(host.signature(for: parsed.approvalBytes).rawRepresentation)
        let key = host.publicKey.x963Representation
        try parsed.verifyHost(signature: signature, enrolledHostId: parsed.hostId, hostPublicKey: key, now: parsed.issuedAt)
        try refuses("Accepted another host signing key") {
            try parsed.verifyHost(signature: signature, enrolledHostId: parsed.hostId,
                                  hostPublicKey: other.publicKey.x963Representation, now: parsed.issuedAt)
        }
        try refuses("Accepted approval signature in the host signature role") {
            try parsed.verifyHost(signature: wrongPurpose, enrolledHostId: parsed.hostId, hostPublicKey: key, now: parsed.issuedAt)
        }
        try refuses("Accepted a different host ID") {
            try parsed.verifyHost(signature: signature, enrolledHostId: parsed.hostBootId, hostPublicKey: key, now: parsed.issuedAt)
        }
        try refuses("Accepted an expired challenge") {
            try parsed.verifyHost(signature: signature, enrolledHostId: parsed.hostId, hostPublicKey: key, now: parsed.expiresAt)
        }
    }

    func rejectsAmbiguousRequests() throws {
        let correct = try challenge()
        for (key, value) in [
            ("extra", "danger"), ("grantRevision", true), ("issuedAt", 1_800_000_000_000.25),
            ("workroomLabel", "배포\u{202E} 검토"), ("workroomLabel", "Cafe\u{0301}"),
        ] as [(String, Any)] {
            var modified = correct
            modified[key] = value
            try refuses("Accepted invalid \(key)") {
                _ = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: modified))
            }
        }
        let original = String(decoding: try JSONSerialization.data(withJSONObject: correct), as: UTF8.self)
        let duplicate = "{\"grantRevision\":999," + original.dropFirst()
        try refuses("Accepted duplicate grantRevision") {
            _ = try WorkroomPeerApprovalChallenge(json: Data(duplicate.utf8))
        }
    }
}

#if !CORE_CHECKS
final class WorkroomPeerApprovalTests: XCTestCase {
    func testSharedChallengeBytes() throws { try WorkroomPeerApprovalChecks().wireBytesMatchTypeScript() }
    func testAgentChallengeBytes() throws { try WorkroomPeerApprovalChecks().agentWireBytesMatchTypeScript() }
    func testScreenOpenChallengeBytes() throws { try WorkroomPeerApprovalChecks().screenOpenWireBytesMatchTypeScript() }
    func testPinnedHostAndDeadline() throws { try WorkroomPeerApprovalChecks().pinsHostAndChecksDeadline() }
    func testAmbiguousRequestRefusals() throws { try WorkroomPeerApprovalChecks().rejectsAmbiguousRequests() }
}
#endif
