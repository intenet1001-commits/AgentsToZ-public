#if os(macOS)
import Foundation
import ScreenControlCore

/// 「한 번 허용하면 끌 때까지 켜 둠」 (Revision 5 of docs/design/community-desktop-trust-2026-11-03.md, 2026-11-07, the person:
/// 「Allow once at entry」). The person confirms once at this Mac as its owner; from then on Screen turns trusted community
/// receiving on by itself — after a restart, an update or a crash — whenever a freshly verified own grant allows it, until
/// their own 끄기 or 「끄고 끝내기」. What is stored is only that consent and when it was given: never a grant, a key or a
/// network. A document this build does not know, a damaged one or an unreadable item is off: consent is never guessed.
extension ScreenStore {
    static let trustedReceiveAccount = "trusted-receive"
    static let trustedReceiveFormat = 1
    private static let receiptBoundFormat = 2

    /// When the person allowed it; nil while not allowed. The second value says the item could not be read.
    func trustedReceiveConsent() -> (since: Date?, unreadable: Bool, policy: String?) {
        do {
            guard let document = try trustedReceiveDocument(), document.on else { return (nil, false, nil) }
            return (document.since, false, document.policy)
        } catch { return (nil, true, nil) }
    }

    /// Saves the consent, or its absence for nil.
    func saveTrustedReceiveConsent(_ since: Date?) throws {
        let consumed = (try? trustedReceiveDocument()?.consumed) ?? nil
        try write(Self.trustedReceiveAccount, try Self.encodeTrustedReceive(since, consumed: consumed))
    }

    func trustedReceiveConsumptions() throws -> [ScreenLocalConsent.Consumption] {
        try trustedReceiveDocument()?.consumed ?? []
    }

    /// Commit the consent and its replay marker in the same Keychain write.
    func saveTrustedReceiveConsent(_ since: Date, policy: String, consuming item: ScreenLocalConsent.Consumption) throws {
        let consumed = try trustedReceiveConsumptions()
        try write(Self.trustedReceiveAccount, try Self.encodeTrustedReceive(since, policy: policy, consumed: Array((consumed + [item]).suffix(64))))
    }

    private func trustedReceiveDocument() throws -> TrustedReceiveDocument? {
        guard let data = try read(Self.trustedReceiveAccount) else { return nil }
        let document = try JSONDecoder().decode(TrustedReceiveDocument.self, from: data)
        guard Self.validTrustedReceiveDocument(document) else { throw ScreenCommunityError.malformed }
        return document
    }

    static func decodeTrustedReceive(_ data: Data) -> Date? {
        guard let document = try? JSONDecoder().decode(TrustedReceiveDocument.self, from: data),
              validTrustedReceiveDocument(document), document.on else { return nil }
        return document.since
    }

    static func encodeTrustedReceive(_ since: Date?, policy: String? = nil, consumed: [ScreenLocalConsent.Consumption]? = nil) throws -> Data {
        let format = policy != nil || consumed != nil ? receiptBoundFormat : trustedReceiveFormat
        return try JSONEncoder().encode(TrustedReceiveDocument(format: format, on: since != nil, since: since, policy: policy, consumed: consumed))
    }

    private static func validTrustedReceiveDocument(_ document: TrustedReceiveDocument) -> Bool {
        switch document.format {
        case trustedReceiveFormat:
            return document.policy == nil && document.consumed == nil
        case receiptBoundFormat:
            guard document.on == (document.since != nil), let consumed = document.consumed, consumed.count <= 64,
                  Set(consumed.map(\.id)).count == consumed.count else { return false }
            return document.policy == nil || document.policy?.utf8.count == 64
        default:
            return false
        }
    }

    private struct TrustedReceiveDocument: Codable {
        let format: Int
        let on: Bool
        let since: Date?
        let policy: String?
        let consumed: [ScreenLocalConsent.Consumption]?
    }
}
#endif
