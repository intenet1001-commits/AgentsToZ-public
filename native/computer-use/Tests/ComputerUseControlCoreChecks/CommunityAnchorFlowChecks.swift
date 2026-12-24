import Foundation
import Security
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// Slice C (C1–C2): the anchor's status and propose operations and Control's own connect and leave flows, against the
/// in-memory keychain model. Nothing here opens a window or reaches the person's keychain.
enum CommunityAnchorFlowChecks {
    static let own = CommunityTrustAnchorChecks.own, shared = CommunityTrustAnchorChecks.shared
    static var good: [String: Any] { CommunityTrustAnchorChecks.good }
    static var other: [String: Any] { CommunityTrustAnchorChecks.other }
    static let now = CommunityTrustAnchorChecks.now
    static let ids = ["0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "16fd2706-8baf-433b-82eb-8c7fada847da",
                      "886313e1-3b8a-4372-9b90-0c9aee199e5d", "6f9619ff-8b86-4d01-b42d-00cf4fc964ff"]

    /// A Control process over one in-memory keychain; `restart()` keeps the keychain and drops the RAM.
    final class Rig {
        let model = ControlKeychainModel(entitled: [CommunityAnchorFlowChecks.own, CommunityAnchorFlowChecks.shared])
        var keychain: CommunityControlAnchorKeychain { CommunityControlAnchorKeychain(items: model) }
        var entitled = true, forgets = 0, entitledAsks = 0, uptime: TimeInterval = 1_000
        private(set) var book: CommunityAnchorBook!
        let mode: CommunityControlTrustMode
        init(_ mode: CommunityControlTrustMode = .runtime) { self.mode = mode; restart() }
        func restart() {
            book = CommunityAnchorBook(mode: mode, keychain: keychain, entitled: { [unowned self] in self.entitledAsks += 1; return self.entitled },
                                       forget: { [unowned self] in self.forgets += 1 }, uptime: { [unowned self] in self.uptime })
        }
        /// The services of the writes (add, update, delete) from call `since` on, in order and without repeats in a row.
        func written(since: Int) -> [String] {
            var out: [String] = []
            for call in model.calls[since...] where call.0 != "copy" {
                let service = call.1[kSecAttrService as String] as? String ?? "?"
                if out.last != service { out.append(service) }
            }
            return out
        }
        var record: CommunityControlAnchorRecord? { if case .record(let r) = keychain.readRecord() { r } else { nil } }
        var pin: CommunityControlAnchorPin? { if case .pin(let p) = keychain.readPin() { p } else { nil } }
        func propose(_ id: String, _ anchor: [String: Any] = CommunityAnchorFlowChecks.good, at time: Int64) -> String {
            do { return "ok:" + ((try book.propose(proposalId: id, anchor: anchor, now: time))["state"] as? String ?? "?") }
            catch let error as ControlError { return "refuse:" + error.code + (error.notDispatched ? "" : ":dispatched") }
            catch { return "other" }
        }
        /// The app's glue: begin, one prompt with the ticket's own reason and policy, finish.
        func confirm(_ id: String, at time: Int64, prompts: inout [(String, CommunityAnchorAuthenticationPolicy)], answer: Bool = true,
                     during: () -> Void = {}) -> CommunityAnchorOutcome {
            switch book.beginConfirm(id, now: time) {
            case .failure(let refusal): return .refused(refusal)
            case .success(let ticket):
                prompts.append((ticket.reason, ticket.policy)); during()
                return book.finishConfirm(ticket, authenticated: answer, now: time + 1)
            }
        }
        func reset(at time: Int64, prompts: inout [(String, CommunityAnchorAuthenticationPolicy)], answer: Bool = true, steps: CommunityAnchorResetSteps,
                   during: () -> Void = {}) -> CommunityAnchorOutcome {
            switch book.beginReset(now: time) {
            case .failure(let refusal): return .refused(refusal)
            case .success(let ticket):
                prompts.append((ticket.reason, ticket.policy)); during()
                return book.finishReset(ticket, authenticated: answer, now: time + 1, steps: steps)
            }
        }
    }
    static func digest(_ anchor: [String: Any]) -> String { CommunityControlTrustAnchor.parseAnchor(anchor).map(CommunityControlTrustAnchor.digest)! }
    static func unwrap<T>(_ value: T?, _ what: String = "value", line: Int = #line) throws -> T {
        guard let value else { throw CheckFailure(description: "line \(line): \(what) missing") }
        return value
    }

    /// The in-memory keychain, except that the proposals item cannot be written (a locked or full keychain).
    final class RefusingProposalWrites: ControlKeychainItems, @unchecked Sendable {
        let inner: ControlKeychainModel
        init(_ inner: ControlKeychainModel) { self.inner = inner }
        private func proposals(_ query: [String: Any]) -> Bool { query[kSecAttrService as String] as? String == ControlKeychainQuery.anchorProposalsService }
        func copyMatching(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?) { inner.copyMatching(query) }
        func add(_ attributes: [String: Any]) -> OSStatus { proposals(attributes) ? errSecInteractionNotAllowed : inner.add(attributes) }
        func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus { proposals(query) ? errSecInteractionNotAllowed : inner.update(query, changes) }
        func delete(_ query: [String: Any]) -> OSStatus { inner.delete(query) }
    }

    static func testOnePendingNeverReplaced() throws {
        let rig = Rig()
        try check(rig.propose(ids[0], at: now) == "ok:pending", "the first proposal waits")
        let first = try unwrap(rig.book.pending(now: now))
        try check(first.proposalId == ids[0] && first.digest == digest(good) && first.expiresAt == now + 600_000 && first.host == "fixture.workers.dev",
                  "it names its anchor, check code and ten minutes")
        try check(first.fingerprint == CommunityControlTrustAnchor.fingerprint(digest: digest(good)), "fingerprint")
        for (id, anchor) in [(ids[1], other), (ids[1], good), (ids[0], good)] {
            try check(rig.propose(id, anchor, at: now + 10) == "refuse:community-anchor-pending", "a second proposal is refused, whatever it names")
        }
        try check(rig.book.pending(now: now + 10) == first, "the first one is still the one shown")
        try check(rig.book.decline(ids[1], now: now + 11) == false && rig.book.decline(ids[0], now: now + 11), "only its own 거절 ends it")
        try check(rig.book.proposal?.state == .declined && rig.book.pending(now: now + 12) == nil, "declined")
        try check(rig.record == nil && rig.pin == nil, "declining writes nothing")
        try check(rig.propose(ids[2], other, at: now + 20) == "ok:pending", "after it ended, a new one may wait")
    }

    static func testRollingHourPersistsAcrossRestart() throws {
        let rig = Rig()
        for (index, offset) in [0, 1_000, 2_000].enumerated() {
            try check(rig.propose(ids[index], at: now + Int64(offset)) == "ok:pending", "proposal \(index + 1) accepted")
            _ = rig.book.decline(ids[index], now: now + Int64(offset) + 1)
        }
        try check(rig.propose(ids[3], at: now + 3_000) == "refuse:community-anchor-rate-limited", "the 4th in the hour is refused")
        try check((rig.book.status(now: now + 3_000)["proposalsLeft"] as? Int) == 0, "none left")
        // A restart keeps the limit: the accepted times are in Control's own group.
        rig.restart()
        try check(rig.propose(ids[3], at: now + 4_000) == "refuse:community-anchor-rate-limited", "a restart does not reset the limit")
        try check(rig.model.stored(inGroup: own, service: ControlKeychainQuery.anchorProposalsService).count == 1
                  && rig.model.stored(inGroup: shared, service: ControlKeychainQuery.anchorProposalsService).isEmpty, "kept in Control's group only")
        // A clock moved back does not lift it either.
        try check(rig.propose(ids[3], at: now - 10_000_000) == "refuse:community-anchor-rate-limited", "an earlier clock is still inside the hour")
        // …but times more than a day ahead of the clock no longer count, so a clock that was set far ahead and then corrected
        // does not use up the limit for good (security review 2026-11-10).
        try check(rig.propose(ids[3], at: now + 2_000 - CommunityAnchorBook.futureHorizonMs) == "refuse:community-anchor-rate-limited", "a day ahead still counts")
        let ahead = Rig()
        for (index, offset) in [0, 1_000, 2_000].enumerated() {
            _ = ahead.propose(ids[index], at: now + Int64(offset)); _ = ahead.book.decline(ids[index], now: now + Int64(offset) + 1)
        }
        try check(ahead.propose(ids[3], at: now - CommunityAnchorBook.futureHorizonMs - 1) == "ok:pending", "more than a day ahead: not counted")
        // Exactly when the oldest is 3600 s old, one more is accepted.
        try check(rig.propose(ids[3], at: now + 3_599_999) == "refuse:community-anchor-rate-limited", "one millisecond early")
        try check(rig.propose(ids[3], at: now + 3_600_000) == "ok:pending", "accepted once the oldest is 3600 s old")
        try check((rig.book.status(now: now + 3_600_000)["proposalsLeft"] as? Int) == 0, "the new one counts")
        guard case .list(let at) = rig.keychain.readProposals() else { throw CheckFailure(description: "list readable") }
        try check(at == [now + 1_000, now + 2_000, now + 3_600_000], "at most three times, oldest first: \(at)")
        // The stored list is canonical; anything else is unavailable, never "empty".
        for bad in [#"{"at":[2,1],"v":1}"#, #"{"at":[1,2,3,4],"v":1}"#, #"{"v":1,"at":[]}"#, #"{"at":[1.5],"v":1}"#, #"{"at":[],"v":2}"#, "garbage"] {
            try check(CommunityControlAnchorProposals.parse(Data(bad.utf8)) == nil, "\(bad) refused")
        }
        try check(CommunityControlAnchorProposals.parse(Data(#"{"at":[],"v":1}"#.utf8)) == [], "empty list")
        rig.model.items = rig.model.items.map { item in
            var item = item
            if item[kSecAttrService as String] as? String == ControlKeychainQuery.anchorProposalsService { item[kSecValueData as String] = Data("garbage".utf8) }
            return item
        }
        let fresh = Rig(); fresh.model.items = rig.model.items
        try check(fresh.propose(ids[4], other, at: now + 9_000_000) == "refuse:community-anchor-unavailable", "an unreadable list refuses")
        // A list in another group is not Control's: it neither counts nor blocks.
        let planted = Rig()
        planted.model.items.append([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: ControlKeychainQuery.anchorProposalsService,
                                    kSecAttrAccount as String: "recent", kSecAttrAccessGroup as String: shared,
                                    kSecValueData as String: CommunityControlAnchorProposals.serialize([now, now + 1, now + 2])!])
        try check(planted.propose(ids[0], at: now + 3) == "ok:pending", "a full list planted in the shared group does not limit Control")
        // A time that cannot be stored is never shown: the proposal does not open.
        let model = ControlKeychainModel(entitled: [own, shared])
        let refusing = CommunityAnchorBook(mode: .runtime, keychain: CommunityControlAnchorKeychain(items: RefusingProposalWrites(model)),
                                           entitled: { true }, forget: {})
        do { _ = try refusing.propose(proposalId: ids[0], anchor: good, now: now); throw CheckFailure(description: "accepted without storing its time") }
        catch let error as ControlError { try check(error.code == "community-anchor-unavailable" && error.notDispatched, "unstorable: \(error.code)") }
        try check(refusing.proposal == nil && refusing.pending(now: now) == nil, "nothing pending")
    }

    static func testPendingExpires() throws {
        let rig = Rig()
        try check(rig.propose(ids[0], at: now) == "ok:pending", "pending")
        try check(rig.book.pending(now: now + 599_999) != nil, "still pending one millisecond before")
        try check(rig.book.pending(now: now + 600_000) == nil && rig.book.proposal?.state == .expired, "expired at 600 s")
        let status = rig.book.status(now: now + 600_001)
        try check((status["proposal"] as? [String: Any])?["state"] as? String == "expired", "status keeps the outcome")
        var prompts: [(String, CommunityAnchorAuthenticationPolicy)] = []
        try check(rig.confirm(ids[0], at: now + 600_002, prompts: &prompts) == .refused(.notPending) && prompts.isEmpty, "an expired one cannot be confirmed")
        try check(rig.propose(ids[1], at: now + 600_003) == "ok:pending", "a new one may wait")
        // One that expires while the person is in the prompt writes nothing.
        let late = Rig()
        _ = late.propose(ids[0], at: now)
        if case .success(let ticket) = late.book.beginConfirm(ids[0], now: now + 599_000) {
            try check(late.book.finishConfirm(ticket, authenticated: true, now: now + 600_000) == .refused(.notPending), "expired during the prompt")
        } else { throw CheckFailure(description: "begin") }
        try check(late.record == nil && late.pin == nil, "nothing written")
        // A wall clock turned back does not keep it pending: ten minutes of uptime expire it (security review 2026-11-10).
        let back = Rig()
        try check(back.propose(ids[0], at: now) == "ok:pending", "pending")
        back.uptime += 599
        try check(back.book.pending(now: now - 7_200_000) != nil, "still pending before ten minutes of uptime")
        back.uptime += 1
        try check(back.book.pending(now: now - 7_200_000) == nil && back.book.proposal?.state == .expired, "expired by uptime, whatever the wall clock")
        try check(back.propose(ids[1], at: now - 7_100_000) == "ok:pending", "the next one may wait")
    }

    static func testRefusalsInOrderOpenNothingAndDoNotCount() throws {
        func row(_ rig: Rig, _ anchor: Any?, _ id: String = ids[0]) -> String {
            do { _ = try rig.book.propose(proposalId: id, anchor: anchor, now: now); return "ok" }
            catch let error as ControlError { return error.code + (error.notDispatched ? "" : ":dispatched") }
            catch { return "other" }
        }
        // 1–2: a sealed, unmarked or malformed build refuses before it reads anything.
        for (mode, code) in [(CommunityControlTrustMode.sealed, "community-anchor-sealed"), (.none, "community-anchor-unsupported"),
                             (.malformed, "community-anchor-unsupported")] {
            let rig = Rig(mode)
            try check(row(rig, good) == code && row(rig, "garbage") == code, "\(mode) refuses first")
            try check(rig.model.calls.isEmpty && rig.entitledAsks == 0, "\(mode) reads nothing")
        }
        // 3: an invalid anchor or id, before any read.
        var bad = good; bad["origin"] = "https://fixture.workers.dev/"
        for value in [bad, "garbage", [String: Any](), good.merging(["extra": "x"]) { a, _ in a }] as [Any] {
            let rig = Rig()
            try check(row(rig, value) == "community-anchor-invalid" && rig.model.calls.isEmpty, "invalid anchor \(value)")
        }
        try check(row(Rig(), good, "0F8FAD5B-D9CB-469F-A165-70867728950E") == "community-anchor-invalid", "an uppercase id")
        // 4: the entitlement, the record or the list unreadable.
        let notEntitled = Rig(); notEntitled.entitled = false
        try check(row(notEntitled, good) == "community-anchor-unavailable" && notEntitled.model.calls.isEmpty, "not entitled: no read")
        let unreadable = Rig()
        guard case let .write(_, provisional) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)) else { throw CheckFailure(description: "confirm") }
        _ = try unreadable.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        unreadable.model.items[0][kSecAttrGeneric as String] = Data("7".utf8)
        try check(row(unreadable, good) == "community-anchor-unavailable", "an unreadable record")
        // 5: another anchor adopted here.
        let adopted = Rig()
        _ = try adopted.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        try check(row(adopted, other) == "community-anchor-mismatch", "mismatch while provisional")
        let activation = CommunityControlTrustAnchor.transition(provisional, .activate(digest: provisional.digest!, adoption: 1, now: now))
        try check(try adopted.keychain.commit(activation) && adopted.record?.state == .active, "activated")
        try check(row(adopted, other) == "community-anchor-mismatch", "mismatch while active")
        // 6: the same anchor already pinned here.
        try adopted.keychain.writePin(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: provisional.digest!))
        let confirmed = try adopted.book.propose(proposalId: ids[0], anchor: good, now: now)
        try check(confirmed["state"] as? String == "already-confirmed" && confirmed["fingerprint"] as? String == CommunityControlTrustAnchor.fingerprint(digest: provisional.digest!)
                  && Set(confirmed.keys) == ["state", "fingerprint"], "already confirmed")
        // None of these opened a proposal or counted.
        for rig in [notEntitled, unreadable, adopted] {
            try check(rig.book.proposal == nil, "no proposal")
            guard case .list(let at) = rig.keychain.readProposals() else { continue }
            try check(at.isEmpty, "nothing counted")
        }
        // The same anchor provisional but not pinned here waits for the person (a re-pin only).
        let unpinned = Rig()
        _ = try unpinned.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        try check(unpinned.propose(ids[0], at: now) == "ok:pending", "the same anchor, not pinned: pending")
        // The wire shape is closed before the operation sees it.
        func decode(_ body: [String: Any]) -> Bool {
            var request = body; request["v"] = 3; request["channel"] = "management"
            return (try? CommunityControlRequest.decode(JSONSerialization.data(withJSONObject: request))) != nil
        }
        try check(decode(["op": "community-anchor-status"]) && decode(["op": "community-anchor-propose", "proposalId": ids[0], "anchor": good]), "the two shapes")
        for body in [["op": "community-anchor-status", "extra": 1], ["op": "community-anchor-propose", "proposalId": ids[0]],
                     ["op": "community-anchor-propose", "proposalId": "nope", "anchor": good], ["op": "community-anchor-propose", "proposalId": ids[0], "anchor": "x"],
                     ["op": "community-anchor-propose", "proposalId": ids[0], "anchor": good.merging(["x": "y"]) { a, _ in a }],
                     ["op": "community-anchor-propose", "proposalId": ids[0], "anchor": good.merging(["origin": 1]) { _, b in b }],
                     ["op": "community-anchor-confirm", "proposalId": ids[0]], ["op": "community-anchor-reset"], ["op": "community-anchor-clear"],
                     ["op": "community-anchor-write", "anchor": good]] as [[String: Any]] {
            try check(!decode(body), "\(body) refused")
        }
    }

    static func testPromptsAndDenial() throws {
        let rig = Rig()
        _ = rig.propose(ids[0], at: now)
        var prompts: [(String, CommunityAnchorAuthenticationPolicy)] = []
        // A cancelled or failed prompt writes nothing and leaves the proposal waiting.
        try check(rig.confirm(ids[0], at: now + 1, prompts: &prompts, answer: false) == .cancelled, "cancelled")
        try check(rig.record == nil && rig.pin == nil && rig.forgets == 0 && rig.book.pending(now: now + 2) != nil, "nothing written")
        try check(prompts.map(\.1) == [.biometricsOrWatch], "one connect prompt, Touch ID or Watch")
        try check(prompts[0].0 == "이 Mac을 내 커뮤니티(fixture.workers.dev)에 연결합니다. 확인 코드 \(CommunityControlTrustAnchor.fingerprint(digest: digest(good))!)",
                  "the prompt names the host and check code: \(prompts[0].0)")
        prompts = []
        let before = rig.model.calls.count
        try check(rig.confirm(ids[0], at: now + 3, prompts: &prompts) == .confirmed, "confirmed")
        try check(prompts.map(\.1) == [.biometricsOrWatch], "exactly one prompt")
        try check(rig.written(since: before) == [ControlKeychainQuery.anchorRecordService, ControlKeychainQuery.anchorPinService],
                  "the record, then the pin: \(rig.written(since: before))")
        let record = try unwrap(rig.record)
        try check(record.state == .provisional && record.generation == 1 && record.adoption == 1 && record.digest == digest(good), "provisional g1 n1")
        try check(rig.pin == CommunityControlAnchorPin(adoption: 1, confirmedAt: now + 4, digest: digest(good)), "Control's pin")
        try check(rig.forgets == 1 && rig.book.proposal?.state == .confirmed, "the cache forgets once; confirmed")
        try check(rig.model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).count == 1
                  && rig.model.stored(inGroup: own, service: ControlKeychainQuery.anchorPinService).count == 1, "record shared, pin own")
        // A confirmed adoption is anchored for the resolver.
        let resolved = CommunityControlTrustCache.resolveRuntime(keychain: rig.keychain, entitled: { true })
        try check(CommunityAnchorGateChecks.summary(resolved.resolution).hasPrefix("anchored:"), "anchored")
        try check(rig.propose(ids[1], at: now + 5)
                  == "ok:already-confirmed", "a repeat says already confirmed")
        // Reset: one prompt that allows the password, nothing deleted when it is cancelled.
        var steps: [String] = []
        let recorder = CommunityAnchorResetSteps(disable: { steps.append("disable") }, deleteBinding: { steps.append("binding") },
                                                 deleteCandidateKey: { steps.append("key") })
        prompts = []
        try check(rig.reset(at: now + 6, prompts: &prompts, answer: false, steps: recorder) == .cancelled && steps.isEmpty && rig.pin != nil
                  && rig.record?.state == .provisional, "a cancelled reset changes nothing")
        try check(prompts.map(\.1) == [.deviceOwner] && prompts[0].0 == "이 Mac의 내 커뮤니티(fixture.workers.dev) 연결을 해제합니다", "one leave prompt")
        // Sealed and unmarked builds offer neither flow and read nothing.
        for mode in [CommunityControlTrustMode.sealed, .none, .malformed] {
            let other = Rig(mode)
            var none: [(String, CommunityAnchorAuthenticationPolicy)] = []
            try check(other.confirm(ids[0], at: now, prompts: &none) == .refused(.unsupported)
                      && other.reset(at: now, prompts: &none, steps: recorder) == .refused(.unsupported) && none.isEmpty, "\(mode): no prompt")
            try check(!other.book.resetOffered() && other.model.calls.isEmpty && other.entitledAsks == 0, "\(mode): no read")
        }
    }

    static func testChangeDuringPromptAborts() throws {
        guard case let .write(_, provisional) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)),
              case let .write(_, cleared) = CommunityControlTrustAnchor.transition(provisional, .reset(now: now + 1)) else { throw CheckFailure(description: "records") }
        var prompts: [(String, CommunityAnchorAuthenticationPolicy)] = []
        // From absent: another writer adopted the same anchor during the prompt (its generation moved 0 → 1).
        let raced = Rig()
        _ = raced.propose(ids[0], at: now)
        try check(raced.confirm(ids[0], at: now, prompts: &prompts, during: { _ = try? raced.keychain.commit(.write(expectedGeneration: nil, record: provisional)) })
                  == .refused(.changed), "generation moved")
        try check(raced.pin == nil && raced.forgets == 0, "no pin")
        // From cleared: re-adopted under another anchor during the prompt.
        let readopted = Rig()
        _ = try readopted.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        _ = try readopted.keychain.commit(.write(expectedGeneration: 1, record: cleared))
        _ = readopted.propose(ids[0], at: now + 2)
        guard case let .write(_, theirs) = CommunityControlTrustAnchor.transition(cleared, .confirm(anchor: other, now: now + 3)) else { throw CheckFailure(description: "theirs") }
        try check(readopted.confirm(ids[0], at: now + 2, prompts: &prompts, during: { _ = try? readopted.keychain.commit(.write(expectedGeneration: 2, record: theirs)) })
                  == .refused(.changed), "digest moved")
        try check(readopted.pin == nil && readopted.record?.digest == digest(other), "no pin, their record untouched")
        // The record became unreadable during the prompt.
        let locked = Rig()
        _ = locked.propose(ids[0], at: now)
        try check(locked.confirm(ids[0], at: now, prompts: &prompts, during: { locked.entitled = true; locked.model.entitled = [own] }) == .refused(.unavailable), "unreadable")
        try check(locked.pin == nil, "no pin")
        // A record adopted elsewhere before the proposal: the person's confirmation is a re-pin only (no shared write).
        let repin = Rig()
        _ = try repin.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        _ = repin.propose(ids[0], at: now)
        let before = repin.model.calls.count
        try check(repin.confirm(ids[0], at: now, prompts: &prompts) == .confirmed && repin.written(since: before) == [ControlKeychainQuery.anchorPinService]
                  && repin.record == provisional, "re-pin only")
        // The cleared record is adopted again: generation +1, adoption +1, a fresh pin.
        let again = Rig()
        _ = try again.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        _ = try again.keychain.commit(.write(expectedGeneration: 1, record: cleared))
        _ = again.propose(ids[0], at: now + 5)
        try check(again.confirm(ids[0], at: now + 5, prompts: &prompts) == .confirmed, "re-adopted")
        let record = try unwrap(again.record)
        try check(record.generation == 3 && record.adoption == 2 && record.previous == provisional.digest && again.pin?.adoption == 2, "g3 n2")
    }

    static func testResetOrder() throws {
        let rig = Rig()
        _ = rig.propose(ids[0], at: now)
        var prompts: [(String, CommunityAnchorAuthenticationPolicy)] = []
        try check(rig.confirm(ids[0], at: now, prompts: &prompts) == .confirmed, "confirmed")
        try check(rig.book.resetOffered(), "offered while provisional")
        var steps: [String] = []
        // Each step records what the keychain held when it ran: the tombstone must already be there, the pin gone before the binding.
        let recorder = CommunityAnchorResetSteps(disable: { steps.append("disable:\(rig.record?.state.rawValue ?? "-"):pin=\(rig.pin == nil ? "gone" : "kept")") },
            deleteBinding: { steps.append("binding:pin=\(rig.pin == nil ? "gone" : "kept")") }, deleteCandidateKey: { steps.append("key") })
        // A compare-and-swap that finds another generation deletes nothing.
        let failed = rig.reset(at: now + 10, prompts: &prompts, steps: recorder, during: {
            guard case .record(let current) = rig.keychain.readRecord() else { return }
            _ = try? rig.keychain.commit(CommunityControlTrustAnchor.transition(current, .activate(digest: current.digest!, adoption: 1, now: now + 10)))
        })
        try check(failed == .refused(.changed) && steps.isEmpty && rig.pin != nil && rig.record?.state == .active, "a moved record: nothing deleted")
        // A tombstone that cannot be written deletes nothing.
        let unwritable = Rig()
        _ = unwritable.propose(ids[0], at: now); _ = unwritable.confirm(ids[0], at: now, prompts: &prompts)
        let writeFailure = unwritable.reset(at: now + 10, prompts: &prompts, steps: recorder, during: { unwritable.model.entitled = [own] })
        try check(writeFailure == .refused(.unavailable) && steps.isEmpty && unwritable.pin != nil, "an unwritable record: nothing deleted")
        // The tombstone first, then disable, pin, binding and key, then the pending proposal goes.
        _ = rig.propose(ids[1], other, at: now + 11)
        try check(rig.book.pending(now: now + 11) == nil, "a different anchor is refused while connected")
        let forgets = rig.forgets
        try check(rig.reset(at: now + 20, prompts: &prompts, steps: recorder) == .reset, "reset")
        try check(steps == ["disable:cleared:pin=kept", "binding:pin=gone", "key"], "order: \(steps)")
        let cleared = try unwrap(rig.record)
        try check(cleared.state == .cleared && cleared.previous == digest(good) && cleared.adoption == 1 && cleared.anchor == nil, "tombstone")
        try check(rig.pin == nil && rig.forgets == forgets + 1 && !rig.book.resetOffered(), "pin gone, cache forgot, nothing to leave")
        try check(!rig.model.calls.contains { $0.0 == "delete" && $0.1[kSecAttrService as String] as? String == ControlKeychainQuery.anchorRecordService },
                  "the record itself is never deleted")
        // A pending proposal is dropped by the reset (the same anchor adopted elsewhere, not yet pinned here).
        let pendingRig = Rig()
        guard case let .write(_, provisional) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)) else { throw CheckFailure(description: "record") }
        _ = try pendingRig.keychain.commit(.write(expectedGeneration: nil, record: provisional))
        try check(pendingRig.propose(ids[0], at: now) == "ok:pending" && pendingRig.book.resetOffered(), "pending while provisional")
        let quiet = CommunityAnchorResetSteps(disable: {}, deleteBinding: {}, deleteCandidateKey: {})
        try check(pendingRig.reset(at: now + 1, prompts: &prompts, steps: quiet) == .reset, "reset")
        try check(pendingRig.book.proposal == nil && pendingRig.book.pending(now: now + 2) == nil, "the pending proposal is gone")
        // An ended proposal keeps its outcome for status.
        try check(rig.book.proposal?.state == .confirmed, "an ended proposal keeps its outcome")
        // Nothing to leave: no prompt.
        let empty = Rig()
        prompts = []
        try check(empty.reset(at: now, prompts: &prompts, steps: recorder) == .refused(.notConnected) && prompts.isEmpty, "absent: no prompt")
    }

    static func testStatusReadsNothingUnlessRuntime() throws {
        let keys: Set<String> = ["anchorProtocolVersion", "mode", "state", "anchor", "digest", "fingerprint", "generation", "adoption", "pinned", "proposal", "proposalsLeft"]
        for mode in [CommunityControlTrustMode.sealed, .none, .malformed] {
            let rig = Rig(mode)
            let body = rig.book.status(now: now)
            try check(Set(body.keys) == keys && body["mode"] as? String == mode.rawValue && body["state"] as? String == "not-read"
                      && body["anchor"] is NSNull && body["digest"] is NSNull && body["fingerprint"] is NSNull && body["proposal"] is NSNull
                      && body["generation"] as? Int == 0 && body["adoption"] as? Int == 0 && body["pinned"] as? Bool == false
                      && body["proposalsLeft"] as? Int == 0 && body["anchorProtocolVersion"] as? Int == 1, "\(mode) status")
            try check(rig.model.calls.isEmpty && rig.entitledAsks == 0, "\(mode): zero reads")
            // The wire bytes are a closed, sorted object.
            let wire = String(decoding: ControlResponse.success(body), as: UTF8.self)
            try check(wire == #"{"adoption":0,"anchor":null,"anchorProtocolVersion":1,"digest":null,"fingerprint":null,"generation":0,"halted":false,"mode":""# + mode.rawValue
                      + #"","pinned":false,"proposal":null,"proposalsLeft":0,"state":"not-read","success":true}"#, "\(mode) bytes: \(wire)")
        }
        let rig = Rig()
        var body = rig.book.status(now: now)
        try check(Set(body.keys) == keys && body["state"] as? String == "absent" && body["proposalsLeft"] as? Int == 3, "runtime, absent")
        _ = rig.propose(ids[0], at: now)
        var prompts: [(String, CommunityAnchorAuthenticationPolicy)] = []
        _ = rig.confirm(ids[0], at: now, prompts: &prompts)
        body = rig.book.status(now: now + 2)
        try check(body["state"] as? String == "provisional" && body["pinned"] as? Bool == true && body["generation"] as? Int64 == 1
                  && body["adoption"] as? Int64 == 1 && body["digest"] as? String == digest(good) && body["proposalsLeft"] as? Int == 2
                  && (body["anchor"] as? [String: String]) == (CommunityControlTrustAnchor.parseAnchor(good)?.fields), "runtime, provisional and pinned")
        let proposal = body["proposal"] as? [String: Any]
        try check(proposal.map { Set($0.keys) } == ["proposalId", "state", "digest", "fingerprint", "expiresAt"] && proposal?["state"] as? String == "confirmed"
                  && proposal?["digest"] as? String == body["digest"] as? String, "proposal, with its own digest")
        // Exactly the bytes of tests/fixtures/community-anchor-status.json, which tests/community-trust-anchor.test.ts runs
        // through the sidecar's strict parser (src/communityTrustAnchorStatus.ts).
        let wire = String(decoding: ControlResponse.success(body), as: UTF8.self)
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("tests/fixtures/community-anchor-status.json")
        let expected = String(decoding: try Data(contentsOf: fixture), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        try check(wire == expected, "provisional status bytes: \(wire)")
        rig.entitled = false
        try check(rig.book.status(now: now)["state"] as? String == "unavailable", "not entitled: unavailable")
    }
}
