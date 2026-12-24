import Foundation
import Network
import os
#if !CORE_CHECKS
@testable import ScreenControlCore
#endif

// 2026-11-08 on 3호: an idle Screen opened 0.9 new TLS/QUIC connections a second to the community service, because every
// access (v2) and registration (v1) request built its own URLSession and invalidated it. Requests now share one session
// per origin with the same settings. These checks run the shared POST over plain HTTP/1.1 on 127.0.0.1.

/// Answers every request on a kept-alive connection with one fixed response, recording connections and request lines.
final class LoopbackHTTPServer: Sendable {
    private struct Seen: Sendable { var connections = 0; var requests: [String] = [] }
    private let listener: NWListener
    private let response: Data
    private let seen = OSAllocatedUnfairLock(initialState: Seen())
    private let held = OSAllocatedUnfairLock<[NWConnection]>(initialState: [])

    init(response: String) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters)
        self.response = Data(response.utf8)
    }
    var connections: Int { seen.withLock { $0.connections } }
    var requests: [String] { seen.withLock { $0.requests } }

    func start() async throws -> URL {
        listener.newConnectionHandler = { [self] connection in
            seen.withLock { $0.connections += 1 }
            held.withLock { $0.append(connection) }
            connection.start(queue: ScreenClient.queue)
            serve(connection, buffer: Data())
        }
        let once = Once()
        let port: NWEndpoint.Port = try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: if once.claim() { continuation.resume(returning: listener.port ?? .any) }
                case .failed(let error), .waiting(let error): if once.claim() { continuation.resume(throwing: error) }
                default: break
                }
            }
            listener.start(queue: ScreenClient.queue)
        }
        return URL(string: "http://127.0.0.1:\(port.rawValue)")!
    }
    func stop() {
        listener.cancel()
        held.withLock { $0.forEach { $0.cancel() } }
    }

    private func serve(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [self] data, _, complete, error in
            var buffer = buffer + (data ?? Data())
            while let line = Self.take(&buffer) {
                seen.withLock { $0.requests.append(line) }
                connection.send(content: response, completion: .contentProcessed { _ in })
            }
            if complete || error != nil { connection.cancel(); return }
            serve(connection, buffer: buffer)
        }
    }
    /// Removes one complete request (head and Content-Length body) and returns its request line.
    private static func take(_ buffer: inout Data) -> String? {
        buffer = Data(buffer)
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: buffer[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let length = lines.dropFirst().compactMap { line -> Int? in
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, parts[0].lowercased() == "content-length" else { return nil }
            return Int(parts[1].trimmingCharacters(in: .whitespaces))
        }.first ?? 0
        guard buffer.count >= end.upperBound + length else { return nil }
        buffer = Data(buffer[(end.upperBound + length)...])
        return lines.first
    }
}

extension ScreenControlChecks {
    static var communityHTTPSessionChecks: [(String, (ScreenControlChecks) -> () async throws -> Void)] { [
        ("community HTTP keeps one session per origin with the old settings", { $0.testCommunityHTTPKeepsOneSessionPerOriginWithTheOldSettings }),
        ("community HTTP reuses one connection for consecutive requests", { $0.testCommunityHTTPReusesOneConnectionForConsecutiveRequests }),
        ("community HTTP refuses a redirect without following it", { $0.testCommunityHTTPRefusesARedirectWithoutFollowingIt }),
        ("community HTTP request ends when its task is cancelled", { $0.testCommunityHTTPRequestEndsWhenItsTaskIsCancelled }),
    ] }

    func testCommunityHTTPKeepsOneSessionPerOriginWithTheOldSettings() async throws {
        let origin = URL(string: "https://session-check-\(UUID().uuidString.lowercased()).workers.dev")!
        let session = CommunityHTTPSession.shared(for: origin)
        try check(session === CommunityHTTPSession.shared(for: origin), "the same origin gets the same session")
        try check(session !== CommunityHTTPSession.shared(for: URL(string: "https://other-\(UUID().uuidString.lowercased()).workers.dev")!),
                  "another origin gets its own session")
        let c = session.configuration
        try check(!c.httpShouldSetCookies && c.httpCookieStorage == nil && c.urlCache == nil && c.urlCredentialStorage == nil,
                  "no cookies, cache or credential storage")
        try check(c.requestCachePolicy == .reloadIgnoringLocalCacheData, "never answered from a cache")
        try check(c.timeoutIntervalForRequest == 12 && c.timeoutIntervalForResource == 15, "the same 12/15 s timeouts")
        try check(session.delegate is URLSessionTaskDelegate, "a task delegate decides redirects")
    }

    func testCommunityHTTPReusesOneConnectionForConsecutiveRequests() async throws {
        let server = try LoopbackHTTPServer(response: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}")
        let origin = try await within(5) { try await server.start() }
        defer { server.stop() }
        for _ in 0..<3 {
            let body = try await within(5) { try await CommunityHTTPSession.post(Data("{}".utf8), to: origin.appending(path: "v2")) }
            try check(body == Data("{}".utf8), "the reply body is returned")
        }
        try check(server.requests == Array(repeating: "POST /v2 HTTP/1.1", count: 3), "three requests: \(server.requests)")
        try check(server.connections == 1, "three requests share one connection, saw \(server.connections)")
    }

    func testCommunityHTTPRefusesARedirectWithoutFollowingIt() async throws {
        let server = try LoopbackHTTPServer(response: "HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\n\r\n")
        let origin = try await within(5) { try await server.start() }
        defer { server.stop() }
        let refused: Bool = try await within(5) {
            do { _ = try await CommunityHTTPSession.post(Data("{}".utf8), to: origin.appending(path: "v2")); return false }
            catch ScreenCommunityError.service(let code) { return code == "UNAVAILABLE" }
        }
        try check(refused, "a redirect reply is refused as unavailable")
        try check(server.requests == ["POST /v2 HTTP/1.1"], "the redirect target is never requested: \(server.requests)")
    }

    func testCommunityHTTPRequestEndsWhenItsTaskIsCancelled() async throws {
        let silent = try SilentListener()
        let port = try await within(5) { try await silent.start() }
        defer { silent.stop() }
        let url = URL(string: "http://127.0.0.1:\(port.rawValue)/v2")!
        let request = Task { try await CommunityHTTPSession.post(Data("{}".utf8), to: url) }
        try await Task.sleep(for: .milliseconds(200))
        request.cancel()
        // Far inside the 12 s request timeout: cancellation, not the timeout, ends it.
        let ended: Bool = try await within(3) {
            do { _ = try await request.value; return false } catch { return true }
        }
        try check(ended, "a cancelled request throws instead of returning a reply")
    }
}
