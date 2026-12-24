import Foundation

/// A page the owner expressly saved. The library does not read WebKit history or credentials.
public struct AZBrowserBookmark: Codable, Equatable, Identifiable, Sendable {
    public static let maximum = 100
    public let url: URL
    public let title: String
    public var id: String { url.absoluteString }

    public init?(url: URL, title: String?) {
        guard AZBrowserNavigation.permits(url), var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              url.absoluteString.utf8.count <= 2048 else { return nil }
        let privateParameters: Set<String> = ["access_token", "refresh_token", "id_token", "token", "session", "password", "code", "signature", "api_key"]
        guard !(parts.queryItems ?? []).contains(where: { privateParameters.contains($0.name.lowercased()) }) else { return nil }
        parts.fragment = nil
        guard let savedURL = parts.url else { return nil }
        self.url = savedURL
        let firstLine = title?.components(separatedBy: .newlines).first?.trimmingCharacters(in: .whitespaces) ?? ""
        self.title = firstLine.isEmpty ? (savedURL.host ?? savedURL.absoluteString) : String(firstLine.prefix(120))
    }

    public static func read(_ data: Data?) -> [Self] {
        guard let data, data.count <= 384 * 1024, let rows = try? JSONDecoder().decode([Self].self, from: data) else { return [] }
        var seen = Set<String>()
        return rows.prefix(maximum).compactMap { row in
            guard let checked = Self(url: row.url, title: row.title), seen.insert(checked.id).inserted else { return nil }
            return checked
        }
    }
}
