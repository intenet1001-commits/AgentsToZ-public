import ApplicationServices
import ComputerUseControlCore
import Foundation
import XCTest
@testable import ComputerUseEngine

final class ScopedElementsTests: XCTestCase {
    @MainActor func testOnlyAnExplicitPaseoApplicationGrantCanReadItsDeepComposer() {
        XCTAssertGreaterThanOrEqual(ScopedElements.observationDepth(applicationGrantBundleID: "sh.paseo.desktop"), 62)
        XCTAssertEqual(ScopedElements.observationDepth(applicationGrantBundleID: nil), ScopedElements.depthLimit)
        XCTAssertEqual(ScopedElements.observationDepth(applicationGrantBundleID: "com.openai.codex"), ScopedElements.depthLimit)
    }

    @MainActor func testKakaoRequiresExplicitSendSemantics() {
        XCTAssertTrue(ScopedElements.kakaoSendLabel(title: "Send", description: nil, help: nil))
        XCTAssertTrue(ScopedElements.kakaoSendLabel(title: nil, description: "보내기", help: "메시지 보내기"))
        XCTAssertTrue(ScopedElements.kakaoSendLabel(title: "", description: nil, help: "전송"))
        XCTAssertFalse(ScopedElements.kakaoSendLabel(title: nil, description: nil, help: nil))
        XCTAssertFalse(ScopedElements.kakaoSendLabel(title: " ", description: "", help: "  "))
        XCTAssertFalse(ScopedElements.kakaoSendLabel(title: "Send", description: "Schedule", help: nil))
        XCTAssertFalse(ScopedElements.kakaoSendLabel(title: "Send", description: nil, help: "Send as file"))
        XCTAssertFalse(ScopedElements.kakaoSendLabel(title: "KakaoTalk · Send", description: nil, help: nil))
    }

    @MainActor func testKakaoDraftBindsBothAXObjectsTitleAndFullDigestUntilOneDispatch() {
        // Opaque local stand-ins only. No app lookup, AX reads or input.
        let first = AXUIElementCreateApplication(999_990)
        let second = AXUIElementCreateApplication(999_991)
        let other = AXUIElementCreateApplication(999_992)
        func editor(_ value: String, title: String = "cs-assistant", window: AXUIElement? = nil,
                    field: AXUIElement? = nil) -> ScopedElements.KakaoComposer {
            .init(window: window ?? first, title: title, editor: field ?? second, digest: ScopedElements.textDigest(value)!)
        }
        let expected = editor("테스트")
        let staged = ScopedElements.KakaoDraft(room: editor(""), expected: expected.digest, checking: false)
        XCTAssertTrue(staged.permitsSend(expected))
        XCTAssertFalse(staged.permitsSend(editor("테스트 ")))
        XCTAssertFalse(staged.permitsSend(editor("테스트", title: "CS-assistant")))
        XCTAssertFalse(staged.permitsSend(editor("테스트", window: other)))
        XCTAssertFalse(staged.permitsSend(editor("테스트", field: other)))
        let sent = ScopedElements.KakaoDraft(room: expected, expected: expected.digest, checking: true)
        XCTAssertFalse(sent.permitsSend(expected))
    }

    @MainActor func testDraftWitnessPreservesWhitespaceAndTheFullValue() {
        XCTAssertEqual(ScopedElements.textDigest(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertNil(ScopedElements.textDigest(nil))
        XCTAssertNil(ScopedElements.textDigest(NSNumber(value: 42)))
        XCTAssertNotEqual(ScopedElements.textDigest("프롬프트"), ScopedElements.textDigest(""))
        XCTAssertNotEqual(ScopedElements.textDigest("원래 지시"), ScopedElements.textDigest("원래 지시\n "))
        let long = String(repeating: "초안", count: 400)
        XCTAssertNotEqual(ScopedElements.textDigest(long + "a"), ScopedElements.textDigest(long + "b"))
        XCTAssertNil(ScopedElements.textDigest(String(repeating: "가", count: 6000)))
    }

    @MainActor func testClaudeConversationWitnessOnlyAcceptsAnExactNativeRoute() {
        let path = "/epitaxy/local_a0000000-0000-4000-8000-000000000001"
        let exact = URL(string: "https://claude.ai" + path)!
        let key = ScopedElements.localClaudeConversationKey(exact)
        XCTAssertEqual(key?.count, 64)
        XCTAssertNotEqual(key, ScopedElements.localClaudeConversationKey(URL(string: exact.absoluteString.replacingOccurrences(of: "0001", with: "0002"))!))
        for invalid in ["https://other.example" + path, "https://claude.ai.example" + path,
                        exact.absoluteString + "/composer", exact.absoluteString + "?session=other", "app://localhost" + path] {
            XCTAssertNil(ScopedElements.localClaudeConversationKey(URL(string: invalid)!))
        }
    }

    @MainActor func testPaseoComposerRequiresOneVisibleMarkerAndOneFocusedEditor() {
        let serverId = "srv_original"
        let agentId = "3ee8b689-1893-43e3-bdcb-d2b43494ca92"
        let row: [String: Any] = ["role": "window"]
        let marker: [String: Any] = ["role": "button", "name": "AgentsToZ composer \(serverId) \(agentId)"]
        let editor: [String: Any] = ["role": "textarea", "name": "Message agent...", "focused": true, "ref": "e1"]
        XCTAssertEqual(ScopedElements.paseoComposerRows([row, marker, editor])?.serverId, serverId)
        XCTAssertEqual(ScopedElements.paseoComposerRows([row, marker, editor])?.agentId, agentId)
        let legacyMarker: [String: Any] = ["role": "button", "name": "AgentsToZ composer " + agentId]
        let otherHost: [String: Any] = ["role": "button", "name": "AgentsToZ composer srv_otherhost " + agentId]
        XCTAssertNil(ScopedElements.paseoComposerRows([row, legacyMarker, editor]))
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, otherHost, editor]))
        XCTAssertEqual(ScopedElements.paseoComposerRows([row, otherHost, editor])?.serverId, "srv_otherhost")
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, editor, marker]))
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, editor, editor]))
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, editor, ["role": "window", "minimized": true]]))
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, editor, ["role": "sheet", "dialog": true]]))
        XCTAssertNil(ScopedElements.paseoComposerRows([row, ["role": "text", "name": marker["name"]!], editor]))
        var unfocused = editor
        unfocused["focused"] = false
        XCTAssertNil(ScopedElements.paseoComposerRows([row, marker, unfocused]))
        let pickerBinding = ScopedElements.paseoComposerRows([row, marker, unfocused], requireFocus: false)
        XCTAssertEqual(pickerBinding?.serverId, serverId)
        XCTAssertEqual(pickerBinding?.agentId, agentId)
        XCTAssertEqual(pickerBinding?.focused, false)
    }

    @MainActor func testSecureFieldsAreListedByRoleOnlyWithoutValueOrRef() {
        let line = ScopedElements.entry(role: "AXTextField", subrole: "AXSecureTextField", title: nil, description: "Password",
                                        placeholder: nil, value: "hunter2", enabled: true, focused: true, selected: nil,
                                        expanded: nil, pressable: false, dialog: false, ref: "e1")
        XCTAssertTrue(line?["role"] as? String == "securefield")
        XCTAssertTrue(line?["name"] as? String == "Password")
        XCTAssertTrue(line?["value"] == nil && line?["ref"] == nil && line?["focused"] == nil)
        XCTAssertTrue(line?["secure"] as? Bool == true)
    }

    @MainActor func testControlsGetRefsAndContextOnlyWhenItHasText() {
        let button = ScopedElements.entry(role: "AXButton", subrole: nil, title: "Increment", description: nil, placeholder: nil,
                                          value: nil, enabled: false, focused: nil, selected: nil, expanded: nil,
                                          pressable: false, dialog: false, ref: "e2")
        XCTAssertTrue(button?["ref"] as? String == "e2" && button?["role"] as? String == "button" && button?["disabled"] as? Bool == true)
        let label = ScopedElements.entry(role: "AXStaticText", subrole: nil, title: nil, description: nil, placeholder: nil,
                                         value: "count: 3", enabled: true, focused: nil, selected: nil, expanded: nil,
                                         pressable: false, dialog: false, ref: nil)
        XCTAssertTrue(label?["value"] as? String == "count: 3" && label?["ref"] == nil)
        let empty = ScopedElements.entry(role: "AXStaticText", subrole: nil, title: nil, description: nil, placeholder: nil,
                                         value: "  ", enabled: true, focused: nil, selected: nil, expanded: nil,
                                         pressable: false, dialog: false, ref: nil)
        XCTAssertTrue(empty == nil)
        let group = ScopedElements.entry(role: "AXGroup", subrole: nil, title: nil, description: nil, placeholder: nil, value: nil,
                                         enabled: nil, focused: nil, selected: nil, expanded: nil, pressable: false, dialog: false, ref: nil)
        XCTAssertTrue(group == nil)
    }

    @MainActor func testTextareaReportsDraftsEqualToThePlaceholderAndWhitespace() {
        for (draft, expected) in [("Message", "Message"), ("  ", " "), ("", nil)] as [(String, String?)] {
            let row = ScopedElements.entry(role: "AXTextArea", subrole: nil, title: nil, description: nil,
                                           placeholder: "Message", value: draft, enabled: true, focused: true, selected: nil,
                                           expanded: nil, pressable: false, dialog: false, ref: "e1")
            XCTAssertEqual(row?["name"] as? String, "Message")
            XCTAssertEqual(row?["value"] as? String, expected)
        }
    }

    @MainActor func testTogglesReportCheckedAndTextIsCut() {
        let box = ScopedElements.entry(role: "AXCheckBox", subrole: nil, title: "Wrap", description: nil, placeholder: nil,
                                       value: NSNumber(value: 1), enabled: true, focused: nil, selected: nil, expanded: nil,
                                       pressable: false, dialog: true, ref: "e3")
        XCTAssertTrue(box?["checked"] as? Bool == true && box?["value"] == nil && box?["dialog"] as? Bool == true)
        let mixed = ScopedElements.entry(role: "AXCheckBox", subrole: nil, title: "All", description: nil, placeholder: nil,
                                         value: NSNumber(value: 2), enabled: true, focused: nil, selected: nil, expanded: nil,
                                         pressable: false, dialog: false, ref: "e4")
        XCTAssertTrue(mixed?["checked"] as? String == "mixed")
        let long = String(repeating: "가", count: 500)
        XCTAssertTrue(ScopedElements.clip(long)?.count == ScopedElements.textCharacters)
        // The host bounds text in UTF-16 units: a cut never goes past them, nor splits a character.
        let family = String(repeating: "👨‍👩‍👧", count: 100)
        let cut = ScopedElements.clip(family)!
        XCTAssertTrue(cut.utf16.count <= ScopedElements.textCharacters && cut.hasSuffix("…") && cut.dropLast().allSatisfy { $0 == "👨‍👩‍👧" })
        // A role is lower-case letters only, whatever an app names its own roles.
        XCTAssertTrue(ScopedElements.shortRole("AXMy_Role2", subrole: nil) == "myrole" && ScopedElements.shortRole("AX_9", subrole: nil) == "other")
        XCTAssertTrue(ScopedElements.shortRole("AXButton", subrole: nil) == "button")
    }

    @MainActor func testActionsMatchRolesAndTextIsRequiredExactlyForTypeAndSetValue() {
        XCTAssertTrue(ScopedElements.admits(action: "press", role: "AXButton", available: [kAXPressAction], hasText: false))
        XCTAssertTrue(!ScopedElements.admits(action: "press", role: "AXButton", available: [], hasText: false))
        XCTAssertTrue(!ScopedElements.admits(action: "press", role: "AXButton", available: [kAXPressAction], hasText: true))
        XCTAssertTrue(ScopedElements.admits(action: "type", role: "AXTextField", available: [], hasText: true))
        XCTAssertTrue(!ScopedElements.admits(action: "type", role: "AXButton", available: [], hasText: true))
        XCTAssertTrue(!ScopedElements.admits(action: "type", role: "AXTextField", available: [], hasText: false))
        XCTAssertTrue(!ScopedElements.admits(action: "uncheck", role: "AXRadioButton", available: [kAXPressAction], hasText: false))
        XCTAssertTrue(ScopedElements.admits(action: "check", role: "AXRadioButton", available: [kAXPressAction], hasText: false))
        XCTAssertTrue(ScopedElements.pressAction(role: "AXPopUpButton", available: [kAXShowMenuAction]) == kAXShowMenuAction)
        XCTAssertTrue(!ScopedElements.admits(action: "rm -rf", role: "AXButton", available: [kAXPressAction], hasText: false))
        XCTAssertTrue(ScopedElements.actions == ScopeControlRequest.actOperations)
    }

    @MainActor func testFindMenuPathsAndOptionTitles() {
        XCTAssertTrue(ScopedElements.matches(["role": "button", "name": "Save As…"], "save as"))
        XCTAssertTrue(ScopedElements.matches(["role": "text", "value": "Café ouvert"], "cafe"))
        XCTAssertTrue(!ScopedElements.matches(["role": "button", "ref": "e1"], "e1"))
        // Calculator wraps its display in direction marks (2026-12-20): "10" finds "\u{200E}1\u{200E}0", marks in the find too.
        XCTAssertTrue(ScopedElements.matches(["role": "text", "value": "\u{200E}1\u{200E}0"], "10"))
        XCTAssertTrue(ScopedElements.matches(["role": "text", "value": "\u{2066}7+3\u{2069}"], "\u{200F}7+3"))
        XCTAssertTrue(!ScopedElements.matches(["role": "text", "value": "\u{200E}1\u{200E}0"], "\u{200E}"))
        XCTAssertTrue(ScopedElements.withoutDirectionMarks("\u{202A}4\u{202C}2") == "42")
        XCTAssertTrue(ScopedElements.menuPath("File > Open Recent > Clear Menu") == ["File", "Open Recent", "Clear Menu"])
        for bad in ["", "File>", ">Save", " > ", "A>B>C>D>E>F>G"] { XCTAssertTrue(ScopedElements.menuPath(bad) == nil, bad) }
        XCTAssertTrue(ScopedElements.pick("Export…", among: ["Export", "Export…"]) == 1)
        XCTAssertTrue(ScopedElements.pick("export", among: ["Import…", "Export…"]) == 1)
        XCTAssertTrue(ScopedElements.pick("save", among: ["Save", "SAVE"]) == nil) // two loose matches: none
        XCTAssertTrue(ScopedElements.pick("Gamma", among: [nil, "Alpha", "Beta"]) == nil)
    }

    @MainActor func testWindowsGetRefsAndTheirOwnActions() {
        let window = ScopedElements.entry(role: "AXWindow", subrole: "AXStandardWindow", title: "Report", description: nil, placeholder: nil,
                                          value: nil, enabled: nil, focused: true, selected: nil, expanded: nil, pressable: false,
                                          dialog: false, ref: "e1")
        XCTAssertTrue(window?["ref"] as? String == "e1" && window?["role"] as? String == "window" && window?["name"] as? String == "Report")
        XCTAssertTrue(ScopedElements.admits(action: "raise", role: "AXWindow", available: [kAXRaiseAction], hasText: false))
        XCTAssertTrue(ScopedElements.admits(action: "close", role: "AXWindow", available: [], hasText: false))
        XCTAssertFalse(ScopedElements.admits(action: "close", role: "AXButton", available: [kAXPressAction], hasText: false))
        XCTAssertTrue(ScopedElements.InputIdentity.required(action: "close", role: "AXWindow"))
        XCTAssertTrue(ScopedElements.InputIdentity.records(role: "AXWindow"))
        XCTAssertTrue(!ScopedElements.admits(action: "raise", role: "AXButton", available: [kAXRaiseAction], hasText: false))
        XCTAssertTrue(ScopedElements.admits(action: "minimize", role: "AXWindow", available: [], hasText: false))
        XCTAssertTrue(ScopedElements.admits(action: "menu", role: "AXWindow", available: [], hasText: true))
        XCTAssertTrue(!ScopedElements.admits(action: "menu", role: "AXWindow", available: [], hasText: false))
        XCTAssertTrue(ScopedElements.admits(action: "choose", role: "AXPopUpButton", available: [kAXShowMenuAction], hasText: true))
        XCTAssertTrue(!ScopedElements.admits(action: "choose", role: "AXButton", available: [kAXPressAction], hasText: true))
        XCTAssertTrue(ScopedElements.textActions == ["type", "set-value", "choose", "menu"])
        let close = ScopedElements.entry(role: "AXButton", subrole: "AXCloseButton", title: nil, description: nil, placeholder: nil,
                                         value: nil, enabled: false, focused: nil, selected: nil, expanded: nil, pressable: false,
                                         dialog: false, ref: "e2")
        XCTAssertTrue(close?["name"] as? String == "close" && close?["disabled"] as? Bool == true)
        for action in ["move", "resize", "maximize", "restore"] {
            XCTAssertTrue(ScopedElements.admits(action: action, role: "AXWindow", available: [], hasText: false), action)
            XCTAssertTrue(!ScopedElements.admits(action: action, role: "AXButton", available: [kAXPressAction], hasText: false), action)
        }
    }

    @MainActor func testWindowGeometryStaysWhollyOnOneDisplay() {
        let main = CGRect(x: 0, y: 0, width: 1512, height: 982), left = CGRect(x: -1920, y: -98, width: 1920, height: 1080)
        XCTAssertTrue(ScopedElements.fits(CGRect(x: 100, y: 40, width: 800, height: 600), on: [main, left]))
        XCTAssertTrue(ScopedElements.fits(CGRect(x: -1900, y: 0, width: 800, height: 600), on: [main, left]))
        XCTAssertTrue(ScopedElements.fits(main, on: [main]))
        // Partly off screen, across the seam between two displays, or empty: refused.
        XCTAssertTrue(!ScopedElements.fits(CGRect(x: 1000, y: 40, width: 800, height: 600), on: [main, left]))
        XCTAssertTrue(!ScopedElements.fits(CGRect(x: -400, y: 40, width: 800, height: 600), on: [main, left]))
        XCTAssertTrue(!ScopedElements.fits(CGRect(x: 10, y: 10, width: 0, height: 10), on: [main]))
        XCTAssertTrue(!ScopedElements.fits(CGRect(x: 10, y: 10, width: 10, height: 10), on: []))
        // maximize fills the visible part of the display holding most of the window.
        let screens = [ScopedElements.Screen(frame: main, visible: CGRect(x: 0, y: 33, width: 1512, height: 880)),
                       ScopedElements.Screen(frame: left, visible: CGRect(x: -1920, y: -73, width: 1920, height: 1055))]
        XCTAssertTrue(ScopedElements.maximized(CGRect(x: 1200, y: 100, width: 600, height: 400), on: screens) == screens[0].visible)
        XCTAssertTrue(ScopedElements.maximized(CGRect(x: -500, y: 100, width: 600, height: 400), on: screens) == screens[1].visible)
        XCTAssertTrue(ScopedElements.maximized(CGRect(x: 5000, y: 5000, width: 10, height: 10), on: screens) == nil)
        XCTAssertTrue(ScopedElements.near(CGRect(x: 10, y: 10, width: 100, height: 100), CGRect(x: 10.6, y: 9.5, width: 101, height: 99)))
        XCTAssertTrue(!ScopedElements.near(CGRect(x: 10, y: 10, width: 100, height: 100), CGRect(x: 12, y: 10, width: 100, height: 100)))
        let free = CGRect(x: 0, y: 30, width: 2560, height: 1335)
        XCTAssertTrue(ScopedElements.fills(CGRect(x: 0, y: 30, width: 2560, height: 1333), free))
        XCTAssertTrue(!ScopedElements.fills(CGRect(x: 0, y: 30, width: 1200, height: 1333), free))
        XCTAssertTrue(!ScopedElements.fills(CGRect(x: 0, y: 20, width: 2560, height: 1335), free))
        XCTAssertTrue(ScopedElements.frameLine(CGRect(x: -1440.4, y: 25.6, width: 800, height: 600)) == ["x": -1440, "y": 26, "width": 800, "height": 600])
    }

    /// Real Mac 2026-12-21: Chess listed an untitled helper window beside 「Game 1」, so 「체스 창 닫아」 found two windows.
    @MainActor func testOnlyStandardWindowsAreTheAppsOwnAndASubPointWindowIsNotListed() {
        XCTAssertFalse(ScopedElements.auxiliaryWindow(subrole: "AXStandardWindow"))
        XCTAssertFalse(ScopedElements.auxiliaryWindow(subrole: nil))
        for subrole in ["AXFloatingWindow", "AXSystemFloatingWindow", "AXUnknown", "AXDialog"] {
            XCTAssertTrue(ScopedElements.auxiliaryWindow(subrole: subrole), subrole)
        }
        XCTAssertTrue(ScopedElements.seenWindow(CGSize(width: 1, height: 1)))
        XCTAssertFalse(ScopedElements.seenWindow(CGSize(width: 0.4, height: 300)))
        XCTAssertFalse(ScopedElements.seenWindow(CGSize(width: 300, height: 0)))
    }

    /// Real Mac 2026-12-21: Preview showing only its Open panel has no main window; the panel is where a menu command goes.
    @MainActor func testAMenuCommandGoesThroughTheMainWindowOrTheFocusedOneOfAnAppWithoutOne() {
        XCTAssertTrue(ScopedElements.menuWindowAccepted(isMain: true, appHasMainWindow: true, isFocusedWindow: false))
        XCTAssertFalse(ScopedElements.menuWindowAccepted(isMain: false, appHasMainWindow: true, isFocusedWindow: true))
        XCTAssertTrue(ScopedElements.menuWindowAccepted(isMain: false, appHasMainWindow: false, isFocusedWindow: true))
        XCTAssertTrue(ScopedElements.menuWindowAccepted(isMain: nil, appHasMainWindow: false, isFocusedWindow: true))
        XCTAssertFalse(ScopedElements.menuWindowAccepted(isMain: nil, appHasMainWindow: false, isFocusedWindow: false))
    }

    /// The host refuses a bank's page by this name alone, so it must be the host and nothing else of the address.
    @MainActor func testAPageIsNamedByItsHostOnly() {
        XCTAssertEqual(ScopedElements.site(URL(string: "https://OBank.KBStar.com/quics?page=C025255&token=secret#a")), "obank.kbstar.com")
        XCTAssertEqual(ScopedElements.site("http://user:pw@example.com:8080/a" as NSString), "example.com")
        XCTAssertEqual(ScopedElements.site(URL(string: "about:blank")), "about:")
        XCTAssertEqual(ScopedElements.site("chrome://settings/passwords"), "chrome:")
        XCTAssertEqual(ScopedElements.site(URL(string: "file:///Users/someone/secret.html")), "file:")
        XCTAssertNil(ScopedElements.site(nil))
        XCTAssertNil(ScopedElements.site(""))
        XCTAssertNil(ScopedElements.site(NSNumber(value: 1)))
        XCTAssertNil(ScopedElements.site("https:///no-host"))
        XCTAssertNil(ScopedElements.site("https://" + String(repeating: "a", count: 300) + ".com/"))
        // A name in another script is not passed through as it looks.
        if let name = ScopedElements.site("https://\u{0430}pple.com/") { XCTAssertTrue(name.utf8.allSatisfy { $0 < 127 }) }
    }

    /// Two drafts that look the same in their first 160 characters are not the same draft.
    @MainActor func testTextTooLongForItsLineIsToldApartByItsDigest() {
        let long = String(repeating: "가", count: ScopedElements.textCharacters)
        XCTAssertNil(ScopedElements.cutDigest(long))
        XCTAssertNil(ScopedElements.cutDigest(nil))
        XCTAssertNil(ScopedElements.cutDigest(NSNumber(value: 1)))
        let one = ScopedElements.cutDigest(long + "a"), two = ScopedElements.cutDigest(long + "b")
        XCTAssertEqual(one?.count, 64)
        XCTAssertNotEqual(one, two)
        XCTAssertEqual(ScopedElements.clip(long + "a"), ScopedElements.clip(long + "b"))
    }

    @MainActor func testRefsAreShortAndBounded() {
        for good in ["e1", "e9", "e10", "e9999"] { XCTAssertTrue(ScopeControlRequest.validRef(good), "\(good)") }
        for bad in ["e0", "e01", "e10000", "E1", "e", "x1", "e1a", "ax_1"] { XCTAssertTrue(!ScopeControlRequest.validRef(bad), "\(bad)") }
    }

    /// Live lab on the benchmark fixture only (scripts/perf/computer-use): ATZ_ELEMENTS_LAB_PID=<ATZBench pid>.
    /// Reads, presses Increment, types and sets the field, checking the fixture's own state file; prints timings.
    @MainActor func testLiveFixtureLab() async throws {
        guard let raw = ProcessInfo.processInfo.environment["ATZ_ELEMENTS_LAB_PID"], let pid = Int32(raw),
              let state = ProcessInfo.processInfo.environment["ATZ_ELEMENTS_LAB_STATE"] else { return }
        guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "dev.local.atzbench" else {
            XCTFail("not the benchmark fixture"); return
        }
        func truth() -> (count: Int, text: String) {
            let j = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: state)))) as? [String: Any] ?? [:]
            return ((j["count"] as? NSNumber)?.intValue ?? -1, j["text"] as? String ?? "")
        }
        let displays = try ScopedOSGuard.displayLayout().map(\.frame)
        var reads: [Double] = [], presses: [Double] = [], types: [Double] = []
        var chars = 0
        for i in 0..<20 {
            let t0 = Date()
            let reading = ScopedElements.read(pid: pid, displays: displays)
            reads.append(Date().timeIntervalSince(t0) * 1000)
            chars = (try? JSONSerialization.data(withJSONObject: reading.elements).count) ?? -1
            let button = reading.elements.first { $0["role"] as? String == "button" && $0["name"] as? String == "Increment" }
            let field = reading.elements.first { $0["role"] as? String == "textfield" }
            guard let b = button?["ref"] as? String, let f = field?["ref"] as? String, let bRef = reading.refs[b], let fRef = reading.refs[f] else {
                XCTFail("fixture elements missing: \(reading.elements)"); return
            }
            let before = truth()
            let t1 = Date()
            let pressed = await ScopedElements.perform("press", on: bRef, text: nil, beforeDispatch: {})
            presses.append(Date().timeIntervalSince(t1) * 1000)
            let t2 = Date()
            let typed = await ScopedElements.perform("type", on: fRef, text: "q", beforeDispatch: {})
            types.append(Date().timeIntervalSince(t2) * 1000)
            try await Task.sleep(nanoseconds: 120_000_000)
            let after = truth()
            XCTAssertTrue(pressed == .dispatchedUnverified, "press \(i): \(pressed)")
            XCTAssertTrue(typed == .confirmed, "type \(i): \(typed)")
            XCTAssertTrue(after.count == before.count + 1, "count \(i)")
            XCTAssertTrue(after.text.count == before.text.count + 1, "text \(i)")
        }
        let reread = ScopedElements.read(pid: pid, displays: displays)
        let field = reread.elements.first { $0["role"] as? String == "textfield" }.flatMap { $0["ref"] as? String }.flatMap { reread.refs[$0] }
        if let field {
            let set = await ScopedElements.perform("set-value", on: field, text: "reset", beforeDispatch: {})
            XCTAssertTrue(set == .confirmed, "set-value: \(set)")
        }
        // Phase 2 on the same fixture: find, choose, check (twice: the second sends nothing), window raise/menu/minimize.
        func fixtureState() -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: state)))) as? [String: Any] ?? [:]
        }
        func ref(_ r: ScopedElements.Reading, _ role: String, _ name: String? = nil) -> ScopedElements.Ref? {
            r.elements.first { $0["role"] as? String == role && (name == nil || $0["name"] as? String == name) }
                .flatMap { $0["ref"] as? String }.flatMap { r.refs[$0] }
        }
        let found = ScopedElements.read(pid: pid, displays: displays, find: "increment")
        XCTAssertTrue(found.elements.count == 1 && found.elements.first?["name"] as? String == "Increment", "find: \(found.elements)")
        let all = ScopedElements.read(pid: pid, displays: displays)
        print("ATZ_ELEMENTS_LAB2 elements=\(all.elements)")
        if let pop = ref(all, "popup") {
            let t = Date()
            let chose = await ScopedElements.perform("choose", on: pop, text: "Gamma", beforeDispatch: {})
            print("ATZ_ELEMENTS_LAB2 choose=\(chose) \(Int(Date().timeIntervalSince(t) * 1000))ms option=\(fixtureState()["option"] ?? "-")")
            XCTAssertTrue(chose == .confirmed, "choose: \(chose)")
            try await Task.sleep(nanoseconds: 300_000_000)
            XCTAssertTrue(fixtureState()["option"] as? String == "Gamma", "fixture option: \(fixtureState())")
            let missing = await ScopedElements.perform("choose", on: pop, text: "Delta", beforeDispatch: {})
            print("ATZ_ELEMENTS_LAB2 choose-missing=\(missing)")
            XCTAssertTrue(missing == .refused("option-unavailable"), "choose missing: \(missing)")
        } else { XCTFail("no popup") }
        if let box = ref(all, "checkbox", "Wrap") {
            let first = await ScopedElements.perform("check", on: box, text: nil, beforeDispatch: {})
            var sent = false
            let again = await ScopedElements.perform("check", on: box, text: nil, beforeDispatch: { sent = true })
            try await Task.sleep(nanoseconds: 120_000_000)
            print("ATZ_ELEMENTS_LAB2 check=\(first) again=\(again) sentAgain=\(sent) wrap=\(fixtureState()["wrap"] ?? "-")")
            XCTAssertTrue(first == .confirmed && again == .confirmed && !sent && fixtureState()["wrap"] as? Bool == true)
        } else { XCTFail("no checkbox") }
        if let window = ref(all, "window", "ATZBench") {
            let raised = await ScopedElements.perform("raise", on: window, text: nil, beforeDispatch: {})
            let menu = await ScopedElements.perform("menu", on: window, text: "Bench>Reset Counter", beforeDispatch: {})
            try await Task.sleep(nanoseconds: 200_000_000)
            let bogus = await ScopedElements.perform("menu", on: window, text: "Bench>Format Disk", beforeDispatch: {})
            print("ATZ_ELEMENTS_LAB2 raise=\(raised) menu=\(menu) count=\(fixtureState()["count"] ?? "-") bogus=\(bogus)")
            XCTAssertTrue(bogus == .refused("menu-item-unavailable") || bogus == .refused("window-not-main"), "bogus: \(bogus)")
            if menu == .dispatchedUnverified { XCTAssertTrue((fixtureState()["count"] as? NSNumber)?.intValue == 0, "menu reset") }
            let minimized = await ScopedElements.perform("minimize", on: window, text: nil, beforeDispatch: {})
            print("ATZ_ELEMENTS_LAB2 minimize=\(minimized)")
            XCTAssertTrue(minimized == .confirmed, "minimize: \(minimized)")
        } else { XCTFail("no window ref") }
        // Phase 3: with windows, the minimized window is listed by title and restored; a window line carries its frame;
        // move, resize and maximize stay on a display and are read back.
        let layout = try ScopedOSGuard.displayLayout()
        let screens = ScopedNativeSession.screens(layout.map { ScopedDisplayGeometry(id: "d", nativeID: $0.nativeID, frame: $0.frame, scale: $0.scale, rotation: $0.rotation) })
        let hidden = ScopedElements.read(pid: pid, displays: displays, windows: true)
        print("ATZ_ELEMENTS_LAB3 minimized=\(hidden.elements)")
        if let line = hidden.elements.first(where: { $0["minimized"] as? Bool == true }), let r = (line["ref"] as? String).flatMap({ hidden.refs[$0] }) {
            XCTAssertTrue(line["name"] as? String == "ATZBench" && line["frame"] == nil && hidden.elements.count == 1, "minimized line: \(hidden.elements)")
            let moved = await ScopedElements.perform("move", on: r, text: nil, point: CGPoint(x: 50, y: 50), screens: screens, beforeDispatch: {})
            XCTAssertTrue(moved == .refused("window-minimized"), "move minimized: \(moved)")
            let t = Date()
            let restored = await ScopedElements.perform("restore", on: r, text: nil, beforeDispatch: {})
            print("ATZ_ELEMENTS_LAB3 restore=\(restored) \(Int(Date().timeIntervalSince(t) * 1000))ms")
            XCTAssertTrue(restored == .confirmed, "restore: \(restored)")
        } else { XCTFail("no minimized window line") }
        try await Task.sleep(nanoseconds: 300_000_000)
        let shown = ScopedElements.read(pid: pid, displays: displays, windows: true)
        guard let wline = shown.elements.first(where: { $0["role"] as? String == "window" }), let frame = wline["frame"] as? [String: Int],
              let w = (wline["ref"] as? String).flatMap({ shown.refs[$0] }), let x = frame["x"], let y = frame["y"],
              let width = frame["width"], let height = frame["height"] else { XCTFail("no window frame: \(shown.elements)"); return }
        let home = screens.first { $0.frame.contains(CGPoint(x: x, y: y)) } ?? screens[0]
        let t3 = Date()
        let moved = await ScopedElements.perform("move", on: w, text: nil, point: CGPoint(x: home.visible.minX + 40, y: home.visible.minY + 30), screens: screens, beforeDispatch: {})
        let moveMs = Int(Date().timeIntervalSince(t3) * 1000)
        let resized = await ScopedElements.perform("resize", on: w, text: nil, size: CGSize(width: width + 60, height: height + 40), screens: screens, beforeDispatch: {})
        let off = await ScopedElements.perform("move", on: w, text: nil, point: CGPoint(x: home.frame.maxX - 10, y: home.visible.minY), screens: screens, beforeDispatch: {})
        let t4 = Date()
        let maxed = await ScopedElements.perform("maximize", on: w, text: nil, screens: screens, beforeDispatch: {})
        let maxMs = Int(Date().timeIntervalSince(t4) * 1000)
        let after = ScopedElements.read(pid: pid, displays: displays, windows: true).elements.first { $0["role"] as? String == "window" }?["frame"] ?? "-"
        print("ATZ_ELEMENTS_LAB3 move=\(moved) \(moveMs)ms resize=\(resized) off=\(off) maximize=\(maxed) \(maxMs)ms frame=\(after) visible=\(home.visible)")
        XCTAssertTrue(moved == .confirmed && resized == .confirmed && maxed == .confirmed, "geometry: \(moved) \(resized) \(maxed)")
        XCTAssertTrue(off == .refused("frame-off-display"), "off display: \(off)")
        // Back where it was, so the next run starts the same.
        _ = await ScopedElements.perform("move", on: w, text: nil, point: CGPoint(x: x, y: y), screens: screens, beforeDispatch: {})
        _ = await ScopedElements.perform("resize", on: w, text: nil, size: CGSize(width: width, height: height), screens: screens, beforeDispatch: {})
        let p50 = { (xs: [Double]) in xs.sorted()[xs.count / 2] }
        print("ATZ_ELEMENTS_LAB read p50=\(p50(reads))ms press p50=\(p50(presses))ms type p50=\(p50(types))ms elementsJSON=\(chars)B elements=\(reread.elements)")
    }
}
