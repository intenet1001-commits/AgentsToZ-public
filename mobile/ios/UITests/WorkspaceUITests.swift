import XCTest
#if targetEnvironment(simulator)
import Vision
#endif

/// Only the owned, empty simulator created by check-ui.py. Never signs in or
/// pairs a real host. Optional personal portal address comes from a local run file.
/// test20 pairs only with check-ui.py's sandboxed fixture host (lan-journey-host.ts) and is simulator-only.
@MainActor final class WorkspaceUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }

    private func revealDisconnect(in app: XCUIApplication) -> XCUIElement {
        // The half-height sheet renders its last row only after expanding and scrolling.
        let disconnect = app.buttons["workroomDisconnect"]
        for _ in 0..<6 {
            if disconnect.exists && disconnect.isHittable { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.86))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        }
        return disconnect
    }

    private func revealWebButton(_ title: String, in web: XCUIElement) -> XCUIElement {
        let button = web.buttons[title].firstMatch
        for _ in 0..<6 {
            if button.exists && button.isHittable { break }
            web.swipeUp()
        }
        return button
    }

    func test01FirstLaunchExplainsWorkroomAlerts() throws {
        #if targetEnvironment(simulator)
        let app = XCUIApplication(); app.launch()
        let guide = app.buttons["워크룸 알림 설정"].firstMatch
        for _ in 0..<6 {
            if guide.exists && guide.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(guide.isHittable)
        guide.tap()
        let unsupported = app.staticTexts["workroomAlertUnsupported"].firstMatch
        if ProcessInfo.processInfo.environment["AGENTSTOZ_EXPECT_PUBLIC_RUNTIME"] == "1" {
            let publicSetup = app.staticTexts["publicWorkroomAlertSetup"].firstMatch
            XCTAssertTrue(publicSetup.waitForExistence(timeout: 5), app.debugDescription)
            XCTAssertTrue(publicSetup.label.contains("내 커뮤니티 등록"))
            XCTAssertTrue(publicSetup.label.contains("워크룸 알림 받기 · Face ID"))
            XCTAssertFalse(unsupported.exists)
            capture("public-runtime-workroom-alert-setup")
            return
        }
        let registration = app.staticTexts["workroomAlertRegistrationHelp"].firstMatch
        XCTAssertTrue(unsupported.waitForExistence(timeout: 3) || registration.waitForExistence(timeout: 3), app.debugDescription)
        // Plain and device-neutral on an iPad too (device lane 2026-12-21: 「이 iPhone 앱에는 워크룸 푸시 중계가…」).
        for shown in [unsupported, registration] where shown.exists {
            for word in ["iPhone", "휴대폰", "중계", "배포본", "Screen에"] { XCTAssertFalse(shown.label.contains(word), "「\(word)」 in: \(shown.label)") }
        }
        XCTAssertFalse(app.staticTexts["noScreenMacYet"].exists, "The alert guide already gives the next step.")
        capture("first-launch-workroom-alert-state")
        #else
        throw XCTSkip("This check uses a fresh simulator with no registered Mac.")
        #endif
    }

    /// Fresh simulator, signed plist chosen by the build. The public variant has a guide while the sealed
    /// variant still opens its real enrollment controls. Opening either sheet must never create an enrollment.
    func test02FirstLaunchExplainsCommunityAvailability() throws {
        #if targetEnvironment(simulator)
        let app = XCUIApplication(); app.launch()
        let expectsRuntime = ProcessInfo.processInfo.environment["AGENTSTOZ_EXPECT_PUBLIC_RUNTIME"] == "1"
        let guide = app.buttons["screenCommunityAvailabilityHelp"].firstMatch
        let join = app.buttons["기능 한 번에 등록·공통 사용 인증…"].firstMatch
        let approvals = app.buttons["screenRegistrationApprovalOpen"].firstMatch
        for _ in 0..<6 {
            if approvals.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(approvals.isHittable, "The approval entry must be visible before opening 「더 보기」.")
        approvals.tap()
        XCTAssertTrue(app.navigationBars["커뮤니티 기기 승인"].waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertFalse(app.buttons["screenCommunityRequestManagement"].exists, "A fresh install must not offer a role-only request.")
        app.buttons["닫기"].firstMatch.tap()
        let more = app.buttons["더 보기"].firstMatch
        for _ in 0..<8 {
            if more.exists && more.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(more.isHittable, "The Mac 화면 list must offer 「더 보기」 on first launch.")
        more.tap()
        for _ in 0..<8 {
            if (guide.exists && guide.isHittable) || (join.exists && join.isHittable) { break }
            app.swipeUp()
        }
        if guide.exists {
            XCTAssertTrue(guide.isHittable)
            XCTAssertFalse(join.exists)
            guide.tap()
            let runtime = app.staticTexts["개인 작업 공간에서 내 커뮤니티 연결"].firstMatch
            let unavailable = app.staticTexts["이 버전에서는 내 커뮤니티를 추가할 수 없습니다."].firstMatch
            if runtime.waitForExistence(timeout: 3) {
                XCTAssertFalse(unavailable.exists)
                XCTAssertTrue(app.staticTexts.containing(NSPredicate(format:"label CONTAINS %@", "내 커뮤니티 등록")).firstMatch.exists)
                XCTAssertFalse(app.buttons["커뮤니티 등록 QR 스캔"].exists)
                capture("public-runtime-community-entry")
            } else {
                XCTAssertFalse(expectsRuntime, "The public runtime test must show the runtime enrollment path.")
                XCTAssertTrue(unavailable.waitForExistence(timeout: 5))
                // The next step names this app's own control, not the portal's 「‘워크룸’」/「작업 기기 연결 · QR 스캔」.
                // (The section's 「screenCommunityUnavailable」 identifier covers its rows, so find the row by its words.)
                let next = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "커뮤니티 없이도 워크룸은")).firstMatch
                XCTAssertTrue(next.waitForExistence(timeout: 5))
                XCTAssertTrue(next.label.contains("「QR 스캔」"), next.label)
                XCTAssertFalse(next.label.contains("작업 기기 연결"), next.label)
                capture("unconfigured-community-guide")
            }
            XCTAssertFalse(app.buttons["등록 상태 새로 고침"].exists)
        } else {
            XCTAssertFalse(expectsRuntime, "The public runtime test must not use a sealed enrollment host.")
            XCTAssertTrue(join.isHittable)
            join.tap()
            XCTAssertTrue(app.buttons["등록 상태 새로 고침"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.staticTexts["이 버전에서는 내 커뮤니티를 추가할 수 없습니다."].exists)
            capture("sealed-community-enrollment")
        }
        app.buttons["닫기"].tap()
        XCTAssertFalse(app.navigationBars["커뮤니티 간편 등록"].exists)
        #else
        throw XCTSkip("This check uses an empty simulator.")
        #endif
    }

    func test00OnboardingAcceptsKoreanInputAndRejectsUnsupportedAddress() {
        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["startConnectionQR"].isHittable, "First launch must offer a usable primary action.")
        XCTAssertEqual(app.buttons["startConnectionQR"].label, "QR 스캔", "The first action is the unified AgentsToZ QR scanner.")
        XCTAssertTrue(app.buttons["pasteConnectLink"].isHittable, "Data-only onboarding must be visible without expanding advanced address settings.")
        for id in ["pasteConnectLink", "showConnectionOptions"] {
            XCTAssertGreaterThanOrEqual(app.buttons[id].frame.height, 44, "\(id) is a first-launch action: 44 pt minimum touch target.")
        }
        XCTAssertFalse(app.webViews.firstMatch.exists, "Do not show an unconfigured, empty portal.")
        // 「기기 암호도 허용」 is below the fold on first launch: the toolbar's 「기기 인증」 brings it on screen (device lane 2026-12-21).
        let unlock = app.buttons["openPhoneUnlockSettings"]
        XCTAssertTrue(unlock.waitForExistence(timeout: 5) && unlock.isHittable, "The passcode switch needs a visible way in.")
        XCTAssertEqual(unlock.label, "기기 인증")
        unlock.tap()
        let passcode = app.switches["allowDevicePasscode"]
        XCTAssertTrue(passcode.waitForExistence(timeout: 5))
        for _ in 0..<10 where !passcode.isHittable { RunLoop.current.run(until: Date().addingTimeInterval(0.3)) }
        XCTAssertTrue(passcode.isHittable, "「기기 인증」 must scroll 「기기 암호도 허용」 into view.")
        for _ in 0..<6 where !app.buttons["startConnectionQR"].isHittable { app.swipeDown() }
        #if targetEnvironment(simulator)
        // A simulator has no camera: the scanner offers only what it names, and 「주소 직접 입력」 opens the address field.
        // (On a device the scanner would open the camera, so the device lane opens the field directly.)
        app.buttons["startConnectionQR"].tap()
        let manual = app.buttons["scannerManualEntry"]
        XCTAssertTrue(manual.waitForExistence(timeout: 10), "Without a camera the scanner must offer the manual way it names.")
        XCTAssertTrue(app.buttons["scannerOpenSettings"].exists)
        for button in [manual, app.buttons["scannerOpenSettings"]] { XCTAssertGreaterThanOrEqual(button.frame.height, 44, button.label) }
        capture("scanner-without-camera")
        manual.tap()
        let field = app.textFields["connectionAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 15), "「주소 직접 입력」 must open the address field.")
        XCTAssertFalse(manual.exists)
        #else
        app.buttons["showConnectionOptions"].tap()
        let field = app.textFields["connectionAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        #endif
        field.tap(); field.typeText("잘못된 연결 주소")
        XCTAssertTrue(app.buttons["reviewConnectionAddress"].isEnabled)
        app.buttons["reviewConnectionAddress"].tap()
        XCTAssertTrue(app.staticTexts["connectionNotice"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["connectionNotice"].label.contains("https://"))
        XCTAssertFalse(app.staticTexts["connectionNotice"].label.contains("같은 Wi-Fi 연결 QR"))
        XCTAssertFalse(app.buttons["reviewConnectionAddress"].isEnabled)
        XCTAssertTrue(app.buttons["scanConnectionQR"].exists)
        capture("onboarding-invalid-input")
        field.tap(); field.typeText("http://example.invalid")
        app.buttons["reviewConnectionAddress"].tap()
        XCTAssertTrue(app.staticTexts["connectionNotice"].label.contains("https://"))
        XCTAssertFalse(app.buttons["reviewConnectionAddress"].isEnabled)
        field.tap()
        field.typeText("http://192.168.1.2:43123/remote/#pair=" + String(repeating: "a", count: 43))
        app.buttons["reviewConnectionAddress"].tap()
        let warning = app.alerts.firstMatch
        XCTAssertTrue(warning.waitForExistence(timeout: 5))
        XCTAssertTrue(warning.staticTexts["같은 네트워크용 QR입니다"].exists)
        XCTAssertTrue(warning.buttons["같은 네트워크에서 연결"].firstMatch.exists)
        capture("lan-qr-warning-before-connection")
        warning.buttons["취소"].firstMatch.tap()
        XCTAssertFalse(warning.exists)
        XCTAssertTrue(field.isHittable)
        XCTAssertFalse(app.webViews.firstMatch.exists)
        XCTAssertFalse(app.staticTexts["connectionNotice"].exists, "A valid reviewed address must clear the previous input error even when connection is cancelled.")
        app.terminate()
    }

    // Leave this journey after the onboarding tests. It deliberately saves the personal portal for the cold launch.
    func test40PersonalWorkspaceSettingsTabsAndColdLaunch() throws {
        guard let portal = ProcessInfo.processInfo.environment["AGENTSTOZ_IOS_PORTAL_URL"], !portal.isEmpty else {
            throw XCTSkip("Personal HTTPS portal was not supplied; anonymous portal checks are separate from onboarding.")
        }
        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["startConnectionQR"].isHittable, "First launch must offer a usable primary action.")
        XCTAssertFalse(app.webViews.firstMatch.exists, "Do not show an unconfigured, empty portal.")
        app.buttons["showConnectionOptions"].tap()
        let field = app.textFields["connectionAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 15)); field.tap(); field.typeText(portal)
        app.buttons["reviewConnectionAddress"].tap()
        let open = app.buttons["내 작업 공간 열기"]
        XCTAssertTrue(open.waitForExistence(timeout: 5)); open.tap()
        // The Mac items live in the toolbar's 「Mac」 menu; the menu itself proves the workspace opened.
        let settings = app.buttons["workroomMacMenu"]
        XCTAssertTrue(settings.waitForExistence(timeout: 20))
        let web = app.webViews.firstMatch
        let home = web.buttons["홈"]
        XCTAssertTrue(home.waitForExistence(timeout: 30))
        for label in ["프로젝트·폴더", "워크룸", "북마크", "기록", "현황", "홈"] {
            let tab = web.buttons[label]
            XCTAssertTrue(tab.waitForExistence(timeout: 5) && tab.isHittable, "워크스페이스 탭 \(label)을(를) 누를 수 있어야 합니다.")
            tab.tap()
        }
        settings.tap()
        XCTAssertTrue(app.buttons["workroomConnectionSettings"].waitForExistence(timeout: 5))
        app.buttons["workroomConnectionSettings"].tap()
        XCTAssertTrue(app.buttons["workroomConnectionDone"].waitForExistence(timeout: 10))
        // The non-destructive way back to the app's scanner is available when the settings sheet opens.
        XCTAssertTrue(app.buttons["workroomScanOtherQR"].exists)
        let disconnect = revealDisconnect(in: app)
        if !(disconnect.exists && disconnect.isHittable) {
            capture("workspace-connection-settings")
            XCTFail("연결 설정에서 「이 앱의 연결 정보 지우기」에 도달하지 못했습니다.")
            return
        }
        disconnect.tap()
        // SwiftUI's iOS 26 alert exposes nested buttons with the same identifier.
        let cancel = app.buttons["workroomForgetCancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 5)); cancel.tap()
        XCTAssertFalse(app.alerts.firstMatch.exists)
        app.buttons["workroomConnectionDone"].tap()
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        XCTAssertTrue(home.isHittable)
        // The presenting onboarding view remains in the AX tree beneath the cover.
        XCTAssertFalse(field.isHittable)

        // The current web portal puts appearance controls in the collapsed footer settings.
        let footerSettings = revealWebButton("설정", in: web)
        XCTAssertTrue(footerSettings.exists && footerSettings.isHittable, "포털 하단에서 설정을 열 수 있어야 합니다.")
        footerSettings.tap()
        // WK exposes summary and its labelled child as nested AX buttons.
        let theme = revealWebButton("화면 설정", in: web)
        XCTAssertTrue(theme.exists && theme.isHittable, "포털 설정에서 화면 설정을 열 수 있어야 합니다.")
        theme.tap()
        // WebKit maps aria-pressed theme choices to AX switches.
        let systemTheme = web.switches["기기 설정 따름"]
        XCTAssertTrue(systemTheme.waitForExistence(timeout: 3))
        web.buttons["북마크"].tap()
        XCTAssertFalse(systemTheme.isHittable)
        XCTAssertTrue(web.staticTexts["북마크"].firstMatch.exists)
        home.tap()
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(home.waitForExistence(timeout: 5)); XCTAssertTrue(home.isHittable)
        capture("workspace-landscape")
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.press(.home); app.activate()
        XCTAssertTrue(home.waitForExistence(timeout: 10))
        app.terminate(); app.launch()
        let restoredHome = app.webViews.firstMatch.buttons["홈"]
        XCTAssertTrue(restoredHome.waitForExistence(timeout: 30))
        XCTAssertTrue(restoredHome.isHittable)
        XCTAssertFalse(app.textFields["connectionAddress"].isHittable)
        capture("workspace-cold-launch")
    }

    /// A synthetic v3 controller invitation must be rejected by the shipped device-registration route. No registration
    /// action is attempted: that action creates a key before checking App Attest support.
    func test30MacControllerInviteIsRejectedByDeviceRegistration() throws {
        #if targetEnvironment(simulator)
        let fields: [Data] = [Data([0, 3]), Data(repeating: 1, count: 32), Data(repeating: 2, count: 16),
            Data(repeating: 3, count: 32), Data("Fixture Mac".utf8), Data("fixture.local".utf8), Data(),
            Data([0, 0]), Data([0, 0]), Data("fixture-pair".utf8), Data("fixture-screen".utf8),
            Data(), Data(), Data(), Data([0, 1])]
        var bytes = Data()
        for field in fields {
            var count = UInt32(field.count).bigEndian
            withUnsafeBytes(of: &count) { bytes.append(contentsOf: $0) }
            bytes.append(field)
        }
        let encoded = bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let url = try XCTUnwrap(URL(string: "agentstoz-screen:" + encoded))
        let app = XCUIApplication(); app.launch(); app.open(url)
        let rejection = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Mac 컨트롤러 전용 QR은 이 화면에서 등록할 수 없습니다")).firstMatch
        XCTAssertTrue(rejection.waitForExistence(timeout: 30), "A controller invitation must reach the device registration rejection.")
        XCTAssertFalse(app.buttons["이 기기 등록"].exists)
        XCTAssertFalse(app.buttons["openScreen"].exists)
        capture("controller-invite-rejected")
        #else
        throw XCTSkip("The synthetic invitation is exercised only on an owned simulator.")
        #endif
    }

    func test31ForgedCommunityPhoneLinkShowsNoEnrollmentAction() throws {
        let fakeInvite = """
        {"token":"\(String(repeating: "A", count: 43))","envelope":{"payload":"e30","signature":"\(String(repeating: "A", count: 86))"}}
        """
        let encoded = Data(fakeInvite.utf8).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 15))
        app.buttons["showConnectionOptions"].tap()
        let address = app.textFields["connectionAddress"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("agentstoz://community-phone#" + encoded)
        app.buttons["reviewConnectionAddress"].tap()
        let rejection = app.staticTexts["connectionNotice"].firstMatch
        XCTAssertTrue(rejection.waitForExistence(timeout: 10), "A forged invite must reach the guarded phone-link route.")
        XCTAssertFalse(rejection.label.contains("https://"), "A recognized phone invite must use its specific refusal, not address validation.")
        XCTAssertFalse(app.buttons["Face ID로 시작"].exists)
        XCTAssertFalse(app.buttons["이 기기 등록"].exists)
        capture("forged-community-phone-invite")
    }

    /// J1-LAN-APP: the shipped app pairs by the same-network URL with check-ui.py's sandboxed fixture host, lists both
    /// fixture projects, starts A once (confirmed), opens the workroom (refused until the host's scripted consent),
    /// runs one command in the fake CLI and reads its output, comes back from the background over a socket that really
    /// dropped (the host restarts its listener meanwhile) without a new QR, and after an explicit disconnect the Mac
    /// refuses the consumed URL. Each step is checked against the host's own receipts through the journey folder
    /// (`NN-<phase>.json` → `NN-<phase>.ack.json`).
    func test20SameNetworkJourneyPairsProjectAndWorkroom() throws {
        #if targetEnvironment(simulator)
        guard let folder = ProcessInfo.processInfo.environment["AGENTSTOZ_LAN_JOURNEY_DIR"], !folder.isEmpty else {
            throw XCTSkip("check-ui.py did not start the same-network journey host (AGENTSTOZ_LAN_JOURNEY_DIR is not set).")
        }
        var host = LANJourneyControl(directory: URL(fileURLWithPath: folder, isDirectory: true))
        let pairingURL = try host.pairingURL()
        // A simulator local-network or other system prompt is answered only with allow-type buttons; the app's own
        // 「작업 확인」 dialog is never an interruption.
        let monitor = addUIInterruptionMonitor(withDescription: "System alert during the same-network journey") { alert in
            MainActor.assumeIsolated {
                for label in ["Allow", "허용", "OK"] where alert.buttons[label].exists {
                    alert.buttons[label].tap(); return true
                }
                return false
            }
        }
        defer { removeUIInterruptionMonitor(monitor) }

        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 20))
        // Run the cross-entry browser check when the same owned simulator also has the HTTPS fixture.
        let privateBrowserFixture = ProcessInfo.processInfo.environment["AGENTSTOZ_QA_BROWSER_URL"]
            .flatMap(URL.init(string:)).flatMap { $0.scheme == "https" && $0.host == "127.0.0.1" ? $0 : nil }
        if let privateBrowserFixture {
            app.buttons["openAZBrowser"].tap()
            let address = app.textFields["azBrowserAddress"]
            XCTAssertTrue(address.waitForExistence(timeout: 5))
            address.tap()
            address.typeText(privateBrowserFixture.absoluteString + "\n")
            let next = app.links["Next fixture"]
            XCTAssertTrue(next.waitForExistence(timeout: 15))
            tapAZBrowserFixtureLink(next, in: app)
            XCTAssertTrue(app.staticTexts["Second fixture"].waitForExistence(timeout: 5))
            app.buttons["azBrowserClose"].tap()
        }
        connectSameNetwork(app, url: pairingURL)
        let web = app.webViews.firstMatch
        XCTAssertTrue(app.buttons["workroomMacMenu"].waitForExistence(timeout: 30))
        XCTAssertTrue(web.waitForExistence(timeout: 30))
        if privateBrowserFixture != nil {
            app.buttons["workroomMacMenu"].tap()
            app.buttons["workroomAZBrowser"].tap()
            XCTAssertTrue(app.staticTexts["Second fixture"].waitForExistence(timeout: 5),
                          "Home and Workroom open the same phone browser session.")
            app.buttons["뒤로"].tap()
            XCTAssertTrue(app.links["Next fixture"].waitForExistence(timeout: 5))
            app.buttons["azBrowserClose"].tap()
            XCTAssertTrue(app.buttons["workroomMacMenu"].waitForExistence(timeout: 5))
        }

        // 1. Both fixture projects listed; A stopped.
        expectText(web, "Fixture project A", timeout: 30)
        expectText(web, "Fixture project B", timeout: 5)
        expectText(web, "중지됨", timeout: 5)
        expectText(web, "연결됨", timeout: 15)
        capture("lan-projects-listed")
        try host.expect("listed", self)

        // 2. Start A: the page asks first (native 「작업 확인」), then the Mac runs it once.
        let start = web.buttons["실행"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        reveal(start, in: web)
        start.tap()
        let confirm = app.alerts["작업 확인"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "Starting a project must ask first.")
        confirm.buttons["확인"].firstMatch.tap()
        // 「실행 중 · 포트 45173」: the fixture's display-only port (lan-journey-host.ts FIXTURE_DISPLAY_PORT).
        expectText(web, "실행 중", contains: true, timeout: 20)
        capture("lan-project-A-running")
        try host.expect("started", self)

        // 3. The workroom: refused until the Mac allows this device (the host's scripted consent).
        let openWorkroom = web.buttons["워크룸에서 작업"].firstMatch
        XCTAssertTrue(openWorkroom.waitForExistence(timeout: 10))
        reveal(openWorkroom, in: web)
        openWorkroom.tap()
        expectText(web, "워크룸 작업을 허용하세요", contains: true, timeout: 20)
        capture("lan-workroom-consent-required")
        try host.expect("consent-required", self)

        let refresh = web.buttons["작업 세션 새로고침"].firstMatch
        XCTAssertTrue(refresh.waitForExistence(timeout: 10))
        reveal(refresh, in: web); refresh.tap()
        turnBypassOff(web)
        let begin = web.buttons["작업 시작"].firstMatch
        XCTAssertTrue(begin.waitForExistence(timeout: 10))
        reveal(begin, in: web); begin.tap()
        dismissKeyboard(app, web)
        expectTerminalText(app, web, "REMOTEREADY", timeout: 30)

        // 4. One command through the composer.
        let line = composer(web)
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        reveal(line, in: web); line.tap()
        line.typeText("hello")
        if privateBrowserFixture != nil {
            dismissKeyboard(app, web)
            app.buttons["workroomMacMenu"].tap()
            app.buttons["workroomAZBrowser"].tap()
            XCTAssertTrue(app.links["Next fixture"].waitForExistence(timeout: 5))
            let tabs = app.buttons["azBrowserTabs"]
            tabs.tap()
            let newTab = app.buttons["azBrowserNewTab"]
            XCTAssertTrue(newTab.waitForExistence(timeout: 5))
            newTab.tap()
            tabs.tap()
            let originalTab = app.buttons["azBrowserSelectTab-1"]
            XCTAssertTrue(originalTab.waitForExistence(timeout: 5))
            originalTab.tap()
            XCTAssertTrue(app.links["Next fixture"].waitForExistence(timeout: 5))
            let returnToWorkroom = app.buttons["azBrowserClose"]
            XCTAssertEqual(returnToWorkroom.label, "워크룸으로 돌아가기")
            returnToWorkroom.tap()
            XCTAssertTrue(app.buttons["workroomMacMenu"].waitForExistence(timeout: 5))
            XCTAssertEqual(composer(web).value as? String, "hello", "Return to the existing unsent draft.")
            expectTerminalText(app, web, "REMOTEREADY", timeout: 10)
        }
        let send = web.buttons["전송"].firstMatch; reveal(send, in: web); send.tap()
        try host.expect("sent", self)
        dismissKeyboard(app, web)
        expectTerminalText(app, web, "RESULTHELLO", timeout: 30)
        capture("lan-workroom-output")
        try host.expect("output-seen", self)

        // 5. Background → foreground. A few seconds in the background never drop the socket (the app keeps its page), so
        //    while the app is away the host restarts its listener keeping its record: the socket closes with 1012 as on
        //    a Mac restart. Coming back, only the page's own session.restore can reconnect — no new QR, no new pairing.
        XCUIDevice.shared.press(.home)
        try host.expect("backgrounded", self)
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        app.activate()
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        try host.expect("resumed", self)
        expectText(web, "연결됨", timeout: 30)
        XCTAssertFalse(app.buttons["startConnectionQR"].isHittable, "Resuming must not fall back to the QR screen.")
        capture("lan-resumed")

        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["workroomMacMenu"].waitForExistence(timeout: 30), "An approved LAN workspace should reopen on a cold launch.")
        expectText(web, "연결됨", timeout: 30)

        // 6. Explicit disconnect: the app tells the Mac and forgets the connection. 연결 설정 still offers 「이 앱의 연결 정보
        //    지우기」; this run ends from the page's own 「연결 해제」, which used to leave every control enabled and no way out
        //    but the 「Mac」 menu (device lane 2026-12-21). Its 「처음 화면으로」 forgets the connection the same way.
        app.buttons["workroomMacMenu"].tap()
        XCTAssertTrue(app.buttons["workroomConnectionSettings"].waitForExistence(timeout: 5))
        app.buttons["workroomConnectionSettings"].tap()
        XCTAssertTrue(app.buttons["workroomConnectionDone"].waitForExistence(timeout: 10))
        let disconnect = revealDisconnect(in: app)
        if !(disconnect.exists && disconnect.isHittable) {
            attachDiagnostics("connection-settings")
            XCTFail("「이 앱의 연결 정보 지우기」 was not reachable in 연결 설정.")
        }
        app.buttons["workroomConnectionDone"].tap()
        XCTAssertTrue(web.waitForExistence(timeout: 10))
        let pageDisconnect = web.buttons["연결 해제"].firstMatch
        XCTAssertTrue(pageDisconnect.waitForExistence(timeout: 10))
        for _ in 0..<6 where !pageDisconnect.isHittable { web.swipeDown() }
        pageDisconnect.tap()
        let home = web.buttons["처음 화면으로"].firstMatch
        if !home.waitForExistence(timeout: 15) {
            attachDiagnostics("page-disconnected")
            XCTFail("After 「연결 해제」 the page did not offer 「처음 화면으로」.")
        }
        XCTAssertTrue(web.buttons["QR로 다시 연결"].firstMatch.exists)
        for gone in ["작업 시작", "작업 세션 새로고침", "상태 새로고침", "연결 해제"] {
            XCTAssertFalse(web.buttons[gone].firstMatch.exists, "「\(gone)」 no longer works after 연결 해제 and must not be offered.")
        }
        capture("lan-page-disconnected")
        for _ in 0..<6 where !home.isHittable { web.swipeDown() }
        home.tap()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 30))
        try host.expect("disconnected", self)

        // 7. The consumed URL again: the Mac serves the page and refuses the pairing; nothing is listed and nothing runs.
        //    Only the page's own 「연결 종료」 counts — the native 「연결 상태 확인」 (workroomEnded) also shows when the
        //    page never loaded, which says nothing about the Mac. The host checks it served the page and refused the pair.
        connectSameNetwork(app, url: pairingURL)
        let ended = web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "연결 종료")).firstMatch
        if !ended.waitForExistence(timeout: 30) {
            attachDiagnostics("consumed-url")
            XCTFail("The same-network page did not show 「연결 종료」 for the consumed URL.")
        }
        XCTAssertFalse(app.descendants(matching: .any)["workroomEnded"].exists, "The page must load and be refused by the Mac, not fail to load.")
        XCTAssertFalse(web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Fixture project A")).firstMatch.exists)
        capture("lan-consumed-url-refused")
        try host.expect("replayed", self)
        try host.expect("done", self)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["startConnectionQR"].waitForExistence(timeout: 15), "A rejected QR must not reopen a LAN workspace.")
        XCTAssertFalse(app.buttons["workroomMacMenu"].exists)
        capture("lan-rejected-url-cold-launch")
        #else
        throw XCTSkip("The same-network journey runs only in check-ui.py's owned simulator with its sandboxed fixture host.")
        #endif
    }
}

#if targetEnvironment(simulator)
extension WorkspaceUITests {
    /// Onboarding → 「연결 주소」 → the same-network warning → 「같은 네트워크에서 연결」. Never the paste button.
    fileprivate func connectSameNetwork(_ app: XCUIApplication, url: String) {
        let field = app.textFields["connectionAddress"]
        // 「포털 주소 · 다른 연결 방법」 is a toggle that keeps its state when the app returns to onboarding: after a
        // disconnect it can already be open with the field scrolled out of the lazy list, so the first tap may close it.
        // Opening it scrolls to the field.
        for _ in 0..<2 {
            if field.exists && field.isHittable { break }
            app.buttons["showConnectionOptions"].firstMatch.tap()
            if field.waitForExistence(timeout: 4) && field.isHittable { break }
        }
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        // A URL kept from the first connection is longer than the field: a tap can leave the caret mid-text, so the
        // field is tapped at its right edge and cleared until it is empty.
        for _ in 0..<4 {
            guard let current = field.value as? String, !current.isEmpty, current != field.placeholderValue else { break }
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        let left = (field.value as? String) ?? ""
        XCTAssertTrue(left.isEmpty || left == field.placeholderValue, "The connection address field could not be cleared.")
        field.typeText(url)
        app.buttons["reviewConnectionAddress"].tap()
        let warning = app.alerts.firstMatch
        XCTAssertTrue(warning.waitForExistence(timeout: 10))
        XCTAssertTrue(warning.staticTexts["같은 네트워크용 QR입니다"].exists)
        warning.buttons["같은 네트워크에서 연결"].firstMatch.tap()
    }

    fileprivate func expectText(_ web: XCUIElement, _ text: String, contains: Bool = false, timeout: TimeInterval) {
        let predicate = contains ? NSPredicate(format: "label CONTAINS %@", text) : NSPredicate(format: "label == %@", text)
        let element = web.descendants(matching: .any).matching(predicate).firstMatch
        if !element.waitForExistence(timeout: timeout) {
            attachDiagnostics("missing-\(text.prefix(20))")
            XCTFail("The same-network page did not show 「\(text)」 within \(Int(timeout)) s.")
        }
    }

    /// 「실행 옵션」 → untick 「승인 없이 실행 (권한 우회)」 (the glossary's words for Bypass): the fixture session must run with the
    /// CLI's own permission settings.
    fileprivate func turnBypassOff(_ web: XCUIElement) {
        let off = web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "승인 없이 실행 꺼짐")).firstMatch
        if off.exists { return }
        let summary = web.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "실행 옵션 · 승인 없이 실행 켜짐")).firstMatch
        XCTAssertTrue(summary.waitForExistence(timeout: 10))
        reveal(summary, in: web); summary.tap()
        let toggle = web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "승인 없이 실행 (권한 우회)")).firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        reveal(toggle, in: web); toggle.tap()
        if !off.waitForExistence(timeout: 5) {
            attachDiagnostics("bypass-toggle")
            XCTFail("「승인 없이 실행 (권한 우회)」 did not turn off.")
        }
    }

    fileprivate func dismissKeyboard(_ app: XCUIApplication, _ web: XCUIElement) {
        guard app.keyboards.firstMatch.exists else { return }
        for label in ["Done", "완료"] where app.buttons[label].exists && app.buttons[label].isHittable {
            app.buttons[label].tap(); return
        }
        let heading = web.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "워크룸")).element(boundBy: 0)
        if heading.exists && heading.isHittable { heading.tap() }
    }

    /// xterm paints only while on screen and its rows are hidden from accessibility, so the terminal is read from
    /// screenshots (Vision). The page is scrolled until 「세션 종료」 (above the terminal) and the command line
    /// (below it) are both on screen.
    fileprivate func expectTerminalText(_ app: XCUIApplication, _ web: XCUIElement, _ needle: String, timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        var last = ""
        while Date() < deadline {
            revealTerminal(web)
            last = Self.normalizedOCR(XCUIScreen.main.screenshot())
            if last.contains(needle) { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.7))
        }
        attachDiagnostics("terminal-\(needle)")
        let text = XCTAttachment(string: last); text.name = "terminal-ocr-\(needle)"; text.lifetime = .keepAlways; add(text)
        XCTFail("The workroom terminal on the phone did not show \(needle) within \(Int(timeout)) s.")
    }

    /// The command line under the terminal. xterm.js keeps its own helper textarea (「Terminal input」) ahead of it in the
    /// tree; typing there goes to the CLI keystroke by keystroke without the composer's Enter, so it is never the target.
    fileprivate func composer(_ web: XCUIElement) -> XCUIElement {
        web.textViews.matching(NSPredicate(format: "placeholderValue CONTAINS %@", "Enter 전송")).firstMatch
    }

    /// Project cards sit below the OPS panel and the filters: they are in the tree but not on screen until scrolled.
    fileprivate func reveal(_ element: XCUIElement, in web: XCUIElement) {
        for _ in 0..<8 {
            if element.isHittable { return }
            let top = web.frame.minY + 8, bottom = web.frame.maxY - 8
            let step = web.frame.height * 0.4
            let delta = element.frame.maxY > bottom ? -min(element.frame.maxY - bottom + 48, step) : min(top - element.frame.minY + 48, step)
            let from = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: delta)))
        }
        if !element.isHittable {
            attachDiagnostics("unreachable-\(element.label.prefix(20))")
            XCTFail("「\(element.label)」 could not be scrolled on screen.")
        }
    }

    fileprivate func revealTerminal(_ web: XCUIElement) {
        let close = web.buttons["세션 종료"].firstMatch
        let line = composer(web)
        for _ in 0..<6 {
            guard close.exists, line.exists else { return }
            let top = web.frame.minY + 8, bottom = web.frame.maxY - 8
            let closeY = close.frame.minY, lineY = line.frame.maxY
            if closeY >= top && lineY <= bottom { return }
            let step = web.frame.height * 0.3
            // Content below the viewport moves up (drag up); content above moves down (drag down).
            let delta = lineY > bottom ? -min(lineY - bottom + 24, step) : min(top - closeY + 24, step)
            let from = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: delta)))
        }
    }

    /// Upper-case letters and digits only, with the confusions a 12 px monospace terminal invites for the two strings
    /// the journey looks for (1/I/| → L, 0 → O).
    static func normalizedOCR(_ screenshot: XCUIScreenshot) -> String {
        guard let image = screenshot.image.cgImage else { return "" }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n").uppercased()
        var normalized = ""
        for character in text {
            let mapped: Character
            switch character {
            case "1", "I", "|": mapped = "L"
            case "0": mapped = "O"
            default: mapped = character
            }
            if mapped.isASCII && (mapped.isLetter || mapped.isNumber) { normalized.append(mapped) }
        }
        return normalized
    }

    /// The tree and the screen at a failure. The pairing URL in the address field is redacted.
    fileprivate func attachDiagnostics(_ name: String) {
        capture("failure-\(name)")
        let tree = XCUIApplication().debugDescription.replacingOccurrences(of: #"#pair=[A-Za-z0-9_-]+"#, with: "#pair=<redacted>", options: .regularExpression)
        let attachment = XCTAttachment(string: tree); attachment.name = "tree-\(name)"; attachment.lifetime = .keepAlways; add(attachment)
    }
}

/// test20's side of the host's control folder. The host (lan-journey-host.ts serve) judges each phase against its
/// own state and answers; the test fails on any problem it reports.
private struct LANJourneyControl {
    let directory: URL
    private var sequence = 0

    init(directory: URL) { self.directory = directory }

    func pairingURL() throws -> String {
        let text = try String(contentsOf: directory.appendingPathComponent("pairing-url"), encoding: .utf8)
        let url = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard url.hasPrefix("http://"), url.contains("/remote/#pair=") else { throw LANJourneyError.badPairingFile }
        return url
    }

    @MainActor mutating func expect(_ phase: String, _ test: WorkspaceUITests, timeout: TimeInterval = 45) throws {
        sequence += 1
        let stem = (sequence < 10 ? "0" : "") + "\(sequence)-\(phase)"
        let control = directory.appendingPathComponent("control", isDirectory: true)
        try Data(#"{"phase":"\#(phase)"}"#.utf8).write(to: control.appendingPathComponent(stem + ".json"), options: .atomic)
        let ack = control.appendingPathComponent(stem + ".ack.json")
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let data = try? Data(contentsOf: ack),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let problems = (object["problems"] as? [String]) ?? []
                if object["ok"] as? Bool != true {
                    test.attachDiagnostics("host-\(phase)")
                    XCTFail("Host check for phase \(phase) failed: \(problems.joined(separator: "; "))")
                }
                return
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        test.attachDiagnostics("host-\(phase)-timeout")
        throw LANJourneyError.noAnswer(phase)
    }
}

private enum LANJourneyError: Error {
    case badPairingFile
    case noAnswer(String)
}
#endif
