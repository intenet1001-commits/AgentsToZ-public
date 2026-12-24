import Foundation

// Compiled by tests/community-trust-anchor.test.ts with both bundle configuration parsers and both anchor cores
// (Control's CommunityControlTrustAnchor.swift, Screen's ScreenCommunityTrustAnchor.swift). Reads the golden file and
// prints, per section, what each implementation answers, so TypeScript can compare all three with the expectations.

struct Core {
    let preimage: ([String]) -> Data
    let lpDigest: ([String]) -> String
    let anchorDigest: (Any?) -> String?
    let fingerprint: (String) -> String?
    let recordCanonical: (Data, String?) -> String?
    let pinCanonical: (Data) -> String?
    let pinned: (Data?, Data?) -> Bool
    let transition: (Data?, [String: Any]) -> [String: Any]
    let mode: ([String: Any]) -> String
    let sealParses: ([String: Any]) -> Bool
    let entitlement: ([String]?, String, String) -> Bool
}

func text(_ data: Data?) -> Any { data.map { String(decoding: $0, as: UTF8.self) } ?? NSNull() }
func int64(_ value: Any?) -> Int64 { (value as? NSNumber)?.int64Value ?? -1 }

let control = Core(
    preimage: CommunityControlTrustAnchor.lpPreimage, lpDigest: CommunityControlTrustAnchor.lpDigest,
    anchorDigest: { CommunityControlTrustAnchor.parseAnchor($0).map(CommunityControlTrustAnchor.digest) },
    fingerprint: { CommunityControlTrustAnchor.fingerprint(digest: $0) },
    recordCanonical: { data, generation in
        CommunityControlTrustAnchor.parseRecord(data, generation: generation).flatMap(CommunityControlTrustAnchor.serialize).map { String(decoding: $0, as: UTF8.self) }
    },
    pinCanonical: { CommunityControlTrustAnchor.parsePin($0).flatMap(CommunityControlTrustAnchor.serialize).map { String(decoding: $0, as: UTF8.self) } },
    pinned: { record, pin in
        CommunityControlTrustAnchor.pinned(record: record.flatMap { CommunityControlTrustAnchor.parseRecord($0) }, pin: pin.flatMap(CommunityControlTrustAnchor.parsePin))
    },
    transition: { record, event in
        let parsed = record.flatMap { CommunityControlTrustAnchor.parseRecord($0) }
        if record != nil && parsed == nil { return ["result": "input-record-invalid"] }
        let decoded: CommunityControlAnchorEvent
        switch event["type"] as? String {
        case "confirm": decoded = .confirm(anchor: event["anchor"] as? [String: Any] ?? [:], now: int64(event["now"]))
        case "activate": decoded = .activate(digest: event["digest"] as? String ?? "", adoption: int64(event["adoption"]), now: int64(event["now"]))
        default: decoded = .reset(now: int64(event["now"]))
        }
        switch CommunityControlTrustAnchor.transition(parsed, decoded) {
        case let .write(expected, next):
            return ["result": "write", "expectedGeneration": expected.map { NSNumber(value: $0) } ?? NSNull(), "record": text(CommunityControlTrustAnchor.serialize(next))]
        case .noWrite: return ["result": "no-write"]
        case .refuse(let code): return ["result": "refuse", "code": code]
        }
    },
    mode: { CommunityControlTrustAnchor.mode(info: $0).rawValue },
    sealParses: { CommunityControlBundleConfiguration.parse(info: $0) != nil },
    entitlement: { CommunityControlTrustAnchor.entitlementValid(groups: $0, own: $1, shared: $2) })

let screen = Core(
    preimage: ScreenCommunityTrustAnchor.lpPreimage, lpDigest: ScreenCommunityTrustAnchor.lpDigest,
    anchorDigest: { ScreenCommunityTrustAnchor.parseAnchor($0).map(ScreenCommunityTrustAnchor.digest) },
    fingerprint: { ScreenCommunityTrustAnchor.fingerprint(digest: $0) },
    recordCanonical: { data, generation in
        ScreenCommunityTrustAnchor.parseRecord(data, generation: generation).flatMap(ScreenCommunityTrustAnchor.serialize).map { String(decoding: $0, as: UTF8.self) }
    },
    pinCanonical: { ScreenCommunityTrustAnchor.parsePin($0).flatMap(ScreenCommunityTrustAnchor.serialize).map { String(decoding: $0, as: UTF8.self) } },
    pinned: { record, pin in
        ScreenCommunityTrustAnchor.pinned(record: record.flatMap { ScreenCommunityTrustAnchor.parseRecord($0) }, pin: pin.flatMap(ScreenCommunityTrustAnchor.parsePin))
    },
    transition: { record, event in
        let parsed = record.flatMap { ScreenCommunityTrustAnchor.parseRecord($0) }
        if record != nil && parsed == nil { return ["result": "input-record-invalid"] }
        let decoded: ScreenCommunityAnchorEvent
        switch event["type"] as? String {
        case "confirm": decoded = .confirm(anchor: event["anchor"] as? [String: Any] ?? [:], now: int64(event["now"]))
        case "activate": decoded = .activate(digest: event["digest"] as? String ?? "", adoption: int64(event["adoption"]), now: int64(event["now"]))
        default: decoded = .reset(now: int64(event["now"]))
        }
        switch ScreenCommunityTrustAnchor.transition(parsed, decoded) {
        case let .write(expected, next):
            return ["result": "write", "expectedGeneration": expected.map { NSNumber(value: $0) } ?? NSNull(), "record": text(ScreenCommunityTrustAnchor.serialize(next))]
        case .noWrite: return ["result": "no-write"]
        case .refuse(let code): return ["result": "refuse", "code": code]
        }
    },
    mode: { ScreenCommunityTrustAnchor.mode(info: $0).rawValue },
    sealParses: { ScreenCommunityBundleConfiguration.parse(info: $0) != nil },
    entitlement: { ScreenCommunityTrustAnchor.entitlementValid(groups: $0, own: $1, shared: $2) })

@main struct CommunityAnchorProbe {
    static func main() throws {
        guard CommandLine.arguments.count == 2,
              let golden = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as? [String: Any],
              let layout = golden["layout"] as? [[String: Any]], let anchors = golden["anchors"] as? [[String: Any]],
              let invalid = golden["invalid"] as? [Any], let records = golden["records"] as? [String: Any],
              let validRecords = records["valid"] as? [[String: Any]], let invalidRecords = records["invalid"] as? [[String: Any]],
              let pins = golden["pins"] as? [String: Any], let validPins = pins["valid"] as? [String], let invalidPins = pins["invalid"] as? [[String: Any]],
              let pinned = golden["pinned"] as? [[String: Any]], let transitions = golden["transitions"] as? [[String: Any]],
              let fingerprints = golden["fingerprints"] as? [[String: Any]], let modes = golden["modes"] as? [[String: Any]],
              let entitlements = golden["entitlements"] as? [[String: Any]] else { print("usage: probe <golden.json>"); exit(2) }
        let data = { (value: Any?) -> Data? in (value as? String).map { Data($0.utf8) } }
        // A row whose bytes JSON text cannot carry exactly (a leading byte order mark) gives them as hex instead.
        let rowBytes = { (row: [String: Any]) -> Data in
            guard let hex = row["hex"] as? String else { return data(row["text"])! }
            return Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        }
        var out: [String: Any] = [:]
        for (name, core) in [("control", control), ("screen", screen)] {
            var result: [String: Any] = [:]
            result["layout"] = layout.map { row -> [String] in
                let fields = row["fields"] as! [String]
                let preimage: String = core.preimage(fields).map { String(format: "%02x", $0) }.joined()
                return [preimage, core.lpDigest(fields)]
            }
            result["anchors"] = anchors.map { row -> [Any] in
                let digest: String? = core.anchorDigest(row["anchor"])
                let fingerprint: Any = digest.flatMap(core.fingerprint) ?? NSNull()
                return [digest ?? NSNull(), fingerprint]
            }
            result["invalid"] = invalid.map { core.anchorDigest($0) != nil }
            result["recordsValid"] = validRecords.map { row -> Any in core.recordCanonical(data(row["text"])!, row["generation"] as? String) ?? NSNull() }
            result["recordsInvalid"] = invalidRecords.map { row -> Bool in core.recordCanonical(rowBytes(row), row["generation"] as? String) != nil }
            result["pinsValid"] = validPins.map { pin -> Any in core.pinCanonical(Data(pin.utf8)) ?? NSNull() }
            result["pinsInvalid"] = invalidPins.map { row -> Bool in core.pinCanonical(data(row["text"])!) != nil }
            result["pinned"] = pinned.map { row -> Bool in core.pinned(data(row["record"]), data(row["pin"])) }
            result["transitions"] = transitions.map { row -> [String: Any] in core.transition(data(row["record"]), row["event"] as! [String: Any]) }
            result["fingerprints"] = fingerprints.map { row -> Any in core.fingerprint(row["digest"] as! String) ?? NSNull() }
            result["modes"] = modes.map { row -> [Any] in let info = row["info"] as! [String: Any]; return [core.mode(info), core.sealParses(info)] }
            result["entitlements"] = entitlements.map { row -> Bool in core.entitlement(row["groups"] as? [String], row["own"] as! String, row["shared"] as! String) }
            out[name] = result
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self))
    }
}
