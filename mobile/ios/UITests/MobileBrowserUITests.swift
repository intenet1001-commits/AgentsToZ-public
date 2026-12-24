import XCTest

/// Browser QA has its own device and HTTPS fixtures, independent of workspace pairing checks.
@MainActor final class MobileBrowserUITests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = false }

    func test01AZBrowserOpensWithoutPairingAndLeavesHomeIntact() {
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        for name in ["뒤로", "앞으로", "새로고침"] {
            let frame = app.buttons[name].frame
            XCTAssertTrue(frame.width >= 44 && frame.height >= 44, "\(name) bar button must be a 44 pt target, was \(frame.size)")
        }
        field.tap()
        field.typeText("file:///private/test\n")
        XCTAssertTrue(app.staticTexts["azBrowserNotice"].waitForExistence(timeout: 5))
        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertFalse(app.webViews.firstMatch.exists)
    }

    func testAZBrowserSearchIsExplicitAndRejectsAddressesFromTheKeyboard() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let browserAddress = app.textFields["azBrowserAddress"]
        let search = app.buttons["azBrowserSearchOpen"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(search.frame.width, 44)
        XCTAssertGreaterThanOrEqual(search.frame.height, 44)
        XCTAssertTrue(search.isHittable)
        let initialAddress = browserAddress.value as? String
        search.tap()

        let query = app.textFields["azBrowserSearchQuery"]
        let submit = app.buttons["azBrowserSearchSubmit"]
        XCTAssertTrue(query.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["제출한 검색어를 Google로 보냅니다."].exists)
        XCTAssertFalse(submit.isEnabled)
        XCTAssertGreaterThanOrEqual(submit.frame.height, 44)
        if !submit.isHittable { app.scrollViews.firstMatch.swipeUp() }
        XCTAssertTrue(submit.isHittable)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(submit.frame))
        query.tap()
        query.typeText("Swift concurrency")
        XCTAssertTrue(query.exists)
        XCTAssertTrue(submit.isEnabled)
        app.buttons["azBrowserSearchClose"].tap()
        XCTAssertTrue(browserAddress.waitForExistence(timeout: 5))
        XCTAssertEqual(browserAddress.value as? String, initialAddress)

        search.tap()
        XCTAssertTrue(query.waitForExistence(timeout: 5))
        query.tap()
        query.typeText("https://user:secret@example.invalid\n")
        XCTAssertTrue(app.staticTexts["azBrowserSearchNotice"].waitForExistence(timeout: 5))
        XCTAssertTrue(query.exists)
        app.buttons["azBrowserSearchClose"].tap()
        XCTAssertTrue(browserAddress.waitForExistence(timeout: 5))
        XCTAssertEqual(browserAddress.value as? String, initialAddress)
        XCTAssertTrue(app.buttons["azBrowserTabs"].exists)
    }

    #if !targetEnvironment(simulator)
    func test02AZBrowserLoadsPublicHTTPSPage() {
        let app = XCUIApplication()
        app.launch()
        app.buttons["openAZBrowser"].tap()
        let field = app.textFields["azBrowserAddress"]
        field.tap()
        field.typeText("https://www.w3.org/Provider/Style/URI.html\n")
        XCTAssertTrue(app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "Cool URIs")).firstMatch.waitForExistence(timeout: 25))
        app.buttons["새로고침"].tap()
        XCTAssertTrue(app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "Cool URIs")).firstMatch.waitForExistence(timeout: 10))
        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(app.buttons["openAZBrowser"].waitForExistence(timeout: 5))
    }

    func test03AZBrowserRestoresPublicTabsOnTheDevice() throws {
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()

        let address = app.textFields["azBrowserAddress"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("https://www.w3.org/Provider/Style/URI.html\n")
        let browser = app.webViews.firstMatch
        let firstPage = browser.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "Cool URIs")).firstMatch
        XCTAssertTrue(firstPage.waitForExistence(timeout: 25))
        let firstAddress = try XCTUnwrap(address.value as? String)

        let tabs = app.buttons["azBrowserTabs"]
        tabs.tap()
        let newTab = app.buttons["azBrowserNewTab"]
        XCTAssertTrue(newTab.waitForExistence(timeout: 5))
        newTab.tap()
        address.tap()
        address.typeText("https://example.org/\n")
        let secondPage = browser.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Example Domain")).firstMatch
        XCTAssertTrue(secondPage.waitForExistence(timeout: 25))
        let secondAddress = try XCTUnwrap(address.value as? String)
        XCTAssertNotEqual(firstAddress, secondAddress)

        tabs.tap()
        let firstTab = app.buttons["azBrowserSelectTab-1"]
        XCTAssertTrue(firstTab.waitForExistence(timeout: 5))
        firstTab.tap()
        XCTAssertTrue(firstPage.waitForExistence(timeout: 5))
        XCTAssertEqual(address.value as? String, firstAddress)
        XCTAssertFalse(secondPage.exists)

        tabs.tap()
        let secondTab = app.buttons["azBrowserSelectTab-2"]
        XCTAssertTrue(secondTab.waitForExistence(timeout: 5))
        secondTab.tap()
        XCTAssertTrue(secondPage.waitForExistence(timeout: 5))
        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertFalse(browser.exists)
        open.tap()
        XCTAssertTrue(secondPage.waitForExistence(timeout: 5))
        XCTAssertEqual(address.value as? String, secondAddress)
    }
    #endif

    #if targetEnvironment(simulator)
    func test02AZBrowserNavigatesPrivateFixture() throws {
        guard let address = ProcessInfo.processInfo.environment["AGENTSTOZ_QA_BROWSER_URL"],
              let url = URL(string: address), url.scheme == "https", url.host == "127.0.0.1" else {
            throw XCTSkip("Supply the isolated simulator's HTTPS fixture.")
        }
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        field.tap()
        field.typeText(address + "\n")
        let page = app.webViews.firstMatch
        let next = page.links["Next fixture"]
        XCTAssertTrue(next.waitForExistence(timeout: 15))
        tapAZBrowserFixtureLink(next, in: app)
        let second = page.staticTexts["Second fixture"]
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        let secondAddress = field.value as? String
        XCTAssertEqual(secondAddress.flatMap { URL(string: $0)?.host }, "127.0.0.1")

        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertFalse(page.exists)
        open.tap()
        XCTAssertTrue(second.waitForExistence(timeout: 5), "Reopening the sheet restores the displayed page.")
        XCTAssertEqual(field.value as? String, secondAddress)
        app.buttons["뒤로"].tap()
        XCTAssertTrue(next.waitForExistence(timeout: 5))

        app.buttons["azBrowserClose"].tap()
        open.tap()
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        app.buttons["앞으로"].tap()
        XCTAssertTrue(second.waitForExistence(timeout: 5), "Forward history survives dismissal too.")
        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))

        app.terminate()
        app.launch()
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["뒤로"].isEnabled)
        XCTAssertFalse(app.buttons["앞으로"].isEnabled)
        XCTAssertFalse(second.exists, "A new app process has an empty private browser.")
    }

    func test04AZBrowserKeepsPrivateTabsIndependent() throws {
        guard let address = ProcessInfo.processInfo.environment["AGENTSTOZ_QA_BROWSER_TABS_URL"],
              var url = URLComponents(string: address), url.scheme == "https", url.host == "127.0.0.1",
              url.port != nil, url.user == nil, url.password == nil, url.path == "/tabs/first",
              url.query == nil, url.fragment == nil else {
            throw XCTSkip("Supply the isolated simulator's private-tabs fixture.")
        }
        url.path = "/tabs/other"
        let otherAddress = try XCTUnwrap(url.string)
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(address + "\n")
        let web = app.webViews.firstMatch
        let next = web.links["Next tab A page"]
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        tapAZBrowserFixtureLink(next, in: app)
        let second = web.staticTexts["Tab A kept its cookie"]
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        let secondAddress = try XCTUnwrap(field.value as? String)
        XCTAssertTrue(secondAddress.hasSuffix("/tabs/second"))
        XCTAssertTrue(app.buttons["뒤로"].isEnabled)

        let tabs = app.buttons["azBrowserTabs"]
        XCTAssertTrue(tabs.exists, "The private browser exposes its tab control.")
        let mounted = app.webViews.matching(identifier: "azBrowserMountedWebView")
        XCTAssertEqual(mounted.count, 1)
        let add = app.buttons["azBrowserNewTab"]
        let tabA = app.buttons["azBrowserSelectTab-1"]
        let tabB = app.buttons["azBrowserSelectTab-2"]
        tabs.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(tabA.isSelected)
        add.tap()
        XCTAssertFalse(app.buttons["뒤로"].isEnabled)
        field.tap()
        field.typeText(otherAddress + "\n")
        let other = web.staticTexts["Tab B started with an empty store"]
        XCTAssertTrue(other.waitForExistence(timeout: 10))
        XCTAssertEqual(field.value as? String, otherAddress)
        XCTAssertEqual(mounted.count, 1)
        XCTAssertFalse(app.staticTexts["Tab A kept its cookie"].exists)

        tabs.tap()
        XCTAssertTrue(tabB.waitForExistence(timeout: 5))
        XCTAssertTrue(tabB.isSelected)
        tabA.tap()
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, secondAddress)
        XCTAssertTrue(app.buttons["뒤로"].isEnabled)
        XCTAssertEqual(mounted.count, 1)
        XCTAssertFalse(app.staticTexts["Tab B started with an empty store"].exists)
        let checkA = web.links["Check A after switching"]
        XCTAssertTrue(checkA.exists)
        tapAZBrowserFixtureLink(checkA, in: app)
        XCTAssertTrue(web.staticTexts["Tab A still owns its cookie"].waitForExistence(timeout: 5))

        tabs.tap()
        XCTAssertTrue(tabB.waitForExistence(timeout: 5))
        tabB.tap()
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, otherAddress)
        XCTAssertFalse(app.buttons["뒤로"].isEnabled)
        app.buttons["azBrowserClose"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertFalse(web.exists)
        open.tap()
        XCTAssertTrue(other.waitForExistence(timeout: 5), "The active tab survives reopening the private browser.")
        XCTAssertEqual(field.value as? String, otherAddress)

        for _ in 0..<2 {
            tabs.tap()
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            add.tap()
        }
        tabs.tap()
        XCTAssertTrue(app.buttons["azBrowserSelectTab-4"].waitForExistence(timeout: 5))
        XCTAssertFalse(add.isEnabled)
        for count in (1...4).reversed() {
            let closeTab = app.buttons["azBrowserCloseTab-\(count)"]
            XCTAssertTrue(closeTab.waitForExistence(timeout: 5))
            closeTab.tap()
        }
        XCTAssertFalse(tabB.exists)
        XCTAssertTrue(add.isEnabled)
        app.buttons["azBrowserCloseTabPicker"].tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(other.exists)
        XCTAssertFalse(app.buttons["뒤로"].isEnabled)

        app.terminate()
        app.launch()
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        tabs.tap()
        XCTAssertTrue(tabA.waitForExistence(timeout: 5))
        XCTAssertTrue(tabA.isSelected)
        XCTAssertEqual(tabA.label, "빈 탭")
        XCTAssertFalse(tabB.exists)
    }

    func test05AZBrowserRetriesTheFirstAddressAfterAProvisionalFailure() async throws {
        guard let address = ProcessInfo.processInfo.environment["AGENTSTOZ_QA_BROWSER_RETRY_URL"],
              var fixture = URLComponents(string: address), fixture.scheme == "https", fixture.host == "127.0.0.1",
              fixture.port != nil, fixture.path == "/browser-retry", fixture.user == nil, fixture.password == nil,
              fixture.query == nil, fixture.fragment == nil else {
            throw XCTSkip("Supply the isolated simulator's HTTPS recovery fixture.")
        }
        fixture.path = "/browser-retry/ready"
        let readyURL = try XCTUnwrap(fixture.url)

        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        let retry = app.buttons["azBrowserRetry"]
        let notice = app.staticTexts["azBrowserNotice"]
        let recovered = app.webViews.matching(identifier: "azBrowserMountedWebView").firstMatch
            .staticTexts["Recovered exact HTTPS address"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(retry.exists)
        field.tap()
        field.typeText(address + "\n")
        XCTAssertTrue(notice.waitForExistence(timeout: 15))
        XCTAssertFalse(recovered.exists)
        XCTAssertTrue(retry.isHittable, "The first attempted address has an explicit recovery action.")
        XCTAssertGreaterThanOrEqual(retry.frame.width, 44)
        XCTAssertGreaterThanOrEqual(retry.frame.height, 44)

        var ready = URLRequest(url: readyURL, timeoutInterval: 5)
        ready.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: ready)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
        retry.tap()
        XCTAssertTrue(recovered.waitForExistence(timeout: 10))
        XCTAssertFalse(retry.exists)
        XCTAssertFalse(notice.exists)
    }

    func test06AZBrowserKeepsAnInterruptedAddressInItsOriginalTab() async throws {
        guard let address = ProcessInfo.processInfo.environment["AGENTSTOZ_QA_BROWSER_RETRY_URL"],
              var fixture = URLComponents(string: address), fixture.scheme == "https", fixture.host == "127.0.0.1",
              fixture.port != nil, fixture.path == "/browser-retry", fixture.user == nil, fixture.password == nil,
              fixture.query == nil, fixture.fragment == nil else {
            throw XCTSkip("Supply the isolated simulator's HTTPS recovery fixture.")
        }
        fixture.path = "/browser-retry/pause"
        let pausedAddress = try XCTUnwrap(fixture.string)
        fixture.path = "/browser-retry/pause/status"
        let statusURL = try XCTUnwrap(fixture.url)
        fixture.path = "/browser-retry/pause/ready"
        let readyURL = try XCTUnwrap(fixture.url)

        func requestCount() async throws -> Int {
            let (data, response) = try await URLSession.shared.data(for: URLRequest(url: statusURL, timeoutInterval: 5))
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return try XCTUnwrap(JSONDecoder().decode([String: Int].self, from: data)["requests"])
        }

        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(pausedAddress + "\n")
        var observed = 0
        for _ in 0..<40 {
            observed = try await requestCount()
            if observed > 0 { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(observed, 1, "The fixture must receive the original address before the tab is hidden.")

        let tabs = app.buttons["azBrowserTabs"]
        let add = app.buttons["azBrowserNewTab"]
        let firstTab = app.buttons["azBrowserSelectTab-1"]
        let retry = app.buttons["azBrowserRetry"]
        tabs.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(retry.exists, "The retry belongs only to the tab that started the request.")
        tabs.tap()
        XCTAssertTrue(firstTab.waitForExistence(timeout: 5))
        firstTab.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, pausedAddress)
        let countBeforeConfirmation = try await requestCount()
        XCTAssertEqual(countBeforeConfirmation, 1, "Returning to the tab cannot repeat a network request.")

        var ready = URLRequest(url: readyURL, timeoutInterval: 5)
        ready.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: ready)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
        retry.tap()
        let page = app.webViews.matching(identifier: "azBrowserMountedWebView").firstMatch
        XCTAssertTrue(page.staticTexts["Opened the paused address"].waitForExistence(timeout: 10))
        let countAfterConfirmation = try await requestCount()
        XCTAssertEqual(countAfterConfirmation, 2)
        XCTAssertFalse(retry.exists)
    }
    #endif
}

#if targetEnvironment(simulator)
@MainActor extension MobileBrowserUITests {
    @objc func test03AZBrowserRejectsNonHTTPSPageNavigation() throws {
        let key = "AGENTSTOZ_QA_BROWSER_POLICY_URL"
        guard let address = ProcessInfo.processInfo.environment[key],
              let url = URLComponents(string: address), url.scheme == "https", url.host == "127.0.0.1",
              url.port != nil, url.user == nil, url.password == nil,
              url.path == "/policy", url.query == nil, url.fragment == nil else {
            throw XCTSkip("Supply the isolated simulator's HTTPS navigation policy fixture.")
        }
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["openAZBrowser"]
        XCTAssertTrue(open.waitForExistence(timeout: 12))
        open.tap()
        let field = app.textFields["azBrowserAddress"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(address + "\n")
        let blocked = app.webViews.firstMatch.links["Blocked fixture link"]
        XCTAssertTrue(blocked.waitForExistence(timeout: 10))
        blocked.tap()
        let notice = app.staticTexts["azBrowserNotice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 5))
        XCTAssertEqual(notice.label, "이 주소는 AZ 브라우저에서 열 수 없습니다.")
        XCTAssertTrue(blocked.exists)
    }
}
#endif


#if targetEnvironment(simulator)
@MainActor
func tapAZBrowserFixtureLink(_ link: XCUIElement, in app: XCUIApplication) {
    // WebKit's synthesized link hit point can differ from its visible accessibility frame.
    let frame = link.frame
    let center = CGPoint(x: frame.midX, y: frame.midY)
    let appFrame = app.frame
    guard !frame.isEmpty, appFrame.contains(center) else {
        XCTFail("The fixture link is outside the visible application frame.")
        return
    }
    app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: center.x - appFrame.minX, dy: center.y - appFrame.minY))
        .tap()
}
#endif
