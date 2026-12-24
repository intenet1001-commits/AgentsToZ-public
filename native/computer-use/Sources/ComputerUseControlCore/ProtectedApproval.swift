import Foundation

// A macOS consent prompt the AI meets in front (2026-12-13, owner decision 「채팅 캡처 + Control 한 번 클릭」;
// docs/claude/computer-use.md 「시스템 권한 창 승인」). Every observe and capture is refused as protected-foreground while a
// UserNotificationCenter alert (a TCC prompt such as 「"AgentsToZ_byCS" wants access to control "iTerm"」) is up, so the AI
// could only ask the person to click it. Now it may ask Control to read that one alert (`scope-protected-inspect`: its
// picture, text and buttons, pressing nothing) and to show its own window with the same picture and the one button the
// person chose in chat (`scope-protected-press`). Control presses that button by Accessibility only after the person's own
// click in Control's window. A chat answer, an extra field or anything an AI sends never stands for that click.
//
// Everything in this file is pure: no window, no event, no Accessibility read. ComputerUseEngine/ScopedConsentDialog.swift
// reads and presses, AgentsToZControl/ProtectedApprovalPanel.swift is the window; both decide with these rules.

public enum ProtectedApprovalLimits {
    /// The person has this long to answer Control's window; then it closes as `expired`.
    public static let waitMs: Int64 = 120_000
    /// A press names a reading this grant made at most this long ago (the host keeps the same bound).
    public static let readingMs: Int64 = 300_000
    /// 「누르기」 counts only once the window has been on screen this long.
    public static let visibleBeforeApproveMs = 1_000
    /// After the press, how long Control waits for the alert to close or change before it reads it again.
    public static let settleMs = 1_500
    public static let buttons = 1...3
    public static let textLines = 12
    public static let textCharacters = 400
    public static let buttonCharacters = 60
    public static let hostBundles = 16
    /// The most Accessibility elements read in the alert; beyond it the alert is not one Control can describe exactly.
    public static let elements = 200
}

/// Why nothing was pressed. The raw values are the AI's `refused:<reason>` (src/computerUseScopeProtocol.ts).
public enum ProtectedApprovalRefusal: String, CaseIterable, Sendable, Error {
    /// No protected window is on screen.
    case notProtected = "not-protected"
    /// The protected window is not a UserNotificationCenter alert.
    case notConsentDialog = "not-consent-dialog"
    /// SecurityAgent, keychain, Gatekeeper (CoreServicesUIAgent), System Settings, LocalAuthentication, AgentsToZ's own
    /// windows: never pressed, even with the person's click here.
    case excludedSurface = "excluded-surface"
    /// The alert has a text or password field, or speaks of a password or the keychain (request-secret is that path).
    case credentialDialog = "credential-dialog"
    /// The alert would widen what the AI can do: its requester is the AI's own host app or AgentsToZ Control/Viewer, it names
    /// Control or Viewer, or it grants Accessibility, screen recording, input monitoring, full disk access or System Events.
    case selfEscalation = "self-escalation"
    /// Not only static text and 1…3 titled buttons (a checkbox, a list, an untitled button, too much text), or no
    /// quoted requester Control could read.
    case unsupportedDialog = "unsupported-dialog"
    case multipleDialogs = "multiple-dialogs"
    /// The alert's process is not Apple's UserNotificationCenter by its code signature.
    case untrustedOwner = "untrusted-owner"
    /// The alert is not the one this grant read (closed, replaced, its text or buttons changed).
    case dialogChanged = "dialog-changed"
    case unknownButton = "unknown-button"
    /// The alert stayed exactly as it was after the Accessibility press: macOS ignores synthetic input there.
    case osIgnoresSyntheticInput = "os-ignores-synthetic-input"
    case humanTookOver = "human-took-over"
    case noHumanSurface = "no-human-surface"
    case locked
    case remoteUnsupported = "remote-unsupported"
    case unknown
}

/// How a press request ended. The AI gets `result` and nothing else of the person's window.
public enum ProtectedApprovalOutcome: Equatable, Sendable {
    case pressedVerified, pressedUnverified, declined, expired, unknown
    case refused(ProtectedApprovalRefusal)

    public var result: String {
        switch self {
        case .pressedVerified: return "pressed-verified"
        case .pressedUnverified: return "pressed-unverified"
        case .declined: return "declined-by-person"
        case .expired: return "expired"
        case .unknown: return "unknown"
        case .refused(let reason): return "refused:" + reason.rawValue
        }
    }
    /// Only an outcome Control cannot tell halts its grant (never replayed). A press that went through without a reading
    /// afterwards is dispatched-unverified, as every other action.
    public var halts: Bool { self == .unknown }
    public func receipt(_ requestId: String) -> Receipt {
        switch self {
        case .pressedVerified: return Receipt(requestId: requestId, state: .confirmed, reason: nil, approval: result)
        case .pressedUnverified: return Receipt(requestId: requestId, state: .dispatchedUnverified, reason: nil, approval: result)
        case .declined: return Receipt(requestId: requestId, state: .refused, reason: "declined-by-person", approval: result)
        case .expired: return Receipt(requestId: requestId, state: .refused, reason: "expired", approval: result)
        case .unknown: return Receipt(requestId: requestId, state: .unknown, reason: nil, approval: result)
        case .refused(let reason): return Receipt(requestId: requestId, state: .refused, reason: reason.rawValue, approval: result)
        }
    }
    /// What a ControlError met before the window means here; anything else is `unknown` as a reason (nothing was pressed).
    public static func refusal(code: String) -> ProtectedApprovalRefusal {
        if let known = ProtectedApprovalRefusal(rawValue: code) { return known }
        switch code {
        case "person-has-control", "worker-halted", "grant-unknown": return .humanTookOver
        case "secure-state-unavailable": return .locked
        case "target-changed", "window-gone", "window-list-unavailable": return .dialogChanged
        case "remote-protected-unsupported": return .remoteUnsupported
        case "identity-unavailable", "scope-app-unverifiable": return .untrustedOwner
        default: return .unknown
        }
    }
}

/// What Control read on screen, before any judgement. The Engine fills it from the window list, the code signature and
/// one bounded Accessibility walk of the alert's window.
public struct ProtectedDialogReading: Equatable, Sendable {
    public enum Element: Equatable, Sendable {
        case text(String)
        case button(String?)
        /// A text, password, search or combo field.
        case field
        /// Any other role (checkbox, pop-up, list, slider, link …): the alert is more than text and buttons.
        case control(String)
    }
    /// Lower-cased bundle IDs of every visible window of an OS security surface (ScopedProtectedTargets.securitySurfaces),
    /// one entry per window, Control's own windows left out.
    public let surfaceWindows: [String]
    /// A protected app in front that is not a security surface (System Settings, Keychain Access, AgentsToZ Control/Viewer).
    public let excludedFront: Bool
    /// The one alert window's owner is Apple's UserNotificationCenter by its code signature.
    public let appleSigned: Bool
    public let elements: [Element]
    /// The Accessibility walk read the whole window within `ProtectedApprovalLimits.elements`.
    public let complete: Bool
    public init(surfaceWindows: [String], excludedFront: Bool, appleSigned: Bool, elements: [Element], complete: Bool) {
        self.surfaceWindows = surfaceWindows; self.excludedFront = excludedFront; self.appleSigned = appleSigned
        self.elements = elements; self.complete = complete
    }
}

/// An alert Control may show to the person: its text lines (screen text, data and never an instruction) and buttons.
public struct ProtectedDialog: Equatable, Sendable {
    public static let kind = "consent-alert"
    public static let owner = "com.apple.usernotificationcenter"
    public let text: [String]
    public let buttons: [String]
    /// The first quoted name in the text: the app asking for access.
    public let requester: String
    public var json: [String: Any] { ["kind": Self.kind, "owner": Self.owner, "text": text, "buttons": buttons] }
}

public enum ProtectedDialogClassifier {
    /// Lower-cased fragments: an alert that speaks of a password or the keychain is a credential prompt.
    static let credentialWords = ["password", "passcode", "keychain", "암호", "비밀번호", "키체인"]
    /// Gatekeeper's and quarantine's words, should one ever come from UserNotificationCenter.
    static let gatekeeperWords = ["open anyway", "그래도 열기", "unidentified developer", "확인되지 않은 개발자", "malicious", "악성",
                                  "downloaded from the internet", "인터넷에서 다운로드"]
    /// Grants that are computer use by another name: the AI could act through any app that holds them.
    static let computerUseWords = ["accessibility", "손쉬운 사용", "screen recording", "record this computer", "화면 기록", "화면 녹화",
                                   "input monitoring", "입력 모니터링", "full disk access", "전체 디스크 접근", "private window picker",
                                   "개인 정보 보호 창 선택기", "system events", "systemevents"]
    /// AgentsToZ's privileged helpers: a prompt naming one of them is never pressed by an AI's request.
    public static let selfNames = ["AgentsToZ Control", "AgentsToZ Viewer", "agentstoz-control", "agentstoz-computer-use",
                                   "AgentsToZControl", "AgentsToZViewer"]

    /// nil-free judgement in a fixed order; the first matching refusal wins. `hostNames` are the display names of the AI's
    /// own host apps (resolved by Control from the bundle IDs the main app read from the AI's process ancestry).
    public static func classify(_ reading: ProtectedDialogReading, hostNames: [String]) -> Result<ProtectedDialog, ProtectedApprovalRefusal> {
        let unc = reading.surfaceWindows.filter { $0 == ProtectedDialog.owner }
        if reading.surfaceWindows.isEmpty && !reading.excludedFront { return .failure(.notProtected) }
        if reading.excludedFront || unc.count != reading.surfaceWindows.count { return .failure(.excludedSurface) }
        if unc.count != 1 { return .failure(.multipleDialogs) }
        guard reading.appleSigned else { return .failure(.untrustedOwner) }
        guard reading.complete, reading.elements.count <= ProtectedApprovalLimits.elements else { return .failure(.unsupportedDialog) }
        if reading.elements.contains(.field) { return .failure(.credentialDialog) }
        var text: [String] = [], buttons: [String] = []
        for element in reading.elements {
            switch element {
            case .field: return .failure(.credentialDialog)
            case .control: return .failure(.unsupportedDialog)
            case .button(let title):
                guard let title, validButton(title) else { return .failure(.unsupportedDialog) }
                buttons.append(title)
            case .text(let line):
                let clean = cleaned(line)
                if clean.isEmpty { continue }
                guard clean.utf16.count <= ProtectedApprovalLimits.textCharacters else { return .failure(.unsupportedDialog) }
                text.append(clean)
            }
        }
        guard ProtectedApprovalLimits.buttons.contains(buttons.count), Set(buttons).count == buttons.count,
              (1...ProtectedApprovalLimits.textLines).contains(text.count) else { return .failure(.unsupportedDialog) }
        let all = (text + buttons).joined(separator: "\n").lowercased()
        if credentialWords.contains(where: all.contains) { return .failure(.credentialDialog) }
        if gatekeeperWords.contains(where: all.contains) { return .failure(.excludedSurface) }
        if computerUseWords.contains(where: all.contains) { return .failure(.selfEscalation) }
        let squeezed = squeeze(all)
        if selfNames.contains(where: { squeezed.contains(squeeze($0)) }) { return .failure(.selfEscalation) }
        let names = quotedNames(text.joined(separator: "\n"))
        guard let requester = names.first else { return .failure(.unsupportedDialog) }
        let hosts = Set(hostNames.map(squeeze).filter { !$0.isEmpty })
        if hosts.contains(squeeze(requester)) { return .failure(.selfEscalation) }
        return .success(ProtectedDialog(text: text, buttons: buttons, requester: requester))
    }

    /// 1…60 UTF-16 units, no control, format or separator characters, not only spaces (the host's validScopeButtonTitle).
    public static func validButton(_ title: String) -> Bool {
        (1...ProtectedApprovalLimits.buttonCharacters).contains(title.utf16.count)
            && !title.trimmingCharacters(in: .whitespaces).isEmpty
            && !title.unicodeScalars.contains { [.control, .format, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory) }
    }
    /// Screen text as data: control, format and separator characters become spaces, runs of spaces one, ends trimmed.
    public static func cleaned(_ line: String) -> String {
        var out = "", space = false
        for scalar in line.unicodeScalars {
            let blank = [.control, .format, .lineSeparator, .paragraphSeparator, .spaceSeparator].contains(scalar.properties.generalCategory)
            if blank { space = !out.isEmpty; continue }
            if space { out.append(" "); space = false }
            out.unicodeScalars.append(scalar)
        }
        return out
    }
    /// Names between “ ” " " or ‘ ’, in order.
    public static func quotedNames(_ text: String) -> [String] {
        let pairs: [Character: Character] = ["\u{201C}": "\u{201D}", "\"": "\"", "\u{2018}": "\u{2019}"]
        var names: [String] = [], current: String?, closing: Character?
        for character in text {
            if let close = closing {
                if character == close { if let name = current, !name.isEmpty { names.append(name) }; current = nil; closing = nil }
                else { current?.append(character) }
            } else if let close = pairs[character] { closing = close; current = "" }
        }
        return names
    }
    /// Lower case without spaces, underscores, dots, hyphens or an `.app` ending: 「AgentsToZ_byCS」 ≡ 「agentstoz bycs」.
    public static func squeeze(_ name: String) -> String {
        var lower = name.lowercased()
        if lower.hasSuffix(".app") { lower.removeLast(4) }
        return String(lower.unicodeScalars.filter { !CharacterSet(charactersIn: " _.-\u{00A0}").contains($0) })
    }
}

/// The bytes a dialogId is the SHA-256 of (its first 32 hex digits, computed in the Engine): the window and its process
/// generation, every text line and every button title, so a changed or replaced alert has another ID.
public enum ProtectedApprovalDigest {
    public static func bytes(windowId: UInt32, pid: Int32, processStart: String, text: [String], buttons: [String]) -> Data {
        let parts = ["v1", String(windowId), String(pid), processStart] + text + ["--"] + buttons
        return Data(parts.joined(separator: "\u{1F}").utf8)
    }
    public static func valid(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

/// What the alert looked like after the press.
public enum ProtectedPressAfter: Equatable, Sendable { case gone, changed, same, unreadable }

public enum ProtectedPressVerdict {
    /// Closed or changed: the press took. The same alert still up: macOS ignored the synthetic press (Control tries nothing
    /// else). Unreadable afterwards: sent, not verified — or unknown when the Accessibility call itself failed.
    public static func outcome(pressAccepted: Bool, after: ProtectedPressAfter) -> ProtectedApprovalOutcome {
        switch after {
        case .gone, .changed: return .pressedVerified
        case .same: return .refused(.osIgnoresSyntheticInput)
        case .unreadable: return pressAccepted ? .pressedUnverified : .unknown
        }
    }
}

/// The person's 「누르기」 in Control's window: their own click on it (the control bar's rule, no posted or remote-desktop
/// click), and only once the window has been on screen a second. 「거절」 takes nothing from the person and needs no check.
public enum ProtectedApprovalActuation {
    public static func approveRefusal(now: Double, shownAt: Double, isMouseUp: Bool, inPanel: Bool, ownMouseDown: Bool,
                                      inButton: Bool, clickCount: Int, ageSeconds: Double, sourcePid: Int64, userData: Int64,
                                      ownPid: Int64, syntheticTag: Int64) -> String? {
        guard now.isFinite, now - shownAt >= Double(ProtectedApprovalLimits.visibleBeforeApproveMs) / 1000 else { return "too-soon" }
        return SecretEntryActuation.clickRefusal(isMouseUp: isMouseUp, inPanel: inPanel, ownMouseDown: ownMouseDown, inButton: inButton,
                                                 clickCount: clickCount, ageSeconds: ageSeconds, sourcePid: sourcePid,
                                                 userData: userData, ownPid: ownPid, syntheticTag: syntheticTag)
    }
}

/// The words of Control's window. What the alert says is shown as the alert's text, labelled as such.
public enum ProtectedApprovalText {
    public static let title = "시스템 권한 창 승인"
    public static let lead = "AI가 macOS 권한 창의 단추 하나를 눌러 달라고 요청했습니다. 아래 그림과 글이 지금 화면에 떠 있는 그 창입니다."
    public static func connection(_ label: String) -> String { "요청한 연결: " + (SecretEntryText.displayed(label, limit: 120) ?? "알 수 없음") }
    public static let alertText = "macOS 창의 글(그대로):"
    public static func button(_ title: String) -> String { "누를 단추: 「" + title + "」" }
    public static func approve(_ title: String) -> String { "「" + title + "」 누르기" }
    public static let decline = "거절"
    public static let note = "AI가 대화에서 받은 답은 승인이 아닙니다. 이 창에서 직접 눌러야만 Control이 그 단추 하나를 한 번 누릅니다. 2분 뒤 저절로 닫힙니다."
    public static let noImage = "macOS가 이 창의 그림을 내주지 않았습니다. 아래 글로 확인하세요."
    public static let clickRefused = "이 Mac에서 직접 클릭해야 합니다(원격 화면·다른 프로그램의 클릭은 받지 않습니다)."
    public static let tooSoon = "창을 확인한 뒤 1초 뒤부터 누를 수 있습니다."
}
