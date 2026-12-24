import Foundation

// The person's secret entry window, same Mac only (docs/design/secret-entry-window-2026-11-22.md, phase 1). An AI that
// meets a password field asks for it (`scope-request-secret`); Control pins the field, shows its own window, and once the
// person presses 「입력」 types what they entered into that field as key codes. The AI gets one result and never the value.
// Everything in this file is pure: no window, no event, no Accessibility read. AgentsToZControl/SecretEntryPanel.swift
// and ComputerUseEngine/ScopedSecretEntry.swift do the native parts and decide with these rules.

public enum SecretEntryLimits {
    /// The person has this long to answer the window; then it closes as `refused:timeout`.
    public static let waitMs: Int64 = 300_000
    /// `purpose` is shown to the person: 1…120 UTF-16 units (as the host counts), no control or format characters.
    public static let purposeCharacters = 120
    /// The longest value typed (bytes of printable ASCII).
    public static let valueBytes = 256
    /// After 「입력」, how long Control waits for the person's keys and buttons to be released before it reads the baseline
    /// that every keystroke is compared with.
    public static let releaseWaitMs = 1_000
    /// The window takes the keyboard by itself only after the person has used no input device for this long; otherwise it
    /// shows without the keyboard and the person clicks into it (their typing elsewhere never lands in it).
    public static let idleBeforeKeyMs = 2_000
    /// When the window took the keyboard by itself, keys reaching it this soon are dropped (they were meant for the window
    /// before), and every dropped key press starts this time again. Never after the person's own click into it.
    public static let ignoreAfterKeyMs = 1_000
    /// 「입력」 counts only once the window has been on screen this long (and the person typed or pasted into it).
    public static let visibleBeforeEnterMs = 1_000
    /// After each key, how long Control waits for the field to report one more character before it stops typing.
    public static let keyAckMs = 600
    /// How often it reads the field meanwhile.
    public static let keyAckStepMs = 15
    /// The most Accessibility elements of the target's windows searched for an open developer tools page; beyond it the
    /// search cannot tell, and the target is refused.
    public static let inspectorScanElements = 4_000
}

/// Why an entry ended without the value going in. The raw values are the AI's `refused:<reason>` and never carry a value.
public enum SecretEntryRefusal: String, CaseIterable, Sendable {
    case notSecureField = "not-secure-field"
    case targetChanged = "target-changed"
    case windowGone = "window-gone"
    case locked
    case humanActive = "human-active"
    case humanTookOver = "human-took-over"
    case timeout
    case noHumanSurface = "no-human-surface"
    /// System authentication windows and protected apps (SecurityAgent, loginwindow, Control itself …): the AI path keeps
    /// refusing them exactly as before; the person types there.
    case protectedTarget = "protected-target"
    /// The field is in a web page whose address Control could not read, or that is not an http(s) page on a named host
    /// (file:, data:, blob:, about:, localhost, an IP address, a non-ASCII host), or a browser's field outside any page.
    case unverifiedDestination = "unverified-destination"
    /// The app is not signed by Apple or by a developer team (ad hoc, unsigned, no team ID, or the signature did not verify).
    case untrustedSigner = "untrusted-signer"
    /// The app was started for remote debugging or automation, its launch arguments could not be read, or it runs under
    /// the AgentsToZ app that asked: another program could read the field there.
    case automatedTarget = "automated-target"
    /// The field reports neither its character count nor its insertion point (or text in it is selected), so Control
    /// cannot confirm each key went in.
    case unconfirmableField = "unconfirmable-field"
    /// The keyboard input source changed after the window opened (the value was checked against the old layout).
    case inputSourceChanged = "input-source-changed"
    case unknown
}

/// How an entry ended. `stopped` is a refusal after some keys were already sent: the field may hold part of the value, so
/// the grant halts like any input the person took over.
public enum SecretEntryOutcome: Equatable, Sendable {
    case entered, cancelled, unknown
    case refused(SecretEntryRefusal)
    case stopped(SecretEntryRefusal)

    /// The one string the AI gets.
    public var result: String {
        switch self {
        case .entered: return "entered"
        case .cancelled: return "cancelled"
        case .unknown: return "unknown"
        case .refused(let reason), .stopped(let reason): return "refused:" + reason.rawValue
        }
    }
    /// An entry that may have typed part of the value, or whose outcome is unknown, halts its grant (never replayed).
    public var halts: Bool {
        switch self {
        case .unknown, .stopped: return true
        default: return false
        }
    }
    /// The receipt a finished entry leaves: content free, the same states every other action uses.
    public func receipt(_ requestId: String) -> Receipt {
        switch self {
        case .entered: return Receipt(requestId: requestId, state: .dispatchedUnverified, reason: nil, secret: result)
        case .cancelled: return Receipt(requestId: requestId, state: .refused, reason: "cancelled", secret: result)
        case .unknown: return Receipt(requestId: requestId, state: .unknown, reason: nil, secret: result)
        case .refused(let reason): return Receipt(requestId: requestId, state: .refused, reason: reason.rawValue, secret: result)
        case .stopped(let reason): return Receipt(requestId: requestId, state: .humanTakeover, reason: reason.rawValue, secret: result)
        }
    }
    /// What a ControlError met while pinning or before the first key means here. Anything else is `unknown` as a reason:
    /// nothing was typed, and nothing is retried by itself.
    public static func refusal(code: String) -> SecretEntryRefusal {
        switch code {
        case "not-secure-field", "focus-unverifiable": return .notSecureField
        case "target-changed", "scope-app-unverifiable", "display-changed": return .targetChanged
        case "window-gone": return .windowGone
        case "locked", "secure-state-unavailable": return .locked
        case "human-active-events", "human-active-idle", "human-active": return .humanActive
        case "person-has-control", "worker-halted", "human-took-over": return .humanTookOver
        case "protected-foreground", "protected-overlay", "target-refused", "protected-target": return .protectedTarget
        case "no-human-surface", "remote-secret-unsupported": return .noHumanSurface
        case "unverified-destination": return .unverifiedDestination
        case "untrusted-signer", "identity-unavailable": return .untrustedSigner
        case "automated-target": return .automatedTarget
        case "unconfirmable-field": return .unconfirmableField
        case "input-source-changed": return .inputSourceChanged
        default: return .unknown
        }
    }
}

public enum SecretEntryPurpose {
    /// Shown to the person as the reason for the window (e.g. 「GitHub 로그인」): 1…120 UTF-16 units, no control or format
    /// characters, not only spaces. It is never a value.
    public static func valid(_ text: String) -> Bool {
        (1...SecretEntryLimits.purposeCharacters).contains(text.utf16.count)
            && !text.unicodeScalars.contains { [.control, .format, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory) }
            && !text.trimmingCharacters(in: .whitespaces).isEmpty
    }
}

public enum SecretEntrySecureRole {
    /// A password field: role `AXSecureTextField`, or role `AXTextField` with subrole `AXSecureTextField` (web views).
    public static func isSecure(role: String, subrole: String?) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField" && ["AXTextField", "AXSecureTextField"].contains(role)
    }
}

/// What Control reads about the pinned target again, right before typing and (the cheap part) before every key.
public struct SecretEntryReading: Equatable, Sendable {
    public enum Grant: Equatable, Sendable { case live, person, halted, gone }
    public enum Process: Equatable, Sendable { case same, changed, gone }
    public var grant: Grant
    public var unlocked: Bool
    public var accessibility: Bool
    public var process: Process
    /// The pinned window is still on screen, owned by the same process.
    public var windowPresent: Bool
    /// The app's focused element is the pinned one (CFEqual) …
    public var elementSame: Bool
    /// … and still a password field.
    public var elementSecure: Bool
    /// The target app is the frontmost app (keys go to the frontmost app's key window).
    public var frontmost: Bool
    /// No authentication, consent or protected window is visible over it.
    public var overlayClear: Bool
    /// The person's input counters are what they were when 「입력」 settled.
    public var countersUnchanged: Bool
    public init(grant: Grant = .live, unlocked: Bool = true, accessibility: Bool = true, process: Process = .same,
                windowPresent: Bool = true, elementSame: Bool = true, elementSecure: Bool = true, frontmost: Bool = true,
                overlayClear: Bool = true, countersUnchanged: Bool = true) {
        self.grant = grant; self.unlocked = unlocked; self.accessibility = accessibility; self.process = process
        self.windowPresent = windowPresent; self.elementSame = elementSame; self.elementSecure = elementSecure
        self.frontmost = frontmost; self.overlayClear = overlayClear; self.countersUnchanged = countersUnchanged
    }
}

public enum SecretEntryRecheck {
    /// nil types on; otherwise why not. The order is fixed: the person's own say first (they stopped it, or they are using
    /// the Mac), then a lock, then the target itself.
    public static func refusal(_ r: SecretEntryReading) -> SecretEntryRefusal? {
        switch r.grant {
        case .person, .halted: return .humanTookOver
        case .gone: return .humanTookOver
        case .live: break
        }
        if !r.countersUnchanged { return .humanActive }
        if !r.unlocked { return .locked }
        if !r.accessibility { return .unknown }
        switch r.process {
        case .gone: return .windowGone
        case .changed: return .targetChanged
        case .same: break
        }
        if !r.windowPresent { return .windowGone }
        if !r.overlayClear { return .protectedTarget }
        if !r.elementSame || !r.elementSecure || !r.frontmost { return .targetChanged }
        return nil
    }
}

/// The person's value, held only in Control's process, as bytes Control overwrites with zeros right after typing (and in
/// `deinit` if anything ends early). It is never a `String` after the panel hands it over, never logged, never encoded.
public final class SecretValue: @unchecked Sendable {
    private var bytes: Data
    public init(bytes: Data) { self.bytes = bytes }
    public var count: Int { bytes.count }
    public var isWiped: Bool { bytes.allSatisfy { $0 == 0 } }
    /// Reads the bytes in place; the closure must not copy them out.
    public func withBytes<T>(_ body: (UnsafeRawBufferPointer) throws -> T) rethrows -> T { try bytes.withUnsafeBytes(body) }
    /// One byte, read in place: the typing loop takes them one at a time (it waits between keys) and keeps none.
    public func byte(at index: Int) -> UInt8 { bytes[bytes.startIndex + index] }
    /// Overwrites every byte with 0 (memset_s, which the compiler may not drop) and keeps the length, so a late reader
    /// sees only zeros.
    public func wipe() {
        bytes.withUnsafeMutableBytes { buffer in
            guard let base = buffer.baseAddress, buffer.count > 0 else { return }
            _ = memset_s(base, buffer.count, 0, buffer.count)
        }
    }
    deinit { wipe() }
    public var description: String { "SecretValue(\(count) bytes)" }
}

/// Which key (and Shift) types each printable ASCII character in the ASCII-capable keyboard layout a password field uses.
/// The same table as the lock-screen injector (ScreenHost/InputInjector.swift `LockScreenKeys`), but a character with no
/// key is refused: no Unicode-string event goes to a password field.
public struct SecretEntryKeys: Equatable, Sendable {
    public struct Stroke: Equatable, Sendable { public let code: UInt16; public let shift: Bool
        public init(code: UInt16, shift: Bool) { self.code = code; self.shift = shift } }
    /// What kind of character cannot be typed, named to the person without echoing it.
    public enum Untypable: Equatable, Sendable { case empty, tooLong, nonASCII, control, unmapped }
    private let table: [UInt8: Stroke]
    public init(table: [UInt8: Stroke]) { self.table = table }
    public var count: Int { table.count }

    /// The first key (lowest code) that types each printable ASCII character, unshifted before shifted; Space is 0x31.
    public static func from(_ type: (UInt16, Bool) -> String?) -> SecretEntryKeys {
        var table: [UInt8: Stroke] = [:]
        for shift in [false, true] {
            for code in UInt16(0)..<UInt16(51) {
                guard let typed = type(code, shift), typed.count == 1, let ascii = typed.first?.asciiValue,
                      (0x21...0x7E).contains(ascii), table[ascii] == nil else { continue }
                table[ascii] = Stroke(code: code, shift: shift)
            }
        }
        table[0x20] = Stroke(code: 0x31, shift: false)
        return SecretEntryKeys(table: table)
    }

    /// US ANSI: the layout used when the system names no ASCII-capable layout (as the lock-screen injector does).
    public static let usANSI: SecretEntryKeys = {
        let rows: [(UInt16, String, String)] = [
            (0x00, "a", "A"), (0x01, "s", "S"), (0x02, "d", "D"), (0x03, "f", "F"), (0x04, "h", "H"), (0x05, "g", "G"),
            (0x06, "z", "Z"), (0x07, "x", "X"), (0x08, "c", "C"), (0x09, "v", "V"), (0x0B, "b", "B"), (0x0C, "q", "Q"),
            (0x0D, "w", "W"), (0x0E, "e", "E"), (0x0F, "r", "R"), (0x10, "y", "Y"), (0x11, "t", "T"), (0x12, "1", "!"),
            (0x13, "2", "@"), (0x14, "3", "#"), (0x15, "4", "$"), (0x16, "6", "^"), (0x17, "5", "%"), (0x18, "=", "+"),
            (0x19, "9", "("), (0x1A, "7", "&"), (0x1B, "-", "_"), (0x1C, "8", "*"), (0x1D, "0", ")"), (0x1E, "]", "}"),
            (0x1F, "o", "O"), (0x20, "u", "U"), (0x21, "[", "{"), (0x22, "i", "I"), (0x23, "p", "P"), (0x25, "l", "L"),
            (0x26, "j", "J"), (0x27, "'", "\""), (0x28, "k", "K"), (0x29, ";", ":"), (0x2A, "\\", "|"), (0x2B, ",", "<"),
            (0x2C, "/", "?"), (0x2D, "n", "N"), (0x2E, "m", "M"), (0x2F, ".", ">"), (0x32, "`", "~"),
        ]
        return from { code, shift in rows.first { $0.0 == code }.map { shift ? $0.2 : $0.1 } }
    }()

    /// Why `value` cannot be typed, or nil. Reads the bytes in place and keeps nothing.
    public func untypable(_ value: SecretValue) -> Untypable? {
        guard value.count > 0 else { return .empty }
        guard value.count <= SecretEntryLimits.valueBytes else { return .tooLong }
        return value.withBytes { bytes -> Untypable? in
            var found: Untypable?
            for byte in bytes {
                let kind: Untypable? = byte >= 0x80 ? .nonASCII : byte < 0x20 || byte == 0x7F ? .control : table[byte] == nil ? .unmapped : nil
                // The worst class wins, in this order, so the message does not depend on where the character is.
                if let kind, rank(kind) > (found.map(rank) ?? -1) { found = kind }
            }
            return found
        }
    }
    private func rank(_ kind: Untypable) -> Int {
        switch kind {
        case .unmapped: return 0
        case .control: return 1
        case .nonASCII: return 2
        case .empty, .tooLong: return 3
        }
    }

    /// The stroke for one byte (nil: not typable). The typing loop asks one byte at a time and keeps no list of strokes,
    /// which would spell the value as key codes.
    public func stroke(_ byte: UInt8) -> Stroke? { table[byte] }
}

/// The person's actuation of 「입력」: their own click on it (the control bar's rule) or their own Return in this window.
/// 「취소」 and 「직접 하기」 take nothing from the person and need no such check. Pure: the panel passes what it read.
public enum SecretEntryActuation {
    public static func clickRefusal(isMouseUp: Bool, inPanel: Bool, ownMouseDown: Bool, inButton: Bool, clickCount: Int,
                                    ageSeconds: Double, sourcePid: Int64, userData: Int64, ownPid: Int64, syntheticTag: Int64) -> String? {
        // No poster is passed: a remote-desktop or any other posted click is refused (phase 2 brings the remote window).
        ControlBarClick.handBackRefusal(isMouseUp: isMouseUp, inBar: inPanel, ownMouseDown: ownMouseDown, inButton: inButton,
                                        clickCount: clickCount, ageSeconds: ageSeconds, sourcePid: sourcePid, userData: userData,
                                        ownPid: ownPid, syntheticTag: syntheticTag, poster: nil)
    }
    public static func returnRefusal(isKeyDown: Bool, inPanel: Bool, repeated: Bool, ageSeconds: Double, sourcePid: Int64,
                                     userData: Int64, syntheticTag: Int64) -> String? {
        guard isKeyDown, inPanel else { return "not-a-panel-key" }
        guard !repeated else { return "repeated-key" }
        guard ageSeconds >= 0, ageSeconds <= ControlBarClick.freshSeconds else { return "stale-event" }
        guard userData != syntheticTag else { return "engine-event" }
        return keyAccepted(sourcePid: sourcePid, userData: userData, syntheticTag: syntheticTag) ? nil : "posted-event"
    }
    /// A key event the panel lets reach its field: this Mac's keyboard (no posting process), never the engine's own.
    /// Paste is the person's own ⌘V, so a password manager's copied value goes in; a program that posts keys does not.
    public static func keyAccepted(sourcePid: Int64, userData: Int64, syntheticTag: Int64) -> Bool {
        sourcePid == 0 && userData != syntheticTag
    }
}

/// When the window takes the keyboard and when 「입력」 counts. The person may be typing in another app when the window
/// appears: their keys must not land in it, and a Return meant for the other app must not press 「입력」. Times are seconds
/// of system uptime (NSEvent timestamps).
public enum SecretEntryFocus {
    /// The window becomes the key window by itself only when no input device was used for `idleBeforeKeyMs`; otherwise it
    /// shows without the keyboard and the person clicks into it.
    public static func takesKeyAtShow(idleSeconds: Double) -> Bool {
        idleSeconds.isFinite && idleSeconds >= Double(SecretEntryLimits.idleBeforeKeyMs) / 1000
    }
    /// 「입력」 (its button or Return) counts only when the window has been on screen `visibleBeforeEnterMs`, is not dropping
    /// keys (SecretEntryKeyGuard), and took at least one keystroke or paste of the person into what the field now holds.
    /// nil: it counts.
    public static func enterRefusal(now: Double, shownAt: Double, guarded: Bool, personInputs: Int) -> String? {
        guard now.isFinite, now - shownAt >= Double(SecretEntryLimits.visibleBeforeEnterMs) / 1000 else { return "too-soon" }
        guard !guarded else { return "guarded" }
        guard personInputs >= 1 else { return "no-person-input" }
        return nil
    }
    /// A key press that would put a character in the field (letters, digits, symbols, space). Return, Tab, Delete, Escape,
    /// arrows and function keys (control and private-use characters) and shortcuts are not.
    public static func printable(characters: String?, command: Bool) -> Bool {
        guard !command, let characters, !characters.isEmpty else { return false }
        return characters.unicodeScalars.contains { scalar in
            ![.control, .format, .privateUse, .unassigned, .surrogate, .lineSeparator, .paragraphSeparator]
                .contains(scalar.properties.generalCategory)
        }
    }
}

/// Which keys the window drops. Only when it took the keyboard by itself (shown while the person was idle) does it drop
/// keys, for `ignoreAfterKeyMs`, and every dropped key press starts that time again: a person still typing elsewhere never
/// lands in the window in the middle of a word, and their Return never presses 「입력」. The person's own click into the
/// window, also when they come back from a password manager, ends it: from then on their keys are for the window.
/// The window empties the field whenever a character key was dropped, so what it holds is never the end of a value.
public struct SecretEntryKeyGuard: Equatable, Sendable {
    /// Keys made before this uptime are dropped; nil: none are.
    public private(set) var until: Double?
    public init() {}
    static var seconds: Double { Double(SecretEntryLimits.ignoreAfterKeyMs) / 1000 }
    /// The window became the key window: by itself (no drop after the person's own click into it).
    public mutating func becameKey(at time: Double, byPersonClick: Bool) { until = byPersonClick ? nil : time + Self.seconds }
    /// The person clicked into the window (already the key window or not).
    public mutating func personClicked() { until = nil }
    /// Whether a key event made at `eventTime` reaches the window. A dropped key press starts the second again.
    public mutating func admits(eventTime: Double, isKeyDown: Bool) -> Bool {
        guard let until else { return true }
        guard eventTime.isFinite else { return false }
        if eventTime >= until { self.until = nil; return true }
        if isKeyDown { self.until = max(until, eventTime + Self.seconds) }
        return false
    }
    /// Still dropping keys at `time`.
    public func guarded(at time: Double) -> Bool { until.map { time < $0 } ?? false }
}

/// Where the value goes, as Control reads it itself. A field inside a web page goes to that page's origin, which the window
/// shows in place of anything the app says about itself.
public enum SecretEntryDestination {
    /// Browsers: their password fields are web content, so a field of theirs outside any web area is refused.
    static let browserPrefixes = ["com.apple.safari", "com.google.chrome", "org.chromium.", "com.microsoft.edgemac", "com.brave.browser",
        "company.thebrowser.", "com.operasoftware.", "com.vivaldi.", "org.mozilla.", "com.kagi.kagimacos", "app.zen-browser.",
        "com.duckduckgo.macos.browser", "org.torproject.", "com.openai.atlas", "ai.perplexity.comet"]
    public static func isBrowser(bundleId: String) -> Bool { member(bundleId, of: browserPrefixes) }
    /// `id` is one of `families`: an entry ending in "." is a prefix; any other is that ID or one below it (…chrome.beta).
    static func member(_ id: String, of families: [String]) -> Bool {
        let id = id.lowercased()
        return families.contains { $0.hasSuffix(".") ? id.hasPrefix($0) : id == $0 || id.hasPrefix($0 + ".") }
    }
    /// Names that are never a public site: a single label (`intranet`, `router`) or one of these last labels (localhost,
    /// mDNS .local, home.arpa and other .arpa, and the usual private or reserved names).
    static let privateLastLabels: Set<String> = ["localhost", "local", "arpa", "internal", "lan", "localdomain", "home", "corp",
        "intranet", "private", "test", "invalid", "example"]
    /// The origin (`https://host[:port]`) of the web page a field is in, or nil (refused:unverified-destination): only https
    /// on a public-looking ASCII name. Refused: an unreadable address; http: (anyone on the network path can change the
    /// page), file:, data:, blob:, about: and every other scheme; a single-label host; localhost, *.local, *.home.arpa and
    /// the other private names; an IP literal (IPv6 in brackets, or a host whose last label is a number, as a browser
    /// parses 127.1 or 2130706433 as IPv4); a non-ASCII host (a browser serializes IDN hosts as xn--).
    public static func origin(_ url: String?) -> String? {
        guard let url, !url.isEmpty, url.utf8.count <= 8192 else { return nil }
        let text = url.lowercased()
        let scheme = "https"
        guard text.hasPrefix("https://") else { return nil }
        let authority = text.dropFirst(scheme.count + 3).prefix { !"/?#\\".contains($0) }
        // user:password@ is not part of the origin.
        let hostPort = authority.split(separator: "@", omittingEmptySubsequences: false).last.map(String.init) ?? ""
        guard !hostPort.isEmpty, !hostPort.hasPrefix("[") else { return nil }
        var host = hostPort, port = ""
        if let colon = hostPort.lastIndex(of: ":") {
            host = String(hostPort[..<colon]); port = String(hostPort[hostPort.index(after: colon)...])
            guard port.isEmpty || port.count <= 5 && port.allSatisfy({ $0.isASCII && $0.isNumber }) && (Int(port) ?? 0) > 0
                    && (Int(port) ?? 0) <= 65_535 else { return nil }
        }
        if host.hasSuffix(".") { host.removeLast() }
        guard !host.isEmpty, host.utf8.count <= 253,
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "." || $0 == "_") }) else { return nil }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, labels.allSatisfy({ (1...63).contains($0.count) }), let last = labels.last else { return nil }
        let numeric = last.allSatisfy { $0.isNumber } || last.hasPrefix("0x") && last.dropFirst(2).allSatisfy { $0.isHexDigit }
        guard !numeric, !privateLastLabels.contains(String(last)) else { return nil }
        return scheme + "://" + host + (port.isEmpty || port == "443" ? "" : ":" + port)
    }
}

/// Who signed the target app, as the person reads it (Control's own reading of the code signature, not the app's claim).
public enum SecretEntrySigner {
    /// What the signature's certificate chain is, read with code requirements: Apple's own code (`anchor apple`), a Mac App
    /// Store app (leaf 1.2.840.113635.100.6.1.9), a Developer ID app (leaf …6.1.13 under the …6.2.6 intermediate), a
    /// development build (leaf …6.1.12: Apple Development, Mac Developer), or anything else (ad hoc, unsigned, other).
    public enum Kind: Equatable, Sendable { case apple, appStore, developerID, development, other }
    public static let appleRequirement = "anchor apple"
    public static let appStoreRequirement = "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.9] exists"
    public static let developerIDRequirement = "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
        + " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    public static let developmentRequirement = "certificate leaf[field.1.2.840.113635.100.6.1.12] exists"
    /// Apple notarized it (a stapled ticket, or the one this Mac recorded when it first checked the app).
    public static let notarizedRequirement = "notarized"
    /// The first kind the signature satisfies, in this order (a development leaf is never taken for anything else).
    public static func kind(satisfies: (String) -> Bool) -> Kind {
        if satisfies(appleRequirement) { return .apple }
        if satisfies(developmentRequirement) { return .development }
        if satisfies(appStoreRequirement) { return .appStore }
        if satisfies(developerIDRequirement) { return .developerID }
        return .other
    }
    /// A Developer ID app's own field must also be notarized; a web page is judged by its origin, and Apple and Mac App
    /// Store code is reviewed by Apple.
    public static func needsNotarization(_ kind: Kind, webPage: Bool) -> Bool { kind == .developerID && !webPage }
    /// "Apple", "Mac App Store · 팀 TEAM", or the Developer ID developer with the team ("Google LLC (TEAM) · Developer ID").
    /// nil refuses (refused:untrusted-signer): a development build, ad hoc or unsigned code, or no team ID.
    public static func display(kind: Kind, teamId: String, certificateSummary: String?) -> String? {
        switch kind {
        case .apple: return "Apple"
        case .development, .other: return nil
        case .appStore, .developerID: break
        }
        guard teamId.count == 10, teamId.allSatisfy({ $0.isASCII && ($0.isUppercase || $0.isNumber) }) else { return nil }
        if kind == .appStore { return "Mac App Store · 팀 " + teamId }
        let prefix = "Developer ID Application: "
        if let summary = certificateSummary, summary.hasPrefix(prefix) {
            var name = String(summary.dropFirst(prefix.count))
            if name.hasSuffix(" (" + teamId + ")") { name.removeLast(teamId.count + 3) }
            if let clean = SecretEntryText.displayed(name, limit: 60) { return clean + " (" + teamId + ") · Developer ID" }
        }
        return "팀 " + teamId + " · Developer ID"
    }
}

/// What lets another program into a browser's pages without launch switches: its own developer tools or an extension's
/// page open in it, and the setting that lets Apple Events (osascript) run JavaScript in its pages. Any of them refuses
/// (refused:automated-target). These are cheap blocks, not a boundary: an AI that can run programs on this Mac can prepare
/// a page in other ways, exactly as it could for a person typing into that page themselves.
public enum SecretEntryInstrumentation {
    static let inspectorPrefixes = ["devtools:", "chrome-devtools:", "chrome-extension:", "extension:", "moz-extension:",
        "safari-web-extension:", "inspector-resource:", "about:devtools", "chrome://devtools", "edge://devtools"]
    /// The address of a developer tools page (Chromium, Firefox, Safari's Web Inspector) or of an extension's own page.
    public static func inspectorAddress(_ address: String) -> Bool {
        let text = address.trimmingCharacters(in: .whitespaces).lowercased()
        return inspectorPrefixes.contains { text.hasPrefix($0) } || text.contains("webinspectorui.framework")
    }
    static let inspectorTitles = ["devtools", "developer tools", "web inspector", "개발자 도구", "웹 속성"]
    /// A window titled as developer tools (an undocked DevTools or Web Inspector window). Only ever refuses more.
    public static func inspectorTitle(_ title: String) -> Bool {
        let text = title.trimmingCharacters(in: .whitespaces).lowercased()
        return inspectorTitles.contains { text.hasPrefix($0) }
    }
    /// The browser's user data directory under ~/Library/Application Support (Chrome, Chromium, Edge, Brave channels).
    public static func chromiumDataDirectory(bundleId: String) -> String? {
        let known: [String: String] = ["com.google.chrome": "Google/Chrome", "com.google.chrome.beta": "Google/Chrome Beta",
            "com.google.chrome.dev": "Google/Chrome Dev", "com.google.chrome.canary": "Google/Chrome Canary",
            "org.chromium.chromium": "Chromium", "com.microsoft.edgemac": "Microsoft Edge",
            "com.microsoft.edgemac.beta": "Microsoft Edge Beta", "com.microsoft.edgemac.dev": "Microsoft Edge Dev",
            "com.microsoft.edgemac.canary": "Microsoft Edge Canary", "com.brave.browser": "BraveSoftware/Brave-Browser",
            "com.brave.browser.beta": "BraveSoftware/Brave-Browser-Beta", "com.brave.browser.nightly": "BraveSoftware/Brave-Browser-Nightly"]
        return known[bundleId.lowercased()]
    }
    /// The `--user-data-dir` the browser was started with (the last one counts), if any.
    public static func userDataDirectory(arguments: [String]) -> String? {
        arguments.dropFirst().reversed().lazy.compactMap { argument -> String? in
            let name = argument.drop { $0 == "-" }
            guard argument.hasPrefix("-"), name.lowercased().hasPrefix("user-data-dir=") else { return nil }
            let value = String(name.dropFirst("user-data-dir=".count))
            return value.isEmpty ? nil : value
        }.first
    }
    /// A profile folder in a Chromium user data directory.
    public static func isProfileDirectory(_ name: String) -> Bool {
        name == "Default" || name == "Guest Profile" || name.hasPrefix("Profile ") && name.count <= 20
    }
    /// A profile's Preferences (parsed JSON) say Apple Events may run JavaScript in its pages
    /// (View > Developer > Allow JavaScript from Apple Events). Only a stored true refuses.
    public static func allowsAppleEventJavaScript(preferences: Any) -> Bool {
        guard let root = preferences as? [String: Any], let browser = root["browser"] as? [String: Any] else { return false }
        return (browser["allow_javascript_apple_events"] as? Bool) == true
    }
    /// Safari's setting (Settings > Developer > Allow JavaScript from Apple Events), read from these domains.
    public static let safariDomains = ["com.apple.Safari", "com.apple.Safari.SandboxBroker", "com.apple.SafariTechnologyPreview"]
    public static let safariAppleEventsKey = "AllowJavaScriptFromAppleEvents"
    public static func isSafari(bundleId: String) -> Bool { ["com.apple.safari", "com.apple.safaritechnologypreview"].contains(bundleId.lowercased()) }
}

/// Launch arguments that let another program into the app (Chromium, Electron, Node and Firefox switches). A browser or
/// Electron app started with them can be driven or read by whoever holds the debugging channel, the field included.
public enum SecretEntryLaunch {
    static let automationSwitches: Set<String> = ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address",
        "remote-debugging-targets", "remote-debugging-socket-name", "remote-allow-origins", "remote-debugging", "enable-automation",
        "headless", "inspect", "inspect-brk", "inspect-port", "inspect-wait", "inspect-publish-uid", "marionette",
        "start-debugger-server", "load-extension", "disable-extensions-except", "auto-open-devtools-for-tabs"]
    /// `arguments` is the whole argv (the first is the program). A switch is `-name` or `--name`, alone or `=value`; any
    /// spelling in any position counts (also after `--`), so more is refused rather than less.
    public static func automated(arguments: [String]) -> Bool {
        arguments.dropFirst().contains { argument in
            guard argument.hasPrefix("-") else { return false }
            let name = argument.drop { $0 == "-" }.prefix { $0 != "=" }.lowercased()
            return automationSwitches.contains(name)
        }
    }
    /// Whether `pid` runs under `ancestor` (its parent, its parent's parent …, at most 64 steps), or nil when a parent
    /// cannot be read (the caller refuses then). `parent` reads one step (ProcessGeneration.parent).
    public static func descends(_ pid: Int32, from ancestor: Int32, parent: (Int32) -> Int32?) -> Bool? {
        guard ancestor > 1 else { return false }
        var current = pid
        for _ in 0..<64 {
            if current == ancestor { return true }
            if current <= 1 { return false }
            guard let next = parent(current), next != current else { return nil }
            current = next
        }
        return nil
    }
}

/// Typing is paced: before the next key, the field must show the previous one. Control reads only what the field reports
/// about itself (its character count — a password field reports bullets — and its insertion point), never the value.
public enum SecretEntryPacing {
    public struct Mark: Equatable, Sendable {
        public var count: Int?
        public var caret: Int?
        public var selected: Int?
        public init(count: Int? = nil, caret: Int? = nil, selected: Int? = nil) { self.count = count; self.caret = caret; self.selected = selected }
    }
    public enum Verdict: Equatable, Sendable { case done, wait, mismatch }
    /// Keys can be confirmed only in a field that reports a count or a caret, with nothing selected in it.
    public static func confirmable(_ base: Mark) -> Bool { (base.count != nil || base.caret != nil) && (base.selected ?? 0) == 0 }
    /// After `typed` keys: done when every reading the base had has moved by exactly `typed`; mismatch when one moved
    /// further, went back past the previous key, or text became selected; wait otherwise (the caller's deadline turns a
    /// wait that never ends into a stop).
    public static func judge(base: Mark, now: Mark, typed: Int) -> Verdict {
        if let selected = now.selected, selected != 0 { return .mismatch }
        var pending = false
        for (before, after) in [(base.count, now.count), (base.caret, now.caret)] {
            guard let before else { continue }
            guard let after else { pending = true; continue }
            if after == before + typed { continue }
            if after > before + typed || after < before + typed - 1 { return .mismatch }
            pending = true
        }
        return pending ? .wait : .done
    }
}

/// The person's own paste of a password manager's copied value: after it goes into the window, the copy is cleared from
/// the general pasteboard (other programs on this Mac can read it). Clearing is the only pasteboard write; nothing is
/// ever written to it.
public enum SecretEntryClipboard {
    public static let concealedType = "org.nspasteboard.ConcealedType"
    public static let sourceType = "org.nspasteboard.source"
    static let passwordManagers = ["com.1password.", "com.agilebits.", "com.bitwarden.", "com.lastpass.", "com.dashlane.",
        "org.keepassxc.", "com.apple.passwords", "com.apple.keychainaccess", "com.callpod.", "com.nordsec.", "com.roboform.",
        "in.sinew.enpass", "com.proton.pass", "me.proton.pass", "com.keepersecurity."]
    /// What the pasteboard says about itself (its types and the nspasteboard.org source marker), never its contents.
    public static func fromPasswordManager(types: [String], source: String?) -> Bool {
        if types.contains(concealedType) { return true }
        guard let source, !source.isEmpty else { return false }
        return SecretEntryDestination.member(source, of: passwordManagers)
    }
    /// Clear only what the person just pasted from a password manager, and only while nothing new was copied since.
    public static func shouldClear(changeCountAtPaste: Int, changeCountNow: Int, fromPasswordManager: Bool) -> Bool {
        fromPasswordManager && changeCountAtPaste == changeCountNow
    }
}

/// What the window shows about where the value goes. `origin` and `signer` are Control's own readings (the web page's
/// address, the app's code signature); `appName` and `windowTitle` are what the app says about itself, cleaned for display
/// (SecretEntryText.displayed) and labelled as its own claim.
public struct SecretEntryDestinationView: Equatable, Sendable {
    public let origin: String?
    public let signer: String
    public let appName: String?
    public let windowTitle: String?
    public init(origin: String?, signer: String, appName: String?, windowTitle: String?) {
        self.origin = origin; self.signer = signer; self.appName = appName; self.windowTitle = windowTitle
    }
    /// The receiver the window names, from Control's own readings only: the web origin, or the app's signer. The app's
    /// name is never part of it (it is the app's claim and shown only as such).
    public var receiver: String { origin ?? signer + " 서명 앱" }
}

/// The panel's words (Korean UI). None of them carries the value, its length or a character of it.
public enum SecretEntryText {
    public static let title = "암호 입력"
    public static let enter = "입력"
    public static let cancel = "취소"
    public static let direct = "직접 하기"
    public static let submitToggle = "입력하고 제출(Return까지)"
    public static let fieldPlaceholder = "암호"
    public static let destinationLabel = "받는 곳"
    /// The window's note: Control sends the AI the result only, and where the value goes. It does not promise more: an AI
    /// that prepared that page or app beforehand can read the value there, as when the person types into it themselves.
    public static func note(_ view: SecretEntryDestinationView) -> String {
        "Control은 AI에게 결과만 보냅니다. 이 값은 \(view.receiver)에 입력됩니다 — AI가 그 \(view.origin == nil ? "앱을" : "페이지를") 미리 조작했다면 거기서 읽힐 수 있습니다."
    }
    public static func signer(_ view: SecretEntryDestinationView) -> String { "앱 서명(Control이 확인): \(view.signer)" }
    /// The app's own words about itself, labelled so (nil when it says nothing).
    public static func claim(_ view: SecretEntryDestinationView) -> String? {
        let parts = [view.appName.map { "이름 「\($0)」" }, view.windowTitle.map { "창 「\($0)」" }].compactMap { $0 }
        return parts.isEmpty ? nil : "앱이 스스로 밝힌 것(확인 안 됨): " + parts.joined(separator: " · ")
    }
    public static let clipboard = "복사한 글은 이 Mac의 다른 프로그램도 읽을 수 있습니다. 암호 관리자에서 복사해 붙여 넣으면 Control이 클립보드에서 지웁니다."
    /// The AI's reason, cleaned the same way as the app's words (the request already refuses control and format characters).
    public static func purpose(_ text: String) -> String {
        "AI가 요청한 이유(AI가 쓴 글): \(displayed(text, limit: SecretEntryLimits.purposeCharacters) ?? "")"
    }
    public static let notHardware = "이 창에는 이 Mac의 키보드로만 입력합니다. 다른 프로그램이 보낸 입력은 받지 않았습니다."
    public static let changedByOther = "다른 프로그램이 이 칸을 바꿔서 비웠습니다. 다시 입력하세요."
    public static let clickRefused = "사람의 클릭으로 확인되지 않아 입력하지 않았습니다. 이 Mac에서 직접 눌러 주세요."
    public static let clickToType = "다른 곳에서 입력하던 중이라 이 창이 키보드를 가져오지 않았습니다. 암호 칸을 눌러 입력하세요."
    public static let tooSoon = "창이 방금 키보드를 받았습니다. 1초 뒤에 입력하세요."
    /// A character key was dropped while the window had just taken the keyboard: the field was emptied.
    public static let droppedKeys = "처음 1초 동안 친 글자는 버렸습니다. 다시 입력하세요."
    public static let enterNotYet = "이 창의 칸에 암호를 입력하거나 붙여 넣은 뒤 「입력」을 누르세요."
    public static func untypable(_ kind: SecretEntryKeys.Untypable) -> String {
        switch kind {
        case .empty: return "입력한 값이 없습니다."
        case .tooLong: return "너무 깁니다(영문 기준 \(SecretEntryLimits.valueBytes)자까지). 「직접 하기」로 넣어 주세요."
        case .nonASCII: return "한글 등 영문 자판에 없는 글자는 칠 수 없습니다. 값을 지웠습니다 — 「직접 하기」로 넣어 주세요."
        case .control: return "줄바꿈·탭 같은 제어 문자는 칠 수 없습니다. 값을 지웠습니다 — 다시 입력하세요."
        case .unmapped: return "지금 자판으로 칠 수 없는 기호가 있습니다. 값을 지웠습니다 — 「직접 하기」로 넣어 주세요."
        }
    }
    /// What an app says about itself (its name, its window title), made safe to show: no control or format characters
    /// (bidi overrides, zero-width marks), no line or paragraph separators, private-use or unassigned characters; at most two
    /// combining marks on one character; every run of whitespace one space; at most `limit` characters. nil when empty.
    public static func displayed(_ text: String, limit: Int) -> String? {
        var scalars = String.UnicodeScalarView()
        var marks = 0, space = false
        for scalar in text.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator, .spaceSeparator:
                space = true; marks = 0
            case .format, .privateUse, .unassigned, .surrogate:
                continue
            case .nonspacingMark, .enclosingMark, .spacingMark:
                guard !scalars.isEmpty, !space, marks < 2 else { continue }
                marks += 1; scalars.append(scalar)
            default:
                if space, !scalars.isEmpty { scalars.append(" ") }
                space = false; marks = 0; scalars.append(scalar)
            }
        }
        let line = String(scalars)
        guard !line.isEmpty, limit > 0 else { return nil }
        return line.count > limit ? String(line.prefix(limit)) + "…" : line
    }
}
