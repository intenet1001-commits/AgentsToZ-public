import Foundation
import CryptoKit

// The runtime community trust anchor (Phase 1) as Screen and the Viewer read it: the anchor value, its digest and
// fingerprint, the shared keychain record, the pins, the one change rule and the resolver. Pure (Foundation and CryptoKit
// only); the keychain stays in ScreenCommunityAnchorKeychain.swift. Its code is native/computer-use's
// CommunityControlTrustAnchor.swift with every `CommunityControl` read as `ScreenCommunity` (tests/community-trust-anchor.test.ts
// compares them), and all three cores answer tests/fixtures/community-anchor-golden.json. iOS shares only the public anchor, canonical parsing, digest and fingerprint. A sealed build returns before either closure of `resolve` is called.

#if os(macOS)
extension ScreenCommunityBundleConfiguration {
    /// A public build's Info.plist marker. Its value is exactly "runtime" and it never sits beside the seal.
    public static let runtimeTrustKey = "AgentsToZCommunityTrustV1"
}

/// Fixed at signing time by the bundle's Info.plist, which the code signature binds.
public enum ScreenCommunityTrustMode: String, Equatable, Sendable { case sealed, runtime, none, malformed }

#endif
/// Exactly the seal's three canonical strings.
public struct ScreenCommunityAnchor: Equatable, Sendable {
    public let origin: String, issuerPublicKey: String, profileId: String
    /// Only `parseAnchor` hands one out; this initializer exists for checks that build a record by hand.
    public init(origin: String, issuerPublicKey: String, profileId: String) { self.origin = origin; self.issuerPublicKey = issuerPublicKey; self.profileId = profileId }
    public var fields: [String: String] { ["origin": origin, "issuerPublicKey": issuerPublicKey, "profileId": profileId] }
}

#if os(macOS)
public enum ScreenCommunityAnchorState: String, Equatable, Sendable { case provisional, active, cleared }

/// The shared item's value. `source` is always "control" and `v` always 1.
public struct ScreenCommunityAnchorRecord: Equatable, Sendable {
    public let adoption: Int64
    public let anchor: ScreenCommunityAnchor?
    public let digest: String?
    public let generation: Int64
    public let previous: String?
    public let setAt: Int64
    public let state: ScreenCommunityAnchorState
    public init(adoption: Int64, anchor: ScreenCommunityAnchor?, digest: String?, generation: Int64, previous: String?, setAt: Int64,
                state: ScreenCommunityAnchorState) {
        self.adoption = adoption; self.anchor = anchor; self.digest = digest; self.generation = generation
        self.previous = previous; self.setAt = setAt; self.state = state
    }
}

/// One component's own confirmation of one adoption of one anchor, kept in that component's own access group.
public struct ScreenCommunityAnchorPin: Equatable, Sendable {
    public let adoption: Int64, confirmedAt: Int64, digest: String
    public init(adoption: Int64, confirmedAt: Int64, digest: String) { self.adoption = adoption; self.confirmedAt = confirmedAt; self.digest = digest }
}

public enum ScreenCommunityAnchorEvent {
    case confirm(anchor: [String: Any], now: Int64)
    case activate(digest: String, adoption: Int64, now: Int64)
    case reset(now: Int64)
}

/// `expectedGeneration` nil is SecItemAdd from no item; a number is a compare-and-swap on kSecAttrGeneric.
public enum ScreenCommunityAnchorDecision: Equatable, Sendable {
    case write(expectedGeneration: Int64?, record: ScreenCommunityAnchorRecord)
    case noWrite
    case refuse(String)
}

public enum ScreenCommunityAnchorRead: Equatable, Sendable { case absent, record(ScreenCommunityAnchorRecord), unavailable }
public enum ScreenCommunityAnchorPinRead: Equatable, Sendable { case absent, pin(ScreenCommunityAnchorPin), unavailable }
public enum ScreenCommunityAnchorUnconfirmed: String, Equatable, Sendable { case absent, provisional, active, cleared, unavailable }

public enum ScreenCommunityTrustResolution: Sendable {
    case sealed(ScreenCommunityBundleConfiguration?)
    case anchored(ScreenCommunityBundleConfiguration, digest: String, adoption: Int64)
    case unconfirmed(ScreenCommunityAnchorUnconfirmed)
    case none
    case malformed
    /// The effective configuration: only a valid seal or a pinned anchor has one.
    public var configuration: ScreenCommunityBundleConfiguration? {
        switch self { case .sealed(let config): config; case .anchored(let config, _, _): config; default: nil }
    }
}

#endif
public enum ScreenCommunityTrustAnchor {
    public static let digestDomain = "agentstoz.community-anchor/v1"
#if os(macOS)
    public static let recordMaxBytes = 1024
    public static let pinMaxBytes = 256
    static let maxCounter: Int64 = 9_007_199_254_740_991
#endif
    private static let crockford = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

#if os(macOS)
    public static func mode(info: [String: Any]) -> ScreenCommunityTrustMode {
        let seal = info[ScreenCommunityBundleConfiguration.infoKey] != nil
        let marker = info[ScreenCommunityBundleConfiguration.runtimeTrustKey]
        if seal && marker != nil { return .malformed }
        if seal { return .sealed }
        if let marker { return (marker as? String) == "runtime" ? .runtime : .malformed }
        return .none
    }

#endif
    /// Exactly the seal's rules: the value is wrapped under the seal key and given to the seal parser. The text kept is
    /// rebuilt from the parsed value ("https://" + host, re-encoded x963 key, lowercase UUID) and must equal the input.
    public static func parseAnchor(_ value: Any?) -> ScreenCommunityAnchor? {
        guard let fields = value as? [String: Any],
              let config = ScreenCommunityBundleConfiguration.parse(info: [ScreenCommunityBundleConfiguration.infoKey: fields]),
              let host = config.origin.host, let origin = fields["origin"] as? String, let key = fields["issuerPublicKey"] as? String,
              let profile = fields["profileId"] as? String else { return nil }
        let encoded = config.issuer.x963Representation.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        guard origin == "https://" + host, key == encoded, profile == config.profileID else { return nil }
        return ScreenCommunityAnchor(origin: origin, issuerPublicKey: key, profileId: profile)
    }

    /// Each field as a 4-byte big-endian UTF-8 byte length and its bytes, so no two field lists share a preimage.
    public static func lpPreimage(_ fields: [String]) -> Data {
        var out = Data()
        for field in fields {
            let bytes = Array(field.utf8)
            let length = UInt32(bytes.count)
            out.append(contentsOf: [UInt8(length >> 24), UInt8((length >> 16) & 0xff), UInt8((length >> 8) & 0xff), UInt8(length & 0xff)])
            out.append(contentsOf: bytes)
        }
        return out
    }
    public static func lpDigest(_ fields: [String]) -> String { hex(Data(SHA256.hash(data: lpPreimage(fields)))) }
    public static func digestBytes(_ anchor: ScreenCommunityAnchor) -> Data {
        Data(SHA256.hash(data: lpPreimage([digestDomain, anchor.origin, anchor.issuerPublicKey, anchor.profileId])))
    }
    public static func digest(_ anchor: ScreenCommunityAnchor) -> String { hex(digestBytes(anchor)) }
    /// The first 80 digest bits in Crockford base32, most significant bit first: XXXX-XXXX-XXXX-XXXX.
    public static func fingerprint(digest: String) -> String? {
        guard isDigest(digest) else { return nil }
        let bytes = Array(digest.utf8).prefix(20)
        var value: UInt32 = 0, bits = 0, symbols: [Character] = []
        var index = bytes.startIndex
        while index < bytes.endIndex {
            guard let byte = UInt8(String(decoding: bytes[index..<index + 2], as: UTF8.self), radix: 16) else { return nil }
            value = (value << 8) | UInt32(byte); bits += 8
            while bits >= 5 { bits -= 5; symbols.append(crockford[Int((value >> UInt32(bits)) & 31)]) }
            value &= (1 << UInt32(bits)) - 1
            index += 2
        }
        return stride(from: 0, to: symbols.count, by: 4).map { String(symbols[$0..<$0 + 4]) }.joined(separator: "-")
    }

    /// Only the canonical bytes of a valid record. `generation` is the item's kSecAttrGeneric text when it was read.
#if os(macOS)
    public static func parseRecord(_ data: Data, generation: String? = nil) -> ScreenCommunityAnchorRecord? {
        guard data.count <= recordMaxBytes, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["adoption", "anchor", "digest", "generation", "previous", "setAt", "source", "state", "v"],
              counter(object["v"], min: 1) == 1, object["source"] as? String == "control",
              let state = (object["state"] as? String).flatMap(ScreenCommunityAnchorState.init(rawValue:)),
              let generationValue = counter(object["generation"], min: 1), let adoption = counter(object["adoption"], min: 1),
              let setAt = counter(object["setAt"], min: 0),
              let previous = nullable(object["previous"], { ($0 as? String).flatMap { isDigest($0) ? $0 : nil } }),
              let anchor = nullable(object["anchor"], { parseAnchor($0) }),
              let digest = nullable(object["digest"], { ($0 as? String).flatMap { isDigest($0) ? $0 : nil } }) else { return nil }
        let record = ScreenCommunityAnchorRecord(adoption: adoption, anchor: anchor.value, digest: digest.value, generation: generationValue,
                                                  previous: previous.value, setAt: setAt, state: state)
        guard valid(record), serialize(record) == data else { return nil }
        if let generation, generation != String(generationValue) { return nil }
        return record
    }
    /// Canonical JSON: sorted keys, no whitespace, no slash escaping. Nil for a record that breaks a rule.
    public static func serialize(_ record: ScreenCommunityAnchorRecord) -> Data? {
        guard valid(record) else { return nil }
        let anchor = record.anchor.map { "{\"issuerPublicKey\":\(json($0.issuerPublicKey)),\"origin\":\(json($0.origin)),\"profileId\":\(json($0.profileId))}" } ?? "null"
        let text = "{\"adoption\":\(record.adoption),\"anchor\":\(anchor),\"digest\":\(record.digest.map(json) ?? "null"),"
            + "\"generation\":\(record.generation),\"previous\":\(record.previous.map(json) ?? "null"),\"setAt\":\(record.setAt),"
            + "\"source\":\"control\",\"state\":\(json(record.state.rawValue)),\"v\":1}"
        let data = Data(text.utf8)
        return data.count <= recordMaxBytes ? data : nil
    }
    static func valid(_ r: ScreenCommunityAnchorRecord) -> Bool {
        guard (1...maxCounter).contains(r.generation), (1...maxCounter).contains(r.adoption), (0...maxCounter).contains(r.setAt),
              r.previous.map(isDigest) ?? true, r.digest.map(isDigest) ?? true else { return false }
        switch r.state {
        case .provisional, .active:
            guard let anchor = r.anchor, parseAnchor(anchor.fields) == anchor else { return false }
            return r.digest == digest(anchor)
        case .cleared: return r.anchor == nil && r.digest == nil && r.previous != nil
        }
    }

    public static func parsePin(_ data: Data) -> ScreenCommunityAnchorPin? {
        guard data.count <= pinMaxBytes, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["adoption", "confirmedAt", "digest", "v"], counter(object["v"], min: 1) == 1,
              let adoption = counter(object["adoption"], min: 1), let confirmedAt = counter(object["confirmedAt"], min: 0),
              let digest = object["digest"] as? String, isDigest(digest) else { return nil }
        let pin = ScreenCommunityAnchorPin(adoption: adoption, confirmedAt: confirmedAt, digest: digest)
        return serialize(pin) == data ? pin : nil
    }
    public static func serialize(_ pin: ScreenCommunityAnchorPin) -> Data? {
        guard (1...maxCounter).contains(pin.adoption), (0...maxCounter).contains(pin.confirmedAt), isDigest(pin.digest) else { return nil }
        let data = Data("{\"adoption\":\(pin.adoption),\"confirmedAt\":\(pin.confirmedAt),\"digest\":\(json(pin.digest)),\"v\":1}".utf8)
        return data.count <= pinMaxBytes ? data : nil
    }
    /// Pinned to exactly this adoption of this anchor; a re-adoption needs fresh pins.
    public static func pinned(record: ScreenCommunityAnchorRecord?, pin: ScreenCommunityAnchorPin?) -> Bool {
        guard let record, let pin, record.state != .cleared else { return false }
        return pin.digest == record.digest && pin.adoption == record.adoption
    }

    /// The one change rule. No warn-then-switch, no replacement, no expiry: a different anchor waits for this Mac's own reset.
    public static func transition(_ record: ScreenCommunityAnchorRecord?, _ event: ScreenCommunityAnchorEvent) -> ScreenCommunityAnchorDecision {
        func write(_ expected: Int64?, _ next: ScreenCommunityAnchorRecord) -> ScreenCommunityAnchorDecision {
            valid(next) ? .write(expectedGeneration: expected, record: next) : .refuse("community-anchor-unavailable")
        }
        if let record, !valid(record) { return .refuse("community-anchor-unavailable") }
        switch event {
        case let .confirm(fields, now):
            guard (0...maxCounter).contains(now) else { return .refuse("community-anchor-invalid") }
            guard let anchor = parseAnchor(fields) else { return .refuse("community-anchor-invalid") }
            let digest = digest(anchor)
            guard let record else {
                return write(nil, .init(adoption: 1, anchor: anchor, digest: digest, generation: 1, previous: nil, setAt: now, state: .provisional))
            }
            if record.state == .cleared {
                guard record.generation < maxCounter, record.adoption < maxCounter else { return .refuse("community-anchor-unavailable") }
                return write(record.generation, .init(adoption: record.adoption + 1, anchor: anchor, digest: digest, generation: record.generation + 1,
                                                      previous: record.previous, setAt: now, state: .provisional))
            }
            return record.digest == digest ? .noWrite : .refuse("community-anchor-mismatch")
        case let .activate(digest, adoption, now):
            guard (0...maxCounter).contains(now) else { return .refuse("community-anchor-invalid") }
            guard let record, record.state == .provisional, record.digest == digest, record.adoption == adoption else { return .noWrite }
            guard record.generation < maxCounter else { return .refuse("community-anchor-unavailable") }
            return write(record.generation, .init(adoption: record.adoption, anchor: record.anchor, digest: record.digest,
                                                  generation: record.generation + 1, previous: record.previous, setAt: now, state: .active))
        case let .reset(now):
            guard (0...maxCounter).contains(now) else { return .refuse("community-anchor-invalid") }
            guard let record, record.state != .cleared else { return .noWrite }
            guard record.generation < maxCounter else { return .refuse("community-anchor-unavailable") }
            return write(record.generation, .init(adoption: record.adoption, anchor: nil, digest: nil, generation: record.generation + 1,
                                                  previous: record.digest, setAt: now, state: .cleared))
        }
    }

    /// A runtime build's own `keychain-access-groups` must be exactly its own group, then the shared one. The default
    /// group for an add without one is the first, so any other order or extra group could put an item in the wrong place.
    public static func entitlementValid(groups: [String]?, own: String, shared: String) -> Bool { groups == [own, shared] }

    /// Sealed, none and malformed return before any closure is called: a seal means zero anchor, pin and SecTask reads.
    public static func resolve(info: [String: Any], entitled: () -> Bool, readRecord: () -> ScreenCommunityAnchorRead,
                               readPin: () -> ScreenCommunityAnchorPinRead) -> ScreenCommunityTrustResolution {
        switch mode(info: info) {
        case .sealed: return .sealed(ScreenCommunityBundleConfiguration.parse(info: info))
        case .none: return .none
        case .malformed: return .malformed
        case .runtime: break
        }
        guard entitled() else { return .unconfirmed(.unavailable) }
        let record: ScreenCommunityAnchorRecord
        switch readRecord() {
        case .absent: return .unconfirmed(.absent)
        case .unavailable: return .unconfirmed(.unavailable)
        case .record(let read): record = read
        }
        if record.state == .cleared { return .unconfirmed(.cleared) }
        let waiting: ScreenCommunityAnchorUnconfirmed = record.state == .active ? .active : .provisional
        guard valid(record), let anchor = record.anchor, let digest = record.digest,
              let config = ScreenCommunityBundleConfiguration.parse(info: [ScreenCommunityBundleConfiguration.infoKey: anchor.fields]) else {
            return .unconfirmed(.unavailable)
        }
        guard case .pin(let pin) = readPin(), pinned(record: record, pin: pin) else { return .unconfirmed(waiting) }
        return .anchored(config, digest: digest, adoption: record.adoption)
    }

#endif
    static func isDigest(_ value: String) -> Bool { value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
    static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
#if os(macOS)
    /// A JSON integer in min...2^53-1. Booleans never count; anything else that re-serializes differently fails the byte check.
    static func counter(_ value: Any?, min: Int64) -> Int64? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), !CFNumberIsFloatType(number as CFNumber) else { return nil }
        let integer = number.int64Value
        return (min...maxCounter).contains(integer) ? integer : nil
    }
    /// `.some(nil)` for JSON null, `.some(value)` when `parse` accepts it, nil otherwise.
    static func nullable<T>(_ value: Any?, _ parse: (Any) -> T?) -> Nullable<T>? {
        guard let value else { return nil }
        if value is NSNull { return Nullable(value: nil) }
        return parse(value).map { Nullable(value: $0) }
    }
    struct Nullable<T> { let value: T? }
    /// JSON.stringify's string form for any Swift string: quote, backslash and C0 controls escaped, nothing else.
    static func json(_ text: String) -> String {
        var out = "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{09}": out += "\\t"
            case "\u{0A}": out += "\\n"
            case "\u{0C}": out += "\\f"
            case "\u{0D}": out += "\\r"
            case _ where scalar.value < 0x20: out += String(format: "\\u%04x", scalar.value)
            default: out.unicodeScalars.append(scalar)
            }
        }
        return out + "\""
    }
#endif
}
