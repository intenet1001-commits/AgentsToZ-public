#if os(macOS)
import Foundation

/// What choosing a desktop does to the Viewer's sessions (Revision 7 of docs/design/community-desktop-trust-2026-11-03.md,
/// 2026-11-08, the person: 「3호서는 1호 2호 등등을 복수로 여러게 띄울수있는방식」). Up to `maximum` sessions stay open, one
/// window per Mac. A Mac already open only comes forward; one already connecting or waiting is left alone; another starts at once
/// when no connection is in progress, else waits in a first-in, first-out queue. No new authority: each connection, queued or
/// not, passes every check a first connection does (TargetList `connectTrusted`).
enum ViewerSelectionSwitch: Equatable {
    case connect, queued, bringForward, alreadyConnecting, atCapacity

    static let maximum = 4

    static func decide(selected: String, open: [String], connecting: String?, queued: [String]) -> Self {
        if open.contains(selected) { return .bringForward }
        if connecting == selected || queued.contains(selected) { return .alreadyConnecting }
        if open.count + (connecting == nil ? 0 : 1) + queued.count >= maximum { return .atCapacity }
        return connecting == nil ? .connect : .queued
    }
}

/// The Viewer's open sessions and waiting choices (Revision 7), kept apart from AppKit so the rules can be checked without a
/// Mac to connect to. One value per Mac, at most `ViewerSelectionSwitch.maximum`, in the order they opened.
struct ViewerSessionBook<Value: AnyObject> {
    private(set) var open: [(id: String, value: Value)] = []
    /// Trusted choices made while another connection was in progress, first in, first out.
    private(set) var queued: [String] = []
    /// The name each waiting choice was shown with: a choice dropped because its Mac left the list (its registration check
    /// expired) can no longer be looked up, and is still named (2026-11-09).
    private var queuedNames: [String: String] = [:]
    var ids: [String] { open.map(\.id) }
    var values: [Value] { open.map(\.value) }
    var isEmpty: Bool { open.isEmpty }
    var count: Int { open.count }
    func value(for id: String) -> Value? { open.first { $0.id == id }?.value }
    func decide(_ id: String, connecting: String?) -> ViewerSelectionSwitch {
        ViewerSelectionSwitch.decide(selected: id, open: ids, connecting: connecting, queued: queued)
    }
    mutating func enqueue(_ id: String, name: String? = nil) {
        guard !queued.contains(id) else { return }
        queued.append(id)
        if let name { queuedNames[id] = name }
    }
    mutating func nextQueued() -> String? {
        guard !queued.isEmpty else { return nil }
        let id = queued.removeFirst()
        queuedNames[id] = nil
        return id
    }
    /// Drops the matching waiting choices and returns their names (the id when none was given), in the order they waited, so
    /// the caller can say which Macs were not opened.
    @discardableResult mutating func dropQueued(where drop: (String) -> Bool) -> [String] {
        var kept: [String] = [], dropped: [String] = []
        for id in queued {
            if drop(id) { dropped.append(queuedNames.removeValue(forKey: id) ?? id) } else { kept.append(id) }
        }
        queued = kept
        return dropped
    }
    /// A second Mac opens beside the first; the same Mac or a fifth one is refused (the caller brought it forward or said so).
    @discardableResult mutating func opened(_ id: String, _ value: Value) -> Bool {
        guard self.value(for: id) == nil, open.count < ViewerSelectionSwitch.maximum else { return false }
        open.append((id, value)); return true
    }
    /// Only this exact value leaves: a late close from an older session for the same Mac frees nothing.
    @discardableResult mutating func closed(_ value: Value) -> Bool {
        let before = open.count
        open.removeAll { $0.value === value }
        return open.count != before
    }
    /// Lock, sleep, user switch, quit: every waiting choice is dropped and every open value is handed back to be ended.
    mutating func tripAll() -> [Value] {
        queued.removeAll(); queuedNames.removeAll()
        return values
    }
}

/// What the list's status line says about a choice (one sentence each, naming the Mac).
enum ViewerSelectionText {
    static let atCapacity = "한 번에 \(ViewerSelectionSwitch.maximum)대까지 열 수 있습니다. 창 하나를 닫은 뒤 다시 누르세요."
    static func queued(_ name: String) -> String { "‘\(name)’ 화면은 앞의 연결이 끝나면 이어서 엽니다." }
    static func alreadyConnecting(_ name: String) -> String { "‘\(name)’ 화면을 여는 중입니다. 잠시 기다려 주세요." }
    /// A legacy (Touch ID) connection is never queued: its prompt must not appear later by itself.
    static let legacyWhileConnecting = "다른 Mac에 연결하는 중입니다. 그 연결이 끝난 뒤 다시 누르세요."
    /// A choice waiting or connecting whose Mac left the list (its community registration check expired or was removed): it
    /// never opens by itself later, so the one sentence names each Mac and the one step.
    static func notOpened(_ names: [String]) -> String {
        "\(names.map { "‘\($0)’" }.joined(separator: ", ")) 화면은 커뮤니티 등록이 해제되었거나 확인이 만료되어 열지 않았습니다 · 「커뮤니티 목록 새로 고침」 뒤 목록에 있으면 다시 고르세요."
    }
    /// A trusted choice (a pick in Screen, the main app's 「화면 보기」, a waiting choice, or a row drawn before its trust
    /// lapsed) for a Mac in the list that has no device trust with this one now (2026-11-09: 「현재 기기 신뢰 권한을 확인한 뒤
    /// 다시 연결하세요.」 named nothing to press). That row draws 「연결」 then, which opens it with this Mac's own click.
    static func noDeviceTrust(_ name: String) -> String {
        "‘\(name)’ 화면은 지금 이 Mac과 기기 신뢰가 없어 바로 열지 않았습니다 · 이 Mac에서 목록의 ‘\(name)’ 항목을 직접 누르세요."
    }
    /// A trusted choice whose Mac is no longer in this Viewer's list.
    static let notInList = "고른 Mac이 이 Viewer 목록에 없어 열지 않았습니다 · 「\(ViewerConnection.listRefresh)」 뒤 목록에 있으면 다시 고르세요."
    /// A session's end, named, so several windows ending do not read as one.
    static func ended(_ name: String, _ text: String) -> String { "\(name): \(text)" }
    /// Lock, sleep, user switch: every open window ended at once; a trusted Mac needs no Touch ID to open again.
    static func trippedAll(_ count: Int) -> String {
        count > 1 ? "이 Mac이 잠기거나 잠들어 열린 연결 \(count)개를 모두 끝냈습니다. 다시 보려면 목록에서 다시 누르세요."
            : "이 Mac이 잠기거나 잠들어 연결을 끝냈습니다. 다시 보려면 목록에서 다시 누르세요."
    }
}

/// Which session window takes this Mac's keyboard and pointer: only the one the event belongs to, and only while that window
/// has the keyboard focus. Several session windows each have their own forwarder; with this rule exactly one forwards an event
/// (or none, while the list or another app has the focus).
enum ViewerInputRoute {
    static func forwards(eventInThisWindow: Bool, thisWindowIsKey: Bool, sessionOver: Bool) -> Bool {
        eventInThisWindow && thisWindowIsKey && !sessionOver
    }
    /// The device-trust path takes no per-event HumanProof, so it alone drops input AgentsToZ Screen injected on this Mac (another
    /// device controlling it), this process's own events and events with no hardware event behind them (`sourcePid` −1): a
    /// window open here can never pass another controller's input on to the next Mac, or back.
    static func trustedAccepts(sourcePid: Int64, ownPid: Int64, screenPid: Int64?) -> Bool {
        sourcePid >= 0 && sourcePid != ownPid && sourcePid != screenPid
    }
}

/// Fences the asynchronous reads behind a selection (Screen's list, the main app's 「화면 보기」). `cancel` (lock, sleep, user
/// switch, the community sheet) invalidates every read in flight; unlike `CommunityReviewLifecycle`, a second read does not
/// invalidate the first, so two Macs picked one after the other are both kept. It creates no signer, authority or session.
/// A pull (TargetList `pullSelections`) runs several reads one after another; it takes `mark` once and passes it to each, so a
/// lock between two reads stops every later one before it takes anything (2026-11-08 review).
@MainActor
final class ViewerSelectionFence {
    private var epoch: UInt64 = 0
    var mark: UInt64 { epoch }
    func cancel() { epoch &+= 1 }
    func prepare<Value: Sendable>(since mark: UInt64? = nil, using read: @MainActor () async throws -> Value) async throws -> Value {
        let started = mark ?? epoch
        guard started == epoch, !Task.isCancelled else { throw ViewerSelectionFenceError.cancelled }
        let value = try await read()
        guard started == epoch, !Task.isCancelled else { throw ViewerSelectionFenceError.cancelled }
        return value
    }
}
enum ViewerSelectionFenceError: Error { case cancelled }
#endif
