import Foundation

/// The phone's two explicit actions. An address failure never becomes a search query.
public enum AZBrowserNavigation {
    public static func permits(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https" && !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
    }

    public static func address(_ input: String) -> URL? {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let url = URL(string: URLComponents(string: value)?.scheme == nil ? "https://" + value : value),
              permits(url) else { return nil }
        return url
    }

    public static func googleSearch(_ input: String) -> URL? {
        let query = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty, query.utf8.count <= 4096,
              !query.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              !looksLikeAddress(query),
              query.removingPercentEncoding.map({ !looksLikeAddress($0) }) ?? true else { return nil }

        var components = URLComponents()
        components.scheme = "https"
        components.host = "www.google.com"
        components.path = "/search"
        components.queryItems = [URLQueryItem(name: "q", value: query)]
        // Google reads query values as form data, where a literal plus must be escaped.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = components.url, url.absoluteString.utf8.count <= 4096 else { return nil }
        return url
    }

    private static func looksLikeAddress(_ input: String) -> Bool {
        if input.contains("//") || input.contains("\\") { return true }
        let wrappers = CharacterSet(charactersIn: "\"'‘’“”()<>{},;!?")
        return input.split(whereSeparator: \.isWhitespace).contains { word in
            let term = String(word).trimmingCharacters(in: wrappers)
            let value = term.hasPrefix("-") ? String(term.dropFirst()) : term
            let lower = value.lowercased()
            // Only the hostname or extension form is an operator. An address as its operand is still refused.
            if lower.hasPrefix("site:") {
                return lower.range(of: #"^site:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$"#,
                                   options: .regularExpression) == nil
            }
            if lower.hasPrefix("filetype:") {
                return lower.range(of: #"^filetype:[a-z][a-z0-9]{0,11}$"#, options: .regularExpression) == nil
            }
            if value.hasPrefix("/") || lower.hasPrefix("www.") { return true }
            if let at = value.firstIndex(of: "@"), at != value.startIndex || value.dropFirst().contains(".") { return true }
            if value.contains(":"), value.range(of: #"^[a-z][a-z0-9+.-]*:"#, options: [.regularExpression, .caseInsensitive]) != nil { return true }

            let authority = String(value.prefix { !"/?#".contains($0) })
            if authority.hasPrefix("[") && authority.contains(":") { return true }
            if authority.lowercased() == "localhost" { return true }
            guard authority.contains("."), let host = URLComponents(string: "https://" + authority)?.host else { return false }
            let labels = host.split(separator: ".")
            return labels.count > 1 && (labels.contains { $0.contains(where: \.isLetter) } ||
                labels.count == 4 && labels.allSatisfy { $0.allSatisfy(\.isNumber) })
        }
    }
}
