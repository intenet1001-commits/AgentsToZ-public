import Foundation
import os

private final class NoCommunityRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

/// One URLSession per issuer origin, shared by the access (v2) and registration (v1) calls. 2026-11-08 on 3호: an idle
/// Screen opened 0.9 new TLS/QUIC connections a second, because every request built its own session and invalidated it.
/// The settings are the ones each request had: ephemeral, no cookies, cache or credential storage, redirects refused,
/// 12/15 s timeouts. Only the connection is reused; every reply is still verified by the caller against the pinned
/// issuer, and cancelling the calling task still cancels its request.
enum CommunityHTTPSession {
    private static let sessions = OSAllocatedUnfairLock(initialState: [String: URLSession]())

    static func shared(for origin: URL) -> URLSession {
        sessions.withLock { all in
            if let session = all[origin.absoluteString] { return session }
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpShouldSetCookies = false; configuration.httpCookieStorage = nil; configuration.urlCache = nil
            configuration.urlCredentialStorage = nil; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.timeoutIntervalForRequest = 12; configuration.timeoutIntervalForResource = 15
            let session = URLSession(configuration: configuration, delegate: NoCommunityRedirects(), delegateQueue: nil)
            all[origin.absoluteString] = session
            return session
        }
    }

    /// POSTs one bounded JSON body to `url` on its origin's shared session and returns the bounded JSON reply body.
    /// A redirect, another status, another type or an oversized reply is refused before any byte reaches a verifier.
    static func post(_ body: Data, to url: URL) async throws -> Data {
        guard body.count <= 32_768, var origin = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw ScreenCommunityError.malformed }
        origin.path = ""; origin.query = nil; origin.fragment = nil
        guard let originURL = origin.url else { throw ScreenCommunityError.malformed }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"; request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (stream, response) = try await shared(for: originURL).bytes(for: request)
        // The session outlives this call: a refused or oversized reply never keeps its transfer running on it.
        defer { stream.task.cancel() }
        guard let response = response as? HTTPURLResponse, response.url == request.url, [200, 400].contains(response.statusCode),
              response.mimeType == "application/json", response.expectedContentLength <= 70_000 else { throw ScreenCommunityError.service("UNAVAILABLE") }
        var reply = Data()
        for try await byte in stream { guard reply.count < 70_000 else { throw ScreenCommunityError.malformed }; reply.append(byte) }
        return reply
    }
}

public struct CommunityAccessHTTP: Sendable {
    public let authority: ScreenCommunityAuthority
    public init(authority: ScreenCommunityAuthority) { self.authority = authority }
    public func send(_ envelope: ScreenCommunityEnvelope, requestId: String) async throws -> CommunityAccessReply {
        let body = try await CommunityHTTPSession.post(JSONEncoder().encode(envelope), to: authority.origin.appending(path: "v2"))
        return try CommunityAccessReply.verify(JSONDecoder().decode(ScreenCommunityEnvelope.self, from: body), authority: authority, requestId: requestId)
    }
}
