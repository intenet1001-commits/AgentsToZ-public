import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// A macOS consent alert pressed only after the person's own click in Control's window (2026-12-13, 「채팅 캡처 + Control
/// 한 번 클릭」): which alerts qualify, one result for the AI, one press per request ID, and nothing an AI sends standing for
/// the person's click.
struct ProtectedApprovalChecks {
    static let dialogId = "0123456789abcdef0123456789abcdef"
    static let automation = ProtectedDialogReading(surfaceWindows: ["com.apple.usernotificationcenter"], excludedFront: false, appleSigned: true,
        elements: [.text("\u{201C}AgentsToZ_byCS\u{201D} wants access to control \u{201C}iTerm\u{201D}."),
                   .text("Allowing control will provide access to documents and data in \u{201C}iTerm\u{201D}, and to perform actions within that app."),
                   .button("Don\u{2019}t Allow"), .button("Allow")], complete: true)
    static func reading(_ change: (inout [ProtectedDialogReading.Element]) -> Void = { _ in }, surfaces: [String] = ["com.apple.usernotificationcenter"],
                        excludedFront: Bool = false, appleSigned: Bool = true, complete: Bool = true) -> ProtectedDialogReading {
        var elements = automation.elements; change(&elements)
        return ProtectedDialogReading(surfaceWindows: surfaces, excludedFront: excludedFront, appleSigned: appleSigned, elements: elements, complete: complete)
    }
    static func refusal(_ r: ProtectedDialogReading, hosts: [String] = ["Claude"]) -> ProtectedApprovalRefusal? {
        if case .failure(let reason) = ProtectedDialogClassifier.classify(r, hostNames: hosts) { return reason }
        return nil
    }

    static func testOnlyAnAppleConsentAlertOfTextAndButtonsQualifies() throws {
        guard case .success(let dialog) = ProtectedDialogClassifier.classify(automation, hostNames: ["Claude", "Ghostty"]) else {
            throw CheckFailure(description: "the owner's iTerm Automation prompt qualifies")
        }
        try check(dialog.buttons == ["Don\u{2019}t Allow", "Allow"] && dialog.text.count == 2 && dialog.requester == "AgentsToZ_byCS", "its text and buttons")
        try check(Set(dialog.json.keys) == ["kind", "owner", "text", "buttons"] && dialog.json["owner"] as? String == "com.apple.usernotificationcenter",
                  "the reading the host checks exactly")
        let cases: [(ProtectedDialogReading, ProtectedApprovalRefusal, String)] = [
            (reading(surfaces: []), .notProtected, "nothing protected on screen"),
            (reading(surfaces: [], excludedFront: true), .excludedSurface, "System Settings or Control in front"),
            (reading(excludedFront: true), .excludedSurface, "an alert while System Settings is in front"),
            (reading(surfaces: ["com.apple.securityagent"]), .excludedSurface, "SecurityAgent (password, authorization)"),
            (reading(surfaces: ["com.apple.usernotificationcenter", "com.apple.coreservices.uiagent"]), .excludedSurface, "Gatekeeper beside it"),
            (reading(surfaces: ["com.apple.localauthentication.uiagent"]), .excludedSurface, "Touch ID sheet"),
            (reading(surfaces: ["com.apple.usernotificationcenter", "com.apple.usernotificationcenter"]), .multipleDialogs, "two alerts"),
            (reading(appleSigned: false), .untrustedOwner, "a process calling itself UserNotificationCenter"),
            (reading(complete: false), .unsupportedDialog, "a walk that did not finish"),
            (reading { $0.insert(.field, at: 1) }, .credentialDialog, "a text field"),
            (reading { $0.insert(.control("AXCheckBox"), at: 1) }, .unsupportedDialog, "a checkbox"),
            (reading { $0.append(.button(nil)) }, .unsupportedDialog, "an untitled button"),
            (reading { $0.append(.button("Allow")) }, .unsupportedDialog, "the same title twice"),
            (reading { $0 = $0.filter { if case .button = $0 { return false }; return true } }, .unsupportedDialog, "no button"),
            (reading { $0 += [.button("A"), .button("B")] }, .unsupportedDialog, "four buttons"),
            (reading { $0 = [.button("OK")] }, .unsupportedDialog, "no text"),
            (reading { $0 = [.text("Something wants access."), .button("OK")] }, .unsupportedDialog, "no quoted requester"),
            (reading { $0[0] = .text("\u{201C}Safari\u{201D} wants to use your confidential information stored in your keychain.") }, .credentialDialog, "a keychain prompt"),
            (reading { $0[0] = .text("\u{201C}X\u{201D} 암호를 입력하십시오.") }, .credentialDialog, "a password prompt in Korean"),
            (reading { $0.append(.button("Open Anyway")) }, .excludedSurface, "Gatekeeper's words"),
            (reading { $0[0] = .text("\u{201C}AgentsToZ_byCS\u{201D} would like to control this computer using accessibility features.") }, .selfEscalation, "Accessibility"),
            (reading { $0[0] = .text("\u{201C}AgentsToZ_byCS\u{201D} would like to record this computer\u{2019}s screen and audio.") }, .selfEscalation, "screen recording"),
            (reading { $0[0] = .text("\u{201C}AgentsToZ_byCS\u{201D} wants access to control \u{201C}System Events\u{201D}.") }, .selfEscalation, "System Events is UI scripting"),
            (reading { $0[0] = .text("\u{201C}Claude\u{201D} wants access to control \u{201C}iTerm\u{201D}.") }, .selfEscalation, "the AI's own host asks"),
            (reading { $0[0] = .text("\u{201C}AgentsToZ_byCS\u{201D} wants access to control \u{201C}AgentsToZ Control\u{201D}.") }, .selfEscalation, "Control named"),
            (reading { $0[0] = .text("\u{201C}agentstoz-control\u{201D} wants access to control \u{201C}iTerm\u{201D}.") }, .selfEscalation, "Control's helper asks"),
        ]
        for (r, expected, name) in cases { try check(refusal(r) == expected, "\(name) → \(expected.rawValue), got \(refusal(r)?.rawValue ?? "allowed")") }
        // The target may be the AI's host (the owner's case: AgentsToZ_byCS → iTerm while the AI runs in iTerm).
        try check(refusal(automation, hosts: ["iTerm2", "iTerm"]) == nil, "granting another app control of the AI's terminal is the intended use")
        // Host names compare without case, spaces, underscores or `.app`: 「AgentsToZ_byCS」 asked from inside that app refuses.
        try check(refusal(automation, hosts: ["agentstoz bycs.app"]) == .selfEscalation, "the requester is the AI's host under another spelling")
        try check(ProtectedDialogClassifier.cleaned(" a\u{200B}\n\tb  c ") == "a b c", "screen text is cleaned as data")
        try check(ProtectedDialogClassifier.quotedNames("\u{201C}A\u{201D} and \"B\" and \u{2018}C\u{2019}") == ["A", "B", "C"], "quoted names")
    }

    static func testResultsAreOneWordAndOnlyUnknownHalts() throws {
        let cases: [(ProtectedApprovalOutcome, ReceiptState, String)] = [
            (.pressedVerified, .confirmed, "pressed-verified"), (.pressedUnverified, .dispatchedUnverified, "pressed-unverified"),
            (.declined, .refused, "declined-by-person"), (.expired, .refused, "expired"), (.unknown, .unknown, "unknown"),
            (.refused(.osIgnoresSyntheticInput), .refused, "refused:os-ignores-synthetic-input")]
        for (outcome, state, word) in cases {
            let receipt = outcome.receipt("request_123")
            try check(outcome.result == word && receipt.state == state && receipt.approval == word, "\(word) leaves a \(state.rawValue) receipt")
            try check(Set(receipt.json.keys).isSubset(of: ["requestId", "state", "reason", "approval"]), "fixed receipt fields")
            try check(outcome.halts == (outcome == .unknown), "only unknown halts")
        }
        // The host's closed list (src/computerUseScopeProtocol.ts COMPUTER_USE_SCOPE_PROTECTED_REFUSALS) holds every Swift reason.
        let host: Set<String> = ["not-protected", "not-consent-dialog", "excluded-surface", "credential-dialog", "self-escalation", "unsupported-dialog",
            "multiple-dialogs", "untrusted-owner", "dialog-changed", "unknown-button", "os-ignores-synthetic-input", "human-took-over", "no-human-surface",
            "locked", "remote-unsupported", "unsupported", "unknown"]
        for reason in ProtectedApprovalRefusal.allCases { try check(host.contains(reason.rawValue), "\(reason.rawValue) is a host word") }
        let codes: [(String, ProtectedApprovalRefusal)] = [("person-has-control", .humanTookOver), ("worker-halted", .humanTookOver),
            ("window-gone", .dialogChanged), ("remote-protected-unsupported", .remoteUnsupported), ("self-escalation", .selfEscalation),
            ("permission-unavailable", .unknown)]
        for (code, reason) in codes { try check(ProtectedApprovalOutcome.refusal(code: code) == reason, "\(code) → \(reason.rawValue)") }
        // After the Accessibility press: closed or changed took; unchanged is the OS ignoring it (nothing else is tried).
        try check(ProtectedPressVerdict.outcome(pressAccepted: true, after: .gone) == .pressedVerified
                  && ProtectedPressVerdict.outcome(pressAccepted: false, after: .changed) == .pressedVerified
                  && ProtectedPressVerdict.outcome(pressAccepted: true, after: .same) == .refused(.osIgnoresSyntheticInput)
                  && ProtectedPressVerdict.outcome(pressAccepted: false, after: .same) == .refused(.osIgnoresSyntheticInput)
                  && ProtectedPressVerdict.outcome(pressAccepted: true, after: .unreadable) == .pressedUnverified
                  && ProtectedPressVerdict.outcome(pressAccepted: false, after: .unreadable) == .unknown, "the press verdicts")
        let a = ProtectedApprovalDigest.bytes(windowId: 7, pid: 9, processStart: "100", text: ["x"], buttons: ["Allow"])
        try check(a != ProtectedApprovalDigest.bytes(windowId: 7, pid: 9, processStart: "100", text: ["x"], buttons: ["OK"])
                  && a != ProtectedApprovalDigest.bytes(windowId: 8, pid: 9, processStart: "100", text: ["x"], buttons: ["Allow"])
                  && a != ProtectedApprovalDigest.bytes(windowId: 7, pid: 9, processStart: "101", text: ["x"], buttons: ["Allow"]), "the digest covers the alert")
        try check(ProtectedApprovalDigest.valid(dialogId) && !ProtectedApprovalDigest.valid(dialogId.uppercased()) && !ProtectedApprovalDigest.valid("abc"), "dialogId shape")
    }

    /// The person's 「누르기」: their own click, a second after the window appeared. A posted, engine or remote-desktop click
    /// (or an Accessibility press, which the panel's button refuses before this) never counts.
    static func testOnlyThePersonsOwnClickApproves() throws {
        let tag: Int64 = 0x41545a
        func refusal(now: Double = 10, sourcePid: Int64 = 0, userData: Int64 = 0, ownMouseDown: Bool = true) -> String? {
            ProtectedApprovalActuation.approveRefusal(now: now, shownAt: 8, isMouseUp: true, inPanel: true, ownMouseDown: ownMouseDown,
                inButton: true, clickCount: 1, ageSeconds: 0.05, sourcePid: sourcePid, userData: userData, ownPid: 99, syntheticTag: tag)
        }
        try check(refusal() == nil, "the person's own click")
        try check(refusal(now: 8.5) == "too-soon", "before a second on screen")
        try check(refusal(sourcePid: 4242) != nil, "a click another process posted (remote desktop, osascript)")
        try check(refusal(userData: tag) != nil, "the engine's own click")
        try check(refusal(ownMouseDown: false) != nil, "a mouse-up without this button's mouse-down")
    }

    /// One press per request ID, only for this grant's reading of exactly that alert, and every end settles it once.
    static func testOnePressPerRequestIdAndOnlyForThisGrantsReading() throws {
        var time: Int64 = 1_000
        let (state, grant) = try SecretEntryChecks.grantedState(time: { time })
        let caller = SecretEntryChecks.caller, owner = SecretEntryChecks.owner
        // No reading: refused, nothing spent.
        try expectCode(ProtectedApprovalRefusal.dialogChanged.rawValue) {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0001", dialogId: dialogId, button: "Allow")
        }
        try state.recordProtectedReading(grant.id, caller: caller, owner: owner, dialogId: dialogId, buttons: ["Don\u{2019}t Allow", "Allow"])
        try expectCode(ProtectedApprovalRefusal.unknownButton.rawValue) {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0001", dialogId: dialogId, button: "Open")
        }
        try expectCode(ProtectedApprovalRefusal.dialogChanged.rawValue) {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0001", dialogId: String(repeating: "f", count: 32), button: "Allow")
        }
        let ticket = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0001", dialogId: dialogId, button: "Allow")
        try check(state.protectedWait?.deadline == time + ProtectedApprovalLimits.waitMs && state.protectedWait?.button == "Allow", "the window waits two minutes")
        try check(try state.protectedReceipt(grant.id, caller: caller, owner: owner, requestId: "press_0001").approval == "waiting", "waiting")
        // While it waits nothing else runs, and the reading is spent: a second press needs a new reading.
        try expectCode("process-busy") { try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap") }
        try expectCode("process-busy") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "secret_0001", purpose: "x") }
        try expectCode("process-busy") { try state.recordProtectedReading(grant.id, caller: caller, owner: owner, dialogId: dialogId, buttons: ["Allow"]) }
        state.finishProtected(ticket, outcome: .declined)
        state.finishProtected(ticket, outcome: .pressedVerified)
        let receipt = try state.protectedReceipt(grant.id, caller: caller, owner: owner, requestId: "press_0001")
        try check(receipt.approval == "declined-by-person" && receipt.state == .refused, "the first end wins")
        try expectCode("duplicate-request") {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0001", dialogId: dialogId, button: "Allow")
        }
        try expectCode(ProtectedApprovalRefusal.dialogChanged.rawValue) {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0002", dialogId: dialogId, button: "Allow")
        }
        // A reading older than five minutes is not pressed.
        try state.recordProtectedReading(grant.id, caller: caller, owner: owner, dialogId: dialogId, buttons: ["Allow"])
        time += ProtectedApprovalLimits.readingMs + 1
        try expectCode(ProtectedApprovalRefusal.dialogChanged.rawValue) {
            _ = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0002", dialogId: dialogId, button: "Allow")
        }
        // Only a press request's receipt answers the status read; an unknown outcome halts the grant.
        try expectCode("approval-unknown") { _ = try state.protectedReceipt(grant.id, caller: caller, owner: owner, requestId: "other_0001") }
        try state.recordProtectedReading(grant.id, caller: caller, owner: owner, dialogId: dialogId, buttons: ["Allow"])
        let second = try state.beginProtected(grant.id, caller: caller, owner: owner, requestId: "press_0003", dialogId: dialogId, button: "Allow")
        state.finishProtected(second, outcome: .unknown)
        try check(state.grant?.halted == true && state.protectedWait == nil, "unknown halts and frees the slot")
        // The person holding the Mac refuses a new reading.
        let (held, heldGrant) = try SecretEntryChecks.grantedState(time: { time })
        try check(held.handToPerson(), "the person takes the Mac")
        try expectCode("person-has-control") {
            try held.recordProtectedReading(heldGrant.id, caller: caller, owner: owner, dialogId: dialogId, buttons: ["Allow"])
        }
    }

    /// The press path in Control and the Engine: never an XPC answer for an approval, AXPress only, no other trick.
    static func testTheNativePathPressesOnlyAfterThePersonsClick() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let service = try String(contentsOf: root.appendingPathComponent("Sources/AgentsToZControl/ScopedControlService.swift"), encoding: .utf8)
        let panel = try String(contentsOf: root.appendingPathComponent("Sources/AgentsToZControl/ProtectedApprovalPanel.swift"), encoding: .utf8)
        let engine = try String(contentsOf: root.appendingPathComponent("Sources/ComputerUseEngine/ScopedConsentDialog.swift"), encoding: .utf8)
        try check(service.contains("case \"scope-protected-inspect\"") && service.contains("case \"scope-protected-press\"")
                  && service.contains("case \"scope-protected-status\""), "the three operations")
        try check(service.contains("remote-protected-unsupported"), "another Mac's AI never shows the window")
        // The press runs from the panel's approve callback only.
        try check(service.components(separatedBy: "ScopedConsentDialog.press(").count == 2 && service.contains("case .approve"), "one press call, from the person's choice")
        try check(panel.contains("override func accessibilityPerformPress() -> Bool") && panel.contains("override func performClick(")
                  && panel.contains("ProtectedApprovalActuation.approveRefusal"), "the approve button takes only the person's click")
        try check(engine.contains("kAXPressAction") && !engine.contains("CGEvent(") && !engine.contains("postToPid")
                  && !engine.contains("NSAppleScript") && !engine.contains("osascript"), "AXPress only, no posted events or scripts")
    }
}
