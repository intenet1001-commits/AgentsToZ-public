#if os(macOS)
import Foundation

/// Phase 1 C4: the Viewer's pin by proxy. The Viewer never prompts for the anchor itself; at launch it asks Screen, over the
/// existing signed Screen↔Viewer socket, which anchor adoption Screen confirmed with its own prompt, and pins only when that
/// is exactly the record's (digest, adoption). Pure: Screen's answer from its own resolution, and the Viewer's reading of it.
public struct ScreenCommunityAnchorPinAnswer: Equatable, Sendable {
    public let digest: String
    public let adoption: Int64
    public init?(digest: String, adoption: Int64) {
        guard ScreenCommunityTrustAnchor.isDigest(digest), adoption >= 1 else { return nil }
        self.digest = digest; self.adoption = adoption
    }

    /// Screen's side. nil when `data` is not an `anchor-pin` request (the broker answers it); otherwise the reply: Screen's
    /// own pinned adoption when its resolution is anchored, and a refusal in every other case. `resolution` is called only
    /// for an exact `anchor-pin` request, and only a runtime Screen passes one (a sealed or unmarked Screen has none).
    public static func reply(to data: Data, resolution: (() -> ScreenCommunityTrustResolution)?) -> Data? {
        guard let command = try? JSONDecoder().decode(ScreenCommunityCommand.self, from: data), command.operation == .anchorPin else { return nil }
        let reply: ScreenCommunityBrokerReply
        if command.arguments.isEmpty, command.certificate == nil, let resolution,
           case let .anchored(_, digest, adoption) = resolution(), let answer = Self(digest: digest, adoption: adoption) {
            reply = ScreenCommunityBrokerReply(values: [.string(answer.digest), .number(answer.adoption)])
        } else {
            reply = ScreenCommunityBrokerReply(error: notPinned)
        }
        return (try? JSONEncoder().encode(reply)) ?? Data("{}".utf8)
    }
    public static let notPinned = "ANCHOR_NOT_PINNED"

    /// The Viewer's side: exactly two values, a digest and an adoption, or nothing.
    public static func parse(_ reply: ScreenCommunityBrokerReply) -> Self? {
        guard reply.error == nil, reply.envelopes.isEmpty, reply.values.count == 2, let digest = reply.values[0].string,
              let adoption = reply.values[1].number else { return nil }
        return Self(digest: digest, adoption: adoption)
    }

    /// Whether the Viewer may pin `record`: Screen's answer names exactly its digest and adoption, and it is not cleared.
    public static func matches(_ answer: Self?, _ record: ScreenCommunityAnchorRecord) -> Bool {
        guard let answer, record.state != .cleared, let digest = record.digest else { return false }
        return answer.digest == digest && answer.adoption == record.adoption
    }
}
#endif
