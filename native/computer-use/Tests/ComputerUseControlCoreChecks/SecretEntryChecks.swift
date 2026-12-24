import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// The person's secret entry window, phase 1 (docs/design/secret-entry-window-2026-11-22.md): one result for the AI and
/// never the value, the target pinned and checked again before every key, the window taking only this Mac's keyboard.
struct SecretEntryChecks {
    static let owner = ControlOwner(pid: 10, start: 1234)
    static let caller = ControlCaller(sessionId: "session_1", lane: "leader", generation: String(repeating: "a", count: 32))

    static func grantedState(time: @escaping () -> Int64) throws -> (ScopeControlState, ScopedGrantEntry) {
        let expires = time() + 120_000
        let state = ScopeControlState(now: time, newId: { String(repeating: "c", count: 32) }, ownerAlive: { _ in true })
        let id = String(repeating: "b", count: 64)
        try state.submit(approvalId: id, scope: .desktop, caller: caller, label: "test", expiresAt: expires, owner: owner)
        let payload = ScopeApprovalPayload(approvalId: id, scope: .desktop,
            caller: ScopeApprovalCaller(sessionId: caller.sessionId, lane: caller.lane, generation: caller.generation),
            owner: ScopeApprovalOwner(pid: owner.pid, start: String(owner.start)), issuedAt: time(), expiresAt: expires)
        try state.approve(id, signed: ScopedSignedApproval(payload: payload, signature: Data([1]), publicKey: Data(repeating: 4, count: 65)),
                          legacyActive: false)
        return (state, try state.open(id, scope: .desktop, caller: caller, owner: owner, legacyActive: false))
    }

    static func testResultsAreOneStringAndReceiptsCarryNoValue() throws {
        try check(SecretEntryOutcome.entered.result == "entered" && SecretEntryOutcome.cancelled.result == "cancelled"
                  && SecretEntryOutcome.unknown.result == "unknown", "the three plain results")
        for reason in SecretEntryRefusal.allCases {
            try check(SecretEntryOutcome.refused(reason).result == "refused:" + reason.rawValue, "refused:\(reason.rawValue)")
            try check(SecretEntryOutcome.stopped(reason).result == "refused:" + reason.rawValue, "a stop reads as the same refusal")
            try check(!SecretEntryOutcome.refused(reason).halts && SecretEntryOutcome.stopped(reason).halts,
                      "nothing typed does not halt; part typed halts")
        }
        try check(SecretEntryOutcome.unknown.halts && !SecretEntryOutcome.entered.halts && !SecretEntryOutcome.cancelled.halts, "halts")
        let receipts: [(SecretEntryOutcome, ReceiptState)] = [(.entered, .dispatchedUnverified), (.cancelled, .refused), (.unknown, .unknown),
                                                             (.refused(.notSecureField), .refused), (.stopped(.humanActive), .humanTakeover)]
        for (outcome, state) in receipts {
            let receipt = outcome.receipt("request_123")
            try check(receipt.state == state && receipt.secret == outcome.result, "\(outcome.result) leaves a \(state.rawValue) receipt")
            let json = String(data: try JSONSerialization.data(withJSONObject: receipt.json), encoding: .utf8) ?? ""
            try check(Set((receipt.json).keys).isSubset(of: ["requestId", "state", "reason", "secret"]), "a secret receipt has only fixed fields")
            try check(!json.contains("hunter2"), "no value in a receipt")
        }
        // Codes Control meets while pinning map to the AI's reasons; an unknown code is a reason, never a result.
        let codes: [(String, SecretEntryRefusal)] = [("focus-unverifiable", .notSecureField), ("target-changed", .targetChanged),
            ("secure-state-unavailable", .locked), ("human-active-events", .humanActive), ("person-has-control", .humanTookOver),
            ("worker-halted", .humanTookOver), ("protected-foreground", .protectedTarget), ("protected-overlay", .protectedTarget),
            ("target-refused", .protectedTarget), ("remote-secret-unsupported", .noHumanSurface), ("permission-unavailable", .unknown),
            ("unverified-destination", .unverifiedDestination), ("untrusted-signer", .untrustedSigner), ("identity-unavailable", .untrustedSigner),
            ("automated-target", .automatedTarget), ("unconfirmable-field", .unconfirmableField), ("input-source-changed", .inputSourceChanged)]
        for (code, reason) in codes { try check(SecretEntryOutcome.refusal(code: code) == reason, "\(code) → \(reason.rawValue)") }
    }

    static func testPurposeIsShortTextAndTheFieldMustBeAPasswordField() throws {
        try check(SecretEntryPurpose.valid("GitHub 로그인") && SecretEntryPurpose.valid(String(repeating: "가", count: 120)), "short purposes")
        for bad in ["", "   ", String(repeating: "x", count: 121), "a\nb", "a\tb", "a\u{200B}b", "a\u{2028}b"] {
            try check(!SecretEntryPurpose.valid(bad), "refused purpose \(bad.debugDescription)")
        }
        try check(SecretEntrySecureRole.isSecure(role: "AXSecureTextField", subrole: nil), "AppKit password field")
        try check(SecretEntrySecureRole.isSecure(role: "AXTextField", subrole: "AXSecureTextField"), "web password field")
        for (role, subrole) in [("AXTextField", nil), ("AXTextField", "AXSearchField"), ("AXTextArea", nil), ("AXButton", "AXSecureTextField"),
                                ("AXWebArea", nil), ("AXGroup", "AXSecureTextField")] as [(String, String?)] {
            try check(!SecretEntrySecureRole.isSecure(role: role, subrole: subrole), "\(role)/\(subrole ?? "-") is not a password field")
        }
    }

    static func testTheRecheckListRefusesInAFixedOrder() throws {
        try check(SecretEntryRecheck.refusal(SecretEntryReading()) == nil, "everything still the same types on")
        let cases: [(SecretEntryReading, SecretEntryRefusal)] = [
            (SecretEntryReading(grant: .person), .humanTookOver), (SecretEntryReading(grant: .halted), .humanTookOver),
            (SecretEntryReading(grant: .gone), .humanTookOver), (SecretEntryReading(countersUnchanged: false), .humanActive),
            (SecretEntryReading(unlocked: false), .locked), (SecretEntryReading(accessibility: false), .unknown),
            (SecretEntryReading(process: .gone), .windowGone), (SecretEntryReading(process: .changed), .targetChanged),
            (SecretEntryReading(windowPresent: false), .windowGone), (SecretEntryReading(overlayClear: false), .protectedTarget),
            (SecretEntryReading(elementSame: false), .targetChanged), (SecretEntryReading(elementSecure: false), .targetChanged),
            (SecretEntryReading(frontmost: false), .targetChanged)]
        for (reading, reason) in cases { try check(SecretEntryRecheck.refusal(reading) == reason, "\(reading) → \(reason.rawValue)") }
        // The person's own say wins over everything else; then their input; then a lock.
        try check(SecretEntryRecheck.refusal(SecretEntryReading(grant: .person, unlocked: false, countersUnchanged: false)) == .humanTookOver, "person first")
        try check(SecretEntryRecheck.refusal(SecretEntryReading(unlocked: false, process: .gone, countersUnchanged: false)) == .humanActive, "input before lock")
        try check(SecretEntryRecheck.refusal(SecretEntryReading(unlocked: false, process: .gone)) == .locked, "lock before the target")
    }

    static func testKeysTypeOnlyPrintableASCIIAsKeyCodes() throws {
        let keys = SecretEntryKeys.usANSI
        try check(keys.count == 95, "every printable ASCII character has a US key (\(keys.count))")
        try check(keys.stroke(UInt8(ascii: "a")) == .init(code: 0x00, shift: false) && keys.stroke(UInt8(ascii: "A")) == .init(code: 0x00, shift: true),
                  "a and A share a key, A with Shift")
        try check(keys.stroke(UInt8(ascii: "!")) == .init(code: 0x12, shift: true) && keys.stroke(UInt8(ascii: " ")) == .init(code: 0x31, shift: false),
                  "! is Shift+1; space is 0x31")
        try check(keys.stroke(0x0A) == nil && keys.stroke(0xEA) == nil, "no stroke for a newline or a non-ASCII byte")
        func value(_ text: String) -> SecretValue { SecretValue(bytes: Data(text.utf8)) }
        try check(keys.untypable(value("Hunter2! ~`")) == nil, "a printable ASCII value types")
        try check(keys.untypable(value("")) == .empty, "empty")
        try check(keys.untypable(value(String(repeating: "x", count: SecretEntryLimits.valueBytes + 1))) == .tooLong, "too long")
        try check(keys.untypable(value("암호123")) == .nonASCII, "Korean is named as such")
        try check(keys.untypable(value("a\tb")) == .control && keys.untypable(value("a\nb")) == .control, "tab and newline")
        try check(keys.untypable(value("a\n암")) == .nonASCII, "the worst class wins wherever it is")
        // A layout without a key for a character refuses it instead of sending a Unicode-string event.
        let partial = SecretEntryKeys.from { code, shift in code == 0 ? (shift ? "A" : "a") : nil }
        try check(partial.untypable(value("aA ")) == nil && partial.untypable(value("ab")) == .unmapped, "unmapped character refused")
        try check(!SecretEntryText.untypable(.nonASCII).contains("암호123"), "the message names the class, never the value")
    }

    static func testTheValueIsWipedInPlace() throws {
        let value = SecretValue(bytes: Data("hunter2".utf8))
        try check(value.count == 7 && !value.isWiped, "holds the bytes")
        try check(value.withBytes { Data($0) } == Data("hunter2".utf8), "reads in place")
        value.wipe()
        try check(value.count == 7 && value.isWiped, "every byte is 0 after wipe, length kept")
        try check(value.withBytes { $0.allSatisfy { $0 == 0 } }, "nothing of it is left")
        try check(!String(describing: value).contains("hunter2") && !value.description.contains("hunter2"), "never described with its value")
        let other = SecretValue(bytes: Data("ab".utf8))
        try check(other.byte(at: 0) == UInt8(ascii: "a") && other.byte(at: 1) == UInt8(ascii: "b"), "one byte at a time, in place")
        other.wipe()
        try check(other.byte(at: 0) == 0 && other.byte(at: 1) == 0, "a wiped value reads zeros")
    }

    static func testTheDestinationIsAnHTTPSOriginOnAPublicName() throws {
        let allowed: [(String, String)] = [("https://github.com/login", "https://github.com"), ("HTTPS://GitHub.COM:443/x?y#z", "https://github.com"),
            ("https://example.org:8443/a", "https://example.org:8443"), ("https://user:pw@accounts.example.com/", "https://accounts.example.com"),
            ("https://xn--bj0bj06e.kr/", "https://xn--bj0bj06e.kr"), ("https://login.example.com./", "https://login.example.com"),
            ("https://a-b_c.example.co.uk/", "https://a-b_c.example.co.uk"), ("https://1.2.3.example.com/", "https://1.2.3.example.com"),
            ("https://my.local.example.com/", "https://my.local.example.com")]
        for (url, origin) in allowed { try check(SecretEntryDestination.origin(url) == origin, "\(url) → \(origin)") }
        let refused: [String?] = [nil, "", "file:///Users/me/login.html", "data:text/html,<input type=password>", "blob:https://github.com/1-2",
            "about:blank", "javascript:alert(1)", "chrome://settings", "ftp://example.com", "https://localhost/", "http://LOCALHOST:3000/",
            "https://app.localhost/", "http://127.0.0.1/", "https://127.1/", "http://2130706433/", "http://0x7f000001/", "http://[::1]/",
            "https://[2001:db8::1]/", "https://192.168.0.1:8443/", "https://한글.kr/", "https://exa\u{202E}mple.com/", "https://", "https:///path",
            "https://example.com:0/", "https://example.com:65536/", "https://example.com:12a/", "https://a..b/",
            "https://" + String(repeating: "a", count: 64) + ".com/",
            // https only: on plain http anyone on the network path can change the page.
            "http://github.com/login", "http://example.org:8080/a",
            // Names that are never a public site: one label, mDNS, home networks and the reserved or private names.
            "https://intranet/", "https://router./", "https://printer.local/", "https://nas.LOCAL./", "https://box.home.arpa/",
            "https://1.0.168.192.in-addr.arpa/", "https://dev.localhost/", "https://svc.internal/", "https://pc.lan/",
            "https://a.localdomain/", "https://site.test/", "https://x.invalid/", "https://1.2.3.example/"]
        for url in refused { try check(SecretEntryDestination.origin(url) == nil, "refused \(url ?? "nil")") }
        // user@host: only the host after the last @ is the origin; a backslash ends the authority as a browser reads it.
        try check(SecretEntryDestination.origin("https://good.com@evil.com/") == "https://evil.com", "the real host after the userinfo")
        try check(SecretEntryDestination.origin("https://evil.com\\@good.com/") == "https://evil.com", "a backslash ends the host, as in a browser")
        try check(SecretEntryDestination.isBrowser(bundleId: "com.google.Chrome") && SecretEntryDestination.isBrowser(bundleId: "com.google.Chrome.beta")
                  && SecretEntryDestination.isBrowser(bundleId: "com.apple.Safari") && SecretEntryDestination.isBrowser(bundleId: "org.mozilla.firefox")
                  && SecretEntryDestination.isBrowser(bundleId: "company.thebrowser.Browser"), "browsers are known by bundle family")
        try check(!SecretEntryDestination.isBrowser(bundleId: "com.google.Chromecast") && !SecretEntryDestination.isBrowser(bundleId: "com.tinyspeck.slackmacgap")
                  && !SecretEntryDestination.isBrowser(bundleId: "com.apple.Safarix"), "a lookalike bundle is not a browser")
    }

    static func testTheSignerIsAppleTheAppStoreOrADeveloperID() throws {
        typealias S = SecretEntrySigner
        try check(S.display(kind: .apple, teamId: "", certificateSummary: "Software Signing") == "Apple", "Apple's own code")
        try check(S.display(kind: .developerID, teamId: "EQHXZ8M8AV", certificateSummary: "Developer ID Application: Google LLC (EQHXZ8M8AV)")
                  == "Google LLC (EQHXZ8M8AV) · Developer ID", "a Developer ID names the developer and its team")
        try check(S.display(kind: .developerID, teamId: "ABCDE12345", certificateSummary: "Something else") == "팀 ABCDE12345 · Developer ID",
                  "otherwise the team alone")
        try check(S.display(kind: .appStore, teamId: "ABCDE12345", certificateSummary: "Apple Mac OS Application Signing")
                  == "Mac App Store · 팀 ABCDE12345", "a Mac App Store app")
        try check(S.display(kind: .developerID, teamId: "ABCDE12345", certificateSummary: "Developer ID Application: G\u{202E}oogle\u{200B} LLC")
                  == "Google LLC (ABCDE12345) · Developer ID", "the developer's name is cleaned for display")
        // A development build (Apple Development, Mac Developer) or anything else is refused, whatever its team.
        for kind in [S.Kind.development, .other] {
            try check(S.display(kind: kind, teamId: "ABCDE12345", certificateSummary: "Apple Development: someone (ABCDE12345)") == nil, "refused \(kind)")
        }
        for team in ["", "abcde12345", "ABCDE1234", "ABCDE123456", "ABCDE-1234"] {
            try check(S.display(kind: .developerID, teamId: team, certificateSummary: nil) == nil, "refused team \(team.debugDescription)")
        }
        // The kind is the first requirement the signature satisfies; a development leaf is never taken for anything else.
        func kind(_ met: Set<String>) -> S.Kind { S.kind { met.contains($0) } }
        try check(kind([S.appleRequirement, S.appStoreRequirement]) == .apple && kind([S.appStoreRequirement]) == .appStore
                  && kind([S.developerIDRequirement]) == .developerID && kind([]) == .other, "Apple, Mac App Store, Developer ID")
        try check(kind([S.developmentRequirement, S.developerIDRequirement, S.appStoreRequirement]) == .development, "a development leaf wins")
        try check(S.developmentRequirement.contains("1.2.840.113635.100.6.1.12") && S.developerIDRequirement.contains("1.2.840.113635.100.6.1.13")
                  && S.developerIDRequirement.contains("1.2.840.113635.100.6.2.6") && S.appStoreRequirement.contains("1.2.840.113635.100.6.1.9"),
                  "the certificate OIDs")
        // Notarization is asked of a Developer ID app's own field; a page is judged by its origin.
        try check(S.needsNotarization(.developerID, webPage: false) && !S.needsNotarization(.developerID, webPage: true)
                  && !S.needsNotarization(.apple, webPage: false) && !S.needsNotarization(.appStore, webPage: false), "who must be notarized")
    }

    static func testDeveloperToolsAndAppleEventJavaScriptAreRefused() throws {
        typealias I = SecretEntryInstrumentation
        for address in ["devtools://devtools/bundled/devtools_app.html", "chrome-devtools://devtools/x", "chrome-extension://abc/popup.html",
                        "moz-extension://1/x", "safari-web-extension://1/x", "about:devtools-toolbox", "chrome://devtools/content/x",
                        "file:///System/Library/PrivateFrameworks/WebInspectorUI.framework/Resources/Main.html", " DEVTOOLS://x"] {
            try check(I.inspectorAddress(address), "\(address) is a developer tools or extension page")
        }
        for address in ["https://github.com/login", "chrome://newtab/", "chrome://browser/content/browser.xhtml", "about:blank", "https://devtools.example.com/"] {
            try check(!I.inspectorAddress(address), "\(address) is not")
        }
        try check(I.inspectorTitle("DevTools - github.com/login") && I.inspectorTitle("Web Inspector — github.com") && I.inspectorTitle("웹 속성 – GitHub")
                  && !I.inspectorTitle("GitHub · Sign in"), "an undocked developer tools window by its title")
        try check(I.chromiumDataDirectory(bundleId: "com.google.Chrome") == "Google/Chrome"
                  && I.chromiumDataDirectory(bundleId: "com.google.Chrome.canary") == "Google/Chrome Canary"
                  && I.chromiumDataDirectory(bundleId: "com.microsoft.edgemac") == "Microsoft Edge"
                  && I.chromiumDataDirectory(bundleId: "com.brave.Browser") == "BraveSoftware/Brave-Browser"
                  && I.chromiumDataDirectory(bundleId: "com.apple.Safari") == nil, "where each Chromium browser keeps its profiles")
        let app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        try check(I.userDataDirectory(arguments: [app, "--user-data-dir=/tmp/a", "--user-data-dir=/tmp/b"]) == "/tmp/b"
                  && I.userDataDirectory(arguments: [app]) == nil && I.userDataDirectory(arguments: ["--user-data-dir=/tmp/a"]) == nil,
                  "a profile folder given at launch is read instead")
        try check(I.isProfileDirectory("Default") && I.isProfileDirectory("Profile 3") && I.isProfileDirectory("Guest Profile")
                  && !I.isProfileDirectory("Crashpad") && !I.isProfileDirectory("System Profile"), "profile folders")
        let on = try JSONSerialization.jsonObject(with: Data(#"{"browser":{"allow_javascript_apple_events":true,"x":1}}"#.utf8))
        let off = try JSONSerialization.jsonObject(with: Data(#"{"browser":{"allow_javascript_apple_events":false}}"#.utf8))
        let none = try JSONSerialization.jsonObject(with: Data(#"{"browser":{}}"#.utf8))
        try check(I.allowsAppleEventJavaScript(preferences: on) && !I.allowsAppleEventJavaScript(preferences: off)
                  && !I.allowsAppleEventJavaScript(preferences: none) && !I.allowsAppleEventJavaScript(preferences: [1, 2]),
                  "only a stored true refuses")
        try check(I.isSafari(bundleId: "com.apple.Safari") && !I.isSafari(bundleId: "com.google.Chrome")
                  && I.safariAppleEventsKey == "AllowJavaScriptFromAppleEvents", "Safari's own setting")
        try check(SecretEntryLimits.inspectorScanElements == 4_000, "the search is bounded and fails closed past it")
    }

    static func testLaunchArgumentsForDebuggingOrAutomationAreRefused() throws {
        let app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        for argument in ["--remote-debugging-port=9222", "--remote-debugging-pipe", "-remote-debugging-port=0", "--REMOTE-DEBUGGING-PORT=1",
                         "--enable-automation", "--headless=new", "--inspect", "--inspect-brk=9229", "--marionette", "-marionette",
                         "--load-extension=/tmp/x", "--remote-allow-origins=*", "--start-debugger-server"] {
            try check(SecretEntryLaunch.automated(arguments: [app, "--no-first-run", argument]), "\(argument) is refused")
        }
        try check(SecretEntryLaunch.automated(arguments: [app, "--", "--remote-debugging-port=9222"]), "any position, also after --")
        for ordinary in [[app], [app, "--no-first-run", "--profile-directory=Default"], [app, "https://example.com/?remote-debugging-port=1"],
                         ["/bin/--remote-debugging-port"]] {
            try check(!SecretEntryLaunch.automated(arguments: ordinary), "ordinary launch \(ordinary)")
        }
        // A process under the AgentsToZ app that asked (a browser a Workroom AI launched) is refused; a broken chain is too.
        let parents: [Int32: Int32] = [900: 800, 800: 700, 700: 1, 600: 1, 501: 500]
        let parent: (Int32) -> Int32? = { parents[$0] }
        try check(SecretEntryLaunch.descends(900, from: 700, parent: parent) == true, "a grandchild of the owner")
        try check(SecretEntryLaunch.descends(700, from: 700, parent: parent) == true, "the owner itself")
        try check(SecretEntryLaunch.descends(600, from: 700, parent: parent) == false, "launched by launchd, not the owner")
        try check(SecretEntryLaunch.descends(501, from: 700, parent: parent) == nil, "a parent that cannot be read")
        try check(SecretEntryLaunch.descends(900, from: 1, parent: parent) == false, "launchd is never an owner")
        try check(SecretEntryLaunch.descends(5, from: 700, parent: { $0 }) == nil, "a loop stops")
    }

    static func testAppTextIsCleanedAndTheWindowNamesTheReceiver() throws {
        try check(SecretEntryText.displayed("Safari", limit: 60) == "Safari", "plain text stays")
        try check(SecretEntryText.displayed("Pay\u{202E}lapyaP\u{2066}x\u{200B}y", limit: 60) == "PaylapyaPxy", "bidi and zero-width marks go")
        try check(SecretEntryText.displayed("a\nb\tc\u{2028}d   e", limit: 60) == "a b c d e", "line breaks and runs of space are one space")
        try check(SecretEntryText.displayed("e\u{301}\u{301}\u{301}\u{301}", limit: 60) == "e\u{301}\u{301}", "at most two combining marks")
        try check(SecretEntryText.displayed("\u{E000}\u{200F}", limit: 60) == nil && SecretEntryText.displayed("   ", limit: 60) == nil, "nothing left")
        try check(SecretEntryText.displayed(String(repeating: "가", count: 90), limit: 80) == String(repeating: "가", count: 80) + "…", "bounded")
        try check(SecretEntryText.displayed("깃허브 로그인 – Chrome", limit: 80) == "깃허브 로그인 – Chrome", "Korean and dashes stay")
        try check(SecretEntryText.purpose("GitHub 로그인a\u{301}\u{301}\u{301}") == "AI가 요청한 이유(AI가 쓴 글): GitHub 로그인a\u{301}\u{301}",
                  "the AI's reason is labelled as its words and cleaned too")
        let web = SecretEntryDestinationView(origin: "https://github.com", signer: "Google LLC (EQHXZ8M8AV) · Developer ID", appName: "Chrome", windowTitle: "Sign in")
        try check(web.receiver == "https://github.com", "a page's receiver is its origin")
        // What Control sends, where the value goes, and what it does not prevent: never 「the AI gets only the result」 alone.
        try check(SecretEntryText.note(web) == "Control은 AI에게 결과만 보냅니다. 이 값은 https://github.com에 입력됩니다 — AI가 그 페이지를 미리 조작했다면 거기서 읽힐 수 있습니다.",
                  "the note says what Control sends and what it cannot rule out")
        try check(!SecretEntryText.note(web).contains("AI에게는 결과만 갑니다"), "no unconditional promise")
        try check(SecretEntryText.claim(web)?.contains("확인 안 됨") == true && SecretEntryText.claim(web)?.contains("Sign in") == true,
                  "the app's own words are labelled as its claim")
        let app = SecretEntryDestinationView(origin: nil, signer: "Apple", appName: nil, windowTitle: nil)
        try check(app.receiver == "Apple 서명 앱" && SecretEntryText.claim(app) == nil, "an app by its signer")
        try check(SecretEntryText.note(app).contains("Apple 서명 앱에 입력됩니다 — AI가 그 앱을 미리 조작했다면"), "an app's note")
        // The app's claimed name is never in the receiver line, only under its unverified label.
        let claimed = SecretEntryDestinationView(origin: nil, signer: "팀 ABCDE12345 · Developer ID", appName: "1Password", windowTitle: "Bank")
        try check(!claimed.receiver.contains("1Password") && !SecretEntryText.note(claimed).contains("1Password")
                  && SecretEntryText.claim(claimed)?.contains("1Password") == true, "the claimed name stays under 「확인 안 됨」")
        for text in [SecretEntryText.note(web), SecretEntryText.signer(web), SecretEntryText.clipboard] {
            try check(!text.contains("안전") && !text.contains("보호됩니다"), "no claim beyond who receives it")
        }
    }

    static func testTheWindowTakesTheKeyboardOnlyWhenThePersonIsIdle() throws {
        try check(!SecretEntryFocus.takesKeyAtShow(idleSeconds: 0.3) && !SecretEntryFocus.takesKeyAtShow(idleSeconds: 1.99)
                  && !SecretEntryFocus.takesKeyAtShow(idleSeconds: .nan), "typing elsewhere: shown without the keyboard")
        try check(SecretEntryFocus.takesKeyAtShow(idleSeconds: 2) && SecretEntryFocus.takesKeyAtShow(idleSeconds: 60), "idle: it takes the keyboard")
        try check(SecretEntryFocus.enterRefusal(now: 12, shownAt: 10, guarded: false, personInputs: 1) == nil, "visible, not guarded and typed into")
        try check(SecretEntryFocus.enterRefusal(now: 10.5, shownAt: 10, guarded: false, personInputs: 3) == "too-soon", "not yet a second on screen")
        try check(SecretEntryFocus.enterRefusal(now: 12, shownAt: 10, guarded: true, personInputs: 3) == "guarded", "still dropping keys")
        try check(SecretEntryFocus.enterRefusal(now: 12, shownAt: 10, guarded: false, personInputs: 0) == "no-person-input", "nothing typed or pasted")
        try check(SecretEntryFocus.printable(characters: "a", command: false) && SecretEntryFocus.printable(characters: " ", command: false)
                  && SecretEntryFocus.printable(characters: "!", command: false), "characters a password holds")
        for (characters, command) in [("\r", false), ("\t", false), ("\u{7F}", false), ("\u{1B}", false), ("\u{F700}", false), ("v", true), ("", false)] {
            try check(!SecretEntryFocus.printable(characters: characters, command: command), "not a character: \(characters.debugDescription) command \(command)")
        }
        try check(!SecretEntryFocus.printable(characters: nil, command: false), "no characters")
    }

    static func testKeysAreDroppedOnlyAfterTheWindowTookTheKeyboardItself() throws {
        // Shown while the person was idle: it took the keyboard by itself, so its first second of keys is dropped.
        var shown = SecretEntryKeyGuard()
        shown.becameKey(at: 10, byPersonClick: false)
        try check(shown.guarded(at: 10.5) && !shown.admits(eventTime: 10.5, isKeyDown: true), "a key in the first second is dropped")
        // A person typing on without a pause never lands in the window mid-word: every dropped key starts the second again.
        for time in stride(from: 10.7, through: 13.0, by: 0.2) {
            try check(!shown.admits(eventTime: time, isKeyDown: true), "continuous typing at \(time) stays dropped")
        }
        try check(!shown.admits(eventTime: 13.6, isKeyDown: true), "less than a second after the last dropped key")
        try check(shown.admits(eventTime: 14.65, isKeyDown: true) && !shown.guarded(at: 14.65), "a second after the last dropped key")
        try check(shown.admits(eventTime: 14.7, isKeyDown: true), "and from then on")
        // Return in that second is dropped like any key (and starts it again); a key-up alone does not start it again.
        var enter = SecretEntryKeyGuard()
        enter.becameKey(at: 20, byPersonClick: false)
        try check(!enter.admits(eventTime: 20.3, isKeyDown: true) && enter.until == 21.3, "Return is dropped and restarts it")
        try check(!enter.admits(eventTime: 20.4, isKeyDown: false) && enter.until == 21.3, "a key-up does not restart it")
        // Shown without the keyboard: the person's own click into it makes it key, and their first key goes in.
        var clicked = SecretEntryKeyGuard()
        clicked.becameKey(at: 30, byPersonClick: true)
        try check(!clicked.guarded(at: 30) && clicked.admits(eventTime: 30.05, isKeyDown: true), "nothing dropped after the person's click into it")
        // Back from a password manager: the person clicks into the window again, which became key by that click.
        var back = SecretEntryKeyGuard()
        back.becameKey(at: 40, byPersonClick: false)
        _ = back.admits(eventTime: 42, isKeyDown: true)
        back.becameKey(at: 50, byPersonClick: true)
        try check(back.admits(eventTime: 50.02, isKeyDown: true) && back.admits(eventTime: 50.1, isKeyDown: true), "their keys go in at once")
        // A click into a window that took the keyboard by itself ends the drop at once.
        var early = SecretEntryKeyGuard()
        early.becameKey(at: 60, byPersonClick: false)
        early.personClicked()
        try check(early.admits(eventTime: 60.2, isKeyDown: true), "the person's click ends it")
        var fresh = SecretEntryKeyGuard()
        try check(!fresh.guarded(at: 0) && fresh.admits(eventTime: 1, isKeyDown: true), "nothing to drop before it is key")
    }

    static func testEveryKeyIsConfirmedBeforeTheNext() throws {
        typealias M = SecretEntryPacing.Mark
        try check(SecretEntryPacing.confirmable(M(count: 0)) && SecretEntryPacing.confirmable(M(caret: 0, selected: 0))
                  && SecretEntryPacing.confirmable(M(count: 3, caret: 3, selected: 0)), "a count or a caret")
        try check(!SecretEntryPacing.confirmable(M()) && !SecretEntryPacing.confirmable(M(count: 4, caret: 0, selected: 4)),
                  "nothing readable, or text selected: refused before any key")
        let base = M(count: 0, caret: 0, selected: 0)
        try check(SecretEntryPacing.judge(base: base, now: M(count: 1, caret: 1, selected: 0), typed: 1) == .done, "one more")
        try check(SecretEntryPacing.judge(base: base, now: M(count: 0, caret: 0, selected: 0), typed: 1) == .wait, "not yet")
        try check(SecretEntryPacing.judge(base: base, now: M(count: 1, caret: 0, selected: 0), typed: 1) == .wait, "the caret has not moved yet")
        try check(SecretEntryPacing.judge(base: base, now: M(count: 2, caret: 2, selected: 0), typed: 1) == .mismatch, "a queued key went in too")
        try check(SecretEntryPacing.judge(base: base, now: M(count: 0, caret: 0, selected: 0), typed: 2) == .mismatch, "went back past the previous key")
        try check(SecretEntryPacing.judge(base: base, now: M(count: 1, caret: 1, selected: 1), typed: 1) == .mismatch, "text became selected")
        try check(SecretEntryPacing.judge(base: base, now: M(), typed: 1) == .wait, "unreadable for the moment waits (the deadline stops it)")
        try check(SecretEntryPacing.judge(base: M(count: 5), now: M(count: 8), typed: 3) == .done, "counted from what the field held")
        try check(SecretEntryPacing.judge(base: M(caret: 2, selected: 0), now: M(count: 99, caret: 3, selected: 0), typed: 1) == .done,
                  "only what the base could read is compared")
    }

    static func testOnlyAPasswordManagersCopyIsClearedAndNothingIsWritten() throws {
        try check(SecretEntryClipboard.fromPasswordManager(types: ["public.utf8-plain-text", "org.nspasteboard.ConcealedType"], source: nil), "concealed")
        for source in ["com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.apple.Passwords"] {
            try check(SecretEntryClipboard.fromPasswordManager(types: ["public.utf8-plain-text"], source: source), "\(source) is a password manager")
        }
        try check(!SecretEntryClipboard.fromPasswordManager(types: ["public.utf8-plain-text"], source: "com.apple.TextEdit")
                  && !SecretEntryClipboard.fromPasswordManager(types: ["public.utf8-plain-text"], source: nil)
                  && !SecretEntryClipboard.fromPasswordManager(types: [], source: "com.apple.Passwordsx"), "ordinary copies stay")
        try check(SecretEntryClipboard.shouldClear(changeCountAtPaste: 7, changeCountNow: 7, fromPasswordManager: true), "cleared after the paste")
        try check(!SecretEntryClipboard.shouldClear(changeCountAtPaste: 7, changeCountNow: 8, fromPasswordManager: true)
                  && !SecretEntryClipboard.shouldClear(changeCountAtPaste: 7, changeCountNow: 7, fromPasswordManager: false),
                  "not after a new copy, not an ordinary copy")
    }

    static func testANewKeyboardLayoutIsAnotherTable() throws {
        let partial = SecretEntryKeys.from { code, shift in code == 0 ? (shift ? "A" : "a") : nil }
        try check(SecretEntryKeys.usANSI == SecretEntryKeys.usANSI && partial != SecretEntryKeys.usANSI, "tables compare by every key")
    }

    static func testOnlyThePersonsOwnInputActuatesTheWindow() throws {
        let tag = Int64(0x41545A53434F5045), own = Int64(4242)
        func click(_ sourcePid: Int64 = 0, userData: Int64 = 0, mouseDown: Bool = true, up: Bool = true, age: Double = 0.1, count: Int = 1) -> String? {
            SecretEntryActuation.clickRefusal(isMouseUp: up, inPanel: true, ownMouseDown: mouseDown, inButton: true, clickCount: count,
                                              ageSeconds: age, sourcePid: sourcePid, userData: userData, ownPid: own, syntheticTag: tag)
        }
        try check(click() == nil, "this Mac's own click on 「입력」")
        try check(click(userData: tag) == "engine-event", "Control's own engine event")
        try check(click(own) == "own-event", "Control's own posted event")
        try check(click(777) == "poster-unverified", "any other posting process (an AI tool, a remote desktop) is refused")
        try check(click(mouseDown: false) == "not-a-bar-click", "an Accessibility press or performClick has no mouse-down")
        try check(click(up: false) == "not-a-bar-click" && click(age: 3) == "stale-event" && click(count: 2) == "not-a-single-click", "fresh single mouse-up only")
        func key(_ sourcePid: Int64 = 0, userData: Int64 = 0, down: Bool = true, inPanel: Bool = true, repeated: Bool = false, age: Double = 0.05) -> String? {
            SecretEntryActuation.returnRefusal(isKeyDown: down, inPanel: inPanel, repeated: repeated, ageSeconds: age, sourcePid: sourcePid,
                                               userData: userData, syntheticTag: tag)
        }
        try check(key() == nil, "this Mac's own Return in the window")
        try check(key(99) == "posted-event" && key(userData: tag) == "engine-event", "a posted Return is refused")
        try check(key(down: false) != nil && key(inPanel: false) != nil && key(repeated: true) != nil && key(age: 2) != nil, "only a fresh key-down here")
        try check(SecretEntryActuation.keyAccepted(sourcePid: 0, userData: 0, syntheticTag: tag), "hardware keys reach the field")
        try check(!SecretEntryActuation.keyAccepted(sourcePid: 501, userData: 0, syntheticTag: tag) && !SecretEntryActuation.keyAccepted(sourcePid: 0, userData: tag, syntheticTag: tag),
                  "posted keys and the engine's own never reach the field")
    }

    static func testStateAsksOnceAndRepeatsOnlyTheReceipt() throws {
        var time: Int64 = 100_000
        let (state, grant) = try grantedState(time: { time })
        try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap-1")
        try expectCode("invalid-request") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "") }
        let ticket = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "GitHub 로그인")
        try check(state.secretWait?.ticket == ticket && state.secretWait?.deadline == time + SecretEntryLimits.waitMs, "one window, five minutes")
        try check(try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_123").secret == "waiting", "waiting")
        try expectCode("duplicate-request") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "GitHub 로그인") }
        try expectCode("process-busy") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_456", purpose: "x") }
        try expectCode("process-busy") { try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap-2") }
        try expectCode("process-busy") { _ = try state.beginMutation(grant.id, caller: caller, owner: owner, requestId: "request_789", snapshotId: "snap-1") }
        time += 1_000
        state.finishSecret(ticket, outcome: .entered)
        try expectCode("stale-observation") { _ = try state.beginMutation(grant.id, caller: caller, owner: owner, requestId: "request_789", snapshotId: "snap-1") }
        state.finishSecret(ticket, outcome: .refused(.timeout))
        let receipt = try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_123")
        try check(receipt.secret == "entered" && receipt.state == .dispatchedUnverified, "settled once; a late timer changes nothing")
        try check(state.secretWait == nil && state.grant?.halted == false, "the slot is free and nothing halted")
        try expectCode("duplicate-request") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "GitHub 로그인") }
        try expectCode("secret-unknown") { _ = try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_000") }
        // A foreign request ID (an ordinary action's) never reads as a secret entry.
        try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap-3")
        let action = try state.beginMutation(grant.id, caller: caller, owner: owner, requestId: "request_act", snapshotId: "snap-3")
        state.finishMutation(action, result: .dispatchedUnverified)
        try expectCode("secret-unknown") { _ = try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_act") }
        // Part typed (the person moved) halts the grant; the receipt says so and is still readable after the halt.
        let second = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_456", purpose: "x")
        state.finishSecret(second, outcome: .stopped(.humanActive))
        try check(state.grant?.halted == true, "a stop after a key halts")
        let stopped = try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_456")
        try check(stopped.state == .humanTakeover && stopped.secret == "refused:human-active", "a stop is the human-active refusal")
        try expectCode("worker-halted") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_999", purpose: "x") }
    }

    static func testThePersonHoldingTheMacOrAnEndedGrantFreesTheSlot() throws {
        let time: Int64 = 100_000
        let (state, grant) = try grantedState(time: { time })
        state.handToPerson()
        try expectCode("person-has-control") { _ = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "x") }
        try state.handToAgent()
        let ticket = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_123", purpose: "x")
        // 「직접 하기」 on the window: the person holds the Mac and the receipt still answers.
        state.handToPerson()
        state.finishSecret(ticket, outcome: .refused(.humanTookOver))
        try check(try state.secretReceipt(grant.id, caller: caller, owner: owner, requestId: "request_123").secret == "refused:human-took-over",
                  "readable while the person holds the Mac")
        try state.handToAgent()
        let next = try state.beginSecret(grant.id, caller: caller, owner: owner, requestId: "request_456", purpose: "x")
        _ = try state.revoke(grant.id, caller: caller, owner: owner)
        try check(state.secretWait != nil, "the window ends only when Control ends it")
        state.finishSecret(next, outcome: .refused(.humanTookOver))
        try check(state.secretWait == nil, "an ended grant frees the slot")
    }

    /// Source contract: the native window and typing path keep the value in Control and type it only as key codes.
    static func testTheNativePathKeepsTheValueInControl() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let panel = try String(contentsOf: package.appendingPathComponent("Sources/AgentsToZControl/SecretEntryPanel.swift"), encoding: .utf8)
        let engine = try String(contentsOf: package.appendingPathComponent("Sources/ComputerUseEngine/ScopedSecretEntry.swift"), encoding: .utf8)
        let service = try String(contentsOf: package.appendingPathComponent("Sources/AgentsToZControl/ScopedControlService.swift"), encoding: .utf8)
        let settings = try String(contentsOf: package.appendingPathComponent("Sources/ComputerUseEngine/SecretEntryBrowserSettings.swift"), encoding: .utf8)
        // The browser settings reader only reads: no write of any kind, and nothing of the person's value reaches it.
        for forbidden in ["write(", "createFile", "createDirectory", "removeItem", "moveItem", "copyItem", "forWritingTo", "forUpdating",
                          "setAttributes", "CFPreferencesSetAppValue", "CFPreferencesSet", "SecretValue", "print(", "NSLog("] {
            try check(!settings.contains(forbidden), "the browser settings reader never uses \(forbidden)")
        }
        try check(settings.contains("SecretEntryInstrumentation.allowsAppleEventJavaScript(preferences:") && settings.contains("CFPreferencesCopyAppValue")
                  && settings.contains("SecretEntryInstrumentation.userDataDirectory(arguments:"), "Chromium profiles, a launch-given profile folder and Safari are read")
        for (name, source) in [("panel", panel), ("engine", engine)] {
            for forbidden in ["NSPasteboard.general.setString", "setString(", "setData(", "writeObjects(", "setPropertyList(", "declareTypes(",
                              "keyboardSetUnicodeString", "print(", "NSLog(", "UserDefaults", "securityagent", "SecurityAgent", "loginwindow",
                              "FileManager", "write(to", ".cgSessionEventTap", ".cghidEventTap", "kAXValueAttribute"] {
                try check(!source.contains(forbidden), "\(name) never uses \(forbidden)")
            }
            for interpolated in ["\\(value", "\\(field", "\\(bytes", "\\(secret"] {
                try check(!source.contains(interpolated), "\(name) never interpolates \(interpolated)")
            }
        }
        // The panel: hardware keys only, the person's own click or Return, the value handed over as bytes and wiped.
        try check(panel.contains("SecretEntryActuation.keyAccepted") && panel.contains("SecretEntryActuation.clickRefusal")
                  && panel.contains("SecretEntryActuation.returnRefusal"), "the panel judges every key and the 「입력」 actuation")
        try check(panel.contains("override func sendEvent") && panel.contains("accessibilityPerformPress") && panel.contains("override func performClick"),
                  "the window filters events and refuses an Accessibility press on 「입력」")
        try check(panel.contains("SecretValue(bytes:") && panel.contains("stringValue = \"\""), "bytes taken once and the field emptied")
        try check(panel.contains(".nonactivatingPanel"), "the window does not take the target app's activation (S3)")
        // The window takes the keyboard only from an idle person; only then it drops keys (restarted by each dropped key), never
        // after the person's own click; a dropped character empties the field and says so; 「입력」 needs their input.
        try check(panel.contains("SecretEntryFocus.takesKeyAtShow") && panel.contains("orderFrontRegardless()")
                  && panel.contains("keyGuard.admits(eventTime: event.timestamp, isKeyDown: event.type == .keyDown)")
                  && panel.contains("SecretEntryFocus.enterRefusal"), "focus rules: keys dropped only while guarded, 「입력」 after their input")
        try check(panel.contains("keyGuard.becameKey(at: ProcessInfo.processInfo.systemUptime, byPersonClick: click)")
                  && panel.contains("if event.type == .leftMouseDown { keyGuard.personClicked() }"), "the person's own click never starts a drop")
        try check(panel.contains("SecretEntryFocus.printable(characters: event.characters, command: command)")
                  && panel.contains("show(SecretEntryText.droppedKeys)") && panel.contains("personInputs = 0"),
                  "a dropped character empties the field, needs new input and tells the person")
        try check(!panel.contains("keySince"), "no key-window age decides what reaches the field")
        try check(panel.components(separatedBy: "enterCounts() else").count == 3, "both the button and Return pass the 「입력」 rule")
        // The only pasteboard write is clearing a password manager's copy the person just pasted.
        try check(panel.components(separatedBy: "clearContents()").count == 2 && panel.contains("SecretEntryClipboard.shouldClear(")
                  && panel.contains("SecretEntryText.clipboard"), "one guarded clear, and the window says copies are readable")
        try check(panel.contains("override func accessibilityNumberOfCharacters() -> Int { 0 }") && panel.contains("override func accessibilityValue() -> String? { \"\" }"),
                  "the field tells other Accessibility clients nothing about its length")
        try check(panel.contains("destination.receiver") && panel.contains("SecretEntryText.note(destination)") && panel.contains("SecretEntryText.claim(destination)"),
                  "the receiver Control read is the window's main line; the app's words are labelled as its claim")
        // The engine: re-check before every key, key codes to the pinned process with the engine's own marker, then wipe.
        try check(engine.contains("SecretEntryRecheck.refusal") && engine.contains("ScopedOSGuard.physicalCounters()"), "every key is re-checked against the counters")
        try check(engine.contains("postToPid(target)") && engine.contains("ScopedSyntheticEvents.tag") && engine.contains("stateID: .privateState"),
                  "posted to the pinned process as the engine's own events, never to the session or HID stream")
        try check(engine.contains("kAXFrontmostAttribute") && engine.contains("kAXFocusedApplicationAttribute")
                  && !engine.contains("NSWorkspace.shared.frontmostApplication"), "frontmost is read live from Accessibility")
        try check(engine.contains("await acknowledged(base, typed: typed)") && engine.contains("SecretEntryPacing.judge(")
                  && engine.contains("SecretEntryPacing.confirmable(base)") && engine.contains("Task.sleep(for: .milliseconds(SecretEntryLimits.keyAckStepMs))"),
                  "each key waits on the run loop until the field shows it")
        try check(engine.contains("kAXNumberOfCharactersAttribute") && engine.contains("kAXSelectedTextRangeAttribute"), "the field's count and caret, never its value")
        try check(engine.contains("SecretEntryDestination.origin(address(of:") && engine.contains("\"AXWebArea\"") && engine.contains("kAXURLAttribute")
                  && engine.contains("SecretEntryDestination.isBrowser"), "a page's field is named by its web area's origin")
        try check(engine.contains("SecretEntrySigner.display(kind:") && engine.contains("SecretEntrySigner.kind {") && engine.contains("SecCodeSignatureFlags.adhoc"),
                  "the signer is read from the verified signature")
        try check(engine.contains("SecretEntrySigner.needsNotarization(signature.kind, webPage: origin != nil)")
                  && engine.contains("SecretEntrySigner.notarizedRequirement") && engine.contains("SecStaticCodeCheckValidity("),
                  "a Developer ID app's own field needs Apple's notarization")
        try check(engine.contains("SecretEntryBrowserSettings.appleEventsJavaScript(") && engine.contains("inspectorOpen(application)")
                  && engine.contains("SecretEntryInstrumentation.inspectorAddress(") && engine.contains("SecretEntryLimits.inspectorScanElements"),
                  "developer tools pages and JavaScript from Apple Events are refused")
        try check(engine.components(separatedBy: "instrumented(").count >= 4, "checked at pin and again before the first key")
        try check(engine.contains("KERN_PROCARGS2") && engine.contains("SecretEntryLaunch.automated(arguments:") && engine.contains("SecretEntryLaunch.descends(")
                  && engine.contains("memset_s"), "launch switches and the owner's process tree are checked; the argument buffer is zeroed")
        try check(engine.contains("front.pid == observedPid, front.processStart == observedStart"), "the observed front app is the pinned one")
        try check(engine.contains("guard Self.keys() == opened else { return .refused(.inputSourceChanged) }"), "the layout at typing time is the window's")
        try check(engine.contains("value.wipe()") && engine.contains("stroke(byte)"), "one byte at a time from the value, wiped afterwards")
        try check(engine.contains("SecretEntrySecureRole.isSecure"), "only a password field is a target")
        try check(engine.contains("ScopedNativeSession.allows"), "a protected target (SecurityAgent, loginwindow) stays refused by the scope rule")
        // Pinned by the exact window number and the full process identity, re-read right before the first key; a guard
        // error met there is mapped to the AI's reason, never passed through as text.
        try check(engine.contains("exactAXWindowID(") && engine.contains("ScopedOSGuard.identity(pid: identity.pid)) == identity"),
                  "the window is pinned by number and the process by its full identity")
        try check(engine.contains("SecretEntryOutcome.refusal(code:") && service.contains("SecretEntryOutcome.refusal(code: code)"),
                  "refusals before typing are mapped to the AI's reasons")
        try check(engine.contains("defer { value.wipe() }"), "the value is wiped on every way out of typing")
        // The service: a remote caller never opens the window, and every end of the window settles it once.
        try check(service.contains("case \"scope-request-secret\"") && service.contains("case \"scope-secret-status\"")
                  && service.contains("remote-secret-unsupported") && service.contains("state.finishSecret"), "the service op")
        // Before the window: the standing allowance and scope are admitted as for every operation, and any stop is a refusal.
        try check(service.contains("try session.validateForSecret()") && service.contains("catch let error as ControlError { throw ControlError.refuse(error.code) }")
                  && service.contains("observedPid: targetPid, observedStart: targetStart, owner: grant.owner.pid"),
                  "the request path syncs the allowance, refuses before the window, and pins the observed app")
    }
}
