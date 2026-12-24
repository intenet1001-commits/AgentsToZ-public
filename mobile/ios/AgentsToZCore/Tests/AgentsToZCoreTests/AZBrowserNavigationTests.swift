import Foundation
#if !CORE_CHECKS
import AgentsToZCore
#endif

struct AZBrowserNavigationChecks {
    func runAll() throws {
        try testAddressKeepsHTTPSNavigationSeparate()
        try testSavedPagesRetainOnlyExplicitSafePageAddresses()
        try testSearchEncodesOneRawUTF8KeywordOnTheFixedProvider()
        try testSearchNeverSendsAddressInputEvenIfCopiedIntoTheSearchField()
        try testSearchAcceptsWordsAndRejectsBlankControlsAndOversizeQueries()
    }

    func testAddressKeepsHTTPSNavigationSeparate() throws {
        try checkEqual(AZBrowserNavigation.address(" example.org/path?key=x#part ")?.absoluteString,
                       "https://example.org/path?key=x#part")
        try checkEqual(AZBrowserNavigation.address("HTTPS://example.org")?.host, "example.org")
        for rejected in ["http://example.org", "file:///tmp/file", "javascript:alert(1)", "https://u:p@example.org", "react hooks", "https://"] {
            try checkEqual(AZBrowserNavigation.address(rejected), nil)
        }
    }

    func testSavedPagesRetainOnlyExplicitSafePageAddresses() throws {
        let page = AZBrowserBookmark(url: URL(string: "https://example.org/docs?q=swift#anchor")!, title: "  자료\nsecond line")!
        try checkEqual(page.title, "자료")
        try checkEqual(page.url.absoluteString, "https://example.org/docs?q=swift")
        for link in ["https://u:p@example.org", "https://example.org/?access_token=secret", "http://example.org", "file:///tmp/a"] {
            try checkEqual(AZBrowserBookmark(url: URL(string: link)!, title: nil), nil)
        }
        try checkEqual(AZBrowserBookmark.read(try JSONEncoder().encode([page, page])), [page])
    }

    func testSearchEncodesOneRawUTF8KeywordOnTheFixedProvider() throws {
        let raw = "한글 C++ & 계산=100% #👩‍💻"
        guard let url = AZBrowserNavigation.googleSearch("  \(raw)  "),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw CheckFailure.failed("Expected a Google query URL")
        }
        try checkEqual(components.scheme, "https")
        try checkEqual(components.host, "www.google.com")
        try checkEqual(components.path, "/search")
        try checkEqual(components.fragment, nil)
        try checkEqual(components.queryItems, [URLQueryItem(name: "q", value: raw)])
        try checkTrue(url.absoluteString.contains("C%2B%2B"))
        try checkTrue(url.absoluteString.contains("%26"))
        try checkTrue(url.absoluteString.contains("100%25"))
    }

    func testSearchNeverSendsAddressInputEvenIfCopiedIntoTheSearchField() throws {
        let addresses = ["https://user:secret@example.org", "user:secret@example.org", "user@internal",
                         "https%3A%2F%2Fuser%3Asecret%40example.org", "check https:// broken", "http:/foo", "http//localhost",
                         "JavaScript:alert(1)", "file:///Users/demo", "mailto:user@example.org", "data:text/html,foo",
                         "example.org/path", "www.", "example..org", "server.123", "//user:secret@host", "[::1]:8000", "localhost",
                         "127.0.0.1", "https://🧪", "C:\\private", "(user@internal)",
                         "site:https://example.org", "site:user:secret@example.org", "-site:example.org/path",
                         "site:example%2Eorg", "site:secret%40example.org", "site:example..org", "filetype:pdf/secret"]
        for address in addresses { try checkEqual(AZBrowserNavigation.googleSearch(address), nil) }
    }

    func testSearchAcceptsWordsAndRejectsBlankControlsAndOversizeQueries() throws {
        for query in ["네이버", "Swift 6.0.3 @MainActor", "A/B testing", "% literal", "français 日本語",
                      "site:example.org Swift", "filetype:pdf Swift", "\"exact phrase\" -site:example.org", "site:sub.example.org"] {
            guard let url = AZBrowserNavigation.googleSearch(query) else {
                throw CheckFailure.failed("Expected a query for \(query)")
            }
            try checkEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, query)
        }
        for invalid in ["   ", "swift\nquery", "x\u{007f}y", String(repeating: "가", count: 500)] {
            try checkEqual(AZBrowserNavigation.googleSearch(invalid), nil)
        }
    }
}

#if !CORE_CHECKS
import XCTest
final class AZBrowserNavigationTests: XCTestCase {
    func testAddressPrivacyAndExplicitGoogleQuery() throws { try AZBrowserNavigationChecks().runAll() }
}
#endif
