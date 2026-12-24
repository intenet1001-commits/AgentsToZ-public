import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

struct AccessibilityTreeSwitchChecks {
    typealias S = AccessibilityTreeSwitch
    static let off = S.Reading(settable: true, current: false)
    static let absent = S.Reading(settable: true, current: nil)
    static let on = S.Reading(settable: true, current: true)
    static let fixed = S.Reading(settable: false, current: false)

    static func choose(_ manual: S.Reading, _ enhanced: S.Reading, focusEmpty: Bool = true, generation: Bool = true, ours: Bool = false) -> S? {
        S.choose(appFocusEmpty: focusEmpty, processGenerationKnown: generation, alreadyOurs: ours, manual: manual, enhanced: enhanced)
    }

    static func testElectronsOwnSwitchFirstAndTheFallbackOnlyWhenItIsNotOffered() throws {
        // Electron (Grok Bot): its own switch, never VoiceOver's.
        try check(choose(off, off) == .manualAccessibility, "Electron's switch when offered and off")
        try check(choose(absent, off) == .manualAccessibility, "an absent value counts as off")
        try check(choose(on, off) == nil, "already on: nothing, and no fallback")
        // ChatGPT.app hosting Codex (2026-12-13): AXManualAccessibility unsupported, AXEnhancedUserInterface settable and 0.
        try check(choose(.notOffered, off) == .enhancedUserInterface, "the fallback when Electron's switch is not offered")
        try check(choose(fixed, absent) == .enhancedUserInterface, "a non-settable Electron switch is not offered")
        try check(choose(.notOffered, on) == nil, "VoiceOver's switch already on is not ours")
        try check(choose(.notOffered, .notOffered) == nil, "neither offered: nothing")
        try check(choose(.notOffered, S.Reading(settable: false, current: false)) == nil, "the fallback must be settable")
        try check(choose(S.Reading(settable: false, current: true), off) == nil, "a tree already on by Electron's switch needs no fallback")
    }

    static func testEveryGateIsRequired() throws {
        for (manual, enhanced) in [(off, off), (S.Reading.notOffered, off)] {
            try check(choose(manual, enhanced, focusEmpty: false) == nil, "the app names its focus: nothing")
            try check(choose(manual, enhanced, generation: false) == nil, "unknown process generation: nothing")
            try check(choose(manual, enhanced, ours: true) == nil, "already set by this process: not again")
        }
    }

    static func testNotImplementedMayHaveTurnedItOnAndOnlyAProvenSwitchIsKept() throws {
        try check(S.setMayHaveTurnedOn(0), "success")
        try check(S.setMayHaveTurnedOn(-25208), "notImplemented: Chromium still built its tree")
        for refused: Int32 in [-25200, -25201, -25202, -25204, -25205, -25211, -25212] {
            try check(!S.setMayHaveTurnedOn(refused), "error \(refused) changed nothing")
        }
        try check(S.keepAfterWait(focusReadable: true, valueReadsOn: false), "the focus became readable")
        try check(S.keepAfterWait(focusReadable: false, valueReadsOn: true), "a re-read shows it on")
        try check(!S.keepAfterWait(focusReadable: false, valueReadsOn: false), "no sign it took effect: turn it back off")
    }

    static func testRestoreTurnsOffExactlyWhatThisProcessTurnedOnPerSwitchAndGeneration() throws {
        let a = S.Record(pid: 10, attribute: .manualAccessibility)
        let b = S.Record(pid: 11, attribute: .enhancedUserInterface)
        let restarted = S.Record(pid: 12, attribute: .enhancedUserInterface)
        let gone = S.Record(pid: 13, attribute: .manualAccessibility)
        let starts: [Int32: UInt64] = [10: 100, 11: 110, 12: 999]
        let records: [S.Record: UInt64] = [a: 100, b: 110, restarted: 120, gone: 130]
        try check(S.toRestore(records, currentStart: { starts[$0] }) == [a, b], "same generation only, each with its own switch")
        try check(S.toRestore([:], currentStart: { starts[$0] }).isEmpty, "nothing recorded, nothing turned off")
    }

    /// The engine reads and writes only through these decisions, before the guards read, and the stop restores.
    static func testTheEngineUsesTheDecisionsAndTheSessionRestoresOnStop() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let engine = try String(contentsOf: root.appendingPathComponent("Sources/ComputerUseEngine/ElectronAccessibility.swift"), encoding: .utf8)
        let session = try String(contentsOf: root.appendingPathComponent("Sources/ComputerUseEngine/ScopedNativeSession.swift"), encoding: .utf8)
        try check(engine.contains("AccessibilityTreeSwitch.choose(") && engine.contains("AccessibilityTreeSwitch.setMayHaveTurnedOn(")
                  && engine.contains("AccessibilityTreeSwitch.keepAfterWait(") && engine.contains("AccessibilityTreeSwitch.toRestore("),
                  "the engine decides through the pure rules")
        try check(!engine.contains("\"AXManualAccessibility\"") && !engine.contains("\"AXEnhancedUserInterface\""), "attribute names live in one place")
        try check(engine.contains("Task.sleep") && !engine.contains("Thread.sleep"), "the wait never holds the main actor")
        try check(session.contains("ElectronAccessibility.restore()"), "a stop restores")
        // Element readings, Accessibility clicks, text and keys each turn the tree on before reading it.
        try check(session.components(separatedBy: "await ElectronAccessibility.prepare(pid:").count - 1 == 4, "four callers of prepare")
    }
}
