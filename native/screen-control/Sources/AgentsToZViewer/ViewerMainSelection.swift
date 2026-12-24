#if os(macOS)
import Foundation
import Security
import ScreenControlCore

/// 「화면 보기」 in the main app (Revision 7 of docs/design/community-desktop-trust-2026-11-03.md): the main app names one
/// community Mac by its opaque community device id, and this Viewer pulls that id. The Viewer stays a client: it connects to
/// the main app's socket (src-tauri/src/screen_helper.rs `viewer_target`), refuses unless the kernel's audit token of the
/// other end satisfies the signed main app's Developer ID requirement, asks once, and reads one strict answer. The main app's
/// side checks this Viewer's signature the same way. The id carries no authority: TargetList looks it up only in its own
/// issuer-signed directory and opens it only through `connectTrusted`, like a list click.
enum ViewerMainSelection {
    /// The two sides spell the same home-relative path (screen_helper.rs `VIEWER_TARGET_SOCKET`).
    static let relativePath = "Library/Application Support/AgentsToZ Enrollment/viewer-target.sock"
    static let mainRequirement = "anchor apple generic and identifier \"com.intenet.agentstozbycs\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    static let request = Data("{\"operation\":\"viewer-target\"}".utf8)
    /// What one read gave: nothing waiting, an id this Viewer's signed list does not hold (with the names of its rows that can
    /// never hold one), or that list's row.
    enum Pick: Sendable, Equatable { case none, unknown, unlinked([String]), target(String) }
    /// 2026-11-09: it said 「목록을 갱신한 뒤」, a button the list does not have by that name, and only 「기기 신뢰로 연결」,
    /// which a row without device trust does not draw.
    static let unknown = "AgentsToZ에서 고른 Mac을 이 Viewer 목록에서 찾지 못했습니다 · 「\(ViewerConnection.listRefresh)」 뒤 목록에서 Mac 이름을 누르세요."
    /// 2026-11-09: a Mac registered without any agent feature (or before the link existed) carries no community device id, so
    /// 「화면 보기」 can never name it and refreshing changes nothing. The id cannot say which row was meant, so the rows that
    /// cannot match are named, with what works now and the one step on that Mac that makes the button work.
    static func unlinked(_ names: [String]) -> String {
        "AgentsToZ에서 고른 Mac을 찾지 못했습니다 · \(names.map { "‘\($0)’" }.joined(separator: ", "))은(는) 에이전트 기능 없이 등록되어 「화면 보기」로 찾을 수 없습니다. "
            + "그 Mac이면 목록에서 직접 연결하고, 바로 열리게 하려면 그 Mac에서 AgentsToZ를 켠 채 Viewer의 「커뮤니티 기기 등록·승인…」에서 「전체 선택」 뒤 「선택한 기능 한 번에 등록 요청」을 하세요."
    }

    /// The next Mac the main app named, or nil: none waits, the main app is not running, or anything about the other end or
    /// its answer is not exactly as expected.
    static func take() async -> String? {
        guard let reply = await exchange(request) else { return nil }
        return answer(reply)
    }

    static func takeKeyboardShortcut() async -> Bool {
        guard let reply = await exchange(Data(#"{"operation":"viewer-keyboard"}"#.utf8)) else { return false }
        return keyboardAnswer(reply)
    }

    static func keyboardAnswer(_ data: Data) -> Bool {
        guard data.count <= 256, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["v", "openKeyboard"],
              let version = object["v"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version.doubleValue == 1,
              let flag = object["openKeyboard"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else { return false }
        return flag.boolValue
    }

    @MainActor
    static func workroomApproval(_ request: [String: String]) async -> Any? {
        guard let body = try? JSONSerialization.data(withJSONObject: request), body.count <= 512,
              let reply = await exchange(body, replyLimit: 16 * 1024, readSeconds: 20) else { return nil }
        return try? JSONSerialization.jsonObject(with: reply)
    }

    private static func exchange(_ request: Data, replyLimit: Int = 256, readSeconds: Int = 5) async -> Data? {
        let path = FileManager.default.homeDirectoryForCurrentUser.appending(path: relativePath).path
        return await Task.detached { () -> Data? in
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            guard fd >= 0 else { return nil }
            defer { close(fd) }
            var yes: Int32 = 1, timeout = timeval(tv_sec: 5, tv_usec: 0)
            var readTimeout = timeval(tv_sec: readSeconds, tv_usec: 0)
            _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &readTimeout, socklen_t(MemoryLayout<timeval>.size))
            _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            var address = sockaddr_un(); address.sun_family = sa_family_t(AF_UNIX); address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
            guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
            _ = path.withCString { bytes in withUnsafeMutablePointer(to: &address.sun_path) { memcpy($0, bytes, path.utf8.count + 1) } }
            let joined = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
            guard joined == 0, peerIsMainApp(fd), send(frame(request), fd: fd) else { return nil }
            return receive(fd: fd, limit: replyLimit)
        }.value
    }

    /// Exactly `{"v":1,"hint":"<lowercase uuid>"}` or `{"v":1,"hint":null}`; anything else is no hint.
    static func answer(_ data: Data) -> String? {
        guard data.count <= 256, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["v", "hint"], let version = object["v"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version.intValue == 1, let hint = object["hint"] as? String, isDeviceID(hint) else { return nil }
        return hint
    }

    /// A lowercase UUID, as the community writes device ids.
    static func isDeviceID(_ value: String) -> Bool {
        value.utf8.count == 36 && UUID(uuidString: value)?.uuidString.lowercased() == value
    }

    /// The one desktop row whose issuer-signed peer carries this community device id; nil when none or more than one does.
    static func target(for deviceId: String, in peers: [(id: String, peer: CommunityAuthorization)]) -> String? {
        let matches = peers.filter { $0.peer.body.deviceKind == .desktop && $0.peer.body.agentDeviceId == deviceId && $0.peer.isCurrent() }
        return matches.count == 1 ? matches[0].id : nil
    }

    /// The current desktop rows that carry no community device id at all: no id the main app names can ever match them.
    static func unlinked(in peers: [(name: String, peer: CommunityAuthorization)]) -> [String] {
        peers.filter { $0.peer.body.deviceKind == .desktop && $0.peer.body.agentDeviceId == nil && $0.peer.isCurrent() }.map(\.name)
    }

    private static func peerIsMainApp(_ fd: Int32) -> Bool {
        var uid: uid_t = 0, gid: gid_t = 0
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid() else { return false }
        var token = audit_token_t(), length = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0, length == MemoryLayout<audit_token_t>.size else { return false }
        let audit = withUnsafeBytes(of: token) { Data($0) }
        var code: SecCode?, requirement: SecRequirement?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit as String: audit] as CFDictionary, [], &code) == errSecSuccess,
              let code, SecRequirementCreateWithString(mainRequirement as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess else { return false }
        return true
    }

    static func frame(_ body: Data) -> Data {
        let count = UInt32(body.count)
        return Data([UInt8((count >> 24) & 255), UInt8((count >> 16) & 255), UInt8((count >> 8) & 255), UInt8(count & 255)]) + body
    }

    private static func send(_ bytes: Data, fd: Int32) -> Bool {
        var offset = 0
        while offset < bytes.count {
            let n = bytes.withUnsafeBytes { Darwin.send(fd, $0.baseAddress! + offset, bytes.count - offset, 0) }
            if n < 0 && errno == EINTR { continue }
            guard n > 0 else { return false }
            offset += n
        }
        return true
    }

    private static func receive(fd: Int32, limit: Int) -> Data? {
        func exactly(_ count: Int) -> Data? {
            var bytes = [UInt8](repeating: 0, count: count), offset = 0
            while offset < count {
                let n = bytes.withUnsafeMutableBytes { recv(fd, $0.baseAddress! + offset, count - offset, 0) }
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { return nil }
                offset += n
            }
            return Data(bytes)
        }
        guard let head = exactly(4) else { return nil }
        let count = head.reduce(0) { ($0 << 8) | Int($1) }
        guard count > 0, count <= limit else { return nil }
        return exactly(count)
    }
}
#endif
