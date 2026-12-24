import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

struct TextEntryEvidenceChecks {
    typealias E = TextEntryEvidence

    static func testOnlyAProvenUnchangedValueLetsKeysFollow() throws {
        // Codex in ChatGPT.app (2026-12-13): the composer read " " before and after a dropped AXSelectedText write.
        try check(E.judge(before: " ", after: " ", text: "hello") == .noEffect, "unchanged: nothing arrived")
        try check(E.judge(before: " ", after: " ", text: "hello").keysMayFollow, "only no-effect lets keys follow")
        try check(E.judge(before: "", after: "", text: "hi") == .noEffect, "an empty field that stayed empty")
        for evidence in [E.landed, .changedOtherwise, .unreadable] {
            try check(!evidence.keysMayFollow, "\(evidence) never lets keys follow")
        }
        try check(E.judge(before: nil, after: " ", text: "hi") == .unreadable, "unreadable before: unknown, no keys")
        try check(E.judge(before: " ", after: nil, text: "hi") == .unreadable, "unreadable after: unknown, no keys")
        let long = String(repeating: "a", count: E.maxComparedLength + 1)
        try check(E.judge(before: long, after: long, text: "hi") == .unreadable, "too long to compare is never retried")
    }

    static func testLandedNeedsTheTextAndAnyOtherChangeStopsTheRetry() throws {
        try check(E.judge(before: " ", after: "hello", text: "hello") == .landed, "a web composer's placeholder space replaced")
        try check(E.judge(before: "ab", after: "a hello b", text: "hello") == .landed, "inserted at the caret")
        try check(E.judge(before: "", after: "a\u{00A0} b", text: "a  b") == .landed, "a web editor's no-break spaces count as spaces")
        try check(E.judge(before: "x", after: "xh", text: "hello") == .changedOtherwise, "a partial or foreign change: no retry")
        try check(E.judge(before: "x", after: "", text: "hello") == .changedOtherwise, "cleared by someone else: no retry")
        try check(E.judge(before: "hello", after: "hello hello", text: "hello") == .landed, "the value changed and holds the text")
    }

    static func testOnlyLandedIsConfirmedAndNothingSentIsRefused() throws {
        try check(E.landed.sentResult == .confirmed, "the value holds the text")
        for evidence in [E.noEffect, .changedOtherwise, .unreadable] {
            try check(evidence.sentResult == .dispatchedUnverified, "\(evidence): sent but unverified, never refused or confirmed")
        }
    }

    /// The engine judges inserts by the value, sends keys only after a proven no-effect insert, and keeps them on the
    /// same focused element.
    static func testTheEngineFallsBackOnlyThroughTheEvidence() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        func source(_ name: String) throws -> String {
            try String(contentsOf: root.appendingPathComponent("Sources/ComputerUseEngine/\(name).swift"), encoding: .utf8)
        }
        let input = try source("ScopedBackgroundInput"), session = try source("ScopedNativeSession"), elements = try source("ScopedElements")
        try check(input.contains("TextEntryEvidence.judge(") && input.contains("evidence.keysMayFollow"), "the insert is judged by the value")
        try check(input.contains("Task.sleep") && !input.contains("Thread.sleep"), "the watch never holds the main actor")
        try check(elements.contains("inserted.keysMayFollow, let typeKeys"), "act type sends keys only after a no-effect insert")
        try check(session.contains("case .noEffect(let unchanged)?") && session.contains("CFEqual($0, field)"),
                  "type-text keys follow a no-effect insert and stay on the same field")
        guard let start = session.range(of: "func typeKeys("), let end = session.range(of: "let probe = ScopedGuardProbe", range: start.upperBound..<session.endIndex) else {
            throw CheckFailure(description: "the session's typeKeys helper is missing")
        }
        let helper = String(session[start.lowerBound..<end.lowerBound])
        try check(helper.contains("ScopedProcessEventSink(pid: target.pid)") && !helper.contains("ScopedSessionEventSink"),
                  "text keys go to the target process only, never the session stream")
        try check(session.components(separatedBy: "await typeKeys(text, target:").count - 1 == 2, "type-text and act type share the helper")
        for line in (input + helper).split(separator: "\n") where line.contains("logger.") {
            try check(!line.contains("value") && !line.contains("before") && !line.contains("text"), "a field's value or the text is never logged")
        }
    }
}
