import Foundation
import Security
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// Data-protection keychain semantics in memory: a query without a group matches any entitled group, a query with a
/// group matches only that group, an add without a group goes to the first entitled group, and an item outside the
/// entitled groups is invisible. Never the person's keychain.
final class ControlKeychainModel: ControlKeychainItems, @unchecked Sendable {
    var entitled: [String]
    var items: [[String: Any]] = []
    private(set) var calls: [(String, [String: Any])] = []
    init(entitled: [String]) { self.entitled = entitled }
    private static let group = kSecAttrAccessGroup as String
    private static let identity = [kSecClass, kSecAttrService, kSecAttrAccount, kSecAttrApplicationTag].map { $0 as String }
    private static let stored = identity + [kSecAttrGeneric as String, kSecValueData as String, kSecAttrAccessible as String, kSecAttrLabel as String]
    private static func same(_ a: Any?, _ b: Any?) -> Bool {
        switch (a, b) {
        case (nil, nil): true
        case let (x as Data, y as Data): x == y
        case let (x as String, y as String): x == y
        default: false
        }
    }
    private func matches(_ item: [String: Any], _ query: [String: Any]) -> Bool {
        guard let itemGroup = item[Self.group] as? String, entitled.contains(itemGroup) else { return false }
        if let group = query[Self.group] as? String, group != itemGroup { return false }
        for key in Self.identity + [kSecAttrGeneric as String] where query[key] != nil { guard Self.same(item[key], query[key]) else { return false } }
        return true
    }
    private func refusesGroup(_ query: [String: Any]) -> Bool { (query[Self.group] as? String).map { !entitled.contains($0) } ?? false }
    func copyMatching(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?) {
        calls.append(("copy", query))
        if refusesGroup(query) { return (errSecMissingEntitlement, nil) }
        guard let item = items.first(where: { matches($0, query) }) else { return (errSecItemNotFound, nil) }
        let data = query[kSecReturnData as String] as? Bool == true, attributes = query[kSecReturnAttributes as String] as? Bool == true
        if attributes {
            var copy = item
            if !data { copy[kSecValueData as String] = nil }
            return (errSecSuccess, copy as CFDictionary)
        }
        if data, let bytes = item[kSecValueData as String] as? Data { return (errSecSuccess, bytes as CFData) }
        return (errSecSuccess, nil)
    }
    func add(_ attributes: [String: Any]) -> OSStatus {
        calls.append(("add", attributes))
        guard let group = (attributes[Self.group] as? String) ?? entitled.first, entitled.contains(group) else { return errSecMissingEntitlement }
        var item = attributes.filter { Self.stored.contains($0.key) }
        item[Self.group] = group
        if items.contains(where: { existing in existing[Self.group] as? String == group && Self.identity.allSatisfy { Self.same(existing[$0], item[$0]) } }) {
            return errSecDuplicateItem
        }
        items.append(item)
        return errSecSuccess
    }
    func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus {
        calls.append(("update", query))
        if refusesGroup(query) { return errSecMissingEntitlement }
        let found = items.indices.filter { matches(items[$0], query) }
        guard !found.isEmpty else { return errSecItemNotFound }
        for index in found { for (key, value) in changes { items[index][key] = value } }
        return errSecSuccess
    }
    func delete(_ query: [String: Any]) -> OSStatus {
        calls.append(("delete", query))
        if refusesGroup(query) { return errSecMissingEntitlement }
        let before = items.count
        items.removeAll { matches($0, query) }
        return items.count == before ? errSecItemNotFound : errSecSuccess
    }
    func stored(inGroup group: String, service: String) -> [[String: Any]] {
        items.filter { $0[Self.group] as? String == group && $0[kSecAttrService as String] as? String == service }
    }
}

enum CommunityTrustAnchorChecks {
    static let own = ControlKeychainQuery.ownGroup, shared = ControlKeychainQuery.sharedGroup
    static var good: [String: Any] { ["origin": "https://fixture.workers.dev",
        "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"] }
    static var other: [String: Any] { ["origin": "https://my-community.example-user.workers.dev",
        "issuerPublicKey": "BCf-X-9xBgy_jSZbL9FCEDQF8sfzdJvLKemuv02AC3Jt708CbsFo-NJfRNoWgAzA2Lu1uId_jAWdgM-50CBalF4",
        "profileId": "0f8fad5b-d9cb-469f-a165-70867728950e"] }
    static let now: Int64 = 1_793_000_000_000

    static func testEveryQueryNamesControlsGroup() throws {
        try check(own == "DA8QKAQ2C9.com.intenet.agentstozbycs.control" && shared == "DA8QKAQ2C9.com.intenet.agentstozbycs.community", "group names")
        func inDataProtection(_ query: [String: Any], group: String, _ name: String) throws {
            try check(query[kSecAttrAccessGroup as String] as? String == group, "\(name) names \(group)")
            try check(query[kSecUseDataProtectionKeychain as String] as? Bool == true, "\(name) uses the data-protection keychain")
        }
        let generic: [(String, [String: Any])] = [("binding", ControlKeychainQuery.binding), ("receive policy", ControlKeychainQuery.receivePolicy),
            ("receive ready", ControlKeychainQuery.receiveReady), ("anchor pin", ControlKeychainQuery.anchorPin),
            ("anchor proposals", ControlKeychainQuery.anchorProposals), ("standing pause", ControlKeychainQuery.standingPause),
            ("any generic item", ControlKeychainQuery.genericPassword(service: "fixture", account: "fixture"))]
        for (name, query) in generic {
            try inDataProtection(query, group: own, name)
            try check(query[kSecClass as String] as? String == kSecClassGenericPassword as String, "\(name) is a generic password")
        }
        try check(ControlKeychainQuery.binding[kSecAttrService as String] as? String == "com.intenet.agentstozbycs.control.community-binding.v1"
                  && ControlKeychainQuery.binding[kSecAttrAccount as String] as? String == "binding", "the binding item keeps its name")
        try check(ControlKeychainQuery.receivePolicy[kSecAttrService as String] as? String == "com.intenet.agentstozbycs.control.community-receive-policy.v1"
                  && ControlKeychainQuery.receiveReady[kSecAttrAccount as String] as? String == "ready", "the receive items keep their names")
        // Only the shared record names the shared group.
        try inDataProtection(ControlKeychainQuery.anchorRecord, group: shared, "anchor record")
        try check(ControlKeychainQuery.anchorRecord[kSecAttrService as String] as? String == "com.intenet.agentstozbycs.community-anchor.v1"
                  && ControlKeychainQuery.anchorRecord[kSecAttrAccount as String] as? String == "anchor", "anchor record name")
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage], nil) else {
            throw CheckFailure(description: "no access control")
        }
        for (name, tag) in [("approval key", ControlKeychainQuery.approvalKeyTag), ("standing key", ControlKeychainQuery.standingKeyTag),
                            ("community candidate", ControlKeychainQuery.communityCandidateTag)] {
            for (form, query) in [("query", ControlKeychainQuery.keyQuery(tag: tag)), ("delete", ControlKeychainQuery.deleteKeyQuery(tag: tag))] {
                try inDataProtection(query, group: own, "\(name) \(form)")
                try check(query[kSecClass as String] as? String == kSecClassKey as String && query[kSecAttrApplicationTag as String] as? Data == tag,
                          "\(name) \(form) names its key")
            }
            for label in [nil, "fixture label"] as [String?] {
                let attributes = ControlKeychainQuery.keyAttributes(tag: tag, label: label, access: access)
                try inDataProtection(attributes, group: own, "\(name) creation")
                let key = attributes[kSecPrivateKeyAttrs as String] as? [String: Any]
                try check(key?[kSecAttrApplicationTag as String] as? Data == tag && key?[kSecAttrIsPermanent as String] as? Bool == true
                          && key?[kSecAttrLabel as String] as? String == label, "\(name) creation keeps tag, permanence and label")
                try check(attributes[kSecAttrTokenID as String] as? String == kSecAttrTokenIDSecureEnclave as String, "\(name) stays in the Secure Enclave")
            }
        }
        try check(ControlKeychainQuery.approvalKeyTag == Data("com.intenet.agentstozbycs.control.approval-key.v1".utf8)
                  && ControlKeychainQuery.standingKeyTag == Data("com.intenet.agentstozbycs.control.standing-key.v1".utf8)
                  && ControlKeychainQuery.communityCandidateTag == Data("com.intenet.agentstozbycs.control.community-candidate.v1".utf8), "the key tags keep their names")
    }

    static func testShadowItemNeverReachesControl() throws {
        let binding = Data(#"{"profileID":"shadow"}"#.utf8)
        let model = ControlKeychainModel(entitled: [own, shared])
        model.items.append([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: ControlKeychainQuery.bindingService,
                            kSecAttrAccount as String: "binding", kSecAttrAccessGroup as String: shared, kSecValueData as String: binding])
        var query = ControlKeychainQuery.binding
        query[kSecReturnData as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
        try check(model.copyMatching(query).status == errSecItemNotFound, "a binding planted in the shared group is not Control's")
        // Control row: the same lookup without the group, as before the change, reaches the shadow item.
        var unnamed = query; unnamed[kSecAttrAccessGroup as String] = nil
        let shadow = model.copyMatching(unnamed)
        try check(shadow.status == errSecSuccess && shadow.value as? Data == binding, "without its group the lookup returns the shadow item")
        // An add without a group follows the entitlement order; a named add lands in Control's group either way.
        let reversed = ControlKeychainModel(entitled: [shared, own])
        var item = ControlKeychainQuery.binding; item[kSecValueData as String] = Data("{}".utf8)
        try check(reversed.add(item) == errSecSuccess && reversed.stored(inGroup: own, service: ControlKeychainQuery.bindingService).count == 1, "named add stays own")
        var unnamedItem = item; unnamedItem[kSecAttrAccessGroup as String] = nil
        let stray = ControlKeychainModel(entitled: [shared, own])
        try check(stray.add(unnamedItem) == errSecSuccess && stray.stored(inGroup: shared, service: ControlKeychainQuery.bindingService).count == 1,
                  "control row: an unnamed add goes to the first entitled group")
        // The anchor core's own items land where they belong whatever the entitlement order.
        let keychain = CommunityControlAnchorKeychain(items: reversed)
        guard case let .write(expected, record) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)), expected == nil else { throw CheckFailure(description: "confirm") }
        try check(try keychain.commit(.write(expectedGeneration: nil, record: record)), "first add commits")
        try keychain.writePin(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: record.digest!))
        try check(reversed.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).count == 1
                  && reversed.stored(inGroup: own, service: ControlKeychainQuery.anchorPinService).count == 1
                  && reversed.stored(inGroup: own, service: ControlKeychainQuery.anchorRecordService).isEmpty
                  && reversed.stored(inGroup: shared, service: ControlKeychainQuery.anchorPinService).isEmpty, "record shared, pin own")
        // A pin planted in the shared group is not Control's pin.
        let planted = ControlKeychainModel(entitled: [own, shared])
        planted.items.append([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: ControlKeychainQuery.anchorPinService,
                              kSecAttrAccount as String: "pin", kSecAttrAccessGroup as String: shared,
                              kSecValueData as String: CommunityControlTrustAnchor.serialize(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: record.digest!))!])
        try check(CommunityControlAnchorKeychain(items: planted).readPin() == .absent, "a shared-group pin is ignored")
    }

    static func testEntitlementOrder() throws {
        try check(CommunityControlTrustAnchor.entitlementValid(groups: [own, shared], own: own, shared: shared), "[own, shared] is accepted")
        for groups in [[shared, own], [own], [shared], [own, shared, "DA8QKAQ2C9.x"], [own, own], [], nil] as [[String]?] {
            try check(!CommunityControlTrustAnchor.entitlementValid(groups: groups, own: own, shared: shared), "\(String(describing: groups)) is refused")
        }
    }

    static func testCompareAndSwap() throws {
        let model = ControlKeychainModel(entitled: [own, shared])
        let keychain = CommunityControlAnchorKeychain(items: model)
        try check(keychain.readRecord() == .absent && keychain.readGeneration() == .absent && keychain.readPin() == .absent, "starts absent")
        // Two writers both read absent and both decide to add; one record results.
        let a = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now))
        let b = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: other, now: now + 1))
        try check(try keychain.commit(a), "the first add commits")
        try check(!(try keychain.commit(b)), "the racing add finds the item and writes nothing")
        guard case let .record(first) = keychain.readRecord() else { throw CheckFailure(description: "record readable") }
        try check(model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).count == 1 && first.generation == 1
                  && first.digest == CommunityControlTrustAnchor.parseAnchor(good).map(CommunityControlTrustAnchor.digest), "one record, the winner's")
        // Spec 4.5: readable after the first unlock, so a runtime Screen started while the Mac is locked still resolves it.
        let afterFirstUnlock = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
        try check(model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).first?[kSecAttrAccessible as String] as? String == afterFirstUnlock,
                  "the record is stored AfterFirstUnlockThisDeviceOnly")
        // The loser decides again from what is stored: its different anchor is refused, the same one would re-pin only.
        try check(CommunityControlTrustAnchor.transition(first, .confirm(anchor: other, now: now + 2)) == .refuse("community-anchor-mismatch"), "mismatch")
        try check(CommunityControlTrustAnchor.transition(first, .confirm(anchor: good, now: now + 2)) == .noWrite, "same anchor writes nothing")
        // A stale generation writes nothing.
        let activate = CommunityControlTrustAnchor.transition(first, .activate(digest: first.digest!, adoption: 1, now: now + 3))
        let staleReset = CommunityControlTrustAnchor.transition(first, .reset(now: now + 4))
        try check(try keychain.commit(activate), "activation commits on generation 1")
        let afterActivation = model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).first?[kSecValueData as String] as? Data
        try check(!(try keychain.commit(staleReset)), "a reset decided on generation 1 writes nothing")
        try check(model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).first?[kSecValueData as String] as? Data == afterActivation,
                  "the record is unchanged")
        guard case let .record(active) = keychain.readRecord(), active.state == .active, active.generation == 2 else { throw CheckFailure(description: "active g2") }
        try check(keychain.readGeneration() == .generation(2), "the generation attribute follows")
        // A replace that does not advance by exactly one, or bytes that disagree with the generation, is refused before any write.
        let writes = model.calls.filter { $0.0 != "copy" }.count
        let attempts: [() throws -> Void] = [{ _ = try keychain.replace(expectedGeneration: 2, data: CommunityControlTrustAnchor.serialize(active)!, generation: 2) },
                        { _ = try keychain.replace(expectedGeneration: 1, data: CommunityControlTrustAnchor.serialize(active)!, generation: 3) },
                        { _ = try keychain.add(data: Data("{}".utf8), generation: 1) }]
        for attempt in attempts {
            do { try attempt(); throw CheckFailure(description: "accepted an invalid write") } catch is CommunityControlAnchorKeychainError {}
        }
        try check(model.calls.filter { $0.0 != "copy" }.count == writes, "refused writes reach no keychain call")
        // An item whose generation attribute disagrees with its bytes reads as unavailable, never as a record.
        model.items[0][kSecAttrGeneric as String] = Data("7".utf8)
        try check(keychain.readRecord() == .unavailable, "generation attribute mismatch is unavailable")
        model.items[0][kSecAttrGeneric as String] = Data("02".utf8)
        try check(keychain.readRecord() == .unavailable && keychain.readGeneration() == .unavailable, "a non-canonical generation is unavailable")
        model.items[0][kSecAttrGeneric as String] = Data("2".utf8)
        // Pins: Control's own group, written and deleted; the record itself is never deleted.
        let pin = CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: active.digest!)
        try keychain.writePin(pin); try keychain.writePin(pin)
        try check(keychain.readPin() == .pin(pin) && model.stored(inGroup: own, service: ControlKeychainQuery.anchorPinService).count == 1, "one pin")
        try check(model.stored(inGroup: own, service: ControlKeychainQuery.anchorPinService).first?[kSecAttrAccessible as String] as? String == afterFirstUnlock,
                  "the pin is stored AfterFirstUnlockThisDeviceOnly")
        try keychain.deletePin(); try keychain.deletePin()
        try check(keychain.readPin() == .absent, "pin deleted")
        try check(!model.calls.contains { $0.0 == "delete" && $0.1[kSecAttrService as String] as? String == ControlKeychainQuery.anchorRecordService },
                  "no delete names the anchor record")
        try check(model.stored(inGroup: shared, service: ControlKeychainQuery.anchorRecordService).count == 1, "the record remains")
    }

    static func testResolverReadsNothingForASeal() throws {
        let seal = CommunityControlBundleConfiguration.infoKey, marker = CommunityControlBundleConfiguration.runtimeTrustKey
        var reads = (entitled: 0, record: 0, pin: 0)
        func resolve(_ info: [String: Any], entitled: Bool = true, record: CommunityControlAnchorRead = .absent,
                     pin: CommunityControlAnchorPinRead = .absent) -> CommunityControlTrustResolution {
            CommunityControlTrustAnchor.resolve(info: info, entitled: { reads.entitled += 1; return entitled },
                                                readRecord: { reads.record += 1; return record }, readPin: { reads.pin += 1; return pin })
        }
        func summary(_ r: CommunityControlTrustResolution) -> String {
            switch r {
            case .sealed(let c): "sealed:\(c?.profileID ?? "nil")"
            case let .anchored(c, digest, adoption): "anchored:\(c.origin.absoluteString):\(c.profileID):\(digest.prefix(8)):\(adoption)"
            case .unconfirmed(let state): "unconfirmed:\(state.rawValue)"
            case .none: "none"
            case .malformed: "malformed"
            }
        }
        for (info, expected) in [([seal: good], "sealed:51c574e8-2109-4065-92e0-66523c206fe8"), ([seal: "garbage"], "sealed:nil"),
                                 ([seal: good, marker: "runtime"], "malformed"), ([:], "none"), ([marker: "Runtime"], "malformed"),
                                 ([marker: true], "malformed")] as [([String: Any], String)] {
            reads = (0, 0, 0)
            let got = summary(resolve(info, record: .unavailable))
            try check(got == expected && reads == (0, 0, 0), "\(expected): got \(got) after \(reads)")
        }
        let runtime: [String: Any] = [marker: "runtime"]
        reads = (0, 0, 0)
        try check(summary(resolve(runtime, entitled: false)) == "unconfirmed:unavailable" && reads == (1, 0, 0), "a failed entitlement check reads no record")
        guard case let .write(_, provisional) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)),
              case let .write(_, active) = CommunityControlTrustAnchor.transition(provisional, .activate(digest: provisional.digest!, adoption: 1, now: now)),
              case let .write(_, cleared) = CommunityControlTrustAnchor.transition(active, .reset(now: now)),
              case let .write(_, readopted) = CommunityControlTrustAnchor.transition(cleared, .confirm(anchor: good, now: now)) else {
            throw CheckFailure(description: "records")
        }
        let digest = provisional.digest!, pin1 = CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: digest)
        for (record, pin, expected, pinReads) in [
            (CommunityControlAnchorRead.absent, CommunityControlAnchorPinRead.pin(pin1), "unconfirmed:absent", 0),
            (.unavailable, .pin(pin1), "unconfirmed:unavailable", 0), (.record(cleared), .pin(pin1), "unconfirmed:cleared", 0),
            (.record(provisional), .absent, "unconfirmed:provisional", 1), (.record(active), .unavailable, "unconfirmed:active", 1),
            (.record(readopted), .pin(pin1), "unconfirmed:provisional", 1),
            (.record(active), .pin(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: String(repeating: "0", count: 64))), "unconfirmed:active", 1),
            (.record(provisional), .pin(pin1), "anchored:https://fixture.workers.dev:51c574e8-2109-4065-92e0-66523c206fe8:\(digest.prefix(8)):1", 1),
            (.record(active), .pin(pin1), "anchored:https://fixture.workers.dev:51c574e8-2109-4065-92e0-66523c206fe8:\(digest.prefix(8)):1", 1),
            (.record(readopted), .pin(CommunityControlAnchorPin(adoption: 2, confirmedAt: now, digest: digest)),
             "anchored:https://fixture.workers.dev:51c574e8-2109-4065-92e0-66523c206fe8:\(digest.prefix(8)):2", 1),
        ] as [(CommunityControlAnchorRead, CommunityControlAnchorPinRead, String, Int)] {
            reads = (0, 0, 0)
            let got = summary(resolve(runtime, record: record, pin: pin))
            try check(got == expected && reads == (1, 1, pinReads), "\(expected): got \(got) after \(reads)")
        }
    }

    static func testGolden() throws {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("tests/fixtures/community-anchor-golden.json")
        guard let golden = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any] else { throw ApprovalError.invalidPayload }
        let T = CommunityControlTrustAnchor.self
        func rows(_ key: String) -> [[String: Any]] { golden[key] as? [[String: Any]] ?? [] }
        func bytes(_ row: [String: Any]) -> Data {
            guard let hex = row["hex"] as? String else { return Data((row["text"] as? String ?? "").utf8) }
            return Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        }
        func text(_ data: Data?) -> String? { data.map { String(decoding: $0, as: UTF8.self) } }
        try check(golden["domain"] as? String == T.digestDomain, "domain")
        for row in rows("layout") {
            let fields = row["fields"] as? [String] ?? []
            try check(T.lpPreimage(fields).map { String(format: "%02x", $0) }.joined() == row["preimage"] as? String && T.lpDigest(fields) == row["digest"] as? String, "layout \(fields)")
        }
        for row in rows("anchors") {
            let anchor = T.parseAnchor(row["anchor"])
            try check(anchor.map(T.digest) == row["digest"] as? String && anchor.map(T.digest).flatMap(T.fingerprint) == row["fingerprint"] as? String, "anchor digest")
        }
        for value in golden["invalid"] as? [Any] ?? [] { try check(T.parseAnchor(value) == nil, "invalid anchor \(value)") }
        let records = golden["records"] as? [String: Any] ?? [:], pins = golden["pins"] as? [String: Any] ?? [:]
        for row in records["valid"] as? [[String: Any]] ?? [] {
            try check(text(T.parseRecord(bytes(row), generation: row["generation"] as? String).flatMap(T.serialize)) == row["text"] as? String, "valid record")
        }
        for row in records["invalid"] as? [[String: Any]] ?? [] {
            try check(T.parseRecord(bytes(row), generation: row["generation"] as? String) == nil, "invalid record \(row["name"] ?? "")")
        }
        for pin in pins["valid"] as? [String] ?? [] { try check(text(T.parsePin(Data(pin.utf8)).flatMap(T.serialize)) == pin, "valid pin") }
        for row in pins["invalid"] as? [[String: Any]] ?? [] { try check(T.parsePin(bytes(row)) == nil, "invalid pin \(row["name"] ?? "")") }
        for row in rows("pinned") {
            let record = (row["record"] as? String).flatMap { T.parseRecord(Data($0.utf8)) }, pin = (row["pin"] as? String).flatMap { T.parsePin(Data($0.utf8)) }
            try check(T.pinned(record: record, pin: pin) == row["pinned"] as? Bool, "pinned row")
        }
        for row in rows("transitions") {
            let record = (row["record"] as? String).flatMap { T.parseRecord(Data($0.utf8)) }
            let event = row["event"] as? [String: Any] ?? [:], now = (event["now"] as? NSNumber)?.int64Value ?? -1
            let decoded: CommunityControlAnchorEvent = switch event["type"] as? String {
            case "confirm": .confirm(anchor: event["anchor"] as? [String: Any] ?? [:], now: now)
            case "activate": .activate(digest: event["digest"] as? String ?? "", adoption: (event["adoption"] as? NSNumber)?.int64Value ?? -1, now: now)
            default: .reset(now: now)
            }
            let expected = row["expected"] as? [String: Any] ?? [:]
            let matches: Bool = switch T.transition(record, decoded) {
            case let .write(generation, next):
                expected["result"] as? String == "write" && text(T.serialize(next)) == expected["record"] as? String
                    && generation == (expected["expectedGeneration"] as? NSNumber)?.int64Value
            case .noWrite: expected["result"] as? String == "no-write"
            case .refuse(let code): expected["result"] as? String == "refuse" && expected["code"] as? String == code
            }
            try check(matches, "transition \(row["name"] ?? "")")
        }
        for row in rows("fingerprints") {
            try check(T.fingerprint(digest: row["digest"] as? String ?? "") == row["fingerprint"] as? String, "fingerprint \(row["digest"] ?? "")")
        }
        for row in rows("modes") {
            let info = row["info"] as? [String: Any] ?? [:]
            try check(T.mode(info: info).rawValue == row["mode"] as? String
                      && (CommunityControlBundleConfiguration.parse(info: info) != nil) == row["sealParses"] as? Bool, "mode \(info)")
        }
        for row in rows("entitlements") {
            try check(T.entitlementValid(groups: row["groups"] as? [String], own: row["own"] as? String ?? "", shared: row["shared"] as? String ?? "")
                      == row["valid"] as? Bool, "entitlement \(String(describing: row["groups"]))")
        }
    }
}
