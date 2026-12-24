#if os(macOS)
import CryptoKit
import Darwin
import Foundation
import LocalAuthentication
import ScreenControlCore

// The Screen-registered Workroom at this Mac (docs/claude/screen-workroom.md, owner decision 2): Screen's three keychain items,
// the state the main app's sidecar reads through `--workroom-verdict`, and the notes about a phone's Workroom session. Every
// item lives in Screen's own access group (`ScreenStore`); every read fails closed: only 「not found」 means the default.

/// The three items, in Screen's own access group.
enum ScreenWorkroomItems {
    /// `{v:1, disabled:{<fp>:{disabledAt}}}`: the phones the owner switched off. A phone not listed is on (decision 2).
    static let devices = "workroom-devices-v1"
    /// `{v:1, epoch}`: raised by everything that ends the Mac's Workroom sessions; it never goes down.
    static let epoch = "workroom-epoch-v1"
    /// `{v:1, bootId, pid, processStart, power, pushReady, inputMonitor}`: what the running Screen is now.
    static let live = "workroom-live-v1"
}

/// The largest integer JSON and the sidecar read exactly (2^53 - 1).
private let maxSafeInteger: UInt64 = 9_007_199_254_740_991

/// One JSON object with exactly `keys`, or nil.
private func exactObject(_ data: Data, keys: Set<String>, maxBytes: Int) -> [String: Any]? {
    guard data.count <= maxBytes, let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          Set(object.keys) == keys else { return nil }
    return object
}

/// A JSON integer (not a boolean, not fractional) in `0...maxSafeInteger`.
private func safeInteger(_ value: Any?) -> UInt64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.rounded() == double, double >= 0, double <= Double(maxSafeInteger) else { return nil }
    return number.uint64Value
}

private func jsonBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

private func isFingerprint(_ text: String) -> Bool {
    text.utf8.count == 64 && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

/// A JSON string literal: quotes, backslashes and control characters escaped, everything else as UTF-8.
func screenWorkroomJSONString(_ text: String) -> String {
    var out = "\""
    for scalar in text.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\u{2028}", "\u{2029}": out += String(format: "\\u%04x", scalar.value)
        default:
            if scalar.value < 0x20 { out += String(format: "\\u%04x", scalar.value) } else { out.unicodeScalars.append(scalar) }
        }
    }
    return out + "\""
}

// MARK: - The opt-out list

/// The phones whose 「워크룸에도 쓰기」 the owner switched off (decision 2). Absent from `disabled` = on.
struct ScreenWorkroomOptOut: Equatable, Sendable {
    static let maxEntries = 256
    static let maxBytes = 32_768
    /// Fingerprint (64 lowercase hex) → when it was switched off (Unix ms).
    private(set) var disabled: [String: UInt64]

    init(disabled: [String: UInt64] = [:]) { self.disabled = disabled }

    func isEnabled(_ fingerprint: String) -> Bool { disabled[fingerprint] == nil }

    mutating func disable(_ fingerprint: String, at date: Date) {
        guard disabled[fingerprint] == nil else { return }
        disabled[fingerprint] = UInt64(max(1, (date.timeIntervalSince1970 * 1000).rounded(.down)))
    }

    mutating func enable(_ fingerprint: String) { disabled[fingerprint] = nil }

    /// Only the rows still registered: a revoked phone registered again starts on, and the list never fills.
    mutating func keep(only registered: Set<String>) { disabled = disabled.filter { registered.contains($0.key) } }

    /// Exactly `{"v":1,"disabled":{"<fp>":{"disabledAt":<ms>}}}`; anything else is corrupt.
    static func decode(_ data: Data) throws -> ScreenWorkroomOptOut {
        guard let object = exactObject(data, keys: ["v", "disabled"], maxBytes: maxBytes), safeInteger(object["v"]) == 1,
              let rows = object["disabled"] as? [String: Any], rows.count <= maxEntries else { throw ScreenStoreError.corrupt }
        var disabled: [String: UInt64] = [:]
        for (fingerprint, row) in rows {
            guard isFingerprint(fingerprint), let fields = row as? [String: Any], Set(fields.keys) == ["disabledAt"],
                  let at = safeInteger(fields["disabledAt"]), at > 0 else { throw ScreenStoreError.corrupt }
            disabled[fingerprint] = at
        }
        return ScreenWorkroomOptOut(disabled: disabled)
    }

    func encoded() -> Data {
        let rows = disabled.keys.sorted().map { "\"\($0)\":{\"disabledAt\":\(disabled[$0]!)}" }
        return Data("{\"v\":1,\"disabled\":{\(rows.joined(separator: ","))}}".utf8)
    }
}

// MARK: - The running Screen

/// The process the live item names: alive only with the same start and the same boot.
struct ScreenWorkroomProcessID: Equatable, Sendable {
    let bootId: String
    let pid: Int32
    /// The process's start, in microseconds since 1970 (`kinfo_proc.p_starttime`).
    let start: UInt64
}

enum ScreenWorkroomProcess {
    /// This boot's session UUID (`kern.bootsessionuuid`).
    static func bootSession() -> String? {
        var size = 0
        guard sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, (2...128).contains(size) else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 else { return nil }
        let text = String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
        return ScreenWorkroomLive.isBootID(text) ? text : nil
    }

    /// When `pid` started, or nil when no such process runs (or it already exited and waits to be reaped).
    static func start(of pid: Int32) -> UInt64? {
        guard pid > 0 else { return nil }
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size == MemoryLayout<kinfo_proc>.stride,
              info.kp_proc.p_pid == pid, info.kp_proc.p_stat != SZOMB else { return nil }
        let started = info.kp_proc.p_un.__p_starttime
        guard started.tv_sec > 0 else { return nil }
        return UInt64(started.tv_sec) * 1_000_000 + UInt64(max(0, started.tv_usec))
    }

    static func current() -> ScreenWorkroomProcessID? {
        let pid = getpid()
        guard let boot = bootSession(), let start = start(of: pid) else { return nil }
        return ScreenWorkroomProcessID(bootId: boot, pid: pid, start: start)
    }

    /// Whether the Screen the live item names still runs: the same pid, started at the same moment, in this boot.
    @Sendable static func isRunning(_ process: ScreenWorkroomProcessID) -> Bool {
        bootSession() == process.bootId && start(of: process.pid) == process.start
    }
}

/// What the running Screen is now, for the sidecar's verdict (`workroom-live-v1`). Written by the Screen process on every change
/// that matters; the CLI trusts it only while that process still runs.
struct ScreenWorkroomLive: Equatable, Sendable {
    enum Power: String, Sendable { case on, waiting, starting, off }
    /// Whether a phone could control now: `ready`, `held` (a person at this Mac took input back: 「직접 하기」·「보기만」 or the
    /// protected hold), or `unavailable` (this Mac's input protection cannot run: no permission).
    enum InputMonitor: String, Sendable { case ready, held, unavailable }

    let process: ScreenWorkroomProcessID
    let power: Power
    let pushReady: Bool
    let inputMonitor: InputMonitor

    static let maxBytes = 1024

    static func isBootID(_ text: String) -> Bool {
        (1...64).contains(text.utf8.count) && text.utf8.allSatisfy { (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) || $0 == 45 }
    }

    static func decode(_ data: Data) throws -> ScreenWorkroomLive {
        guard let object = exactObject(data, keys: ["v", "bootId", "pid", "processStart", "power", "pushReady", "inputMonitor"], maxBytes: maxBytes),
              safeInteger(object["v"]) == 1, let boot = object["bootId"] as? String, isBootID(boot),
              let pid = safeInteger(object["pid"]), pid > 0, pid <= UInt64(Int32.max),
              let start = safeInteger(object["processStart"]), start > 0,
              let power = (object["power"] as? String).flatMap(Power.init(rawValue:)), let pushReady = jsonBool(object["pushReady"]),
              let input = (object["inputMonitor"] as? String).flatMap(InputMonitor.init(rawValue:)) else { throw ScreenStoreError.corrupt }
        return ScreenWorkroomLive(process: ScreenWorkroomProcessID(bootId: boot, pid: Int32(pid), start: start), power: power,
                                  pushReady: pushReady, inputMonitor: input)
    }

    func encoded() -> Data {
        Data(("{\"v\":1,\"bootId\":\(screenWorkroomJSONString(process.bootId)),\"pid\":\(process.pid),\"processStart\":\(process.start),"
              + "\"power\":\"\(power.rawValue)\",\"pushReady\":\(pushReady),\"inputMonitor\":\"\(inputMonitor.rawValue)\"}").utf8)
    }

    /// Whether this state takes away something `written` still allows: then a failed write must close instead (contract (a)).
    /// Nothing written by this process reads as 「not running」, which allows nothing.
    func narrows(_ written: ScreenWorkroomLive?) -> Bool {
        guard let written, written.process == process else { return false }
        return (written.power == .on && power != .on) || (written.pushReady && !pushReady)
            || (written.inputMonitor == .ready && inputMonitor != .ready)
    }
}

// MARK: - The store

extension ScreenStore {
    /// Absent: none switched off. Unreadable, or anything but the exact format: thrown, never read as 「none」.
    func workroomOptOut() throws -> ScreenWorkroomOptOut {
        guard let data = try read(ScreenWorkroomItems.devices) else { return ScreenWorkroomOptOut() }
        return try ScreenWorkroomOptOut.decode(data)
    }

    /// Reads, changes, writes and reads back: the new list only once the keychain holds exactly it.
    @discardableResult
    func updateWorkroomOptOut(_ change: (inout ScreenWorkroomOptOut) -> Void) throws -> ScreenWorkroomOptOut {
        var next = try workroomOptOut()
        change(&next)
        guard next.disabled.count <= ScreenWorkroomOptOut.maxEntries else { throw ScreenStoreError.corrupt }
        try write(ScreenWorkroomItems.devices, next.encoded())
        guard try workroomOptOut() == next else { throw ScreenStoreError.corrupt }
        return next
    }

    /// Over a list this Screen reads but cannot decode only (a newer Screen's after a downgrade, or damage; never a keychain
    /// that could not be read): every phone in `registered` off except `enabled`, read back. The closed side: the owner turns
    /// back on the phones to use, each behind biometrics or a Watch at this Mac.
    @discardableResult
    func replaceUndecodableWorkroomOptOut(disabling registered: Set<String>, except enabled: String?, at date: Date) throws -> ScreenWorkroomOptOut {
        guard let data = try read(ScreenWorkroomItems.devices), (try? ScreenWorkroomOptOut.decode(data)) == nil else { throw ScreenStoreError.corrupt }
        var next = ScreenWorkroomOptOut()
        for fingerprint in registered where fingerprint != enabled && isFingerprint(fingerprint) { next.disable(fingerprint, at: date) }
        guard next.disabled.count <= ScreenWorkroomOptOut.maxEntries else { throw ScreenStoreError.corrupt }
        try write(ScreenWorkroomItems.devices, next.encoded())
        guard try workroomOptOut() == next else { throw ScreenStoreError.corrupt }
        return next
    }

    /// Absent: 0.
    func workroomEpoch() throws -> UInt64 {
        guard let data = try read(ScreenWorkroomItems.epoch) else { return 0 }
        return try Self.decodeWorkroomEpoch(data)
    }

    private static func decodeWorkroomEpoch(_ data: Data) throws -> UInt64 {
        guard let object = exactObject(data, keys: ["v", "epoch"], maxBytes: 128), safeInteger(object["v"]) == 1,
              let epoch = safeInteger(object["epoch"]) else { throw ScreenStoreError.corrupt }
        return epoch
    }

    /// Over a value this Screen reads but cannot decode only (never a keychain that could not be read): `{v:1, epoch:<value>}`,
    /// read back. The caller passes the current Unix ms, which differs from every counter and every earlier replacement, so
    /// every session the sidecar opened under an earlier epoch still ends.
    @discardableResult
    func replaceUndecodableWorkroomEpoch(with value: UInt64) throws -> UInt64 {
        guard let data = try read(ScreenWorkroomItems.epoch), (try? Self.decodeWorkroomEpoch(data)) == nil,
              value > 0, value < maxSafeInteger else { throw ScreenStoreError.corrupt }
        try write(ScreenWorkroomItems.epoch, Data("{\"v\":1,\"epoch\":\(value)}".utf8))
        guard try workroomEpoch() == value else { throw ScreenStoreError.corrupt }
        return value
    }

    /// One up, read back. Every Workroom session the sidecar opened under the old value ends.
    @discardableResult
    func raiseWorkroomEpoch() throws -> UInt64 {
        let current = try workroomEpoch()
        guard current < maxSafeInteger else { throw ScreenStoreError.corrupt }
        try write(ScreenWorkroomItems.epoch, Data("{\"v\":1,\"epoch\":\(current + 1)}".utf8))
        guard try workroomEpoch() == current + 1 else { throw ScreenStoreError.corrupt }
        return current + 1
    }

    /// Absent: nil (the sidecar reads 「not running」).
    func workroomLive() throws -> ScreenWorkroomLive? {
        try read(ScreenWorkroomItems.live).map(ScreenWorkroomLive.decode)
    }

    func saveWorkroomLive(_ live: ScreenWorkroomLive) throws {
        try write(ScreenWorkroomItems.live, live.encoded())
        guard try workroomLive() == live else { throw ScreenStoreError.corrupt }
    }
}

/// The keychain as the CLI uses it: reads that never show a prompt, and no write at all. The CLI never makes an identity or
/// changes an item; only the running Screen does.
struct ScreenWorkroomReadOnlyItems: ScreenStoreItems {
    func read(_ account: String) throws -> Data? { try KeychainScreenStoreItems().read(account, interactionAllowed: false) }
    func write(_ account: String, _ data: Data) throws { throw ScreenStoreError.corrupt }
}

// MARK: - The notes about a Workroom session (contract (f))

/// What the main app's sidecar hands over about a Screen-registered phone's Workroom session (design §4.1-6, contract (f)):
/// one small file per note in the Workroom notice mailbox (`WeeklyUsageOutbox.workroomURL`, beside `WorkroomActivityHandoff`),
/// removed before use. `openedAt` is the session's first authorize and, with the device, names the session; `at` is when the
/// note was written. The sidecar writes `workroom-opened` when the session opens, on every rebind and resume, whenever it
/// pauses or opens again (Screen stopped running, or came back), and at least every `refreshInterval` while it exists; and
/// `workroom-closed` once when it ends. A note carries no authority: the phone must be registered here with 「워크룸에도
/// 쓰기」 on, and all it can do is tell the other phones (kind 1, coalesced like a Screen connection) and give remote stop
/// someone to stop when no Screen session is open (`ScreenWorkroomHolders`).
struct ScreenWorkroomNote: Equatable, Sendable {
    enum Kind: String, Sendable { case opened = "workroom-opened", closed = "workroom-closed" }

    static let maxBytes = 256
    /// The sidecar's promise: an open (or paused) session is announced again at least this often.
    static let refreshInterval: TimeInterval = 10 * 60
    /// A session counts as open this long after its newest note: the idle limit (60 minutes) and a margin for a missed refresh
    /// or a Mac that slept. Not the absolute limit: a session the sidecar stopped writing about is not 「whoever is connected」.
    static let holderWindow: TimeInterval = 70 * 60
    /// No session lives longer than this from when it opened (owner decision 4).
    static let absoluteLimit: TimeInterval = 12 * 60 * 60
    /// How far ahead of this Mac's clock a note may be.
    static let maxAhead: TimeInterval = 120
    /// Told to the other phones only this soon after the session opened: a Screen connection's coalescing (`ScreenPush.coalescing`).
    static let freshFor: TimeInterval = 120

    let kind: Kind
    let deviceID: String
    let openedAt: Date
    let at: Date

    /// Exactly `{"version":1,"kind":"workroom-opened"|"workroom-closed","deviceFp":"<64 hex>","openedAt":<Unix ms>,"at":<Unix ms>}`,
    /// `openedAt` no later than `at`, in the mailbox's own layout (`WorkroomActivityHandoff`: `version` and `kind` first).
    static func decode(_ data: Data) -> ScreenWorkroomNote? {
        guard let object = exactObject(data, keys: ["version", "kind", "deviceFp", "openedAt", "at"], maxBytes: maxBytes),
              safeInteger(object["version"]) == 1, let kind = (object["kind"] as? String).flatMap(Kind.init(rawValue:)),
              let device = object["deviceFp"] as? String, isFingerprint(device),
              let opened = safeInteger(object["openedAt"]), opened > 0, let at = safeInteger(object["at"]), at >= opened else { return nil }
        return ScreenWorkroomNote(kind: kind, deviceID: device, openedAt: Date(timeIntervalSince1970: Double(opened) / 1000),
                                  at: Date(timeIntervalSince1970: Double(at) / 1000))
    }

    /// Whether the session it names may still be open at `now`: written within the holder window, opened within the absolute
    /// limit, and neither further ahead of this Mac's clock than the clocks can differ.
    func isCurrent(at now: Date) -> Bool {
        let written = now.timeIntervalSince(at), age = now.timeIntervalSince(openedAt)
        return written <= Self.holderWindow && written >= -Self.maxAhead && age <= Self.absoluteLimit && age >= -Self.maxAhead
    }

    /// Whether the other phones should still hear about it: the session opened as recently as a Screen connection's notice
    /// would be. A later note of the same session (a refresh, a resume, a new Screen process) is not a new connection.
    func isNewlyOpened(at now: Date) -> Bool {
        let age = now.timeIntervalSince(openedAt)
        return age <= Self.freshFor && age >= -Self.maxAhead
    }

    /// Applied in this order within one read: by when written, an opening before a closing of the same moment, so a session
    /// that opened and closed between two rounds is not left standing whatever order the file names sort in.
    static func inOrder(_ notes: [ScreenWorkroomNote]) -> [ScreenWorkroomNote] {
        notes.enumerated().sorted { left, right in
            if left.element.at != right.element.at { return left.element.at < right.element.at }
            if left.element.kind != right.element.kind { return left.element.kind == .opened }
            return left.offset < right.offset
        }.map(\.element)
    }
}

/// The Workroom sessions the sidecar's notes say are open here: remote stop's fallback holder while no Screen session is open
/// (design §4.1-6). In memory only — a new Screen process learns them again from the sidecar's next notes, which still name
/// when each session opened, so a command sent meanwhile is compared with that moment, not with the later note.
struct ScreenWorkroomHolders: Equatable, Sendable {
    struct Session: Hashable, Sendable {
        let deviceID: String
        /// When the session first opened: what a remote command is compared with (`RemoteStopDecision`).
        let openedAt: Date
    }

    /// Far more than a person's phones; when full, the session heard from longest ago goes.
    static let maxSessions = 32
    /// Each session → when its newest note was written.
    private(set) var sessions: [Session: Date] = [:]

    mutating func opened(_ note: ScreenWorkroomNote) {
        let session = Session(deviceID: note.deviceID, openedAt: note.openedAt)
        sessions[session] = max(sessions[session] ?? note.at, note.at)
        while sessions.count > Self.maxSessions, let stalest = sessions.min(by: { $0.value < $1.value })?.key { sessions[stalest] = nil }
    }

    mutating func closed(_ note: ScreenWorkroomNote) {
        sessions[Session(deviceID: note.deviceID, openedAt: note.openedAt)] = nil
    }

    mutating func removeAll() { sessions = [:] }

    /// The session opened last among those still current at `now` whose device `counts`: 「whoever is connected」.
    func holder(at now: Date, counts: (String) -> Bool) -> Session? {
        sessions.filter { session, written in
            counts(session.deviceID)
                && ScreenWorkroomNote(kind: .opened, deviceID: session.deviceID, openedAt: session.openedAt, at: written).isCurrent(at: now)
        }.keys.max { ($0.openedAt, $0.deviceID) < ($1.openedAt, $1.deviceID) }
    }
}

// MARK: - The switch

/// 「워크룸에도 쓰기」 (decision 2): turning off asks nothing, from anywhere; turning back on only from a hardware click at this
/// Mac (`ScreenInputOrigin`), before Touch ID or a paired Watch (`ScreenAuthentication.raising`) is even asked.
enum ScreenWorkroomSwitchGate {
    /// What to tell the person instead, or nil when the press may go on.
    static func refusal(enabling: Bool, click: ScreenInputRefusal?) -> String? {
        enabling && click != nil ? ScreenInputOriginText.notInFront : nil
    }
}

/// What the Screen app says about the Workroom (docs/claude/screen-workroom.md, decision 2).
public enum ScreenWorkroomText {
    /// The approval window's line for a new phone: it starts on.
    public static let approvalLine = "이 기기는 Face ID로 이 Mac의 워크룸(AI 작업)도 열 수 있습니다. Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 끌 수 있습니다"
    public static let switchTitle = "워크룸에도 쓰기"
    public static let switchCaption = "Face ID로 이 Mac의 워크룸(AI 작업)도 열 수 있습니다. 끄면 이 Mac에 열려 있는 모든 휴대폰의 워크룸이 끝납니다."
    public static let on = "켜짐"
    public static let off = "꺼짐"
    public static let unknown = "확인하지 못함"
    public static let turnOff = "끄기"
    public static let turnOn = "다시 켜기 (Touch ID 또는 Apple Watch)"
    static let offFailure = "‘워크룸에도 쓰기’를 끄지 못해 화면 제어를 껐습니다. 이 Mac을 잠금 해제한 뒤 다시 꺼 주세요."
    static let onFailure = "‘워크룸에도 쓰기’를 켜지 못했습니다. 이 Mac을 잠금 해제한 뒤 다시 시도해 주세요."
    static let authFailure = "‘워크룸에도 쓰기’를 다시 켜려면 Touch ID 또는 Apple Watch로 확인해야 합니다."
    static let epochFailure = "워크룸 연결을 끝냈다는 기록을 저장하지 못해 화면 제어를 껐습니다. 이 Mac을 잠금 해제한 뒤 다시 켜 주세요."
    static let liveFailure = "워크룸에 알릴 화면 제어 상태를 저장하지 못해 화면 제어를 껐습니다. 이 Mac을 잠금 해제한 뒤 다시 켜 주세요."
    /// The saved list could be read but not understood (damaged, or written by a newer 화면 제어): the closed side, said plainly.
    static let listReplaced = "저장된 ‘워크룸에도 쓰기’ 목록을 읽을 수 없어 모든 기기의 ‘워크룸에도 쓰기’를 껐습니다. 쓸 기기만 다시 켜 주세요."
    static let listReplacedOne = "저장된 ‘워크룸에도 쓰기’ 목록을 읽을 수 없어 이 기기만 켜고 나머지 기기는 껐습니다."
    static func approvalReason(_ name: String) -> String { "‘\(name)’에서 이 Mac의 워크룸(AI 작업)을 다시 열 수 있게 합니다" }
}

/// Turning on cannot go ahead while the end of the last Workroom sessions is not saved: they would resume.
enum ScreenWorkroomError: Error, CustomStringConvertible {
    case epochUnsaved
    var description: String { "워크룸 연결을 끝냈다는 기록을 저장하지 못했습니다. 이 Mac을 잠금 해제한 뒤 다시 켜 주세요." }
}

// MARK: - Remote stop readiness (decision 8)

/// `pushReady`: a remote-stop poll answered by the relay, for at least one phone, since screen control last turned on, and no
/// failed round or lost network since. Each turning on is a new run; a round of an earlier run counts for nothing.
struct ScreenRemoteStopReadiness: Equatable, Sendable {
    private(set) var run = 0
    private(set) var ready = false

    /// Screen control turned on: a new run, not ready until its first answered round.
    mutating func started() -> Int { run += 1; ready = false; return run }

    mutating func stopped() { run += 1; ready = false }

    /// A failed round, or no network: remote stop may not reach this Mac until a round is answered again.
    mutating func lost() { ready = false }

    /// A round of `run` the relay answered. A client without an endpoint answers without asking anyone, and a round with no
    /// phone in it stops nothing: neither is ready.
    mutating func answered(run: Int, enabled: Bool, phones: Int) {
        guard run == self.run else { return }
        ready = enabled && phones > 0
    }
}

// MARK: - The two command-line entries (contract (a))

/// The Screen app's `--workroom-verdict` and `--workroom-host-statement` (AgentsToZScreen/main.swift): stdin in, the answer on
/// stdout with no newline, the exit status back. Nothing else is printed, the keychain is only read, no window opens.
public enum ScreenWorkroomCommand {
    public enum Entry: String, Sendable, CaseIterable {
        case verdict = "--workroom-verdict"
        case hostStatement = "--workroom-host-statement"
        /// The app workspace off the Mac's Wi‑Fi (2026-12-17). Only run on a Screen whose Info.plist carries
        /// `AgentsToZWorkspaceStatement`: an older Screen opens its menu app for a flag it does not know.
        case workspaceStatement = "--workspace-statement"
    }

    public static func run(_ entry: Entry) async -> Int32 {
        guard let input = ScreenWorkroomCLI.readStandardInput() else { return ScreenWorkroomCLI.failedStatus }
        let context = ScreenWorkroomCLI.system()
        let answer = switch entry {
        case .verdict: ScreenWorkroomCLI.verdict(input, context: context)
        case .hostStatement: await ScreenWorkroomCLI.hostStatement(input, context: context)
        case .workspaceStatement: await ScreenWorkroomCLI.workspaceStatement(input, context: context)
        }
        if let output = answer.output {
            do { try FileHandle.standardOutput.write(contentsOf: output) } catch { return ScreenWorkroomCLI.failedStatus }
        }
        return answer.status
    }
}

/// `--workroom-verdict` and `--workroom-host-statement`: stdin JSON in, stdout JSON out, nothing else. Never makes an identity,
/// never writes an item, never shows a prompt.
enum ScreenWorkroomCLI {
    struct Context: Sendable {
        var store: ScreenStore
        /// This Mac's existing Screen identity; nil when there is none. Never creates one.
        var identity: @Sendable () throws -> (any TranscriptSigner)?
        var now: @Sendable () -> Date
        /// This Mac's IPv4 addresses.
        var addresses: @Sendable () -> [String]
        var isRunning: @Sendable (ScreenWorkroomProcessID) -> Bool
    }

    /// What to print and the exit status. No output on a failure.
    struct Answer: Equatable, Sendable {
        let output: Data?
        let status: Int32
    }

    static let maxInputBytes = 4096
    static let maxDevices = 64
    static let refusedStatus: Int32 = 3
    static let failedStatus: Int32 = 1
    static let statementLifetimeMs: UInt64 = 60_000
    static let issuedAtToleranceMs: UInt64 = 5_000
    static let unnamedDevice = "등록된 기기"
    static let hostLabel = "AgentsToZ Workroom direct host v1"
    static let hostIDLabel = "AgentsToZ Workroom direct host id v1"

    enum Refusal: String, Error, Sendable { case noIdentity = "no-identity", clock, lifetime, originNotLocal = "origin-not-local",
                                         noEnabledPhone = "no-enabled-phone", malformed }

    static func system() -> Context {
        let store = ScreenStore(items: ScreenWorkroomReadOnlyItems())
        return Context(store: store, identity: {
            guard let blob = try store.read("identity") else { return nil }
            return try SecureEnclaveTranscriptSigner(dataRepresentation: blob)
        }, now: { Date() }, addresses: { ScreenAddressHints.interfaceAddresses() }, isRunning: ScreenWorkroomProcess.isRunning)
    }

    /// At most `maxBytes + 1` bytes of stdin: one more than allowed is enough to refuse it. Nil when stdin cannot be read.
    static func readStandardInput(maxBytes: Int = maxInputBytes) -> Data? {
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while data.count <= maxBytes {
            let count = Darwin.read(STDIN_FILENO, &buffer, buffer.count)
            if count == 0 { break }
            if count < 0 { if errno == EINTR { continue }; return nil }
            data.append(contentsOf: buffer.prefix(count))
        }
        return data.prefix(maxBytes + 1)
    }

    // MARK: Verdict

    /// The rows and items the verdict and the host statement both read, or nil when one could not be read (fail closed).
    private struct Registry {
        let rows: [(fp: String, workroom: Bool, name: String)]
        var enabledCount: Int { rows.filter(\.workroom).count }
    }

    private static func registry(_ store: ScreenStore) -> Registry? {
        guard let devices = try? store.devices(), devices.count <= maxDevices, let optOut = try? store.workroomOptOut() else { return nil }
        var seen = Set<String>()
        var rows: [(fp: String, workroom: Bool, name: String)] = []
        for device in devices {
            guard isFingerprint(device.id), seen.insert(device.id).inserted else { return nil }
            rows.append((device.id, optOut.isEnabled(device.id), shownName(device.displayName)))
        }
        return Registry(rows: rows)
    }

    /// The name this Mac shows, as `RegisteredDevice.alias(from:)` tidies a typed one; the fixed word when Screen would not show it.
    static func shownName(_ name: String) -> String {
        let tidy = name.split(whereSeparator: \.isWhitespace).joined(separator: " ").precomposedStringWithCanonicalMapping
        return !tidy.isEmpty && RegistrationInvite.isShowableName(tidy) ? tidy : unnamedDevice
    }

    static func verdict(_ stdin: Data, context: Context) -> Answer {
        let failed = Answer(output: nil, status: failedStatus)
        guard stdin.count <= maxInputBytes,
              String(decoding: stdin, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) == "{\"v\":1}" else { return failed }
        do {
            // No identity, no verdict: this Mac has nothing a phone could have registered with.
            guard let signer = try context.identity(), let registry = registry(context.store) else { return failed }
            let epoch = try context.store.workroomEpoch()
            let live = try context.store.workroomLive()
            return verdictAnswer(macFp: hex(ScreenControlIdentity.fingerprint(of: signer.publicKey)), epoch: epoch, live: live,
                                 registry: registry, context: context)
        } catch {
            return failed
        }
    }

    private static func verdictAnswer(macFp: String, epoch: UInt64, live: ScreenWorkroomLive?, registry: Registry, context: Context) -> Answer {
        let running = live.map { context.isRunning($0.process) } ?? false
        let current = running ? live : nil
        let devices = registry.rows.map { row in
            "{\"fp\":\"\(row.fp)\",\"workroom\":\(row.workroom),\"name\":\(screenWorkroomJSONString(row.name))}"
        }
        let text = "{\"v\":1,\"macFp\":\"\(macFp)\",\"epoch\":\(epoch),\"screenRunning\":\(running),"
            + "\"power\":\"\(current?.power.rawValue ?? "off")\",\"pushReady\":\(current?.pushReady ?? false),"
            + "\"held\":\(current?.inputMonitor == .held),\"canControl\":\(current?.inputMonitor == .ready),"
            + "\"devices\":[\(devices.joined(separator: ","))]}"
        return Answer(output: Data(text.utf8), status: 0)
    }

    // MARK: Host statement

    struct StatementInput: Equatable, Sendable {
        let clientEph: Data, nonce: Data, hostEph: Data
        let hostId: String
        let hostKeyHash: Data
        let origin: String
        let address: String
        let issuedAt: UInt64, expiresAt: UInt64
    }

    static func refusal(_ code: Refusal) -> Answer {
        Answer(output: Data("{\"v\":1,\"refused\":\"\(code.rawValue)\"}".utf8), status: refusedStatus)
    }

    /// `--workroom-host-statement`: exit 0 + `{v, macFp, sig}`, exit 3 + `{v, refused}`, or a failure (no output).
    static func hostStatement(_ stdin: Data, context: Context) async -> Answer {
        let input: StatementInput
        switch parseStatement(stdin) {
        case .failure(let code): return refusal(code)
        case .success(let parsed): input = parsed
        }
        let signer: (any TranscriptSigner)?
        do { signer = try context.identity() } catch { return Answer(output: nil, status: failedStatus) }
        guard let signer else { return refusal(.noIdentity) }
        let macFp = ScreenControlIdentity.fingerprint(of: signer.publicKey)
        // The sidecar names this Mac's own host id; one for another identity is not this Mac's to sign.
        guard hostID(macFingerprint: macFp) == input.hostId else { return refusal(.malformed) }
        let now = UInt64(max(0, (context.now().timeIntervalSince1970 * 1000).rounded(.down)))
        guard (now > input.issuedAt ? now - input.issuedAt : input.issuedAt - now) <= issuedAtToleranceMs else { return refusal(.clock) }
        guard context.addresses().contains(input.address) else { return refusal(.originNotLocal) }
        guard let registry = registry(context.store) else { return Answer(output: nil, status: failedStatus) }
        guard registry.enabledCount > 0 else { return refusal(.noEnabledPhone) }
        guard let signature = try? await signer.signature(for: statementBytes(input)), signature.rawRepresentation.count == 64 else {
            return Answer(output: nil, status: failedStatus)
        }
        let text = "{\"v\":1,\"macFp\":\"\(hex(macFp))\",\"sig\":\"\(base64URL(signature.rawRepresentation))\"}"
        return Answer(output: Data(text.utf8), status: 0)
    }

    static func parseStatement(_ stdin: Data) -> Result<StatementInput, Refusal> {
        guard let object = exactObject(stdin, keys: ["v", "clientEph", "nonce", "hostEph", "hostId", "hostKeyHash", "origin", "issuedAt", "expiresAt"],
                                       maxBytes: maxInputBytes),
              safeInteger(object["v"]) == 1,
              let clientEph = (object["clientEph"] as? String).flatMap({ base64URLDecode($0, count: 32) }),
              let nonce = (object["nonce"] as? String).flatMap({ base64URLDecode($0, count: 32) }),
              let hostEph = (object["hostEph"] as? String).flatMap({ base64URLDecode($0, count: 32) }),
              let hostId = object["hostId"] as? String, isHostID(hostId),
              let hostKeyHash = (object["hostKeyHash"] as? String).flatMap({ base64URLDecode($0, count: 32) }),
              let origin = object["origin"] as? String, let address = originAddress(origin),
              let issuedAt = safeInteger(object["issuedAt"]), let expiresAt = safeInteger(object["expiresAt"]) else {
            return .failure(.malformed)
        }
        guard expiresAt > issuedAt, expiresAt - issuedAt <= statementLifetimeMs else { return .failure(.lifetime) }
        return .success(StatementInput(clientEph: clientEph, nonce: nonce, hostEph: hostEph, hostId: hostId, hostKeyHash: hostKeyHash,
                                       origin: origin, address: address, issuedAt: issuedAt, expiresAt: expiresAt))
    }

    /// LP(host label, clientEph, nonce, hostEph, utf8(hostId), hostKeyHash, utf8(origin), u64be(issuedAt), u64be(expiresAt)).
    static func statementBytes(_ input: StatementInput) -> Data {
        lengthPrefixed([Data(hostLabel.utf8), input.clientEph, input.nonce, input.hostEph, Data(input.hostId.utf8), input.hostKeyHash,
                        Data(input.origin.utf8), u64(input.issuedAt), u64(input.expiresAt)])
    }

    /// SHA-256(LP(host id label, macFp)) first 16 bytes as a version 8 RFC 4122 UUID: the relay host id fixed by this identity.
    static func hostID(macFingerprint: Data) -> String {
        var id = [UInt8](SHA256.hash(data: lengthPrefixed([Data(hostIDLabel.utf8), macFingerprint])).prefix(16))
        id[6] = (id[6] & 0x0f) | 0x80
        id[8] = (id[8] & 0x3f) | 0x80
        let text = hex(Data(id))
        let part = { (from: Int, to: Int) in String(text.dropFirst(from).prefix(to - from)) }
        return [part(0, 8), part(8, 12), part(12, 16), part(16, 20), part(20, 32)].joined(separator: "-")
    }

    // MARK: App workspace statement

    static let workspaceLabel = "AgentsToZ Workroom app workspace statement v1"
    static let workspaceLifetimeMs: UInt64 = 300_000
    /// Wider than the host statement's 5 s: nothing in this statement is bound to a live connection, the phone's nonce makes it
    /// fresh, and a loaded Mac may take seconds between the sidecar's clock read and this process reading stdin.
    static let workspaceIssuedAtToleranceMs: UInt64 = 15_000

    struct WorkspaceInput: Equatable, Sendable {
        let nonce: Data
        let portalOrigin: String, supabaseUrl: String, anonKey: String
        let issuedAt: UInt64, expiresAt: UInt64
    }

    /// `--workspace-statement`: the phone-connection QR's public values (portal origin, Supabase URL, publishable key), signed
    /// with this Mac's Screen identity over the phone's nonce so a page that carries them cannot change them. Signs only for a
    /// Mac with a phone whose Workroom is on; never a secret key (the key must be publishable or an anon JWT).
    static func workspaceStatement(_ stdin: Data, context: Context) async -> Answer {
        let input: WorkspaceInput
        switch parseWorkspace(stdin) {
        case .failure(let code): return refusal(code)
        case .success(let parsed): input = parsed
        }
        let signer: (any TranscriptSigner)?
        do { signer = try context.identity() } catch { return Answer(output: nil, status: failedStatus) }
        guard let signer else { return refusal(.noIdentity) }
        let now = UInt64(max(0, (context.now().timeIntervalSince1970 * 1000).rounded(.down)))
        guard (now > input.issuedAt ? now - input.issuedAt : input.issuedAt - now) <= workspaceIssuedAtToleranceMs else { return refusal(.clock) }
        guard let registry = registry(context.store) else { return Answer(output: nil, status: failedStatus) }
        guard registry.enabledCount > 0 else { return refusal(.noEnabledPhone) }
        let macFp = ScreenControlIdentity.fingerprint(of: signer.publicKey)
        guard let signature = try? await signer.signature(for: workspaceBytes(input, macFingerprint: macFp)),
              signature.rawRepresentation.count == 64 else {
            return Answer(output: nil, status: failedStatus)
        }
        let text = "{\"v\":1,\"macFp\":\"\(hex(macFp))\",\"sig\":\"\(base64URL(signature.rawRepresentation))\"}"
        return Answer(output: Data(text.utf8), status: 0)
    }

    static func parseWorkspace(_ stdin: Data) -> Result<WorkspaceInput, Refusal> {
        guard let object = exactObject(stdin, keys: ["v", "nonce", "portalOrigin", "supabaseUrl", "anonKey", "issuedAt", "expiresAt"],
                                       maxBytes: maxInputBytes),
              safeInteger(object["v"]) == 1,
              let nonce = (object["nonce"] as? String).flatMap({ base64URLDecode($0, count: 32) }),
              let portalOrigin = object["portalOrigin"] as? String, isHTTPSOrigin(portalOrigin),
              let supabaseUrl = object["supabaseUrl"] as? String, isHTTPSOrigin(supabaseUrl),
              let anonKey = object["anonKey"] as? String, isPublicClientKey(anonKey),
              let issuedAt = safeInteger(object["issuedAt"]), let expiresAt = safeInteger(object["expiresAt"]) else {
            return .failure(.malformed)
        }
        guard expiresAt > issuedAt, expiresAt - issuedAt <= workspaceLifetimeMs else { return .failure(.lifetime) }
        return .success(WorkspaceInput(nonce: nonce, portalOrigin: portalOrigin, supabaseUrl: supabaseUrl, anonKey: anonKey,
                                       issuedAt: issuedAt, expiresAt: expiresAt))
    }

    /// LP(label, macFp, nonce, utf8(portalOrigin), utf8(supabaseUrl), utf8(anonKey), u64be(issuedAt), u64be(expiresAt)).
    static func workspaceBytes(_ input: WorkspaceInput, macFingerprint: Data) -> Data {
        lengthPrefixed([Data(workspaceLabel.utf8), macFingerprint, input.nonce, Data(input.portalOrigin.utf8),
                        Data(input.supabaseUrl.utf8), Data(input.anonKey.utf8), u64(input.issuedAt), u64(input.expiresAt)])
    }

    /// `https://` + a lowercase host of `[a-z0-9.-]`, nothing after it (src/phoneConnectLink.ts `isPhoneConnectHttpsOrigin`).
    static func isHTTPSOrigin(_ text: String) -> Bool {
        guard text.utf8.count <= 256, text.hasPrefix("https://") else { return false }
        let host = text.dropFirst(8)
        guard !host.isEmpty, host.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 46 || $0 == 45 }),
              host.first != ".", host.last != ".", !host.contains("..") else { return false }
        return URLComponents(string: text).map { $0.host == String(host) && $0.path.isEmpty && $0.port == nil } ?? false
    }

    /// A publishable key, or an HS256 JWT whose role is anon; 20–1024 characters, no surrounding space. Never a secret key.
    static func isPublicClientKey(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        let urlSafe = { (byte: UInt8) in (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || byte == 45 || byte == 95 }
        guard (20...1024).contains(bytes.count) else { return false }
        if text.hasPrefix("sb_publishable_") { return bytes.count > 15 && bytes.dropFirst(15).allSatisfy(urlSafe) }
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy(urlSafe) }) else { return false }
        let decode = { (part: Substring) -> [String: Any]? in
            var padded = part.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while padded.utf8.count % 4 != 0 { padded += "=" }
            return Data(base64Encoded: padded).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }
        guard let header = decode(parts[0]), let payload = decode(parts[1]) else { return false }
        return header["alg"] as? String == "HS256" && payload["role"] as? String == "anon"
    }

    // MARK: Encodings

    static func lengthPrefixed(_ fields: [Data]) -> Data {
        var out = Data()
        for field in fields {
            out.append(contentsOf: withUnsafeBytes(of: UInt32(field.count).bigEndian, Array.init))
            out.append(field)
        }
        return out
    }

    private static func u64(_ value: UInt64) -> Data { withUnsafeBytes(of: value.bigEndian) { Data($0) } }

    static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Canonical unpadded base64url of exactly `count` bytes; any other spelling is refused.
    static func base64URLDecode(_ text: String, count: Int) -> Data? {
        guard text.utf8.count == (count * 4 + 2) / 3,
              text.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 })
        else { return nil }
        var padded = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while padded.utf8.count % 4 != 0 { padded += "=" }
        guard let data = Data(base64Encoded: padded), data.count == count, base64URL(data) == text else { return nil }
        return data
    }

    /// `^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`.
    static func isHostID(_ text: String) -> Bool {
        let bytes = Array(text.utf8)
        guard bytes.count == 36 else { return false }
        for (index, byte) in bytes.enumerated() {
            switch index {
            case 8, 13, 18, 23: guard byte == 45 else { return false }
            case 14: guard (49...56).contains(byte) else { return false }
            case 19: guard [56, 57, 97, 98].contains(byte) else { return false }
            default: guard (48...57).contains(byte) || (97...102).contains(byte) else { return false }
            }
        }
        return true
    }

    /// The address of `ws://<private IPv4>:<1024-65535>` (no leading zeros, nothing else), or nil.
    static func originAddress(_ origin: String) -> String? {
        guard origin.hasPrefix("ws://") else { return nil }
        let rest = origin.dropFirst(5)
        guard let colon = rest.lastIndex(of: ":") else { return nil }
        let host = String(rest[..<colon]), port = String(rest[rest.index(after: colon)...])
        guard (7...15).contains(host.utf8.count), host.utf8.allSatisfy({ (48...57).contains($0) || $0 == 46 }),
              (4...5).contains(port.utf8.count), port.utf8.allSatisfy({ (48...57).contains($0) }), port.utf8.first != 48,
              let number = Int(port), (1024...65_535).contains(number) else { return nil }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [Int] = []
        for part in parts {
            guard (1...3).contains(part.utf8.count), part == "0" || part.utf8.first != 48, let octet = Int(part), octet <= 255 else { return nil }
            octets.append(octet)
        }
        let isPrivate = octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) || (octets[0] == 192 && octets[1] == 168)
        return isPrivate ? host : nil
    }
}
#endif
